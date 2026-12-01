// Live-DB integration test for SKILLY_SPEC.md §6 *A reader change never re-judges a stored
// version*. Gated behind SKILLY_DB_E2E=1; requires a migrated Postgres at DATABASE_URL.
//
//   SKILLY_DB_E2E=1 DATABASE_URL=postgres://... node --test dist/integration/earlierReader.test.js
//
// A hosted version stored before the frontmatter reader changed (issue 280), whose `description`
// exists only under `metadata` — the earlier reader took it as top-level — is still published by
// the publish sweep. The reprovision/self-heal sweep runs the same check (`revalidateServedFiles`,
// covered hermetically in git/servedFiles.test.ts); it is not run here because it sweeps every
// published version in the shared test database.
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create } from "tar";
import { publishPendingVersions } from "../git/publish.js";
import { repoPath } from "../git/repoStore.js";
import { listTags } from "../git/synth.js";
import type { ArtifactStore } from "../storage/objectStore.js";
import { testSigner } from "../signing/key.js";

const enabled = process.env.SKILLY_DB_E2E === "1";

test("§6: a stored version only the earlier reader accepted is still published", { skip: !enabled }, async () => {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const work = await mkdtemp(join(tmpdir(), "skilly-earlier-"));
  const K = `erd${Date.now().toString(36)}`;
  try {
    const mem = new Map<string, Buffer>();
    const store: ArtifactStore = {
      async get(k) { const b = mem.get(k); if (!b) throw new Error("missing " + k); return b; },
      async put(k, b) { mem.set(k, b); },
    };
    const slug = `${K}-sk`;
    const src = join(work, "src");
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "SKILL.md"), `---\nname: ${slug}\nmetadata:\n  description: only nested\n---\n# Stored\n`);
    const tgz = join(work, "b.tgz");
    await create({ gzip: true, file: tgz, cwd: src }, ["."]);
    mem.set(`${K}-key`, await readFile(tgz));

    const ns = (await pool.query<{ id: string; slug: string }>(
      `insert into namespaces (slug, display_name, require_review) values ($1, $1, true) returning id, slug`,
      [`${K}-ns`],
    )).rows[0]!;
    const user = (await pool.query<{ id: string }>(
      `insert into users (entra_object_id, email, display_name) values ($1, $2, $1) returning id`,
      [`${K}-u`, `${K}-u@org`],
    )).rows[0]!.id;
    const skill = (await pool.query<{ id: string }>(
      `insert into skills (namespace_id, slug, title, description, tool_harness, type, visibility)
       values ($1, $2, 'Stored', 'stored skill', 'generic', 'hosted', 'org') returning id`,
      [ns.id, slug],
    )).rows[0]!.id;
    await pool.query(
      `insert into skill_versions (skill_id, semver, is_prerelease, status, artifact_object_key, artifact_sha256, created_by, git_published)
       values ($1, '1.0.0', false, 'active', $2, $4, $3, false)`,
      // the publish sweep re-hashes the stored bytes (artifact integrity), so record the real hash
      [skill, `${K}-key`, user, createHash("sha256").update(mem.get(`${K}-key`)!).digest("hex")],
    );

    const repoRoot = join(work, "repos");
    await publishPendingVersions(pool, { store, repoRoot, signer: await testSigner(pool) });
    assert.ok((await pool.query(`select 1 from skill_versions where skill_id = $1 and git_published`, [skill])).rowCount, "the stored version is published");
    assert.deepEqual(await listTags(repoPath(repoRoot, ns.slug, slug)), ["v1.0.0"]);
  } finally {
    await pool.end();
    await rm(work, { recursive: true, force: true });
  }
});
