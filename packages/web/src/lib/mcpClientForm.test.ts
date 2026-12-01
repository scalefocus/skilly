// Unit tests for the Administration card's client forms (SKILLY_SPEC.md §77.5, §77.10): which
// return-address boxes arrive ticked, and what a refresh changed. Pure — no React.
// Run via `pnpm --filter @skilly/web test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { IdentityRedirect } from "@skilly/shared/mcp-clients";
import { addressLines, defaultTicks, describeClientError, refreshDiff, toggleTick } from "./mcpClientForm";

const loop = (uri: string): IdentityRedirect => ({ uri, leadsTo: "this computer", loopback: true, allowed: true });
const host = (uri: string, leadsTo: string): IdentityRedirect => ({ uri, leadsTo, loopback: false, allowed: true });
const refused = (uri: string): IdentityRedirect => ({ uri, leadsTo: "evil.example", loopback: false, allowed: false, reason: "http redirect_uri is only allowed on loopback" });

// Cursor's published document, as read on 2026-11-30: two local callbacks, its cloud agents, and a
// third party's host. The reason an admin approves each address rather than the document.
const CURSOR_DOC = [
  host("https://www.cursor.com/agents/mcp/oauth/callback", "www.cursor.com"),
  host("https://grok.com/connectors-oauth-exchange-code/", "grok.com"),
  loop("http://localhost:8787/callback"),
  loop("http://127.0.0.1:8787/callback"),
];

test("a new client: only addresses on the user's own machine arrive ticked", () => {
  assert.deepEqual(defaultTicks(CURSOR_DOC), ["http://localhost:8787/callback", "http://127.0.0.1:8787/callback"]);
  // A document with no local address arrives with nothing ticked: the admin must choose.
  assert.deepEqual(defaultTicks([host("https://claude.ai/api/mcp/auth_callback", "claude.ai")]), []);
});

test("an address skilly refuses is never ticked, even on a refresh that had it", () => {
  const doc = [loop("http://127.0.0.1/callback"), refused("http://evil.example/cb")];
  assert.deepEqual(defaultTicks(doc), ["http://127.0.0.1/callback"]);
  assert.deepEqual(defaultTicks(doc, ["http://evil.example/cb"]), ["http://127.0.0.1/callback"]);
});

test("a refresh: what is approved stays ticked, and an added address follows the new-client rule", () => {
  // VS Code today: one local callback and its own host, both approved.
  const current = ["http://127.0.0.1:33418/", "https://vscode.dev/redirect"];
  const doc = [
    loop("http://127.0.0.1:33418/"),
    host("https://vscode.dev/redirect", "vscode.dev"),
    loop("http://localhost:33418/"), // added, local → ticked
    host("https://insiders.vscode.dev/redirect", "insiders.vscode.dev"), // added, remote → not ticked
  ];
  assert.deepEqual(defaultTicks(doc, current), ["http://127.0.0.1:33418/", "https://vscode.dev/redirect", "http://localhost:33418/"]);
  assert.deepEqual(refreshDiff(doc, current), {
    added: ["http://localhost:33418/", "https://insiders.vscode.dev/redirect"],
    removed: [],
  });
});

test("a refresh: an address the document no longer lists cannot stay ticked", () => {
  const current = ["http://127.0.0.1:33418/", "https://vscode.dev/redirect"];
  const doc = [loop("http://127.0.0.1:33418/")];
  assert.deepEqual(defaultTicks(doc, current), ["http://127.0.0.1:33418/"]);
  assert.deepEqual(refreshDiff(doc, current), { added: [], removed: ["https://vscode.dev/redirect"] });
});

test("a refresh: an approved remote address the admin had left unticked stays unticked", () => {
  // The admin approved the local callback only; the document still lists the remote one.
  const doc = [loop("http://127.0.0.1:33418/"), host("https://vscode.dev/redirect", "vscode.dev")];
  assert.deepEqual(defaultTicks(doc, ["http://127.0.0.1:33418/"]), ["http://127.0.0.1:33418/"]);
});

test("return addresses typed one per line", () => {
  assert.deepEqual(addressLines("http://localhost:8787/callback\r\n\n  https://a.example/cb  \nhttp://localhost:8787/callback\n"), [
    "http://localhost:8787/callback",
    "https://a.example/cb",
  ]);
  assert.deepEqual(addressLines("   \n"), []);
});

test("ticks toggle", () => {
  assert.deepEqual(toggleTick(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggleTick(["a", "b"], "a"), ["b"]);
});

test("a failure names its reason beside what it means", () => {
  assert.equal(describeClientError("blocked_host", "the identity URL points at a local or internal host", 422), "the identity URL points at a local or internal host (blocked_host)");
  assert.equal(describeClientError("client_exists", undefined, 409), "client_exists");
  assert.equal(describeClientError(undefined, undefined, 500), "Failed (500)");
});
