// Unit tests for fetching a client identity document (SKILLY_SPEC.md §77.5). The admin chooses the
// URL, so the fetch is an SSRF sink: these pin what is refused BEFORE any request, that no redirect
// is followed, and that the body is read under a cap. DNS and the transport are stubbed — no test
// fetches an identity document over the network (§77.14).
// Run via `pnpm --filter @skilly/web test:unit`.
import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import {
  __setIdentityFetchForTests,
  fetchClientIdentity,
  type IdentityResponse,
  type ResolvedAddress,
} from "./mcpIdentity";

const URL_ = "https://tool.example/oauth/client.json";
const DOC = { client_id: URL_, client_name: "Tool", redirect_uris: ["http://127.0.0.1/callback", "https://tool.example/redirect"] };
const PUBLIC: ResolvedAddress[] = [{ address: "93.184.216.34", family: 4 }];

function bytes(...chunks: Array<string | Uint8Array>): AsyncIterable<Uint8Array> {
  return (async function* () {
    for (const c of chunks) yield typeof c === "string" ? new TextEncoder().encode(c) : c;
  })();
}

interface Calls {
  resolved: string[];
  requests: Array<{ url: string; address: string }>;
  closed: number;
}

/** Stub DNS and the transport; returns what was asked of each. */
function stub(opts: {
  addresses?: ResolvedAddress[] | Error;
  status?: number;
  body?: AsyncIterable<Uint8Array>;
  transportError?: Error;
  hang?: boolean;
  timeoutMs?: number;
} = {}): Calls {
  const calls: Calls = { resolved: [], requests: [], closed: 0 };
  __setIdentityFetchForTests({
    timeoutMs: opts.timeoutMs,
    resolve: async (host) => {
      calls.resolved.push(host);
      const a = opts.addresses ?? PUBLIC;
      if (a instanceof Error) throw a;
      return a;
    },
    transport: async (url, address, signal): Promise<IdentityResponse> => {
      calls.requests.push({ url: url.href, address: address.address });
      if (opts.transportError) throw opts.transportError;
      if (opts.hang) {
        await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
      }
      return { status: opts.status ?? 200, body: opts.body ?? bytes(JSON.stringify(DOC)), close: () => void calls.closed++ };
    },
  });
  return calls;
}

const reasonOf = async (url: unknown) => {
  const r = await fetchClientIdentity(url);
  return r.ok ? "ok" : r.reason;
};

// The fetch writes one structured log line; keep the test output quiet and inspect it where needed.
const logged: string[] = [];
mock.method(console, "log", (line: unknown) => void logged.push(String(line)));
afterEach(() => {
  __setIdentityFetchForTests(undefined);
  logged.length = 0;
});

test("a valid document is fetched from the address that was checked", async () => {
  const calls = stub({ addresses: [{ address: "93.184.216.34", family: 4 }, { address: "93.184.216.35", family: 4 }] });
  const r = await fetchClientIdentity(`  ${URL_}  `);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.document.clientId, URL_);
  assert.equal(r.document.clientName, "Tool");
  assert.deepEqual(r.document.redirectUris.map((x) => x.uri), DOC.redirect_uris);
  assert.deepEqual(calls.resolved, ["tool.example"]);
  // ONE request, pinned to the first address that was classified — never a second DNS answer.
  assert.deepEqual(calls.requests, [{ url: URL_, address: "93.184.216.34" }]);
  assert.equal(calls.closed, 1);
});

test("an identity URL that is not https with a path is refused before DNS or any request", async () => {
  const calls = stub();
  for (const bad of ["http://tool.example/client.json", "https://tool.example/", "https://u:p@tool.example/c.json", "https://tool.example/c.json#x", "", 42]) {
    assert.equal(await reasonOf(bad), "not_https", String(bad));
  }
  assert.deepEqual(calls.resolved, []);
  assert.deepEqual(calls.requests, []);
});

test("a local or internal host name is refused before DNS or any request", async () => {
  const calls = stub();
  for (const url of [
    "https://localhost/client.json",
    "https://app.localhost/client.json",
    "https://registry.internal/client.json",
    "https://printer.local/client.json",
    "https://intranet/client.json", // a bare single-label name
  ]) {
    assert.equal(await reasonOf(url), "blocked_host", url);
  }
  assert.deepEqual(calls.resolved, []);
  assert.deepEqual(calls.requests, []);
});

test("a private, loopback or link-local address literal is refused before any request", async () => {
  const calls = stub();
  for (const url of [
    "https://127.0.0.1/client.json",
    "https://10.0.0.5/client.json",
    "https://192.168.1.10/client.json",
    "https://169.254.169.254/latest/meta-data", // the cloud metadata endpoint
    "https://[::1]/client.json",
    "https://[fd00::1]/client.json",
  ]) {
    assert.equal(await reasonOf(url), "blocked_host", url);
  }
  assert.deepEqual(calls.requests, []);
});

test("a host that RESOLVES to a private address is refused before any request", async () => {
  for (const addresses of [
    [{ address: "10.0.0.5", family: 4 }],
    [{ address: "169.254.169.254", family: 4 }],
    [{ address: "::1", family: 6 }],
    // One public answer beside a private one is the shape a rebinding attempt takes.
    [{ address: "93.184.216.34", family: 4 }, { address: "192.168.0.7", family: 4 }],
  ] as ResolvedAddress[][]) {
    const calls = stub({ addresses });
    assert.equal(await reasonOf(URL_), "blocked_host", JSON.stringify(addresses));
    assert.deepEqual(calls.requests, [], "no request may leave for a blocked host");
  }
});

test("a host that cannot be resolved or reached is unreachable", async () => {
  let calls = stub({ addresses: new Error("ENOTFOUND") });
  assert.equal(await reasonOf(URL_), "unreachable");
  assert.deepEqual(calls.requests, []);

  calls = stub({ addresses: [] });
  assert.equal(await reasonOf(URL_), "unreachable");

  stub({ transportError: new Error("ECONNREFUSED") });
  assert.equal(await reasonOf(URL_), "unreachable");

  for (const status of [404, 401, 500, 204]) {
    stub({ status });
    assert.equal(await reasonOf(URL_), "unreachable", String(status));
  }
});

test("a redirect is refused, never followed", async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const calls = stub({ status });
    const r = await fetchClientIdentity(URL_);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "redirected", String(status));
    assert.equal(calls.requests.length, 1, "exactly one request: the redirect target is never fetched");
    assert.equal(calls.closed, 1);
  }
});

test("a body over 64 KiB is refused, and the response is closed without reading the rest", async () => {
  let yielded = 0;
  const endless = (async function* () {
    for (;;) {
      yielded++;
      yield new Uint8Array(16 * 1024);
    }
  })();
  const calls = stub({ body: endless });
  assert.equal(await reasonOf(URL_), "too_large");
  assert.equal(calls.closed, 1);
  assert.ok(yielded <= 6, `read stopped at the cap (${yielded} chunks of 16 KiB)`);

  // Exactly at the cap is fine as far as size goes (it then fails as JSON, not as too large).
  stub({ body: bytes(new Uint8Array(64 * 1024).fill(32)) });
  assert.equal(await reasonOf(URL_), "not_json");
});

test("an answer that is not a JSON object is refused", async () => {
  stub({ body: bytes("<!doctype html><title>Sign in</title>") });
  assert.equal(await reasonOf(URL_), "not_json");
  stub({ body: bytes("[1,2,3]") });
  assert.equal(await reasonOf(URL_), "not_json");
  stub({ body: bytes("") });
  assert.equal(await reasonOf(URL_), "not_json");
});

test("the document is judged against the URL exactly as it was given", async () => {
  stub({ body: bytes(JSON.stringify({ ...DOC, client_id: `${URL_}/` })) });
  assert.equal(await reasonOf(URL_), "client_id_mismatch");
  stub({ body: bytes(JSON.stringify({ ...DOC, token_endpoint_auth_method: "client_secret_post" })) });
  assert.equal(await reasonOf(URL_), "confidential_client");
  stub({ body: bytes(JSON.stringify({ ...DOC, redirect_uris: ["http://evil.example/cb"] })) });
  assert.equal(await reasonOf(URL_), "no_usable_redirect");
  // A document split across chunks is reassembled before it is parsed.
  const text = JSON.stringify(DOC);
  stub({ body: bytes(text.slice(0, 20), text.slice(20)) });
  assert.equal(await reasonOf(URL_), "ok");
});

test("a server that does not answer in time is unreachable", async () => {
  const calls = stub({ hang: true, timeoutMs: 40 });
  const started = Date.now();
  const r = await fetchClientIdentity(URL_);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, "unreachable");
    assert.match(r.detail, /did not answer within/);
  }
  assert.ok(Date.now() - started < 2000, "the budget is enforced");
  assert.equal(calls.requests.length, 1);
});

test("one structured log line per fetch: the URL, the outcome and the duration — never the body", async () => {
  stub({ body: bytes(JSON.stringify({ ...DOC, client_name: "SECRET-LOOKING-NAME" })) });
  await fetchClientIdentity(URL_);
  assert.equal(logged.length, 1);
  const line = JSON.parse(logged[0]!) as Record<string, unknown>;
  assert.equal(line.msg, "mcp identity document fetch");
  assert.equal(line.url, URL_);
  assert.equal(line.outcome, "ok");
  assert.equal(typeof line.durationMs, "number");
  assert.doesNotMatch(logged[0]!, /SECRET-LOOKING-NAME/);

  logged.length = 0;
  stub({ status: 302 });
  await fetchClientIdentity(URL_);
  assert.equal((JSON.parse(logged[0]!) as { outcome: string }).outcome, "redirected");
});
