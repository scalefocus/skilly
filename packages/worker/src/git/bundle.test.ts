// Verifies a tar.gz artifact extracts into the file list synthesizeVersion expects.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { create } from "tar";
import AdmZip from "adm-zip";
import { archiveEntryErrors, isCleanArchive } from "@skilly/shared";
import { extractBundle, listArchiveEntries } from "./bundle.js";

let dir: string;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "skilly-bundletest-"));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("extracts a tar.gz bundle into SkillFiles with paths and exec bits", async () => {
  const src = join(dir, "src");
  await mkdir(join(src, "scripts"), { recursive: true });
  await writeFile(join(src, "SKILL.md"), "---\nname: demo\ndescription: x\n---\n");
  await writeFile(join(src, "scripts", "run.sh"), "echo hi\n");

  const archive = join(dir, "bundle.tgz");
  await create({ gzip: true, file: archive, cwd: src }, ["."]);
  const buf = await (await import("node:fs/promises")).readFile(archive);

  const files = await extractBundle(buf);
  const byPath = Object.fromEntries(files.map((f) => [f.path, f]));

  assert.ok(byPath["SKILL.md"], "SKILL.md present");
  assert.ok(byPath["scripts/run.sh"], "nested script present");
  assert.equal(byPath["scripts/run.sh"]!.mode, "100755", "script marked executable");
  assert.equal(Buffer.from(byPath["SKILL.md"]!.bytes).toString("utf8").includes("name: demo"), true);
});

test("extracts a .zip/.skill bundle and strips the wrapper directory", async () => {
  const zip = new AdmZip();
  zip.addFile("pdf-tools/SKILL.md", Buffer.from("---\nname: pdf-tools\ndescription: x\n---\n"));
  zip.addFile("pdf-tools/scripts/run.sh", Buffer.from("echo hi\n"));
  zip.addFile("__MACOSX/junk", Buffer.from("x")); // junk entry should be dropped
  const buf = zip.toBuffer();

  const files = await extractBundle(buf);
  const paths = files.map((f) => f.path).sort();
  assert.deepEqual(paths, ["SKILL.md", "scripts/run.sh"]); // wrapper stripped, junk dropped
  assert.equal(files.find((f) => f.path === "scripts/run.sh")!.mode, "100755");
});

// ── §6 *Clean archives only*: the worker's header lister (the MCP inline upload door) ─────────────

/** One hand-written ustar header (type "2" = symlink, "1" = hard link…), no body. */
function tarHeader(name: string, type: string, size = 0, linkname = ""): Buffer {
  const h = Buffer.alloc(512, 0);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100, 8, "ascii");
  h.write("0000000\0", 108, 8, "ascii");
  h.write("0000000\0", 116, 8, "ascii");
  h.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  h.write("14000000000\0", 136, 12, "ascii");
  h.write("        ", 148, 8, "ascii");
  h.write(type, 156, 1, "ascii");
  h.write(linkname, 157, 100, "utf8");
  h.write("ustar\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return h;
}

function tarWithLinks(): Buffer {
  const md = Buffer.from("---\nname: demo\ndescription: x\n---\n");
  const body = Buffer.concat([md, Buffer.alloc(512 - md.length, 0)]);
  return gzipSync(Buffer.concat([
    tarHeader("SKILL.md", "0", md.length), body,
    tarHeader("scripts/evil-link", "2", 0, "/etc/passwd"),
    tarHeader("scripts/hard", "1", 0, "SKILL.md"),
    tarHeader("/tmp/abs.txt", "0", 0),
    Buffer.alloc(1024, 0),
  ]));
}

test("listArchiveEntries: a tarball's links and absolute names are reported; the extractor skips them", async () => {
  const buf = tarWithLinks();
  assert.deepEqual(archiveEntryErrors(await listArchiveEntries(buf)), [
    'symbolic link not allowed: "scripts/evil-link"',
    'hard link not allowed: "scripts/hard"',
    'unsafe path: "/tmp/abs.txt"',
  ]);
  // Read paths are unchanged: publish/reprovision still see only the regular files.
  assert.deepEqual((await extractBundle(buf)).map((f) => f.path).sort(), ["SKILL.md", "tmp/abs.txt"]);
});

test("listArchiveEntries: a zip symlink is reported whatever host the entry claims", async () => {
  const zip = new AdmZip();
  zip.addFile("SKILL.md", Buffer.from("---\nname: demo\ndescription: x\n---\n"));
  zip.addFile("scripts/evil-link", Buffer.from("/etc/passwd"));
  const link = zip.getEntry("scripts/evil-link")!;
  link.header.made = 20; // claims MS-DOS — the mode bits still count
  link.header.attr = (0o120777 << 16) >>> 0;
  assert.deepEqual(archiveEntryErrors(await listArchiveEntries(zip.toBuffer())), ['symbolic link not allowed: "scripts/evil-link"']);
});

test("listArchiveEntries: a bundle node-tar packs from a folder is clean", async () => {
  const src = join(dir, "clean-src");
  await mkdir(join(src, "scripts"), { recursive: true });
  await writeFile(join(src, "SKILL.md"), "---\nname: demo\ndescription: x\n---\n");
  await writeFile(join(src, "scripts", "run.sh"), "echo hi\n");
  const archive = join(dir, "clean.tgz");
  await create({ gzip: true, file: archive, cwd: src }, ["."]);
  const entries = await listArchiveEntries(await (await import("node:fs/promises")).readFile(archive));
  assert.equal(isCleanArchive(entries), true, JSON.stringify(entries));
});
