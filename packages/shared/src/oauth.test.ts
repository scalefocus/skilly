import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pkceChallenge,
  verifyPkce,
  resourceMatches,
  coerceMcpEnabled,
  coerceMcpAccessTtlMinutes,
  coerceMcpRefreshTtlDays,
  coerceMcpInlineUploadBytes,
  coerceMcpResourceBytes,
  assertMcpAccessTtlMinutes,
  authorizationServerMetadata,
  protectedResourceMetadata,
  wwwAuthenticate,
  MCP_ACCESS_TTL_DEFAULT_MINUTES,
  MCP_REFRESH_TTL_DEFAULT_DAYS,
  MCP_INLINE_UPLOAD_DEFAULT_BYTES,
  MCP_RESOURCE_DEFAULT_BYTES,
  accessTokenExpiry,
  refreshTokenExpiry,
  authCodeExpiry,
  stripTrailingSlashes,
} from "./oauth.js";

const VERIFIER = "a".repeat(43);

test("PKCE S256 round-trips and rejects a wrong verifier", () => {
  const challenge = pkceChallenge(VERIFIER);
  assert.equal(verifyPkce(VERIFIER, challenge), true);
  assert.equal(verifyPkce("b".repeat(43), challenge), false);
});

test("PKCE rejects malformed verifiers (too short, illegal chars) and an empty challenge", () => {
  assert.equal(verifyPkce("short", pkceChallenge("short")), false);
  const bad = "a".repeat(42) + "!";
  assert.equal(verifyPkce(bad, pkceChallenge(bad)), false);
  assert.equal(verifyPkce(VERIFIER, ""), false);
});

test("resource indicator: ours matches, another server's does not", () => {
  const canonical = "https://skilly.example.com/mcp";
  assert.equal(resourceMatches(canonical, undefined), true);
  assert.equal(resourceMatches(canonical, "https://skilly.example.com/mcp"), true);
  assert.equal(resourceMatches(canonical, "https://skilly.example.com"), true);
  assert.equal(resourceMatches(canonical, "https://SKILLY.example.com/mcp"), true);
  assert.equal(resourceMatches(canonical, "https://other.example.com/mcp"), false);
  assert.equal(resourceMatches(canonical, "https://skilly.example.com/other"), false);
  assert.equal(resourceMatches(canonical, "garbage"), false);
});

test("settings coercion: MCP ships ON, out-of-range values fall back to defaults", () => {
  assert.equal(coerceMcpEnabled(undefined), true);
  assert.equal(coerceMcpEnabled(true), true);
  assert.equal(coerceMcpEnabled("nonsense"), true);
  assert.equal(coerceMcpEnabled(false), false);

  assert.equal(coerceMcpAccessTtlMinutes(30), 30);
  assert.equal(coerceMcpAccessTtlMinutes(0), MCP_ACCESS_TTL_DEFAULT_MINUTES);
  assert.equal(coerceMcpAccessTtlMinutes(99999), MCP_ACCESS_TTL_DEFAULT_MINUTES);
  assert.equal(coerceMcpAccessTtlMinutes(1.5), MCP_ACCESS_TTL_DEFAULT_MINUTES);

  assert.equal(coerceMcpRefreshTtlDays(30), 30);
  assert.equal(coerceMcpRefreshTtlDays(-1), MCP_REFRESH_TTL_DEFAULT_DAYS);

  assert.equal(coerceMcpInlineUploadBytes(1024 * 1024), 1024 * 1024);
  assert.equal(coerceMcpInlineUploadBytes(1), MCP_INLINE_UPLOAD_DEFAULT_BYTES);
  assert.equal(coerceMcpResourceBytes(1), MCP_RESOURCE_DEFAULT_BYTES);
});

test("admin-facing assertions throw a message worth showing", () => {
  assert.equal(assertMcpAccessTtlMinutes(60), 60);
  assert.throws(() => assertMcpAccessTtlMinutes(0), /between 5 and 1440/);
});

test("metadata documents point at the right split endpoints", () => {
  const md = authorizationServerMetadata("https://skilly.example.com/");
  assert.equal(md.issuer, "https://skilly.example.com");
  assert.equal(md.authorization_endpoint, "https://skilly.example.com/oauth/authorize");
  assert.equal(md.token_endpoint, "https://skilly.example.com/oauth/token");
  assert.deepEqual(md.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(md.grant_types_supported, ["authorization_code", "refresh_token"]);
  assert.deepEqual(md.token_endpoint_auth_methods_supported, ["none"]);
  // §77.3: nothing registers itself, and identity documents are advertised.
  assert.equal("registration_endpoint" in md, false);
  assert.equal(md.client_id_metadata_document_supported, true);

  const prm = protectedResourceMetadata("https://skilly.example.com");
  assert.equal(prm.resource, "https://skilly.example.com/mcp");
  assert.deepEqual(prm.authorization_servers, ["https://skilly.example.com"]);

  assert.match(wwwAuthenticate("https://skilly.example.com"), /resource_metadata="https:\/\/skilly\.example\.com\/\.well-known\/oauth-protected-resource"/);
});

test("expiries are computed from the given clock", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(accessTokenExpiry(60, now).toISOString(), "2026-01-01T01:00:00.000Z");
  assert.equal(refreshTokenExpiry(2, now).toISOString(), "2026-01-03T00:00:00.000Z");
  assert.equal(authCodeExpiry(now).toISOString(), "2026-01-01T00:01:00.000Z");
});

test("stripTrailingSlashes is linear and behaves like the regex it replaced", () => {
  assert.equal(stripTrailingSlashes("https://a.example.com/"), "https://a.example.com");
  assert.equal(stripTrailingSlashes("https://a.example.com///"), "https://a.example.com");
  assert.equal(stripTrailingSlashes("https://a.example.com"), "https://a.example.com");
  assert.equal(stripTrailingSlashes("/"), "");
  assert.equal(stripTrailingSlashes(""), "");
  assert.equal(stripTrailingSlashes("/a//b/"), "/a//b"); // only TRAILING slashes go

  // The reason it isn't a regex (CodeQL js/polynomial-redos): an end-anchored `+` over the slash
  // character re-tries from every position in a long run. This must stay fast.
  const adversarial = `https://a.example.com${"/".repeat(100_000)}x`;
  const started = process.hrtime.bigint();
  assert.equal(stripTrailingSlashes(adversarial), adversarial); // trailing char isn't a slash
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 250, `strip took ${ms}ms on adversarial input`);
});

test("metadata + resource checks survive a base URL with trailing slashes", () => {
  const md = authorizationServerMetadata("https://skilly.example.com///");
  assert.equal(md.issuer, "https://skilly.example.com");
  assert.equal(md.token_endpoint, "https://skilly.example.com/oauth/token");
  assert.equal(resourceMatches("https://skilly.example.com/mcp", "https://skilly.example.com/mcp/"), true);
});
