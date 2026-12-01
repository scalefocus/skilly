// Fetching a client identity document (SKILLY_SPEC.md §77.5). Server-only.
//
// An identity document is a small JSON file a tool publishes at an https URL, which it presents as
// its `client_id` (the MCP authorization spec of 2025-11-25 calls it a Client ID Metadata
// Document). skilly fetches one ONLY when a platform admin asks — Preview, Approve or Refresh —
// and keeps a snapshot. It is never fetched during a sign-in, so a sign-in can never make skilly
// call a URL the caller picked.
//
// The admin still chooses the URL, so the fetch is treated as an SSRF sink:
//   - the host is classified with the same rules pointer ingest and the AI base URL use (§49.11),
//     and private, loopback and link-local addresses are refused;
//   - the connection is PINNED to the address that was classified, so a second DNS answer cannot
//     swap the target between the check and the request;
//   - one GET, no credentials, no redirect followed, a 5-second budget and a 64 KiB body cap.
import { lookup } from "node:dns/promises";
import https from "node:https";
import type { LookupFunction } from "node:net";
import {
  MCP_IDENTITY_DOC_MAX_BYTES,
  MCP_IDENTITY_FETCH_TIMEOUT_MS,
  blockedIpClass,
  isLocalHostname,
  validateIdentityDocument,
  validateIdentityUrl,
  type IdentityDocument,
  type IdentityFailure,
} from "@skilly/shared";

export interface ResolvedAddress {
  address: string;
  family: number;
}

/** What the transport hands back: a status and a body to read under the size cap. */
export interface IdentityResponse {
  status: number;
  body: AsyncIterable<Uint8Array>;
  close(): void;
}

export type IdentityResolver = (host: string) => Promise<ResolvedAddress[]>;
export type IdentityTransport = (url: URL, address: ResolvedAddress, signal: AbortSignal) => Promise<IdentityResponse>;

/** Override points for tests. No test fetches an identity document over the network (§77.14). */
let resolveImpl: IdentityResolver | undefined;
let transportImpl: IdentityTransport | undefined;
let timeoutMs = MCP_IDENTITY_FETCH_TIMEOUT_MS;
export function __setIdentityFetchForTests(
  o: { resolve?: IdentityResolver; transport?: IdentityTransport; timeoutMs?: number } | undefined,
): void {
  resolveImpl = o?.resolve;
  transportImpl = o?.transport;
  timeoutMs = o?.timeoutMs ?? MCP_IDENTITY_FETCH_TIMEOUT_MS;
}

const bareHost = (hostname: string) => hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "").replace(/\.$/, "");

/** One GET over TLS to the pinned address. The certificate is still checked against the host name. */
const httpsTransport: IdentityTransport = (url, address, signal) =>
  new Promise((resolve, reject) => {
    // Node asks for a list when it races address families and for a single address otherwise.
    const pinned = ((_hostname: string, options: unknown, callback: (...args: unknown[]) => void) => {
      const wantsAll = typeof options === "object" && options !== null && (options as { all?: boolean }).all === true;
      if (wantsAll) callback(null, [{ address: address.address, family: address.family }]);
      else callback(null, address.address, address.family);
    }) as unknown as LookupFunction;
    const req = https.request(
      {
        protocol: "https:",
        host: bareHost(url.hostname),
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: { accept: "application/json", "user-agent": "skilly-registry" },
        lookup: pinned,
        agent: false,
        signal,
      },
      (res) => resolve({ status: res.statusCode ?? 0, body: res, close: () => res.destroy() }),
    );
    req.on("error", reject);
    req.end();
  });

export type IdentityFetchResult =
  | { ok: true; document: IdentityDocument }
  | { ok: false; reason: IdentityFailure; detail: string };

const fail = (reason: IdentityFailure, detail: string): IdentityFetchResult => ({ ok: false, reason, detail });

/** Classify the host and return the one address the request will connect to. */
async function checkedAddress(url: URL): Promise<{ ok: true; address: ResolvedAddress } | { ok: false; result: IdentityFetchResult }> {
  const host = bareHost(url.hostname);
  const refuse = (detail: string) => ({ ok: false as const, result: fail("blocked_host", detail) });
  if (isLocalHostname(host)) return refuse("the identity URL points at a local or internal host");
  if (!host.includes(".") && !host.includes(":")) return refuse("the identity URL's host must be fully qualified");

  const literal = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
  if (literal) {
    if (blockedIpClass(host)) return refuse("the identity URL points at a private, loopback or link-local address");
    return { ok: true, address: { address: host, family: host.includes(":") ? 6 : 4 } };
  }

  let addresses: ResolvedAddress[];
  try {
    addresses = await (resolveImpl ?? ((h: string) => lookup(h, { all: true })))(host);
  } catch {
    return { ok: false, result: fail("unreachable", "the identity URL's host could not be resolved") };
  }
  if (addresses.length === 0) return { ok: false, result: fail("unreachable", "the identity URL's host could not be resolved") };
  // ANY non-public answer refuses the host — a name that resolves to both a public and a private
  // address is the shape a rebinding attempt takes.
  const blocked = addresses.find((a) => blockedIpClass(a.address));
  if (blocked) return refuse("the identity URL's host resolves to a private, loopback or link-local address");
  return { ok: true, address: addresses[0]! };
}

async function fetchDocument(raw: unknown): Promise<IdentityFetchResult> {
  const shape = validateIdentityUrl(raw);
  if (!shape.ok) return fail(shape.reason, shape.detail);
  const url = shape.value;
  const text = (raw as string).trim();

  const target = await checkedAddress(url);
  if (!target.ok) return target.result;

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  let res: IdentityResponse | null = null;
  try {
    res = await (transportImpl ?? httpsTransport)(url, target.address, abort.signal);
    if (res.status >= 300 && res.status < 400) return fail("redirected", "the identity URL answered with a redirect, and skilly follows none");
    if (res.status !== 200) return fail("unreachable", `the identity URL answered ${res.status}`);

    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > MCP_IDENTITY_DOC_MAX_BYTES) {
        return fail("too_large", `the document is larger than ${MCP_IDENTITY_DOC_MAX_BYTES / 1024} KiB`);
      }
      chunks.push(Buffer.from(chunk));
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return fail("not_json", "the identity URL did not answer with JSON");
    }
    // Compared against the URL exactly as it was given: that string is the client_id the tool sends.
    const judged = validateIdentityDocument(text, parsed);
    return judged.ok ? { ok: true, document: judged.value } : fail(judged.reason, judged.detail);
  } catch {
    return abort.signal.aborted
      ? fail("unreachable", `the identity URL did not answer within ${timeoutMs / 1000} seconds`)
      : fail("unreachable", "the identity URL could not be reached");
  } finally {
    clearTimeout(timer);
    res?.close();
  }
}

/**
 * Fetch and judge the identity document at `raw`. Writes ONE structured log line with the URL, the
 * outcome and the duration — never the document's body.
 */
export async function fetchClientIdentity(raw: unknown): Promise<IdentityFetchResult> {
  const started = Date.now();
  const result = await fetchDocument(raw);
  console.log(
    JSON.stringify({
      level: result.ok ? "info" : "warn",
      msg: "mcp identity document fetch",
      url: typeof raw === "string" ? raw.trim().slice(0, 512) : null,
      outcome: result.ok ? "ok" : result.reason,
      durationMs: Date.now() - started,
    }),
  );
  return result;
}
