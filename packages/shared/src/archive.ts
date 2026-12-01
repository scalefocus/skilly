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

// ── Archive entry check (SKILLY_SPEC.md §6 *Archive entry check*) ────────────────────────────
// A hosted bundle's bytes are stored and downloaded unchanged, so the ARCHIVE must hold nothing
// skilly did not validate and scan — not just the file list extraction produced. The web and
// worker tiers list every entry their archive library reports and hand the list to the rule
// below, which is the one place that decides what is refused and how it is worded.

/** What an archive entry is, as far as the entry check cares. `invalid` is a tar header the
 *  parser could not accept, so it skipped it: extraction never saw that entry either. */
export type ArchiveEntryKind = "file" | "directory" | "symlink" | "hardlink" | "special" | "invalid";

export interface ArchiveEntryInfo {
  /** The entry name exactly as the archive lists it (no normalization). */
  path: string;
  kind: ArchiveEntryKind;
}

export type ArchiveEntryReason = "symbolic link" | "hard link" | "special file" | "unreadable entry" | "unsafe path";

export interface ArchiveEntryProblem {
  path: string;
  reason: ArchiveEntryReason;
}

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

/**
 * A zip entry's kind from its central-directory EXTERNAL ATTRIBUTES: the Unix file-type bits are
 * the top four bits of the mode stored in the high 16 bits. No type bits means a regular file
 * (what DOS/Windows tools write). The "made by" host byte is deliberately NOT consulted, so an
 * archive cannot hide a link by claiming another host system.
 */
export function zipEntryKind(externalAttributes: number): ArchiveEntryKind {
  const type = (externalAttributes >>> 16) & S_IFMT;
  if (type === 0 || type === S_IFREG) return "file";
  if (type === S_IFDIR) return "directory";
  if (type === S_IFLNK) return "symlink";
  return "special";
}

const ZIP_LOCAL_HEADER_SIGNATURE = 0x04034b50;
const ZIP_LOCAL_HEADER_BYTES = 30;

/**
 * The name a zip entry's LOCAL file header stores, as raw bytes, read at the offset the central
 * directory gives for it — or null when no local header is there. Streaming extractors read this
 * name, not the central directory's.
 */
export function zipLocalHeaderName(archive: Uint8Array, offset: number): Uint8Array | null {
  if (!Number.isInteger(offset) || offset < 0 || offset + ZIP_LOCAL_HEADER_BYTES > archive.length) return null;
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  if (view.getUint32(offset, true) !== ZIP_LOCAL_HEADER_SIGNATURE) return null;
  const start = offset + ZIP_LOCAL_HEADER_BYTES;
  const end = start + view.getUint16(offset + 26, true);
  return end > archive.length ? null : archive.subarray(start, end);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * A zip entry as the check sees it (§6 *Archive entry check*, "zip, two names"): its kind from
 * the external attributes — unless its local file header is missing or names it differently,
 * byte for byte, from the central directory. Then it is `invalid` (an unreadable entry): a
 * streaming extractor would write the validated file under a name skilly never checked.
 */
export function zipEntryInfo(
  archive: Uint8Array,
  entry: { name: string; rawName: Uint8Array; externalAttributes: number; localHeaderOffset: number },
): ArchiveEntryInfo {
  const local = zipLocalHeaderName(archive, entry.localHeaderOffset);
  if (local === null || !sameBytes(local, entry.rawName)) return { path: entry.name, kind: "invalid" };
  return { path: entry.name, kind: zipEntryKind(entry.externalAttributes) };
}

/**
 * A tar member's kind from node-tar's entry type name (metadata records — pax headers, GNU
 * long-name records — never reach here: the parser consumes them). Only `File` and `Directory`
 * are what extraction writes out, so every other type is refused, including the rarely used
 * contiguous-file type that extraction would silently skip, and any type node-tar does not
 * recognise.
 */
export function tarEntryKind(type: string): ArchiveEntryKind {
  if (type === "File") return "file";
  if (type === "Directory") return "directory";
  if (type === "SymbolicLink") return "symlink";
  if (type === "Link") return "hardlink";
  return "special";
}

/**
 * The kind of a tar member node-tar SKIPS without reporting it as an entry (its `ignoredEntry`
 * event). A metadata record over the parser's size limit is `invalid`: other programs would apply
 * it to the next member's name, node-tar does not. Anything else is a type node-tar does not
 * recognise — gnutar and bsdtar unpack it as a plain file skilly never read — so it is `special`.
 */
export function tarSkippedEntryKind(skipped: { type: string; meta: boolean }): ArchiveEntryKind {
  return skipped.meta ? "invalid" : tarEntryKind(skipped.type);
}

/**
 * True when an entry name is unsafe (§6 *Archive entry check*): `..` anywhere, or absolute — a
 * leading `/` or a Windows drive such as `C:`. A `\` reads as `/`, the way extractors on Windows
 * read it, in zip and tar names alike.
 */
export function isUnsafeEntryName(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  return p.includes("..") || p.startsWith("/") || /^[A-Za-z]:/.test(p);
}

const REASON_BY_KIND: Partial<Record<ArchiveEntryKind, ArchiveEntryReason>> = {
  symlink: "symbolic link",
  hardlink: "hard link",
  special: "special file",
  invalid: "unreadable entry",
};

/** Every entry the check refuses, in archive order. One problem per entry: the entry's type wins
 *  over its name, then the unsafe-name rule (`..` anywhere, or an absolute name). */
export function findArchiveEntryProblems(entries: Iterable<ArchiveEntryInfo>): ArchiveEntryProblem[] {
  const out: ArchiveEntryProblem[] = [];
  for (const e of entries) {
    const byKind = REASON_BY_KIND[e.kind];
    if (byKind) out.push({ path: e.path, reason: byKind });
    else if (isUnsafeEntryName(e.path)) out.push({ path: e.path, reason: "unsafe path" });
  }
  return out;
}

/** At most this many problem lines are listed; the rest are summarized in one more line. */
export const ARCHIVE_PROBLEM_LINES = 20;
/** Entry names in problem lines are cut to this many characters. */
export const ARCHIVE_PROBLEM_PATH_CHARS = 200;

const MESSAGE: Record<ArchiveEntryReason, string> = {
  "symbolic link": "symbolic link not allowed",
  "hard link": "hard link not allowed",
  "special file": "special file not allowed",
  "unreadable entry": "unreadable entry not allowed",
  "unsafe path": "unsafe path",
};

/** An attacker-chosen entry name, safe to show: cut to the character cap, then JSON-quoted. */
export function quoteEntryPath(path: string): string {
  const chars = Array.from(path);
  return JSON.stringify(chars.length > ARCHIVE_PROBLEM_PATH_CHARS ? chars.slice(0, ARCHIVE_PROBLEM_PATH_CHARS).join("") + "…" : path);
}

/** The refusal's `details` lines: one per problem, the first 20, then `…and <n> more`. */
export function formatArchiveEntryProblems(problems: readonly ArchiveEntryProblem[]): string[] {
  const lines = problems.slice(0, ARCHIVE_PROBLEM_LINES).map((p) => `${MESSAGE[p.reason]}: ${quoteEntryPath(p.path)}`);
  if (problems.length > ARCHIVE_PROBLEM_LINES) lines.push(`…and ${problems.length - ARCHIVE_PROBLEM_LINES} more`);
  return lines;
}
