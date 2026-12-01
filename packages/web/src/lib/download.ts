// Build a downloadable archive of a skill version for the detail page (SKILLY_SPEC.md §6, §10).
// A governed, visibility-checked extension of the readme byte-path. We serve the ORIGINAL uploaded
// bundle VERBATIM (no re-pack) so a `.skill` downloads as `.skill`, a `.zip` as `.zip`, a `.tar.gz`
// as `.tar.gz`. The extension comes from the version's recorded original filename
// (`artifact_filename`); for pre-0040 versions and Pointer mirrors (no upload) we sniff the bytes
// (zip → .zip/.skill, gzip → .tar.gz) and finally fall back to the skill's harness. Visibility MUST
// be checked by the caller before invoking this.
import AdmZip from "adm-zip";
import { resolveLatest, detectArchive, downloadExtFromFilename, fallbackDownloadExt, downloadContentType } from "@skilly/shared";
import { pool } from "./db";
import { s3ArtifactStore, type ArtifactStore } from "./objectStore";
import { extractBundle } from "./bundle";
import { assertServableBundle } from "./storedBundleGuard";

export { UnsafeStoredBundleError } from "./storedBundleGuard";

export interface SkillDownload {
  /** `<slug>-<semver>` — the route hands it, with `ext`, to the shared header helper (§78.6). */
  stem: string;
  /** The resolved extension (`skill`, `zip`, `tar.gz`, …) — always chosen here, never stored text. */
  ext: string;
  contentType: string;
  bytes: Buffer;
}

/** Requested download format mismatches the stored artifact (e.g. `tar.gz` of a zip bundle) —
 *  the route maps this to a 400, distinct from the 404 "no artifact" case. */
export class DownloadFormatError extends Error {}

export type DownloadFormat = "skill" | "tar.gz";

/**
 * Build the download for a skill's version (or its latest stable). Returns null when there's
 * no downloadable artifact — no published bytes, or the requested version is yanked/missing
 * (yanked = withdrawn from serving, so it isn't downloadable either).
 *
 * Throws `UnsafeStoredBundleError` (→ 409) when the stored bytes would be served verbatim but fail
 * the §6 archive entry check (*Verbatim downloads are guarded*); the `format=skill` re-pack of a
 * tarball is built from the extracted file list and is never refused for it.
 */
export async function buildSkillDownload(
  skillId: string,
  skillSlug: string,
  semver?: string,
  format?: DownloadFormat,
  /** Test seam: the object store (production: S3). */
  deps: { store?: ArtifactStore } = {},
): Promise<SkillDownload | null> {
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
  const artifactKey = row.artifact_object_key;

  let stored: Buffer;
  try {
    stored = await (deps.store ?? s3ArtifactStore()).get(artifactKey);
  } catch {
    return null;
  }

  // Resolve the extension: recorded original filename first; then magic-byte sniff (zip vs gzip);
  // then the harness/type fallback. The bytes are served verbatim (they were size-capped + scanned
  // at ingest); the only read of them here is the entry listing below, which streams a tarball's
  // members to the bit bucket and reads only a zip's central directory.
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

  const stem = `${skillSlug}-${row.semver}`;

  // Every path that hands out the stored bytes unchanged runs the §6 archive entry check first
  // (*Verbatim downloads are guarded*) — a bundle stored before the check existed may hold a link.
  const verbatim = async (verbatimExt: string): Promise<SkillDownload> => {
    await assertServableBundle({ route: "/api/skills/[ns]/[slug]/download", artifactKey, bytes: stored, filename: row.artifact_filename });
    return { stem, ext: verbatimExt, contentType: downloadContentType(verbatimExt), bytes: stored };
  };

  // Explicit format request (§6 "Pointer download format choice"): `tar.gz` streams the stored
  // tarball verbatim; `skill` serves zip-backed bytes verbatim under the .skill name (a .skill IS
  // a zip) or re-packs a gzip tarball into a zip. Re-packing goes through extractBundle, so the
  // upload-ingest decompression-bomb guards (size/entry caps, symlink refusal, wrapper/junk
  // stripping) apply to this one decompress-on-our-side path.
  if (format === "tar.gz") {
    if (sniffed !== "gzip") throw new DownloadFormatError("this version's bundle is not a tarball — download it as .skill instead");
    return verbatim("tar.gz");
  }
  if (format === "skill") {
    if (sniffed !== "gzip") return verbatim("skill");
    let entries;
    try {
      entries = await extractBundle(stored, row.artifact_filename ?? undefined);
    } catch (e) {
      throw new DownloadFormatError(`could not re-pack this bundle as .skill (${e instanceof Error ? e.message : String(e)}) — download it as .tar.gz instead`);
    }
    const zip = new AdmZip();
    for (const f of entries) zip.addFile(f.path, Buffer.isBuffer(f.bytes) ? f.bytes : Buffer.from(f.bytes));
    return { stem, ext: "skill", contentType: downloadContentType("skill"), bytes: zip.toBuffer() };
  }

  return verbatim(ext);
}
