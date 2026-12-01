// Unit tests for the served-file derivation and its publish re-validation (SKILLY_SPEC.md §6
// *A reader change never re-judges a stored version*, §73 *One definition of the served files*).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create } from "tar";
import { validateBundle } from "@skilly/shared";
import { servedFilesFromArtifact, revalidateServedFiles } from "./servedFiles.js";

const CAP = 20 * 1024 * 1024;
const enc = (s: string) => new TextEncoder().encode(s);

async function storedArtifact(skillMd: string): Promise<Buffer> {
  const work = await mkdtemp(join(tmpdir(), "skilly-served-"));
  try {
    const src = join(work, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "SKILL.md"), skillMd);
    const tgz = join(work, "bundle.tgz");
    await create({ gzip: true, file: tgz, cwd: src }, ["."]);
    return await readFile(tgz);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

test("§6: a stored version only the earlier reader accepted still passes publish re-validation", async () => {
  // Accepted before the reader change: the earlier reader took the nested description as top-level.
  const files = await servedFilesFromArtifact(await storedArtifact("---\nmetadata:\n  description: only nested\n---\n# Stored\n"), "pdf", CAP);
  const skillMd = new TextDecoder().decode(files.find((f) => f.path === "SKILL.md")!.bytes);
  assert.ok(skillMd.startsWith("---\nname: pdf\nmetadata:\n  description: only nested\n---\n"), "name ensured exactly as before");

  assert.deepEqual(revalidateServedFiles(files, "pdf", CAP), { ok: true, errors: [] });
  assert.deepEqual(
    validateBundle(files, { skillSlug: "pdf", maxBytes: CAP }).errors,
    ["SKILL.md frontmatter missing required 'description'"],
    "the same file uploaded as a new version is rejected",
  );
});

test("§6: publish re-validation keeps every other blocking check", async () => {
  const files = await servedFilesFromArtifact(await storedArtifact("---\nname: pdf\ndescription: d\n---\n# Stored\n"), "pdf", CAP);
  assert.deepEqual(revalidateServedFiles(files, "pdf", CAP), { ok: true, errors: [] });
  const r = revalidateServedFiles([...files, { path: "tool.exe", bytes: enc("MZ") }], "pdf", CAP);
  assert.deepEqual(r.errors, ["disallowed file type: tool.exe"]);
  // Neither reader finds a description: still refused.
  const none = await servedFilesFromArtifact(await storedArtifact("---\nname: pdf\nversion: 1.0.0\n---\n# Stored\n"), "pdf", CAP);
  assert.deepEqual(revalidateServedFiles(none, "pdf", CAP).errors, ["SKILL.md frontmatter missing required 'description'"]);
});
