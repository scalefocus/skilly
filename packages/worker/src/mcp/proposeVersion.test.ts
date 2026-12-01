// §78.3 over MCP: the proposing tools run the one version check every write path runs — the
// version is trimmed, limited to 64 characters, and nothing is stored for an invalid one. Runs
// against the scriptable fake pool, like the other MCP propose tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { INVALID_VERSION_MESSAGE, VERSION_TOO_LONG_MESSAGE } from "@skilly/shared";
import { createMcpProposal } from "./writes.js";
import { fakePool } from "./testPool.js";

const USER = "11111111-1111-1111-1111-111111111111";
const NS = { id: "ns-1", slug: "team" };
const MEMBER = { isPlatformAdmin: false, namespaceRoles: new Map([["ns-1", "namespace_member" as const]]) };
/** The payload of the December 2026 report. */
const REPORT_PAYLOAD = `1.0.0"; filename*=UTF-8''x.html; y="`;

function payload(skillSlug: string, whatChanged: string | null = null) {
  return {
    metadata: { skillSlug, title: "PDF Tools", description: "Work with PDFs.", visibility: "org" as const, toolHarness: "generic", categories: [], whatChanged },
    artifactObjectKey: "artifacts/pdf.tgz",
    artifactSha256: "sha",
  };
}

test("the version is trimmed, and the trimmed value is what is stored", async () => {
  const fp = fakePool();
  fp.on("insert into proposals", [{ id: "p-1" }]);
  const r = await createMcpProposal(fp.pool, USER, MEMBER, NS, "  1.2.0-beta.1\n", payload("fresh-skill"), "Test Client");
  assert.equal(r.ok, true, JSON.stringify(r));
  const ins = fp.matching("insert into proposals")[0]!;
  assert.equal(ins.params[2], "1.2.0-beta.1");
});

test("a new version is compared with the skill's versions in normal form", async () => {
  const fp = fakePool();
  fp.on("select s.id, s.status, s.namespace_id", [{ id: "skill-1", status: "active", namespace_id: "ns-1", visibility: "org", shared_namespace_ids: [] }]);
  fp.on("select semver from skill_versions", [{ semver: "1.1.0" }]);
  const r = await createMcpProposal(fp.pool, USER, MEMBER, NS, " 1.1.0 ", payload("pdf-tools", "Better parsing."), "Test Client");
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /version 1\.1\.0 already exists/);
  assert.equal(fp.matching("insert into proposals").length, 0);
});

test("a version over 64 characters is refused before anything is read or stored", async () => {
  const fp = fakePool();
  const r = await createMcpProposal(fp.pool, USER, MEMBER, NS, `1.0.0-${"a".repeat(59)}`, payload("fresh-skill"), "Test Client");
  assert.deepEqual(r, { ok: false, error: VERSION_TOO_LONG_MESSAGE });
  assert.equal(fp.calls.length, 0, "no query at all");
  // 64 is fine.
  fp.on("insert into proposals", [{ id: "p-2" }]);
  const ok = await createMcpProposal(fp.pool, USER, MEMBER, NS, `1.0.0-${"a".repeat(58)}`, payload("fresh-skill"), "Test Client");
  assert.equal(ok.ok, true, JSON.stringify(ok));
});

test("an invalid version stores nothing, and the error never repeats it", async () => {
  for (const bad of [REPORT_PAYLOAD, "v1.2.3", "1.2", "", "1.0.0\r\nX: y", "latest"]) {
    const fp = fakePool();
    fp.on("insert into proposals", [{ id: "p-x" }]);
    const r = await createMcpProposal(fp.pool, USER, MEMBER, NS, bad, payload("fresh-skill"), "Test Client");
    assert.deepEqual(r, { ok: false, error: INVALID_VERSION_MESSAGE }, JSON.stringify(bad));
    assert.equal(fp.calls.length, 0, `no query for ${JSON.stringify(bad)}`);
  }
});
