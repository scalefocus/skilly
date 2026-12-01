// Direct publish (no review) for trusted Namespace Members in require_review=false
// namespaces. Hosted (uploaded artifact) or pointer (external ref). SKILLY_SPEC.md §4.
import { currentAccess } from "../../../lib/guard";
import { pool } from "../../../lib/db";
import { directPublish, verifySubmissionPayload, resolveReuseSource, applyReuseToPayload, findVisibleTargetSkill, type RevisionPayload, type DirectPublishContentCheck } from "../../../lib/proposals";
import { fetchPointerContentForCheck } from "../../../lib/pointerFetch";
import { getMaxBundleBytes } from "../../../lib/settings";
import { runScanners, PURE_SCANNERS, bundleContentCap, canDirectPublish } from "@skilly/shared";
import { enforceRateLimit } from "../../../lib/ratelimit";
import { findDuplicateSkill, newSkillSlugClash } from "../../../lib/duplicate";
import { verifyPointerSkill } from "../../../lib/pointerVerify";
import { getDuplicateEnforcement } from "../../../lib/settings";
import { aiDraftModelFromToken } from "../../../lib/qualityDraft";
import { withSystemLog } from "../../../lib/apiLog";
import { checkSubmittedVersion, checkNewSkillSlug, refusalResponse } from "../../../lib/submitValidation";

export const dynamic = "force-dynamic";

interface Body {
  namespaceSlug: string;
  semver: string;
  metadata: RevisionPayload["metadata"];
  // hosted
  artifactObjectKey?: string;
  artifactSha256?: string;
  contentSha256?: string;
  artifactFilename?: string | null;
  // pointer (subdir = optional folder inside a multi-skill upstream repo)
  pointer?: { url: string; ref: string; subdir?: string | null };
  /**
   * Keep current files (§8): new-version publishes only — reuse the target skill's latest stable
   * artifact byte-for-byte (server-resolved snapshot; any client-sent artifact/pointer is ignored).
   */
  reuseCurrentFiles?: boolean;
  // Fulfilment link (§26): a direct publish is an immediate acceptance, so it fulfils too.
  originRequestId?: string | null;
  /** §37.4: an override holder confirming a publish over gate-tripping content findings. */
  override?: boolean;
  overrideReason?: string | null;
  /** §44.8: proof the hosted bundle was drafted by the §44 AI task (ignored when it doesn't verify). */
  aiDraftToken?: string | null;
}

export const POST = withSystemLog("/api/publish", async function POST(req: Request) {
  const access = await currentAccess();
  if (!access?.userId) return Response.json({ error: "unauthenticated" }, { status: 401 });
  const limited = enforceRateLimit("publish", access.userId, 30);
  if (limited) return limited;

  const b = (await req.json()) as Body;
  // §78.3: the version is validated on the request alone, before anything is read or written.
  const ver = checkSubmittedVersion(b?.semver);
  if (!ver.ok) return refusalResponse(ver.refusal);
  b.semver = ver.version;
  // §78.4: the slug is trimmed first, so a padded slug addresses the skill it names rather than
  // looking like a new one. Whether it must have the slug shape is decided below, once we know
  // if the caller can see a skill by that name here.
  if (typeof b.metadata?.skillSlug === "string") b.metadata.skillSlug = b.metadata.skillSlug.trim();
  const sentSlug = typeof b.metadata?.skillSlug === "string" ? b.metadata.skillSlug : null;
  const ns = (await pool.query<{ id: string; require_review: boolean }>(`select id, require_review from namespaces where slug = $1`, [b.namespaceSlug])).rows[0];
  // Target skill (new-version publish) — also gates keep-current-files (§8), which only makes
  // sense when re-versioning an existing skill. Resolved AS THE CALLER SEES IT (§8 Target
  // visibility gate, invariant #3): an existing skill they can't see is treated exactly like an
  // absent one, so the request then meets the ordinary new-skill authorization (directPublish's
  // 403 for a non-member) and no status code distinguishes "hidden" from "nonexistent".
  const existing = ns && sentSlug ? await findVisibleTargetSkill(pool, access, ns.id, sentSlug) : null;
  // §78.4: a publish that would CREATE a skill needs a slug of the slug shape. The answer depends
  // only on the request and on skills the caller can see (invariant #3). An existing skill's slug
  // is never checked, so a new version of any skill can still be published.
  if (!existing) {
    const slug = checkNewSkillSlug(b.metadata?.skillSlug);
    if (!slug.ok) return refusalResponse(slug.refusal);
  }
  // Slug match (§8): a NEW skill whose slug a visible active skill already uses — in any namespace —
  // must be a new version of it instead. Always hard (independent of the duplicate setting).
  // Only for a caller who may publish here at all — anyone else gets directPublish's 403, so this
  // can't become a probe for slugs in a namespace they can't publish into.
  if (!existing && b.metadata?.skillSlug) {
    if (ns && canDirectPublish(access, ns.id, ns.require_review)) {
      const clash = await newSkillSlugClash(access, ns.id, b.metadata.skillSlug);
      if (clash) return clash;
    }
  }
  const reuse = !!b.reuseCurrentFiles && !!existing;
  if (b.reuseCurrentFiles && !existing) {
    return Response.json({ error: "keep-current-files applies only when publishing a new version of an existing skill" }, { status: 422 });
  }
  if (!reuse && !b.pointer && !b.artifactObjectKey) {
    return Response.json({ error: "provide an uploaded bundle (hosted) or a pointer { url, ref }" }, { status: 422 });
  }

  let payload: RevisionPayload = {
    metadata: b.metadata,
    artifactObjectKey: reuse ? undefined : b.artifactObjectKey,
    artifactSha256: reuse ? undefined : b.artifactSha256,
    contentSha256: reuse ? undefined : b.contentSha256,
    artifactFilename: reuse ? undefined : b.artifactFilename,
    pointer: reuse ? undefined : b.pointer,
  };
  const payloadErr = await verifySubmissionPayload(pool, access.userId, payload, {
    namespaceSlug: b.namespaceSlug,
    targetSkillId: existing?.id ?? null,
    access,
  });
  if (payloadErr) return Response.json({ error: payloadErr }, { status: 422 });

  // Keep current files (§8): snapshot the latest stable artifact now + enforce the no-op guard.
  // The reused bytes were already verified/scanned when first published, so the pointer
  // verification and duplicate checks below are skipped for reuse.
  if (reuse) {
    const r = await resolveReuseSource(pool, access, existing!.id, payload.metadata);
    if (!r.ok) return Response.json({ error: r.error }, { status: 422 });
    payload = applyReuseToPayload(payload, r.reuse);
  }

  // Pointer publishes: verify the source resolves to a SKILL.md at the pinned ref/folder before
  // publishing — reject a wrong URL/ref/folder here instead of dead-lettering at mirror time (§6).
  if (payload.pointer) {
    const v = await verifyPointerSkill(payload.pointer.url, payload.pointer.ref, payload.pointer.subdir);
    if (!v.ok) return Response.json({ error: v.error }, { status: 422 });
    payload = { ...payload, pointer: { ...payload.pointer, commit: v.commit } }; // §49.3 pin
  }

  // Duplicate detection (§8). A BRAND-NEW skill gets the full identity check; a new VERSION of an
  // existing same-namespace skill gets a content-only check that EXCLUDES that skill (it
  // legitimately reuses its own pointer/identity, but its content must not be byte-identical to a
  // DIFFERENT existing skill). Block mode 409s with the match; warn lets it through.
  // Keep-current-files is EXEMPT: the content is already published under this very skill.
  const dup = reuse
    ? null
    : await findDuplicateSkill(
        access,
        existing
          ? { contentSha256: b.contentSha256, excludeSkillId: existing.id }
          : {
              slug: b.metadata?.skillSlug,
              pointer: b.pointer ? { url: b.pointer.url, subdir: b.pointer.subdir } : null,
              contentSha256: b.contentSha256,
            },
      );
  if (dup && (await getDuplicateEnforcement()) === "block") {
    return Response.json(
      {
        error: `this skill is already in the catalog as ${dup.namespaceSlug}/${dup.skillSlug} — publish a new version of it instead`,
        duplicate: dup,
      },
      { status: 409 },
    );
  }

  // Content check (§37.4). Hosted and Keep-current-files read the artifact's report inside
  // directPublish; a fresh pointer has no report yet, so fetch its pinned contents and scan them
  // now. A fetch failure routes to review (never rejects) — the result decides routing only.
  let contentCheck: DirectPublishContentCheck | undefined;
  if (payload.pointer && !reuse) {
    const fetched = await fetchPointerContentForCheck(
      payload.pointer.url, payload.pointer.ref, payload.pointer.subdir, b.metadata.skillSlug,
      bundleContentCap(await getMaxBundleBytes()),
    );
    contentCheck = fetched.ok
      ? { findings: await runScanners(fetched.entries, PURE_SCANNERS), reportId: null, unreachable: false }
      : { findings: [], reportId: null, unreachable: true };
  }

  const r = await directPublish(pool, {
    access, actorUserId: access.userId, namespaceSlug: b.namespaceSlug, semver: b.semver, payload,
    originRequestId: b.originRequestId, contentCheck,
    override: b.override === true, overrideReason: typeof b.overrideReason === "string" ? b.overrideReason.slice(0, 2000) : null,
    // §44.8: provenance only — an invalid / mismatched token is ignored silently.
    aiDraftModel: aiDraftModelFromToken(b.aiDraftToken, { userId: access.userId, skillId: existing?.id ?? null, artifactKey: payload.artifactObjectKey }),
  });
  if (!r.ok) {
    return Response.json(
      { error: r.error, ...(r.requiresOverride ? { requiresOverride: true, contentRisk: !r.scanPending, severity: r.severity ?? null, findings: r.findings ?? [] } : {}), ...(r.scanPending ? { scanPending: true, scanPendingReason: r.scanPendingReason ?? null } : {}), ...(r.code ? { code: r.code, matches: r.matches ?? [] } : {}) },
      { status: r.status },
    );
  }
  if ("routed" in r) return Response.json({ routed: r.routed, proposalId: r.proposalId, routedReason: r.routedReason }, { status: 202 });
  return Response.json({ skillId: r.skillId, versionId: r.versionId, pending: r.pending ?? false }, { status: 201 });
});
