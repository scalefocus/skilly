// Live-DB integration tests for "MCP clients are approved by administrators" (SKILLY_SPEC.md §77).
// Gated behind SKILLY_DB_E2E=1; needs migrations through 0116. Run this file on its own:
//   SKILLY_DB_E2E=1 DATABASE_URL=… node --import tsx --test src/lib/mcpClients.dbtest.ts
//
// What it pins against the real schema:
//   - a client comes to exist only through createClient (by hand, or by its identity URL with the
//     document fetched again server-side), and every write leaves an audit row;
//   - an app tag moves between clients, and at most one client holds it;
//   - deleting a client removes its grants, tokens and pending consents;
//   - a client that registered itself before §77 is approved as it is, keeps its client_id, and
//     never has its return addresses edited;
//   - /oauth/authorize serves approved clients only, and writes its two system events once per
//     throttle window;
//   - migration 0116 against rows that look like a pre-release registry.
//
// No test fetches an identity document over the network: DNS and the transport are stubbed.
// Test files share one database and run in parallel, so every assertion is scoped to this run's
// own rows (the RUN suffix), never to a whole-table total.
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { BUILT_IN_MCP_CLIENTS, MCP_CLIENT_APPS, hashToken, type McpClientApp } from "@skilly/shared";
import { pool } from "./db";
import { adminMcpStatus, connectClients, createClient, deleteClient, previewIdentity, updateClient } from "./mcpClients";
import { __setIdentityFetchForTests, type IdentityResponse } from "./mcpIdentity";
import { __resetClientEventsForTests } from "./mcpClientEvents";
import { checkAuthorizeRequest, findClient, listConnections, stashAuthorizeRequest } from "./mcpOauth";
import { consentClientFailure } from "./consentPages";

const enabled = process.env.SKILLY_DB_E2E === "1";

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

/** Every client this file creates, so cleanup never touches another file's rows. */
const created: string[] = [];
const track = (id: string) => (created.push(id), id);

// Fixed users: audit_log.actor_user_id is an FK and the table is append-only, so the actor is
// upserted and left in place (never deleted in cleanup).
async function user(oid: string, name: string): Promise<string> {
  return (
    await pool.query<{ id: string }>(
      `insert into users (entra_object_id, email, display_name, status) values ($1, $2, $3, 'active')
       on conflict (entra_object_id) do update set status = 'active', display_name = excluded.display_name returning id`,
      [oid, `${oid}@org`, name],
    )
  ).rows[0]!.id;
}
const admin = () => user("mcp-clients-admin-oid", "MCP Clients Admin");
const member = () => user("mcp-clients-member-oid", "MCP Clients Member");

/** A row as the retired endpoint left it: registered itself, approved by nobody. */
async function seedSelfRegistered(name: string, uris: string[] = ["http://127.0.0.1:8976/callback"]): Promise<{ id: string; clientId: string }> {
  const clientId = `mcp_self_${RUN}_${created.length}`;
  const id = (
    await pool.query<{ id: string }>(
      `insert into oauth_clients (client_id, client_name, redirect_uris, source) values ($1, $2, $3, 'self_registered') returning id`,
      [clientId, name, uris],
    )
  ).rows[0]!.id;
  return { id: track(id), clientId };
}

async function manual(name: string, uris: string[] = ["http://localhost:8787/callback"], app?: McpClientApp) {
  const r = await createClient({ source: "manual", clientName: name, redirectUris: uris, ...(app ? { app } : {}) }, await admin());
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) throw new Error("unreachable");
  track(r.client.id);
  return r.client;
}

async function liveGrant(userId: string, clientDbId: string): Promise<string> {
  return (await pool.query<{ id: string }>(`insert into oauth_grants (user_id, client_id) values ($1, $2) returning id`, [userId, clientDbId])).rows[0]!.id;
}

async function lastAudit(action: string, targetId: string): Promise<{ actor_user_id: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null } | null> {
  const { rows } = await pool.query(
    `select actor_user_id, before, after from audit_log where action = $1 and target_type = 'oauth_client' and target_id = $2 order by seq desc limit 1`,
    [action, targetId],
  );
  return rows[0] ?? null;
}

// ── A stubbed identity document ─────────────────────────────────────────────────────────────────

interface Stub {
  requests: number;
}
function stubIdentity(url: string, doc: Record<string, unknown> | null, opts: { status?: number; addresses?: string[]; bodyBytes?: number } = {}): Stub {
  const calls: Stub = { requests: 0 };
  __setIdentityFetchForTests({
    resolve: async () => (opts.addresses ?? ["93.184.216.34"]).map((address) => ({ address, family: 4 })),
    transport: async (): Promise<IdentityResponse> => {
      calls.requests++;
      const payload = opts.bodyBytes ? new Uint8Array(opts.bodyBytes).fill(32) : new TextEncoder().encode(JSON.stringify(doc ?? { client_id: url }));
      return {
        status: opts.status ?? 200,
        body: (async function* () {
          yield payload;
        })(),
        close: () => {},
      };
    },
  });
  return calls;
}
const identityUrl = (slug: string) => `https://tool-${RUN}.example/oauth/${slug}.json`;
const identityDoc = (url: string, over: Record<string, unknown> = {}) => ({
  client_id: url,
  client_name: `Identity Tool ${RUN}`,
  client_uri: "https://tool.example",
  redirect_uris: ["http://127.0.0.1/callback", "https://tool.example/redirect", "http://evil.example/cb"],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"],
  response_types: ["code"],
  ...over,
});

// The identity fetch logs one line per call; keep the run quiet.
const realLog = console.log;
console.log = () => {};
afterEach(() => __setIdentityFetchForTests(undefined));
after(async () => {
  console.log = realLog;
  // Grants, tokens and pending consents cascade with the client rows.
  if (created.length) await pool.query(`delete from oauth_clients where id = any($1::uuid[])`, [created]).catch(() => {});
  await pool.end();
});

// ── Creating ────────────────────────────────────────────────────────────────────────────────────

test("a client added by hand gets an issued client ID, an approver and an audit row", { skip: !enabled }, async () => {
  const adminId = await admin();
  const c = await manual(`  Hand Tool ${RUN}  `, [" http://localhost:8787/callback ", "http://localhost:8787/callback", "cursor://x/oauth/callback"]);

  assert.match(c.clientId, /^mcp_[A-Za-z0-9_-]{24}$/);
  assert.equal(c.clientName, `Hand Tool ${RUN}`, "the name is trimmed");
  assert.equal(c.source, "manual");
  assert.equal(c.app, null);
  assert.deepEqual(c.redirectUris, [
    { uri: "http://localhost:8787/callback", leadsTo: "this computer", loopback: true },
    { uri: "cursor://x/oauth/callback", leadsTo: "the cursor: app", loopback: false },
  ]);
  assert.ok(c.approvedAt, "approved from creation");
  assert.deepEqual(c.approvedBy, { id: adminId, name: "MCP Clients Admin" });
  assert.equal(c.builtIn, false);
  assert.equal(c.blocked, false);
  assert.equal(c.liveGrants, 0);

  const audit = await lastAudit("mcp.client_approved", c.id);
  assert.ok(audit, "mcp.client_approved was written");
  assert.equal(audit.actor_user_id, adminId);
  assert.deepEqual(audit.after, {
    client: `Hand Tool ${RUN}`,
    clientId: c.clientId,
    source: "manual",
    app: null,
    redirectUris: ["http://localhost:8787/callback", "cursor://x/oauth/callback"],
  });

  // It is usable at once, and it is what /oauth/authorize reads.
  const found = await findClient(c.clientId);
  assert.equal(found?.approved, true);
  assert.equal(found?.source, "manual");
});

test("a client added by hand is validated: name, return addresses, tag and source", { skip: !enabled }, async () => {
  const adminId = await admin();
  const attempt = async (input: Record<string, unknown>) => {
    const r = await createClient(input, adminId);
    if (r.ok) track(r.client.id);
    return r.ok ? "ok" : `${r.status} ${r.error}`;
  };
  const ok = ["http://localhost/callback"];
  assert.equal(await attempt({ source: "manual", clientName: "", redirectUris: ok }), "422 invalid_name");
  assert.equal(await attempt({ source: "manual", clientName: "x".repeat(121), redirectUris: ok }), "422 invalid_name");
  assert.equal(await attempt({ source: "manual", clientName: String.fromCharCode(0x202e), redirectUris: ok }), "422 invalid_name");
  assert.equal(await attempt({ source: "manual", clientName: `V ${RUN}`, redirectUris: [] }), "422 invalid_redirect_uris");
  assert.equal(await attempt({ source: "manual", clientName: `V ${RUN}`, redirectUris: ["http://evil.example/cb"] }), "422 invalid_redirect_uris");
  assert.equal(await attempt({ source: "manual", clientName: `V ${RUN}`, redirectUris: ["javascript:alert(1)"] }), "422 invalid_redirect_uris");
  assert.equal(await attempt({ source: "manual", clientName: `V ${RUN}`, redirectUris: Array.from({ length: 17 }, (_, i) => `https://a.example/${i}`) }), "422 invalid_redirect_uris");
  assert.equal(await attempt({ source: "manual", clientName: `V ${RUN}`, redirectUris: ok, app: "emacs" }), "422 invalid_app");
  assert.equal(await attempt({ source: "self_registered", clientName: `V ${RUN}`, redirectUris: ok }), "422 invalid_source");
  assert.equal(await attempt({ clientName: `V ${RUN}`, redirectUris: ok }), "422 invalid_source");
  const left = await pool.query(`select 1 from oauth_clients where client_name = $1`, [`V ${RUN}`]);
  assert.equal(left.rowCount, 0, "a refused request writes no row");
});

test("a client approved by its identity URL: only ticked addresses the fetched document lists", { skip: !enabled }, async () => {
  const adminId = await admin();
  const url = identityUrl("approve");
  const calls = stubIdentity(url, identityDoc(url));

  // Preview writes nothing and reports every address with where it leads.
  const preview = await previewIdentity({ url });
  assert.equal(preview.ok, true);
  if (preview.ok) {
    assert.equal(preview.preview.clientId, url);
    assert.equal(preview.preview.clientName, `Identity Tool ${RUN}`);
    assert.deepEqual(
      preview.preview.redirectUris.map((r) => [r.uri, r.leadsTo, r.loopback, r.allowed]),
      [
        ["http://127.0.0.1/callback", "this computer", true, true],
        ["https://tool.example/redirect", "tool.example", false, true],
        ["http://evil.example/cb", "evil.example", false, false],
      ],
    );
  }
  assert.equal((await pool.query(`select 1 from oauth_clients where client_id = $1`, [url])).rowCount, 0, "preview writes nothing");

  // The browser's list is a set of ticks, never a source of addresses.
  const foreign = await createClient({ source: "metadata", url, redirectUris: ["http://127.0.0.1/callback", "https://attacker.example/cb"] }, adminId);
  assert.equal(foreign.ok, false);
  if (!foreign.ok) {
    assert.equal(foreign.status, 422);
    assert.equal(foreign.error, "invalid_redirect_uris");
    assert.match(String(foreign.detail), /does not list https:\/\/attacker\.example\/cb/);
  }
  const refused = await createClient({ source: "metadata", url, redirectUris: ["http://evil.example/cb"] }, adminId);
  assert.equal(refused.ok, false, "an address the rules refuse cannot be ticked");
  const none = await createClient({ source: "metadata", url, redirectUris: [] }, adminId);
  assert.equal(none.ok, false, "at least one address must be ticked");
  assert.equal((await pool.query(`select 1 from oauth_clients where client_id = $1`, [url])).rowCount, 0);

  // The server fetched the document AGAIN for the approval.
  const before = calls.requests;
  const ok = await createClient({ source: "metadata", url, redirectUris: ["http://127.0.0.1/callback"], app: null }, adminId);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  if (!ok.ok) return;
  track(ok.client.id);
  assert.equal(calls.requests, before + 1);
  assert.equal(ok.client.clientId, url, "the identity URL is the client_id");
  assert.equal(ok.client.source, "metadata");
  assert.equal(ok.client.clientName, `Identity Tool ${RUN}`, "the document's name");
  assert.deepEqual(ok.client.redirectUris.map((r) => r.uri), ["http://127.0.0.1/callback"], "only the ticked address");
  assert.ok(ok.client.metadataFetchedAt);
  assert.deepEqual(ok.client.approvedBy, { id: adminId, name: "MCP Clients Admin" });
  const row = await pool.query<{ client_uri: string | null }>(`select client_uri from oauth_clients where id = $1`, [ok.client.id]);
  assert.equal(row.rows[0]!.client_uri, "https://tool.example", "client_uri is stored, and never shown as the client's identity");

  // A second approval of the same URL is refused WITHOUT another outbound request.
  const again = await createClient({ source: "metadata", url, redirectUris: ["http://127.0.0.1/callback"] }, adminId);
  assert.equal(again.ok, false);
  if (!again.ok) {
    assert.equal(again.status, 409);
    assert.equal(again.error, "client_exists");
  }
  assert.equal(calls.requests, before + 1, "an existing URL is refused before any fetch");
});

test("an identity URL the admin may rename; a fetch that fails names its reason and writes nothing", { skip: !enabled }, async () => {
  const adminId = await admin();

  const named = identityUrl("named");
  stubIdentity(named, identityDoc(named));
  const ok = await createClient({ source: "metadata", url: named, redirectUris: ["http://127.0.0.1/callback"], clientName: `Renamed ${RUN}` }, adminId);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  if (ok.ok) {
    track(ok.client.id);
    assert.equal(ok.client.clientName, `Renamed ${RUN}`);
  }

  const reason = async (url: string, doc: Record<string, unknown> | null, opts: Parameters<typeof stubIdentity>[2] = {}) => {
    const calls = stubIdentity(url, doc, opts);
    const r = await createClient({ source: "metadata", url, redirectUris: ["http://127.0.0.1/callback"] }, adminId);
    if (r.ok) track(r.client.id);
    return { answer: r.ok ? "ok" : `${r.status} ${r.error}`, requests: calls.requests };
  };
  const u = identityUrl("failing");

  // A host on a private address is refused BEFORE any request leaves.
  for (const addresses of [["10.0.0.5"], ["169.254.169.254"], ["127.0.0.1"], ["93.184.216.34", "192.168.1.9"]]) {
    assert.deepEqual(await reason(u, identityDoc(u), { addresses }), { answer: "422 blocked_host", requests: 0 }, addresses.join(","));
  }
  assert.deepEqual(await reason("https://localhost/client.json", null), { answer: "422 blocked_host", requests: 0 });
  assert.deepEqual(await reason("http://tool.example/client.json", null), { answer: "422 not_https", requests: 0 });

  // A redirect answer is refused, not followed; an oversized body is refused.
  assert.deepEqual(await reason(u, identityDoc(u), { status: 302 }), { answer: "422 redirected", requests: 1 });
  assert.deepEqual(await reason(u, identityDoc(u), { bodyBytes: 80 * 1024 }), { answer: "422 too_large", requests: 1 });
  assert.equal((await reason(u, identityDoc(u), { status: 404 })).answer, "422 unreachable");
  assert.equal((await reason(u, identityDoc(u, { client_id: `${u}/` }))).answer, "422 client_id_mismatch");
  assert.equal((await reason(u, identityDoc(u, { token_endpoint_auth_method: "client_secret_basic" }))).answer, "422 confidential_client");
  assert.equal((await reason(u, identityDoc(u, { redirect_uris: ["http://evil.example/cb"] }))).answer, "422 no_usable_redirect");
  assert.equal((await reason(u, identityDoc(u, { client_name: "" }))).answer, "422 missing_field");

  assert.equal((await pool.query(`select 1 from oauth_clients where client_id = $1`, [u])).rowCount, 0, "no failed approval wrote a row");
});

// ── The app tag ─────────────────────────────────────────────────────────────────────────────────

test("an app tag moves between clients, and at most one client holds it", { skip: !enabled }, async () => {
  const adminId = await admin();
  const holders = async () => (await pool.query<{ id: string }>(`select id from oauth_clients where app = 'cursor'`)).rows.map((r) => r.id);
  // Whoever holds the tag now (the built-in Cursor entry) gets it back at the end.
  const original = (await pool.query<{ id: string; client_name: string; client_id: string }>(`select id, client_name, client_id from oauth_clients where app = 'cursor'`)).rows[0] ?? null;
  try {
    const a = await manual(`Tag A ${RUN}`, ["http://localhost:8787/callback"], "cursor");
    assert.equal(a.app, "cursor");
    assert.deepEqual(await holders(), [a.id], "creating with a tag takes it from the client that had it");
    if (original) {
      const audit = await lastAudit("mcp.client_approved", a.id);
      assert.deepEqual(audit?.after?.tagMovedFrom, { client: original.client_name, clientId: original.client_id }, "the audit row names the client the tag left");
    }

    const b = await manual(`Tag B ${RUN}`);
    const moved = await updateClient(b.id, { app: "cursor" }, adminId);
    assert.equal(moved.ok, true, JSON.stringify(moved));
    assert.deepEqual(await holders(), [b.id]);
    const audit = await lastAudit("mcp.client_updated", b.id);
    assert.deepEqual(audit?.before, { client: `Tag B ${RUN}`, clientId: b.clientId, app: null });
    assert.deepEqual(audit?.after, { app: "cursor", tagMovedFrom: { client: `Tag A ${RUN}`, clientId: a.clientId } });

    // The MCP page now renders Cursor's block from B.
    assert.deepEqual((await connectClients()).cursor, { source: "manual", blocked: false, clientId: b.clientId });

    const cleared = await updateClient(b.id, { app: null }, adminId);
    assert.equal(cleared.ok, true);
    assert.deepEqual(await holders(), []);
    assert.equal((await connectClients()).cursor, null, "no client holds the tag, so the block has no client");

    const bad = await updateClient(b.id, { app: "emacs" }, adminId);
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.error, "invalid_app");
  } finally {
    await pool.query(`update oauth_clients set app = null where app = 'cursor'`);
    if (original) await pool.query(`update oauth_clients set app = 'cursor' where id = $1`, [original.id]);
  }
});

// ── Editing, refreshing, approving ──────────────────────────────────────────────────────────────

test("editing a client entered by hand: name and return addresses, with before and after audited", { skip: !enabled }, async () => {
  const adminId = await admin();
  const c = await manual(`Edit ${RUN}`, ["http://localhost:8787/callback"]);

  const r = await updateClient(c.id, { clientName: ` Edited ${RUN} `, redirectUris: ["http://localhost:8787/callback", "https://tool.example/cb"] }, adminId);
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) return;
  assert.equal(r.client.clientId, c.clientId, "editing never changes the client ID");
  assert.equal(r.client.clientName, `Edited ${RUN}`);
  assert.deepEqual(r.client.redirectUris.map((x) => x.uri), ["http://localhost:8787/callback", "https://tool.example/cb"]);

  const audit = await lastAudit("mcp.client_updated", c.id);
  assert.deepEqual(audit?.before, { client: `Edit ${RUN}`, clientId: c.clientId, redirectUris: ["http://localhost:8787/callback"] });
  assert.deepEqual(audit?.after, { client: `Edited ${RUN}`, redirectUris: ["http://localhost:8787/callback", "https://tool.example/cb"] });

  const answer = async (patch: Record<string, unknown>) => {
    const x = await updateClient(c.id, patch, adminId);
    return x.ok ? "ok" : `${x.status} ${x.error}`;
  };
  assert.equal(await answer({}), "422 nothing_to_change");
  assert.equal(await answer({ clientName: "" }), "422 invalid_name");
  assert.equal(await answer({ redirectUris: ["http://evil.example/cb"] }), "422 invalid_redirect_uris");
  assert.equal(await answer({ approved: true }), "422 already_approved");
  assert.equal(await answer({ approved: false }), "422 invalid_approved");
  assert.equal((await updateClient("00000000-0000-4000-8000-000000000000", { clientName: "x" }, adminId)).ok, false);
  assert.equal((await updateClient("not-a-uuid", { clientName: "x" }, adminId)).ok, false);

  // A refused edit changed nothing.
  assert.deepEqual((await findClient(c.clientId))?.redirectUris, ["http://localhost:8787/callback", "https://tool.example/cb"]);
});

test("refreshing a client approved by its identity URL: a new fetch, and the snapshot survives a failure", { skip: !enabled }, async () => {
  const adminId = await admin();
  const url = identityUrl("refresh");
  stubIdentity(url, identityDoc(url));
  const made = await createClient({ source: "metadata", url, redirectUris: ["http://127.0.0.1/callback", "https://tool.example/redirect"] }, adminId);
  assert.equal(made.ok, true, JSON.stringify(made));
  if (!made.ok) return;
  const c = made.client;
  track(c.id);
  await pool.query(`update oauth_clients set metadata_fetched_at = now() - interval '30 days' where id = $1`, [c.id]);

  // The vendor changed its document: one address gone, one added.
  const changed = identityDoc(url, { redirect_uris: ["http://127.0.0.1/callback", "http://localhost/callback"] });
  stubIdentity(url, changed);
  const preview = await previewIdentity({ id: c.id });
  assert.equal(preview.ok, true);
  if (preview.ok) {
    assert.deepEqual(preview.preview.current, ["http://127.0.0.1/callback", "https://tool.example/redirect"]);
    assert.deepEqual(preview.preview.redirectUris.map((r) => r.uri), ["http://127.0.0.1/callback", "http://localhost/callback"]);
  }

  // An address the document no longer lists cannot stay ticked.
  const stale = await updateClient(c.id, { redirectUris: ["http://127.0.0.1/callback", "https://tool.example/redirect"] }, adminId);
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.error, "invalid_redirect_uris");

  const ok = await updateClient(c.id, { redirectUris: ["http://127.0.0.1/callback", "http://localhost/callback"] }, adminId);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  if (!ok.ok) return;
  assert.deepEqual(ok.client.redirectUris.map((r) => r.uri), ["http://127.0.0.1/callback", "http://localhost/callback"]);
  assert.ok(Date.now() - new Date(String(ok.client.metadataFetchedAt)).getTime() < 60_000, "metadata_fetched_at is stamped by the refresh");
  const audit = await lastAudit("mcp.client_updated", c.id);
  assert.deepEqual(audit?.after, { redirectUris: ["http://127.0.0.1/callback", "http://localhost/callback"], refreshed: true });

  // The document stops validating: the snapshot stays as it is and the admin is told why.
  stubIdentity(url, identityDoc(url, { client_id: "https://someone-else.example/client.json" }));
  const broken = await updateClient(c.id, { redirectUris: ["http://127.0.0.1/callback"] }, adminId);
  assert.equal(broken.ok, false);
  if (!broken.ok) assert.equal(broken.error, "client_id_mismatch");
  assert.deepEqual((await findClient(url))?.redirectUris, ["http://127.0.0.1/callback", "http://localhost/callback"], "the snapshot is unchanged");

  // Only a client approved by its identity URL can be refreshed.
  const hand = await manual(`Not refreshable ${RUN}`);
  const no = await previewIdentity({ id: hand.id });
  assert.equal(no.ok, false);
  if (!no.ok) assert.equal(no.status, 422);
  assert.equal((await previewIdentity({ id: "00000000-0000-4000-8000-000000000000" })).ok, false);
});

test("a client that registered itself is approved as it is: same client ID, addresses never edited", { skip: !enabled }, async () => {
  const adminId = await admin();
  const memberId = await member();
  const rlo = String.fromCharCode(0x202e);
  const seeded = await seedSelfRegistered(`Old${rlo} Connector ${RUN}`, ["https://claude.ai/api/mcp/auth_callback"]);
  const grantId = await liveGrant(memberId, seeded.id);

  // Before approval nothing about it can be edited.
  const answer = async (patch: Record<string, unknown>) => {
    const x = await updateClient(seeded.id, patch, adminId);
    return x.ok ? "ok" : `${x.status} ${x.error}`;
  };
  assert.equal(await answer({ clientName: "Renamed" }), "422 not_approved");
  assert.equal(await answer({ app: "claude" }), "422 not_approved");
  assert.equal(await answer({ redirectUris: ["http://localhost/callback"] }), "422 not_approved");
  assert.equal(await answer({ approved: true, redirectUris: ["http://localhost/callback"] }), "422 redirect_uris_fixed");

  const r = await updateClient(seeded.id, { approved: true }, adminId);
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) return;
  assert.equal(r.client.clientId, seeded.clientId, "nobody reconnects: the client ID is the same");
  assert.equal(r.client.source, "self_registered");
  assert.ok(r.client.approvedAt);
  assert.deepEqual(r.client.approvedBy, { id: adminId, name: "MCP Clients Admin" });
  assert.equal(r.client.builtIn, false);
  assert.equal(r.client.clientName, `Old Connector ${RUN}`, "the self-declared name is cleaned when an admin vouches for it");
  assert.equal(r.client.liveGrants, 1);

  // The connection it had is untouched.
  const grant = await pool.query<{ revoked_at: Date | null }>(`select revoked_at from oauth_grants where id = $1`, [grantId]);
  assert.equal(grant.rows[0]!.revoked_at, null);

  const audit = await lastAudit("mcp.client_approved", seeded.id);
  assert.equal(audit?.actor_user_id, adminId);
  assert.deepEqual(audit?.after, {
    client: `Old Connector ${RUN}`,
    clientId: seeded.clientId,
    source: "self_registered",
    app: null,
    redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
  });

  // Once approved: the name and the tag, never the addresses. Approving again is a no-op.
  assert.equal(await answer({ redirectUris: ["http://localhost/callback"] }), "422 redirect_uris_fixed");
  assert.equal(await answer({ clientName: `Renamed ${RUN}` }), "ok");
  assert.equal(await answer({ approved: true }), "ok");
  assert.deepEqual((await findClient(seeded.clientId))?.redirectUris, ["https://claude.ai/api/mcp/auth_callback"]);
});

// ── Deleting ────────────────────────────────────────────────────────────────────────────────────

test("deleting a client removes its grants, tokens and pending consents, and audits the live count", { skip: !enabled }, async () => {
  const adminId = await admin();
  const memberId = await member();
  const c = await manual(`Delete ${RUN}`, ["http://127.0.0.1:8976/callback"]);
  const found = await findClient(c.clientId);
  assert.ok(found);

  const live = await liveGrant(memberId, c.id);
  const revoked = (await pool.query<{ id: string }>(`insert into oauth_grants (user_id, client_id, revoked_at) values ($1, $2, now()) returning id`, [adminId, c.id])).rows[0]!.id;
  const access = `access-${RUN}`;
  await pool.query(`insert into oauth_tokens (grant_id, kind, hashed_token, expires_at) values ($1, 'access', $2, now() + interval '1 hour')`, [live, hashToken(access)]);
  await pool.query(`insert into oauth_tokens (grant_id, kind, hashed_token, expires_at) values ($1, 'refresh', $2, now() + interval '30 days')`, [live, hashToken(`refresh-${RUN}`)]);
  const pending = await stashAuthorizeRequest(memberId, found, {
    clientId: c.clientId,
    redirectUri: "http://127.0.0.1:8976/callback",
    state: null,
    codeChallenge: CHALLENGE,
    codeChallengeMethod: "S256",
    resource: null,
    scope: null,
  });

  assert.equal(await deleteClient(c.id, adminId), true);

  assert.equal(await findClient(c.clientId), null);
  assert.equal((await pool.query(`select 1 from oauth_grants where id = any($1::uuid[])`, [[live, revoked]])).rowCount, 0, "grants go with the client");
  assert.equal((await pool.query(`select 1 from oauth_tokens where grant_id = $1`, [live])).rowCount, 0, "no working token is left behind");
  assert.equal((await pool.query(`select 1 from oauth_tokens where hashed_token = $1`, [hashToken(access)])).rowCount, 0);
  assert.equal((await pool.query(`select 1 from oauth_pending_authorizations where id = $1`, [pending])).rowCount, 0, "pending consents go too");

  const audit = await lastAudit("mcp.client_deleted", c.id);
  assert.equal(audit?.actor_user_id, adminId);
  assert.deepEqual(audit?.before, {
    client: `Delete ${RUN}`,
    clientId: c.clientId,
    source: "manual",
    redirectUris: ["http://127.0.0.1:8976/callback"],
    liveGrants: 1,
  });

  assert.equal(await deleteClient(c.id, adminId), false, "a second delete finds nothing");
  assert.equal(await deleteClient("not-a-uuid", adminId), false);
});

// ── The lists the UI reads ──────────────────────────────────────────────────────────────────────

test("the Administration lists: approved clients, and the ones that registered themselves", { skip: !enabled }, async () => {
  const memberId = await member();
  const approved = await manual(`Listed ${RUN}`, ["http://localhost:8787/callback", "https://tool.example/cb"]);
  await liveGrant(memberId, approved.id);
  const pending = await seedSelfRegistered(`Unreviewed ${RUN}`, ["http://127.0.0.1:1/callback", "https://old.example/cb"]);

  const status = await adminMcpStatus();
  const mine = status.approvedClients.find((c) => c.id === approved.id);
  assert.ok(mine, "an approved client is listed as approved");
  assert.equal(mine.liveGrants, 1);
  assert.deepEqual(mine.redirectUris, [
    { uri: "http://localhost:8787/callback", leadsTo: "this computer", loopback: true },
    { uri: "https://tool.example/cb", leadsTo: "tool.example", loopback: false },
  ]);
  assert.equal(status.approvedClients.some((c) => c.id === pending.id), false);
  assert.ok(status.approvedClients.every((c) => c.approvedAt != null));

  const theirs = status.unreviewedClients.find((c) => c.id === pending.id);
  assert.ok(theirs, "a client that registered itself is listed apart");
  assert.equal(theirs.approvedAt, null);
  assert.equal(theirs.approvedBy, null);
  assert.equal(theirs.builtIn, false);
  assert.equal(theirs.source, "self_registered");
  assert.equal(status.unreviewedClients.some((c) => c.id === approved.id), false);
  assert.ok(status.unreviewedClients.every((c) => c.approvedAt == null && c.source === "self_registered"));
  assert.ok(status.unreviewedTotal >= status.unreviewedClients.length);
  assert.ok(status.unreviewedClients.length <= 200);

  // The four documented tools lead the approved list, in the order the MCP page shows them.
  const tagged = status.approvedClients.filter((c) => c.app != null).map((c) => c.app as McpClientApp);
  assert.deepEqual(tagged, MCP_CLIENT_APPS.filter((a) => tagged.includes(a)));
  const firstUntagged = status.approvedClients.findIndex((c) => c.app == null);
  assert.ok(firstUntagged === -1 || firstUntagged >= tagged.length, "tagged clients come first");
});

test("what the MCP page reads: tagged tools, other usable clients, and nothing unapproved or blocked", { skip: !enabled }, async () => {
  const adminId = await admin();
  const other = await manual(`Other ${RUN}`, ["http://localhost:9000/cb"]);
  const blocked = await manual(`Blocked ${RUN}`);
  await pool.query(`update oauth_clients set blocked_at = now() where id = $1`, [blocked.id]);
  const unapproved = await seedSelfRegistered(`Hidden ${RUN}`);
  const url = identityUrl("page");
  stubIdentity(url, identityDoc(url));
  const identified = await createClient({ source: "metadata", url, redirectUris: ["http://127.0.0.1/callback"] }, adminId);
  assert.equal(identified.ok, true);
  if (identified.ok) track(identified.client.id);

  const clients = await connectClients();
  // A client ID is shown for a client entered by hand, with its return addresses as text…
  assert.deepEqual(clients.others.find((c) => c.clientName === `Other ${RUN}`), {
    clientName: `Other ${RUN}`,
    source: "manual",
    clientId: other.clientId,
    redirectUris: ["http://localhost:9000/cb"],
  });
  // …and never for one approved by its identity URL: the tool presents itself.
  assert.deepEqual(clients.others.find((c) => c.clientName === `Identity Tool ${RUN}`), { clientName: `Identity Tool ${RUN}`, source: "metadata" });
  assert.equal(clients.others.some((c) => c.clientName === `Blocked ${RUN}`), false, "a blocked client with no tag is not offered");
  assert.equal(clients.others.some((c) => c.clientId === unapproved.clientId), false, "an unapproved client is not offered");

  // Each tagged entry is null or { source, blocked, clientId? } — clientId unless it is a metadata one.
  for (const app of MCP_CLIENT_APPS) {
    const c = clients[app];
    if (!c) continue;
    assert.equal(typeof c.blocked, "boolean", app);
    assert.equal("clientId" in c, c.source !== "metadata", app);
  }
});

test("a connection through an unapproved older registration is marked as such", { skip: !enabled }, async () => {
  const memberId = await member();
  const old = await seedSelfRegistered(`Older ${RUN}`);
  const fine = await manual(`Newer ${RUN}`);
  await pool.query(`delete from oauth_grants where user_id = $1 and client_id = any($2::uuid[])`, [memberId, [old.id, fine.id]]);
  const g1 = await liveGrant(memberId, old.id);
  const g2 = await liveGrant(memberId, fine.id);

  const mine = (await listConnections(memberId)).filter((c) => c.grantId === g1 || c.grantId === g2);
  assert.equal(mine.find((c) => c.grantId === g1)?.unreviewed, true);
  assert.equal(mine.find((c) => c.grantId === g2)?.unreviewed, false);
  assert.equal("clientUri" in mine[0]!, false, "nothing the client declared about itself is returned");
});

// ── /oauth/authorize serves approved clients only (§77.6) ───────────────────────────────────────

function authorizeParams(clientId: string, redirectUri: string, extra: Record<string, string> = {}): URLSearchParams {
  return new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    state: "db-state",
    ...extra,
  });
}
async function events(code: string, needle: string): Promise<Array<{ status: number; source: string; route: string; path: string; message: string | null }>> {
  const { rows } = await pool.query(
    `select status, source, route, path, message from system_event where error_code = $1 and message like '%' || $2 || '%' order by created_at`,
    [code, needle],
  );
  return rows;
}

test("authorize: an identity URL nobody approved gets its own page, and one system event per hour", { skip: !enabled }, async () => {
  __resetClientEventsForTests();
  const url = identityUrl("unapproved");

  for (let i = 0; i < 3; i++) {
    const check = await checkAuthorizeRequest(authorizeParams(url, "http://localhost:49152/callback"));
    assert.equal(check.ok, false);
    if (check.ok) return;
    assert.equal(check.lead, "This client isn't approved on this registry.");
    assert.equal(check.error, "Ask a platform administrator to approve it on the Administration page:");
    assert.equal(check.printed, url, "the URL is printed so an admin can approve it");
  }
  const rows = await events("mcp_client_not_approved", url);
  assert.equal(rows.length, 1, "three refusals, one event");
  assert.deepEqual({ status: rows[0]!.status, source: rows[0]!.source, route: rows[0]!.route, path: rows[0]!.path }, {
    status: 400,
    source: "web",
    route: "/oauth/authorize",
    path: "/oauth/authorize",
  });
  assert.match(String(rows[0]!.message), /reason=unknown_url/);

  // A very long URL is printed and logged cut to 200 characters.
  const long = `${identityUrl("long")}?${"x".repeat(400)}`;
  const check = await checkAuthorizeRequest(authorizeParams(long, "http://localhost:49152/callback"));
  assert.equal(check.ok, false);
  if (!check.ok) assert.equal(check.printed?.length, 200);
});

test("authorize: an unknown opaque ID is not registered here, and is not logged", { skip: !enabled }, async () => {
  __resetClientEventsForTests();
  const id = `mcp_never_issued_${RUN}`;
  const check = await checkAuthorizeRequest(authorizeParams(id, "http://localhost:49152/callback"));
  assert.equal(check.ok, false);
  if (check.ok) return;
  assert.equal(check.lead, "This client isn't registered here.");
  assert.equal(check.error, "Remove skilly from your MCP client and add it again from the MCP page.");
  assert.equal(check.printed, undefined);
  assert.equal((await events("mcp_client_not_approved", id)).length, 0);
});

test("authorize: a client that registered itself and was never approved cannot start a sign-in", { skip: !enabled }, async () => {
  __resetClientEventsForTests();
  const adminId = await admin();
  const old = await seedSelfRegistered(`Refused ${RUN}`, ["http://127.0.0.1:8976/callback"]);
  const params = () => authorizeParams(old.clientId, "http://127.0.0.1:8976/callback");

  for (let i = 0; i < 2; i++) {
    const check = await checkAuthorizeRequest(params());
    assert.equal(check.ok, false);
    if (check.ok) return;
    assert.equal(check.lead, "This client registered itself before this registry required administrator approval");
    assert.match(check.error, /^, so it can't be used to sign in\. Remove skilly from your MCP client and add it again from the MCP page\.$/);
  }
  const rows = await events("mcp_client_not_approved", old.clientId);
  assert.equal(rows.length, 1);
  assert.match(String(rows[0]!.message), /reason=unreviewed/);

  // The consent submit refuses it too, should a request ever get that far.
  assert.equal(consentClientFailure(await findClient(old.clientId)), "unknownClient");

  // Approved, the very same request passes — nobody re-registers anything.
  assert.equal((await updateClient(old.id, { approved: true }, adminId)).ok, true);
  const ok = await checkAuthorizeRequest(params());
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(consentClientFailure(await findClient(old.clientId)), null);
});

test("authorize: a blocked client is refused, approved or not", { skip: !enabled }, async () => {
  const c = await manual(`Blocked authorize ${RUN}`, ["http://localhost:8787/callback"]);
  await pool.query(`update oauth_clients set blocked_at = now() where id = $1`, [c.id]);
  const check = await checkAuthorizeRequest(authorizeParams(c.clientId, "http://localhost:8787/callback"));
  assert.equal(check.ok, false);
  if (!check.ok) assert.match(check.error, /blocked by an administrator/);
  assert.equal(consentClientFailure(await findClient(c.clientId)), "blockedClient");
});

test("authorize: an approved client passes, with localhost and 127.0.0.1 each matched for itself", { skip: !enabled }, async () => {
  __resetClientEventsForTests();
  // Claude Code's own addresses: no port, because it binds a free one.
  const c = await manual(`Approved authorize ${RUN}`, ["http://localhost/callback", "https://tool.example/cb"]);

  const ok = await checkAuthorizeRequest(authorizeParams(c.clientId, "http://localhost:49152/callback"));
  assert.equal(ok.ok, true, JSON.stringify(ok));
  if (!ok.ok) return;
  assert.equal(ok.client.clientName, `Approved authorize ${RUN}`);
  assert.equal(ok.client.approved, true);
  assert.equal(ok.request.redirectUri, "http://localhost:49152/callback");
  assert.equal((await checkAuthorizeRequest(authorizeParams(c.clientId, "https://tool.example/cb"))).ok, true);

  // `localhost` was approved; `127.0.0.1` was not. A mismatch is a page, and one event.
  for (let i = 0; i < 2; i++) {
    const wrong = await checkAuthorizeRequest(authorizeParams(c.clientId, "http://127.0.0.1:49152/callback?token=should-not-be-logged"));
    assert.equal(wrong.ok, false);
    if (!wrong.ok) assert.match(wrong.error, /does not match the return addresses approved for this client/);
  }
  const rows = await events("mcp_client_redirect_mismatch", c.clientId);
  assert.equal(rows.length, 1, "two mismatches, one event");
  assert.equal(rows[0]!.status, 400);
  assert.equal(rows[0]!.source, "web");
  assert.match(String(rows[0]!.message), /sent http:\/\/127\.0\.0\.1:49152\/callback$/);
  assert.doesNotMatch(String(rows[0]!.message), /should-not-be-logged/, "a query string is never logged");

  // The rest of the request is still checked after the client.
  const noPkce = authorizeParams(c.clientId, "http://localhost:49152/callback");
  noPkce.delete("code_challenge");
  const refused = await checkAuthorizeRequest(noPkce);
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.match(refused.error, /PKCE is required/);
});

// The client is judged BEFORE the rest of the request, so a broken request from an unapproved
// client is told about the client, not about its parameters.
test("authorize: the client is checked first", { skip: !enabled }, async () => {
  __resetClientEventsForTests();
  const old = await seedSelfRegistered(`First ${RUN}`);
  const broken = new URLSearchParams({ client_id: old.clientId });
  const check = await checkAuthorizeRequest(broken);
  assert.equal(check.ok, false);
  if (!check.ok) assert.match(String(check.lead), /registered itself before/);
});

// ── Migration 0116 ──────────────────────────────────────────────────────────────────────────────

test("migration 0116: unconnected registrations go, connected ones stay unapproved, four built-ins exist", { skip: !enabled }, async () => {
  const adminId = await admin();
  const memberId = await member();
  const sql = await readFile(fileURLToPath(new URL("../../../../db/migrations/0116_mcp_approved_clients.sql", import.meta.url)), "utf8");

  // Rows as they were BEFORE the migration: no source at all. The column is NOT NULL now, so the
  // test lifts that for a moment; the migration itself puts it back.
  const pre = async (label: string) =>
    (
      await pool.query<{ id: string }>(
        `insert into oauth_clients (client_id, client_name, redirect_uris, source) values ($1, $2, '{http://127.0.0.1:8976/callback}', null) returning id`,
        [`mcp_pre_${label}_${RUN}`, `Pre ${label} ${RUN}`],
      )
    ).rows[0]!.id;

  const builtInIds = BUILT_IN_MCP_CLIENTS.filter((b) => b.identityUrl).map((b) => b.identityUrl as string);
  const builtInRows = () =>
    pool.query<{ id: string; client_id: string; client_name: string; source: string; app: string | null; redirect_uris: string[]; approved_at: Date | null; approved_by_user_id: string | null }>(
      `select id, client_id, client_name, source, app, redirect_uris, approved_at, approved_by_user_id
         from oauth_clients where app = any($1::text[]) or client_id = any($2::text[])`,
      [MCP_CLIENT_APPS as readonly string[], builtInIds],
    );

  let never = "";
  let live = "";
  let revokedOnly = "";
  try {
    await pool.query(`alter table oauth_clients alter column source drop not null`);
    never = await pre("never");
    live = await pre("live");
    revokedOnly = await pre("revoked");
    track(live);
    track(revokedOnly);
    await liveGrant(memberId, live);
    await pool.query(`insert into oauth_grants (user_id, client_id, revoked_at) values ($1, $2, now())`, [adminId, revokedOnly]);

    // The built-in step is only exercised from scratch when no one is connected through a built-in
    // entry — on a developer's own database those rows may carry real connections.
    const existing = await builtInRows();
    const inUse = existing.rows.length
      ? Number((await pool.query<{ n: number }>(`select count(*)::int as n from oauth_grants where client_id = any($1::uuid[])`, [existing.rows.map((r) => r.id)])).rows[0]!.n)
      : 0;
    const fromScratch = inUse === 0;
    if (fromScratch && existing.rows.length) await pool.query(`delete from oauth_clients where id = any($1::uuid[])`, [existing.rows.map((r) => r.id)]);

    await pool.query(sql);

    // (b) a registration nobody ever connected is deleted.
    assert.equal((await pool.query(`select 1 from oauth_clients where id = $1`, [never])).rowCount, 0, "never granted: deleted");
    // (c) the others stay, as self_registered and NOT approved, with their grants untouched.
    for (const [id, label] of [[live, "a live grant"], [revokedOnly, "only a revoked grant"]] as const) {
      const row = (await pool.query<{ source: string; approved_at: Date | null; app: string | null }>(`select source, approved_at, app from oauth_clients where id = $1`, [id])).rows[0];
      assert.ok(row, `${label}: kept`);
      assert.equal(row.source, "self_registered", label);
      assert.equal(row.approved_at, null, `${label}: not approved`);
      assert.equal(row.app, null, label);
    }
    assert.equal((await pool.query(`select 1 from oauth_grants where client_id = $1 and revoked_at is null`, [live])).rowCount, 1, "the live connection survives");

    // The column is NOT NULL again, with no default; the prune index is gone.
    const col = (await pool.query<{ is_nullable: string; column_default: string | null }>(
      `select is_nullable, column_default from information_schema.columns where table_name = 'oauth_clients' and column_name = 'source'`,
    )).rows[0]!;
    assert.deepEqual(col, { is_nullable: "NO", column_default: null });
    assert.equal((await pool.query(`select 1 from pg_indexes where indexname = 'idx_oauth_clients_pruning'`)).rowCount, 0);

    // (d) the four built-in clients, mirrored from BUILT_IN_MCP_CLIENTS.
    const after = (await builtInRows()).rows;
    for (const b of BUILT_IN_MCP_CLIENTS) {
      const rows = after.filter((r) => r.app === b.app);
      assert.equal(rows.length, 1, `exactly one client holds the ${b.app} tag`);
      if (!fromScratch) continue;
      const row = rows[0]!;
      assert.equal(row.client_name, b.name, b.app);
      assert.equal(row.source, b.source, b.app);
      assert.deepEqual(row.redirect_uris, [...b.redirectUris], b.app);
      assert.ok(row.approved_at, `${b.app}: approved`);
      assert.equal(row.approved_by_user_id, null, `${b.app}: no approving user — the release shipped it`);
      if (b.identityUrl) assert.equal(row.client_id, b.identityUrl, b.app);
      else assert.match(row.client_id, /^mcp_[0-9a-f]{24}$/, `${b.app}: an ID issued by the migration`);
    }
    if (fromScratch) {
      const status = await adminMcpStatus();
      const shipped = status.approvedClients.filter((c) => c.builtIn && c.app != null);
      assert.deepEqual(shipped.map((c) => c.app), [...MCP_CLIENT_APPS], "all four are listed as built-in, in page order");
      // Claude Code and VS Code connect with the server URL alone; Cursor and Claude take an ID.
      const page = await connectClients();
      assert.deepEqual(page.claude_code, { source: "metadata", blocked: false });
      assert.deepEqual(page.vscode, { source: "metadata", blocked: false });
      assert.match(String(page.cursor?.clientId), /^mcp_[0-9a-f]{24}$/);
      assert.match(String(page.claude?.clientId), /^mcp_[0-9a-f]{24}$/);
    }

    // Safe to re-run: nothing is duplicated, issued IDs do not change, kept rows stay unapproved.
    const idsBefore = after.map((r) => `${r.app}:${r.client_id}`).sort();
    await pool.query(sql);
    const again = (await builtInRows()).rows;
    assert.deepEqual(again.map((r) => `${r.app}:${r.client_id}`).sort(), idsBefore);
    assert.equal((await pool.query(`select 1 from oauth_clients where id = any($1::uuid[]) and approved_at is null`, [[live, revokedOnly]])).rowCount, 2);
  } finally {
    // Leave the schema as the migration leaves it, whatever happened above.
    await pool.query(`delete from oauth_clients where source is null`).catch(() => {});
    await pool.query(`alter table oauth_clients alter column source set not null`).catch(() => {});
  }
});
