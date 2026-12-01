// MCP clients are approved by platform administrators (SKILLY_SPEC.md §77). This is the PURE half of
// that rule: what a client is, which return addresses it may have, how an identity document is
// judged, and how an address is described to a person. No DB, no HTTP, no Node built-ins — so the
// module is client-safe and published as the `@skilly/shared/mcp-clients` subpath.
//
// The web tier owns everything with a side effect: fetching an identity document, writing
// `oauth_clients`, and the `/oauth/authorize` leg. The worker only compares `client_id` as an opaque
// string at the token endpoint.

// ── What a client is (§77.4) ────────────────────────────────────────────────────────────────────

/** The four documented tools. A client may carry one tag; at most one client holds each. */
export const MCP_CLIENT_APPS = ["claude_code", "claude", "vscode", "cursor"] as const;
export type McpClientApp = (typeof MCP_CLIENT_APPS)[number];

export function isMcpClientApp(v: unknown): v is McpClientApp {
  return typeof v === "string" && (MCP_CLIENT_APPS as readonly string[]).includes(v);
}

/** How the tag reads in the Administration card. */
export const MCP_CLIENT_APP_LABELS: Record<McpClientApp, string> = {
  claude_code: "Claude Code",
  claude: "Claude",
  vscode: "VS Code",
  cursor: "Cursor",
};

/**
 * `metadata` — approved by its identity URL, which is its `client_id`;
 * `manual` — entered by an admin, with a `client_id` skilly issued;
 * `self_registered` — registered itself before §77, approved only if an admin approves it.
 */
export const MCP_CLIENT_SOURCES = ["metadata", "manual", "self_registered"] as const;
export type McpClientSource = (typeof MCP_CLIENT_SOURCES)[number];

export const MCP_CLIENT_NAME_MAX = 120;
/** Return addresses one client may hold. */
export const MCP_CLIENT_MAX_REDIRECT_URIS = 16;
export const MCP_IDENTITY_URL_MAX = 512;
/** Return addresses an identity document may LIST (an admin approves at most 16 of them). */
export const MCP_IDENTITY_DOC_MAX_REDIRECT_URIS = 32;
export const MCP_IDENTITY_DOC_MAX_BYTES = 64 * 1024;
export const MCP_IDENTITY_FETCH_TIMEOUT_MS = 5000;

export interface BuiltInMcpClient {
  app: McpClientApp;
  name: string;
  source: "metadata" | "manual";
  /** The identity URL of a `metadata` entry; null for a `manual` one. */
  identityUrl: string | null;
  redirectUris: readonly string[];
}

/**
 * The four clients migration 0116 approves at upgrade (§77.8), and the values the Administration
 * card's "A documented tool" choice fills in. Each vendor's own values, read on 2026-11-30: copy,
 * not contract. `mcpOauth.dbtest.ts` holds the migration to this list.
 */
export const BUILT_IN_MCP_CLIENTS: readonly BuiltInMcpClient[] = [
  {
    app: "claude_code",
    name: "Claude Code",
    source: "metadata",
    identityUrl: "https://claude.ai/oauth/claude-code-client-metadata",
    redirectUris: ["http://localhost/callback", "http://127.0.0.1/callback"],
  },
  {
    app: "vscode",
    name: "Visual Studio Code",
    source: "metadata",
    identityUrl: "https://vscode.dev/oauth/client-metadata.json",
    redirectUris: ["http://127.0.0.1:33418/", "https://vscode.dev/redirect"],
  },
  {
    app: "cursor",
    name: "Cursor",
    source: "manual",
    identityUrl: null,
    redirectUris: ["http://localhost:8787/callback", "http://127.0.0.1:8787/callback", "cursor://anysphere.cursor-mcp/oauth/callback"],
  },
  {
    app: "claude",
    name: "Claude",
    source: "manual",
    identityUrl: null,
    redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
  },
];

// ── Names ───────────────────────────────────────────────────────────────────────────────────────

// C0 and C1 controls, DEL, and every character that reorders or hides text: the bidirectional
// marks, embeddings, overrides and isolates. A name is shown as the heading of the consent screen,
// so it must not be able to rewrite the line it sits in.
const NAME_STRIP = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Trim a client name and remove control and bidirectional-override characters. Never truncates. */
export function cleanClientName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(NAME_STRIP, "").replace(/\s+/g, " ").trim();
}

/** A name an admin typed: 1–120 characters once cleaned. */
export function validateClientName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  const name = cleanClientName(raw);
  if (!name) return { ok: false, error: "a client needs a name" };
  if (name.length > MCP_CLIENT_NAME_MAX) return { ok: false, error: `a client name is at most ${MCP_CLIENT_NAME_MAX} characters` };
  return { ok: true, name };
}

// ── Return addresses (§77.7) ────────────────────────────────────────────────────────────────────

/**
 * Loopback over http: `127.0.0.1`, `[::1]` and `localhost`. The name is accepted because Claude
 * Code and Cursor send their callback to it and have no setting to change it (§77.7, an accepted
 * trade-off against RFC 8252's preference for the IP literal).
 */
export function isLoopbackHttp(u: URL): boolean {
  if (u.protocol !== "http:") return false;
  const h = u.hostname.toLowerCase();
  return h === "127.0.0.1" || h === "[::1]" || h === "::1" || h === "localhost";
}

/**
 * Script-capable and local schemes a return address may never use (§49.5): a `javascript:` or
 * `data:` redirect_uri would turn the hand-off into script execution or a local resource read in
 * the user's browser. Checked before the app-scheme allowance.
 */
export const REFUSED_REDIRECT_SCHEMES: ReadonlySet<string> = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "about:"]);

/**
 * Validate one return address. Returns an error message, or null when the address is acceptable.
 * `https` anywhere; `http` on loopback only (any port); an app scheme for a native client; never a
 * wildcard, never a fragment, never a refused scheme.
 */
export function validateRedirectUri(raw: string): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return "redirect_uri must be a non-empty string";
  if (raw.includes("*")) return "redirect_uri must not contain a wildcard";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return `redirect_uri is not a valid absolute URI: ${raw}`;
  }
  if (u.hash) return "redirect_uri must not contain a fragment";
  if (REFUSED_REDIRECT_SCHEMES.has(u.protocol.toLowerCase())) {
    return `redirect_uri scheme ${u.protocol} is not allowed`;
  }
  if (u.protocol === "https:") return null;
  if (u.protocol === "http:") {
    return isLoopbackHttp(u) ? null : "http redirect_uri is only allowed on loopback (127.0.0.1, [::1] or localhost)";
  }
  // An app scheme for a native client (e.g. `myapp://oauth/callback`). Must be a real scheme with a
  // path or host — bare `myapp:` is not a usable target.
  if (/^[a-z][a-z0-9+.-]*:$/i.test(u.protocol) && raw.length > u.protocol.length + 1) return null;
  return `unsupported redirect_uri scheme: ${u.protocol}`;
}

/**
 * Match a requested return address against a client's approved set. Exact, with ONE relaxation: on
 * loopback http the **port is ignored** (RFC 8252 §7.3 — a CLI or desktop client binds a free port
 * at runtime). Host, path and query must still be equal, so `localhost` never matches an approved
 * `127.0.0.1`, nor the reverse.
 */
export function redirectUriAllowed(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return false;
  }
  if (!isLoopbackHttp(req)) return false;
  return registered.some((r) => {
    let reg: URL;
    try {
      reg = new URL(r);
    } catch {
      return false;
    }
    return (
      isLoopbackHttp(reg) &&
      reg.hostname === req.hostname &&
      reg.pathname === req.pathname &&
      reg.search === req.search
    );
  });
}

/** The return addresses an admin entered (or ticked): 1–16, each valid, duplicates dropped. */
export function validateClientRedirectUris(raw: unknown): { ok: true; uris: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "a client needs at least one return address" };
  const uris: string[] = [];
  for (const one of raw) {
    if (typeof one !== "string") return { ok: false, error: "each return address must be a string" };
    const uri = one.trim();
    if (!uri) continue;
    const err = validateRedirectUri(uri);
    if (err) return { ok: false, error: err };
    if (!uris.includes(uri)) uris.push(uri);
  }
  if (uris.length === 0) return { ok: false, error: "a client needs at least one return address" };
  if (uris.length > MCP_CLIENT_MAX_REDIRECT_URIS) {
    return { ok: false, error: `a client has at most ${MCP_CLIENT_MAX_REDIRECT_URIS} return addresses` };
  }
  return { ok: true, uris };
}

// ── Describing an address to a person ───────────────────────────────────────────────────────────

export interface RedirectView {
  uri: string;
  /** Where the address leads, for an admin: "this computer", a host, or an app scheme. */
  leadsTo: string;
  loopback: boolean;
}

/** The Administration card's label for one return address (§77.5, §77.10). */
export function redirectLeadsTo(uri: string): RedirectView {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return { uri, leadsTo: "an address skilly cannot read", loopback: false };
  }
  if (isLoopbackHttp(u)) return { uri, leadsTo: "this computer", loopback: true };
  if (u.protocol === "https:" || u.protocol === "http:") return { uri, leadsTo: u.host, loopback: false };
  return { uri, leadsTo: `the ${u.protocol} app`, loopback: false };
}

/**
 * The consent screen's "your browser returns to …" (§77.6), from THIS request's return address.
 * The port of a loopback address is left out: it is a free port the client picked a moment ago.
 */
export function consentDestination(redirectUri: string): string {
  let u: URL;
  try {
    u = new URL(redirectUri);
  } catch {
    return "an address skilly cannot read";
  }
  if (isLoopbackHttp(u)) return `${u.hostname} on this computer`;
  if (u.protocol === "https:" || u.protocol === "http:") return u.host;
  return `the ${u.protocol} app on this computer`;
}

// ── Identity documents (§77.5) ──────────────────────────────────────────────────────────────────

/** Why an identity URL could not be approved. Shown to the admin by name. */
export const IDENTITY_FAILURES = [
  "not_https",
  "blocked_host",
  "unreachable",
  "redirected",
  "too_large",
  "not_json",
  "client_id_mismatch",
  "missing_field",
  "confidential_client",
  "no_usable_redirect",
] as const;
export type IdentityFailure = (typeof IDENTITY_FAILURES)[number];

export type IdentityCheck<T> = { ok: true; value: T } | { ok: false; reason: IdentityFailure; detail: string };

function identityFail(reason: IdentityFailure, detail: string): { ok: false; reason: IdentityFailure; detail: string } {
  return { ok: false, reason, detail };
}

/** Does this `client_id` LOOK like an identity URL? (An unknown one gets its own refusal page, §77.6.) */
export function looksLikeIdentityUrl(clientId: string): boolean {
  if (!clientId.startsWith("https://")) return false;
  try {
    return new URL(clientId).protocol === "https:";
  } catch {
    return false;
  }
}

/** An identity URL is `https`, has a path other than `/`, and carries no fragment or credentials. */
export function validateIdentityUrl(raw: unknown): IdentityCheck<URL> {
  if (typeof raw !== "string" || raw.trim() === "") return identityFail("not_https", "enter the client's identity URL");
  const text = raw.trim();
  if (text.length > MCP_IDENTITY_URL_MAX) return identityFail("not_https", `an identity URL is at most ${MCP_IDENTITY_URL_MAX} characters`);
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return identityFail("not_https", "that is not a valid URL");
  }
  if (u.protocol !== "https:") return identityFail("not_https", "an identity URL must start with https://");
  if (u.username || u.password) return identityFail("not_https", "an identity URL must not carry a username or password");
  if (u.hash || text.includes("#")) return identityFail("not_https", "an identity URL must not carry a fragment");
  if (u.pathname === "" || u.pathname === "/") return identityFail("not_https", "an identity URL needs a path (a bare host is not one)");
  return { ok: true, value: u };
}

export interface IdentityRedirect extends RedirectView {
  /** False when §77.7 refuses the address; the admin sees it disabled, with `reason`. */
  allowed: boolean;
  reason?: string;
}

export interface IdentityDocument {
  clientId: string;
  clientName: string;
  clientUri: string | null;
  logoUri: string | null;
  redirectUris: IdentityRedirect[];
}

function httpsOrNull(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 500) return null;
  try {
    return new URL(v).protocol === "https:" ? v : null;
  } catch {
    return null;
  }
}

/**
 * Judge a fetched identity document against the URL it was fetched from. skilly offers public
 * clients and the authorization-code grant only, so a document asking for a client secret is
 * refused, and extra grant types it lists are ignored (VS Code lists a device-code grant).
 */
export function validateIdentityDocument(url: string, doc: unknown): IdentityCheck<IdentityDocument> {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return identityFail("not_json", "the document is not a JSON object");
  const d = doc as Record<string, unknown>;

  // Character for character: a trailing slash, a case change or a query string is another client.
  if (typeof d.client_id !== "string") return identityFail("missing_field", "the document has no client_id");
  if (d.client_id !== url) return identityFail("client_id_mismatch", "the document's client_id is not the URL it was fetched from");

  const clientName = cleanClientName(d.client_name);
  if (!clientName) return identityFail("missing_field", "the document has no client_name");

  const uris = d.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || !uris.every((x) => typeof x === "string")) {
    return identityFail("missing_field", "the document has no redirect_uris");
  }
  if (uris.length > MCP_IDENTITY_DOC_MAX_REDIRECT_URIS) {
    return identityFail("missing_field", `the document lists more than ${MCP_IDENTITY_DOC_MAX_REDIRECT_URIS} redirect_uris`);
  }

  const auth = d.token_endpoint_auth_method;
  if (auth !== undefined && auth !== "none") {
    return identityFail("confidential_client", "the document asks for a client secret, and skilly has public clients only");
  }
  const grants = d.grant_types;
  if (grants !== undefined && !(Array.isArray(grants) && grants.includes("authorization_code"))) {
    return identityFail("missing_field", "the document's grant_types does not include authorization_code");
  }
  const responses = d.response_types;
  if (responses !== undefined && !(Array.isArray(responses) && responses.includes("code"))) {
    return identityFail("missing_field", "the document's response_types does not include code");
  }

  const redirectUris: IdentityRedirect[] = [];
  for (const uri of uris as string[]) {
    if (redirectUris.some((r) => r.uri === uri)) continue;
    const refused = validateRedirectUri(uri);
    redirectUris.push(refused ? { ...redirectLeadsTo(uri), allowed: false, reason: refused } : { ...redirectLeadsTo(uri), allowed: true });
  }
  if (!redirectUris.some((r) => r.allowed)) {
    return identityFail("no_usable_redirect", "none of the document's return addresses can be approved");
  }

  return {
    ok: true,
    value: {
      clientId: url,
      clientName: clientName.slice(0, MCP_CLIENT_NAME_MAX),
      clientUri: httpsOrNull(d.client_uri),
      logoUri: httpsOrNull(d.logo_uri),
      redirectUris,
    },
  };
}

/**
 * The addresses an admin ticked, checked against the document skilly JUST fetched (§77.5 step 3).
 * The browser's list is never trusted: an address that is not in the document, or that §77.7
 * refuses, fails the whole request.
 */
export function selectIdentityRedirects(
  document: IdentityDocument,
  ticked: unknown,
): { ok: true; uris: string[] } | { ok: false; error: string } {
  if (!Array.isArray(ticked) || !ticked.every((x) => typeof x === "string")) {
    return { ok: false, error: "tick at least one return address" };
  }
  const uris: string[] = [];
  for (const uri of ticked as string[]) {
    const listed = document.redirectUris.find((r) => r.uri === uri);
    if (!listed) return { ok: false, error: `the identity document does not list ${uri}` };
    if (!listed.allowed) return { ok: false, error: listed.reason ?? `${uri} cannot be approved` };
    if (!uris.includes(uri)) uris.push(uri);
  }
  if (uris.length === 0) return { ok: false, error: "tick at least one return address" };
  if (uris.length > MCP_CLIENT_MAX_REDIRECT_URIS) {
    return { ok: false, error: `a client has at most ${MCP_CLIENT_MAX_REDIRECT_URIS} return addresses` };
  }
  return { ok: true, uris };
}
