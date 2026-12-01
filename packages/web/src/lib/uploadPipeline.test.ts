// SKILLY_SPEC.md §6 *Clean archives only*: POST /api/uploads and the chunked finaliser (both run
// processBundleUpload) refuse an archive holding a link, a special file or a traversal name with the
// ordinary 422 `invalid bundle` response — before anything is scanned, stored or written.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { EffectiveAccess } from "@skilly/shared";
import type { ArtifactStore } from "./objectStore";
import { processBundleUpload } from "./uploadPipeline";
import { tarGz, zip, SKILL_MD } from "./testArchives";

const access = { userId: "00000000-0000-0000-0000-0000000000aa" } as EffectiveAccess & { userId: string };
const MAX = 50 * 1024 * 1024;

function neverStore(): ArtifactStore & { puts: number } {
  const store = {
    puts: 0,
    async put() { store.puts += 1; },
    async get(): Promise<Buffer> { throw new Error("not used"); },
  };
  return store as unknown as ArtifactStore & { puts: number };
}

async function upload(bytes: Buffer, filename: string) {
  const store = neverStore();
  const res = await processBundleUpload(access, bytes, filename, "demo", MAX, { store });
  return { status: res.status, body: (await res.json()) as { error?: string; details?: string[] }, puts: store.puts };
}

test("a zip holding a symbolic link is refused with a 422 naming the entry; nothing is stored", async () => {
  const r = await upload(zip([{ name: "SKILL.md", body: SKILL_MD("demo"), mode: 0o100644 }, { name: "scripts/evil-link", body: "/etc/passwd", mode: 0o120777 }]), "demo.zip");
  assert.equal(r.status, 422);
  assert.equal(r.body.error, "invalid bundle");
  assert.deepEqual(r.body.details, ['symbolic link not allowed: "scripts/evil-link"']);
  assert.equal(r.puts, 0);
});

test("a tarball's links, special files and traversal names are each reported, with other validation errors", async () => {
  const r = await upload(
    tarGz([
      { name: "SKILL.md", body: SKILL_MD("other-name") },
      { name: "scripts/evil-link", type: "2", linkname: "/etc/passwd" },
      { name: "scripts/hard", type: "1", linkname: "SKILL.md" },
      { name: "pipe", type: "6" },
      { name: "../escape.txt", body: "x" },
      { name: "/tmp/abs.txt", body: "x" },
    ]),
    "demo.tar.gz",
  );
  assert.equal(r.status, 422);
  assert.deepEqual(r.body.details, [
    'symbolic link not allowed: "scripts/evil-link"',
    'hard link not allowed: "scripts/hard"',
    'special file not allowed: "pipe"',
    'unsafe path: "../escape.txt"',
    'unsafe path: "/tmp/abs.txt"',
    "SKILL.md name 'other-name' must match the skill slug 'demo'",
  ]);
  assert.equal(r.puts, 0);
});

test("an archive that cannot be listed is a 422 `could not read bundle`", async () => {
  const r = await upload(Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.alloc(64, 0xff)]), "demo.tar.gz");
  assert.equal(r.status, 422);
  assert.match(r.body.error ?? "", /^could not read bundle/);
  assert.equal(r.puts, 0);
});
