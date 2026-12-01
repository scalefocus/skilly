// What the download route serves for a stored artifact (SKILLY_SPEC.md §6, §10). A clean stored
// archive is served verbatim; one that is not clean — it holds a link, a special file or a traversal
// name, accepted before §6 *Clean archives only* existed — is rebuilt in its own format from the
// extracted file list (§6 *Sanitised re-pack*), so a download can never hand a consumer's extractor
// an entry skilly's validation and scanners never saw. The stored object is never rewritten.
//
// Free of the database and the object store (download.ts does those lookups), so the whole decision
// is unit-testable.
import { downloadContentType, countArchiveProblems, isCleanArchive, type ArchiveProblemCounts } from "@skilly/shared";
import { extractBundle, listArchiveEntries, packBundle } from "./bundle";
import { createTtlCache } from "./ttlCache";

export interface SkillDownload {
  /** `<slug>-<semver>` — the route hands it, with `ext`, to the shared header helper (§78.6). */
  stem: string;
  /** The resolved extension (`skill`, `zip`, `tar.gz`, …) — always chosen here, never stored text. */
  ext: string;
  contentType: string;
  bytes: Buffer;
}

/** Requested download format mismatches the stored artifact (e.g. `tar.gz` of a zip bundle) —
 *  the route maps this to a 400, distinct from the 404 "no artifact" case. */
export class DownloadFormatError extends Error {}

export type DownloadFormat = "skill" | "tar.gz";

export interface StoredArtifact {
  /** The immutable object key: the classification cache key. */
  key: string;
  bytes: Buffer;
  /** The recorded original upload filename; null for pre-0040 versions and pointer mirrors. */
  filename: string | null;
  /** Magic-byte sniff of `bytes`. */
  sniffed: "gzip" | "zip" | null;
  /** The extension a verbatim download is served under (§6 *Original upload preserved verbatim*). */
  ext: string;
  stem: string;
  /** For the structured log lines only. */
  skillId: string;
  semver: string;
}

interface Classification {
  kind: "gzip" | "zip";
  clean: boolean;
  problems: ArchiveProblemCounts;
}

// Classification is a pure function of the immutable stored bytes, so it is cached per artifact key
// (§6); a tarball is otherwise decompressed end to end on every download just to read its headers.
const CLASSIFY_TTL_MS = Number(process.env.ARCHIVE_CLASSIFY_CACHE_TTL_MS ?? 3_600_000);
const classifications = createTtlCache<Classification>(CLASSIFY_TTL_MS);

function classify(a: StoredArtifact): Promise<Classification> {
  return classifications.get(a.key, async () => {
    const { kind, entries } = await listArchiveEntries(a.bytes, a.filename ?? undefined);
    return { kind, clean: isCleanArchive(entries), problems: countArchiveProblems(entries) };
  });
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The download for a stored artifact, honouring an explicit `format` (§6 *Pointer download format
 * choice*). Returns null — the route's 404 — when the stored bytes cannot be read as the archive
 * they sniff as (fail closed); throws DownloadFormatError for a format the artifact cannot provide.
 */
export async function serveStoredArtifact(a: StoredArtifact, format: DownloadFormat | undefined, contentCap: number): Promise<SkillDownload | null> {
  if (format === "tar.gz" && a.sniffed !== "gzip") {
    throw new DownloadFormatError("this version's bundle is not a tarball — download it as .skill instead");
  }

  // The pointer `.skill` choice of a tarball is always a re-pack: zipped from the extracted file
  // list, so it holds regular files only whatever the tarball held.
  if (format === "skill" && a.sniffed === "gzip") {
    let files;
    try {
      files = await extractBundle(a.bytes, a.filename ?? undefined, contentCap);
    } catch (e) {
      throw new DownloadFormatError(`could not re-pack this bundle as .skill (${errText(e)}) — download it as .tar.gz instead`);
    }
    return { stem: a.stem, ext: "skill", contentType: downloadContentType("skill"), bytes: await packBundle(files, "zip") };
  }

  // Every other branch would serve the stored bytes as they are: `tar.gz` of a tarball, `.skill`
  // of a zip, or the original extension. That is only allowed for a clean archive.
  const verbatimExt = format ?? a.ext;
  let classification: Classification;
  try {
    classification = await classify(a);
  } catch (e) {
    console.error(JSON.stringify({ level: "error", msg: "download refused: the stored bundle could not be read", skillId: a.skillId, semver: a.semver, err: errText(e) }));
    return null;
  }
  if (classification.clean) {
    return { stem: a.stem, ext: verbatimExt, contentType: downloadContentType(verbatimExt), bytes: a.bytes };
  }

  // §6 *Sanitised re-pack*: the same file list validation, scanning, the file browser and the git
  // tree use, rebuilt in the artifact's own format. A zip keeps the verbatim name; a tarball is a
  // `.tar.gz`.
  let bytes: Buffer;
  try {
    const files = await extractBundle(a.bytes, a.filename ?? undefined, contentCap);
    bytes = await packBundle(files, classification.kind);
  } catch (e) {
    console.error(JSON.stringify({ level: "error", msg: "download refused: the stored bundle could not be re-packed", skillId: a.skillId, semver: a.semver, err: errText(e) }));
    return null;
  }
  const ext = classification.kind === "zip" ? verbatimExt : "tar.gz";
  // Counts only — never an entry's name or content.
  console.error(JSON.stringify({ level: "warn", msg: "download served a sanitised re-pack: the stored bundle is not clean", skillId: a.skillId, semver: a.semver, ...classification.problems }));
  return { stem: a.stem, ext, contentType: downloadContentType(ext), bytes };
}
