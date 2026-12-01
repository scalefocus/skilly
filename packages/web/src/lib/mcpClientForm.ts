// The Administration card's client forms (SKILLY_SPEC.md §77.5, §77.10) — the pure half: which
// return-address boxes arrive ticked, and what a refresh changed. No React, no fetch, so the rules
// an admin relies on are unit-tested rather than buried in a component.
import type { IdentityRedirect } from "@skilly/shared/mcp-clients";

/** One return address per line → the list the API takes. Blank lines and repeats are dropped. */
export function addressLines(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const uri = line.trim();
    if (uri && !out.includes(uri)) out.push(uri);
  }
  return out;
}

/**
 * Which boxes arrive ticked (§77 decision 5). The admin approves each return address, not the
 * document as a whole — a published document can list hosts that have nothing to do with the tool
 * the admin has in mind.
 *
 *   - a new client: addresses on the user's own machine are ticked; every other address is not;
 *   - a refresh (`current` given): what is approved today stays ticked if the document still lists
 *     it, and an address the document ADDED follows the rule for a new one;
 *   - an address §77.7 refuses is never ticked — its box is disabled.
 */
export function defaultTicks(redirects: readonly IdentityRedirect[], current?: readonly string[]): string[] {
  return redirects.filter((r) => r.allowed && (r.loopback || current?.includes(r.uri) === true)).map((r) => r.uri);
}

/** For a refresh: what the document added since the snapshot, and what it no longer lists. */
export function refreshDiff(redirects: readonly IdentityRedirect[], current: readonly string[]): { added: string[]; removed: string[] } {
  const listed = redirects.map((r) => r.uri);
  return {
    added: listed.filter((u) => !current.includes(u)),
    removed: current.filter((u) => !listed.includes(u)),
  };
}

/** Flip one tick. */
export function toggleTick(ticks: readonly string[], uri: string): string[] {
  return ticks.includes(uri) ? ticks.filter((u) => u !== uri) : [...ticks, uri];
}

/** What an admin reads when a fetch fails: the reason by name, then what it means. */
export function describeClientError(error: string | undefined, detail: string | undefined, status: number): string {
  if (error && detail) return `${detail} (${error})`;
  return detail ?? error ?? `Failed (${status})`;
}
