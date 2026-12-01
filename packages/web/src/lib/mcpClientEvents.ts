// System-log events for a client that /oauth/authorize refused (SKILLY_SPEC.md §77.6, §25).
//
//   mcp_client_not_approved      — an identity URL nobody approved (`unknown_url`), or a client that
//                                  registered itself before §77 and was never approved (`unreviewed`);
//   mcp_client_redirect_mismatch — an approved client sent a return address it is not approved for,
//                                  which is how a vendor changing its callback shows up.
//
// These are the admin's only signal that someone tried a client they have not approved — there is
// deliberately no pending queue (§77 decision 11). But the request that causes one is
// UNAUTHENTICATED, so a caller must not be able to fill the log: at most one event per client ID,
// reason and hour, and at most 60 events an hour in total per web instance. State is per-process,
// like the rate limiter's.
import { recordSystemEvent } from "./systemLog";

export type ClientRefusalCode = "mcp_client_not_approved" | "mcp_client_redirect_mismatch";

const WINDOW_MS = 3_600_000;
export const CLIENT_EVENTS_PER_HOUR = 60;

/** Only keys that actually produced an event are kept, so this holds at most 60 entries a window. */
const seen = new Map<string, number>();
let windowStart = 0;
let windowCount = 0;

/** Decide whether this refusal earns an event, and count it if so. */
export function claimClientEvent(key: string, now: number = Date.now()): boolean {
  if (now - windowStart >= WINDOW_MS) {
    windowStart = now;
    windowCount = 0;
    for (const [k, at] of seen) if (now - at >= WINDOW_MS) seen.delete(k);
  }
  const last = seen.get(key);
  if (last !== undefined && now - last < WINDOW_MS) return false;
  if (windowCount >= CLIENT_EVENTS_PER_HOUR) return false;
  windowCount++;
  seen.set(key, now);
  return true;
}

export function __resetClientEventsForTests(): void {
  seen.clear();
  windowStart = 0;
  windowCount = 0;
}

/** The client ID as it may appear in a message: cut to 200 characters (§77.6). */
export function cutClientId(clientId: string): string {
  return clientId.slice(0, 200);
}

/**
 * Record a refused client, throttled. Never throws: telemetry must not turn a refusal page into a
 * 500. `message` must not carry a query string (CLAUDE.md invariant #6).
 */
export async function recordClientRefusal(code: ClientRefusalCode, reason: string, clientId: string, message: string): Promise<boolean> {
  if (!claimClientEvent(`${code}|${reason}|${cutClientId(clientId)}`)) return false;
  try {
    await recordSystemEvent({
      status: 400,
      method: "GET",
      route: "/oauth/authorize",
      path: "/oauth/authorize",
      userId: null,
      errorCode: code,
      message,
      requestId: null,
      durationMs: null,
      source: "web",
    });
    return true;
  } catch {
    return false;
  }
}
