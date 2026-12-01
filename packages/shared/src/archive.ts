// Archive format detection + path normalization for uploaded skill bundles.
// Pure + dependency-free; the actual extraction (tar/zip libs) lives in web/worker.
// Accepted: .tar.gz/.tgz (gzip), .zip, and .skill (sniffed — gzip or zip). SKILLY_SPEC.md §6.
import type { BundleEntry } from "./validate.js";

export type ArchiveKind = "gzip" | "zip";

/** Detect archive type by magic bytes (ignore the file extension). */
export function detectArchive(bytes: Uint8Array): ArchiveKind | null {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return "gzip";
  // PK\x03\x04 (normal), PK\x05\x06 (empty), PK\x07\x08 (spanned)
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  ) {
    return "zip";
  }
  return null;
}

/**
 * If every entry lives under a single common top-level directory, strip it. Makes uploads
 * forgiving of archives created with a wrapping folder (e.g. `pdf-tools/SKILL.md`).
 */
export function stripCommonPrefix(files: BundleEntry[]): BundleEntry[] {
  if (files.length === 0) return files;
  const firstSegments = new Set(files.map((f) => f.path.split("/")[0]));
  if (firstSegments.size !== 1) return files;
  const prefix = [...firstSegments][0]!;
  // Only strip when the shared segment is a *directory* wrapping everything (each path has
  // content after `prefix/`), not when a file named `prefix` sits at the root.
  if (!files.every((f) => f.path.startsWith(prefix + "/"))) return files;
  return files.map((f) => ({ ...f, path: f.path.slice(prefix.length + 1) }));
}

/** Junk entries archives commonly carry that should be dropped. */
export function isJunkEntry(path: string): boolean {
  return path.startsWith("__MACOSX/") || path.endsWith("/.DS_Store") || path === ".DS_Store" || path.includes("..");
}

// ── Clean archives (SKILLY_SPEC.md §6 *Clean archives only* / *Sanitised re-pack*) ──────────────
// The stored archive is what Download hands back, so it is judged entry by entry from its headers —
// not only through the file list an extractor makes of it, which silently drops links and `..`
// names and rewrites absolute ones. The web and worker tiers each list an archive's headers (they
// own the tar/zip libraries); every decision about those headers is made here, once.

/** What an archive entry is, by its header. Only `file` and `directory` are regular. */
export type ArchiveEntryKind = "file" | "directory" | "symlink" | "hardlink" | "special";

/** One archive entry as its headers declare it. Reading it materialises no file content. */
export interface ArchiveEntryHeader {
  /**
   * Every name the archive declares for the entry, the display name first: a zip entry's central
   * directory name and, when it differs, its local file header name (streaming extractors read the
   * local one, so both must be safe); a tar entry's name with any pax / GNU long name applied.
   */
  names: string[];
  kind: ArchiveEntryKind;
}

/** Why an entry makes its archive not clean. One problem per entry; a non-regular type wins. */
export type ArchiveEntryProblem = "symlink" | "hardlink" | "special" | "unsafe-path";

/** Listing more entries than this is refused as a size/entry-limit breach. It sits far above any
 *  bundle skilly accepts (≤ 5,000 files on any ingest path, plus their directories), so it only
 *  bounds a hostile archive — never a real one. */
export const MAX_ARCHIVE_ENTRIES_LISTED = 20_000;

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

/**
 * A zip entry's kind, from the Unix mode in the high 16 bits of its external file attributes —
 * whatever "made by" host the entry declares, since a hostile archive can claim any host and
 * extractors differ in which hosts they honour. No type bits at all (Windows archivers) is regular;
 * the name's trailing `/` then tells a directory from a file.
 */
export function zipEntryKind(externalAttributes: number, isDirectoryName: boolean): ArchiveEntryKind {
  const type = (externalAttributes >>> 16) & S_IFMT;
  if (type === 0) return isDirectoryName ? "directory" : "file";
  if (type === S_IFREG) return "file";
  if (type === S_IFDIR) return "directory";
  if (type === S_IFLNK) return "symlink";
  return "special";
}

/**
 * A tar entry's kind, from node-tar's type name (`ReadEntry.type`). A regular file (`0`, which
 * node-tar also uses for the legacy NUL type) and a directory (`5`) are regular. Pax / GNU records
 * that only carry a name or attributes for the next entry never reach this — the parser consumes
 * them. Every other type, and any type node-tar does not recognise (gnutar and bsdtar would write
 * those as plain files skilly never read), is non-regular.
 */
export function tarEntryKind(type: string | undefined): ArchiveEntryKind {
  switch (type) {
    case "File":
    case "OldFile":
      return "file";
    case "Directory":
      return "directory";
    case "SymbolicLink":
      return "symlink";
    case "Link":
      return "hardlink";
    default:
      return "special";
  }
}

/**
 * True when a name as the archive declares it would land outside the extraction directory: it is
 * absolute (a leading `/`, or a Windows drive such as `C:`) or contains `..`. A backslash reads as
 * `/`, the way extractors on Windows read it. Spellings an extractor merely normalises — a leading
 * `./`, a `.` segment, a directory's trailing `/` — are fine; the extracted names still go through
 * the *Safe entry paths* rule (`isSafeRelativePath`).
 */
export function isTraversalEntryName(name: string): boolean {
  const n = name.replace(/\\/g, "/");
  return n.startsWith("/") || /^[A-Za-z]:/.test(n) || n.includes("..");
}

/** The problem that makes this entry's archive not clean, with the name to report — or null. */
export function archiveEntryProblem(entry: ArchiveEntryHeader): { problem: ArchiveEntryProblem; name: string } | null {
  const display = entry.names[0] ?? "";
  if (entry.kind === "symlink" || entry.kind === "hardlink" || entry.kind === "special") {
    return { problem: entry.kind, name: display };
  }
  const unsafe = entry.names.find(isTraversalEntryName);
  return unsafe === undefined ? null : { problem: "unsafe-path", name: unsafe };
}

const PROBLEM_LABEL: Record<ArchiveEntryProblem, string> = {
  symlink: "symbolic link not allowed",
  hardlink: "hard link not allowed",
  special: "special file not allowed",
  "unsafe-path": "unsafe path",
};

/** Blocking validation errors for an archive that is not clean — one line per offending entry,
 *  the name JSON-quoted (so a control character is shown escaped, never raw). */
export function archiveEntryErrors(entries: readonly ArchiveEntryHeader[]): string[] {
  const errors: string[] = [];
  for (const entry of entries) {
    const found = archiveEntryProblem(entry);
    if (found) errors.push(`${PROBLEM_LABEL[found.problem]}: ${JSON.stringify(found.name)}`);
  }
  return errors;
}

/** How many entries make an archive not clean, per kind — what the download log reports. */
export interface ArchiveProblemCounts {
  symlinks: number;
  hardLinks: number;
  specialFiles: number;
  unsafePaths: number;
}

export function countArchiveProblems(entries: readonly ArchiveEntryHeader[]): ArchiveProblemCounts {
  const counts: ArchiveProblemCounts = { symlinks: 0, hardLinks: 0, specialFiles: 0, unsafePaths: 0 };
  for (const entry of entries) {
    const found = archiveEntryProblem(entry);
    if (found?.problem === "symlink") counts.symlinks += 1;
    else if (found?.problem === "hardlink") counts.hardLinks += 1;
    else if (found?.problem === "special") counts.specialFiles += 1;
    else if (found?.problem === "unsafe-path") counts.unsafePaths += 1;
  }
  return counts;
}

/** A clean archive holds regular entries only, under names that stay inside the extraction dir. */
export function isCleanArchive(entries: readonly ArchiveEntryHeader[]): boolean {
  return entries.every((entry) => archiveEntryProblem(entry) === null);
}
