// Build a downloadable archive of a skill version for the detail page (SKILLY_SPEC.md §6, §10).
// A governed, visibility-checked extension of the readme byte-path. We serve the ORIGINAL uploaded
// bundle VERBATIM (no re-pack) so a `.skill` downloads as `.skill`, a `.zip` as `.zip`, a `.tar.gz`
// as `.tar.gz`. The extension comes from the version's recorded original filename
// (`artifact_filename`); for pre-0040 versions and Pointer mirrors (no upload) we sniff the bytes
// (zip → .zip/.skill, gzip → .tar.gz) and finally fall back to the skill's harness. A stored
// archive that is not clean is re-packed instead (§6 *Sanitised re-pack*, downloadArtifact.ts).
// Visibility MUST be checked by the caller before invoking this.
import { resolveLatest, detectArchive, downloadExtFromFilename, fallbackDownloadExt, bundleContentCap } from "@skilly/shared";
import { pool } from "./db";
import { s3ArtifactStore } from "./objectStore";
import { getMaxBundleBytes } from "./settings";
import { serveStoredArtifact, type DownloadFormat, type SkillDownload } from "./downloadArtifact";

export { DownloadFormatError, type DownloadFormat, type SkillDownload } from "./downloadArtifact";

/**
 * Build the download for a skill's version (or its latest stable). Returns null when there's
 * no downloadable artifact — no published bytes, or the requested version is yanked/missing
 * (yanked = withdrawn from serving, so it isn't downloadable either).
 */
export async function buildSkillDownload(skillId: string, skillSlug: string, semver?: string, format?: DownloadFormat): Promise<SkillDownload | null> {
  const skill = (await pool.query<{ tool_harness: string; type: "hosted" | "pointer" }>(
    `select tool_harness, type from skills where id = $1`,
    [skillId],
  )).rows[0];
  if (!skill) return null;

  // Only ACTIVE (non-yanked) versions are downloadable, mirroring what is installable.
  const { rows } = await pool.query<{ semver: string; artifact_object_key: string | null; artifact_filename: string | null; external_ref: string | null }>(
    `select semver, artifact_object_key, artifact_filename, external_ref from skill_versions
      where skill_id = $1 and status = 'active' and artifact_object_key is not null`,
    [skillId],
  );
  if (rows.length === 0) return null;
  const target = semver ?? resolveLatest(rows.map((r) => r.semver));
  const row = rows.find((r) => r.semver === target);
  if (!row?.artifact_object_key) return null;

  let stored: Buffer;
  try {
    stored = await s3ArtifactStore().get(row.artifact_object_key);
  } catch {
    return null;
  }

  // Resolve the extension: recorded original filename first; then magic-byte sniff (zip vs gzip);
  // then the harness/type fallback.
  const isPointer = skill.type === "pointer" || !!row.external_ref;
  const sniffed = detectArchive(stored);
  const ext =
    downloadExtFromFilename(row.artifact_filename) ??
    (sniffed === "zip"
      ? skill.tool_harness === "claude-code"
        ? "skill"
        : "zip"
      : sniffed === "gzip"
        ? "tar.gz"
        : fallbackDownloadExt({ isPointer, toolHarness: skill.tool_harness }));

  // Every extract on this path honours the configured bundle cap, as at upload (§6 *Limits*), so a
  // large-but-accepted bundle can always be re-packed.
  return serveStoredArtifact(
    {
      key: row.artifact_object_key,
      bytes: stored,
      filename: row.artifact_filename,
      sniffed,
      ext,
      stem: `${skillSlug}-${row.semver}`,
      skillId,
      semver: row.semver,
    },
    format,
    bundleContentCap(await getMaxBundleBytes()),
  );
}
