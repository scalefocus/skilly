// Unit tests for the /mcp-server Connect snippets (SKILLY_SPEC.md §29 "The /mcp-server page").
// Pins each client's exact format, so a wrong key can't slip back in (the page once shipped a
// "Claude Desktop / VS Code" block in a shape neither client reads). Run via
// `pnpm --filter @skilly/web test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CLAUDE_CLIENT_ID_STEP,
  CONNECT_BLOCKED_TEXT,
  CONNECT_MISSING_TEXT,
  connectBlockState,
  connectSnippets,
  connectorEligible,
  DEFAULT_MCP_SCOPE,
  hintText,
  MCP_SCOPE_KEY,
  parseMcpScope,
  snippetClientId,
  VSCODE_CLIENT_ID_NOTE,
} from "./snippets";

const URL_ = "https://skilly.example.com/mcp";

test("parseMcpScope: keeps user/local; anything else (incl. nothing stored) is Every project", () => {
  assert.equal(parseMcpScope("user"), "user");
  assert.equal(parseMcpScope("local"), "local");
  assert.equal(parseMcpScope(null), "user");
  assert.equal(parseMcpScope(undefined), "user");
  assert.equal(parseMcpScope("project"), "user");
  assert.equal(parseMcpScope("LOCAL"), "user");
  assert.equal(DEFAULT_MCP_SCOPE, "user");
  assert.equal(MCP_SCOPE_KEY, "skilly.mcpScope");
});

test("Claude Code: the toggle sets --scope, spelled out in both cases", () => {
  assert.equal(
    connectSnippets(URL_, "user").claudeCode.command,
    "claude mcp add --transport http --scope user skilly https://skilly.example.com/mcp",
  );
  assert.equal(
    connectSnippets(URL_, "local").claudeCode.command,
    "claude mcp add --transport http --scope local skilly https://skilly.example.com/mcp",
  );
});

test("Claude Code: only This project tells you where to run it; both say how to sign in", () => {
  const user = connectSnippets(URL_, "user").claudeCode;
  const local = connectSnippets(URL_, "local").claudeCode;
  assert.equal(user.hint, null);
  assert.equal(hintText(local.hint!), "Run it inside the project folder.");
  for (const c of [user, local]) {
    assert.equal(hintText(c.after), "Then run /mcp in Claude Code, choose skilly and sign in in the browser.");
  }
});

test("VS Code: top-level `servers` with type http — never `mcpServers`", () => {
  for (const scope of ["user", "local"] as const) {
    const parsed = JSON.parse(connectSnippets(URL_, scope).vscode.json);
    assert.deepEqual(parsed, { servers: { skilly: { type: "http", url: URL_ } } });
    assert.equal("mcpServers" in parsed, false);
  }
});

test("Cursor: top-level `mcpServers` with url only — no `type`", () => {
  for (const scope of ["user", "local"] as const) {
    const parsed = JSON.parse(connectSnippets(URL_, scope).cursor.json);
    assert.deepEqual(parsed, { mcpServers: { skilly: { url: URL_ } } });
    assert.equal("type" in parsed.mcpServers.skilly, false);
  }
});

test("VS Code and Cursor: the JSON is identical across scopes; only the hint changes", () => {
  const user = connectSnippets(URL_, "user");
  const local = connectSnippets(URL_, "local");
  assert.equal(user.vscode.json, local.vscode.json);
  assert.equal(user.cursor.json, local.cursor.json);
  assert.equal(
    hintText(user.vscode.hint),
    "Run MCP: Open User Configuration from the Command Palette and add the skilly entry.",
  );
  assert.equal(
    hintText(local.vscode.hint),
    "Save as .vscode/mcp.json in the workspace, or add the skilly entry to the existing file.",
  );
  assert.equal(hintText(user.cursor.hint), "Save as ~/.cursor/mcp.json, or add the skilly entry to the existing file.");
  assert.equal(
    hintText(local.cursor.hint),
    "Save as .cursor/mcp.json in the project, or add the skilly entry to the existing file.",
  );
});

test("JSON snippets are pretty-printed with a 2-space indent", () => {
  const { vscode, cursor } = connectSnippets(URL_, "user");
  assert.match(vscode.json, /^\{\n {2}"servers": \{\n {4}"skilly": \{/);
  assert.match(cursor.json, /^\{\n {2}"mcpServers": \{\n {4}"skilly": \{/);
});

test("connectorEligible: HTTPS on port 443 only", () => {
  assert.equal(connectorEligible("https://h/mcp"), true);
  assert.equal(connectorEligible("https://h:443/mcp"), true);
  assert.equal(connectorEligible("http://h/mcp"), false);
  assert.equal(connectorEligible("https://h:8443/mcp"), false);
  assert.equal(connectorEligible("http://localhost:3000/mcp"), false);
  assert.equal(connectorEligible(""), false);
  assert.equal(connectorEligible("not a url"), false);
});

// ---------------------------------------------------------------------------------------------
// §77.9 — a tool approved by hand carries the client ID skilly issued, in that tool's own field.
// A tool approved by its identity URL presents itself, so its snippet is the plain one above.
// ---------------------------------------------------------------------------------------------

const ID = "mcp_AbCdEfGhIjKlMnOpQrStUvWx";

test("without a client ID every snippet is exactly the plain one", () => {
  for (const scope of ["user", "local"] as const) {
    assert.deepEqual(connectSnippets(URL_, scope, {}), connectSnippets(URL_, scope));
    assert.deepEqual(connectSnippets(URL_, scope, { claudeCode: null, vscode: null, cursor: null }), connectSnippets(URL_, scope));
  }
  assert.equal(connectSnippets(URL_, "user").vscode.note, null);
});

test("Claude Code with a client ID: --client-id before the name, and no --callback-port", () => {
  assert.equal(
    connectSnippets(URL_, "user", { claudeCode: ID }).claudeCode.command,
    `claude mcp add --transport http --scope user --client-id ${ID} skilly https://skilly.example.com/mcp`,
  );
  assert.equal(
    connectSnippets(URL_, "local", { claudeCode: ID }).claudeCode.command,
    `claude mcp add --transport http --scope local --client-id ${ID} skilly https://skilly.example.com/mcp`,
  );
  // Claude Code picks a free port, and loopback matching ignores it (§77.7).
  assert.doesNotMatch(connectSnippets(URL_, "user", { claudeCode: ID }).claudeCode.command, /--callback-port/);
  // The other two tools are untouched by Claude Code's ID.
  assert.deepEqual(JSON.parse(connectSnippets(URL_, "user", { claudeCode: ID }).cursor.json), { mcpServers: { skilly: { url: URL_ } } });
});

test("VS Code with a client ID: oauth.clientId, and the version note", () => {
  const { vscode } = connectSnippets(URL_, "user", { vscode: ID });
  const parsed = JSON.parse(vscode.json);
  assert.deepEqual(parsed, { servers: { skilly: { type: "http", url: URL_, oauth: { clientId: ID } } } });
  assert.equal(parsed.servers.skilly.oauth.clientId, ID);
  assert.equal(vscode.note, VSCODE_CLIENT_ID_NOTE);
  assert.equal(VSCODE_CLIENT_ID_NOTE, "Needs VS Code 1.123 or later.");
});

test("Cursor with a client ID: auth.CLIENT_ID, and never a secret", () => {
  const parsed = JSON.parse(connectSnippets(URL_, "local", { cursor: ID }).cursor.json);
  assert.deepEqual(parsed, { mcpServers: { skilly: { url: URL_, auth: { CLIENT_ID: ID } } } });
  assert.equal(parsed.mcpServers.skilly.auth.CLIENT_ID, ID);
  assert.equal("CLIENT_SECRET" in parsed.mcpServers.skilly.auth, false);
});

test("Claude with a client ID: the Advanced step, in Anthropic's own labels", () => {
  assert.equal(hintText(CLAUDE_CLIENT_ID_STEP), "Open Advanced, choose Use your own OAuth client and paste this client ID. Leave the secret blank.");
});

test("which client a block renders from: missing, blocked, own identity, or a client ID", () => {
  assert.deepEqual(connectBlockState(null), { kind: "missing" });
  assert.deepEqual(connectBlockState(undefined), { kind: "missing" });
  // Blocked wins over everything else: no snippet is shown for a blocked client.
  assert.deepEqual(connectBlockState({ source: "metadata", blocked: true }), { kind: "blocked" });
  assert.deepEqual(connectBlockState({ source: "manual", blocked: true, clientId: ID }), { kind: "blocked" });
  assert.deepEqual(connectBlockState({ source: "metadata", blocked: false }), { kind: "identity" });
  assert.deepEqual(connectBlockState({ source: "manual", blocked: false, clientId: ID }), { kind: "client_id", clientId: ID });
  // A client that registered itself before §77 and was then approved keeps its ID, like a manual one.
  assert.deepEqual(connectBlockState({ source: "self_registered", blocked: false, clientId: ID }), { kind: "client_id", clientId: ID });
  // A hand-approved client with no ID cannot produce a working snippet.
  assert.deepEqual(connectBlockState({ source: "manual", blocked: false }), { kind: "missing" });

  assert.equal(snippetClientId({ kind: "client_id", clientId: ID }), ID);
  assert.equal(snippetClientId({ kind: "identity" }), null);
  assert.equal(snippetClientId({ kind: "blocked" }), null);
  assert.equal(snippetClientId({ kind: "missing" }), null);

  assert.equal(CONNECT_BLOCKED_TEXT, "A platform administrator has blocked this client.");
  assert.equal(
    CONNECT_MISSING_TEXT,
    "This client isn't set up on this registry. A platform administrator can approve it on the Administration page.",
  );
});
