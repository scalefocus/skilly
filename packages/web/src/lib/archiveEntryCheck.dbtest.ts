// Live-DB integration test for SKILLY_SPEC.md §6 *Archive entry check* and *Verbatim downloads are
// guarded*: the skill download refuses a stored bundle that lists a link in EVERY verbatim form
// (no format, `format=tar.gz`, `format=skill` on a zip) and still serves clean ones; the
// `format=skill` re-pack of a tarball is built from the extracted list and is never refused; and a
// clean upload carrying macOS junk still goes through the whole ingest pipeline. Object storage
// is an in-memory seam, so MinIO isn't needed. Gated behind SKILLY_DB_E2E=1:
//
//   SKILLY_DB_E2E=1 DATABASE_URL=postgres://… node --import tsx --test src/lib/archiveEntryCheck.dbtest.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "./db";
import { buildSkillDownload, DownloadFormatError, UnsafeStoredBundleError } from "./download";
import { processBundleUpload } from "./uploadPipeline";
import { listArchiveEntries } from "./bundle";
import { clearStoredBundleVerdicts } from "./storedBundleGuard";
import type { ArtifactStore } from "./objectStore";
import { skillMd, zipWith, tarGzWith } from "./archiveTestKit";

const enabled = process.env.SKILLY_DB_E2E === "1";

after(async () => {
  if (enabled) await pool.end();
});

function mapStore(objects: Map<string, Buffer>): ArtifactStore {
  return {
    get: async (key: string) => {
      const v = objects.get(key);
      if (!v) throw new Error(`no object ${key}`);
      return v;
    },
    put: async (key: string, body: Buffer) => {
      objects.set(key, body);
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
    list: async () => [...objects.keys()],
  } as unknown as ArtifactStore;
}

/** Drop a skill's versions under the migration-0022 delete carve-out (see versionDiff.dbtest.ts). */
async function deleteVersionRows(skillId: string): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local skilly.allow_version_delete = 'on'");
    await c.query(`delete from skill_versions where skill_id = $1`, [skillId]);
    await c.query("commit");
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

test("skill download: a stored bundle with a link is refused in every verbatim form", { skip: !enabled }, async () => {
  clearStoredBundleVerdicts();
  const ns = (await pool.query<{ id: string }>(
    `insert into namespaces (slug, display_name, require_review) values ('aec-ns','AEC NS', true)
     on conflict (slug) do update set display_name = excluded.display_name returning id`,
  )).rows[0]!.id;
  const author = (await pool.query<{ id: string }>(
    `insert into users (entra_object_id, email, display_name) values ('aec-author','aec@org','AEC')
     on conflict (entra_object_id) do update set email = excluded.email returning id`,
  )).rows[0]!.id;
  const skill = (await pool.query<{ id: string }>(
    `insert into skills (namespace_id, slug, title, description, tool_harness, type, visibility, status)
     values ($1,'aec-skill','AEC','d','claude','hosted','org','active')
     on conflict (namespace_id, slug) do update set title = excluded.title returning id`,
    [ns],
  )).rows[0]!.id;
  await deleteVersionRows(skill);

  const objects = new Map<string, Buffer>();
  const store = mapStore(objects);
  const zipLink = zipWith([
    { path: "SKILL.md", body: skillMd("aec-skill") },
    { path: "references/amt-link-passwd", body: "/etc/passwd", mode: 0o120777 },
  ]);
  const tarLink = tarGzWith([
    { path: "SKILL.md", body: skillMd("aec-skill") },
    { path: "references/id_rsa", type: "SymbolicLink", linkpath: "../../../.ssh/id_rsa" },
  ]);
  const clean = zipWith([{ path: "SKILL.md", body: skillMd("aec-skill"), mode: 0o100644 }, { path: "__MACOSX/._SKILL.md", body: "junk" }]);
  objects.set("aec/zip-link", zipLink);
  objects.set("aec/tar-link", tarLink);
  objects.set("aec/clean", clean);

  const mkVersion = (semver: string, key: string, filename: string) =>
    pool.query(
      `insert into skill_versions (skill_id, semver, is_prerelease, status, artifact_object_key, artifact_sha256, artifact_filename, created_by, git_published)
       values ($1,$2,false,'active',$3,'h',$4,$5,true)`,
      [skill, semver, key, filename, author],
    );
  await mkVersion("1.0.0", "aec/zip-link", "aec-skill.skill");
  await mkVersion("1.1.0", "aec/tar-link", "aec-skill.tar.gz");
  await mkVersion("1.2.0", "aec/clean", "aec-skill.zip");

  try {
    const dl = (semver: string | undefined, format?: "skill" | "tar.gz") => buildSkillDownload(skill, "aec-skill", semver, format, { store });

    // Zip-backed with a link: the verbatim download and `format=skill` (also verbatim) refuse.
    await assert.rejects(dl("1.0.0"), UnsafeStoredBundleError);
    await assert.rejects(dl("1.0.0", "skill"), UnsafeStoredBundleError);
    // `format=tar.gz` of a zip stays the 400 it was — it never reaches the bytes.
    await assert.rejects(dl("1.0.0", "tar.gz"), DownloadFormatError);

    // Tarball with a link: the verbatim download and `format=tar.gz` refuse…
    await assert.rejects(dl("1.1.0"), UnsafeStoredBundleError);
    await assert.rejects(dl("1.1.0", "tar.gz"), UnsafeStoredBundleError);
    // …but the `.skill` re-pack is built from the extracted list, which holds no link.
    const repacked = await dl("1.1.0", "skill");
    assert.ok(repacked);
    assert.equal(repacked.ext, "skill");
    assert.deepEqual(await listArchiveEntries(repacked.bytes), [{ path: "SKILL.md", kind: "file" }]);

    // A clean bundle (macOS junk included) is served byte-for-byte, pinned and as latest.
    for (const semver of ["1.2.0", undefined]) {
      const ok = await dl(semver);
      assert.ok(ok);
      assert.equal(ok.ext, "zip");
      assert.ok(ok.bytes.equals(clean), `clean bundle served verbatim (${semver ?? "latest"})`);
    }
  } finally {
    await deleteVersionRows(skill);
  }
});

test("upload: a clean bundle with macOS junk still passes the whole ingest pipeline", { skip: !enabled }, async () => {
  const userId = randomUUID();
  const access = { isPlatformAdmin: false, namespaceRoles: new Map(), userId };
  const objects = new Map<string, Buffer>();
  const bundle = zipWith([
    { path: "pdf/", mode: 0o040755 },
    { path: "pdf/SKILL.md", body: skillMd("aec-upload", ` ${randomUUID()}`), mode: 0o100644 },
    { path: "__MACOSX/pdf/._SKILL.md", body: "junk", mode: 0o100644 },
    { path: "pdf/.DS_Store", body: "junk", mode: 0o100644 },
  ]);
  try {
    const res = await processBundleUpload(access, bundle, "aec-upload.zip", "aec-upload", 10 * 1024 * 1024, { store: mapStore(objects) });
    assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
    const j = (await res.json()) as { artifactObjectKey: string };
    assert.ok(objects.get(j.artifactObjectKey)?.equals(bundle), "the original bytes are stored unchanged");
  } finally {
    await pool.query(`delete from scan_reports where subject_type = 'artifact' and subject_id like $1`, [`uploads/${userId}/%`]);
  }
});
