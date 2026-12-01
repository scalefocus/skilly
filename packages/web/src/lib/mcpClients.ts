// MCP clients are approved by platform administrators (SKILLY_SPEC.md §77). This is the web tier's
// management half: the Administration card's lists, and everything that creates, approves, edits
// or deletes an `oauth_clients` row. Callers are platform-admin routes — every function that writes
// takes the acting admin and appends an audit row.
//
// Three sources (§77.4):
//   metadata        — approved by its identity URL, which IS its client_id. Its name and return
//                     addresses are a SNAPSHOT of the document; the addresses are the ones the
//                     admin ticked. Changing them means fetching the document again.
//   manual          — entered by hand; skilly issues `mcp_` + 24 random characters.
//   self_registered — registered itself before §77. Approved as it is, or deleted; its return
//                     addresses are never edited, because nobody chose them.
//
// The rules themselves (names, return addresses, identity documents) are pure and live in
// @skilly/shared/mcp-clients; the identity-document fetch is lib/mcpIdentity.ts.
import type { Pool, PoolClient } from "pg";
import { pool } from "./db";
import { appendAudit } from "./audit";
import { fetchClientIdentity } from "./mcpIdentity";
import {
  MCP_CLIENT_APPS,
  MCP_CLIENT_NAME_MAX,
  cleanClientName,
  generateToken,
  isMcpClientApp,
  redirectLeadsTo,
  selectIdentityRedirects,
  validateClientName,
  validateClientRedirectUris,
  type IdentityRedirect,
  type McpClientApp,
  type McpClientSource,
  type RedirectView,
} from "@skilly/shared";

/** Preview, create and refresh share one budget per admin and minute (§77.12): each may make
 *  skilly fetch a URL an admin typed. */
export const MCP_CLIENT_ADMIN_LIMIT = 30;

// ── Views ───────────────────────────────────────────────────────────────────────────────────────

export interface AdminClientView {
  id: string;
  clientId: string;
  clientName: string;
  source: McpClientSource;
  app: McpClientApp | null;
  redirectUris: RedirectView[];
  blocked: boolean;
  liveGrants: number;
  createdAt: string;
  lastUsedAt: string | null;
  approvedAt: string | null;
  approvedBy: { id: string; name: string } | null;
  /** Approved by the release that shipped it (migration 0116), not by an admin. */
  builtIn: boolean;
  metadataFetchedAt: string | null;
}

interface ClientRow {
  id: string;
  client_id: string;
  client_name: string;
  source: McpClientSource;
  app: string | null;
  redirect_uris: string[] | null;
  blocked_at: string | null;
  created_at: string;
  last_used_at: string | null;
  approved_at: string | null;
  approved_by_user_id: string | null;
  approved_by_name: string | null;
  metadata_fetched_at: string | null;
  live_grants: number;
}

const CLIENT_COLUMNS = `c.id, c.client_id, c.client_name, c.source, c.app, c.redirect_uris, c.blocked_at, c.created_at,
       c.last_used_at, c.approved_at, c.approved_by_user_id, u.display_name as approved_by_name, c.metadata_fetched_at,
       (select count(*)::int from oauth_grants g where g.client_id = c.id and g.revoked_at is null) as live_grants`;
const CLIENT_FROM = `from oauth_clients c left join users u on u.id = c.approved_by_user_id`;

function toView(r: ClientRow): AdminClientView {
  return {
    id: r.id,
    clientId: r.client_id,
    clientName: r.client_name,
    source: r.source,
    app: isMcpClientApp(r.app) ? r.app : null,
    redirectUris: (r.redirect_uris ?? []).map(redirectLeadsTo),
    blocked: r.blocked_at != null,
    liveGrants: Number(r.live_grants),
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    approvedAt: r.approved_at,
    approvedBy: r.approved_by_user_id ? { id: r.approved_by_user_id, name: r.approved_by_name ?? "Deleted User" } : null,
    // A client an admin created always records who. Only the migration inserts one with nobody.
    builtIn: r.source !== "self_registered" && r.approved_at != null && r.approved_by_user_id == null,
    metadataFetchedAt: r.metadata_fetched_at,
  };
}

async function loadClient(db: Pool | PoolClient, id: string): Promise<AdminClientView | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { rows } = await db.query<ClientRow>(`select ${CLIENT_COLUMNS} ${CLIENT_FROM} where c.id = $1`, [id]);
  return rows[0] ? toView(rows[0]) : null;
}

/** How many unreviewed older registrations the card lists (§77.10); the total is reported beside it. */
const UNREVIEWED_LIMIT = 200;

export interface AdminMcpStatus {
  liveGrants: number;
  approvedClients: AdminClientView[];
  unreviewedClients: AdminClientView[];
  unreviewedTotal: number;
}

export async function adminMcpStatus(): Promise<AdminMcpStatus> {
  const [grants, approved, unreviewed, total] = await Promise.all([
    pool.query<{ n: number }>(`select count(*)::int as n from oauth_grants where revoked_at is null`),
    // The four documented tools first, in the order the MCP page shows them, then by name.
    pool.query<ClientRow>(
      `select ${CLIENT_COLUMNS} ${CLIENT_FROM}
        where c.approved_at is not null
        order by array_position($1::text[], c.app) nulls last, lower(c.client_name), c.created_at
        limit 500`,
      [MCP_CLIENT_APPS as readonly string[]],
    ),
    pool.query<ClientRow>(
      `select ${CLIENT_COLUMNS} ${CLIENT_FROM}
        where c.approved_at is null
        order by coalesce(c.last_used_at, c.created_at) desc
        limit ${UNREVIEWED_LIMIT}`,
    ),
    pool.query<{ n: number }>(`select count(*)::int as n from oauth_clients where approved_at is null`),
  ]);
  return {
    liveGrants: Number(grants.rows[0]?.n ?? 0),
    approvedClients: approved.rows.map(toView),
    unreviewedClients: unreviewed.rows.map(toView),
    unreviewedTotal: Number(total.rows[0]?.n ?? 0),
  };
}

// ── The /mcp-server page (§77.9) ────────────────────────────────────────────────────────────────

/** A documented tool's client, as every signed-in user may see it. A client ID is not a secret. */
export interface ConnectClient {
  source: McpClientSource;
  blocked: boolean;
  /** Absent for a `metadata` client: the tool presents its own identity. */
  clientId?: string;
}

export interface OtherClient {
  clientName: string;
  source: McpClientSource;
  clientId?: string;
  redirectUris?: string[];
}

export type ConnectClients = Record<McpClientApp, ConnectClient | null> & { others: OtherClient[] };

/** The clients the Connect card renders from: the tagged four, and usable clients with no tag. */
export async function connectClients(): Promise<ConnectClients> {
  const { rows } = await pool.query<{
    client_id: string;
    client_name: string;
    source: McpClientSource;
    app: string | null;
    redirect_uris: string[] | null;
    blocked_at: string | null;
  }>(
    `select client_id, client_name, source, app, redirect_uris, blocked_at
       from oauth_clients
      where approved_at is not null and (app is not null or blocked_at is null)
      order by lower(client_name), created_at
      limit 500`,
  );
  const out: ConnectClients = { claude_code: null, claude: null, vscode: null, cursor: null, others: [] };
  for (const r of rows) {
    const identified = r.source === "metadata";
    if (isMcpClientApp(r.app)) {
      out[r.app] = { source: r.source, blocked: r.blocked_at != null, ...(identified ? {} : { clientId: r.client_id }) };
    } else {
      out.others.push({
        clientName: r.client_name,
        source: r.source,
        ...(identified ? {} : { clientId: r.client_id, redirectUris: r.redirect_uris ?? [] }),
      });
    }
  }
  return out;
}

// ── Writing ─────────────────────────────────────────────────────────────────────────────────────

export type ClientWrite =
  | { ok: true; client: AdminClientView }
  | { ok: false; status: 404 | 409 | 422; error: string; detail?: string };

const refuse = (status: 404 | 409 | 422, error: string, detail?: string): ClientWrite => ({ ok: false, status, error, ...(detail ? { detail } : {}) });

/** `app` from a request body: a tag, or null to clear it. `undefined` = not sent. */
function parseApp(raw: unknown): { ok: true; app: McpClientApp | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, app: undefined };
  if (raw === null || raw === "") return { ok: true, app: null };
  return isMcpClientApp(raw) ? { ok: true, app: raw } : { ok: false };
}

/**
 * Give `app` to one client by taking it from whichever client held it. Two statements in the
 * caller's transaction — a single UPDATE over both rows could trip the unique index mid-statement.
 * Returns the client the tag left, for the audit row.
 */
async function takeTag(db: PoolClient, app: McpClientApp, exceptId: string | null): Promise<{ client: string; clientId: string } | null> {
  const { rows } = await db.query<{ client_name: string; client_id: string }>(
    `update oauth_clients set app = null where app = $1 and ($2::uuid is null or id <> $2) returning client_name, client_id`,
    [app, exceptId],
  );
  return rows[0] ? { client: rows[0].client_name, clientId: rows[0].client_id } : null;
}

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "23505";

async function inTransaction<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("begin");
    const out = await fn(db);
    await db.query("commit");
    return out;
  } catch (e) {
    await db.query("rollback").catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}

export interface PreviewOk {
  clientId: string;
  clientName: string;
  clientUri: string | null;
  redirectUris: IdentityRedirect[];
  /** Present when previewing a REFRESH of an existing client: its approved addresses today. */
  current?: string[];
}

/**
 * Fetch an identity document and show it (§77.5). Writes nothing. With `id`, it previews a refresh
 * of that `metadata` client and reports what is approved now.
 */
export async function previewIdentity(
  input: { url?: unknown; id?: unknown },
): Promise<{ ok: true; preview: PreviewOk } | { ok: false; status: 404 | 422; error: string; detail?: string }> {
  let url: unknown = input.url;
  let current: string[] | undefined;
  if (input.id !== undefined) {
    const existing = typeof input.id === "string" ? await loadClient(pool, input.id) : null;
    if (!existing) return { ok: false, status: 404, error: "no such client" };
    if (existing.source !== "metadata") {
      return { ok: false, status: 422, error: "not_an_identity_client", detail: "only a client approved by its identity URL can be refreshed" };
    }
    url = existing.clientId;
    current = existing.redirectUris.map((r) => r.uri);
  }
  const fetched = await fetchClientIdentity(url);
  if (!fetched.ok) return { ok: false, status: 422, error: fetched.reason, detail: fetched.detail };
  const d = fetched.document;
  return {
    ok: true,
    preview: { clientId: d.clientId, clientName: d.clientName, clientUri: d.clientUri, redirectUris: d.redirectUris, ...(current ? { current } : {}) },
  };
}

export interface CreateClientInput {
  source?: unknown;
  url?: unknown;
  clientName?: unknown;
  redirectUris?: unknown;
  app?: unknown;
}

/**
 * Approve a new client (§77.5, §77.10). For an identity URL the document is fetched AGAIN here and
 * only addresses found in it are accepted — the list the browser sent is a set of ticks, never a
 * source of addresses.
 */
export async function createClient(input: CreateClientInput, actorUserId: string): Promise<ClientWrite> {
  const tag = parseApp(input.app);
  if (!tag.ok) return refuse(422, "invalid_app", "app must be one of the four documented tools, or empty");

  let clientId: string;
  let clientName: string;
  let redirectUris: string[];
  let source: "metadata" | "manual";
  let clientUri: string | null = null;
  let logoUri: string | null = null;

  if (input.source === "metadata") {
    source = "metadata";
    const urlText = typeof input.url === "string" ? input.url.trim() : "";
    // Before the fetch: an already-approved URL needs no outbound request to be refused.
    if (urlText && (await pool.query(`select 1 from oauth_clients where client_id = $1`, [urlText])).rowCount) {
      return refuse(409, "client_exists", "a client with this identity URL already exists");
    }
    const fetched = await fetchClientIdentity(input.url);
    if (!fetched.ok) return refuse(422, fetched.reason, fetched.detail);
    const picked = selectIdentityRedirects(fetched.document, input.redirectUris);
    if (!picked.ok) return refuse(422, "invalid_redirect_uris", picked.error);
    const name = input.clientName === undefined || input.clientName === null || input.clientName === ""
      ? ({ ok: true, name: fetched.document.clientName } as const)
      : validateClientName(input.clientName);
    if (!name.ok) return refuse(422, "invalid_name", name.error);
    clientId = fetched.document.clientId;
    clientName = name.name;
    redirectUris = picked.uris;
    clientUri = fetched.document.clientUri;
    logoUri = fetched.document.logoUri;
  } else if (input.source === "manual") {
    source = "manual";
    const name = validateClientName(input.clientName);
    if (!name.ok) return refuse(422, "invalid_name", name.error);
    const uris = validateClientRedirectUris(input.redirectUris);
    if (!uris.ok) return refuse(422, "invalid_redirect_uris", uris.error);
    // An identifier, not a secret — but not guessable either.
    clientId = `mcp_${generateToken(18)}`;
    clientName = name.name;
    redirectUris = uris.uris;
  } else {
    return refuse(422, "invalid_source", 'source must be "metadata" or "manual"');
  }

  try {
    const id = await inTransaction(async (db) => {
      const movedFrom = tag.app ? await takeTag(db, tag.app, null) : null;
      const { rows } = await db.query<{ id: string }>(
        `insert into oauth_clients
           (client_id, client_name, client_uri, logo_uri, redirect_uris, source, app, approved_at, approved_by_user_id, metadata_fetched_at)
         values ($1, $2, $3, $4, $5, $6, $7, now(), $8, case when $6 = 'metadata' then now() end)
         returning id`,
        [clientId, clientName, clientUri, logoUri, redirectUris, source, tag.app ?? null, actorUserId],
      );
      const newId = rows[0]!.id;
      await appendAudit(db, {
        actorUserId,
        action: "mcp.client_approved",
        targetType: "oauth_client",
        targetId: newId,
        after: { client: clientName, clientId, source, app: tag.app ?? null, redirectUris, ...(movedFrom ? { tagMovedFrom: movedFrom } : {}) },
      });
      return newId;
    });
    const client = await loadClient(pool, id);
    return client ? { ok: true, client } : refuse(404, "no such client");
  } catch (e) {
    if (isUniqueViolation(e)) return refuse(409, "client_exists", "a client with this identity URL or tag was added at the same moment — try again");
    throw e;
  }
}

export interface ClientPatch {
  clientName?: unknown;
  app?: unknown;
  redirectUris?: unknown;
  approved?: unknown;
}

/**
 * Edit a client, refresh one approved by its identity URL, or approve one that registered itself
 * (§77.10, §77.12). What may change depends on the source:
 *   manual          — the name, the tag, the return addresses;
 *   metadata        — the name and the tag; `redirectUris` triggers a new fetch (a refresh) and only
 *                     addresses the freshly fetched document lists are accepted;
 *   self_registered — `approved: true` approves it as it is. Once approved, the name and the tag.
 *                     Its return addresses are never editable.
 */
export async function updateClient(id: string, patch: ClientPatch, actorUserId: string): Promise<ClientWrite> {
  const before = await loadClient(pool, id);
  if (!before) return refuse(404, "no such client");

  if (patch.approved !== undefined && patch.approved !== true) return refuse(422, "invalid_approved", "approved can only be true");
  const approving = patch.approved === true && before.approvedAt == null;
  if (patch.approved === true && before.source !== "self_registered") {
    return refuse(422, "already_approved", "this client was approved when it was created");
  }
  if (before.approvedAt == null && !approving) {
    return refuse(422, "not_approved", "approve this client before editing it, or delete it");
  }

  const tag = parseApp(patch.app);
  if (!tag.ok) return refuse(422, "invalid_app", "app must be one of the four documented tools, or empty");

  let nextName: string | undefined;
  if (patch.clientName !== undefined) {
    const name = validateClientName(patch.clientName);
    if (!name.ok) return refuse(422, "invalid_name", name.error);
    nextName = name.name;
  } else if (approving) {
    // The name was self-declared. Approving vouches for it, so it is at least cleaned.
    const cleaned = cleanClientName(before.clientName).slice(0, MCP_CLIENT_NAME_MAX);
    if (!cleaned) return refuse(422, "invalid_name", "this client has no usable name — send clientName with the approval");
    nextName = cleaned;
  }

  let nextUris: string[] | undefined;
  let refreshed = false;
  if (patch.redirectUris !== undefined) {
    if (before.source === "self_registered") {
      return refuse(422, "redirect_uris_fixed", "a client that registered itself is approved as it is, or deleted");
    }
    if (before.source === "metadata") {
      // If the document no longer validates, the snapshot stays as it is and the admin is told why.
      const fetched = await fetchClientIdentity(before.clientId);
      if (!fetched.ok) return refuse(422, fetched.reason, fetched.detail);
      const picked = selectIdentityRedirects(fetched.document, patch.redirectUris);
      if (!picked.ok) return refuse(422, "invalid_redirect_uris", picked.error);
      nextUris = picked.uris;
      refreshed = true;
    } else {
      const uris = validateClientRedirectUris(patch.redirectUris);
      if (!uris.ok) return refuse(422, "invalid_redirect_uris", uris.error);
      nextUris = uris.uris;
    }
  }

  if (!approving && nextName === undefined && nextUris === undefined && tag.app === undefined) {
    // Approving a client that is already approved is a no-op, not an error.
    if (patch.approved === true) return { ok: true, client: before };
    return refuse(422, "nothing_to_change", "send clientName, app, redirectUris or approved");
  }

  try {
    const done = await inTransaction(async (db) => {
      // Re-read under a lock: the fetch above took time, and another admin may have acted.
      const { rows } = await db.query<{ approved_at: string | null }>(`select approved_at from oauth_clients where id = $1 for update`, [id]);
      if (!rows[0]) return false;

      const movedFrom = tag.app ? await takeTag(db, tag.app, id) : null;
      await db.query(
        `update oauth_clients
            set client_name = coalesce($2, client_name),
                redirect_uris = coalesce($3::text[], redirect_uris),
                app = case when $4 then $5 else app end,
                approved_at = case when $6 then coalesce(approved_at, now()) else approved_at end,
                approved_by_user_id = case when $6 and approved_at is null then $7 else approved_by_user_id end,
                metadata_fetched_at = case when $8 then now() else metadata_fetched_at end
          where id = $1`,
        [id, nextName ?? null, nextUris ?? null, tag.app !== undefined, tag.app ?? null, approving, actorUserId, refreshed],
      );

      const finalName = nextName ?? before.clientName;
      const finalApp = tag.app !== undefined ? tag.app : before.app;
      const finalUris = nextUris ?? before.redirectUris.map((r) => r.uri);
      if (approving) {
        await appendAudit(db, {
          actorUserId,
          action: "mcp.client_approved",
          targetType: "oauth_client",
          targetId: id,
          after: {
            client: finalName,
            clientId: before.clientId,
            source: before.source,
            app: finalApp,
            redirectUris: finalUris,
            ...(movedFrom ? { tagMovedFrom: movedFrom } : {}),
          },
        });
        return true;
      }

      const was: Record<string, unknown> = {};
      const now: Record<string, unknown> = {};
      if (nextName !== undefined && nextName !== before.clientName) {
        was.client = before.clientName;
        now.client = nextName;
      }
      if (tag.app !== undefined && tag.app !== before.app) {
        was.app = before.app;
        now.app = tag.app;
      }
      const oldUris = before.redirectUris.map((r) => r.uri);
      if (nextUris !== undefined && (nextUris.length !== oldUris.length || nextUris.some((u, i) => u !== oldUris[i]))) {
        was.redirectUris = oldUris;
        now.redirectUris = nextUris;
      }
      if (movedFrom) now.tagMovedFrom = movedFrom;
      if (refreshed) now.refreshed = true;
      if (Object.keys(now).length > 0) {
        await appendAudit(db, {
          actorUserId,
          action: "mcp.client_updated",
          targetType: "oauth_client",
          targetId: id,
          before: { client: before.clientName, clientId: before.clientId, ...was },
          after: now,
        });
      }
      return true;
    });
    if (!done) return refuse(404, "no such client");
  } catch (e) {
    if (isUniqueViolation(e)) return refuse(409, "tag_conflict", "another client took that tag at the same moment — try again");
    throw e;
  }
  const client = await loadClient(pool, id);
  return client ? { ok: true, client } : refuse(404, "no such client");
}

/**
 * Delete a client (§77 decision 12). Its grants, tokens and pending consents cascade with the row,
 * so no working token is left behind. Blocking stays the reversible control.
 */
export async function deleteClient(id: string, actorUserId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  return inTransaction(async (db) => {
    const { rows } = await db.query<{ client_name: string; client_id: string; source: string; redirect_uris: string[] | null }>(
      `select client_name, client_id, source, redirect_uris from oauth_clients where id = $1 for update`,
      [id],
    );
    const row = rows[0];
    if (!row) return false;
    const live = await db.query<{ n: number }>(`select count(*)::int as n from oauth_grants where client_id = $1 and revoked_at is null`, [id]);
    await db.query(`delete from oauth_clients where id = $1`, [id]);
    await appendAudit(db, {
      actorUserId,
      action: "mcp.client_deleted",
      targetType: "oauth_client",
      targetId: id,
      before: {
        client: row.client_name,
        clientId: row.client_id,
        source: row.source,
        redirectUris: row.redirect_uris ?? [],
        liveGrants: Number(live.rows[0]?.n ?? 0),
      },
    });
    return true;
  });
}
