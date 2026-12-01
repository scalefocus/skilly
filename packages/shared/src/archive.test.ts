import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectArchive,
  stripCommonPrefix,
  isJunkEntry,
  zipEntryKind,
  tarEntryKind,
  isTraversalEntryName,
  archiveEntryProblem,
  archiveEntryErrors,
  countArchiveProblems,
  isCleanArchive,
  type ArchiveEntryHeader,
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

// ── §6 *Clean archives only* ───────────────────────────────────────────────────────────────────

const attrs = (mode: number) => ((mode << 16) >>> 0) | 0x20; // Unix mode high, a DOS bit low
const h = (kind: ArchiveEntryHeader["kind"], ...names: string[]): ArchiveEntryHeader => ({ names, kind });

test("zipEntryKind: reads the Unix file type from the high 16 bits of the external attributes", () => {
  assert.equal(zipEntryKind(attrs(0o100644), false), "file");
  assert.equal(zipEntryKind(attrs(0o100755), false), "file");
  assert.equal(zipEntryKind(attrs(0o040755), true), "directory");
  assert.equal(zipEntryKind(attrs(0o120777), false), "symlink");
  assert.equal(zipEntryKind(attrs(0o020644), false), "special", "character device");
  assert.equal(zipEntryKind(attrs(0o060644), false), "special", "block device");
  assert.equal(zipEntryKind(attrs(0o010644), false), "special", "FIFO");
  assert.equal(zipEntryKind(attrs(0o140755), false), "special", "socket");
  assert.equal(zipEntryKind(attrs(0o160000), false), "special", "an undefined type is not regular");
});

test("zipEntryKind: no type bits (Windows archivers) is regular, the name telling dir from file", () => {
  assert.equal(zipEntryKind(0x20, false), "file");
  assert.equal(zipEntryKind(0x10, true), "directory");
  assert.equal(zipEntryKind(0, false), "file");
});

test("tarEntryKind: only File/OldFile and Directory are regular; unknown types are not", () => {
  assert.equal(tarEntryKind("File"), "file");
  assert.equal(tarEntryKind("OldFile"), "file");
  assert.equal(tarEntryKind("Directory"), "directory");
  assert.equal(tarEntryKind("SymbolicLink"), "symlink");
  assert.equal(tarEntryKind("Link"), "hardlink");
  for (const t of ["CharacterDevice", "BlockDevice", "FIFO", "ContiguousFile", "GNUDumpDir", "SparseFile", "Unsupported", undefined]) {
    assert.equal(tarEntryKind(t), "special", String(t));
  }
});

test("isTraversalEntryName: absolute, drive-rooted and `..` names; normalised spellings are fine", () => {
  for (const bad of ["/etc/passwd", "\\etc\\passwd", "//server/share/x", "C:/Windows/x", "c:\\x", "C:x", "../x", "a/../../b", "..\\..\\x", "notes..md", ".."]) {
    assert.equal(isTraversalEntryName(bad), true, bad);
  }
  for (const ok of ["SKILL.md", "./SKILL.md", "./", ".", "scripts/", "a/./b.md", "__MACOSX/._SKILL.md", "docs/.hidden", "ünïcödé/файл.md"]) {
    assert.equal(isTraversalEntryName(ok), false, ok);
  }
});

test("archiveEntryProblem: one problem per entry — a non-regular type wins over its name", () => {
  assert.equal(archiveEntryProblem(h("file", "SKILL.md")), null);
  assert.equal(archiveEntryProblem(h("directory", "scripts/")), null);
  assert.deepEqual(archiveEntryProblem(h("symlink", "scripts/evil-link")), { problem: "symlink", name: "scripts/evil-link" });
  assert.deepEqual(archiveEntryProblem(h("symlink", "../evil-link")), { problem: "symlink", name: "../evil-link" });
  assert.deepEqual(archiveEntryProblem(h("hardlink", "x")), { problem: "hardlink", name: "x" });
  assert.deepEqual(archiveEntryProblem(h("special", "fifo")), { problem: "special", name: "fifo" });
  assert.deepEqual(archiveEntryProblem(h("file", "/tmp/abs.txt")), { problem: "unsafe-path", name: "/tmp/abs.txt" });
});

test("archiveEntryProblem: every declared name must be safe, and the unsafe one is reported", () => {
  // Central directory says `ok.txt`; the local header a streaming extractor reads says otherwise.
  assert.deepEqual(archiveEntryProblem(h("file", "ok-name.txt", "../../ev.txt")), { problem: "unsafe-path", name: "../../ev.txt" });
  assert.equal(archiveEntryProblem(h("file", "ok-name.txt", "other-ok.txt")), null);
});

test("archiveEntryErrors: one JSON-quoted line per offending entry, in archive order", () => {
  const errors = archiveEntryErrors([
    h("file", "SKILL.md"),
    h("symlink", "scripts/evil-link"),
    h("hardlink", "scripts/hard"),
    h("special", "dev/null"),
    h("file", "../escape.txt"),
    h("file", "a\nb/../c"),
    h("directory", "./"),
  ]);
  assert.deepEqual(errors, [
    'symbolic link not allowed: "scripts/evil-link"',
    'hard link not allowed: "scripts/hard"',
    'special file not allowed: "dev/null"',
    'unsafe path: "../escape.txt"',
    'unsafe path: "a\\nb/../c"',
  ]);
});

test("isCleanArchive / countArchiveProblems: junk entries are clean; counts are per kind", () => {
  const clean = [h("directory", "./"), h("file", "./SKILL.md"), h("file", "__MACOSX/._SKILL.md"), h("file", ".DS_Store")];
  assert.equal(isCleanArchive(clean), true);
  assert.deepEqual(countArchiveProblems(clean), { symlinks: 0, hardLinks: 0, specialFiles: 0, unsafePaths: 0 });
  assert.equal(isCleanArchive([]), true);

  const dirty = [...clean, h("symlink", "a"), h("symlink", "b"), h("hardlink", "c"), h("special", "d"), h("file", "/e")];
  assert.equal(isCleanArchive(dirty), false);
  assert.deepEqual(countArchiveProblems(dirty), { symlinks: 2, hardLinks: 1, specialFiles: 1, unsafePaths: 1 });
});
