-- 0116: MCP clients are approved by administrators (SKILLY_SPEC.md §77).
--
-- A security review reported unauthenticated OAuth client registration: POST /oauth/register gave
-- any caller a working client_id for a client whose name and return address the caller chose. From
-- this release nothing registers itself. A platform admin approves each client, and
-- /oauth/authorize serves approved clients only.
--
-- What this migration does (§77.8, §77.11):
--   (a) gives every oauth_clients row a SOURCE, an optional APP TAG and an APPROVAL;
--   (b) deletes every existing client that never had a grant — nobody ever approved a connection
--       for those;
--   (c) keeps every other existing client as `self_registered`, NOT approved: its connections keep
--       working (tokens validate and refresh), but it accepts no new sign-in until an admin
--       approves it;
--   (d) inserts the four built-in clients, approved, with no approving user;
--   (e) drops the index that served the worker's prune of unused registrations, which is gone.
--
-- Safe to re-run. Steps (b) and (c) act only on rows whose source is still NULL, which can exist
-- only before the first run. Step (d) skips a tool whose tag is already held or whose client_id
-- already exists — so on a database that lost its _schema_migrations table, a built-in entry an
-- admin DELETED comes back. That is the one re-run effect; an admin deletes it again.
--
-- A migration has no actor, so neither the deletions nor the built-in entries have audit rows.
-- This file is their record.
--
-- The built-in values are the vendors' own, read on 2026-11-30, and are mirrored by
-- BUILT_IN_MCP_CLIENTS in packages/shared/src/mcp-clients.ts (mcpOauth.dbtest.ts holds the two
-- together). They are copy, not contract: an admin corrects a built-in entry like any other.
BEGIN;

-- ── (a) columns ───────────────────────────────────────────────────────────────────────────────
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS app TEXT;
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS approved_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS metadata_fetched_at TIMESTAMPTZ;

-- ── (b) registrations nobody ever connected ───────────────────────────────────────────────────
-- "No grant row at all": a client with only a REVOKED grant is kept, because someone did once
-- approve a connection for it. oauth_pending_authorizations cascade with the client row.
DELETE FROM oauth_clients c
 WHERE c.source IS NULL
   AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = c.id);

-- ── (c) the rest registered themselves, and are not approved ──────────────────────────────────
UPDATE oauth_clients SET source = 'self_registered' WHERE source IS NULL;

-- No default: every insert names its source.
ALTER TABLE oauth_clients ALTER COLUMN source SET NOT NULL;

ALTER TABLE oauth_clients DROP CONSTRAINT IF EXISTS oauth_clients_source_check;
ALTER TABLE oauth_clients ADD CONSTRAINT oauth_clients_source_check
  CHECK (source IN ('metadata', 'manual', 'self_registered'));

ALTER TABLE oauth_clients DROP CONSTRAINT IF EXISTS oauth_clients_app_check;
ALTER TABLE oauth_clients ADD CONSTRAINT oauth_clients_app_check
  CHECK (app IS NULL OR app IN ('claude_code', 'claude', 'vscode', 'cursor'));

-- A client an admin created is approved from creation; only a self-registered one can be pending.
ALTER TABLE oauth_clients DROP CONSTRAINT IF EXISTS oauth_clients_approved_check;
ALTER TABLE oauth_clients ADD CONSTRAINT oauth_clients_approved_check
  CHECK (source = 'self_registered' OR approved_at IS NOT NULL);

-- A `metadata` client's client_id IS its identity URL.
ALTER TABLE oauth_clients DROP CONSTRAINT IF EXISTS oauth_clients_metadata_url_check;
ALTER TABLE oauth_clients ADD CONSTRAINT oauth_clients_metadata_url_check
  CHECK (source <> 'metadata' OR client_id LIKE 'https://%');

-- At most one client holds each app tag (the /mcp-server page renders a tool's block from it).
CREATE UNIQUE INDEX IF NOT EXISTS uq_oauth_clients_app ON oauth_clients (app) WHERE app IS NOT NULL;

-- ── (d) the four built-in clients ─────────────────────────────────────────────────────────────
-- Claude Code and VS Code publish an identity document and present its URL as their client_id, so
-- they keep connecting with the server URL alone. Cursor and Claude get a client_id issued here
-- (`mcp_` + 24 random characters), which their users paste from the MCP server page.
--
-- Two addresses are not on the user's machine: vscode.dev and claude.ai. They are those vendors'
-- own hosts, the tools need them, and they received codes under open registration too. Cursor's
-- entry is narrower than Cursor's published document: local callbacks only.
INSERT INTO oauth_clients (client_id, client_name, redirect_uris, source, app, approved_at)
SELECT coalesce(v.client_id, 'mcp_' || substr(md5(gen_random_uuid()::text || gen_random_uuid()::text), 1, 24)),
       v.client_name, v.redirect_uris, v.source, v.app, now()
  FROM (VALUES
    ('claude_code', 'Claude Code', 'metadata', 'https://claude.ai/oauth/claude-code-client-metadata',
       ARRAY['http://localhost/callback', 'http://127.0.0.1/callback']),
    ('vscode', 'Visual Studio Code', 'metadata', 'https://vscode.dev/oauth/client-metadata.json',
       ARRAY['http://127.0.0.1:33418/', 'https://vscode.dev/redirect']),
    ('cursor', 'Cursor', 'manual', NULL,
       ARRAY['http://localhost:8787/callback', 'http://127.0.0.1:8787/callback', 'cursor://anysphere.cursor-mcp/oauth/callback']),
    ('claude', 'Claude', 'manual', NULL,
       ARRAY['https://claude.ai/api/mcp/auth_callback'])
  ) AS v(app, client_name, source, client_id, redirect_uris)
 WHERE NOT EXISTS (SELECT 1 FROM oauth_clients c WHERE c.app = v.app)
   AND NOT EXISTS (SELECT 1 FROM oauth_clients c WHERE c.client_id = v.client_id);

-- ── (e) the prune is gone ─────────────────────────────────────────────────────────────────────
DROP INDEX IF EXISTS idx_oauth_clients_pruning;

COMMIT;
