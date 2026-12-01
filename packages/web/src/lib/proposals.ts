// Proposal service — CRUD + lifecycle transitions + materialize-on-accept.
// Governance rules come from shared/proposal.ts (state machine + actor perms); this layer
// is the DB-backed orchestration. SKILLY_SPEC.md §8.
//
// Artifact handling: the proposer's uploaded bundle is stored ONCE at an immutable object
// key recorded in the proposal revision. Materialize simply references that key in the new
// skill_version — no object-store copy — and the worker's publish sweep synthesizes the
// git repo/tag from it.
import { proposalPrereview } from "./aiPrereview";
import type { PrereviewView } from "@skilly/shared";
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  canPerform,
  channelOf,
  assertStrictlyIncreasing,
  canReviewNamespace,
  canDirectPublish,
  canInitiatePromotion,
  requiresOverride,
  maxSeverity,
  contentRiskFindings,
  contentRiskTripsGate,
  resolveLatest,
  validatePointerUrl,
  validateGitRef,
  validateSubdir,
  isSkillsHubUrl,
  validateSkillsHubRef,
  normalizeHarness,
  isAllowedToolHarness,
  WHAT_CHANGED_MAX_LEN,
  isSkillVisible,
  sharedNamespaceIdsSql,
  TRANSITIONS,
  type EffectiveAccess,
  type ProposalAction,
  type ProposalState,
  type ScanFinding,
  applicablePolicyRules,
  canOverridePolicyScope,
  insertPolicyDismissal,
  latestRevisionNo,
  loadSubjectPolicyVerdict,
  policyGateTrips,
  policyPublishRoute,
  proposalNoVerdictReason,
  proposalPolicyPayload,
  toGateRules,
  toGateVerdict,
  type PolicyTrip,
  type ProposalPolicyPayload,
  scanVerdict, scanVerdictText, type ScanVerdictReason,
  repoLabel,
  AWAITING_DESTINATION,
  actingReviewNamespaceId,
  canActOnProposal,
  canViewProposalAsReviewer,
  canDirectPublishMove,
  skillMovedMessage,
  slugInDestinationMessage,
  slugReservedMessage,
  SKILL_MOVED_CODE,
  SLUG_EXISTS_IN_DESTINATION_CODE,
  SLUG_RESERVED_CODE,
  RETARGETABLE_STATES,
  isNormalVersion,
  isSkillSlug,
  InvalidVersionError,
  INVALID_VERSION_CODE,
  INVALID_VERSION_MESSAGE,
  INVALID_SLUG_CODE,
  INVALID_SLUG_MESSAGE,
} from "@skilly/shared";
import {
  applySkillMove,
  destinationConflict,
  finishSkillMove,
  isSlugReserved,
  loadNamespaceById,
  notifySkillMoved,
  validateDestination,
  type DestinationConflict,
  type NamespaceRef,
  type ReroutedProposal,
} from "./skillMoves";
import { appendAudit } from "./audit";
import { claimOnStartReview, proposalAssignmentView, type AssignmentView, type ReviewTargetView } from "./reviewAssign";
import { nameSql } from "./userLabel";
import { latestArtifactReport, recordAcknowledgement } from "./contentRisk";
import { writeQualityForVersion, proposalQuality, type QualityFindingView } from "./quality";
import { awardAchievement } from "./achievements";
import { categoryListError, upsertCategory } from "./categories";
import { normalizeCategoryNames } from "@skilly/shared";
import { isSingleEmoji } from "@skilly/shared/icon";
import { submissionChoosesIcon } from "@skilly/shared/achievements";
import { s3ArtifactStore, type ArtifactStore } from "./objectStore";
import { autoAddSubmitter, autoAddSubmitterOnNewVersion } from "./maintainers";
import { findDuplicateSkill, findSlugMatches, publicMatch, type DuplicateMatch } from "./duplicate";
import { resolveUserAccessById } from "./access";
import { lockSlugForCreate, slugExistsMessage, SLUG_EXISTS_CODE, type SlugMatch } from "@skilly/shared";
import { syncGrants, validateGrantTargets, GRANT_TARGET_MESSAGES, type GrantVia } from "./grants";
import { fulfilOriginRequest } from "./requests";
import { M } from "./metrics";
import { aiAvailable } from "./ai";
import { listMoveTargets, prepareRetarget, retargetInTx, type MoveTargetView, type RetargetOutcome, type RetargetPrep } from "./proposalRetarget";
import { getProposalsOpen } from "./settings";

export interface ProposalMetadata {
  skillSlug: string;
  title: string;
  description: string;
  /** Zero or more category labels (tag-style; created on the fly). */
  categories?: string[];
  toolHarness: string;
  usageExamples?: string | null;
  /**
   * Per-version "What changed" note (plain text; §8). Required on a new VERSION (proposal / direct
   * publish / reviewer edit of one) and omitted on a skill's FIRST version (new-skill proposals /
   * promotion). Enforced + length-capped + normalized in verifySubmissionPayload; nulled for a
   * first version in materializeVersion.
   */
  whatChanged?: string | null;
  visibility: "org" | "namespace";
  /** Skill icon (§33) — skill-level metadata like title/categories. `iconSha256`/`iconEmoji`
   *  null = explicitly no icon (a reviewer/proposer *remove*); undefined = field not resent
   *  (legacy/MCP caller) and left untouched. `iconSource` records provenance for display. */
  iconSha256?: string | null;
  iconEmoji?: string | null;
  iconSource?: "frontmatter" | "bundle" | "upload" | null;
  /**
   * §42 — the namespaces this restricted skill is SHARED with (grantee namespace ids). Editable on
   * new-skill AND new-version proposals (the one access-surface field a re-version may change),
   * by the proposer and by a reviewer edit; synced add/remove-to-match at accept / direct publish.
   * `undefined` = not resent (legacy/MCP caller — MCP strips it) and leaves the skill's grants
   * untouched; `[]` = explicitly no grants. Cleared to `[]` for an org-visible skill.
   */
  sharedNamespaceIds?: string[];
  /**
   * §70: the namespace a NEW-VERSION proposal moves the skill to. Absent / null = no move (also
   * normalized to null when it names the current owner). Editable by the proposer (submit, revise,
   * resubmit) and by an owner reviewer's edit at the owner stage. Never on a new skill.
   */
  destinationNamespaceId?: string | null;
  /**
   * §70.7: the skill's owner when this revision was written — SERVER-STAMPED by
   * verifySubmissionPayload on every move revision, never trusted from the client. An accept whose
   * revision names a source other than the skill's current owner fails `skill_moved`.
   */
  sourceNamespaceId?: string | null;
}

/**
 * Set a skill's categories to EXACTLY `names`: upsert + link the desired labels, then unlink any
 * that are no longer present. Normalizes (trim/lowercase/de-dupe, cap 12). Used both for a brand-new
 * skill (where the unlink is a no-op) and to re-categorize on a new-version proposal (§8) — the only
 * skill-level metadata a re-version may change.
 */
async function syncCategories(client: PoolClient, skillId: string, names: string[]): Promise<void> {
  const clean = normalizeCategoryNames(names);
  const ids: string[] = [];
  for (const name of clean) {
    // Slug derived once at creation, immutable thereafter (§3/§10) — upsertCategory owns that.
    const id = await upsertCategory(client, name);
    ids.push(id);
    await client.query(
      `insert into skill_categories (skill_id, category_id) values ($1, $2) on conflict do nothing`,
      [skillId, id],
    );
  }
  // Drop links no longer in the desired set (full sync, so a removed category is removed).
  if (ids.length) {
    await client.query(`delete from skill_categories where skill_id = $1 and category_id <> all($2::uuid[])`, [skillId, ids]);
  } else {
    await client.query(`delete from skill_categories where skill_id = $1`, [skillId]);
  }
}

export interface RevisionPayload {
  metadata: ProposalMetadata;
  /** Hosted: immutable object-store key + sha of the uploaded bundle. Absent for pointer. */
  artifactObjectKey?: string;
  artifactSha256?: string;
  /** Hosted: the original uploaded filename (e.g. `my-skill.skill`) — persisted on the version so
   *  the detail-page download serves the bundle back with its original extension (§6/§10). */
  artifactFilename?: string | null;
  /**
   * Hosted: packaging-independent content-set digest (see @skilly/shared contentDigest), computed
   * at upload and persisted on the version for duplicate detection (§8). Absent for pointer —
   * the worker computes it from the mirrored files at mirror time.
   */
  contentSha256?: string;
  /**
   * Pointer: external git source mirrored by the worker on accept. `subdir` (optional) is the
   * folder *inside* the upstream repo where the skill's SKILL.md lives (multi-skill repos);
   * absent/null = repo root. §6.
   */
  pointer?: { url: string; ref: string; subdir?: string | null; /** §49.3: the commit the ref resolved to at verification (null for registry origins). */ commit?: string | null };
  /**
   * Keep current files (§8): this new version reuses, byte-for-byte, the artifact of the target
   * skill's latest stable version — snapshotted at submit time into the artifact fields above.
   * Resolved SERVER-SIDE (resolveReuseSource), never trusted from the client. `external` carries
   * the pointer provenance (origin/ref/subdir) onto the new version row so a pointer reuse keeps
   * its source identity WITHOUT re-mirroring (no pending_mirrors row, no upstream contact).
   */
  reuse?: {
    fromVersionId: string;
    fromSemver: string;
    external?: { url: string; ref: string; subdir?: string | null } | null;
  };
  /** Provenance: set when this version was promoted from another skill's version. */
  promotedFromSkillVersionId?: string | null;
}

export interface CreateProposalInput {
  submittedByUserId: string;
  targetNamespaceId: string;
  targetSkillId?: string | null;
  proposedSemver: string;
  payload: RevisionPayload;
  /** Skill request this proposal was started from (§26) — the explicit fulfilment link. */
  originRequestId?: string | null;
  /** Set when a direct publish was routed to review by the content check (§37.4), by enforced policy
   *  rules (§47.7), or because it moves the skill somewhere the publisher can't publish directly (§70.5). */
  routedReason?: "content_risk" | "policy" | "scan_pending" | "namespace_move" | null;
  /**
   * §70.5: a direct publish routed only by its destination side — the publisher could have published
   * into the owner directly, so their publish counts as the owner's approval and the proposal starts
   * in `awaiting_destination`.
   */
  ownerApprovedBy?: string | null;
  /** The content-risk rules (or policy rule titles) that caused the routing — audit context only. */
  routedRules?: string[];
  /** §44.8: the model that drafted the submitted files (from a verified aiDraftToken), else null. */
  aiDraftModel?: string | null;
  /**
   * §64: the repository import this proposal came from. An imported proposal sends no
   * `proposal.submitted` / `proposal.needs_review` of its own — the import sends one of each for
   * the whole submit (§64.7).
   */
  importId?: string | null;
}

/** The one not-found message for a new-version target the actor can't see OR that doesn't exist (§8). */
export const TARGET_NOT_FOUND = "target skill not found";

/**
 * The target skill of a new-version submission, resolved AS THE ACTOR SEES IT (§8 *Target
 * visibility gate*, invariant #3): `null` when the skill doesn't exist OR isn't visible to them —
 * the two are indistinguishable to the caller by design (same 404 on `POST /api/proposals`; the
 * absent-skill path on `POST /api/publish`).
 */
export async function findVisibleTargetSkill(
  db: Pool | PoolClient,
  access: EffectiveAccess,
  namespaceId: string,
  skillSlug: string,
): Promise<{ id: string; status: "active" | "archived"; slug: string } | null> {
  // A non-string slug can't address a skill (and must never reach the driver as an array/object).
  if (typeof skillSlug !== "string") return null;
  const row = (
    await db.query<{ id: string; slug: string; status: "active" | "archived"; namespace_id: string; visibility: "org" | "namespace"; shared_namespace_ids: string[] }>(
      `select s.id, s.slug, s.status, s.namespace_id, s.visibility, ${sharedNamespaceIdsSql("s")} as shared_namespace_ids
         from skills s where s.namespace_id = $1 and s.slug = $2`,
      [namespaceId, skillSlug],
    )
  ).rows[0];
  if (!row || !isSkillVisible(access, { namespaceId: row.namespace_id, visibility: row.visibility, sharedNamespaceIds: row.shared_namespace_ids })) return null;
  // `slug` is the STORED slug — what a new-version submission's revision carries (§78.4).
  return { id: row.id, status: row.status, slug: row.slug };
}

/**
 * §78.4 — the slug of every revision AFTER the first is the server's, not the request's: the
 * target skill's slug on a new-version proposal, the previous revision's on a new-skill one. This
 * is what makes §8's "slug locked on revise / resubmit / reviewer edit" a server rule. Returns a
 * copy; a payload with no metadata is returned untouched (the caller's own checks reject it).
 */
export async function lockRevisionSlug(
  db: Pool | PoolClient,
  proposal: { id: string; target_skill_id: string | null },
  payload: RevisionPayload,
): Promise<RevisionPayload> {
  if (!payload?.metadata || typeof payload.metadata !== "object") return payload;
  let slug: string | undefined;
  if (proposal.target_skill_id) {
    slug = (await db.query<{ slug: string }>(`select slug from skills where id = $1`, [proposal.target_skill_id])).rows[0]?.slug;
  }
  if (slug === undefined) {
    slug = (await db.query<{ slug: string | null }>(
      `select payload->'metadata'->>'skillSlug' as slug from proposal_revisions where proposal_id = $1 order by revision_no desc limit 1`,
      [proposal.id],
    )).rows[0]?.slug ?? undefined;
  }
  if (slug === undefined || payload.metadata.skillSlug === slug) return payload;
  return { ...payload, metadata: { ...payload.metadata, skillSlug: slug } };
}

/**
 * The target skill by id, or null when it doesn't exist or the actor can't see it (§8 *Target
 * visibility gate*). The backstop inside `verifySubmissionPayload` and `resolveReuseSource`, so
 * the helpers are safe whatever route reaches them.
 */
async function loadVisibleTarget(
  db: Pool | PoolClient,
  access: EffectiveAccess | undefined,
  skillId: string,
): Promise<{ namespace_id: string; ns_slug: string; visibility: "org" | "namespace" } | null> {
  if (!access) return null; // fail closed: no actor, no target
  const row = (
    await db.query<{ namespace_id: string; ns_slug: string; visibility: "org" | "namespace"; shared_namespace_ids: string[] }>(
      `select s.namespace_id, n.slug as ns_slug, s.visibility, ${sharedNamespaceIdsSql("s")} as shared_namespace_ids
         from skills s join namespaces n on n.id = s.namespace_id where s.id = $1`,
      [skillId],
    )
  ).rows[0];
  if (!row || !isSkillVisible(access, { namespaceId: row.namespace_id, visibility: row.visibility, sharedNamespaceIds: row.shared_namespace_ids })) return null;
  return { namespace_id: row.namespace_id, ns_slug: row.ns_slug, visibility: row.visibility };
}

/**
 * Validate a submission payload at the API boundary (proposals + direct publish + reviewer
 * edits/resubmits):
 *  - pointer URL/ref pass the SSRF/transport allowlist (§6),
 *  - a hosted artifact key actually belongs to the caller AND was uploaded+scanned — so a user
 *    can't publish a version pointing at someone else's or an unscanned artifact (#3 integrity),
 *  - tool/harness is NORMALIZED IN PLACE (open vocabulary, §3/§8 — trim/lowercase/kebab) and
 *    validated, so every persistence path stores the canonical form.
 * Returns an error message, or null when the payload is acceptable.
 */
export async function verifySubmissionPayload(
  db: Pool | PoolClient,
  callerUserId: string,
  payload: RevisionPayload,
  opts: {
    /**
     * Skip the artifact-ownership check for THIS key (it was already gated when first
     * submitted). Used by reviewer edits/resubmits that carry the existing revision's
     * artifact forward — a reviewer is not the uploader, so the ownership check would
     * wrongly reject them. A DIFFERENT key still gets the full check.
     */
    preapprovedArtifactKey?: string | null;
    /**
     * Target namespace slug. When provided, enforces that a `namespace`-visibility skill is
     * NOT filed under `global` — global IS the org-wide namespace, so restricting to it is
     * self-contradictory (#7, per-skill visibility). The UI blocks this too; this is the
     * server-side backstop covering both proposals and direct publish.
     */
    namespaceSlug?: string;
    /**
     * Target skill id for new-version proposals / reviewer edits. Enables the legacy tool/harness
     * carve-out (§8): a value UNCHANGED from the target skill's stored `tool_harness` passes even
     * when it's not in the closed list — new-version mode resends the field, and rejecting the
     * untouched stored value would block every re-version of a pre-closed-vocabulary skill.
     */
    targetSkillId?: string | null;
    /**
     * The actor's resolved access. REQUIRED whenever `targetSkillId` is set (§8 *Target visibility
     * gate*, invariant #3): a target the actor can't see — or no access at all — fails closed with
     * `TARGET_NOT_FOUND`, so no caller can validate (and then persist) a payload against a
     * restricted skill the actor isn't allowed to know about.
     */
    access?: EffectiveAccess;
  } = {},
): Promise<string | null> {
  // §8 Target visibility gate — first, before any other work touches the target.
  let target: { namespace_id: string; ns_slug: string; visibility: "org" | "namespace" } | null = null;
  if (opts.targetSkillId) {
    target = await loadVisibleTarget(db, opts.access, opts.targetSkillId);
    if (!target) return TARGET_NOT_FOUND;
  }
  // §70.2 the move destination: only a new version may move a skill. Normalized IN PLACE — null for
  // no move (absent, blank, or the current owner) — and, for a move, the source is SERVER-STAMPED
  // with the skill's current owner (the `skill_moved` check at accept, §70.7).
  let moveDestinationId: string | null = null;
  if (payload.metadata) {
    if (target) {
      const v = await validateDestination(db, {
        destinationNamespaceId: payload.metadata.destinationNamespaceId,
        ownerNamespaceId: target.namespace_id,
        ownerNamespaceSlug: target.ns_slug,
      });
      if (!v.ok) return v.error;
      moveDestinationId = v.destination?.id ?? null;
      payload.metadata.destinationNamespaceId = moveDestinationId;
      if (moveDestinationId) payload.metadata.sourceNamespaceId = target.namespace_id;
      else delete payload.metadata.sourceNamespaceId;
    } else {
      delete payload.metadata.destinationNamespaceId;
      delete payload.metadata.sourceNamespaceId;
    }
  }
  if (
    opts.namespaceSlug !== undefined &&
    payload.metadata?.visibility === "namespace" &&
    opts.namespaceSlug.trim().toLowerCase() === "global"
  ) {
    return "a skill restricted to a namespace can’t live in the global namespace — choose a specific namespace, or set visibility to org-wide";
  }
  // Categories (§10 *Category slugs*): every name must yield a real, non-reserved slug that no
  // differently-named category already owns — checked HERE, at submit, so the proposer sees the
  // message rather than the reviewer at accept. Same rule on every path (proposal, revise,
  // resubmit, reviewer edit, direct publish); the MCP tools run the identical shared check.
  if (payload.metadata?.categories) {
    const catErr = await categoryListError(db, payload.metadata.categories);
    if (catErr) return catErr;
  }
  // §42 shared namespaces: validated + normalized against the skill that will hold them — the
  // TARGET skill on a new version (its owner + its current, frozen visibility), else the payload's
  // own visibility and target namespace. An org skill has no grants, so the list is cleared.
  if (payload.metadata?.sharedNamespaceIds !== undefined) {
    const raw = payload.metadata.sharedNamespaceIds;
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) return "sharedNamespaceIds must be a list of namespace ids";
    let owner: string | null = null;
    let visibility: "org" | "namespace" = payload.metadata.visibility;
    if (target) {
      // §70.2: a move's grants are validated against the NEW owner — the old one may be a grantee.
      owner = moveDestinationId ?? target.namespace_id;
      visibility = target.visibility;
    } else if (opts.namespaceSlug !== undefined) {
      owner = (await db.query<{ id: string }>(`select id from namespaces where slug = $1`, [opts.namespaceSlug.trim().toLowerCase()])).rows[0]?.id ?? null;
    }
    if (visibility === "org") {
      payload.metadata.sharedNamespaceIds = [];
    } else {
      const v = await validateGrantTargets(db, owner, raw);
      if (!v.ok) return GRANT_TARGET_MESSAGES[v.error];
      payload.metadata.sharedNamespaceIds = [...v.ids].sort();
    }
  }
  // Free-form tags were removed (§10). A stale client may still send `tags`; it is ignored
  // silently (never a 400) and stripped so it is not persisted into the revision payload.
  if (payload.metadata && "tags" in (payload.metadata as unknown as Record<string, unknown>)) {
    delete (payload.metadata as unknown as Record<string, unknown>).tags;
  }
  if (payload.metadata?.toolHarness != null) {
    // Closed vocabulary (§8): the picker submits a slug; normalize defensively, then require it to
    // be `generic` or a known agent — EXCEPT a grandfathered legacy value carried forward verbatim
    // on the target skill (see opts.targetSkillId above), which passes unchanged.
    payload.metadata.toolHarness = normalizeHarness(payload.metadata.toolHarness);
    if (!isAllowedToolHarness(payload.metadata.toolHarness)) {
      const unchangedLegacy = opts.targetSkillId
        ? (await db.query(`select 1 from skills where id = $1 and tool_harness = $2`, [opts.targetSkillId, payload.metadata.toolHarness])).rowCount
        : 0;
      if (!unchangedLegacy) return "choose a tool/harness from the list";
    }
  }
  // "What changed" note (§8): plain text, normalized (trim → null when empty), length-capped
  // whenever present, and REQUIRED on a new VERSION — signalled by opts.targetSkillId (a
  // new-version proposal, a direct publish over an existing skill, or a reviewer edit/resubmit of
  // one). A skill's FIRST version (new-skill / promotion) carries no note (targetSkillId null) and
  // materializeVersion nulls it regardless. Server-side backstop for the UI's own rules.
  if (payload.metadata) {
    const raw = payload.metadata.whatChanged;
    if (raw != null) {
      const trimmed = String(raw).trim();
      payload.metadata.whatChanged = trimmed || null;
      if (trimmed.length > WHAT_CHANGED_MAX_LEN) {
        return `“What changed” is too long (${trimmed.length}/${WHAT_CHANGED_MAX_LEN} characters) — trim it`;
      }
    }
    if (opts.targetSkillId && !payload.metadata.whatChanged) {
      return "describe what changed in this version — the “What changed” note is required";
    }
  }
  // Icon (§33): a referenced image must have been uploaded by the caller (via /api/icons or
  // auto-extracted from THEIR OWN bundle upload, both created_by = caller) — OR be the target
  // skill's current icon (carry-forward, e.g. an unchanged re-version / reviewer echo), mirroring
  // the artifact-ownership check above. An emoji, if present, must be exactly one grapheme.
  if (payload.metadata?.iconSha256) {
    const owned = (await db.query(
      `select 1 from skill_icons where sha256 = $1 and (created_by = $2 or exists (
         select 1 from skills where id = $3 and icon_sha256 = $1))`,
      [payload.metadata.iconSha256, callerUserId, opts.targetSkillId ?? null],
    )).rowCount;
    if (!owned) return "icon does not belong to you — upload it via /api/icons first";
  }
  if (payload.metadata?.iconEmoji != null && !isSingleEmoji(payload.metadata.iconEmoji)) {
    return "icon must be a single emoji";
  }
  if (payload.pointer) {
    const urlErr = validatePointerUrl(payload.pointer.url);
    if (urlErr) return urlErr;
    const refErr = validateGitRef(payload.pointer.ref);
    if (refErr) return refErr;
    if (isSkillsHubUrl(payload.pointer.url)) {
      // A branch-like ref would 404 on the registry's version endpoint and dead-letter the
      // mirror after all attempts — reject it here instead (§6/§8).
      const hubRefErr = validateSkillsHubRef(payload.pointer.ref);
      if (hubRefErr) return hubRefErr;
    }
    const subdir = payload.pointer.subdir?.trim();
    if (subdir) {
      const subErr = validateSubdir(subdir);
      if (subErr) return subErr;
    }
  }
  if (payload.artifactObjectKey && payload.artifactObjectKey !== opts.preapprovedArtifactKey) {
    if (!payload.artifactObjectKey.startsWith(`uploads/${callerUserId}/`)) {
      return "artifact does not belong to you — upload it via /api/uploads first";
    }
    const { rowCount } = await db.query(
      `select 1 from scan_reports where subject_type = 'artifact' and subject_id = $1`,
      [payload.artifactObjectKey],
    );
    if (!rowCount) return "artifact was not uploaded/scanned — upload it via /api/uploads first";
  }
  return null;
}

/** Trimmed, de-duped, sorted copy of a string list — for order-insensitive set comparison. */
function normSet(xs: readonly string[] | null | undefined, lower = false): string[] {
  return [...new Set((xs ?? []).map((x) => (lower ? x.trim().toLowerCase() : x.trim())).filter(Boolean))].sort();
}
const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * §8 no-op guard for "Keep current files": with reused files, at least one field must actually
 * differ from the skill's current state (title, description, categories, tool/harness) or
 * the reused version's usage — a bare semver bump is not a version. Returns the rejection
 * message, or null when something genuinely changes. `meta.toolHarness` is expected normalized
 * (verifySubmissionPayload runs first on every path).
 */
async function reuseNoopError(
  db: Pool | PoolClient,
  skillId: string,
  meta: ProposalMetadata,
  reusedUsage: string | null,
): Promise<string | null> {
  const { rows } = await db.query<{
    title: string; description: string; tool_harness: string; categories: string[] | null;
    icon_sha256: string | null; icon_emoji: string | null; shared_namespace_ids: string[]; namespace_id: string;
  }>(
    `select s.title, s.description, s.tool_harness, s.icon_sha256, s.icon_emoji, s.namespace_id,
            coalesce((select array_agg(c.name) from skill_categories sc
                        join categories c on c.id = sc.category_id
                       where sc.skill_id = s.id), '{}') as categories,
            coalesce((select array_agg(g.namespace_id::text) from skill_namespace_grants g where g.skill_id = s.id), '{}') as shared_namespace_ids
       from skills s where s.id = $1`,
    [skillId],
  );
  const cur = rows[0];
  if (!cur) return "target skill not found";
  const changed =
    (meta.title ?? "").trim() !== cur.title.trim() ||
    (meta.description ?? "").trim() !== cur.description.trim() ||
    (meta.toolHarness ?? "").trim() !== cur.tool_harness ||
    !sameSet(normSet(meta.categories, true), normSet(cur.categories, true)) ||
    ((meta.usageExamples ?? "").trim() || null) !== ((reusedUsage ?? "").trim() || null) ||
    (meta.iconSha256 !== undefined && (meta.iconSha256 ?? null) !== cur.icon_sha256) ||
    (meta.iconEmoji !== undefined && (meta.iconEmoji ?? null) !== cur.icon_emoji) ||
    // §42: a changed shared-namespaces list is a real change ("also share with team-b").
    (meta.sharedNamespaceIds !== undefined && !sameSet(normSet(meta.sharedNamespaceIds), normSet(cur.shared_namespace_ids))) ||
    // §70.2: moving the skill to another namespace is a real change on its own.
    (!!meta.destinationNamespaceId && meta.destinationNamespaceId !== cur.namespace_id);
  return changed
    ? null
    : "nothing changed — edit at least one field (title, description, categories, tool/harness, usage, shared namespaces or namespace), or provide a new source";
}

/** The server-resolved "Keep current files" snapshot (§8). */
export interface ReuseSource {
  fromVersionId: string;
  fromSemver: string;
  artifactObjectKey: string;
  artifactSha256: string | null;
  contentSha256: string | null;
  artifactFilename: string | null;
  /** The reused version's usage — the baseline the no-op guard compares against. */
  usageExamples: string | null;
  /** Pointer provenance re-pinned onto the new version row; null for hosted skills. */
  external: { url: string; ref: string; subdir: string | null } | null;
}

/**
 * Resolve the "Keep current files" source (§8): the target skill's LATEST STABLE active version —
 * the exact bytes an unpinned "latest" install serves — snapshotted NOW (submit time), so the
 * reviewer approves exactly what they inspected even if other versions land mid-review. When
 * `metadata` is provided, also enforces the no-op guard (at least one field must differ).
 * Fails when there is no stable active version, or its artifact isn't in storage yet
 * (a pointer whose mirror is still pending) — and, FIRST, when the actor can't see the target
 * (§8 *Target visibility gate*, invariant #3): the snapshot is what would hand a restricted
 * skill's bytes to an outsider's proposal, so the helper refuses it itself, whatever the route.
 */
export async function resolveReuseSource(
  db: Pool | PoolClient,
  access: EffectiveAccess,
  skillId: string,
  metadata?: ProposalMetadata,
): Promise<{ ok: true; reuse: ReuseSource } | { ok: false; error: string }> {
  if (!(await loadVisibleTarget(db, access, skillId))) return { ok: false, error: TARGET_NOT_FOUND };
  const { rows } = await db.query<{
    id: string; semver: string; artifact_object_key: string | null; artifact_sha256: string | null;
    content_sha256: string | null; artifact_filename: string | null; usage_examples: string | null;
    external_origin_url: string | null; external_ref: string | null; external_subdir: string | null;
  }>(
    `select id, semver, artifact_object_key, artifact_sha256, content_sha256, artifact_filename,
            usage_examples, external_origin_url, external_ref, external_subdir
       from skill_versions where skill_id = $1 and status = 'active'`,
    [skillId],
  );
  const latest = resolveLatest(rows.map((r) => r.semver));
  if (!latest) {
    return { ok: false, error: "this skill has no published stable version to reuse — attach a bundle or provide a source" };
  }
  const v = rows.find((r) => r.semver === latest)!;
  if (!v.artifact_object_key) {
    return { ok: false, error: `v${latest}'s files aren't in storage yet (mirror pending) — try again shortly, or provide a source` };
  }
  if (metadata) {
    const noop = await reuseNoopError(db, skillId, metadata, v.usage_examples);
    if (noop) return { ok: false, error: noop };
  }
  return {
    ok: true,
    reuse: {
      fromVersionId: v.id,
      fromSemver: v.semver,
      artifactObjectKey: v.artifact_object_key,
      artifactSha256: v.artifact_sha256,
      contentSha256: v.content_sha256,
      artifactFilename: v.artifact_filename,
      usageExamples: v.usage_examples,
      external: v.external_origin_url && v.external_ref
        ? { url: v.external_origin_url, ref: v.external_ref, subdir: v.external_subdir }
        : null,
    },
  };
}

/**
 * Apply a resolved reuse snapshot to a revision payload: pin the reused artifact fields, record
 * the reuse marker, and drop any client-sent pointer (the server is the only source of truth for
 * reused bytes). Shared by submit, direct publish, and resubmit.
 */
export function applyReuseToPayload(payload: RevisionPayload, reuse: ReuseSource): RevisionPayload {
  return {
    ...payload,
    artifactObjectKey: reuse.artifactObjectKey,
    artifactSha256: reuse.artifactSha256 ?? undefined,
    contentSha256: reuse.contentSha256 ?? undefined,
    artifactFilename: reuse.artifactFilename,
    pointer: undefined,
    reuse: { fromVersionId: reuse.fromVersionId, fromSemver: reuse.fromSemver, external: reuse.external },
  };
}

/**
 * Notify on proposal creation: the submitter gets a confirmation, and every reviewer of the
 * target namespace (platform admins anywhere + that namespace's admins + the bootstrap admin
 * group) gets an actionable "needs review" — excluding the submitter so nobody is asked to
 * review their own submission. SKILLY_SPEC.md §12.
 */
async function notifyProposalCreated(
  client: PoolClient,
  input: { proposalId: string; namespaceId: string; submitterId: string; skillSlug: string; semver: string },
): Promise<void> {
  const base = { proposalId: input.proposalId, skillSlug: input.skillSlug, semver: input.semver };

  // Submitter confirmation (so the author always gets feedback their proposal landed).
  await client.query(
    `insert into notifications (user_id, type, payload) values ($1, 'proposal.submitted', $2::jsonb)`,
    [input.submitterId, JSON.stringify(base)],
  );

  // Reviewers (deduped via UNION); bootstrap admin group included when configured.
  await notifyReviewersNeedsReview(client, { ...input, ...base });
}

/**
 * Fan out a notification to every reviewer of a namespace — platform admins anywhere + that
 * namespace's admins + the bootstrap admin group — excluding the submitter. `type` defaults to
 * "needs review": used on first submission AND on proposer resubmit (so a resubmitted proposal
 * doesn't silently re-enter the queue); a proposer mid-review `revise` fans out as
 * `proposal.revise` so edits are always visible to reviewers. SKILLY_SPEC.md §8/§12.
 */
async function notifyReviewersNeedsReview(
  client: PoolClient,
  input: { proposalId: string; namespaceId: string; submitterId: string; skillSlug: string; semver: string; assigneeId?: string | null },
  type: "proposal.needs_review" | "proposal.revise" = "proposal.needs_review",
): Promise<void> {
  // §65.1 decision 6: an ASSIGNED proposal's review-queue pings go to its assignee alone.
  if (input.assigneeId) {
    if (input.assigneeId === input.submitterId) return;
    await client.query(
      `insert into notifications (user_id, type, payload)
       select u.id, $2, $3::jsonb from users u where u.id = $1 and u.status = 'active' and u.erased_at is null`,
      [input.assigneeId, type, JSON.stringify({ proposalId: input.proposalId, skillSlug: input.skillSlug, semver: input.semver })],
    );
    return;
  }
  await notifyNamespaceReviewers(client, {
    namespaceId: input.namespaceId,
    submitterId: input.submitterId,
    type,
    payload: { proposalId: input.proposalId, skillSlug: input.skillSlug, semver: input.semver },
  });
}

/**
 * The reviewer fan-out behind every review-queue notification: platform admins anywhere + the
 * namespace's admins + the bootstrap admin group, minus the submitter. Also the audience of a
 * repository import's one `proposal.import_needs_review` (§64.7).
 */
export async function notifyNamespaceReviewers(
  client: PoolClient,
  input: { namespaceId: string; submitterId: string; type: string; payload: Record<string, unknown>; excludeUserIds?: readonly string[] },
): Promise<void> {
  const bootstrap = process.env.SKILLY_BOOTSTRAP_ADMIN_GROUP?.trim() || null;
  await client.query(
    `with reviewers as (
       select distinct u.id
         from role_mappings rm
         join group_memberships gm on gm.group_id = rm.group_id
         join users u on u.id = gm.user_id
        where u.status = 'active'
          and (rm.role = 'platform_admin' or (rm.role = 'namespace_admin' and rm.namespace_id = $1))
       union
       select u.id
         from groups g
         join group_memberships gm on gm.group_id = g.id
         join users u on u.id = gm.user_id
        where u.status = 'active' and $4::text is not null and g.entra_object_id = $4
     )
     insert into notifications (user_id, type, payload)
     select id, $5, $2::jsonb from reviewers where id <> $3 and not (id = any($6::uuid[]))`,
    [input.namespaceId, JSON.stringify(input.payload), input.submitterId, bootstrap, input.type, [...(input.excludeUserIds ?? [])]],
  );
}

/**
 * §70.7 step 6: the new owner's reviewers learn about each re-routed proposal that waits on
 * reviewers (a `changes_requested` one waits on its proposer; an `awaiting_destination` one on its
 * destination, which was already asked).
 */
async function notifyRerouted(client: PoolClient, newOwnerNamespaceId: string, rerouted: readonly ReroutedProposal[], skillSlug: string): Promise<void> {
  for (const r of rerouted) {
    if (r.state !== "proposed" && r.state !== "under_review") continue;
    await notifyNamespaceReviewers(client, {
      namespaceId: newOwnerNamespaceId,
      submitterId: r.submittedBy,
      type: "proposal.needs_review",
      payload: { proposalId: r.id, skillSlug, semver: r.semver },
    });
  }
}

/**
 * §31.12 Glow Up: does this submission set an icon the submitter chose — one that differs from the
 * target skill's current icon (any, for a new skill)? A bundle-borne icon is in the payload too.
 */
async function choosesIcon(db: PoolClient, meta: ProposalMetadata, targetSkillId: string | null): Promise<boolean> {
  if (!targetSkillId) return submissionChoosesIcon(meta, null);
  const { rows } = await db.query<{ icon_sha256: string | null; icon_emoji: string | null }>(
    `select icon_sha256, icon_emoji from skills where id = $1`,
    [targetSkillId],
  );
  const cur = rows[0];
  return submissionChoosesIcon(meta, cur ? { iconSha256: cur.icon_sha256, iconEmoji: cur.icon_emoji } : null);
}

export async function createProposal(pool: Pool, input: CreateProposalInput): Promise<{ id: string }> {
  // §78.3 guard: every route validates first; this is what makes a path that forgot fail closed.
  if (!isNormalVersion(input.proposedSemver)) throw new InvalidVersionError();
  const client = await pool.connect();
  try {
    await client.query("begin");
    // §78.4: a NEW VERSION's first revision carries the target skill's stored slug, whatever the
    // caller sent — the rule later revisions follow too (lockRevisionSlug). Done here, at the one
    // place every proposal is created, so routed publishes and promotions follow it as well.
    if (input.targetSkillId && input.payload?.metadata) {
      const slug = (await client.query<{ slug: string }>(`select slug from skills where id = $1`, [input.targetSkillId])).rows[0]?.slug;
      if (slug !== undefined && input.payload.metadata.skillSlug !== slug) {
        input = { ...input, payload: { ...input.payload, metadata: { ...input.payload.metadata, skillSlug: slug } } };
      }
    }
    // §70: a new version may move the skill; the column mirrors the revision. A routed direct
    // publish whose publisher stands for the owner starts at the destination stage (§70.5).
    const destinationId = (input.targetSkillId && input.payload.metadata.destinationNamespaceId) || null;
    const startsAtDestination = !!destinationId && !!input.ownerApprovedBy;
    const { rows } = await client.query<{ id: string }>(
      // origin_request_id: set when the proposal was started from a skill request's "Propose a
      // skill" button (§26) — the explicit fulfilment link, advisory until acceptance.
      `insert into proposals (target_namespace_id, target_skill_id, proposed_semver, state, submitted_by, origin_request_id, routed_reason, ai_draft_model, import_id,
                              destination_namespace_id, owner_accepted_by, owner_accepted_at, owner_accepted_revision)
       values ($1,$2,$3,$9::proposal_state,$4,$5,$6,$7,$8,$10,$11,case when $11::uuid is null then null else now() end,case when $11::uuid is null then null else 1 end) returning id`,
      [
        input.targetNamespaceId, input.targetSkillId ?? null, input.proposedSemver, input.submittedByUserId, input.originRequestId ?? null,
        input.routedReason ?? null, input.aiDraftModel ?? null, input.importId ?? null,
        startsAtDestination ? AWAITING_DESTINATION : "proposed",
        destinationId, startsAtDestination ? input.ownerApprovedBy : null,
      ],
    );
    const proposalId = rows[0]!.id;
    await client.query(
      `insert into proposal_revisions (proposal_id, revision_no, payload, author, note)
       values ($1, 1, $2::jsonb, $3, 'initial submission')`,
      [proposalId, JSON.stringify(input.payload), input.submittedByUserId],
    );
    await appendAudit(client, {
      actorUserId: input.submittedByUserId,
      action: "proposal.created",
      targetType: "proposal",
      targetId: proposalId,
      namespaceId: input.targetNamespaceId,
      after: { state: "proposed", semver: input.proposedSemver, ...(input.aiDraftModel ? { aiDraftModel: input.aiDraftModel } : {}), ...(input.importId ? { importId: input.importId } : {}) },
    });
    if (input.routedReason) {
      // §37.4: a direct publish the content check sent to review instead of publishing.
      await appendAudit(client, {
        actorUserId: input.submittedByUserId,
        action: "proposal.routed_to_review",
        targetType: "proposal",
        targetId: proposalId,
        namespaceId: input.targetNamespaceId,
        after: { reason: input.routedReason, rules: input.routedRules ?? [], semver: input.proposedSemver, skill: input.payload.metadata.skillSlug },
      });
    }
    if (startsAtDestination) {
      await appendAudit(client, {
        actorUserId: input.ownerApprovedBy!,
        action: "proposal.owner_accepted",
        targetType: "proposal",
        targetId: proposalId,
        namespaceId: input.targetNamespaceId,
        after: { revisionNo: 1, destinationNamespaceId: destinationId, via: "direct_publish" },
      });
    }
    // §64.7: an imported proposal is announced once per import, not one by one.
    if (!input.importId) {
      await notifyProposalCreated(client, {
        proposalId,
        // §70.5: at the destination stage the destination's reviewers are the ones asked.
        namespaceId: startsAtDestination ? destinationId! : input.targetNamespaceId,
        submitterId: input.submittedByUserId,
        skillSlug: input.payload.metadata.skillSlug,
        semver: input.proposedSemver,
      });
    }
    // §31: Homegrown / Finger Pointer by the initial revision's artifact shape (the same rule the
    // migration-0071 backfill uses: a pointer source or a pointer Keep-current-files reuse).
    const proposedPointer = !!input.payload.pointer || !!input.payload.reuse?.external;
    await awardAchievement(client, input.submittedByUserId, proposedPointer ? "first_pointer_proposal" : "first_hosted_proposal");
    // §31.11 Encore: a new version of an existing skill — but not a global (re-)promotion, which
    // targets the existing global copy yet proposes no new content.
    if (input.targetSkillId && !input.payload.promotedFromSkillVersionId) {
      await awardAchievement(client, input.submittedByUserId, "first_version_proposal", { noHabits: true });
    }
    // §31.12 Glow Up: the submission sets an icon the proposer chose (a promotion only copies one).
    if (!input.payload.promotedFromSkillVersionId && (await choosesIcon(client, input.payload.metadata, input.targetSkillId ?? null))) {
      await awardAchievement(client, input.submittedByUserId, "first_icon", { noHabits: true });
    }
    await client.query("commit");
    M.proposalsCreated.inc();
    return { id: proposalId };
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

interface ProposalRow {
  id: string;
  target_namespace_id: string;
  target_skill_id: string | null;
  proposed_semver: string;
  state: ProposalState;
  submitted_by: string;
  origin_request_id: string | null;
  /** §65: the advisory assignee, or null. */
  assignee_id: string | null;
  /** §70: the move destination of the current revision, or null. */
  destination_namespace_id: string | null;
  /** §70.3: the owner-stage approval of a move, or null. */
  owner_accepted_by: string | null;
}

async function loadProposal(db: Pool | PoolClient, id: string, opts: { forUpdate?: boolean } = {}): Promise<ProposalRow | null> {
  const { rows } = await db.query<ProposalRow>(
    `select id, target_namespace_id, target_skill_id, proposed_semver, state, submitted_by, origin_request_id, assignee_id,
            destination_namespace_id, owner_accepted_by
       from proposals where id = $1${opts.forUpdate ? " for update" : ""}`,
    [id],
  );
  return rows[0] ?? null;
}

/**
 * §70.7 step 1: a move revision names the owner it was written against; an accept is refused when
 * the skill has moved since (a racing move). Returns the refusal, or null when the source holds.
 */
async function skillMovedError(db: PoolClient, skillId: string, payload: RevisionPayload): Promise<string | null> {
  const dest = payload.metadata?.destinationNamespaceId;
  if (!dest) return null;
  const { rows } = await db.query<{ namespace_id: string; ns_slug: string; slug: string; src_slug: string | null }>(
    `select s.namespace_id, n.slug as ns_slug, s.slug, (select slug from namespaces where id = $2::uuid) as src_slug
       from skills s join namespaces n on n.id = s.namespace_id where s.id = $1`,
    [skillId, payload.metadata.sourceNamespaceId ?? null],
  );
  const s = rows[0];
  if (!s) return TARGET_NOT_FOUND;
  if (payload.metadata.sourceNamespaceId === s.namespace_id && dest !== s.namespace_id) return null;
  return skillMovedMessage(s.ns_slug, s.slug, s.src_slug);
}

/** The 409 text for a destination conflict, named only when the reader can see it (§70.2/§70.3). */
function destinationConflictMessage(destinationSlug: string, slug: string, c: DestinationConflict): string {
  if (c.kind === "alias") return slugInDestinationMessage(destinationSlug, slug, null, true);
  return slugInDestinationMessage(destinationSlug, slug, c.visible ? { name: `${c.namespaceSlug}/${c.slug}` } : null);
}

async function latestPayload(db: Pool | PoolClient, proposalId: string): Promise<RevisionPayload> {
  const { rows } = await db.query<{ payload: RevisionPayload }>(
    `select payload from proposal_revisions where proposal_id = $1 order by revision_no desc limit 1`,
    [proposalId],
  );
  if (!rows[0]) throw new Error("proposal has no revisions");
  return rows[0].payload;
}

export interface ActionInput {
  proposalId: string;
  action: ProposalAction;
  actorUserId: string;
  access: EffectiveAccess;
  /** decision reason (reject) or change request note */
  note?: string | null;
  /** new revision payload (resubmit, proposer mid-review revise, or reviewer edit before accept) */
  newPayload?: RevisionPayload;
  /** updated proposed semver (proposer resubmit only — §8; a revise never changes it); validated strictly-increasing at accept. */
  newSemver?: string | null;
  /**
   * Revision-pinned accept (§8 anti-swap): the revision number the reviewer inspected. REQUIRED
   * on accept; if the proposal has since gained a newer revision (a proposer `revise` landed
   * mid-review), the accept fails with 409 and the reviewer re-reviews the current revision.
   */
  expectedRevisionNo?: number | null;
  /** explicit reviewer override required to accept over high/critical scan findings (§9) */
  override?: boolean;
  overrideReason?: string | null;
  /**
   * §74.3 Move & accept: on `accept` of a NEW-SKILL proposal, move it to this namespace first, in
   * the same transaction, and accept it there. The caller must review both namespaces; any
   * refusal leaves the proposal unmoved.
   */
  targetNamespaceId?: string | null;
}

export type ActionResult =
  | { ok: true; state: ProposalState; materializedVersionId?: string }
  | {
      ok: false; status: number; error: string; requiresOverride?: boolean; severity?: string; policy?: { tripped: PolicyGateTripView[] };
      /** §49.2: the scan verdict is not complete — the reviewer may override explicitly (reason required). */
      scanPending?: boolean; scanPendingReason?: ScanVerdictReason;
      /** §8 slug match: accept found a same-slug skill the PROPOSER can now see. §70: a move found
       *  the slug taken at the destination, the skill moved since, or the new slug reserved. */
      code?: typeof SLUG_EXISTS_CODE | typeof SLUG_EXISTS_IN_DESTINATION_CODE | typeof SKILL_MOVED_CODE | typeof SLUG_RESERVED_CODE | string;
      matches?: Omit<SlugMatch, "skillId">[];
    };

/** One tripped policy rule as the accept gate reports it (§47.11). */
export interface PolicyGateTripView extends PolicyTrip {
  canOverride: boolean;
}

/**
 * The §47.7 policy gate for a proposal's latest revision: the trips (enforced rules violated, or
 * without a current verdict from its §46 run) and the actor's override authority over each one.
 */
export async function evaluateProposalPolicyGate(
  db: Pool | PoolClient,
  proposal: { id: string; namespaceId: string },
  access: EffectiveAccess,
): Promise<{ trips: PolicyGateTripView[]; revisionOf: Map<string, string> }> {
  const rules = await applicablePolicyRules(db, proposal.namespaceId);
  if (!rules.some((r) => r.state === "enforced")) return { trips: [], revisionOf: new Map() };
  const revision = await latestRevisionNo(db, proposal.id);
  const verdict = revision === null ? null : await loadSubjectPolicyVerdict(db, { kind: "proposal", proposalId: proposal.id, revision });
  const noVerdict = verdict ? "pending" : await proposalNoVerdictReason(db, proposal.id, await aiAvailable());
  const actor = { platformAdmin: access.isPlatformAdmin, namespaceAdmin: access.namespaceRoles.get(proposal.namespaceId) === "namespace_admin" };
  const trips = policyGateTrips(toGateRules(rules), toGateVerdict(verdict), { noVerdict }).map((t) => ({
    ...t,
    canOverride: canOverridePolicyScope(t.scope, actor),
  }));
  return { trips, revisionOf: new Map(rules.map((r) => [r.id, r.revisionId])) };
}

/** The §47.9 Policy block for one viewer (null when no rule applies at all). */
async function proposalPolicyView(
  pool: Pool,
  proposal: { id: string; namespaceId: string },
  access: EffectiveAccess,
  isReviewer: boolean,
): Promise<(ProposalPolicyPayload & { trips: PolicyGateTripView[]; canRecheck: boolean }) | null> {
  const block = await proposalPolicyPayload(pool, proposal, { includeShadow: isReviewer, aiOn: await aiAvailable() });
  if (block.status === "none" && block.trips.length === 0) return null;
  const actor = { platformAdmin: access.isPlatformAdmin, namespaceAdmin: access.namespaceRoles.get(proposal.namespaceId) === "namespace_admin" };
  return {
    ...block,
    trips: block.trips.map((t) => ({ ...t, canOverride: canOverridePolicyScope(t.scope, actor) })),
    // Re-check is the §46 re-run (reviewers); the section offers it only when a re-run can start.
    canRecheck: isReviewer && block.status !== "pending" && block.status !== "off" && block.status !== "unavailable",
  };
}

/**
 * The latest revision's scan report, for the override gate. Hosted (and Keep-current-files reuse):
 * the artifact-keyed report. Pointer: the worker's proposal-keyed pre-scan report (§37.4) — before
 * §37 the gate ignored it, so a pointer proposal's high findings never needed an audited override.
 * A pending or unreachable pre-scan has nothing to gate on (unchanged).
 */
async function loadGateScan(
  db: PoolClient,
  proposalId: string,
): Promise<{ id: string; severity: string | null; status: string; findings: ScanFinding[] } | null> {
  const { rows: rev } = await db.query<{ payload: RevisionPayload }>(
    `select payload from proposal_revisions where proposal_id = $1 order by revision_no desc limit 1`,
    [proposalId],
  );
  const payload = rev[0]?.payload;
  const key = payload?.artifactObjectKey;
  // §49.2: the LATEST report whatever its status — `unreachable` / `source_changed` pre-scans must reach
  // the gate (they read as a missing verdict), not be filtered out as if nothing had happened.
  const { rows } = key
    ? await db.query<{ id: string; severity: string | null; status: string; findings: ScanFinding[] | null }>(
        `select id, severity, status, findings from scan_reports where subject_type = 'artifact' and subject_id = $1 order by created_at desc limit 1`,
        [key],
      )
    : payload?.pointer
      ? await db.query<{ id: string; severity: string | null; status: string; findings: ScanFinding[] | null }>(
          `select id, severity, status, findings from scan_reports
            where subject_type = 'proposal' and subject_id = $1
            order by created_at desc limit 1`,
          [proposalId],
        )
      : { rows: [] };
  const r = rows[0];
  return r ? { id: r.id, severity: r.severity, status: r.status, findings: Array.isArray(r.findings) ? r.findings : [] } : null;
}

/** §49.2: whether this tier requires an AV engine result before a verdict counts as complete. */
export function avRequired(): boolean {
  return Boolean(process.env.CLAMAV_HOST);
}

/** Field-wise pointer equality (url/ref/subdir), null-tolerant. */
function samePointer(
  a: { url: string; ref: string; subdir?: string | null } | null | undefined,
  b: { url: string; ref: string; subdir?: string | null } | null | undefined,
): boolean {
  if (!a || !b) return !a && !b;
  return a.url === b.url && a.ref === b.ref && (a.subdir ?? null) === (b.subdir ?? null);
}

/**
 * §8 revise no-op guard: true when the new payload changes NOTHING vs the previous revision —
 * no metadata field, no files (artifact / pointer / reuse snapshot). Unlike the reuse guard
 * (which compares against the SKILL's live state), this compares revision-to-revision, so a
 * revise that merely re-sends the current revision is rejected instead of spamming the history.
 */
function payloadUnchanged(prev: RevisionPayload, next: RevisionPayload): boolean {
  const a = prev.metadata;
  const b = next.metadata;
  const eqText = (x?: string | null, y?: string | null) => ((x ?? "").trim() || null) === ((y ?? "").trim() || null);
  return (
    eqText(a.title, b.title) &&
    eqText(a.description, b.description) &&
    eqText(a.toolHarness, b.toolHarness) &&
    a.visibility === b.visibility &&
    sameSet(normSet(a.categories, true), normSet(b.categories, true)) &&
    eqText(a.usageExamples, b.usageExamples) &&
    // A note-only revise IS a real edit reviewers should see (the note is required and travels with
    // the proposal) — so a changed "What changed" makes the revise non-noop. This is separate from
    // the reuse no-op guard, where the note deliberately does NOT count (§8).
    eqText(a.whatChanged, b.whatChanged) &&
    (a.iconSha256 ?? null) === (b.iconSha256 ?? null) &&
    (a.iconEmoji ?? null) === (b.iconEmoji ?? null) &&
    // §42: an omitted list (keep current grants) differs from any explicit list, even an empty one.
    (a.sharedNamespaceIds === undefined) === (b.sharedNamespaceIds === undefined) &&
    sameSet(normSet(a.sharedNamespaceIds), normSet(b.sharedNamespaceIds)) &&
    // §70: changing or dropping the move destination is a real edit.
    (a.destinationNamespaceId ?? null) === (b.destinationNamespaceId ?? null) &&
    (prev.artifactObjectKey ?? null) === (next.artifactObjectKey ?? null) &&
    samePointer(prev.pointer, next.pointer) &&
    (prev.reuse?.fromVersionId ?? null) === (next.reuse?.fromVersionId ?? null)
  );
}

/**
 * §8 revise file-freeze gate (pure): on a mid-review revise of a POINTER proposal — a fresh
 * pointer source or a pointer Keep-current-files reuse — the files are fully frozen: url/ref/
 * subdir, the staged artifact, and the reuse snapshot are all untouchable until the reviewer
 * requests changes and the proposer resubmits. Returns the rejection message, or null when the
 * revise is acceptable. Hosted proposals pass (their bundle may be replaced mid-review).
 */
export function reviseFileFreezeError(
  prev: RevisionPayload,
  next: RevisionPayload,
  reuseCurrentFiles: boolean,
): string | null {
  const isPointerProposal = !!prev.pointer || !!prev.reuse?.external;
  if (!isPointerProposal) return null;
  const ptrChanged = !samePointer(prev.pointer, next.pointer);
  const keyChanged = (next.artifactObjectKey ?? null) !== (prev.artifactObjectKey ?? null);
  if (ptrChanged || keyChanged || reuseCurrentFiles) {
    return "this is a pointer proposal — its files can’t change while it’s in review; ask the reviewer to request changes, then resubmit with the new source";
  }
  return null;
}

export async function performProposalAction(
  pool: Pool,
  input: ActionInput,
  store: ArtifactStore = s3ArtifactStore(),
): Promise<ActionResult> {
  // §8 slug re-check on accept: the PROPOSER's access, resolved before the transaction so it never
  // holds a second pool connection while this one sits on the proposal's row lock.
  let proposerAccess: EffectiveAccess | null = null;
  if (input.action === "accept") {
    const sub = (await pool.query<{ submitted_by: string; target_skill_id: string | null }>(`select submitted_by, target_skill_id from proposals where id = $1`, [input.proposalId])).rows[0];
    if (sub && !sub.target_skill_id) proposerAccess = await resolveUserAccessById(sub.submitted_by);
  }
  // §74.3 Move & accept: what the move needs from outside the transaction (proposer, policy, thread).
  const retargetPrep: RetargetPrep | null = input.action === "accept" && input.targetNamespaceId ? await prepareRetarget(pool, input.proposalId) : null;
  const client = await pool.connect();
  // Staged upload superseded by a revise (§8) — deleted from storage AFTER commit (eager cleanup).
  let supersededKey: string | null = null;
  try {
    await client.query("begin");
    // Row lock (§47.7): actions on one proposal serialize, so a revise can't slip a new revision in
    // between the accept's gates (scan, policy) and the materialize that publishes the latest bytes.
    const p = await loadProposal(client, input.proposalId, { forUpdate: true });
    if (!p) {
      await client.query("rollback");
      return { ok: false, status: 404, error: "proposal not found" };
    }
    // §78.4: whatever slug a revise / resubmit / reviewer edit / Move & accept sent, the new
    // revision carries the server's — done first, so every check below reads the real slug.
    if (input.newPayload) input = { ...input, newPayload: await lockRevisionSlug(client, p, input.newPayload) };

    // §74.3 Move & accept: pin the revision on screen, move the new-skill proposal (one revision,
    // the re-target, the thread clean-up, the audit row), then accept it below against the NEW
    // namespace's gates, pinned to the move's revision. Every refusal rolls both back.
    let retarget: Extract<RetargetOutcome, { ok: true }> | null = null;
    if (input.action === "accept" && input.targetNamespaceId && input.targetNamespaceId !== p.target_namespace_id) {
      const { rows: mx } = await client.query<{ max: number | null }>(
        `select max(revision_no)::int as max from proposal_revisions where proposal_id = $1`,
        [input.proposalId],
      );
      if (input.expectedRevisionNo == null) {
        await client.query("rollback");
        return { ok: false, status: 422, error: "accept requires the reviewed revision number (revisionNo)" };
      }
      if (input.expectedRevisionNo !== (mx[0]?.max ?? 0)) {
        await client.query("rollback");
        return { ok: false, status: 409, error: "the proposal changed since you reviewed it — a newer revision exists; review the current revision and accept again" };
      }
      if (canReviewNamespace(input.access, p.target_namespace_id) && !canReviewNamespace(input.access, input.targetNamespaceId)) {
        await client.query("rollback");
        return { ok: false, status: 403, error: "you don't review that namespace — move the proposal there without accepting, and its reviewers decide" };
      }
      if (!retargetPrep) {
        await client.query("rollback");
        return { ok: false, status: 404, error: "proposal not found" };
      }
      const rt = await retargetInTx(client, {
        p,
        access: input.access,
        actorUserId: input.actorUserId,
        targetNamespaceId: input.targetNamespaceId,
        newPayload: input.newPayload,
        note: input.note ?? null,
        keepState: true,
        via: "move_accept",
        prep: retargetPrep,
      });
      if (!rt.ok) {
        await client.query("rollback");
        return { ok: false, status: rt.status, error: rt.error, ...(rt.code ? { code: rt.code } : {}) };
      }
      retarget = rt;
      p.target_namespace_id = rt.to.id;
      // The edited payload is now the move's revision; the accept is pinned to it.
      input = { ...input, newPayload: undefined, expectedRevisionNo: rt.revisionNo };
    }

    // §70.3: at the destination stage the DESTINATION's reviewers act; otherwise the owner's.
    const moveRef = { state: p.state, targetNamespaceId: p.target_namespace_id, destinationNamespaceId: p.destination_namespace_id };
    const actingNamespaceId = actingReviewNamespaceId(moveRef);
    const caps = {
      isReviewer: canActOnProposal(input.access, moveRef),
      isSubmitter: p.submitted_by === input.actorUserId,
    };
    // Whether the revision this action leaves current moves the skill (a same-call reviewer edit
    // included — the route verified and normalized it).
    const moveNow = !!p.target_skill_id && (input.newPayload ? !!input.newPayload.metadata?.destinationNamespaceId : !!p.destination_namespace_id);
    const decision = canPerform(input.action, p.state, caps, { move: moveNow });
    if (!decision.ok) {
      await client.query("rollback");
      return { ok: false, status: 403, error: decision.reason };
    }
    // §70.3: the destination's reviewers accept, request changes or reject — they never edit.
    if (p.state === AWAITING_DESTINATION && input.newPayload && input.action !== "revise") {
      await client.query("rollback");
      return { ok: false, status: 403, error: "at the destination stage reviewers can accept, request changes or reject — not edit the proposal" };
    }
    const ownerStageMoveAccept = input.action === "accept" && decision.to === AWAITING_DESTINATION;
    const destinationStageAccept = input.action === "accept" && p.state === AWAITING_DESTINATION;
    // §78.3 guard: a resubmit stores only a version already in normal form (the route normalizes).
    if (input.action === "resubmit" && input.newSemver != null && !isNormalVersion(input.newSemver)) {
      await client.query("rollback");
      return { ok: false, status: 422, error: INVALID_VERSION_MESSAGE, code: INVALID_VERSION_CODE };
    }

    // Revision-pinned accept (§8 anti-swap): checked BEFORE any reviewer-edit revision is
    // appended, so the pin refers to what the reviewer actually inspected. A proposer revise
    // that landed since bounces the accept with 409 — never publish bytes nobody reviewed.
    if (input.action === "accept") {
      const { rows: mx } = await client.query<{ max: number | null }>(
        `select max(revision_no)::int as max from proposal_revisions where proposal_id = $1`,
        [input.proposalId],
      );
      const currentRev = mx[0]?.max ?? 0;
      if (input.expectedRevisionNo == null) {
        await client.query("rollback");
        return { ok: false, status: 422, error: "accept requires the reviewed revision number (revisionNo)" };
      }
      if (input.expectedRevisionNo !== currentRev) {
        await client.query("rollback");
        return { ok: false, status: 409, error: "the proposal changed since you reviewed it — a newer revision exists; review the current revision and accept again" };
      }
      // §78.5: rows written before versions were validated on write are re-checked here, before
      // any gate runs or anything is published. The messages never repeat the stored value.
      if (!isNormalVersion(p.proposed_semver)) {
        await client.query("rollback");
        return {
          ok: false,
          status: 422,
          error: "this proposal's version isn't a valid semver. Request changes so the proposer can resubmit with a valid one",
          code: INVALID_VERSION_CODE,
        };
      }
      // §8 slug match, re-checked at accept: a NEW-skill proposal (never a promotion) whose slug a
      // same-slug active skill now uses — visible to the PROPOSER, as of now (a racing proposal
      // accepted first, a target-namespace edit, a new grant). The slug is locked on revise/resubmit,
      // so the reviewer rejects it and the proposer re-versions the existing skill instead. A skill
      // hidden from the proposer never blocks (the reviewer was alerted on the review page). The
      // per-slug lock makes a racing accept / direct publish of the same slug wait for this one.
      // The 409 names only the matches the REVIEWER can see too (invariant #3).
      if (!p.target_skill_id) {
        const lp = await latestPayload(client, input.proposalId);
        if (!lp.promotedFromSkillVersionId) {
          const slug = lp.metadata?.skillSlug;
          // §78.5: the slug of a skill this accept would CREATE must have the slug shape. (A
          // promotion carries a slug the server read from the source skill, and is not checked.)
          if (!isSkillSlug(slug)) {
            await client.query("rollback");
            return {
              ok: false,
              status: 422,
              error: "this proposal's skill slug isn't valid. Reject it so the proposer can propose the skill again under a valid slug",
              code: INVALID_SLUG_CODE,
            };
          }
          await lockSlugForCreate(client, slug);
          const matches = await findSlugMatches(proposerAccess ?? (await resolveUserAccessById(p.submitted_by)), slug, client);
          if (matches.length > 0) {
            const reviewerSees = new Set((await findSlugMatches(input.access, slug, client)).map((m) => m.skillId));
            const shown = matches.filter((m) => reviewerSees.has(m.skillId));
            await client.query("rollback");
            return {
              ok: false,
              status: 409,
              error: shown.length > 0
                ? slugExistsMessage(shown)
                : "a skill with this slug that the proposer can see already exists — reject this proposal so they propose a new version of it instead",
              code: SLUG_EXISTS_CODE,
              matches: shown.map(publicMatch),
            };
          }
          // §70.6: the slug is reserved here by a skill that moved out of this namespace.
          if (await isSlugReserved(client, p.target_namespace_id, slug)) {
            const nsSlug = (await client.query<{ slug: string }>(`select slug from namespaces where id = $1`, [p.target_namespace_id])).rows[0]?.slug ?? "this namespace";
            await client.query("rollback");
            return { ok: false, status: 409, error: slugReservedMessage(nsSlug, slug), code: SLUG_RESERVED_CODE };
          }
        }
      }
      // §70.7 step 1 + §70.3: a move accept — at either stage — needs the skill to still live where
      // the revision says; the destination's accept also re-checks the slug at the destination.
      if (p.target_skill_id && (ownerStageMoveAccept || destinationStageAccept)) {
        const lp = input.newPayload ?? (await latestPayload(client, input.proposalId));
        const moved = await skillMovedError(client, p.target_skill_id, lp);
        if (moved) {
          await client.query("rollback");
          return { ok: false, status: 409, error: moved, code: SKILL_MOVED_CODE };
        }
        if (destinationStageAccept) {
          const dest = await loadNamespaceById(client, lp.metadata.destinationNamespaceId);
          const c = dest ? await destinationConflict(client, input.access, { skillId: p.target_skill_id, slug: lp.metadata.skillSlug, destinationNamespaceId: dest.id }) : null;
          if (dest && c) {
            await client.query("rollback");
            return { ok: false, status: 409, error: destinationConflictMessage(dest.slug, lp.metadata.skillSlug, c), code: SLUG_EXISTS_IN_DESTINATION_CODE };
          }
        }
      }
    }

    // Proposer mid-review revise (§8): a new revision in place, no state change. The payload is
    // mandatory, and must actually change something vs the current revision (no-op guard).
    if (input.action === "revise") {
      if (!input.newPayload) {
        await client.query("rollback");
        return { ok: false, status: 422, error: "revise requires the updated proposal payload" };
      }
      const prev = await latestPayload(client, input.proposalId);
      if (payloadUnchanged(prev, input.newPayload)) {
        await client.query("rollback");
        return { ok: false, status: 422, error: "nothing changed — edit at least one field or replace the bundle" };
      }
      // Eager cleanup of a replaced staged bundle (§8): only a PROPOSAL-STAGED upload — never a
      // reuse snapshot (that key belongs to a published version) — and double-checked after
      // commit against live skill_versions before the object is actually deleted.
      const prevKey = prev.artifactObjectKey ?? null;
      if (prevKey && prevKey !== (input.newPayload.artifactObjectKey ?? null) && !prev.reuse && prevKey.startsWith("uploads/")) {
        supersededKey = prevKey;
      }
    }

    // Optionally append a new revision (resubmit / revise / reviewer edit).
    let newRevisionNo: number | null = null;
    if (input.newPayload) {
      const { rows: revIns } = await client.query<{ revision_no: number }>(
        `insert into proposal_revisions (proposal_id, revision_no, payload, author, note)
         select $1, coalesce(max(revision_no),0)+1, $2::jsonb, $3, $4 from proposal_revisions where proposal_id = $1
         returning revision_no`,
        [input.proposalId, JSON.stringify(input.newPayload), input.actorUserId, input.note ?? null],
      );
      newRevisionNo = revIns[0]?.revision_no ?? null;
    }

    let materializedVersionId: string | undefined;
    if (input.action === "accept") {
      // §49.2 fail-closed gate: a MISSING verdict (no report, unreachable / moved source, or no AV
      // result while the engine is configured) blocks accept until the reviewer overrides it
      // explicitly, with a reason, audited. Before this change a null report silently passed.
      const scan = await loadGateScan(client, input.proposalId);
      const verdict = scanVerdict(scan, { avRequired: avRequired() });
      if (!verdict.complete) {
        if (!input.override) {
          await client.query("rollback");
          return {
            ok: false,
            status: 409,
            error: `scan not complete: ${scanVerdictText(verdict.reason)} — accepting anyway requires an explicit override with a reason`,
            requiresOverride: true,
            scanPending: true,
            scanPendingReason: verdict.reason,
          };
        }
        if (!(input.overrideReason ?? "").trim()) {
          await client.query("rollback");
          return { ok: false, status: 422, error: "accepting without a complete scan verdict needs a reason — write it in the note", requiresOverride: true, scanPending: true, scanPendingReason: verdict.reason };
        }
        await appendAudit(client, {
          actorUserId: input.actorUserId,
          action: "proposal.scan_override",
          targetType: "proposal",
          targetId: input.proposalId,
          namespaceId: p.target_namespace_id,
          after: { missingVerdict: verdict.reason, reason: input.overrideReason ?? null, severity: scan?.severity ?? null, findings: scan?.findings ?? [] },
        });
      }
      // Override gate: high/critical scan findings require an explicit, logged decision.
      if (verdict.complete && scan && requiresOverride(scan.severity as never)) {
        if (!input.override) {
          await client.query("rollback");
          return {
            ok: false,
            status: 409,
            error: `scan findings (severity ${scan.severity}) require an explicit override to accept`,
            requiresOverride: true,
            severity: scan.severity ?? undefined,
          };
        }
        await appendAudit(client, {
          actorUserId: input.actorUserId,
          action: "proposal.scan_override",
          targetType: "proposal",
          targetId: input.proposalId,
          namespaceId: p.target_namespace_id,
          after: { severity: scan.severity, reason: input.overrideReason ?? null, findings: scan.findings },
        });
      }
      // §47.7 policy gate: a violated enforced rule, or one without a current verdict, needs the
      // override (with a reason) — and platform rules can only be overridden by Platform Admins.
      // §46's own findings never reach this gate.
      // §70.3: each stage runs its own namespace's rules (plus platform rules).
      const policy = await evaluateProposalPolicyGate(client, { id: input.proposalId, namespaceId: actingNamespaceId }, input.access);
      if (policy.trips.length > 0) {
        if (!input.override) {
          await client.query("rollback");
          return {
            ok: false,
            status: 409,
            error: `the policy check flagged ${policy.trips.length} rule${policy.trips.length === 1 ? "" : "s"} — accepting requires an explicit override`,
            requiresOverride: true,
            policy: { tripped: policy.trips },
          };
        }
        if (!(input.overrideReason ?? "").trim()) {
          await client.query("rollback");
          return { ok: false, status: 422, error: "overriding the policy check needs a reason — write it in the note", policy: { tripped: policy.trips } };
        }
        const forbidden = policy.trips.filter((t) => !t.canOverride);
        if (forbidden.length > 0) {
          await client.query("rollback");
          return {
            ok: false,
            status: 403,
            error: `policy_override_forbidden: only a platform admin can override ${forbidden.map((t) => `"${t.title}"`).join(", ")}`,
            policy: { tripped: policy.trips },
          };
        }
        await appendAudit(client, {
          actorUserId: input.actorUserId,
          action: "proposal.policy_override",
          targetType: "proposal",
          targetId: input.proposalId,
          namespaceId: p.target_namespace_id,
          after: {
            reason: input.overrideReason ?? null,
            rules: policy.trips.map((t) => ({ ruleId: t.ruleId, revisionId: policy.revisionOf.get(t.ruleId) ?? null, title: t.title, scope: t.scope, reason: t.reason })),
          },
        });
      }
      // §70.3: the owner's accept of a move publishes nothing — the destination accepts next. The
      // gates above ran (and any override is audited); the state update below records the approval.
      if (!ownerStageMoveAccept) {
      const payload = await latestPayload(client, input.proposalId);
      // §70.7: the destination's accept moves the skill FIRST, so the materialize step syncs the
      // submitted grants and auto-adds the maintainer against the new owner.
      const moveTo = destinationStageAccept && p.target_skill_id ? payload.metadata.destinationNamespaceId ?? null : null;
      const move = moveTo && p.target_skill_id
        ? await applySkillMove(client, { skillId: p.target_skill_id, destinationNamespaceId: moveTo, actorUserId: input.actorUserId, via: "proposal_accept", proposalId: input.proposalId })
        : null;
      if (move && !move.ok) {
        await client.query("rollback");
        // A race the pre-gate check missed (it named what the reviewer can see); this one names nothing.
        return move.kind === "conflict"
          ? { ok: false, status: 409, error: destinationConflictMessage(move.destinationSlug, payload.metadata.skillSlug, move.conflict), code: SLUG_EXISTS_IN_DESTINATION_CODE }
          : { ok: false, status: 422, error: move.error };
      }
      const result = await materializeVersion(client, {
        targetNamespaceId: move?.moved ? move.to.id : p.target_namespace_id,
        targetSkillId: p.target_skill_id,
        semver: p.proposed_semver,
        submittedBy: p.submitted_by,
        payload,
        actorUserId: input.actorUserId,
        via: "proposal_accept",
        proposalId: input.proposalId,
      });
      materializedVersionId = result.versionId; // undefined for pointer (worker mirrors it)
      if (move?.moved) {
        await finishSkillMove(client, move, { actorUserId: input.actorUserId, via: "proposal_accept", proposalId: input.proposalId, semver: p.proposed_semver });
        await notifySkillMoved(client, { skillId: move.skillId, oldNamespaceId: move.from.id, oldNamespaceSlug: move.from.slug, semver: p.proposed_semver, actorUserId: input.actorUserId });
        await notifyRerouted(client, move.to.id, move.rerouted, payload.metadata.skillSlug);
      }
      // §37.6: accepting over gate-tripping content findings acknowledges them for this version.
      if (scan && input.override && contentRiskTripsGate(scan.findings)) {
        await recordAcknowledgement(client, {
          skillId: result.skillId,
          semver: p.proposed_semver,
          reportId: scan.id,
          findings: scan.findings,
          byUserId: input.actorUserId,
          note: input.overrideReason ?? null,
          source: "override",
        });
      }
      // §47.7: every VIOLATED rule the override covered becomes an accepted exception for the new
      // version (keyed by skill + semver, so it exists before a pointer version is mirrored). The
      // version gets the accepted revision's §46 run when the worker links it (§46.3).
      for (const t of policy.trips) {
        if (t.reason !== "violates") continue;
        await insertPolicyDismissal(client, {
          skillId: result.skillId,
          semver: p.proposed_semver,
          ruleId: t.ruleId,
          revisionId: policy.revisionOf.get(t.ruleId)!,
          kind: "accepted_exception",
          reason: (input.overrideReason ?? "").trim(),
          source: "override",
          byUserId: input.actorUserId,
        });
      }
      // Skill-request fulfilment (§26): a proposal started from a request fulfils it on
      // acceptance — same transaction, first accepted linked proposal wins (stale links no-op).
      // Credit goes to the proposal's SUBMITTER (the fulfiller), not the accepting reviewer.
      if (p.origin_request_id) {
        await fulfilOriginRequest(client, {
          originRequestId: p.origin_request_id,
          skillId: result.skillId,
          fulfilledByUserId: p.submitted_by,
          actorUserId: input.actorUserId,
          via: "proposal",
        });
      }
      } // end: !ownerStageMoveAccept
    }

    // Proposer resubmit may also revise the proposed semver (§8); only honored on resubmit —
    // a mid-review `revise` never changes the version. A revise note documents the revision
    // (stored on the revision row above), never the decision_reason.
    const newSemver = input.action === "resubmit" ? input.newSemver ?? null : null;
    // §70: the destination column mirrors the current revision; the owner approval is SET by the
    // owner-stage accept (assignee cleared — a new set of reviewers) and CLEARED whenever the
    // proposal goes back to the owner stage (a revise / request-changes / resubmit).
    const approval: "set" | "clear" | "keep" = ownerStageMoveAccept
      ? "set"
      : p.owner_accepted_by && (decision.to === "under_review" || decision.to === "changes_requested" || decision.to === "proposed")
        ? "clear"
        : "keep";
    const { rows: curRevRows } = await client.query<{ max: number | null }>(
      `select max(revision_no)::int as max from proposal_revisions where proposal_id = $1`,
      [input.proposalId],
    );
    await client.query(
      `update proposals
          set state = $2,
              decision_reason = coalesce($3, decision_reason),
              materialized_version_id = coalesce($4, materialized_version_id),
              proposed_semver = coalesce($5, proposed_semver),
              destination_namespace_id = case when $6::boolean then $7::uuid else destination_namespace_id end,
              owner_accepted_by = case $8::text when 'set' then $9::uuid when 'clear' then null else owner_accepted_by end,
              owner_accepted_at = case $8::text when 'set' then now() when 'clear' then null else owner_accepted_at end,
              owner_accepted_revision = case $8::text when 'set' then $10::int when 'clear' then null else owner_accepted_revision end,
              assignment_changed_at = case when $8::text <> 'keep' and assignee_id is not null then now() else assignment_changed_at end,
              assigned_by = case when $8::text <> 'keep' then null else assigned_by end,
              assignee_id = case when $8::text <> 'keep' then null else assignee_id end,
              updated_at = now()
        where id = $1`,
      [
        input.proposalId, decision.to, input.action === "revise" ? null : input.note ?? null, materializedVersionId ?? null, newSemver,
        !!input.newPayload, (p.target_skill_id && input.newPayload?.metadata?.destinationNamespaceId) || null,
        approval, input.actorUserId, curRevRows[0]?.max ?? null,
      ],
    );

    // §65.2 the Start review claim: an unassigned proposal becomes the starting reviewer's.
    if (input.action === "start_review") {
      await claimOnStartReview(client, { id: input.proposalId, namespaceId: p.target_namespace_id, submittedBy: p.submitted_by }, input.actorUserId);
    }

    await appendAudit(client, {
      actorUserId: input.actorUserId,
      // §70.10: the owner's approval of a move is its own act — nothing is published yet.
      action: ownerStageMoveAccept ? "proposal.owner_accepted" : `proposal.${input.action}`,
      targetType: "proposal",
      targetId: input.proposalId,
      namespaceId: p.target_namespace_id,
      before: { state: p.state },
      after: {
        state: decision.to,
        materializedVersionId,
        ...(newRevisionNo != null ? { revisionNo: newRevisionNo } : {}),
        ...(ownerStageMoveAccept
          ? { revisionNo: curRevRows[0]?.max ?? null, destinationNamespaceId: (input.newPayload?.metadata?.destinationNamespaceId ?? p.destination_namespace_id) || null }
          : {}),
        ...(approval === "clear" ? { ownerApprovalCleared: true } : {}),
        // §8 revise: record whether the bundle was replaced (the field diff lives in the
        // attributed revision history; the audit row pins the artifact change).
        ...(input.action === "revise"
          ? { artifactChanged: supersededKey != null, supersededArtifactKey: supersededKey }
          : {}),
      },
    });

    if (input.action === "revise") {
      // Reviewers are notified on EVERY revise (§8/§12) — edits can be impactful and must be
      // visible; the proposer needs no self-notification for their own edit.
      const pl = await latestPayload(client, input.proposalId);
      await notifyReviewersNeedsReview(client, {
        proposalId: input.proposalId,
        // §70.3: a revise at the destination stage hands the proposal back to the OWNER's reviewers.
        namespaceId: actingReviewNamespaceId({ state: decision.to, targetNamespaceId: p.target_namespace_id, destinationNamespaceId: p.destination_namespace_id }),
        submitterId: p.submitted_by,
        skillSlug: pl.metadata.skillSlug,
        semver: p.proposed_semver,
        assigneeId: approval === "clear" ? null : p.assignee_id,
      }, "proposal.revise");
    } else if (ownerStageMoveAccept) {
      // §70.3/§70.9: tell the proposer the owner approved, and ask the destination's reviewers.
      const pl = await latestPayload(client, input.proposalId);
      const { rows: nsRows } = await client.query<{ owner: string; dest: string }>(
        `select (select slug from namespaces where id = $1) as owner, (select slug from namespaces where id = $2) as dest`,
        [p.target_namespace_id, pl.metadata.destinationNamespaceId],
      );
      await client.query(
        `insert into notifications (user_id, type, payload) values ($1, 'proposal.owner_accepted', $2::jsonb)`,
        [p.submitted_by, JSON.stringify({ proposalId: input.proposalId, skillSlug: pl.metadata.skillSlug, semver: p.proposed_semver, namespaceSlug: nsRows[0]?.owner ?? null, destinationSlug: nsRows[0]?.dest ?? null, note: input.note ?? null })],
      );
      await notifyNamespaceReviewers(client, {
        namespaceId: pl.metadata.destinationNamespaceId!,
        submitterId: p.submitted_by,
        type: "proposal.needs_review",
        payload: { proposalId: input.proposalId, skillSlug: pl.metadata.skillSlug, semver: p.proposed_semver },
      });
    } else {
      // Notify the submitter of the outcome.
      await client.query(
        `insert into notifications (user_id, type, payload)
         values ($1, $2, $3::jsonb)`,
        [p.submitted_by, `proposal.${input.action}`, JSON.stringify({ proposalId: input.proposalId, state: decision.to, note: input.note ?? null, ...(retarget ? { movedToNamespaceSlug: retarget.to.slug } : {}) })],
      );

      // On resubmit, alert the namespace's reviewers that it's back and needs another look (§8) —
      // the submitter outcome notification above only reaches the proposer.
      if (input.action === "resubmit") {
        const pl = await latestPayload(client, input.proposalId);
        await notifyReviewersNeedsReview(client, {
          proposalId: input.proposalId,
          namespaceId: p.target_namespace_id,
          submitterId: p.submitted_by,
          skillSlug: pl.metadata.skillSlug,
          semver: newSemver ?? p.proposed_semver,
          assigneeId: p.assignee_id,
        });
      }
    }

    await client.query("commit");

    // Eager superseded-staged-artifact cleanup (§8 revise) — AFTER commit so a storage hiccup
    // never fails the revise. Belt-and-braces: skip if any live version references the key
    // (staged uploads are proposal-only by construction, but a delete is forever).
    if (supersededKey) {
      try {
        const { rowCount } = await pool.query(`select 1 from skill_versions where artifact_object_key = $1`, [supersededKey]);
        if (!rowCount) {
          await store.delete(supersededKey);
          await pool.query(`delete from scan_reports where subject_type = 'artifact' and subject_id = $1`, [supersededKey]);
        }
      } catch {
        // Non-fatal: a stale staged object lingers unreferenced; the revise itself succeeded.
      }
    }

    M.proposalActions.inc({ action: input.action });
    return { ok: true, state: decision.to, materializedVersionId };
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

export interface MoveProposalInput {
  proposalId: string;
  actorUserId: string;
  access: EffectiveAccess;
  targetNamespaceId: string;
  /** The reviewer's edited payload, verified by the route against the NEW namespace (or none). */
  newPayload?: RevisionPayload;
  note?: string | null;
}

export type MoveProposalResult =
  | { ok: true; state: ProposalState; targetNamespaceSlug: string; canRead: boolean }
  | { ok: false; status: number; error: string; code?: string };

/**
 * §74.3: move a new-skill proposal to another namespace — a hand-off to that namespace's reviewers.
 * One transaction: the move revision, the re-target (a reviewer-turn proposal goes back to
 * `proposed`, the assignee is cleared, a fresh turn starts), the thread clean-up and the audit row;
 * then `proposal.retargeted` to the proposer and, when it waits on reviewers, `proposal.needs_review`
 * to the new namespace's reviewers (§74.8).
 */
export async function moveProposal(pool: Pool, input: MoveProposalInput): Promise<MoveProposalResult> {
  const prep = await prepareRetarget(pool, input.proposalId);
  if (!prep) return { ok: false, status: 404, error: "proposal not found" };
  const client = await pool.connect();
  try {
    await client.query("begin");
    const p = await loadProposal(client, input.proposalId, { forUpdate: true });
    if (!p) {
      await client.query("rollback");
      return { ok: false, status: 404, error: "proposal not found" };
    }
    const rt = await retargetInTx(client, {
      p,
      access: input.access,
      actorUserId: input.actorUserId,
      targetNamespaceId: input.targetNamespaceId,
      newPayload: input.newPayload,
      note: input.note ?? null,
      keepState: false,
      via: "move",
      prep,
    });
    if (!rt.ok) {
      await client.query("rollback");
      return rt;
    }
    if (p.submitted_by !== input.actorUserId) {
      const by = (await client.query<{ name: string }>(`select ${nameSql("display_name", "email")} as name from users where id = $1`, [input.actorUserId])).rows[0]?.name ?? null;
      await client.query(
        `insert into notifications (user_id, type, payload) values ($1, 'proposal.retargeted', $2::jsonb)`,
        [p.submitted_by, JSON.stringify({
          proposalId: input.proposalId,
          skillSlug: rt.skillSlug,
          fromNamespaceSlug: rt.from.slug,
          namespaceSlug: rt.to.slug,
          state: rt.state,
          byName: by,
          note: (input.note ?? "").trim() || null,
        })],
      );
    }
    if (rt.state === "proposed") {
      await notifyNamespaceReviewers(client, {
        namespaceId: rt.to.id,
        submitterId: p.submitted_by,
        type: "proposal.needs_review",
        payload: { proposalId: input.proposalId, skillSlug: rt.skillSlug, semver: p.proposed_semver },
        excludeUserIds: [input.actorUserId],
      });
    }
    await client.query("commit");
    M.proposalActions.inc({ action: "move" });
    return { ok: true, state: rt.state, targetNamespaceSlug: rt.to.slug, canRead: rt.canRead };
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

export type DeleteProposalResult = { ok: true } | { ok: false; status: number; error: string };

/**
 * Permanently delete a proposal — reviewer housekeeping (spam / duplicates / test / mistakes),
 * distinct from `reject` (a recorded, submitter-notified decision that keeps the row). Silent (no
 * submitter notification), audited (`proposal.deleted`). Deletable in every state EXCEPT `accepted`
 * (an accepted proposal is the provenance of a live, immutable skill_version — locked; remove the
 * skill/version itself instead, §7). Authority = reviewer of the target namespace (namespace admin
 * there, or any platform admin). One transaction removes the proposal (revisions cascade) and
 * hand-cleans the polymorphic, no-FK dependents exactly like deleteSkill: the review-discussion
 * conversation (messages + participants cascade) + its message.new alerts, the proposal's pointer
 * scan reports (hosted-artifact scans keyed to the object key are shared with any eventual version —
 * left intact), and any dangling proposal.* notifications. audit_log is preserved (invariant #5).
 * SKILLY_SPEC.md §8.
 */
export async function deleteProposal(
  pool: Pool,
  input: { proposalId: string; actorUserId: string; access: EffectiveAccess },
): Promise<DeleteProposalResult> {
  const p = await loadProposal(pool, input.proposalId);
  if (!p) return { ok: false, status: 404, error: "proposal not found" };
  if (!canReviewNamespace(input.access, p.target_namespace_id)) {
    return { ok: false, status: 403, error: "only a reviewer of this proposal's namespace may delete it" };
  }
  if (p.state === "accepted") {
    return { ok: false, status: 409, error: "an accepted proposal can't be deleted — it's the provenance of a published version; delete the skill/version instead" };
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    await purgeProposalInTx(client, { ...p, id: input.proposalId }, input.actorUserId);
    await client.query("commit");
    return { ok: true };
  } catch (e) {
    await client.query("rollback");
    return { ok: false, status: 500, error: (e as Error).message };
  } finally {
    client.release();
  }
}

/**
 * The housekeeping delete's transactional body (§8): the review conversation and its alerts, the
 * proposal's pointer scan, dangling proposal.* notifications, the row itself (revisions cascade) and
 * the `proposal.deleted` audit row. The CALLER holds the transaction and has checked authority.
 * Reused by the namespace delete for closed proposals tied to no surviving skill (§72.3 step 5).
 */
export async function purgeProposalInTx(
  client: PoolClient,
  p: { id: string; state: string; target_namespace_id: string; proposed_semver: string; submitted_by: string },
  actorUserId: string,
): Promise<void> {
  // Review-discussion conversation (polymorphic context, no FK — won't cascade): delete it
  // (messages + participants cascade) and the dangling message.new alerts pointing at it, so no
  // "@null/?" orphan thread lingers in the messages UI (§24, migration 0037's original bug).
  const { rows: convs } = await client.query<{ id: string }>(
    `delete from conversations where subject_type = 'proposal' and subject_id = $1 returning id`,
    [p.id],
  );
  const convIds = convs.map((c) => c.id);
  if (convIds.length) {
    await client.query(
      `delete from notifications where type in ('message.new', 'message.mention') and payload->>'conversationId' = any($1::text[])`,
      [convIds],
    );
  }
  // Pointer pre-scan reports keyed to the proposal (hosted-artifact scans are keyed to the object
  // key and shared with any eventual version — left intact).
  await client.query(`delete from scan_reports where subject_type = 'proposal' and subject_id = $1`, [p.id]);
  // Dangling proposal.* alerts (needs_review / submitted / accept / reject / …) — they'd 404.
  await client.query(`delete from notifications where payload->>'proposalId' = $1`, [p.id]);
  // The proposal itself — proposal_revisions cascade (FK ON DELETE CASCADE).
  await client.query(`delete from proposals where id = $1`, [p.id]);
  await appendAudit(client, {
    actorUserId,
    action: "proposal.deleted",
    targetType: "proposal",
    targetId: p.id,
    namespaceId: p.target_namespace_id,
    before: { state: p.state, semver: p.proposed_semver, submittedBy: p.submitted_by },
  });
}

export interface MaterializeInput {
  targetNamespaceId: string;
  targetSkillId: string | null;
  semver: string;
  submittedBy: string;
  payload: RevisionPayload;
  /** §42 grant provenance: who is applying this version (the accepting reviewer, or the direct
   *  publisher) and through which path — `granted_by` + the audit `via`. Defaults: submitter / accept. */
  actorUserId?: string | null;
  via?: GrantVia;
  /** §49.3: the accepted proposal (its pre-scan digest rides into the mirror queue); null on direct publish. */
  proposalId?: string | null;
}
export interface MaterializeResult {
  skillId: string;
  /** set for hosted (version inserted now); undefined for pointer (worker mirrors it) */
  versionId?: string;
  pendingMirror?: boolean;
}

/**
 * Create the skill (if new) + the new version from a payload. HOSTED inserts an immutable
 * skill_version referencing the stored artifact (publish sweep synthesizes the git tag).
 * POINTER enqueues a pending_mirror (the worker clones the pinned ref, scans, then inserts
 * the version). Reused by proposal-accept, direct-publish, and promotion. SKILLY_SPEC.md §6,§8.
 */
/**
 * The submitted grant list as of NOW: validated at submit, but a namespace may have been deleted
 * (or become the owner) between submit and accept — such ids are dropped silently rather than
 * failing the accept on an FK / guard-trigger error.
 */
async function liveGrantTargets(client: PoolClient, ownerNamespaceId: string, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { rows } = await client.query<{ id: string }>(
    `select id from namespaces where id = any($1::uuid[]) and slug <> 'global' and id <> $2`,
    [[...new Set(ids)], ownerNamespaceId],
  );
  return rows.map((r) => r.id);
}

export async function materializeVersion(client: PoolClient, input: MaterializeInput): Promise<MaterializeResult> {
  // §78.5 guard: accept and direct publish have already refused with a 422; this keeps any other
  // caller from putting a version that is not in normal form into `skill_versions` or — on the
  // pointer path, which never ran the strictly-increasing check — into `pending_mirrors`.
  if (!isNormalVersion(input.semver)) throw new InvalidVersionError();
  const { payload } = input;
  const meta = payload.metadata;
  const isPointer = !!payload.pointer;
  // "What changed" note (§8): persisted on a new VERSION of an existing skill; a skill's FIRST
  // version (no targetSkillId — a new-skill proposal or a promotion) carries none.
  const whatChanged = input.targetSkillId ? meta.whatChanged ?? null : null;

  let skillId = input.targetSkillId;
  if (!skillId) {
    const { rows } = await client.query<{ id: string }>(
      `insert into skills (namespace_id, slug, title, description, tool_harness, type, visibility, promoted_from_skill_version_id, icon_sha256, icon_emoji, icon_source)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       returning id`,
      [
        input.targetNamespaceId,
        meta.skillSlug,
        meta.title,
        meta.description,
        meta.toolHarness,
        isPointer ? "pointer" : "hosted",
        meta.visibility,
        payload.promotedFromSkillVersionId ?? null,
        meta.iconSha256 ?? null,
        meta.iconEmoji ?? null,
        meta.iconSource ?? null,
      ],
    );
    skillId = rows[0]!.id;
    // Categories are multi-valued labels; created on the fly and linked via skill_categories.
    await syncCategories(client, skillId, meta.categories ?? []);
    // §42 initial grants — BEFORE the maintainer auto-add, so a proposer who sees the skill only
    // through a grantee namespace is still eligible.
    if (meta.visibility === "namespace" && meta.sharedNamespaceIds?.length) {
      await syncGrants(
        client,
        { id: skillId, namespaceId: input.targetNamespaceId, visibility: "namespace" },
        await liveGrantTargets(client, input.targetNamespaceId, meta.sharedNamespaceIds),
        input.actorUserId ?? input.submittedBy,
        input.via ?? "proposal_accept",
      );
    }
    // The submitter becomes the first explicit maintainer of a brand-new skill (if eligible). §19.
    await autoAddSubmitter(client, { id: skillId, namespaceId: input.targetNamespaceId, visibility: meta.visibility }, input.submittedBy);
  } else {
    // New version of an EXISTING skill: sync every skill-level field a re-version may change
    // (§8) — title, description, categories, and tool/harness — to the submitted values.
    // Each is guarded (coalesce / `!== undefined`) so a caller that omits one leaves the skill's
    // existing value untouched; the update re-fires the FTS trigger so search stays current.
    // VISIBILITY stays frozen (a skill-management action, never a re-version); the slug is
    // immutable, period. Applies on accept regardless of channel — a prerelease re-version still
    // updates the skill-level metadata even though `latest` never moves.
    if (meta.categories !== undefined) await syncCategories(client, skillId, meta.categories);
    await client.query(
      `update skills
          set title        = coalesce($2, title),
              description  = coalesce($3, description),
              tool_harness = coalesce($4, tool_harness)
        where id = $1`,
      [
        skillId,
        meta.title?.trim() || null, // never wipe a title to blank
        meta.description !== undefined ? meta.description : null,
        meta.toolHarness?.trim() || null,
      ],
    );
    // Icon (§33.4) — SET, not coalesce: unlike title/description, an explicit null (remove) must
    // actually clear the column. Only touched when the submitted payload resent either field (our
    // own UI always resends both in scope; MCP proposals omit them and so never touch the icon).
    if (meta.iconSha256 !== undefined || meta.iconEmoji !== undefined) {
      await client.query(
        `update skills set icon_sha256 = $2, icon_emoji = $3, icon_source = $4 where id = $1`,
        [skillId, meta.iconSha256 ?? null, meta.iconEmoji ?? null, meta.iconSource ?? null],
      );
    }
    // Version-acceptance maintainer auto-add (§19): gated against the skill's CURRENT
    // namespace/visibility — never touched by a re-version (visibility stays frozen above) — not
    // the submitted payload's meta.visibility, which only ever applies to a brand-new skill.
    const { rows: curRows } = await client.query<{ namespace_id: string; visibility: "org" | "namespace" }>(
      `select namespace_id, visibility from skills where id = $1`,
      [skillId],
    );
    const cur = curRows[0]!;
    // §42: the shared-namespaces list is the one access-surface field a re-version may change —
    // synced add/remove-to-match (audited, notified, maintainers pruned on removal). Omitted ⇒ the
    // skill's grants are untouched. Runs before the auto-add so the eligibility probe sees them.
    if (meta.sharedNamespaceIds !== undefined) {
      await syncGrants(
        client,
        { id: skillId, namespaceId: cur.namespace_id, visibility: cur.visibility },
        cur.visibility === "namespace" ? await liveGrantTargets(client, cur.namespace_id, meta.sharedNamespaceIds) : [],
        input.actorUserId ?? input.submittedBy,
        input.via ?? "proposal_accept",
      );
    }
    await autoAddSubmitterOnNewVersion(client, { id: skillId, namespaceId: cur.namespace_id, visibility: cur.visibility }, input.submittedBy);
  }

  const isPrerelease = channelOf(input.semver) !== "stable";

  if (isPointer) {
    // Enqueue a mirror; the worker inserts the immutable version after cloning + scanning. §49.3:
    // the pinned commit and the pre-scan's content digest ride along so the mirror can verify that
    // what it packs is what was reviewed.
    let prescanSha: string | null = null;
    if (input.proposalId) {
      const { rows: pre } = await client.query<{ content_sha256: string | null }>(
        `select content_sha256 from scan_reports where subject_type = 'proposal' and subject_id = $1 and status = 'scanned' order by created_at desc limit 1`,
        [input.proposalId],
      );
      prescanSha = pre[0]?.content_sha256 ?? null;
    }
    const commit = payload.pointer!.commit && /^[0-9a-f]{40}$/.test(payload.pointer!.commit) ? payload.pointer!.commit : null;
    await client.query(
      `insert into pending_mirrors (skill_id, semver, external_url, external_ref, external_subdir, is_prerelease, usage_examples, what_changed, created_by, external_commit, prescan_content_sha256)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (skill_id, semver) do nothing`,
      [skillId, input.semver, payload.pointer!.url, payload.pointer!.ref, payload.pointer!.subdir?.trim() || null, isPrerelease, meta.usageExamples ?? null, whatChanged, input.submittedBy, commit, prescanSha],
    );
    return { skillId, pendingMirror: true };
  }

  // Hosted (or a "Keep current files" reuse, §8 — the artifact is already in storage, so it
  // inserts directly whatever the skill's delivery type; a pointer reuse carries its external
  // provenance onto the row WITHOUT a pending_mirrors round-trip). Enforce strictly-increasing
  // immutable semver, then insert the version; the publish sweep synthesizes the git tag.
  const ext = payload.reuse?.external ?? null;
  const { rows: existing } = await client.query<{ semver: string }>(`select semver from skill_versions where skill_id = $1`, [skillId]);
  assertStrictlyIncreasing(input.semver, existing.map((r) => r.semver));
  const { rows: vrows } = await client.query<{ id: string }>(
    `insert into skill_versions
       (skill_id, semver, is_prerelease, status, usage_examples, what_changed, artifact_object_key, artifact_sha256, artifact_filename, content_sha256,
        external_origin_url, external_ref, external_subdir, created_by, git_published)
     values ($1,$2,$3,'active',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,false)
     returning id`,
    [
      skillId, input.semver, isPrerelease, meta.usageExamples ?? null, whatChanged,
      payload.artifactObjectKey, payload.artifactSha256, payload.artifactFilename ?? null, payload.contentSha256 ?? null,
      ext?.url ?? null, ext?.ref ?? null, ext?.subdir?.trim() || null,
      input.submittedBy,
    ],
  );
  // §31: Shipped It for the submitter; Sequel when the skill already had a version. (`existing`
  // was read before this insert.) A pointer version is awarded by the worker at mirror time.
  if (input.submittedBy) {
    await awardAchievement(client, input.submittedBy, "first_published");
    if (existing.length > 0) await awardAchievement(client, input.submittedBy, "first_new_version", { noHabits: true });
  }
  // §41.6: score the version from its artifact's report (rules now; the AI part lands via the
  // worker sweep). Advisory: a quality failure must never fail a publish.
  // A savepoint, because a failed statement aborts the surrounding publish transaction even when
  // the JS error is caught; rolling back to it keeps the publish alive.
  let savepoint = false;
  try {
    await client.query("savepoint skilly_quality_write");
    savepoint = true;
    await writeQualityForVersion(client, { versionId: vrows[0]!.id, skillId, artifactKey: payload.artifactObjectKey ?? null });
    await client.query("release savepoint skilly_quality_write");
  } catch (err) {
    if (savepoint) await client.query("rollback to savepoint skilly_quality_write").catch(() => {});
    console.error(JSON.stringify({ level: "warn", msg: "quality write failed at publish", skillId, semver: input.semver, err: String(err) }));
  }
  return { skillId, versionId: vrows[0]!.id };
}

/**
 * Direct publish (no review) — only when the namespace has require_review=false AND the
 * caller is a Member/Admin there. Reuses materializeVersion. SKILLY_SPEC.md §4.
 */
export type DirectPublishResult =
  | { ok: true; skillId: string; versionId?: string; pending?: boolean }
  | { ok: true; routed: "review"; proposalId: string; findings: ScanFinding[]; routedReason: "content_risk" | "policy" | "scan_pending" | "namespace_move" }
  | {
      ok: false; status: number; error: string; requiresOverride?: boolean; findings?: ScanFinding[]; severity?: string;
      /** §49.2: the hosted artifact's scan verdict is not complete (e.g. no AV result yet). */
      scanPending?: boolean; scanPendingReason?: ScanVerdictReason;
      /** §8 slug match found inside the publish transaction (a race the route's pre-check missed);
       *  §70 the slug taken at a move's destination, or reserved by an alias. */
      code?: typeof SLUG_EXISTS_CODE | typeof SLUG_EXISTS_IN_DESTINATION_CODE | typeof SLUG_RESERVED_CODE | typeof INVALID_VERSION_CODE | typeof INVALID_SLUG_CODE;
      matches?: Omit<SlugMatch, "skillId">[];
    };

/**
 * The content check for a direct publish (§37.4). `findings` are the submission's scan findings;
 * `unreachable` means a pointer's contents couldn't be fetched, which routes to review too.
 */
export interface DirectPublishContentCheck {
  findings: ScanFinding[];
  reportId: string | null;
  unreachable: boolean;
}

/** Hosted / Keep-current-files: the artifact's latest report is the content check (§37.4). */
export async function hostedContentCheck(db: Pool | PoolClient, payload: RevisionPayload): Promise<DirectPublishContentCheck> {
  const report = await latestArtifactReport(db, payload.artifactObjectKey);
  return { findings: report?.findings ?? [], reportId: report?.id ?? null, unreachable: false };
}

export async function directPublish(
  pool: Pool,
  input: {
    access: EffectiveAccess;
    actorUserId: string;
    namespaceSlug: string;
    semver: string;
    payload: RevisionPayload;
    originRequestId?: string | null;
    /** Pointer publishes: the route fetches and scans the contents (§37.4). Hosted: read here. */
    contentCheck?: DirectPublishContentCheck;
    /** Override holders confirming an audited publish over gate-tripping content findings. */
    override?: boolean;
    overrideReason?: string | null;
    /** §44.8: the model that drafted the files (from a verified aiDraftToken), else null. */
    aiDraftModel?: string | null;
    /** §64.6: the repository import this publish belongs to; a skill routed to review joins it. */
    importId?: string | null;
    /**
     * §64.6: no override is offered in bulk — a skill that would need an override holder to confirm
     * one (content risk, an incomplete scan verdict) is routed to review instead, like a member's.
     */
    routeOverrides?: boolean;
  },
): Promise<DirectPublishResult> {
  // §78.5: the publish route validated already; this is the guard for every other caller (the bulk
  // import). Checked on the input alone, before anything is read or created.
  if (!isNormalVersion(input.semver)) return { ok: false, status: 422, error: INVALID_VERSION_MESSAGE, code: INVALID_VERSION_CODE };
  const ns = (await pool.query<{ id: string; require_review: boolean }>(`select id, require_review from namespaces where slug = $1`, [input.namespaceSlug])).rows[0];
  if (!ns) return { ok: false, status: 404, error: "namespace not found" };
  if (!canDirectPublish(input.access, ns.id, ns.require_review)) {
    return { ok: false, status: 403, error: "direct publish not permitted here — submit a proposal for review instead" };
  }
  const rawSlug: unknown = input.payload.metadata?.skillSlug;
  const existing = typeof rawSlug === "string"
    ? (await pool.query<{ id: string }>(`select id from skills where namespace_id = $1 and slug = $2`, [ns.id, rawSlug])).rows[0]
    : undefined;
  // §78.4/§78.5: a publish that would CREATE a skill needs a slug of the slug shape. An existing
  // skill's slug is never checked, so any skill can still take a new version.
  if (!existing && !isSkillSlug(rawSlug)) return { ok: false, status: 422, error: INVALID_SLUG_MESSAGE, code: INVALID_SLUG_CODE };

  // §37.4: gate-tripping CONTENT-RISK findings (only those — other scanners keep the old ungated
  // behavior) send a member's publish to review, and make an override holder confirm.
  const check = input.contentCheck ?? (await hostedContentCheck(pool, input.payload));
  const content = contentRiskFindings(check.findings);
  const trips = check.unreachable || contentRiskTripsGate(content);
  // §64.6: a bulk import offers no override, so an override holder is routed like a member.
  const overrideHolder = canReviewNamespace(input.access, ns.id) && !input.routeOverrides;
  // §49.2: a hosted (or Keep-current-files) publish needs a COMPLETE verdict on its artifact — with
  // ClamAV configured, an engine result. Missing ⇒ a member is routed to review, an override holder
  // confirms with a reason (audited below). Pointer publishes are covered by `check.unreachable`.
  let missing: ScanVerdictReason | null = null;
  if (!input.contentCheck && input.payload.artifactObjectKey) {
    const { rows: gate } = await pool.query<{ status: string; findings: ScanFinding[] | null }>(
      `select status, findings from scan_reports where subject_type = 'artifact' and subject_id = $1 order by created_at desc limit 1`,
      [input.payload.artifactObjectKey],
    );
    const v = scanVerdict(gate[0] ? { status: gate[0].status, findings: Array.isArray(gate[0].findings) ? gate[0].findings : [] } : null, { avRequired: avRequired() });
    if (!v.complete) missing = v.reason;
  }
  if (missing && !overrideHolder) {
    let originRequestId: string | null = null;
    if (input.originRequestId && /^[0-9a-f-]{36}$/i.test(input.originRequestId)) {
      const open = (await pool.query(`select 1 from skill_requests where id = $1 and state = 'open'`, [input.originRequestId])).rowCount;
      if (open) originRequestId = input.originRequestId;
    }
    const { id } = await createProposal(pool, {
      submittedByUserId: input.actorUserId,
      targetNamespaceId: ns.id,
      targetSkillId: existing?.id ?? null,
      proposedSemver: input.semver,
      payload: input.payload,
      originRequestId,
      routedReason: "scan_pending",
      routedRules: [`scan-${missing}`],
      aiDraftModel: input.aiDraftModel ?? null,
      importId: input.importId ?? null,
    });
    return { ok: true, routed: "review", proposalId: id, findings: content, routedReason: "scan_pending" };
  }
  if (missing && !input.override) {
    return {
      ok: false,
      status: 409,
      error: `scan not complete: ${scanVerdictText(missing)} — publishing anyway requires an explicit override with a reason`,
      requiresOverride: true,
      scanPending: true,
      scanPendingReason: missing,
      findings: content,
    };
  }
  if (missing && !(input.overrideReason ?? "").trim()) {
    return { ok: false, status: 422, error: "publishing without a complete scan verdict needs a reason", requiresOverride: true, scanPending: true, scanPendingReason: missing };
  }
  if (trips && !overrideHolder) {
    let originRequestId: string | null = null;
    if (input.originRequestId && /^[0-9a-f-]{36}$/i.test(input.originRequestId)) {
      const open = (await pool.query(`select 1 from skill_requests where id = $1 and state = 'open'`, [input.originRequestId])).rowCount;
      if (open) originRequestId = input.originRequestId;
    }
    const routedRules = check.unreachable ? ["source-unreachable"] : [...new Set(content.filter((f) => f.severity === "high" || f.severity === "critical").map((f) => f.rule))];
    const { id } = await createProposal(pool, {
      submittedByUserId: input.actorUserId,
      targetNamespaceId: ns.id,
      targetSkillId: existing?.id ?? null,
      proposedSemver: input.semver,
      payload: input.payload,
      originRequestId,
      routedReason: "content_risk",
      routedRules,
      aiDraftModel: input.aiDraftModel ?? null,
      importId: input.importId ?? null,
    });
    return { ok: true, routed: "review", proposalId: id, findings: content, routedReason: "content_risk" };
  }
  // §47.7: with enforced policy rules in force, a publisher who couldn't override EVERY one of them
  // (a member, or a namespace admin while an enforced platform rule applies) is routed to review.
  // Checked before the content-risk confirm, so nobody confirms an override and then gets routed.
  const policyRules = await applicablePolicyRules(pool, ns.id);
  const policyActor = { platformAdmin: input.access.isPlatformAdmin, namespaceAdmin: input.access.namespaceRoles.get(ns.id) === "namespace_admin" };
  if (policyPublishRoute(policyRules, policyActor) === "route") {
    let originRequestId: string | null = null;
    if (input.originRequestId && /^[0-9a-f-]{36}$/i.test(input.originRequestId)) {
      const open = (await pool.query(`select 1 from skill_requests where id = $1 and state = 'open'`, [input.originRequestId])).rowCount;
      if (open) originRequestId = input.originRequestId;
    }
    const { id } = await createProposal(pool, {
      submittedByUserId: input.actorUserId,
      targetNamespaceId: ns.id,
      targetSkillId: existing?.id ?? null,
      proposedSemver: input.semver,
      payload: input.payload,
      originRequestId,
      routedReason: "policy",
      routedRules: policyRules.filter((r) => r.state === "enforced").map((r) => r.title),
      aiDraftModel: input.aiDraftModel ?? null,
      importId: input.importId ?? null,
    });
    return { ok: true, routed: "review", proposalId: id, findings: content, routedReason: "policy" };
  }
  // §70.5: a new version that MOVES the skill publishes at once only when the publisher could
  // direct-publish into each namespace on its own and the destination's policy rules don't route
  // it. Otherwise it becomes a proposal; the owner-side checks above already passed, so the
  // publisher's own publish stands for the owner's approval and it starts at the destination stage.
  let moveDest: NamespaceRef | null = null;
  if (existing && input.payload.metadata.destinationNamespaceId) {
    moveDest = await loadNamespaceById(pool, input.payload.metadata.destinationNamespaceId);
    if (!moveDest) return { ok: false, status: 422, error: "the destination namespace doesn't exist" };
    const conflict = await destinationConflict(pool, input.access, { skillId: existing.id, slug: input.payload.metadata.skillSlug, destinationNamespaceId: moveDest.id });
    if (conflict) {
      return { ok: false, status: 409, error: destinationConflictMessage(moveDest.slug, input.payload.metadata.skillSlug, conflict), code: SLUG_EXISTS_IN_DESTINATION_CODE };
    }
    const destRules = await applicablePolicyRules(pool, moveDest.id);
    const destActor = { platformAdmin: input.access.isPlatformAdmin, namespaceAdmin: input.access.namespaceRoles.get(moveDest.id) === "namespace_admin" };
    const bothAllowed = canDirectPublishMove(
      input.access,
      { id: ns.id, requireReview: ns.require_review },
      { id: moveDest.id, requireReview: moveDest.requireReview },
    );
    if (!bothAllowed || policyPublishRoute(destRules, destActor) === "route") {
      let originRequestId: string | null = null;
      if (input.originRequestId && /^[0-9a-f-]{36}$/i.test(input.originRequestId)) {
        const open = (await pool.query(`select 1 from skill_requests where id = $1 and state = 'open'`, [input.originRequestId])).rowCount;
        if (open) originRequestId = input.originRequestId;
      }
      const { id } = await createProposal(pool, {
        submittedByUserId: input.actorUserId,
        targetNamespaceId: ns.id,
        targetSkillId: existing.id,
        proposedSemver: input.semver,
        payload: input.payload,
        originRequestId,
        routedReason: "namespace_move",
        routedRules: [moveDest.slug],
        ownerApprovedBy: input.actorUserId,
        aiDraftModel: input.aiDraftModel ?? null,
        importId: input.importId ?? null,
      });
      return { ok: true, routed: "review", proposalId: id, findings: content, routedReason: "namespace_move" };
    }
  }
  if (trips && !input.override) {
    return {
      ok: false,
      status: 409,
      error: check.unreachable
        ? "the content check couldn't fetch this source — confirm the override to publish anyway"
        : `content-risk findings (severity ${maxSeverity(content) ?? "high"}) require an explicit override to publish`,
      requiresOverride: true,
      findings: content,
      severity: maxSeverity(content) ?? undefined,
    };
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    // §8 slug match, under the per-slug lock: a racing accept / publish of the same new slug that
    // committed after the route's pre-check is caught here instead of creating a second skill.
    if (!existing) {
      await lockSlugForCreate(client, input.payload.metadata.skillSlug);
      const matches = await findSlugMatches(input.access, input.payload.metadata.skillSlug, client);
      if (matches.length > 0) {
        await client.query("rollback");
        return { ok: false, status: 409, error: slugExistsMessage(matches), code: SLUG_EXISTS_CODE, matches: matches.map(publicMatch) };
      }
      // §70.6: reserved here by a skill that moved out of this namespace (named to nobody).
      if (await isSlugReserved(client, ns.id, input.payload.metadata.skillSlug)) {
        await client.query("rollback");
        return { ok: false, status: 409, error: slugReservedMessage(input.namespaceSlug, input.payload.metadata.skillSlug), code: SLUG_RESERVED_CODE };
      }
    }
    // §31.12 Glow Up compares against the icon the skill has BEFORE this version syncs it.
    const icon = !input.payload.promotedFromSkillVersionId && (await choosesIcon(client, input.payload.metadata, existing?.id ?? null));
    // §70.5/§70.7: a permitted move happens first, so the version materializes under the new owner.
    const move = existing && moveDest
      ? await applySkillMove(client, { skillId: existing.id, destinationNamespaceId: moveDest.id, actorUserId: input.actorUserId, via: "direct_publish", proposalId: null })
      : null;
    if (move && !move.ok) {
      await client.query("rollback");
      return move.kind === "conflict"
        ? { ok: false, status: 409, error: destinationConflictMessage(move.destinationSlug, input.payload.metadata.skillSlug, move.conflict), code: SLUG_EXISTS_IN_DESTINATION_CODE }
        : { ok: false, status: 422, error: move.error };
    }
    const result = await materializeVersion(client, {
      targetNamespaceId: move?.moved ? move.to.id : ns.id,
      targetSkillId: existing?.id ?? null,
      semver: input.semver,
      submittedBy: input.actorUserId,
      payload: input.payload,
      actorUserId: input.actorUserId,
      via: "direct_publish",
    });
    if (move?.moved) {
      await finishSkillMove(client, move, { actorUserId: input.actorUserId, via: "direct_publish", proposalId: null, semver: input.semver });
      await notifySkillMoved(client, { skillId: move.skillId, oldNamespaceId: move.from.id, oldNamespaceSlug: move.from.slug, semver: input.semver, actorUserId: input.actorUserId });
      await notifyRerouted(client, move.to.id, move.rerouted, input.payload.metadata.skillSlug);
    }
    // §31.11 Encore: a direct publish of a new version is a submission too. Awarded here, not in
    // materializeVersion(), which review acceptance also runs. A hosted version already evaluated
    // the Habits badges there (Shipped It); a pending pointer mirror did not, so evaluate them now.
    if (existing) {
      await awardAchievement(client, input.actorUserId, "first_version_proposal", { noHabits: !result.pendingMirror });
    }
    if (icon) await awardAchievement(client, input.actorUserId, "first_icon", { noHabits: true });
    await appendAudit(client, {
      actorUserId: input.actorUserId,
      action: "skill.published",
      targetType: "skill",
      targetId: result.skillId,
      namespaceId: ns.id,
      after: { semver: input.semver, slug: input.payload.metadata.skillSlug, pending: result.pendingMirror ?? false, ...(input.aiDraftModel ? { aiDraftModel: input.aiDraftModel } : {}) },
    });
    if (missing) {
      // §49.2: an override holder published without a complete scan verdict.
      await appendAudit(client, {
        actorUserId: input.actorUserId,
        action: "skill.publish_scan_override",
        targetType: "skill",
        targetId: result.skillId,
        namespaceId: ns.id,
        after: { semver: input.semver, reason: input.overrideReason ?? null, missingVerdict: missing },
      });
    }
    if (trips) {
      // §37.4: an override holder published over gate-tripping content findings.
      await appendAudit(client, {
        actorUserId: input.actorUserId,
        action: "skill.publish_scan_override",
        targetType: "skill",
        targetId: result.skillId,
        namespaceId: ns.id,
        after: { semver: input.semver, reason: input.overrideReason ?? null, unreachable: check.unreachable, findings: content },
      });
      await recordAcknowledgement(client, {
        skillId: result.skillId,
        semver: input.semver,
        reportId: check.reportId,
        findings: content,
        byUserId: input.actorUserId,
        note: input.overrideReason ?? null,
        source: "override",
      });
    }
    // Skill-request fulfilment (§26): a direct publish IS an immediate acceptance — same as the
    // review-accept path, fulfil any request this was started from, in the same transaction.
    if (input.originRequestId) {
      await fulfilOriginRequest(client, {
        originRequestId: input.originRequestId,
        skillId: result.skillId,
        fulfilledByUserId: input.actorUserId,
        actorUserId: input.actorUserId,
        via: "direct_publish",
      });
    }
    await client.query("commit");
    return { ok: true, skillId: result.skillId, versionId: result.versionId, pending: result.pendingMirror };
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Promote a skill into the `global` namespace by creating a proposal there (always reviewed
 * by platform admins). Any member of the owning namespace may initiate. The new global skill
 * reuses the source artifact / external ref and records provenance. SKILLY_SPEC.md §8.
 */
export async function promoteToGlobal(
  pool: Pool,
  input: { access: EffectiveAccess; actorUserId: string; sourceNamespaceSlug: string; sourceSkillSlug: string },
): Promise<{ ok: true; proposalId: string } | { ok: false; status: number; error: string }> {
  const skill = (
    await pool.query<{
      id: string; namespace_id: string; slug: string; title: string; description: string;
      tool_harness: string; categories: string[]; deprecated_at: string | null;
      icon_sha256: string | null; icon_emoji: string | null; icon_source: "frontmatter" | "bundle" | "upload" | null;
      visibility: "org" | "namespace"; shared_namespace_ids: string[];
    }>(
      `select s.id, s.namespace_id, s.slug, s.title, s.description, s.tool_harness, s.deprecated_at,
              s.icon_sha256, s.icon_emoji, s.icon_source, s.visibility,
              ${sharedNamespaceIdsSql("s")} as shared_namespace_ids,
              coalesce((select array_agg(c.name order by c.name)
                          from skill_categories sc join categories c on c.id = sc.category_id
                         where sc.skill_id = s.id), '{}') as categories
         from skills s join namespaces n on n.id = s.namespace_id
        where n.slug = $1 and s.slug = $2 and s.status = 'active'`,
      [input.sourceNamespaceSlug, input.sourceSkillSlug],
    )
  ).rows[0];
  // §49.4: visibility before everything — an outsider gets the same 404 as for a missing skill.
  if (!skill || !isSkillVisible(input.access, { namespaceId: skill.namespace_id, visibility: skill.visibility, sharedNamespaceIds: skill.shared_namespace_ids })) {
    return { ok: false, status: 404, error: "skill not found" };
  }
  if (input.sourceNamespaceSlug === "global") return { ok: false, status: 422, error: "skill is already global" };
  if (!canInitiatePromotion(input.access, skill.namespace_id)) {
    return { ok: false, status: 403, error: "only a member of the owning namespace may promote it" };
  }
  // §45.3: promoting a retired skill is a contradiction — refuse.
  if (skill.deprecated_at) return { ok: false, status: 409, error: "a deprecated skill can't be promoted to global" };

  const vers = (
    await pool.query<{ id: string; semver: string; artifact_object_key: string | null; artifact_sha256: string | null; content_sha256: string | null; external_ref: string | null; external_origin_url: string | null; external_subdir: string | null; usage_examples: string | null }>(
      `select id, semver, artifact_object_key, artifact_sha256, content_sha256, external_ref, external_origin_url, external_subdir, usage_examples
         from skill_versions where skill_id = $1 and status = 'active'`,
      [skill.id],
    )
  ).rows;
  const latest = resolveLatest(vers.map((v) => v.semver));
  if (!latest) return { ok: false, status: 409, error: "skill has no published stable version to promote" };
  // §78.3: the promotion's version is one the server read, and passes the same guard as any other.
  if (!isNormalVersion(latest)) return { ok: false, status: 422, error: "this skill's latest version isn't a valid semver, so it can't be promoted" };
  const lv = vers.find((v) => v.semver === latest)!;

  const globalNs = (await pool.query<{ id: string }>(`select id from namespaces where slug = 'global'`)).rows[0]!;
  const existingGlobal = (await pool.query<{ id: string }>(`select id from skills where namespace_id = $1 and slug = $2`, [globalNs.id, skill.slug])).rows[0];

  const metadata: ProposalMetadata = {
    skillSlug: skill.slug,
    title: skill.title,
    description: skill.description,
    categories: skill.categories ?? [],
    toolHarness: skill.tool_harness,
    usageExamples: lv.usage_examples,
    visibility: "org",
    // Global promotion copies the icon to the materialized global copy (§33.4).
    iconSha256: skill.icon_sha256,
    iconEmoji: skill.icon_emoji,
    iconSource: skill.icon_source,
  };
  const payload: RevisionPayload = lv.external_ref
    ? { metadata, pointer: { url: lv.external_origin_url!, ref: lv.external_ref, subdir: lv.external_subdir }, promotedFromSkillVersionId: lv.id }
    : { metadata, artifactObjectKey: lv.artifact_object_key ?? undefined, artifactSha256: lv.artifact_sha256 ?? undefined, contentSha256: lv.content_sha256 ?? undefined, promotedFromSkillVersionId: lv.id };

  const { id } = await createProposal(pool, {
    submittedByUserId: input.actorUserId,
    targetNamespaceId: globalNs.id,
    targetSkillId: existingGlobal?.id ?? null,
    proposedSemver: latest,
    payload,
  });
  return { ok: true, proposalId: id };
}

export interface ReviewQueueItem {
  id: string;
  state: ProposalState;
  proposedSemver: string;
  isNewSkill: boolean;
  namespaceSlug: string;
  /** Skill identity: from the existing skill (new version) or the latest revision (new skill). */
  skillSlug: string | null;
  title: string | null;
  /** When the proposal was submitted (UTC ISO) + who submitted it. */
  createdAt: string;
  submittedBy: string;
  /** §29: the MCP client that submitted this on the user's behalf, or null for a browser
   *  submission. Reviewers see it as a "via MCP · <client>" tag — governance depends on knowing
   *  whether a proposal was written by a person or an agent. */
  viaMcpClient: string | null;
  /** §64.7: the repository import this proposal came from (the queue row's chip), else null. */
  importId: string | null;
  importRepo: string | null;
  /** §65.5: the advisory assignee, or null (*Unassigned*). */
  assignee: { id: string; name: string } | null;
  /** §65.5: the reviewer turn's due instant (UTC ISO) while the namespace has a target; else null. */
  reviewDueAt: string | null;
  /** §70: the namespace a move proposal moves the skill to, else null. */
  destinationNamespaceSlug: string | null;
}

interface QueueRow {
  id: string;
  state: ProposalState;
  proposed_semver: string;
  target_skill_id: string | null;
  namespace_slug: string;
  skill_slug: string | null;
  title: string | null;
  created_at: string;
  /** Full-microsecond UTC rendering of created_at, for the keyset cursor (review queue only). */
  created_at_us: string;
  submitted_by_name: string;
  via_mcp_client: string | null;
  import_id: string | null;
  import_origin_url: string | null;
  assignee_id: string | null;
  assignee_name: string | null;
  review_due_at: string | null;
  destination_slug: string | null;
}

// Resolve a display name even for not-yet-materialized skills by reading the latest revision.
// `created_at_us` is the full-microsecond UTC rendering of created_at used for the keyset cursor
// (the JS driver truncates timestamptz to milliseconds, which would make the cursor lossy).
const QUEUE_BASE_SELECT = `
    select p.id, p.state, p.proposed_semver, p.target_skill_id, p.created_at, n.slug as namespace_slug,
           to_char(p.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at_us,
           coalesce(s.slug,  lr.payload->'metadata'->>'skillSlug') as skill_slug,
           coalesce(s.title, lr.payload->'metadata'->>'title')     as title,
           su.display_name as submitted_by_name,
           p.via_mcp_client,
           p.import_id, pi.origin_url as import_origin_url,
           p.assignee_id, ${nameSql("au.display_name", "au.email")} as assignee_name,
           case when p.state in ('proposed','under_review','awaiting_destination') then p.turn_due_at end as review_due_at,
           dn.slug as destination_slug
      from proposals p
      join namespaces n on n.id = p.target_namespace_id
      left join namespaces dn on dn.id = p.destination_namespace_id
      join users su on su.id = p.submitted_by
      left join users au on au.id = p.assignee_id
      left join skills s on s.id = p.target_skill_id
      left join proposal_imports pi on pi.id = p.import_id
      left join lateral (
        select payload from proposal_revisions where proposal_id = p.id order by revision_no desc limit 1
      ) lr on true`;

function toQueueItem(r: QueueRow): ReviewQueueItem {
  return {
    id: r.id,
    state: r.state,
    proposedSemver: r.proposed_semver,
    isNewSkill: r.target_skill_id == null,
    namespaceSlug: r.namespace_slug,
    skillSlug: r.skill_slug,
    title: r.title,
    createdAt: r.created_at,
    submittedBy: r.submitted_by_name,
    viaMcpClient: r.via_mcp_client,
    importId: r.import_id,
    importRepo: r.import_origin_url ? repoLabel(r.import_origin_url) : null,
    assignee: r.assignee_id ? { id: r.assignee_id, name: r.assignee_name ?? "Unknown user" } : null,
    reviewDueAt: r.review_due_at,
    destinationNamespaceSlug: r.destination_slug,
  };
}

/** True if the caller has review authority anywhere (platform admin or any namespace admin). */
export function hasReviewScope(access: EffectiveAccess): boolean {
  return access.isPlatformAdmin || [...access.namespaceRoles.values()].includes("namespace_admin");
}

/** Batch size for the review queue's server-side pagination / infinite scroll (§8). */
export const REVIEW_PAGE_SIZE = 100;

const PROPOSAL_STATES: ProposalState[] = ["proposed", "under_review", "changes_requested", "awaiting_destination", "accepted", "rejected"];
function emptyStateCounts(): Record<ProposalState, number> {
  return { proposed: 0, under_review: 0, changes_requested: 0, awaiting_destination: 0, accepted: 0, rejected: 0 };
}

/** §70.3: the namespace whose reviewers act on a proposal now — SQL twin of `actingReviewNamespaceId`. */
const ACTING_NS_SQL = `(case when p.state = 'awaiting_destination' and p.destination_namespace_id is not null then p.destination_namespace_id else p.target_namespace_id end)`;

export interface ReviewQueuePage {
  items: ReviewQueueItem[];
  /** Opaque cursor for the next batch (`created_at_us|id`); null when there are no more. */
  nextCursor: string | null;
  /** Per-state totals across the caller's FULL review scope — independent of filter/cursor. */
  counts: Record<ProposalState, number>;
  /** Sum of `counts` (every proposal in scope, all states). */
  total: number;
}

/**
 * Reviewer queue: proposals the caller may review, scoped to their namespaces, **newest-first**
 * and **paginated** (a batch of `REVIEW_PAGE_SIZE`) so the UI can infinite-scroll any backlog (§8).
 * State filtering happens HERE (server-side) so each batch is N *matching* proposals — never N raw
 * rows then thinned client-side, which would make batches arrive partial/empty. `counts` is computed
 * over the unfiltered scope so the filter chips show real totals regardless of the active filter.
 */
export async function listReviewQueue(
  pool: Pool,
  access: EffectiveAccess,
  opts: {
    states?: readonly string[];
    cursor?: string | null;
    limit?: number;
    importId?: string | null;
    /** §65.5: `me` = assigned to the caller, `none` = unassigned. */
    assignee?: "me" | "none" | null;
    /** §65.5: reviewer-turn proposals past their due instant. */
    overdue?: boolean;
    /** §65.5: one namespace, by slug (outside the caller's scope → an empty list). */
    namespaceSlug?: string | null;
    /** The caller's user id — needed by `assignee: "me"`. */
    userId?: string | null;
  } = {},
): Promise<ReviewQueuePage> {
  const limit = Math.min(Math.max(opts.limit ?? REVIEW_PAGE_SIZE, 1), REVIEW_PAGE_SIZE);

  // Scope: platform admins review everything; otherwise only namespaces the caller administers.
  const scopeConds: string[] = [];
  const scopeParams: unknown[] = [];
  if (!access.isPlatformAdmin) {
    const nsIds = [...access.namespaceRoles.entries()].filter(([, r]) => r === "namespace_admin").map(([id]) => id);
    if (nsIds.length === 0) return { items: [], nextCursor: null, counts: emptyStateCounts(), total: 0 };
    scopeParams.push(nsIds);
    // §70.3: owner-stage proposals to the owner's reviewers, destination-stage ones to the destination's.
    scopeConds.push(`${ACTING_NS_SQL} = any($${scopeParams.length})`);
  }
  // §64.7: narrowed to one repository import — the counts and the tab badge follow the filter.
  if (opts.importId) {
    scopeParams.push(opts.importId);
    scopeConds.push(`p.import_id = $${scopeParams.length}::uuid`);
  }
  // §65.5: the assignee, overdue and namespace filters narrow the counts too, like `import=`.
  if (opts.assignee === "me") {
    if (!opts.userId) return { items: [], nextCursor: null, counts: emptyStateCounts(), total: 0 };
    scopeParams.push(opts.userId);
    scopeConds.push(`p.assignee_id = $${scopeParams.length}::uuid`);
  } else if (opts.assignee === "none") {
    scopeConds.push(`p.assignee_id is null`);
  }
  if (opts.overdue) {
    scopeConds.push(`p.state in ('proposed','under_review','awaiting_destination') and p.turn_due_at is not null and p.turn_due_at <= now()`);
  }
  if (opts.namespaceSlug) {
    scopeParams.push(opts.namespaceSlug);
    scopeConds.push(`${ACTING_NS_SQL} = (select id from namespaces where slug = $${scopeParams.length})`);
  }

  // Page query = scope + optional state filter + keyset cursor, NEWEST first.
  const conds = [...scopeConds];
  const params = [...scopeParams];
  const states = (opts.states ?? []).filter((s): s is ProposalState => (PROPOSAL_STATES as string[]).includes(s));
  if (states.length) {
    params.push(states);
    conds.push(`p.state = any($${params.length})`);
  }
  if (opts.cursor) {
    const sep = opts.cursor.lastIndexOf("|");
    if (sep > 0) {
      params.push(opts.cursor.slice(0, sep));
      const a = params.length;
      params.push(opts.cursor.slice(sep + 1));
      const b = params.length;
      // Strictly older than the cursor in (created_at desc, id desc) order — row-value comparison.
      conds.push(`(p.created_at, p.id) < ($${a}::timestamptz, $${b}::uuid)`);
    }
  }
  params.push(limit + 1); // +1 sentinel row tells us whether another batch exists.
  const where = conds.length ? `where ${conds.join(" and ")}` : "";
  const { rows } = await pool.query<QueueRow>(
    `${QUEUE_BASE_SELECT} ${where} order by p.created_at desc, p.id desc limit $${params.length}`,
    params,
  );
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows.at(-1);
  const nextCursor = hasMore && last ? `${last.created_at_us}|${last.id}` : null;

  // Per-state totals across the full reviewer scope (no state filter, no cursor) for the chips.
  const scopeWhere = scopeConds.length ? `where ${scopeConds.join(" and ")}` : "";
  const { rows: countRows } = await pool.query<{ state: ProposalState; n: string }>(
    `select p.state, count(*)::text as n from proposals p ${scopeWhere} group by p.state`,
    scopeParams,
  );
  const counts = emptyStateCounts();
  let total = 0;
  for (const r of countRows) {
    counts[r.state] = Number(r.n);
    total += Number(r.n);
  }

  return { items: pageRows.map(toQueueItem), nextCursor, counts, total };
}

/** A user's own submissions, all states, across all namespaces — NEWEST first (personal history,
 *  unlike the review queue's oldest-first action ordering). Powers the "Mine" tab (§8). */
export async function listMySubmissions(pool: Pool, userId: string, opts: { importId?: string | null } = {}): Promise<ReviewQueueItem[]> {
  // §64.7: `importId` narrows the list to one repository import.
  const rows = opts.importId
    ? (await pool.query<QueueRow>(`${QUEUE_BASE_SELECT} where p.submitted_by = $1 and p.import_id = $2::uuid order by p.created_at desc`, [userId, opts.importId])).rows
    : (await pool.query<QueueRow>(`${QUEUE_BASE_SELECT} where p.submitted_by = $1 order by p.created_at desc`, [userId])).rows;
  return rows.map(toQueueItem);
}

/** sha256 hex of bundle bytes (used by the upload endpoint when recording the artifact). */
export function bundleSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface ProposalRevisionView {
  revisionNo: number;
  payload: RevisionPayload;
  author: string;
  note: string | null;
  createdAt: string;
}

export interface ProposalDetail {
  id: string;
  state: ProposalState;
  targetNamespaceId: string;
  targetNamespaceSlug: string;
  targetSkillId: string | null;
  proposedSemver: string;
  submittedBy: string;
  decisionReason: string | null;
  materializedVersionId: string | null;
  createdAt: string;
  updatedAt: string;
  /** §29: the MCP client that submitted this, or null for a browser submission. */
  viaMcpClient: string | null;
  /** §37.4: 'content_risk' when this was a direct publish the content check routed to review. */
  routedReason: string | null;
  /** §44.8: the model that drafted the submitted files, or null. */
  aiDraftModel: string | null;
  revisions: ProposalRevisionView[];
  scanReport: { severity: string | null; status: string; findings: unknown; createdAt: string } | null;
  /** §49.2: why accept would answer 409 scan_pending right now, or null when the verdict is complete. */
  scanPendingReason: ScanVerdictReason | null;
  /** §41.3: the rules-only quality of the latest revision's report, computed on read; null until the quality scanner ran. */
  quality: { rulesScore: number; stars: number; findings: QualityFindingView[] } | null;
  /** §46.8: the AI pre-review of the latest revision — advisory, never read by the accept gate. */
  aiPrereview: PrereviewView | null;
  /**
   * §47.9: the policy check of the latest revision — enforced rules for everyone, shadow rules too
   * for reviewers — with `trips` (what accepting would need an override for, and the viewer's
   * authority over each) and `canRecheck` (the §46 re-run).
   */
  policy: (ProposalPolicyPayload & { trips: PolicyGateTripView[]; canRecheck: boolean }) | null;
  /**
   * `isReviewer` = may act at the CURRENT stage (§70.3: the destination's reviewers while it awaits
   * the destination); `canEdit` = may make a reviewer edit (the owner's reviewers, owner stage only).
   */
  caps: { isReviewer: boolean; isSubmitter: boolean; canEdit: boolean; canDelete: boolean };
  allowedActions: ProposalAction[];
  /** §70: the namespace this proposal moves the skill to, or null. */
  destination: { id: string; slug: string; displayName: string } | null;
  /** §70.3: the owner-stage approval of a move (who, when, which revision), or null. */
  ownerApproval: { by: string; at: string; revision: number | null } | null;
  /** The namespace whose reviewers act now (the destination at the destination stage). */
  actingNamespaceSlug: string;
  /**
   * Set when this NEW-skill proposal duplicates an existing skill the VIEWER can see (§8) — the
   * review page warns and links to it. Evaluated at the viewer's visibility, so a reviewer may see
   * a duplicate the proposer couldn't (and was therefore allowed to submit). Null for new versions.
   */
  duplicate: DuplicateMatch | null;
  /**
   * §8 slug match, review side: the active skills with this NEW-skill proposal's slug that the
   * VIEWER can see (open proposals only; never for a promotion). The submitter could not see them
   * when submitting (else it would have been a new version), so the reviewer is alerted and decides.
   */
  slugMatches: Omit<SlugMatch, "skillId">[];
  /**
   * NEW-VERSION proposals only: the target skill's CURRENT state (skill-level metadata + the
   * latest stable version's usage), so the review page can show an explicit old → new diff of
   * what accepting would change (§8). Null for new-skill proposals.
   */
  targetSkillCurrent: TargetSkillCurrent | null;
  /** §64.7: the repository import this proposal came from, or null. */
  import: { id: string; repo: string; originUrl: string; ref: string; commit: string | null; others: number } | null;
  /** §65.6: the advisory assignee and what the viewer may do about it. */
  assignment: AssignmentView;
  /** §65.6: the reviewer turn's target and due instant, or null (no target / not the reviewer turn). */
  reviewTarget: ReviewTargetView | null;
  /** §74.11: where this reviewer may move a new-skill proposal (empty for anyone else, or once decided). */
  moveTargets: MoveTargetView[];
  /** §74.6: the contribution policy (members only) narrowed `moveTargets` to the proposer's namespaces. */
  moveTargetsLimited: boolean;
}

/** The target skill's live state, for the review page's old → new metadata diff (§8). */
export interface TargetSkillCurrent {
  title: string;
  description: string;
  toolHarness: string;
  categories: string[];
  /** The latest stable version's usage examples (the re-version baseline); null if none. */
  usageExamples: string | null;
  /** Latest stable semver — what "Keep current files" reuses; null when nothing stable is live. */
  latestStable: string | null;
  /** The skill's current icon (§33), for the review page's old → new icon diff. */
  iconSha256: string | null;
  iconEmoji: string | null;
  /** §42: the skill's frozen visibility and its current grantee namespace ids (the share diff). */
  visibility: "org" | "namespace";
  sharedNamespaceIds: string[];
  /** §70: the skill's CURRENT owner — the move diff's "from", and the propose form's pre-fill. */
  namespaceId: string;
  namespaceSlug: string;
}

/**
 * Full proposal view for the detail page / review dashboard, including revisions and the
 * ingest-time scan report (looked up by the latest revision's artifact key). Returns null
 * if the proposal does not exist OR the caller may not view it (reviewer or submitter only)
 * — callers should 404 either way to avoid leaking existence of restricted proposals.
 */
export async function getProposalDetail(
  pool: Pool,
  id: string,
  access: EffectiveAccess,
  actorUserId: string,
): Promise<ProposalDetail | null> {
  const { rows } = await pool.query<{
    id: string;
    state: ProposalState;
    target_namespace_id: string;
    namespace_slug: string;
    target_skill_id: string | null;
    proposed_semver: string;
    submitted_by: string;
    decision_reason: string | null;
    materialized_version_id: string | null;
    created_at: string;
    updated_at: string;
    via_mcp_client: string | null;
    routed_reason: string | null;
    ai_draft_model: string | null;
    destination_namespace_id: string | null;
    dest_slug: string | null;
    dest_name: string | null;
    owner_accepted_by_name: string | null;
    owner_accepted_at: string | null;
    owner_accepted_revision: number | null;
  }>(
    `select p.id, p.state, p.target_namespace_id, n.slug as namespace_slug, p.target_skill_id,
            p.proposed_semver, p.submitted_by, p.decision_reason, p.materialized_version_id,
            p.created_at, p.updated_at, p.via_mcp_client, p.routed_reason, p.ai_draft_model,
            p.destination_namespace_id, dn.slug as dest_slug, dn.display_name as dest_name,
            case when p.owner_accepted_by is not null then ${nameSql("oa.display_name", "oa.email")} end as owner_accepted_by_name,
            p.owner_accepted_at, p.owner_accepted_revision
       from proposals p join namespaces n on n.id = p.target_namespace_id
       left join namespaces dn on dn.id = p.destination_namespace_id
       left join users oa on oa.id = p.owner_accepted_by
      where p.id = $1`,
    [id],
  );
  const p = rows[0];
  if (!p) return null;

  // §70.3: the owner's reviewers read it throughout; the destination's from the owner's accept on.
  const moveRef = { state: p.state, targetNamespaceId: p.target_namespace_id, destinationNamespaceId: p.destination_namespace_id };
  const actingNamespaceId = actingReviewNamespaceId(moveRef);
  const caps = {
    isReviewer: canActOnProposal(access, moveRef),
    isSubmitter: p.submitted_by === actorUserId,
    canEdit: p.state !== AWAITING_DESTINATION && canReviewNamespace(access, p.target_namespace_id),
    // Housekeeping delete stays with the owner's reviewers (§8, §70.3).
    canDelete: canReviewNamespace(access, p.target_namespace_id),
  };
  if (!canViewProposalAsReviewer(access, moveRef) && !caps.isSubmitter) return null; // not authorized to view

  const { rows: revRows } = await pool.query<{
    revision_no: number;
    payload: RevisionPayload;
    author: string;
    note: string | null;
    created_at: string;
  }>(
    `select revision_no, payload, author, note, created_at
       from proposal_revisions where proposal_id = $1 order by revision_no asc`,
    [id],
  );
  const revisions = revRows.map((r) => ({
    revisionNo: r.revision_no,
    payload: r.payload,
    author: r.author,
    note: r.note,
    createdAt: r.created_at,
  }));

  // Scan report. Hosted: keyed to the uploaded artifact (recorded at upload, pre-accept).
  // Pointer: keyed to the proposal by the worker's pre-scan loop (no artifact exists pre-accept);
  // until that runs it's reported as `pending` so the UI doesn't say a misleading "not scanned".
  let scanReport: ProposalDetail["scanReport"] = null;
  const latest = revisions.at(-1);
  const latestKey = latest?.payload.artifactObjectKey;
  if (latestKey) {
    const { rows: srows } = await pool.query<{ severity: string | null; status: string; findings: unknown; created_at: string }>(
      `select severity, status, findings, created_at from scan_reports
        where subject_type = 'artifact' and subject_id = $1 order by created_at desc limit 1`,
      [latestKey],
    );
    if (srows[0]) scanReport = { severity: srows[0].severity, status: srows[0].status, findings: srows[0].findings, createdAt: srows[0].created_at };
  } else if (latest?.payload.pointer) {
    const { rows: srows } = await pool.query<{ severity: string | null; status: string; findings: unknown; created_at: string }>(
      `select severity, status, findings, created_at from scan_reports
        where subject_type = 'proposal' and subject_id = $1 order by created_at desc limit 1`,
      [p.id],
    );
    scanReport = srows[0]
      ? { severity: srows[0].severity, status: srows[0].status, findings: srows[0].findings, createdAt: srows[0].created_at }
      : { severity: null, status: "pending", findings: [], createdAt: p.created_at };
  }

  const allowedActions = (Object.keys(TRANSITIONS) as ProposalAction[]).filter(
    (a) => canPerform(a, p.state, caps, { move: !!p.destination_namespace_id }).ok,
  );

  // Duplicate alert (§8): only for NEW-skill proposals, evaluated at the VIEWER's visibility so a
  // reviewer is warned even about a duplicate the proposer couldn't see (and was allowed to submit).
  let duplicate: DuplicateMatch | null = null;
  {
    const lp = latest?.payload;
    if (lp) {
      // New skill: full identity. New version: content-only, excluding the target skill (it
      // legitimately reuses its own identity) — flags only content identical to a DIFFERENT skill.
      duplicate = await findDuplicateSkill(
        access,
        p.target_skill_id
          ? { contentSha256: lp.contentSha256, excludeSkillId: p.target_skill_id }
          : {
              slug: lp.metadata?.skillSlug,
              pointer: lp.pointer ? { url: lp.pointer.url, subdir: lp.pointer.subdir } : null,
              contentSha256: lp.contentSha256,
            },
        pool,
      );
    }
  }

  // Slug-match alert (§8): open NEW-skill proposals only (once accepted, the skill matches itself),
  // promotions exempt; at the VIEWER's visibility, like the duplicate alert above.
  let slugMatches: Omit<SlugMatch, "skillId">[] = [];
  {
    const lp = latest?.payload;
    const open = p.state === "proposed" || p.state === "under_review" || p.state === "changes_requested" || p.state === AWAITING_DESTINATION;
    if (lp && open && !p.target_skill_id && !lp.promotedFromSkillVersionId) {
      slugMatches = (await findSlugMatches(access, lp.metadata?.skillSlug, pool)).map(publicMatch);
    }
  }

  // New-version proposals: the target skill's current state, for the review page's
  // old → new diff of what accepting would change (§8).
  let targetSkillCurrent: TargetSkillCurrent | null = null;
  if (p.target_skill_id) {
    const { rows: srows } = await pool.query<{
      title: string; description: string; tool_harness: string; categories: string[] | null;
      icon_sha256: string | null; icon_emoji: string | null; visibility: "org" | "namespace"; shared_namespace_ids: string[];
      namespace_id: string; ns_slug: string;
    }>(
      `select s.title, s.description, s.tool_harness, s.icon_sha256, s.icon_emoji, s.visibility,
              s.namespace_id, (select slug from namespaces where id = s.namespace_id) as ns_slug,
              coalesce((select array_agg(c.name order by c.name) from skill_categories sc
                          join categories c on c.id = sc.category_id
                         where sc.skill_id = s.id), '{}') as categories,
              coalesce((select array_agg(g.namespace_id::text) from skill_namespace_grants g where g.skill_id = s.id), '{}') as shared_namespace_ids
         from skills s where s.id = $1`,
      [p.target_skill_id],
    );
    const s = srows[0];
    if (s) {
      const { rows: vrows } = await pool.query<{ semver: string; usage_examples: string | null }>(
        `select semver, usage_examples from skill_versions where skill_id = $1 and status = 'active'`,
        [p.target_skill_id],
      );
      const latestStable = resolveLatest(vrows.map((v) => v.semver));
      targetSkillCurrent = {
        title: s.title,
        description: s.description,
        toolHarness: s.tool_harness,
        categories: s.categories ?? [],
        usageExamples: latestStable ? vrows.find((v) => v.semver === latestStable)?.usage_examples ?? null : null,
        latestStable,
        iconSha256: s.icon_sha256,
        iconEmoji: s.icon_emoji,
        visibility: s.visibility,
        sharedNamespaceIds: s.shared_namespace_ids ?? [],
        namespaceId: s.namespace_id,
        namespaceSlug: s.ns_slug,
      };
    }
  }

  // §74.11: a reviewer of an open NEW-skill proposal (never a promotion) may move it elsewhere.
  let moveTargets: MoveTargetView[] = [];
  let moveTargetsLimited = false;
  if (
    !p.target_skill_id &&
    !latest?.payload.promotedFromSkillVersionId &&
    RETARGETABLE_STATES.includes(p.state) &&
    canReviewNamespace(access, p.target_namespace_id)
  ) {
    const proposer = await resolveUserAccessById(p.submitted_by);
    const proposalsOpen = await getProposalsOpen(pool);
    moveTargetsLimited = !proposalsOpen;
    moveTargets = await listMoveTargets(pool, {
      access,
      proposerAccess: proposer.userId ? proposer : null,
      proposalsOpen,
      currentNamespaceId: p.target_namespace_id,
      slug: latest?.payload.metadata?.skillSlug ?? "",
    });
  }

  return {
    id: p.id,
    state: p.state,
    targetNamespaceId: p.target_namespace_id,
    targetNamespaceSlug: p.namespace_slug,
    targetSkillId: p.target_skill_id,
    proposedSemver: p.proposed_semver,
    submittedBy: p.submitted_by,
    decisionReason: p.decision_reason,
    materializedVersionId: p.materialized_version_id,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    viaMcpClient: p.via_mcp_client,
    routedReason: p.routed_reason,
    aiDraftModel: p.ai_draft_model,
    revisions,
    scanReport,
    scanPendingReason: (() => {
      const v = scanVerdict(
        scanReport && scanReport.status !== "pending" ? { status: scanReport.status, findings: Array.isArray(scanReport.findings) ? (scanReport.findings as ScanFinding[]) : [] } : null,
        { avRequired: avRequired() },
      );
      return v.complete ? null : v.reason;
    })(),
    quality: scanReport && scanReport.status !== "pending" && scanReport.status !== "unreachable" && scanReport.status !== "source_changed" ? proposalQuality(scanReport.findings) : null,
    aiPrereview: await proposalPrereview(
      pool,
      { id: p.id, state: p.state, targetNamespaceId: actingNamespaceId, revision: latest?.revisionNo ?? null, scanFindings: scanReport?.findings ?? [] },
      access,
    ),
    policy: await proposalPolicyView(pool, { id: p.id, namespaceId: actingNamespaceId }, access, caps.isReviewer),
    caps,
    allowedActions,
    destination: p.destination_namespace_id && p.dest_slug
      ? { id: p.destination_namespace_id, slug: p.dest_slug, displayName: p.dest_name ?? p.dest_slug }
      : null,
    ownerApproval: p.owner_accepted_at
      ? { by: p.owner_accepted_by_name ?? "Unknown user", at: p.owner_accepted_at, revision: p.owner_accepted_revision }
      : null,
    actingNamespaceSlug: actingNamespaceId === p.destination_namespace_id && p.dest_slug ? p.dest_slug : p.namespace_slug,
    duplicate,
    slugMatches,
    targetSkillCurrent,
    import: await proposalImportView(pool, p.id),
    ...((await proposalAssignmentView(pool, p.id, access, actorUserId)) ?? {
      assignment: { assignee: null, assignedAt: null, canAssign: false, canSelfAssign: false, viewerId: actorUserId },
      reviewTarget: null,
    }),
    moveTargets,
    moveTargetsLimited,
  };
}

/**
 * §64.7: the repository import a proposal came from — its repo, ref, pinned commit and how many
 * other proposals it holds — or null. Every proposal of an import shares one namespace, so whoever
 * may open this one (a reviewer of that namespace, or the submitter) may open all of them.
 */
async function proposalImportView(db: Pool, proposalId: string): Promise<ProposalDetail["import"]> {
  const { rows } = await db.query<{ id: string; origin_url: string; ref: string; commit: string | null; others: string }>(
    `select pi.id, pi.origin_url, pi.ref, pi.commit,
            -- §74.6: a proposal moved to another namespace keeps its chip but leaves N.
            (select count(*) from proposals o where o.import_id = pi.id and o.id <> p.id and o.target_namespace_id = pi.target_namespace_id)::text as others
       from proposals p join proposal_imports pi on pi.id = p.import_id
      where p.id = $1`,
    [proposalId],
  );
  const r = rows[0];
  return r ? { id: r.id, repo: repoLabel(r.origin_url), originUrl: r.origin_url, ref: r.ref, commit: r.commit, others: Number(r.others) } : null;
}
