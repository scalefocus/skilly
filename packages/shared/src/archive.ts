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

/**
 * A tar member's kind from node-tar's entry type name (metadata records — pax headers, GNU
 * long-name records — never reach here: the parser consumes them). Only `File` and `Directory`
 * are what extraction writes out, so every other type is refused, including the rarely used
 * contiguous-file type that extraction would silently skip.
 */
export function tarEntryKind(type: string): ArchiveEntryKind {
  if (type === "File") return "file";
  if (type === "Directory") return "directory";
  if (type === "SymbolicLink") return "symlink";
  if (type === "Link") return "hardlink";
  return "special";
}

const REASON_BY_KIND: Partial<Record<ArchiveEntryKind, ArchiveEntryReason>> = {
  symlink: "symbolic link",
  hardlink: "hard link",
  special: "special file",
  invalid: "unreadable entry",
};

/** Every entry the check refuses, in archive order. One problem per entry: the entry's type wins
 *  over its name, then the "no `..` anywhere" name rule of §6 *Safe entry paths*. */
export function findArchiveEntryProblems(entries: Iterable<ArchiveEntryInfo>): ArchiveEntryProblem[] {
  const out: ArchiveEntryProblem[] = [];
  for (const e of entries) {
    const byKind = REASON_BY_KIND[e.kind];
    if (byKind) out.push({ path: e.path, reason: byKind });
    else if (e.path.includes("..")) out.push({ path: e.path, reason: "unsafe path" });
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
