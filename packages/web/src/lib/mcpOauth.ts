// The web tier's half of skilly's OAuth 2.1 authorization server (§29): the authorize + consent
// leg, and the caller's own connections. The token/revoke endpoints and the MCP endpoint itself
// live on the WORKER — see §29 "Shape & placement". Approving and managing clients is
// lib/mcpClients.ts.
//
// The authorize leg has to be here for one reason: it needs the Auth.js/Entra session, which only
// this package has. A signed-in user consents in one click; a signed-out one is sent through the
// normal sign-in first and comes back to the same authorize URL.
//
// Nothing registers itself (§77). A client exists because a platform admin approved it, and this
// file serves APPROVED clients only: the client is checked before anything else in the request,
// and before sign-in.
//
// All policy (PKCE, redirect matching, resource indicators, TTLs) comes from @skilly/shared so the
// two halves cannot drift.
import { pool } from "./db";
import { appendAudit } from "./audit";
import { cutClientId, recordClientRefusal } from "./mcpClientEvents";
import {
  MCP_SCOPE,
  authCodeExpiry,
  hashToken,
  isMcpClientApp,
  looksLikeIdentityUrl,
  newOpaqueToken,
  redirectUriAllowed,
  resourceMatches,
  stripTrailingSlashes,
  type McpClientApp,
  type McpClientSource,
} from "@skilly/shared";

/** The registry's public base URL (no trailing slash) — the issuer and the resource root. */
export function publicBaseUrl(): string {
  const raw =
    process.env.PUBLIC_BASE_URL ?? process.env.SKILLY_REGISTRY_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000";
  return stripTrailingSlashes(raw);
}

export function canonicalResource(): string {
  return `${publicBaseUrl()}/mcp`;
}

export interface RegisteredClient {
  id: string;
  clientId: string;
  /** The approved name: an admin typed it, or accepted it from the identity document. */
  clientName: string;
  redirectUris: string[];
  blocked: boolean;
  source: McpClientSource;
  /** `approved_at` is set. Only a client that registered itself before §77 can be unapproved. */
  approved: boolean;
  app: McpClientApp | null;
}

export async function findClient(clientId: string): Promise<RegisteredClient | null> {
  const { rows } = await pool.query<{
    id: string;
    client_id: string;
    client_name: string;
    redirect_uris: string[];
    blocked_at: string | null;
    source: McpClientSource;
    approved_at: string | null;
    app: string | null;
  }>(
    `select id, client_id, client_name, redirect_uris, blocked_at, source, approved_at, app
       from oauth_clients where client_id = $1`,
    [clientId],
  );
  const r = rows[0];
  return r
    ? {
        id: r.id,
        clientId: r.client_id,
        clientName: r.client_name,
        redirectUris: r.redirect_uris ?? [],
        blocked: r.blocked_at != null,
        source: r.source,
        approved: r.approved_at != null,
        app: isMcpClientApp(r.app) ? r.app : null,
      }
    : null;
}

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource: string | null;
  scope: string | null;
}

export type AuthorizeCheck =
  | { ok: true; client: RegisteredClient; request: AuthorizeRequest }
  /**
   * §49.5: EVERY malformed request renders the error page — the endpoint never redirects before
   * consent. `code` is the OAuth error code for the page. `lead` is a sentence the page prints in
   * bold ahead of `error`, and `printed` a value it prints as plain mono text, never as a link
   * (§77.6: the identity URL an unapproved client sent).
   */
  | { ok: false; error: string; code?: string; lead?: string; printed?: string };

/** A return address as it may appear in a log line: no query string (CLAUDE.md invariant #6). */
function withoutQuery(redirectUri: string): string {
  try {
    const u = new URL(redirectUri);
    return `${u.protocol}//${u.host}${u.pathname}`.slice(0, 200);
  } catch {
    return "an unreadable address";
  }
}

/**
 * Validate an authorization request. Nothing here redirects: when the client or redirect_uri can't
 * be verified a redirect would make skilly an open redirector, so every failure renders a page.
 *
 * Order (§77.6): the duplicate-parameter guard, then THE CLIENT — unknown, blocked, or not approved
 * — and only then the rest of the request. The caller signs the user in after all of it passes, so
 * an unapproved client never reaches a sign-in page, let alone the consent screen.
 */
export async function checkAuthorizeRequest(params: URLSearchParams): Promise<AuthorizeCheck> {
  // OAuth 2.1: a request parameter MUST NOT be supplied more than once. Fail closed on the error
  // page BEFORE reading client_id/redirect_uri — collapsing duplicates to the first (or last)
  // occurrence would let `?redirect_uri=<registered>&redirect_uri=<attacker>` resolve to the
  // registered value and be treated as verified. §29.
  const duplicated = [...new Set(params.keys())].find((k) => params.getAll(k).length > 1);
  if (duplicated) {
    return { ok: false, error: `the ${duplicated} parameter was supplied more than once` };
  }

  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  if (!clientId) return { ok: false, error: "missing client_id" };
  const client = await findClient(clientId);
  if (!client) {
    if (looksLikeIdentityUrl(clientId)) {
      // A tool presenting its published identity, which no admin has approved here. The page and
      // the System log both name the URL, so an admin can find and approve it.
      await recordClientRefusal("mcp_client_not_approved", "unknown_url", clientId, `reason=unknown_url client_id=${cutClientId(clientId)}`);
      return {
        ok: false,
        lead: "This client isn't approved on this registry.",
        error: "Ask a platform administrator to approve it on the Administration page:",
        printed: cutClientId(clientId),
      };
    }
    return {
      ok: false,
      lead: "This client isn't registered here.",
      error: "Remove skilly from your MCP client and add it again from the MCP page.",
    };
  }
  if (client.blocked) return { ok: false, error: "this client has been blocked by an administrator" };
  if (!client.approved) {
    await recordClientRefusal("mcp_client_not_approved", "unreviewed", clientId, `reason=unreviewed client_id=${cutClientId(clientId)}`);
    return {
      ok: false,
      lead: "This client registered itself before this registry required administrator approval",
      error: ", so it can't be used to sign in. Remove skilly from your MCP client and add it again from the MCP page.",
    };
  }
  if (!redirectUri) return { ok: false, error: "missing redirect_uri" };
  if (!redirectUriAllowed(client.redirectUris, redirectUri)) {
    // How a vendor changing its callback shows up (§77.5 "A stale snapshot"): the admin sees it in
    // the System log and refreshes or edits the client.
    await recordClientRefusal(
      "mcp_client_redirect_mismatch",
      "redirect",
      clientId,
      `client_id=${cutClientId(clientId)} sent ${withoutQuery(redirectUri)}`,
    );
    return { ok: false, error: "redirect_uri does not match the return addresses approved for this client" };
  }

  const state = params.get("state");
  // §49.5: rendered, never redirected — RFC 6749 §4.1.2.1 permits either; rendering is the safe one.
  const err = (code: string, description: string): AuthorizeCheck => ({ ok: false, error: `${description} (${code})`, code });

  if ((params.get("response_type") ?? "") !== "code") return err("unsupported_response_type", "only response_type=code is supported");
  const codeChallenge = params.get("code_challenge") ?? "";
  const method = params.get("code_challenge_method") ?? "";
  // PKCE is mandatory (OAuth 2.1) and only S256 is accepted — `plain` offers no protection.
  if (!codeChallenge) return err("invalid_request", "PKCE is required: send code_challenge");
  if (method !== "S256") return err("invalid_request", "code_challenge_method must be S256");
  const resource = params.get("resource");
  if (resource && !resourceMatches(canonicalResource(), resource)) {
    return err("invalid_target", "this authorization server only issues tokens for its own MCP endpoint");
  }
  const scope = params.get("scope");
  if (scope && !scope.split(/\s+/).every((x) => x === MCP_SCOPE || x === "")) {
    return err("invalid_scope", `the only supported scope is "${MCP_SCOPE}"`);
  }

  return {
    ok: true,
    client,
    request: { clientId, redirectUri, state, codeChallenge, codeChallengeMethod: method, resource, scope },
  };
}

/**
 * Record the user's consent and mint a single-use authorization code. One LIVE grant per
 * (user, client): re-consenting refreshes the existing grant rather than piling rows up.
 */
export async function approveAuthorization(
  userId: string,
  client: RegisteredClient,
  request: AuthorizeRequest,
): Promise<{ redirect: string }> {
  const db = await pool.connect();
  try {
    await db.query("begin");
    const existing = await db.query<{ id: string }>(
      `select id from oauth_grants where user_id = $1 and client_id = $2 and revoked_at is null`,
      [userId, client.id],
    );
    let grantId = existing.rows[0]?.id ?? null;
    if (!grantId) {
      const ins = await db.query<{ id: string }>(
        `insert into oauth_grants (user_id, client_id, scope) values ($1,$2,$3) returning id`,
        [userId, client.id, MCP_SCOPE],
      );
      grantId = ins.rows[0]!.id;
      await appendAudit(db, {
        actorUserId: userId,
        action: "mcp.grant_created",
        targetType: "oauth_grant",
        targetId: grantId,
        after: { client: client.clientName, clientId: client.clientId },
      });
    }
    const code = newOpaqueToken();
    await db.query(
      `insert into oauth_tokens (grant_id, kind, hashed_token, expires_at, code_challenge, redirect_uri, resource)
       values ($1, 'code', $2, $3, $4, $5, $6)`,
      [grantId, hashToken(code), authCodeExpiry(), request.codeChallenge, request.redirectUri, request.resource ?? canonicalResource()],
    );
    await db.query(`update oauth_clients set last_used_at = now() where id = $1`, [client.id]);
    await db.query("commit");

    const u = new URL(request.redirectUri);
    u.searchParams.set("code", code);
    if (request.state) u.searchParams.set("state", request.state);
    // RFC 9207: let the client bind the response to this issuer.
    u.searchParams.set("iss", publicBaseUrl());
    return { redirect: u.toString() };
  } catch (e) {
    await db.query("rollback");
    throw e;
  } finally {
    db.release();
  }
}

/** The user declined on the consent screen — a normal OAuth outcome, not an error page. */
export function denyAuthorization(request: AuthorizeRequest): { redirect: string } {
  const u = new URL(request.redirectUri);
  u.searchParams.set("error", "access_denied");
  u.searchParams.set("error_description", "the user declined this connection");
  if (request.state) u.searchParams.set("state", request.state);
  return { redirect: u.toString() };
}

// ── Consent-request handoff ─────────────────────────────────────────────────────────────────────
// The consent screen is a form POST, and re-parsing the query string on submit would mean
// re-validating everything and trusting hidden fields. Instead the validated request is stashed
// server-side under an opaque id and the form carries only that id.

/** How long a rendered consent screen stays submittable (§29). */
const PENDING_TTL = "10 minutes";

/**
 * Persist an ALREADY-VALIDATED authorize request and return the opaque id the consent form carries.
 *
 * Deliberately in the database, not a process-local Map: the render (`/oauth/authorize`, a Server
 * Component) and the submit (`POST /oauth/consent`, a Route Handler) are separate server entry
 * points with no guarantee of sharing a process — they do not under `next dev`'s per-route
 * bundling, and they do not across the 2-6 web replicas the HPA runs. §29.
 */
export async function stashAuthorizeRequest(
  userId: string,
  client: RegisteredClient,
  request: AuthorizeRequest,
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into oauth_pending_authorizations (user_id, client_id, request)
       values ($1, $2, $3::jsonb) returning id`,
    [userId, client.id, JSON.stringify(request)],
  );
  return rows[0]!.id;
}

/**
 * Consume a stashed request. Single-use, TTL'd and bound to the user it was stashed for: the read
 * and the consume are ONE statement, so a double-submit cannot mint two codes. An expired, foreign
 * or already-consumed id returns null and the caller fails closed.
 */
export async function takeAuthorizeRequest(
  id: string,
  userId: string,
): Promise<{ clientId: string; request: AuthorizeRequest } | null> {
  // A malformed id would make Postgres throw on the uuid cast — treat it as simply not found.
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { rows } = await pool.query<{ client_id: string; request: AuthorizeRequest }>(
    `update oauth_pending_authorizations p
        set consumed_at = now()
       from oauth_clients c
      where p.id = $1
        and p.user_id = $2
        and p.consumed_at is null
        and p.created_at > now() - interval '${PENDING_TTL}'
        and c.id = p.client_id
      returning c.client_id, p.request`,
    [id, userId],
  );
  const row = rows[0];
  return row ? { clientId: row.client_id, request: row.request } : null;
}

// ── Connections (the /mcp-server page) ──────────────────────────────────────────────────────────

export interface ConnectionView {
  grantId: string;
  clientName: string;
  authorizedAt: string;
  lastUsedAt: string | null;
  blocked: boolean;
  /** The client registered itself before §77 and no admin has approved it (§77.9). */
  unreviewed: boolean;
}

/** The caller's own live grants — one row per connected client. */
export async function listConnections(userId: string): Promise<ConnectionView[]> {
  const { rows } = await pool.query<{
    id: string;
    client_name: string;
    created_at: string;
    last_used_at: string | null;
    blocked_at: string | null;
    unreviewed: boolean;
  }>(
    `select g.id, c.client_name, g.created_at, g.last_used_at, c.blocked_at,
            (c.approved_at is null) as unreviewed
       from oauth_grants g join oauth_clients c on c.id = g.client_id
      where g.user_id = $1 and g.revoked_at is null
      order by coalesce(g.last_used_at, g.created_at) desc`,
    [userId],
  );
  return rows.map((r) => ({
    grantId: r.id,
    clientName: r.client_name,
    authorizedAt: r.created_at,
    lastUsedAt: r.last_used_at,
    blocked: r.blocked_at != null,
    unreviewed: r.unreviewed,
  }));
}

/**
 * Revoke one connection: the grant and every token under it. Immediate — the access token stops
 * working on the next request, not at its expiry. Does NOT touch install tokens the client minted:
 * those are ordinary §23 installations, listed and revoked on /installed.
 */
export async function revokeConnection(
  userId: string,
  grantId: string,
  actorUserId: string,
  opts: { asAdmin?: boolean } = {},
): Promise<boolean> {
  const owner = opts.asAdmin ? null : userId;
  const { rows } = await pool.query<{ id: string; client_name: string; user_id: string }>(
    `update oauth_grants g
        set revoked_at = now(), revoked_by_user_id = $3
      where g.id = $1 and g.revoked_at is null and ($2::uuid is null or g.user_id = $2)
      returning g.id, g.user_id, (select client_name from oauth_clients c where c.id = g.client_id) as client_name`,
    [grantId, owner, actorUserId],
  );
  const row = rows[0];
  if (!row) return false;
  await pool.query(`update oauth_tokens set expires_at = now() where grant_id = $1 and expires_at > now()`, [grantId]);
  await appendAudit(pool, {
    actorUserId,
    action: "mcp.grant_revoked",
    targetType: "oauth_grant",
    targetId: grantId,
    after: { client: row.client_name, owner: row.user_id, byAdmin: opts.asAdmin === true },
  });
  return true;
}

/**
 * Revoke every grant a user holds. Called by deactivation and GDPR erasure (§4/§5): unlike a §23
 * install token — a durable artifact a reinstated user may want back — a live delegation to a
 * third-party client must not survive the user leaving.
 */
export async function revokeAllUserGrants(db: typeof pool, userId: string): Promise<number> {
  const { rows } = await db.query<{ id: string }>(
    `update oauth_grants set revoked_at = now() where user_id = $1 and revoked_at is null returning id`,
    [userId],
  );
  if (rows.length) {
    await db.query(
      `update oauth_tokens set expires_at = now()
        where grant_id = any($1::uuid[]) and expires_at > now()`,
      [rows.map((r) => r.id)],
    );
  }
  return rows.length;
}

// ── Administration (§29 card) ───────────────────────────────────────────────────────────────────
// The client list and everything that creates, edits or deletes a client: lib/mcpClients.ts.

/**
 * Block or unblock a client platform-wide. Blocking refuses its token exchanges and every MCP
 * request under it, without revoking anyone's grant — so unblocking restores service without
 * re-onboarding the org. This is the incident control; there is deliberately no org-wide
 * "revoke all" button (§29).
 */
export async function setClientBlocked(clientDbId: string, blocked: boolean, actorUserId: string): Promise<boolean> {
  const { rows } = await pool.query<{ client_name: string }>(
    `update oauth_clients set blocked_at = case when $2 then now() else null end
      where id = $1 returning client_name`,
    [clientDbId, blocked],
  );
  if (!rows[0]) return false;
  await appendAudit(pool, {
    actorUserId,
    action: blocked ? "mcp.client_blocked" : "mcp.client_unblocked",
    targetType: "oauth_client",
    targetId: clientDbId,
    after: { client: rows[0].client_name },
  });
  return true;
}
