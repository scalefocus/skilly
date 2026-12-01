// Guard for every route that serves STORED bundle bytes unchanged (SKILLY_SPEC.md §6 *Verbatim
// downloads are guarded*). A bundle ingested since the §6 archive entry check always passes; one
// stored earlier may hold a link, special file or `..` name that extraction skipped or misread —
// re-created on the downloader's machine if served. Such a bundle is not served as a file.
//
// Reads of stored artifacts (publish, readme, file browser, search, …) are NOT guarded: they
// extract, and extraction never writes a link out. Only the verbatim byte paths call this.
import { formatArchiveEntryProblems, type ArchiveEntryProblem } from "@skilly/shared";
import { archiveEntryProblems } from "./bundle";

/** 409 copy for `GET /api/skills/:ns/:slug/download`. Names no entry. */
export const SKILL_BUNDLE_REFUSED =
  "This bundle contains a link or an unsafe file name, so skilly does not serve it as a file. Install the skill with its install command instead.";
/** 409 copy for `GET /api/proposals/:id/artifact`. Names no entry. */
export const PROPOSAL_BUNDLE_REFUSED =
  "This bundle contains a link or an unsafe file name, so skilly does not serve it as a file. Review its files in the file browser instead.";

/** Thrown by `assertServableBundle`; the route answers 409 with its own copy. */
export class UnsafeStoredBundleError extends Error {
  constructor(readonly artifactKey: string, readonly problemCount: number) {
    super(`stored bundle ${artifactKey} fails the archive entry check`);
    this.name = "UnsafeStoredBundleError";
  }
}

// A stored artifact never changes (immutable key, §6), so its verdict is cached per key for the
// life of the process. Bounded: past the cap the oldest verdict is forgotten (and recomputed if
// that bundle is downloaded again). A failed listing is never cached.
const MAX_VERDICTS = 5000;
const verdicts = new Map<string, Promise<ArchiveEntryProblem[]>>();

/** The stored bundle's refused entries (empty = it may be served), cached per artifact key. */
export function storedBundleProblems(artifactKey: string, bytes: Buffer, filename?: string | null): Promise<ArchiveEntryProblem[]> {
  const hit = verdicts.get(artifactKey);
  if (hit) return hit;
  const verdict = archiveEntryProblems(bytes, filename ?? undefined);
  if (verdicts.size >= MAX_VERDICTS) {
    const oldest = verdicts.keys().next();
    if (!oldest.done) verdicts.delete(oldest.value);
  }
  verdicts.set(artifactKey, verdict);
  verdict.catch(() => {
    if (verdicts.get(artifactKey) === verdict) verdicts.delete(artifactKey);
  });
  return verdict;
}

/** Test-only: forget every cached verdict. */
export function clearStoredBundleVerdicts(): void {
  verdicts.clear();
}

/**
 * Throws `UnsafeStoredBundleError` when the stored bundle fails the §6 archive entry check, after
 * writing the structured `warn` line platform admins use to find affected bundles (there is no
 * sweep). The entry names in the log are JSON-quoted and capped like the upload refusal's.
 */
export async function assertServableBundle(input: { route: string; artifactKey: string; bytes: Buffer; filename?: string | null }): Promise<void> {
  const problems = await storedBundleProblems(input.artifactKey, input.bytes, input.filename);
  if (problems.length === 0) return;
  console.warn(
    JSON.stringify({
      level: "warn",
      msg: "stored bundle not served: it fails the archive entry check",
      route: input.route,
      artifactKey: input.artifactKey,
      entries: problems.length,
      first: formatArchiveEntryProblems(problems.slice(0, 3)),
    }),
  );
  throw new UnsafeStoredBundleError(input.artifactKey, problems.length);
}
