// Unit tests for the retired registration endpoint (SKILLY_SPEC.md §77.3). It used to answer an
// unauthenticated POST with a working client_id; it now answers every method with `410 Gone`.
// No DB and no Next runtime: the handlers take no request at all, which is the point — they cannot
// read a body, and they cannot write a row. Run via `pnpm --filter @skilly/web test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as route from "./route";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

test("every method answers 410 with the same body, and is never cached", async () => {
  for (const method of METHODS) {
    const res = await route[method]();
    assert.equal(res.status, 410, method);
    assert.equal(res.headers.get("cache-control"), "no-store", method);
    const body = (await res.json()) as { error: string; error_description: string };
    assert.equal(body.error, "registration_not_supported", method);
    assert.match(body.error_description, /does not accept client registrations/, method);
    assert.match(body.error_description, /A platform administrator approves MCP clients/, method);
    assert.match(body.error_description, /\/mcp-server\.$/, method);
  }
});

test("HEAD carries the status and no body", async () => {
  const res = await route.HEAD();
  assert.equal(res.status, 410);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(await res.text(), "");
});

// The handlers are declared with NO parameters. A request the old endpoint would have accepted —
// a well-formed RFC 7591 body — is therefore never even read, with MCP on or off.
test("the handlers take no request: nothing a caller sends can be read, parsed or stored", () => {
  for (const method of [...METHODS, "HEAD"] as const) {
    assert.equal(route[method].length, 0, `${method} must not accept the request`);
  }
});

test("the answer names where this registry's MCP page is, from its public base URL", async () => {
  const before = process.env.PUBLIC_BASE_URL;
  process.env.PUBLIC_BASE_URL = "https://skilly.example.com/";
  try {
    const body = (await (await route.POST()).json()) as { error_description: string };
    assert.match(body.error_description, /See https:\/\/skilly\.example\.com\/mcp-server\.$/);
  } finally {
    if (before === undefined) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = before;
  }
});

test("the route exports no registration response fields — nothing that looks like a client_id", async () => {
  const body = (await (await route.POST()).json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["error", "error_description"]);
});
