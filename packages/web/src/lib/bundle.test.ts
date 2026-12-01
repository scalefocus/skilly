// SKILLY_SPEC.md §6 *Clean archives only* / *Sanitised re-pack*: the header lister sees what the
// extractor skips or rewrites, and the re-pack only ever holds regular files under safe names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create } from "tar";
import { isCleanArchive, archiveEntryErrors, MAX_ARCHIVE_ENTRIES_LISTED } from "@skilly/shared";
import { extractBundle, listArchiveEntries, packBundle } from "./bundle";
import { tarGz, zip, patchZipLocalName, SKILL_MD } from "./testArchives";

const kinds = (entries: { names: string[]; kind: string }[]) => entries.map((e) => `${e.kind}:${e.names.join("|")}`);
// AdmZip writes entries in its own order, so zip listings are compared as sets.
const zipKinds = (entries: { names: string[]; kind: string }[]) => kinds(entries).sort();

test("zip: a symlink entry is listed as a symlink although the extractor reads it as a small file", async () => {
  const buf = zip([
    { name: "SKILL.md", body: SKILL_MD("demo"), mode: 0o100644 },
    { name: "scripts/evil-link", body: "/etc/passwd", mode: 0o120777 },
  ]);
  const listing = await listArchiveEntries(buf, "demo.zip");
  assert.equal(listing.kind, "zip");
  assert.deepEqual(zipKinds(listing.entries), ["file:SKILL.md", "symlink:scripts/evil-link"]);
  assert.deepEqual(archiveEntryErrors(listing.entries), ['symbolic link not allowed: "scripts/evil-link"']);
  // Read paths are unchanged: the link is still read as a regular file holding its target path.
  const files = await extractBundle(buf, "demo.zip");
  assert.equal(Buffer.from(files.find((f) => f.path === "scripts/evil-link")!.bytes).toString(), "/etc/passwd");
});

test("zip: devices/FIFOs are special; Windows-made entries (no type bits) are regular", async () => {
  const listing = await listArchiveEntries(
    zip([
      { name: "SKILL.md", body: SKILL_MD("demo") },
      { name: "fifo", mode: 0o010644 },
      { name: "chardev", mode: 0o020644 },
      { name: "docs/", mode: 0o040755 },
    ]),
  );
  assert.deepEqual(zipKinds(listing.entries), ["directory:docs/", "file:SKILL.md", "special:chardev", "special:fifo"]);
});

test("zip: absolute, backslash and `..` names are listed as declared, not as the extractor rewrites them", async () => {
  const buf = zip([
    { name: "SKILL.md", body: SKILL_MD("demo") },
    { name: "../../escape.txt", body: "x" },
    { name: "..\\..\\win-escape.txt", body: "x" },
    { name: "/tmp/abs.txt", body: "x" },
  ]);
  const errors = archiveEntryErrors((await listArchiveEntries(buf)).entries).sort();
  assert.deepEqual(errors, ['unsafe path: "../../escape.txt"', 'unsafe path: "..\\\\..\\\\win-escape.txt"', 'unsafe path: "/tmp/abs.txt"'].sort());
  // …whereas the extractor silently drops the `..` names, which is why the headers are checked.
  assert.deepEqual((await extractBundle(buf)).map((f) => f.path).sort(), ["/tmp/abs.txt", "SKILL.md"]);
});

test("zip: a local header name that differs from the central directory is checked too", async () => {
  const buf = patchZipLocalName(zip([{ name: "SKILL.md", body: SKILL_MD("demo") }, { name: "harmless.txt", body: "x" }]), "harmless.txt", "../../ev.txt");
  const listing = await listArchiveEntries(buf);
  assert.deepEqual(listing.entries.find((e) => e.names[0] === "harmless.txt")!.names, ["harmless.txt", "../../ev.txt"]);
  assert.deepEqual(archiveEntryErrors(listing.entries), ['unsafe path: "../../ev.txt"']);
  // The extractor (central directory) still reads it as harmless.txt — the local name is invisible to it.
  assert.ok((await extractBundle(buf)).some((f) => f.path === "harmless.txt"));
});

test("tar: links, devices, FIFOs and unknown types are listed; the extractor keeps only the regular file", async () => {
  const buf = tarGz([
    { name: "SKILL.md", body: SKILL_MD("demo") },
    { name: "scripts/evil-link", type: "2", linkname: "/etc/passwd" },
    { name: "scripts/hard", type: "1", linkname: "SKILL.md" },
    { name: "dev/tty", type: "3" },
    { name: "pipe", type: "6" },
    { name: "mystery", type: "Z", body: "" },
  ]);
  const listing = await listArchiveEntries(buf, "demo.tar.gz");
  assert.equal(listing.kind, "gzip");
  assert.deepEqual(kinds(listing.entries), [
    "file:SKILL.md",
    "symlink:scripts/evil-link",
    "hardlink:scripts/hard",
    "special:dev/tty",
    "special:pipe",
    "special:mystery",
  ]);
  assert.deepEqual((await extractBundle(buf)).map((f) => f.path), ["SKILL.md"]);
});

test("tar: absolute and `..` names are listed as declared (the extractor strips or drops them)", async () => {
  const buf = tarGz([
    { name: "SKILL.md", body: SKILL_MD("demo") },
    { name: "/tmp/abs.txt", body: "x" },
    { name: "../escape.txt", body: "x" },
  ]);
  assert.deepEqual(archiveEntryErrors((await listArchiveEntries(buf)).entries), ['unsafe path: "/tmp/abs.txt"', 'unsafe path: "../escape.txt"']);
  assert.deepEqual((await extractBundle(buf)).map((f) => f.path).sort(), ["SKILL.md", "tmp/abs.txt"]);
});

test("tar: a pax path is the name that counts — a long name is one clean entry, a `..` override is not", async () => {
  const long = `docs/${"a".repeat(150)}.md`;
  const clean = await listArchiveEntries(tarGz([{ name: "SKILL.md", body: SKILL_MD("demo") }, { name: "docs/short.md", body: "x", pax: { path: long } }]));
  assert.deepEqual(kinds(clean.entries), ["file:SKILL.md", `file:${long}`]);
  assert.equal(isCleanArchive(clean.entries), true);

  const sneaky = await listArchiveEntries(tarGz([{ name: "SKILL.md", body: SKILL_MD("demo") }, { name: "ok.txt", body: "x", pax: { path: "../../evil.txt" } }]));
  assert.deepEqual(archiveEntryErrors(sneaky.entries), ['unsafe path: "../../evil.txt"']);
});

test("tar: a bundle node-tar packs from a folder (`./` entries, directories) is clean", async () => {
  const dir = await mkdtemp(join(tmpdir(), "skilly-bundle-test-"));
  try {
    const src = join(dir, "src");
    await mkdir(join(src, "scripts"), { recursive: true });
    await writeFile(join(src, "SKILL.md"), SKILL_MD("demo"));
    await writeFile(join(src, "scripts", "run.sh"), "echo hi\n");
    const file = join(dir, "b.tgz");
    await create({ gzip: true, file, cwd: src }, ["."]);
    const listing = await listArchiveEntries(await readFile(file));
    assert.ok(listing.entries.some((e) => e.names[0] === "./" && e.kind === "directory"));
    assert.equal(isCleanArchive(listing.entries), true, JSON.stringify(listing.entries));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("listing is bounded: more entries than the cap is a size/entry-limit error", async () => {
  const many = Array.from({ length: MAX_ARCHIVE_ENTRIES_LISTED + 1 }, (_, i) => ({ name: `d${i}/`, type: "5" }));
  await assert.rejects(listArchiveEntries(tarGz(many)), /exceeds size\/entry limits/);
});

test("unreadable input fails instead of hanging or passing", async () => {
  await assert.rejects(listArchiveEntries(Buffer.from("not an archive")), /unsupported archive/);
  const corrupt = Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.alloc(64, 0xff)]);
  await assert.rejects(listArchiveEntries(corrupt));
});

test("packBundle: zip and tar.gz re-packs hold regular files only, under safe names, content intact", async () => {
  const files = [
    { path: "SKILL.md", bytes: Buffer.from(SKILL_MD("demo")) },
    { path: "scripts/evil-link", bytes: Buffer.from("/etc/passwd") },
    { path: "docs/deep/notes.md", bytes: Buffer.from("notes") },
    { path: "/tmp/abs.txt", bytes: Buffer.from("dropped") },
    { path: "a\\b.txt", bytes: Buffer.from("dropped") },
  ];
  for (const kind of ["zip", "gzip"] as const) {
    const packed = await packBundle(files, kind);
    const listing = await listArchiveEntries(packed);
    assert.equal(listing.kind, kind);
    assert.equal(isCleanArchive(listing.entries), true, `${kind}: ${JSON.stringify(listing.entries)}`);
    assert.ok(listing.entries.every((e) => e.kind === "file" || e.kind === "directory"), kind);
    const back = await extractBundle(packed);
    assert.deepEqual(
      back.map((f) => `${f.path}=${Buffer.from(f.bytes).toString()}`).sort(),
      ["SKILL.md=" + SKILL_MD("demo"), "docs/deep/notes.md=notes", "scripts/evil-link=/etc/passwd"],
      kind,
    );
  }
});
