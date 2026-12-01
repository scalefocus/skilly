// SKILLY_SPEC.md §77 — the pure client rules: return addresses, identity documents, names, and the
// labels a person reads. No DB, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUILT_IN_MCP_CLIENTS,
  MCP_CLIENT_APPS,
  MCP_CLIENT_MAX_REDIRECT_URIS,
  cleanClientName,
  consentDestination,
  isMcpClientApp,
  looksLikeIdentityUrl,
  redirectLeadsTo,
  redirectUriAllowed,
  selectIdentityRedirects,
  validateClientName,
  validateClientRedirectUris,
  validateIdentityDocument,
  validateIdentityUrl,
  validateRedirectUri,
} from "./mcp-clients.js";

// ── Return addresses (§77.7) ────────────────────────────────────────────────────────────────────

test("return address: https ok, loopback http ok, everything else refused", () => {
  assert.equal(validateRedirectUri("https://app.example.com/cb"), null);
  assert.equal(validateRedirectUri("http://127.0.0.1:8976/callback"), null);
  assert.equal(validateRedirectUri("http://[::1]:1234/cb"), null);
  assert.equal(validateRedirectUri("myapp://oauth/callback"), null);

  assert.match(String(validateRedirectUri("http://evil.example.com/cb")), /loopback/);
  assert.match(String(validateRedirectUri("https://*.example.com/cb")), /wildcard/);
  assert.match(String(validateRedirectUri("https://app.example.com/cb#frag")), /fragment/);
  assert.match(String(validateRedirectUri("not a url")), /valid absolute URI/);
  assert.match(String(validateRedirectUri("")), /non-empty/);
});

// §77 decision 8: Claude Code and Cursor call back to `localhost` by name.
test("return address: localhost counts as loopback, with or without a port", () => {
  assert.equal(validateRedirectUri("http://localhost/callback"), null);
  assert.equal(validateRedirectUri("http://localhost:8787/callback"), null);
  // A name that merely contains or ends with "localhost" is an ordinary host, so http is refused.
  assert.match(String(validateRedirectUri("http://localhost.evil.example/cb")), /loopback/);
  assert.match(String(validateRedirectUri("http://evil.localhost/cb")), /loopback/);
  assert.match(String(validateRedirectUri("http://127.0.0.2/cb")), /loopback/);
});

test("return address refuses script-capable and local schemes (§49.5)", () => {
  for (const u of ["javascript:alert(1)", "JavaScript://x/%0aalert(1)", "data:text/html,<script>1</script>", "vbscript:msgbox", "file:///etc/passwd", "blob:https://x.example/uuid", "about:blank"]) {
    assert.match(String(validateRedirectUri(u)), /not allowed/, u);
  }
  assert.equal(validateRedirectUri("cursor://anysphere.cursor-mcp/oauth/callback"), null);
});

test("matching is exact, except loopback ports", () => {
  const reg = ["https://app.example.com/cb", "http://127.0.0.1:1/callback"];
  assert.equal(redirectUriAllowed(reg, "https://app.example.com/cb"), true);
  assert.equal(redirectUriAllowed(reg, "https://app.example.com/cb2"), false);
  assert.equal(redirectUriAllowed(reg, "https://evil.example.com/cb"), false);
  assert.equal(redirectUriAllowed(reg, "https://app.example.com/cb?x=1"), false);
  assert.equal(redirectUriAllowed(reg, "http://127.0.0.1:54321/callback"), true);
  assert.equal(redirectUriAllowed(reg, "http://127.0.0.1:54321/other"), false);
  assert.equal(redirectUriAllowed(["http://127.0.0.1:1/cb"], "http://evil.example.com/cb"), false);
});

test("matching: localhost is port-agnostic, and never stands in for 127.0.0.1", () => {
  // Approved with no port (Claude Code's own document), requested on a free port.
  assert.equal(redirectUriAllowed(["http://localhost/callback"], "http://localhost:49152/callback"), true);
  assert.equal(redirectUriAllowed(["http://localhost:8787/callback"], "http://localhost:9999/callback"), true);
  assert.equal(redirectUriAllowed(["http://localhost/callback"], "http://localhost:49152/other"), false);
  assert.equal(redirectUriAllowed(["http://localhost/callback"], "http://localhost:49152/callback?x=1"), false);

  // Different hosts: each must be approved for itself.
  assert.equal(redirectUriAllowed(["http://127.0.0.1/callback"], "http://localhost:49152/callback"), false);
  assert.equal(redirectUriAllowed(["http://localhost/callback"], "http://127.0.0.1:49152/callback"), false);

  // VS Code's fixed port still matches a fallback port.
  assert.equal(redirectUriAllowed(["http://127.0.0.1:33418/"], "http://127.0.0.1:50123/"), true);
});

test("an admin's return addresses: 1–16, trimmed, deduplicated, each one valid", () => {
  const ok = validateClientRedirectUris(["  http://localhost:8787/callback ", "", "http://localhost:8787/callback", "https://a.example/cb"]);
  assert.deepEqual(ok, { ok: true, uris: ["http://localhost:8787/callback", "https://a.example/cb"] });

  assert.equal(validateClientRedirectUris([]).ok, false);
  assert.equal(validateClientRedirectUris(["   "]).ok, false);
  assert.equal(validateClientRedirectUris("http://localhost/cb").ok, false);
  assert.equal(validateClientRedirectUris([1]).ok, false);
  const bad = validateClientRedirectUris(["http://evil.example/cb"]);
  assert.equal(bad.ok, false);

  const sixteen = Array.from({ length: MCP_CLIENT_MAX_REDIRECT_URIS }, (_, i) => `https://a.example/cb${i}`);
  assert.equal(validateClientRedirectUris(sixteen).ok, true);
  const tooMany = validateClientRedirectUris([...sixteen, "https://a.example/one-more"]);
  assert.equal(tooMany.ok, false);
  if (!tooMany.ok) assert.match(tooMany.error, /at most 16/);
});

// ── Labels ──────────────────────────────────────────────────────────────────────────────────────

test("leads-to label: this computer, a host, or an app scheme", () => {
  assert.deepEqual(redirectLeadsTo("http://127.0.0.1:33418/"), { uri: "http://127.0.0.1:33418/", leadsTo: "this computer", loopback: true });
  assert.deepEqual(redirectLeadsTo("http://localhost/callback"), { uri: "http://localhost/callback", leadsTo: "this computer", loopback: true });
  assert.deepEqual(redirectLeadsTo("https://vscode.dev/redirect"), { uri: "https://vscode.dev/redirect", leadsTo: "vscode.dev", loopback: false });
  assert.equal(redirectLeadsTo("https://host.example:8443/cb").leadsTo, "host.example:8443");
  assert.deepEqual(redirectLeadsTo("cursor://anysphere.cursor-mcp/oauth/callback"), {
    uri: "cursor://anysphere.cursor-mcp/oauth/callback",
    leadsTo: "the cursor: app",
    loopback: false,
  });
  assert.equal(redirectLeadsTo("nonsense").loopback, false);
});

test("consent destination names where the browser returns, without a loopback port", () => {
  assert.equal(consentDestination("http://127.0.0.1:50123/"), "127.0.0.1 on this computer");
  assert.equal(consentDestination("http://localhost:8787/callback"), "localhost on this computer");
  assert.equal(consentDestination("http://[::1]:4000/cb"), "[::1] on this computer");
  assert.equal(consentDestination("https://claude.ai/api/mcp/auth_callback"), "claude.ai");
  assert.equal(consentDestination("https://host.example:8443/cb?x=1"), "host.example:8443");
  assert.equal(consentDestination("cursor://anysphere.cursor-mcp/oauth/callback"), "the cursor: app on this computer");
});

// ── Names ───────────────────────────────────────────────────────────────────────────────────────

test("name cleaning removes control and bidirectional-override characters", () => {
  const c = String.fromCharCode;
  const rlo = c(0x202e); // right-to-left override
  const lri = c(0x2066); // left-to-right isolate
  const pdi = c(0x2069); // pop directional isolate
  const rlm = c(0x200f); // right-to-left mark
  const alm = c(0x061c); // Arabic letter mark
  assert.equal(cleanClientName(`  Claude${rlo} Code  `), "Claude Code");
  assert.equal(cleanClientName(`${lri}skilly${pdi}${rlm}${alm}`), "skilly");
  assert.equal(cleanClientName(`a${c(0)}b${c(7)}c${c(0x7f)}d${c(0x85)}e`), "abcde");
  assert.equal(cleanClientName("two\n\tlines"), "twolines");
  assert.equal(cleanClientName("many   spaces"), "many spaces");
  // Ordinary non-Latin text and emoji are names, not attacks.
  const cyr = c(0x0421, 0x043a, 0x0438, 0x043b, 0x0438);
  assert.equal(cleanClientName(cyr), cyr);
  assert.equal(cleanClientName(42), "");
  assert.equal(cleanClientName(undefined), "");
});

test("an admin's client name is 1–120 characters once cleaned", () => {
  assert.deepEqual(validateClientName("  Cursor "), { ok: true, name: "Cursor" });
  assert.equal(validateClientName(String.fromCharCode(0x202e)).ok, false);
  assert.equal(validateClientName("").ok, false);
  assert.equal(validateClientName("x".repeat(120)).ok, true);
  assert.equal(validateClientName("x".repeat(121)).ok, false);
});

// ── Identity URLs and documents (§77.5) ─────────────────────────────────────────────────────────

const URL_OK = "https://tool.example/oauth/client.json";
const doc = (over: Record<string, unknown> = {}) => ({
  client_id: URL_OK,
  client_name: "Tool",
  redirect_uris: ["http://127.0.0.1/callback", "https://tool.example/redirect"],
  ...over,
});

test("identity URL: https, a real path, no fragment and no credentials", () => {
  assert.equal(validateIdentityUrl(URL_OK).ok, true);
  for (const bad of [
    "http://tool.example/oauth/client.json",
    "https://tool.example",
    "https://tool.example/",
    "https://user:pw@tool.example/client.json",
    "https://tool.example/client.json#frag",
    "tool.example/client.json",
    "",
    `https://tool.example/${"x".repeat(520)}`,
  ]) {
    const r = validateIdentityUrl(bad);
    assert.equal(r.ok, false, bad);
    if (!r.ok) assert.equal(r.reason, "not_https", bad);
  }
  assert.equal(validateIdentityUrl(42).ok, false);
});

test("an unknown client_id is treated as an identity URL only when it is an https URL", () => {
  assert.equal(looksLikeIdentityUrl("https://tool.example/client.json"), true);
  assert.equal(looksLikeIdentityUrl("http://tool.example/client.json"), false);
  assert.equal(looksLikeIdentityUrl("mcp_abcdefghijklmnopqrstuvwx"), false);
  assert.equal(looksLikeIdentityUrl("https://"), false);
});

test("identity document: a valid one is normalised, and each address says where it leads", () => {
  const r = validateIdentityDocument(URL_OK, doc({ client_uri: "https://tool.example", logo_uri: "http://tool.example/logo.png" }));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.value.clientId, URL_OK);
  assert.equal(r.value.clientName, "Tool");
  assert.equal(r.value.clientUri, "https://tool.example");
  assert.equal(r.value.logoUri, null, "a non-https logo is not stored");
  assert.deepEqual(r.value.redirectUris, [
    { uri: "http://127.0.0.1/callback", leadsTo: "this computer", loopback: true, allowed: true },
    { uri: "https://tool.example/redirect", leadsTo: "tool.example", loopback: false, allowed: true },
  ]);
});

test("identity document: client_id is compared character for character", () => {
  for (const other of [`${URL_OK}/`, URL_OK.toUpperCase(), `${URL_OK}?v=2`, "https://TOOL.example/oauth/client.json"]) {
    const r = validateIdentityDocument(URL_OK, doc({ client_id: other }));
    assert.equal(r.ok, false, other);
    if (!r.ok) assert.equal(r.reason, "client_id_mismatch", other);
  }
});

test("identity document: every failure names its reason", () => {
  const reason = (d: unknown) => {
    const r = validateIdentityDocument(URL_OK, d);
    return r.ok ? "ok" : r.reason;
  };
  assert.equal(reason("a string"), "not_json");
  assert.equal(reason(null), "not_json");
  assert.equal(reason([doc()]), "not_json");
  assert.equal(reason(doc({ client_id: undefined })), "missing_field");
  assert.equal(reason(doc({ client_name: "" })), "missing_field");
  assert.equal(reason(doc({ client_name: 7 })), "missing_field");
  assert.equal(reason(doc({ redirect_uris: [] })), "missing_field");
  assert.equal(reason(doc({ redirect_uris: "http://127.0.0.1/cb" })), "missing_field");
  assert.equal(reason(doc({ redirect_uris: [1] })), "missing_field");
  assert.equal(reason(doc({ redirect_uris: Array.from({ length: 33 }, (_, i) => `https://tool.example/cb${i}`) })), "missing_field");
  assert.equal(reason(doc({ token_endpoint_auth_method: "client_secret_basic" })), "confidential_client");
  assert.equal(reason(doc({ grant_types: ["client_credentials"] })), "missing_field");
  assert.equal(reason(doc({ response_types: ["token"] })), "missing_field");
  assert.equal(reason(doc({ redirect_uris: ["http://evil.example/cb", "javascript:alert(1)"] })), "no_usable_redirect");
});

test("identity document: extra grant types are ignored, and an unusable address is listed as refused", () => {
  // VS Code's document lists a device-code grant beside the two skilly offers.
  const r = validateIdentityDocument(
    URL_OK,
    doc({
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"],
      response_types: ["code"],
      redirect_uris: ["http://127.0.0.1:33418/", "http://evil.example/cb", "http://127.0.0.1:33418/"],
    }),
  );
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.value.redirectUris.length, 2, "a repeated address is listed once");
  assert.equal(r.value.redirectUris[0]!.allowed, true);
  assert.equal(r.value.redirectUris[1]!.allowed, false);
  assert.match(String(r.value.redirectUris[1]!.reason), /loopback/);
});

test("approving: only addresses in the freshly fetched document are accepted", () => {
  const r = validateIdentityDocument(URL_OK, doc({ redirect_uris: ["http://127.0.0.1/callback", "https://tool.example/redirect", "http://evil.example/cb"] }));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(selectIdentityRedirects(r.value, ["http://127.0.0.1/callback"]), { ok: true, uris: ["http://127.0.0.1/callback"] });

  const foreign = selectIdentityRedirects(r.value, ["http://127.0.0.1/callback", "https://attacker.example/cb"]);
  assert.equal(foreign.ok, false);
  if (!foreign.ok) assert.match(foreign.error, /does not list/);

  const refused = selectIdentityRedirects(r.value, ["http://evil.example/cb"]);
  assert.equal(refused.ok, false);

  assert.equal(selectIdentityRedirects(r.value, []).ok, false);
  assert.equal(selectIdentityRedirects(r.value, "http://127.0.0.1/callback").ok, false);
});

// ── The built-in entries (§77.8) ────────────────────────────────────────────────────────────────

test("built-in clients: one per documented tool, each with addresses skilly would accept", () => {
  assert.deepEqual([...BUILT_IN_MCP_CLIENTS.map((b) => b.app)].sort(), [...MCP_CLIENT_APPS].sort());
  for (const b of BUILT_IN_MCP_CLIENTS) {
    assert.equal(validateClientName(b.name).ok, true, b.name);
    const uris = validateClientRedirectUris([...b.redirectUris]);
    assert.equal(uris.ok, true, `${b.name}: ${uris.ok ? "" : uris.error}`);
    if (b.source === "metadata") assert.equal(validateIdentityUrl(b.identityUrl).ok, true, b.name);
    else assert.equal(b.identityUrl, null, b.name);
  }
  // Cursor's entry is deliberately narrower than Cursor's own document: local callbacks only.
  const cursor = BUILT_IN_MCP_CLIENTS.find((b) => b.app === "cursor")!;
  assert.ok(cursor.redirectUris.every((u) => !u.startsWith("https://")));
  assert.equal(isMcpClientApp("cursor"), true);
  assert.equal(isMcpClientApp("emacs"), false);
});
