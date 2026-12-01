// SKILLY_SPEC.md §6 *Clean archives only*, §29: the MCP inline upload (propose_hosted_skill) runs
// the same blocking validation as POST /api/uploads, so an archive holding a symbolic link is
// refused before anything is scanned or stored.
import { test } from "node:test";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";
import { fakePool } from "./testPool.js";
import { ingestHostedBundle } from "./writes.js";

function zipWithLink(slug: string): Buffer {
  const zip = new AdmZip();
  zip.addFile("SKILL.md", Buffer.from(`---\nname: ${slug}\ndescription: x\n---\n# ${slug}\n`));
  zip.addFile("scripts/evil-link", Buffer.from("/etc/passwd"));
  const link = zip.getEntry("scripts/evil-link")!;
  link.header.made = (3 << 8) | 20; // Unix
  link.header.attr = (0o120777 << 16) >>> 0;
  return zip.toBuffer();
}

test("propose_hosted_skill ingest refuses an archive holding a symbolic link", async () => {
  const db = fakePool(); // max_bundle_bytes falls back to the default; no other query may run
  const r = await ingestHostedBundle(db.pool, "00000000-0000-0000-0000-0000000000aa", zipWithLink("demo"), "demo", "demo.skill");
  assert.equal(r.ok, false);
  assert.equal((r as { error: string }).error, 'invalid bundle: symbolic link not allowed: "scripts/evil-link"');
  // Only the settings read happened: no scan report, no proposal, nothing stored.
  assert.deepEqual(db.calls.map((c) => c.sql.includes("platform_settings")), [true]);
});
