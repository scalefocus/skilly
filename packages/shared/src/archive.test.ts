import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectArchive,
  stripCommonPrefix,
  isJunkEntry,
  zipEntryKind,
  zipEntryInfo,
  zipLocalHeaderName,
  tarEntryKind,
  tarSkippedEntryKind,
  isUnsafeEntryName,
  findArchiveEntryProblems,
  formatArchiveEntryProblems,
  quoteEntryPath,
  type ArchiveEntryInfo,
} from "./archive.js";
import type { BundleEntry } from "./validate.js";

const f = (path: string): BundleEntry => ({ path, bytes: new Uint8Array() });

test("detects gzip and zip by magic bytes", () => {
  assert.equal(detectArchive(new Uint8Array([0x1f, 0x8b, 0x08, 0x00])), "gzip");
  assert.equal(detectArchive(new Uint8Array([0x50, 0x4b, 0x03, 0x04])), "zip");
  assert.equal(detectArchive(new Uint8Array([0x50, 0x4b, 0x05, 0x06])), "zip"); // empty zip
  assert.equal(detectArchive(new Uint8Array([0x00, 0x01])), null);
});

test("strips a single common wrapper directory", () => {
  const out = stripCommonPrefix([f("pdf-tools/SKILL.md"), f("pdf-tools/scripts/run.sh")]);
  assert.deepEqual(out.map((x) => x.path).sort(), ["SKILL.md", "scripts/run.sh"]);
});

test("does not strip when files sit at root", () => {
  const files = [f("SKILL.md"), f("scripts/run.sh")];
  assert.deepEqual(stripCommonPrefix(files).map((x) => x.path), ["SKILL.md", "scripts/run.sh"]);
});

test("does not strip a single root file named like a dir", () => {
  assert.deepEqual(stripCommonPrefix([f("SKILL.md")]).map((x) => x.path), ["SKILL.md"]);
});

test("flags junk entries", () => {
  assert.ok(isJunkEntry("__MACOSX/foo"));
  assert.ok(isJunkEntry(".DS_Store"));
  assert.ok(isJunkEntry("a/../b"));
  assert.ok(!isJunkEntry("SKILL.md"));
});

// ── Archive entry check (§6) ───────────────────────────────────────────────────────────────
// External attributes as zip tools write them: the Unix mode in the high 16 bits, DOS bits low.
const unix = (mode: number, dos = 0) => ((mode << 16) | dos) >>> 0;

test("zipEntryKind reads the Unix type bits of the external attributes", () => {
  assert.equal(zipEntryKind(unix(0o100644)), "file");
  assert.equal(zipEntryKind(unix(0o040755, 0x10)), "directory");
  assert.equal(zipEntryKind(unix(0o120777)), "symlink");
  assert.equal(zipEntryKind(unix(0o010644)), "special"); // FIFO
  assert.equal(zipEntryKind(unix(0o020644)), "special"); // character device
  assert.equal(zipEntryKind(unix(0o060644)), "special"); // block device
  assert.equal(zipEntryKind(unix(0o140644)), "special"); // socket
  assert.equal(zipEntryKind(unix(0o170000)), "special"); // not a real type: refused, not trusted
});

test("zipEntryKind: an entry with no type bits (a Windows-made zip) is a regular file", () => {
  assert.equal(zipEntryKind(0), "file");
  assert.equal(zipEntryKind(0x20), "file"); // DOS "archive" bit only
  assert.equal(zipEntryKind(0x10), "file"); // DOS directory bit only — the name decides, not us
});

test("tarEntryKind maps node-tar type names; only File and Directory pass", () => {
  assert.equal(tarEntryKind("File"), "file");
  assert.equal(tarEntryKind("Directory"), "directory");
  assert.equal(tarEntryKind("SymbolicLink"), "symlink");
  assert.equal(tarEntryKind("Link"), "hardlink");
  for (const t of ["FIFO", "CharacterDevice", "BlockDevice", "ContiguousFile", "GNUDumpDir", "SparseFile", "Unsupported"]) {
    assert.equal(tarEntryKind(t), "special", t);
  }
});

const entry = (path: string, kind: ArchiveEntryInfo["kind"] = "file"): ArchiveEntryInfo => ({ path, kind });

test("findArchiveEntryProblems refuses links, special files, unreadable entries and `..` names", () => {
  const problems = findArchiveEntryProblems([
    entry("SKILL.md"),
    entry("scripts/", "directory"),
    entry("references/amt-link-passwd", "symlink"),
    entry("references/hard", "hardlink"),
    entry("dev/fifo", "special"),
    entry("broken", "invalid"),
    entry("../../.bashrc"),
    entry("..\\..\\evil.txt"),
    entry("notes..md"), // the historical "no `..` anywhere" rule
  ]);
  assert.deepEqual(problems, [
    { path: "references/amt-link-passwd", reason: "symbolic link" },
    { path: "references/hard", reason: "hard link" },
    { path: "dev/fifo", reason: "special file" },
    { path: "broken", reason: "unreadable entry" },
    { path: "../../.bashrc", reason: "unsafe path" },
    { path: "..\\..\\evil.txt", reason: "unsafe path" },
    { path: "notes..md", reason: "unsafe path" },
  ]);
});

test("isUnsafeEntryName: `..` anywhere, a leading / or \\, or a Windows drive; normalised spellings pass", () => {
  for (const bad of ["../x", "a/../b", "..\\x", "notes..md", "/etc/passwd", "\\etc\\passwd", "//server/share/x", "C:/Windows/x", "c:\\x", "C:x"]) {
    assert.equal(isUnsafeEntryName(bad), true, bad);
  }
  for (const ok of ["SKILL.md", "./SKILL.md", "./", "a/./b.md", "scripts/", "docs/c:notes.md", "__MACOSX/._SKILL.md", "ünïcödé/файл.md"]) {
    assert.equal(isUnsafeEntryName(ok), false, ok);
  }
});

test("findArchiveEntryProblems refuses absolute names as unsafe paths", () => {
  assert.deepEqual(findArchiveEntryProblems([entry("SKILL.md"), entry("/etc/cron.d/x"), entry("C:x"), entry("/", "directory")]), [
    { path: "/etc/cron.d/x", reason: "unsafe path" },
    { path: "C:x", reason: "unsafe path" },
    { path: "/", reason: "unsafe path" },
  ]);
});

test("tarSkippedEntryKind: oversized metadata is unreadable, an unknown type is special", () => {
  assert.equal(tarSkippedEntryKind({ type: "ExtendedHeader", meta: true }), "invalid");
  assert.equal(tarSkippedEntryKind({ type: "NextFileHasLongPath", meta: true }), "invalid");
  assert.equal(tarSkippedEntryKind({ type: "Unsupported", meta: false }), "special");
  assert.equal(tarSkippedEntryKind({ type: "SolarisACL", meta: false }), "special");
});

/** A zip local file header (30 fixed bytes, then the name) at `offset` in a buffer of `size` bytes. */
function localHeaderAt(name: string, offset = 0, size = 64): Uint8Array {
  const buf = new Uint8Array(size);
  const view = new DataView(buf.buffer);
  view.setUint32(offset, 0x04034b50, true);
  const raw = new TextEncoder().encode(name);
  view.setUint16(offset + 26, raw.length, true);
  buf.set(raw, offset + 30);
  return buf;
}
const enc = (s: string) => new TextEncoder().encode(s);
const LINK_ATTRS = (0o120777 << 16) >>> 0;

test("zipLocalHeaderName reads the local name at the central directory's offset, or null", () => {
  assert.deepEqual(zipLocalHeaderName(localHeaderAt("notes.md", 4), 4), enc("notes.md"));
  assert.equal(zipLocalHeaderName(localHeaderAt("notes.md", 4), 0), null, "no signature there");
  assert.equal(zipLocalHeaderName(localHeaderAt("notes.md"), 60), null, "header past the end");
  assert.equal(zipLocalHeaderName(localHeaderAt("notes.md"), -1), null);
  const truncated = localHeaderAt("a-very-long-name.md").subarray(0, 40); // the name runs past the end
  assert.equal(zipLocalHeaderName(truncated, 0), null);
});

test("zipEntryInfo: matching names keep the attribute kind; a different or missing local name is unreadable", () => {
  const archive = localHeaderAt("notes.md");
  const base = { name: "notes.md", rawName: enc("notes.md"), localHeaderOffset: 0 };
  assert.deepEqual(zipEntryInfo(archive, { ...base, externalAttributes: 0 }), { path: "notes.md", kind: "file" });
  assert.deepEqual(zipEntryInfo(archive, { ...base, externalAttributes: LINK_ATTRS }), { path: "notes.md", kind: "symlink" });
  assert.deepEqual(zipEntryInfo(localHeaderAt("evil.exe"), { ...base, externalAttributes: 0 }), { path: "notes.md", kind: "invalid" });
  assert.deepEqual(zipEntryInfo(archive, { ...base, externalAttributes: 0, localHeaderOffset: 9 }), { path: "notes.md", kind: "invalid" });
});

test("findArchiveEntryProblems: a link is reported once, by its type, even when its name also has `..`", () => {
  assert.deepEqual(findArchiveEntryProblems([entry("../x", "symlink")]), [{ path: "../x", reason: "symbolic link" }]);
});

test("findArchiveEntryProblems checks junk entries like any other entry", () => {
  // Extraction ignores __MACOSX/ and .DS_Store, but they stay in the stored archive.
  assert.deepEqual(findArchiveEntryProblems([entry("__MACOSX/._x", "symlink")]), [{ path: "__MACOSX/._x", reason: "symbolic link" }]);
  assert.deepEqual(findArchiveEntryProblems([entry("__MACOSX/._SKILL.md"), entry(".DS_Store")]), []);
});

test("findArchiveEntryProblems: a clean archive has no problems", () => {
  assert.deepEqual(findArchiveEntryProblems([entry("SKILL.md"), entry("a/", "directory"), entry("a/b.md")]), []);
});

test("formatArchiveEntryProblems words one line per entry, JSON-quoted", () => {
  assert.deepEqual(
    formatArchiveEntryProblems([
      { path: "references/amt-link-passwd", reason: "symbolic link" },
      { path: "h", reason: "hard link" },
      { path: "f", reason: "special file" },
      { path: "x", reason: "unreadable entry" },
      { path: 'a"\n/../b', reason: "unsafe path" },
    ]),
    [
      'symbolic link not allowed: "references/amt-link-passwd"',
      'hard link not allowed: "h"',
      'special file not allowed: "f"',
      'unreadable entry not allowed: "x"',
      'unsafe path: "a\\"\\n/../b"',
    ],
  );
});

test("formatArchiveEntryProblems lists the first 20, then how many more", () => {
  const many = Array.from({ length: 23 }, (_, i) => ({ path: `l${i}`, reason: "symbolic link" as const }));
  const lines = formatArchiveEntryProblems(many);
  assert.equal(lines.length, 21);
  assert.equal(lines[19], 'symbolic link not allowed: "l19"');
  assert.equal(lines[20], "…and 3 more");
  assert.equal(formatArchiveEntryProblems(many.slice(0, 20)).length, 20); // exactly 20: no summary line
  assert.deepEqual(formatArchiveEntryProblems([]), []);
});

test("quoteEntryPath cuts names at 200 characters (not code units)", () => {
  assert.equal(quoteEntryPath("a".repeat(200)), JSON.stringify("a".repeat(200)));
  assert.equal(quoteEntryPath("a".repeat(201)), JSON.stringify("a".repeat(200) + "…"));
  const emoji = "😀".repeat(201); // two UTF-16 code units each — never split in half
  assert.equal(quoteEntryPath(emoji), JSON.stringify("😀".repeat(200) + "…"));
});
