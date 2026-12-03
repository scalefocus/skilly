// SKILLY_SPEC.md §6 *Archive entry check* over MCP: the inline upload (ingestHostedBundle) refuses
// a zip or tar.gz that lists a symlink, with the same lines as POST /api/uploads, and stores
// nothing; a clean bundle with macOS junk still ingests. Object storage is an in-memory seam.
// Gated by SKILLY_DB_E2E=1 (the bundle-size setting is read from platform_settings).
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import AdmZip from "adm-zip";
import { Header } from "tar";
import { ingestHostedBundle } from "../mcp/writes.js";
import type { ArtifactStore } from "../storage/objectStore.js";

const enabled = process.env.SKILLY_DB_E2E === "1";

const skillMd = (slug: string) => `---\nname: ${slug}\ndescription: archive entry check ${randomUUID()}\n---\n`;

function zipWith(entries: { path: string; body?: string; mode?: number }[]): Buffer {
  const zip = new AdmZip();
  for (const e of entries) {
    const entry = zip.addFile(e.path, Buffer.from(e.body ?? ""));
    entry.entryName = e.path;
    entry.attr = e.mode === undefined ? 0 : ((e.mode << 16) >>> 0);
  }
  return zip.toBuffer();
}

function tarGzWith(entries: { path: string; type?: string; linkpath?: string; body?: string }[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const body = Buffer.from(e.body ?? "");
    const block = Buffer.alloc(512);
    new Header({ path: e.path, type: (e.type ?? "File") as never, linkpath: e.linkpath, size: body.length, mode: 0o644, uid: 0, gid: 0, mtime: new Date(0) }).encode(block, 0);
    parts.push(block, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

test("MCP inline upload: link-bearing zip and tar.gz are refused, nothing stored; a clean bundle ingests", { skip: !enabled }, async () => {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const userId = randomUUID();
  const puts: string[] = [];
  const store: ArtifactStore = { get: async () => Buffer.alloc(0), put: async (key: string) => void puts.push(key) };
  try {
    const zip = zipWith([{ path: "SKILL.md", body: skillMd("aec-mcp") }, { path: "references/amt-link-passwd", body: "/etc/passwd", mode: 0o120777 }]);
    const zipRes = await ingestHostedBundle(pool, userId, zip, "aec-mcp", "aec-mcp.skill", { store });
    assert.deepEqual(zipRes, { ok: false, error: 'invalid bundle: symbolic link not allowed: "references/amt-link-passwd"' });

    const tgz = tarGzWith([{ path: "SKILL.md", body: skillMd("aec-mcp") }, { path: "references/id_rsa", type: "SymbolicLink", linkpath: "../../../.ssh/id_rsa" }]);
    const tarRes = await ingestHostedBundle(pool, userId, tgz, "aec-mcp", "aec-mcp.tar.gz", { store });
    assert.deepEqual(tarRes, { ok: false, error: 'invalid bundle: symbolic link not allowed: "references/id_rsa"' });

    // v3.0.5: data after the end of the tar archive, which node-tar 8 never reads.
    const trailing = gzipSync(Buffer.concat([gunzipSync(tarGzWith([{ path: "SKILL.md", body: skillMd("aec-mcp") }])), Buffer.from("not zero")]));
    const trailRes = await ingestHostedBundle(pool, userId, trailing, "aec-mcp", "aec-mcp.tar.gz", { store });
    assert.deepEqual(trailRes, { ok: false, error: "invalid bundle: data after the end of the archive not allowed" });
    assert.deepEqual(puts, [], "a refused bundle is never stored");

    const clean = zipWith([{ path: "SKILL.md", body: skillMd("aec-mcp"), mode: 0o100644 }, { path: "__MACOSX/._SKILL.md", body: "junk" }]);
    const ok = await ingestHostedBundle(pool, userId, clean, "aec-mcp", "aec-mcp.skill", { store });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(puts.length, 1);
  } finally {
    await pool.query(`delete from scan_reports where subject_type = 'artifact' and subject_id like $1`, [`uploads/${userId}/%`]);
    await pool.end();
  }
});
