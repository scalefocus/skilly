// Live-DB integration test for §78 — proposal versions and skill slugs on write, and the accept
// re-check of stored values. Gated by SKILLY_DB_E2E=1:
//
//   SKILLY_DB_E2E=1 DATABASE_URL=postgres://… pnpm --filter @skilly/web test:db
//
// Covers: the createProposal / materializeVersion guards, the server-set slug of a new-version
// proposal and of every later revision (revise, resubmit, reviewer edit), resubmit with an
// invalid version, accept of a proposal whose STORED version or slug is not valid (hosted and
// pointer — and that it can still be sent back and rejected), and directPublish's own checks.
// Data is committed under a per-run key; nothing is deleted (audit rows keep their actors).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { InvalidVersionError, INVALID_SLUG_CODE, INVALID_VERSION_CODE, type EffectiveAccess, type Role } from "@skilly/shared";
import { pool } from "./db";
import {
  createProposal,
  directPublish,
  findVisibleTargetSkill,
  lockRevisionSlug,
  materializeVersion,
  performProposalAction,
  type ProposalMetadata,
  type RevisionPayload,
} from "./proposals";
import { inTransaction } from "./grants";

const enabled = process.env.SKILLY_DB_E2E === "1";
const K = `sid${Date.now().toString(36)}`;
/** The payload of the December 2026 report. */
const REPORT_PAYLOAD = `1.0.0"; filename*=UTF-8''x.html; y="`;
const HOSTILE_SLUG = `x"; filename*=UTF-8''evil.html; y="`;

after(async () => {
  if (enabled) await pool.end();
});

const platform: EffectiveAccess = { isPlatformAdmin: true, namespaceRoles: new Map() };
const access = (roles: [string, Role][] = []): EffectiveAccess => ({ isPlatformAdmin: false, namespaceRoles: new Map(roles) });

async function mkNs(slug: string, requireReview = true): Promise<string> {
  return (await pool.query<{ id: string }>(`insert into namespaces (slug, display_name, require_review) values ($1, $1, $2) returning id`, [slug, requireReview])).rows[0]!.id;
}
async function mkUser(key: string): Promise<string> {
  return (await pool.query<{ id: string }>(`insert into users (entra_object_id, email, display_name) values ($1, $2, $1) returning id`, [key, `${key}@org`])).rows[0]!.id;
}
function meta(slug: string, extra: Partial<ProposalMetadata> = {}): ProposalMetadata {
  return { skillSlug: slug, title: `${slug} title`, description: "§78 fixture", toolHarness: "generic", visibility: "org", categories: [], usageExamples: null, ...extra };
}
const hosted = (owner: string, m: ProposalMetadata, tag = "p"): RevisionPayload => ({
  metadata: m,
  artifactObjectKey: `uploads/${owner}/${K}-${tag}-${Math.random().toString(36).slice(2)}.bundle`,
  artifactSha256: `a-${tag}`,
  contentSha256: `c-${tag}-${Math.random()}`,
});
const pointer = (m: ProposalMetadata): RevisionPayload => ({ metadata: m, pointer: { url: "https://example.com/org/repo.git", ref: "main" } });

async function mkSkill(ns: string, owner: string, slug: string): Promise<string> {
  return inTransaction(async (client) => {
    const r = await materializeVersion(client, {
      targetNamespaceId: ns, targetSkillId: null, semver: "1.0.0", submittedBy: owner, actorUserId: owner, via: "proposal_accept",
      payload: hosted(owner, meta(slug), "skill"),
    });
    return r.skillId;
  });
}
const act = (proposalId: string, action: Parameters<typeof performProposalAction>[1]["action"], actor: string, a: EffectiveAccess, extra: Partial<Parameters<typeof performProposalAction>[1]> = {}) =>
  performProposalAction(pool, { proposalId, action, actorUserId: actor, access: a, ...extra });
async function accept(proposalId: string, actor: string) {
  const rev = (await pool.query<{ max: number }>(`select max(revision_no)::int as max from proposal_revisions where proposal_id = $1`, [proposalId])).rows[0]!.max;
  return act(proposalId, "accept", actor, platform, { expectedRevisionNo: rev });
}
async function state(proposalId: string) {
  return (await pool.query<{ state: string; semver: string; revs: number; slug: string | null }>(
    `select p.state, p.proposed_semver as semver,
            (select count(*)::int from proposal_revisions r where r.proposal_id = p.id) as revs,
            (select r.payload->'metadata'->>'skillSlug' from proposal_revisions r where r.proposal_id = p.id order by r.revision_no desc limit 1) as slug
       from proposals p where p.id = $1`,
    [proposalId],
  )).rows[0]!;
}
const skillsNamed = async (slug: string): Promise<number> =>
  (await pool.query<{ n: number }>(`select count(*)::int as n from skills where slug = $1`, [slug])).rows[0]!.n;

/** One namespace, a reviewer and a proposer — created once, on first use. */
let worldP: Promise<{ A: string; reviewer: string; proposer: string }> | null = null;
const world = () =>
  (worldP ??= (async () => ({
    A: await mkNs(`${K}-a`),
    reviewer: await mkUser(`${K}-rev`),
    proposer: await mkUser(`${K}-prop`),
  }))());

test("§78.3 createProposal refuses a version that is not in normal form, and inserts nothing", { skip: !enabled }, async () => {
  const { A } = await world();
  const lonely = await mkUser(`${K}-guard`);
  for (const bad of [REPORT_PAYLOAD, "1.2", "v1.0.0", " 1.0.0", "1.0.0\n", `1.0.0-${"a".repeat(59)}`]) {
    await assert.rejects(
      createProposal(pool, { submittedByUserId: lonely, targetNamespaceId: A, proposedSemver: bad, payload: hosted(lonely, meta(`${K}-guard`)) }),
      InvalidVersionError,
      JSON.stringify(bad),
    );
  }
  const n = (await pool.query<{ n: number }>(`select count(*)::int as n from proposals where submitted_by = $1`, [lonely])).rows[0]!.n;
  assert.equal(n, 0, "nothing was stored");
});

test("§78.4 a new-version proposal is stored with the target skill's slug, whatever was sent", { skip: !enabled }, async () => {
  const { A, reviewer, proposer } = await world();
  const slug = `${K}-tool`;
  const skillId = await mkSkill(A, reviewer, slug);

  const target = await findVisibleTargetSkill(pool, platform, A, slug);
  assert.equal(target?.slug, slug, "the stored slug comes back with the target");
  assert.equal(await findVisibleTargetSkill(pool, platform, A, ["x"] as unknown as string), null, "a non-string slug addresses nothing");

  // One staged artifact for every revision below: only the metadata changes, so no revise
  // supersedes a staged object (which would reach for the object store).
  const files = hosted(proposer, meta(slug), "nv");
  const { id } = await createProposal(pool, {
    submittedByUserId: proposer, targetNamespaceId: A, targetSkillId: skillId, proposedSemver: "1.1.0",
    payload: { ...files, metadata: meta(HOSTILE_SLUG, { whatChanged: "Better parsing." }) },
  });
  assert.equal((await state(id)).slug, slug);

  // Every later revision of a new-version proposal carries the skill's slug too.
  const revised = await act(id, "revise", proposer, access(), { newPayload: { ...files, metadata: meta("another-slug", { whatChanged: "Even better parsing." }) } });
  assert.equal(revised.ok, true, JSON.stringify(revised));
  assert.equal((await state(id)).slug, slug);
  const locked = await lockRevisionSlug(pool, { id, target_skill_id: skillId }, hosted(proposer, meta(HOSTILE_SLUG)));
  assert.equal(locked.metadata.skillSlug, slug);
});

test("§78.4 revise, a reviewer's edit and resubmit never change a new-skill proposal's slug", { skip: !enabled }, async () => {
  const { A, reviewer, proposer } = await world();
  const slug = `${K}-fresh`;
  const files = hosted(proposer, meta(slug), "ns"); // one staged artifact; only metadata changes below
  const withMeta = (m: ProposalMetadata): RevisionPayload => ({ ...files, metadata: m });
  const { id } = await createProposal(pool, { submittedByUserId: proposer, targetNamespaceId: A, proposedSemver: "1.0.0", payload: files });

  const revised = await act(id, "revise", proposer, access(), { newPayload: withMeta(meta("revised-slug", { title: "revised title" })) });
  assert.equal(revised.ok, true, JSON.stringify(revised));
  assert.deepEqual({ slug: (await state(id)).slug, revs: (await state(id)).revs }, { slug, revs: 2 }, "revise");

  const edited = await act(id, "start_review", reviewer, platform, { newPayload: withMeta(meta(HOSTILE_SLUG, { title: "reviewer title" })) });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.deepEqual({ slug: (await state(id)).slug, revs: (await state(id)).revs }, { slug, revs: 3 }, "reviewer edit");

  assert.equal((await act(id, "request_changes", reviewer, platform, { note: "please fix" })).ok, true);

  // §78.3: a resubmit with a version that is not in normal form changes nothing.
  for (const bad of ["1.0", REPORT_PAYLOAD, " 1.0.1"]) {
    const r = await act(id, "resubmit", proposer, access(), { newSemver: bad, newPayload: withMeta(meta(slug, { title: "resubmitted" })) });
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(!r.ok && r.status, 422);
    assert.equal(!r.ok && r.code, INVALID_VERSION_CODE);
    assert.deepEqual(await state(id), { state: "changes_requested", semver: "1.0.0", revs: 3, slug }, `unchanged after ${JSON.stringify(bad)}`);
  }

  const resubmitted = await act(id, "resubmit", proposer, access(), { newSemver: "1.0.1", newPayload: withMeta(meta("resubmitted-slug", { title: "resubmitted" })) });
  assert.equal(resubmitted.ok, true, JSON.stringify(resubmitted));
  assert.deepEqual(await state(id), { state: "under_review", semver: "1.0.1", revs: 4, slug });
});

test("§78.5 accept refuses a stored version that is not valid — hosted and pointer — and publishes nothing", { skip: !enabled }, async () => {
  const { A, reviewer, proposer } = await world();
  const cases: [string, (m: ProposalMetadata) => RevisionPayload, string][] = [
    ["hosted-payload", (m) => hosted(proposer, m, "acc"), REPORT_PAYLOAD],
    ["hosted-padded", (m) => hosted(proposer, m, "acc"), "1.0.0 "],
    ["pointer-payload", pointer, REPORT_PAYLOAD],
    ["pointer-short", pointer, "1.2"],
  ];
  for (const [name, mk, stored] of cases) {
    const slug = `${K}-acc-${name}`;
    const files = mk(meta(slug));
    const { id } = await createProposal(pool, { submittedByUserId: proposer, targetNamespaceId: A, proposedSemver: "1.0.0", payload: files });
    // A row from before versions were validated on write.
    await pool.query(`update proposals set proposed_semver = $2, state = 'under_review' where id = $1`, [id, stored]);

    const r = await accept(id, reviewer);
    assert.equal(r.ok, false, name);
    assert.equal(!r.ok && r.status, 422, name);
    assert.equal(!r.ok && r.code, INVALID_VERSION_CODE, name);
    assert.ok(!r.ok && !r.error.includes("x.html") && !r.error.includes(stored), `${name}: the message never repeats the stored value`);
    assert.equal(await skillsNamed(slug), 0, `${name}: no skill was created`);
    assert.equal((await state(id)).state, "under_review", `${name}: the proposal is unchanged`);
    const queued = (await pool.query<{ n: number }>(`select count(*)::int as n from pending_mirrors where created_by = $1`, [proposer])).rows[0]!.n;
    assert.equal(queued, 0, `${name}: nothing was queued for the mirror`);

    if (name === "hosted-payload") {
      // It can still be sent back; once the proposer resubmits a valid version, the check passes
      // (the accept then meets the ordinary scan gate — this fixture has no scan report).
      assert.equal((await act(id, "request_changes", reviewer, platform, { note: "fix the version" })).ok, true);
      const fixed = await act(id, "resubmit", proposer, access(), { newSemver: "1.0.1", newPayload: { ...files, metadata: meta(slug, { title: "fixed" }) } });
      assert.equal(fixed.ok, true, JSON.stringify(fixed));
      const again = await accept(id, reviewer);
      assert.ok(again.ok || again.code !== INVALID_VERSION_CODE, "a resubmitted valid version passes the re-check");
    } else {
      // …or closed.
      const rejected = await act(id, "reject", reviewer, platform, { note: "not valid" });
      assert.equal(rejected.ok, true, JSON.stringify(rejected));
      assert.equal((await state(id)).state, "rejected");
    }
  }
});

test("§78.5 accept refuses to create a skill whose stored slug is not valid; a promotion is not checked", { skip: !enabled }, async () => {
  const { A, reviewer, proposer } = await world();
  for (const badSlug of [`${K}_Bad_Slug`, `${K}-${HOSTILE_SLUG}`]) {
    const { id } = await createProposal(pool, { submittedByUserId: proposer, targetNamespaceId: A, proposedSemver: "1.0.0", payload: hosted(proposer, meta(badSlug), "slug") });
    await pool.query(`update proposals set state = 'under_review' where id = $1`, [id]);
    const r = await accept(id, reviewer);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.status, 422);
    assert.equal(!r.ok && r.code, INVALID_SLUG_CODE);
    assert.ok(!r.ok && !r.error.includes("evil.html") && !r.error.includes(badSlug));
    assert.equal(await skillsNamed(badSlug), 0);
    assert.equal((await state(id)).state, "under_review");
    assert.equal((await act(id, "reject", reviewer, platform, { note: "bad slug" })).ok, true, "it can be rejected");
  }

  // A promotion carries a slug the server read from its source skill — never refused here.
  const sourceSlug = `${K}-promo-src`;
  const source = await mkSkill(A, reviewer, sourceSlug);
  const version = (await pool.query<{ id: string }>(`select id from skill_versions where skill_id = $1`, [source])).rows[0]!.id;
  const B = await mkNs(`${K}-b`);
  const { id: promo } = await createProposal(pool, {
    submittedByUserId: proposer, targetNamespaceId: B, proposedSemver: "1.0.0",
    payload: { ...hosted(proposer, meta(`${K}_Legacy_Slug`), "promo"), promotedFromSkillVersionId: version },
  });
  await pool.query(`update proposals set state = 'under_review' where id = $1`, [promo]);
  const p = await accept(promo, reviewer);
  assert.ok(p.ok || p.code !== INVALID_SLUG_CODE, "a promotion is not refused for its slug");
});

test("§78.5 directPublish checks its own input before it creates anything", { skip: !enabled }, async () => {
  const D = await mkNs(`${K}-direct`, false);
  const member = await mkUser(`${K}-mem`);
  const asMember = access([[D, "namespace_member"]]);
  const publish = (semver: string, slug: unknown, namespaceSlug = `${K}-direct`) =>
    directPublish(pool, { access: asMember, actorUserId: member, namespaceSlug, semver, payload: hosted(member, meta(slug as string), "dp") });

  for (const bad of [REPORT_PAYLOAD, "1.2", " 1.0.0"]) {
    const r = await publish(bad, `${K}-dp`);
    assert.deepEqual([r.ok, !r.ok && r.status, !r.ok && r.code], [false, 422, INVALID_VERSION_CODE], JSON.stringify(bad));
  }
  // The version is judged on the request alone — before the namespace is even looked up.
  const nowhere = await publish("nope", `${K}-dp`, `${K}-no-such-namespace`);
  assert.equal(!nowhere.ok && nowhere.code, INVALID_VERSION_CODE);

  for (const badSlug of [HOSTILE_SLUG, `${K}_Under`, `${K}-UPPER`, "", undefined, 7]) {
    const r = await publish("1.0.0", badSlug);
    assert.deepEqual([r.ok, !r.ok && r.status, !r.ok && r.code], [false, 422, INVALID_SLUG_CODE], JSON.stringify(badSlug));
  }
  const created = (await pool.query<{ n: number }>(`select count(*)::int as n from skills where namespace_id = $1`, [D])).rows[0]!.n;
  assert.equal(created, 0, "nothing was created");
  const versions = (await pool.query<{ n: number }>(`select count(*)::int as n from skill_versions where created_by = $1`, [member])).rows[0]!.n;
  assert.equal(versions, 0);
  const queued = (await pool.query<{ n: number }>(`select count(*)::int as n from pending_mirrors where created_by = $1`, [member])).rows[0]!.n;
  assert.equal(queued, 0, "nothing was queued for the mirror");
  const routed = (await pool.query<{ n: number }>(`select count(*)::int as n from proposals where submitted_by = $1`, [member])).rows[0]!.n;
  assert.equal(routed, 0, "and nothing was routed to review");
});

test("§78.5 materializeVersion never puts a version that is not in normal form on either path", { skip: !enabled }, async () => {
  const { A, reviewer } = await world();
  for (const [name, mk] of [["hosted", (m: ProposalMetadata) => hosted(reviewer, m, "mat")], ["pointer", pointer]] as const) {
    const slug = `${K}-mat-${name}`;
    await assert.rejects(
      inTransaction((client) =>
        materializeVersion(client, { targetNamespaceId: A, targetSkillId: null, semver: "1.0.0 ", submittedBy: reviewer, actorUserId: reviewer, via: "proposal_accept", payload: mk(meta(slug)) }),
      ),
      InvalidVersionError,
      name,
    );
    assert.equal(await skillsNamed(slug), 0, `${name}: nothing was written`);
  }
});
