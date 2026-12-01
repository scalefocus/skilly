// SKILLY_SPEC.md §29 "The /mcp-server page" → Connect, and §77.9: every string the Connect card
// shows is built here from (server URL, scope, client), so the page only renders and the unit tests
// can pin each client's exact format. Pure — no React, no browser APIs.
//
// The formats are each vendor's own, checked 2026-11-19 (and the client-ID fields 2026-11-30):
//   - Claude Code:  `claude mcp add --transport http --scope <local|user> [--client-id <id>] <name> <url>`
//   - VS Code:      top-level `servers`, `type: "http"`, optional `oauth.clientId` (VS Code 1.123+)
//   - Cursor:       top-level `mcpServers`, `url`, optional `auth.CLIENT_ID`
//   - Claude Desktop / claude.ai: no file at all — a custom connector, added in the app (see the page).
//
// THE CLIENT (§77.9). Nothing registers itself any more: a platform admin approves each client. A
// tool that publishes an identity document (Claude Code, VS Code) presents it on its own, so its
// snippet is unchanged. A tool approved by hand gets a client ID skilly issued, and the snippet
// carries it in that tool's own field. A client ID identifies the client and is not a secret.

/** The Connect card's scope toggle: "Every project" (`user`, the default) or "This project" (`local`). */
export type McpScope = "user" | "local";

/** Per-browser memory of the toggle (§29) — a viewer convenience, never sent to the server. */
export const MCP_SCOPE_KEY = "skilly.mcpScope";

/** skilly is an org-wide registry, so most people want it in every project. */
export const DEFAULT_MCP_SCOPE: McpScope = "user";

/** Read a stored scope; anything unknown (or nothing stored) falls back to "Every project". */
export function parseMcpScope(raw: string | null | undefined): McpScope {
  return raw === "local" ? "local" : DEFAULT_MCP_SCOPE;
}

/** A hint line as plain text plus inline `code` and **strong** runs, so the module stays JSX-free. */
export type HintPart = string | { code: string } | { strong: string };
export type Hint = HintPart[];

/** A hint flattened to its plain text (what a reader sees, minus the formatting). */
export function hintText(hint: Hint): string {
  return hint.map((p) => (typeof p === "string" ? p : "code" in p ? p.code : p.strong)).join("");
}

export interface ConnectSnippets {
  claudeCode: {
    /** Shown above the command — only for "This project". */
    hint: Hint | null;
    command: string;
    /** Shown under the command, for both scopes. */
    after: Hint;
  };
  /** `note` is set only when the snippet carries a client ID. */
  vscode: { hint: Hint; json: string; note: string | null };
  cursor: { hint: Hint; json: string };
}

/**
 * The client ID each file-based tool's snippet carries (§77.9). Absent or null = the tool presents
 * its own identity and the snippet is the plain one.
 */
export interface SnippetClientIds {
  claudeCode?: string | null;
  vscode?: string | null;
  cursor?: string | null;
}

/** The server's name in every client's config. */
const NAME = "skilly";

/** Shown under the VS Code snippet when it carries `oauth.clientId`. */
export const VSCODE_CLIENT_ID_NOTE = "Needs VS Code 1.123 or later.";

export function connectSnippets(url: string, scope: McpScope, clientIds: SnippetClientIds = {}): ConnectSnippets {
  const local = scope === "local";
  const { claudeCode, vscode, cursor } = clientIds;
  return {
    claudeCode: {
      // `--scope local` is spelled out rather than left to Claude Code's default, so the command says
      // what it does. The `project` scope (a team-shared .mcp.json) is deliberately not offered.
      hint: local ? ["Run it inside the project folder."] : null,
      // No `--callback-port`: Claude Code picks a free port, and loopback matching ignores it (§77.7).
      command: claudeCode
        ? `claude mcp add --transport http --scope ${scope} --client-id ${claudeCode} ${NAME} ${url}`
        : `claude mcp add --transport http --scope ${scope} ${NAME} ${url}`,
      after: ["Then run ", { code: "/mcp" }, " in Claude Code, choose ", { strong: NAME }, " and sign in in the browser."],
    },
    vscode: {
      hint: local
        ? ["Save as ", { code: ".vscode/mcp.json" }, " in the workspace, or add the ", { code: NAME }, " entry to the existing file."]
        : ["Run ", { strong: "MCP: Open User Configuration" }, " from the Command Palette and add the ", { code: NAME }, " entry."],
      json: JSON.stringify({ servers: { [NAME]: { type: "http", url, ...(vscode ? { oauth: { clientId: vscode } } : {}) } } }, null, 2),
      note: vscode ? VSCODE_CLIENT_ID_NOTE : null,
    },
    cursor: {
      hint: local
        ? ["Save as ", { code: ".cursor/mcp.json" }, " in the project, or add the ", { code: NAME }, " entry to the existing file."]
        : ["Save as ", { code: "~/.cursor/mcp.json" }, ", or add the ", { code: NAME }, " entry to the existing file."],
      // Cursor infers the remote transport from `url`; `type` is only for stdio servers.
      json: JSON.stringify({ mcpServers: { [NAME]: { url, ...(cursor ? { auth: { CLIENT_ID: cursor } } : {}) } } }, null, 2),
    },
  };
}

// ── Which client a tool's block renders from (§77.9) ────────────────────────────────────────────

/** A documented tool's approved client, as `GET /api/mcp/connections` reports it. */
export interface ConnectClientInfo {
  source: string;
  blocked: boolean;
  /** Absent for a client approved by its identity URL. */
  clientId?: string;
}

export type ConnectBlockState =
  /** No client holds this tool's tag. */
  | { kind: "missing" }
  | { kind: "blocked" }
  /** Approved by its identity URL: the tool presents itself, and the snippet is the plain one. */
  | { kind: "identity" }
  /** Approved by hand: the snippet carries this client ID. */
  | { kind: "client_id"; clientId: string };

export const CONNECT_BLOCKED_TEXT = "A platform administrator has blocked this client.";
export const CONNECT_MISSING_TEXT =
  "This client isn't set up on this registry. A platform administrator can approve it on the Administration page.";

/** The sentence Claude's connector steps gain when the client is one skilly issued an ID for. Menu
 *  labels are Anthropic's (custom connector documentation, checked 2026-11-30): copy, not contract. */
export const CLAUDE_CLIENT_ID_STEP: Hint = [
  "Open ",
  { strong: "Advanced" },
  ", choose ",
  { strong: "Use your own OAuth client" },
  " and paste this client ID. Leave the secret blank.",
];

export function connectBlockState(client: ConnectClientInfo | null | undefined): ConnectBlockState {
  if (!client) return { kind: "missing" };
  if (client.blocked) return { kind: "blocked" };
  if (client.source === "metadata") return { kind: "identity" };
  return client.clientId ? { kind: "client_id", clientId: client.clientId } : { kind: "missing" };
}

/** The client ID a block's snippet should carry, or null. */
export function snippetClientId(state: ConnectBlockState): string | null {
  return state.kind === "client_id" ? state.clientId : null;
}

/**
 * Whether the URL can be a Claude custom connector at all: Claude connects from Anthropic's cloud
 * and needs HTTPS on port 443. Decided from the URL alone — whether the host is reachable from the
 * internet cannot be detected here, and is not attempted.
 */
export function connectorEligible(url: string): boolean {
  try {
    const u = new URL(url);
    // WHATWG URL normalises the scheme's default port to "", so `https://h:443` reads as "".
    return u.protocol === "https:" && (u.port === "" || u.port === "443");
  } catch {
    return false;
  }
}
