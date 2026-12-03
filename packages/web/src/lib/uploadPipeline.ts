// The hosted-bundle ingest pipeline (§6, §8, §9), shared verbatim by the single-shot
// POST /api/uploads and the chunked-upload complete step — extract → BLOCKING validation →
// ADVISORY scan → store the original bytes at an immutable key → artifact-keyed scan report →
// advisory duplicate pre-check. Both entry points return this function's Response as-is, so the
// two upload paths can never drift in behavior or response shape.
import { randomUUID, createHash } from "node:crypto";
import { pool } from "./db";
import { proposalQuality } from "./quality";
import { s3ArtifactStore, type ArtifactStore } from "./objectStore";
import { extractBundle, archiveEntryProblems } from "./bundle";
import { findDuplicateSkill } from "./duplicate";
import { getDuplicateEnforcement } from "./settings";
import { fmtSize } from "./uploadError";
import { validateBundle, runScanners, PURE_SCANNERS, maxSeverity, contentDigest, bundleContentCap, parseFrontmatter, countContentRiskFindings, formatArchiveEntryProblems, type EffectiveAccess } from "@skilly/shared";
import { M } from "./metrics";
import { resolveBundleIcon } from "@skilly/shared/icon";
import { clamavScannerFromEnv } from "@skilly/shared/clamav";
import { ingestIcon, iconUrl } from "./icons";

/**
 * Validate + scan + store an uploaded hosted bundle and answer with the upload contract
 * (201 { artifactObjectKey, artifactSha256, contentSha256, artifactFilename, scan, duplicate,
 * duplicateEnforcement }, or the 413/422/503 error shapes). `access` must carry a userId.
 */
export async function processBundleUpload(
  access: EffectiveAccess & { userId: string },
  bundleBytes: Buffer,
  filename: string | undefined,
  skillSlug: string,
  maxBytes: number,
  /** Test seam: the object store (production: S3). */
  deps: { store?: ArtifactStore } = {},
): Promise<Response> {
  if (bundleBytes.length > maxBytes) {
    return Response.json({ error: `the bundle is bigger than the allowed size of ${fmtSize(maxBytes)}` }, { status: 413 });
  }

  // The uploaded FILE is already capped at maxBytes; give extraction/validation the same bound
  // (with a floor so small limits keep generous decompression headroom) so a within-limit bundle
  // is never pre-rejected by the decompression-bomb guard while a bomb still trips. The SAME cap
  // is reused at publish/mirror/download so an accepted bundle is never rejected later. §6.
  const contentCap = bundleContentCap(maxBytes);
  const unreadable = (e: unknown) => Response.json({ error: `could not read bundle: ${(e as Error).message}` }, { status: 422 });

  // §6 *Archive entry check*: the stored bytes are served back unchanged, so the archive itself
  // must hold no link, special file or `..` name — entries extraction skips or misreads, and
  // which no validator, scanner or reviewer would otherwise ever see. It runs BEFORE extraction,
  // so an archive extraction cannot read either (a tar header node-tar stops at) gets the
  // check's named line rather than a bare read error.
  let entryProblems;
  try {
    entryProblems = await archiveEntryProblems(bundleBytes, filename);
  } catch (e) {
    return unreadable(e);
  }
  if (entryProblems.length > 0) {
    return Response.json({ error: "invalid bundle", details: formatArchiveEntryProblems(entryProblems) }, { status: 422 });
  }
  let files;
  try {
    files = await extractBundle(bundleBytes, filename, contentCap);
  } catch (e) {
    return unreadable(e);
  }

  // BLOCKING validation.
  const validation = validateBundle(files, { skillSlug, maxBytes: contentCap });
  if (!validation.ok) {
    return Response.json({ error: "invalid bundle", details: validation.errors }, { status: 422 });
  }

  // ADVISORY scan (pre-accept; reviewer-visible) — the pure scanners AND ClamAV when CLAMAV_HOST is
  // set on this tier (§49.2). An unreachable engine records a HIGH `scanner-unavailable` finding
  // (the upload still succeeds; the gate holds until the worker's AV sweep supersedes it).
  const av = clamavScannerFromEnv();
  const findings = await runScanners(files, av ? [...PURE_SCANNERS, av] : PURE_SCANNERS);
  countContentRiskFindings(M.contentRiskFindings, findings); // §37.13
  const severity = maxSeverity(findings) ?? "info";

  // Packaging-independent content-set digest (§8): persisted on the version and used to detect a
  // byte-identical upload that already exists in the catalog.
  const contentSha256 = contentDigest(files);

  // Bundle-borne icon (§33): SKILL.md frontmatter `icon:` (path or emoji) beats a root icon.*.
  // Extracted here (advisory — a soft warning, never a rejection) so the propose form can preview
  // the effective icon before submission; ownership is created_by = this uploader, same as an
  // /api/icons upload, so verifySubmissionPayload's ownership check covers both paths uniformly.
  let bundleIcon: { sha256?: string; emoji?: string; url?: string; source: "frontmatter" | "bundle" } | null = null;
  const iconWarnings: string[] = [];
  try {
    const skillMd = files.find((f) => f.path === "SKILL.md");
    const fm = skillMd ? parseFrontmatter(new TextDecoder().decode(skillMd.bytes)) : {};
    const resolved = resolveBundleIcon(files, fm.icon);
    if (resolved) {
      iconWarnings.push(...resolved.warnings);
      if (resolved.entry) {
        const ingested = await ingestIcon(Buffer.from(resolved.entry.bytes), access.userId);
        if (ingested.ok) {
          bundleIcon = { sha256: ingested.sha256, url: iconUrl(ingested.sha256), source: resolved.source };
        } else {
          iconWarnings.push(`bundle icon: ${ingested.error.error}`);
        }
      } else if (resolved.emoji) {
        bundleIcon = { emoji: resolved.emoji, source: resolved.source };
      }
    }
  } catch (e) {
    // Advisory only — never fail the upload over icon extraction (§33.3).
    iconWarnings.push("could not extract a bundle icon (non-fatal)");
    console.error(JSON.stringify({ level: "warn", msg: "bundle icon extraction failed", err: String(e) }));
  }

  // Store the original uploaded bundle (verbatim) at an immutable key; record the scan.
  const artifactObjectKey = `uploads/${access.userId}/${randomUUID()}.bundle`;
  try {
    await (deps.store ?? s3ArtifactStore()).put(artifactObjectKey, bundleBytes);
  } catch (e) {
    // Object storage unreachable/misconfigured (e.g. the S3 endpoint host can't be resolved).
    // Surface a clear, actionable message instead of a generic 500; the raw cause goes to stdout
    // (and the System log via the wrapper records this 503). It's a server/infra fault, not the
    // user's bundle.
    console.error(JSON.stringify({ level: "error", msg: "artifact store put failed", key: artifactObjectKey, err: String(e instanceof Error ? e.message : e) }));
    return Response.json(
      { error: "couldn’t store the bundle — object storage is unavailable. Try again shortly; if it persists, contact an administrator." },
      { status: 503 },
    );
  }
  const artifactSha256 = createHash("sha256").update(bundleBytes).digest("hex");
  await pool.query(
    `insert into scan_reports (subject_type, subject_id, scanner, findings, severity, status)
     values ('artifact', $1, 'pipeline', $2::jsonb, $3, 'scanned')`,
    [artifactObjectKey, JSON.stringify(findings), severity],
  );

  // Duplicate detection: does this exact content already exist somewhere the proposer can see?
  // We surface the match + the platform enforcement mode so the propose form can block (and offer
  // "propose a new version") or warn. The proposals/publish endpoints re-check authoritatively.
  // ADVISORY — must never break a valid upload: if the check itself errors (e.g. the
  // content_sha256 column hasn't been migrated on this DB yet, §8 migration 0034), we log and
  // return "no duplicate" so the upload still succeeds.
  let duplicate: Awaited<ReturnType<typeof findDuplicateSkill>> = null;
  let duplicateEnforcement: "block" | "warn" = "block";
  try {
    duplicate = await findDuplicateSkill(access, { contentSha256 });
    duplicateEnforcement = await getDuplicateEnforcement();
  } catch (e) {
    console.error(JSON.stringify({ level: "warn", msg: "duplicate pre-check failed (non-fatal)", err: String(e) }));
  }

  return Response.json(
    // `artifactFilename` (the original upload's name) rides along so the proposal/version persists
    // it and the detail-page download can serve the bundle back with its original extension (§6/§10).
    // `bundleIcon` + `warnings` (§33) let the propose form preview the effective icon before submit.
    { artifactObjectKey, artifactSha256, contentSha256, artifactFilename: filename ?? null, scan: { severity, findings }, quality: proposalQuality(findings), duplicate, duplicateEnforcement, bundleIcon, warnings: iconWarnings },
    { status: 201 },
  );
}
