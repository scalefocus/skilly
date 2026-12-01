// SKILLY_SPEC.md §6 *Sanitised re-pack* / §10 Download: a clean stored archive is served verbatim;
// one that is not clean is rebuilt in its own format, never served as it is.
import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isCleanArchive, detectArchive, downloadContentType } from "@skilly/shared";
import { listArchiveEntries, extractBundle } from "./bundle";
import { serveStoredArtifact, DownloadFormatError, type StoredArtifact } from "./downloadArtifact";
import { tarGz, zip, SKILL_MD } from "./testArchives";

const CAP = 20 * 1024 * 1024;
const md = SKILL_MD("demo");

const cleanZip = () => zip([{ name: "SKILL.md", body: md, mode: 0o100644 }, { name: "scripts/run.sh", body: "echo hi\n", mode: 0o100755 }]);
const linkZip = () => zip([{ name: "SKILL.md", body: md, mode: 0o100644 }, { name: "scripts/evil-link", body: "/etc/passwd", mode: 0o120777 }]);
const cleanTgz = () => tarGz([{ name: "SKILL.md", body: md }, { name: "scripts/run.sh", body: "echo hi\n" }]);
const linkTgz = () => tarGz([{ name: "SKILL.md", body: md }, { name: "scripts/evil-link", type: "2", linkname: "/etc/passwd" }, { name: "../escape.txt", body: "x" }]);

/** A stored artifact as download.ts would describe it; every call gets its own cache key. */
function stored(bytes: Buffer, ext: string, filename: string | null = null): StoredArtifact {
  return { key: `test/${randomUUID()}`, bytes, filename, sniffed: detectArchive(bytes), ext, stem: "demo-1.0.0", skillId: "skill-1", semver: "1.0.0" };
}

let logs: string[] = [];
function captureLogs() {
  logs = [];
  mock.method(console, "error", (line: unknown) => { logs.push(String(line)); });
}
afterEach(() => mock.restoreAll());

async function assertClean(bytes: Buffer, kind: "zip" | "gzip") {
  const listing = await listArchiveEntries(bytes);
  assert.equal(listing.kind, kind);
  assert.equal(isCleanArchive(listing.entries), true, JSON.stringify(listing.entries));
}

test("a clean zip is served verbatim under its original extension", async () => {
  const a = stored(cleanZip(), "skill", "demo.skill");
  const dl = await serveStoredArtifact(a, undefined, CAP);
  assert.equal(dl!.bytes, a.bytes);
  assert.equal(dl!.ext, "skill");
  assert.equal(dl!.stem, "demo-1.0.0");
});

test("a clean tarball is served verbatim, with or without format=tar.gz", async () => {
  const a = stored(cleanTgz(), "tar.gz", "demo.tar.gz");
  for (const format of [undefined, "tar.gz"] as const) {
    const dl = await serveStoredArtifact(a, format, CAP);
    assert.equal(dl!.bytes, a.bytes, String(format));
    assert.equal(dl!.ext, "tar.gz");
  }
});

test("a zip holding a symlink is re-packed as a zip under the verbatim name, regular files only", async () => {
  captureLogs();
  const a = stored(linkZip(), "skill", "demo.skill");
  const dl = await serveStoredArtifact(a, undefined, CAP);
  assert.notEqual(dl!.bytes, a.bytes);
  assert.equal(dl!.ext, "skill");
  assert.equal(dl!.contentType, downloadContentType("skill"));
  await assertClean(dl!.bytes, "zip");
  // The link's own bytes come back as the small regular file every read path has always seen.
  const files = await extractBundle(dl!.bytes);
  assert.deepEqual(files.map((f) => f.path).sort(), ["SKILL.md", "scripts/evil-link"]);
  assert.equal(Buffer.from(files.find((f) => f.path === "scripts/evil-link")!.bytes).toString(), "/etc/passwd");

  // One warn line with counts per kind — and no entry name or content.
  assert.equal(logs.length, 1);
  const line = JSON.parse(logs[0]!);
  assert.equal(line.level, "warn");
  assert.deepEqual([line.skillId, line.semver, line.symlinks, line.hardLinks, line.specialFiles, line.unsafePaths], ["skill-1", "1.0.0", 1, 0, 0, 0]);
  assert.ok(!logs[0]!.includes("evil-link") && !logs[0]!.includes("/etc/passwd"));
});

test("a tarball holding a link or `..` name is re-packed as a .tar.gz, even when stored as .skill", async () => {
  captureLogs();
  for (const [ext, filename, format] of [["skill", "demo.skill", undefined], ["tar.gz", "demo.tar.gz", "tar.gz"]] as const) {
    const a = stored(linkTgz(), ext, filename);
    const dl = await serveStoredArtifact(a, format, CAP);
    assert.equal(dl!.ext, "tar.gz", filename);
    assert.equal(dl!.contentType, "application/gzip");
    await assertClean(dl!.bytes, "gzip");
    assert.deepEqual((await extractBundle(dl!.bytes)).map((f) => f.path), ["SKILL.md"]);
  }
  const line = JSON.parse(logs[0]!);
  assert.deepEqual([line.symlinks, line.unsafePaths], [1, 1]);
});

test("format=skill: a zip with a link is re-packed; a tarball is always zipped from its file list", async () => {
  const fromZip = await serveStoredArtifact(stored(linkZip(), "zip", "demo.zip"), "skill", CAP);
  assert.equal(fromZip!.ext, "skill");
  await assertClean(fromZip!.bytes, "zip");

  const clean = stored(cleanZip(), "zip", "demo.zip");
  assert.equal((await serveStoredArtifact(clean, "skill", CAP))!.bytes, clean.bytes, "a clean zip stays verbatim");

  const fromTar = await serveStoredArtifact(stored(linkTgz(), "tar.gz"), "skill", CAP);
  assert.equal(fromTar!.ext, "skill");
  await assertClean(fromTar!.bytes, "zip");
});

test("format=tar.gz of a zip is still refused as a format mismatch", async () => {
  await assert.rejects(serveStoredArtifact(stored(linkZip(), "zip"), "tar.gz", CAP), DownloadFormatError);
});

test("stored bytes that cannot be read are not served (fail closed)", async () => {
  captureLogs();
  const corrupt = Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.alloc(64, 0xff)]);
  assert.equal(await serveStoredArtifact(stored(corrupt, "tar.gz"), undefined, CAP), null);
  assert.equal(JSON.parse(logs[0]!).level, "error");
});
