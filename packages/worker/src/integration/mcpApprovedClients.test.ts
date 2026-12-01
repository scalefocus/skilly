// Live-DB integration test for the worker's side of "MCP clients are approved by administrators"
// (SKILLY_SPEC.md §77.6, §77.3). Gated behind SKILLY_DB_E2E=1; requires a migrated Postgres at
// DATABASE_URL (migration 0116 applied).
//
// The worker's half is deliberately unchanged by §77, and that is what this pins against the real
// schema:
//   - a client approved by its identity URL exchanges a code and refreshes, with the URL compared
//     as an opaque string;
//   - a client that registered itself before §77 and was never approved STILL refreshes its
//     tokens (decision 7: nobody's working agent stops);
//   - housekeeping no longer deletes clients — an approved client nobody has used yet stays.
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import type { Pool } from "pg";
import { hashToken, pkceChallenge } from "@skilly/shared";
import { mcpHousekeeping, mcpOAuthRouter } from "../mcp/oauthRouter.js";
import { invalidateMcpSettingsCache } from "../mcp/settings.js";

const enabled = process.env.SKILLY_DB_E2E === "1";

const VERIFIER = "w".repeat(43);
const REDIRECT = "http://localhost:49152/callback";
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

async function fixtureUser(pool: Pool): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into users (entra_object_id, email, display_name, status)
     values ('mcp-approved-worker-oid', 'mcp-approved-worker@org', 'MCP approved worker', 'active')
     on conflict (entra_object_id) do update set status = 'active' returning id`,
  );
  return rows[0]!.id;
}

/** A grant with one live refresh token (and, optionally, one unconsumed authorization code). */
async function grantFor(pool: Pool, userId: string, clientDbId: string, opts: { code?: string; refresh: string }): Promise<string> {
  const grant = (await pool.query<{ id: string }>(`insert into oauth_grants (user_id, client_id) values ($1, $2) returning id`, [userId, clientDbId])).rows[0]!.id;
  await pool.query(
    `insert into oauth_tokens (grant_id, kind, hashed_token, expires_at) values ($1, 'refresh', $2, now() + interval '30 days')`,
    [grant, hashToken(opts.refresh)],
  );
  if (opts.code) {
    await pool.query(
      `insert into oauth_tokens (grant_id, kind, hashed_token, expires_at, code_challenge, redirect_uri)
       values ($1, 'code', $2, now() + interval '60 seconds', $3, $4)`,
      [grant, hashToken(opts.code), pkceChallenge(VERIFIER), REDIRECT],
    );
  }
  return grant;
}

test("worker + DB: identity-URL clients, unapproved older registrations and housekeeping (§77)", { skip: !enabled }, async () => {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const clientIds: string[] = [];
  try {
    invalidateMcpSettingsCache();
    const app = express();
    app.use(mcpOAuthRouter(pool));
    const user = await fixtureUser(pool);

    // ── A client approved by its identity URL ──────────────────────────────────────────────────
    const identity = `https://worker-test.example/oauth/${RUN}/client.json`;
    const approved = (await pool.query<{ id: string }>(
      `insert into oauth_clients (client_id, client_name, redirect_uris, source, approved_at, metadata_fetched_at)
       values ($1, 'Worker identity client', '{http://localhost/callback}', 'metadata', now(), now()) returning id`,
      [identity],
    )).rows[0]!.id;
    clientIds.push(approved);
    await grantFor(pool, user, approved, { code: `code-${RUN}`, refresh: `refresh-a-${RUN}` });

    const exchange = (clientId: string) =>
      request(app).post("/oauth/token").type("form").send({
        grant_type: "authorization_code",
        code: `code-${RUN}`,
        code_verifier: VERIFIER,
        redirect_uri: REDIRECT,
        client_id: clientId,
      });
    const wrong = await exchange(`${identity}/`);
    assert.equal(wrong.status, 400, "a trailing slash is another client");
    assert.equal(wrong.body.error, "invalid_grant");

    const first = await exchange(identity);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(first.body.access_token && first.body.refresh_token);

    const refreshed = await request(app).post("/oauth/token").type("form").send({ grant_type: "refresh_token", refresh_token: first.body.refresh_token });
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.notEqual(refreshed.body.refresh_token, first.body.refresh_token, "the refresh token rotates");

    // ── A client that registered itself before §77, never approved ─────────────────────────────
    const legacy = (await pool.query<{ id: string }>(
      `insert into oauth_clients (client_id, client_name, redirect_uris, source)
       values ($1, 'Worker legacy client', '{http://127.0.0.1/callback}', 'self_registered') returning id`,
      [`mcp_legacy_${RUN}`],
    )).rows[0]!.id;
    clientIds.push(legacy);
    await grantFor(pool, user, legacy, { refresh: `refresh-l-${RUN}` });
    const state = await pool.query<{ approved_at: Date | null }>(`select approved_at from oauth_clients where id = $1`, [legacy]);
    assert.equal(state.rows[0]!.approved_at, null, "the fixture is unapproved");

    const legacyRefresh = await request(app).post("/oauth/token").type("form").send({ grant_type: "refresh_token", refresh_token: `refresh-l-${RUN}` });
    assert.equal(legacyRefresh.status, 200, "an unapproved older registration keeps its connection");
    const again = await request(app).post("/oauth/token").type("form").send({ grant_type: "refresh_token", refresh_token: legacyRefresh.body.refresh_token });
    assert.equal(again.status, 200, "and keeps rotating");

    // Blocking is still the control that stops it.
    await pool.query(`update oauth_clients set blocked_at = now() where id = $1`, [legacy]);
    const blocked = await request(app).post("/oauth/token").type("form").send({ grant_type: "refresh_token", refresh_token: again.body.refresh_token });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.body.error, "invalid_client");

    // ── Housekeeping never deletes a client ────────────────────────────────────────────────────
    // The shape the old prune removed: never used, no grant, older than 7 days.
    const idle = (await pool.query<{ id: string }>(
      `insert into oauth_clients (client_id, client_name, redirect_uris, source, approved_at, created_at)
       values ($1, 'Worker idle client', '{http://localhost/callback}', 'manual', now(), now() - interval '30 days') returning id`,
      [`mcp_idle_${RUN}`],
    )).rows[0]!.id;
    clientIds.push(idle);
    const swept = await mcpHousekeeping(pool);
    assert.deepEqual(Object.keys(swept).sort(), ["pending", "tokens"]);
    const survivors = await pool.query(`select 1 from oauth_clients where id = any($1::uuid[])`, [clientIds]);
    assert.equal(survivors.rowCount, clientIds.length, "every client survives housekeeping");
  } finally {
    // Grants and tokens cascade with the client rows.
    await pool.query(`delete from oauth_clients where id = any($1::uuid[])`, [clientIds]).catch(() => {});
    await pool.end();
  }
});
