// Live-DB integration test for the user activity overview (SKILLY_SPEC.md §76). Gated behind
// SKILLY_DB_E2E=1 (see admin.dbtest.ts for the run recipe; needs migrations through 0115).
//
//   SKILLY_DB_E2E=1 DATABASE_URL=postgres://… node --import tsx --test src/lib/userOverview.dbtest.ts
//
// Covers §76.13's integration list: the gate (401 / 403 before the id / 404 unknown and erased /
// inactive allowed), every header count and list against seeded rows, direct chats (peers and
// counts, never a body), the hidden rules, follows as two numbers, the two audit rows, the export
// (complete lists, the cap, no token / IP / user agent), the audit `actor` filter and the card's
// `erased` field.
//
// DB test files run in parallel on one database, so every assertion is scoped to this file's own
// rows: the SUBJECT is a fresh account per run (exact counts are safe, and it is deleted at the
// end — it is only ever an audit TARGET, which is text, never an actor). The users that write
// audit rows as ACTOR (viewer, reviewer) are fixed and never deleted: audit_log is append-only and
// its actor is a foreign key. Their assertions are relative to this run's own rows.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { EffectiveAccess } from "@skilly/shared";
import { ACHIEVEMENTS } from "@skilly/shared/achievements";
import { OVERVIEW_EXPORTED_ACTION, OVERVIEW_LISTS, OVERVIEW_SECTIONS, OVERVIEW_VIEWED_ACTION, type OverviewListKey } from "@skilly/shared/user-overview";
import { pool } from "./db";
import { appendAudit, isAuditActorId, listAudit } from "./audit";
import { getUserCard } from "./directory";
import {
  authorizeOverview,
  exportUserOverview,
  findUserForPicker,
  getOverviewList,
  getUserOverview,
  openOverview,
  overviewExportCounts,
  recordOverviewExport,
  recordOverviewView,
} from "./userOverview";

const enabled = process.env.SKILLY_DB_E2E === "1";
const rid = randomUUID().slice(0, 8);

type Access = EffectiveAccess & { userId: string | null };
const admin = (userId: string): Access => ({ userId, isPlatformAdmin: true, namespaceRoles: new Map() });

// Things that must never reach a response (§76.1 decisions 5 and 9).
const DM_SENT = `SECRET-DM-BODY-${rid}`;
const DM_RECEIVED = `PEER-SECRET-${rid}`;
const CLIENT_IP = "203.0.113.9";
const CLIENT_UA = `ov-agent-${rid}/1`;
const HIDDEN_TITLE = `Hidden Title ${rid}`;
const VOTED_IDEA = `Ov published idea ${rid}`;

const fx = {
  ns: "", group: "", viewer: "", reviewer: "", peer: "", follower: "",
  subject: "", hidden: "", inactive: "", erased: "",
  skillA: "", skillB: "", p1: "", p2: "", p3: "", r1: "", r2: "", idea1: "", idea2: "",
  m1: "", m2: "", tokenHash: "", ghostProposal: randomUUID(),
  conversations: [] as string[], collection: "", client: "",
};

const q1 = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> =>
  (await pool.query<T>(sql, params)).rows[0]!;

/** A user that is upserted and LEFT IN PLACE (an audit actor, or a peer other runs may reference). */
async function fixedUser(oid: string, name: string): Promise<string> {
  return (await q1<{ id: string }>(
    `insert into users (entra_object_id, email, display_name) values ($1,$2,$3)
     on conflict (entra_object_id) do update set email = excluded.email, display_name = excluded.display_name returning id`,
    [oid, `${oid}@org`, name],
  )).id;
}

/** A fresh account for this run only. */
async function freshUser(tag: string): Promise<string> {
  const oid = `ov-${tag}-${rid}`;
  return (await q1<{ id: string }>(
    `insert into users (entra_object_id, email, display_name) values ($1,$2,$3) returning id`,
    [oid, `${oid}@org`, `Ov ${tag} ${rid}`],
  )).id;
}

async function ctxFor(subjectId: string, viewerId = fx.viewer) {
  const gate = await authorizeOverview(admin(viewerId), subjectId);
  assert.equal(gate.ok, true, `gate opens for ${subjectId}`);
  if (!gate.ok) throw new Error("unreachable");
  return gate.ctx;
}

const list = async (subjectId: string, key: OverviewListKey, limit = 100, offset = 0) =>
  getOverviewList(await ctxFor(subjectId), key, limit, offset);

before(async () => {
  if (!enabled) return;

  fx.ns = (await q1<{ id: string }>(
    `insert into namespaces (slug, display_name, require_review) values ('ov-ns','Overview NS',true)
     on conflict (slug) do update set display_name = excluded.display_name returning id`,
  )).id;
  fx.group = (await q1<{ id: string }>(
    `insert into groups (entra_object_id, display_name) values ('ov-group-oid','Ov Admins')
     on conflict (entra_object_id) do update set display_name = excluded.display_name returning id`,
  )).id;
  await pool.query(
    `insert into role_mappings (group_id, namespace_id, role)
     select $1, $2, 'namespace_admin' where not exists
       (select 1 from role_mappings where group_id = $1 and namespace_id = $2 and role = 'namespace_admin')`,
    [fx.group, fx.ns],
  );

  fx.viewer = await fixedUser("ov-viewer-oid", "Ov Viewer");
  fx.reviewer = await fixedUser("ov-reviewer-oid", "Ov Reviewer");
  fx.peer = await fixedUser("ov-peer-oid", "Ov Peer");
  fx.follower = await fixedUser("ov-follower-oid", "Ov Follower Person");

  fx.subject = await freshUser("subject");
  await pool.query(
    `update users set job_title = 'Engineer', department = 'R&D', office_location = 'Sofia',
            first_seen = now() - interval '40 days', last_seen = now(), last_seen_page = 'Catalog'
      where id = $1`,
    [fx.subject],
  );
  fx.hidden = await freshUser("hidden");
  await pool.query(
    `update users set job_title = $2, directory_hidden = true, achievements_hidden = true, idea_votes_hidden = true where id = $1`,
    [fx.hidden, HIDDEN_TITLE],
  );
  fx.inactive = await freshUser("inactive");
  await pool.query(`update users set status = 'inactive' where id = $1`, [fx.inactive]);
  fx.erased = await freshUser("erased");
  await pool.query(`update users set erased_at = now(), status = 'inactive', email = '' where id = $1`, [fx.erased]);

  await pool.query(`insert into group_memberships (group_id, user_id) values ($1,$2)`, [fx.group, fx.subject]);

  const mkSkill = async (slug: string, visibility: "org" | "namespace") => (await q1<{ id: string }>(
    `insert into skills (namespace_id, slug, title, description, tool_harness, type, visibility)
     values ($1,$2,$3,'d','claude','hosted',$4) returning id`,
    [fx.ns, slug, `Title ${slug}`, visibility],
  )).id;
  fx.skillA = await mkSkill(`ov-a-${rid}`, "org");
  fx.skillB = await mkSkill(`ov-b-${rid}`, "namespace");

  await pool.query(`insert into skill_versions (skill_id, semver, is_prerelease, created_by) values ($1,'1.0.0',false,$2)`, [fx.skillA, fx.subject]);
  await pool.query(`insert into skill_maintainers (skill_id, user_id, added_by) values ($1,$2,$3)`, [fx.skillA, fx.subject, fx.viewer]);
  await pool.query(`insert into skill_ratings (user_id, skill_id, stars, rated_semver) values ($1,$2,4,'1.0.0')`, [fx.subject, fx.skillA]);
  await pool.query(`insert into skill_watches (user_id, skill_id) values ($1,$2),($1,$3)`, [fx.subject, fx.skillA, fx.skillB]);
  await pool.query(`insert into skill_hypes (skill_id, user_id, points) values ($1,$2,2)`, [fx.skillA, fx.subject]);
  fx.collection = (await q1<{ id: string }>(`insert into skill_collections (owner_id, name) values ($1,$2) returning id`, [fx.subject, `Ov picks ${rid}`])).id;
  await pool.query(`insert into skill_collection_items (collection_id, skill_id) values ($1,$2)`, [fx.collection, fx.skillA]);

  // Installs: one active, one expired (inactive), one never used (not an install yet), and a live
  // marketplace token. The network identifiers are stored — and must never be returned.
  fx.tokenHash = randomBytes(24).toString("hex");
  await pool.query(
    `insert into tokens (user_id, type, hashed_token, skill_id, pinned_semver, used_at, expires_at, last_cloned_at, last_served_semver, client_ip, client_user_agent)
     values ($1,'install',$2,$3,'1.0.0', now() - interval '2 days', now() + interval '30 days', now() - interval '1 day', '1.0.0', $4, $5)`,
    [fx.subject, fx.tokenHash, fx.skillA, CLIENT_IP, CLIENT_UA],
  );
  await pool.query(
    `insert into tokens (user_id, type, hashed_token, skill_id, used_at, expires_at, client_ip, client_user_agent)
     values ($1,'install',$2,$3, now() - interval '60 days', now() - interval '1 day', $4, $5)`,
    [fx.subject, randomBytes(24).toString("hex"), fx.skillB, CLIENT_IP, CLIENT_UA],
  );
  await pool.query(
    `insert into tokens (user_id, type, hashed_token, skill_id) values ($1,'install',$2,$3)`,
    [fx.subject, randomBytes(24).toString("hex"), fx.skillA],
  );
  await pool.query(
    `insert into tokens (user_id, type, hashed_token, marketplace_scope) values ($1,'marketplace',$2,'public')`,
    [fx.subject, randomBytes(24).toString("hex")],
  );
  await pool.query(
    `insert into agent_installs (user_id, skill_id, source, client_ip, client_user_agent) values ($1,$2,'aion',$3,$4)`,
    [fx.subject, fx.skillB, CLIENT_IP, CLIENT_UA],
  );
  await pool.query(`insert into skill_downloads (skill_id, user_id) values ($1,$2)`, [fx.skillA, fx.subject]);

  // Proposals: two by the subject (a new skill, read from its revision; a new version), and one by
  // the peer that is assigned to the subject now.
  const mkProposal = async (by: string, skill: string | null, state: string, age: string, assignee: string | null = null) => (await q1<{ id: string }>(
    `insert into proposals (target_namespace_id, target_skill_id, proposed_semver, state, submitted_by, assignee_id, created_at)
     values ($1,$2,'1.1.0',$3::proposal_state,$4,$5, now() - $6::interval) returning id`,
    [fx.ns, skill, state, by, assignee, age],
  )).id;
  fx.p1 = await mkProposal(fx.subject, null, "proposed", "3 hours");
  await pool.query(
    `insert into proposal_revisions (proposal_id, revision_no, payload, author) values ($1,1,$2::jsonb,$3)`,
    [fx.p1, JSON.stringify({ metadata: { title: `Ov New Skill ${rid}`, skillSlug: `ov-new-${rid}` } }), fx.subject],
  );
  fx.p2 = await mkProposal(fx.subject, fx.skillA, "accepted", "1 hour");
  fx.p3 = await mkProposal(fx.peer, fx.skillA, "under_review", "2 hours", fx.subject);

  fx.r1 = (await q1<{ id: string }>(
    `insert into skill_requests (requester_user_id, title, description, tool_harness) values ($1,$2,'a request','claude') returning id`,
    [fx.subject, `Ov request ${rid}`],
  )).id;
  fx.r2 = (await q1<{ id: string }>(
    `insert into skill_requests (requester_user_id, title, description, tool_harness, state, fulfilled_by_user_id, fulfilled_skill_id, fulfilled_at)
     values ($1,$2,'another','claude','fulfilled',$3,$4, now()) returning id`,
    [fx.peer, `Ov fulfilled ${rid}`, fx.subject, fx.skillA],
  )).id;

  fx.idea1 = (await q1<{ id: string }>(
    `insert into feature_ideas (author_id, status, description, submitted_description)
     values ($1,'pending','An idea that is long enough to pass.','An idea that is long enough to pass.') returning id`,
    [fx.subject],
  )).id;
  fx.idea2 = (await q1<{ id: string }>(
    `insert into feature_ideas (author_id, status, title, description, submitted_description, published_at)
     values ($1,'published',$2,'A published idea, long enough too.','A published idea, long enough too.', now()) returning id`,
    [fx.peer, VOTED_IDEA],
  )).id;
  await pool.query(`insert into feature_idea_votes (idea_id, user_id) values ($1,$2),($1,$3)`, [fx.idea2, fx.subject, fx.hidden]);

  // Threads. The skill discussion carries two mentions, a long reply and a moderator-removed comment.
  const mkConv = async (type: string, subjectId: string | null) => {
    const id = (await q1<{ id: string }>(`insert into conversations (subject_type, subject_id) values ($1,$2) returning id`, [type, subjectId])).id;
    fx.conversations.push(id);
    return id;
  };
  const say = async (conv: string, author: string, body: string, age: string, extra: { parent?: string; removed?: boolean } = {}) => (await q1<{ id: string }>(
    `insert into messages (conversation_id, author_id, body, created_at, parent_id, removed_at)
     values ($1,$2,$3, now() - $4::interval, $5, $6) returning id`,
    [conv, author, body, age, extra.parent ?? null, extra.removed ? new Date() : null],
  )).id;

  const disc = await mkConv("skill", fx.skillA);
  fx.m1 = await say(disc, fx.subject, `Great skill <@${fx.peer}> see <#${fx.skillB}>  \n\n second line`, "50 minutes");
  await pool.query(
    `insert into message_mentions (message_id, kind, target_id, label) values ($1,'user',$2,null),($1,'skill',$3,$4)`,
    [fx.m1, fx.peer, fx.skillB, `ov-ns/ov-b-${rid}`],
  );
  fx.m2 = await say(disc, fx.subject, "y".repeat(200), "40 minutes", { parent: fx.m1 });
  await say(disc, fx.subject, `REMOVED-COMMENT-${rid}`, "30 minutes", { removed: true });

  await say(await mkConv("proposal", fx.p1), fx.subject, "Please review when you can", "20 minutes");
  await say(await mkConv("request", fx.r1), fx.subject, "Any update on this?", "10 minutes");

  const dm = await mkConv("direct", null);
  await pool.query(`insert into conversation_participants (conversation_id, user_id) values ($1,$2),($1,$3)`, [dm, fx.subject, fx.peer]);
  await say(dm, fx.subject, `${DM_SENT} one`, "9 minutes");
  await say(dm, fx.peer, `${DM_RECEIVED} reply`, "8 minutes");
  await say(dm, fx.subject, `${DM_SENT} two`, "7 minutes");
  // A direct conversation nobody wrote in is not a chat (§76.4).
  const emptyDm = await mkConv("direct", null);
  await pool.query(`insert into conversation_participants (conversation_id, user_id) values ($1,$2),($1,$3)`, [emptyDm, fx.subject, fx.viewer]);

  // Twelve badges: more than one page of ten, so the export's "complete list" is checkable.
  const keys = ACHIEVEMENTS.slice(0, 12).map((a) => a.key);
  assert.equal(keys.length, 12, "the catalog has at least twelve badges");
  for (const [n, key] of keys.entries()) {
    await pool.query(`insert into user_achievements (user_id, key, earned_at) values ($1,$2, now() - make_interval(mins => $3::int))`, [fx.subject, key, n]);
  }
  await pool.query(`insert into user_achievements (user_id, key) values ($1,$2)`, [fx.hidden, keys[0]]);
  // A badge the catalog no longer knows: it must not count, list or shift the paging.
  await pool.query(`insert into user_achievements (user_id, key, earned_at) values ($1,'ov_retired_badge', now())`, [fx.subject]);

  fx.client = (await q1<{ id: string }>(
    `insert into oauth_clients (client_id, client_name, redirect_uris, source, approved_at) values ($1,'Ov MCP Client','{http://localhost/cb}','manual',now()) returning id`,
    [`ov-client-${rid}`],
  )).id;
  await pool.query(`insert into oauth_grants (user_id, client_id) values ($1,$2)`, [fx.subject, fx.client]);
  await pool.query(`insert into usage_report_keys (user_id, key_hash) values ($1,$2)`, [fx.subject, randomBytes(32)]);
  await pool.query(
    `insert into ai_usage (feature, user_id, provider, model, latency_ms, ok)
     values ('ov_feature_a',$1,'test','m',1,true),('ov_feature_a',$1,'test','m',1,true),('ov_feature_b',$1,'test','m',1,false)`,
    [fx.subject],
  );

  // Follows: the subject follows one person and is followed by one. Neither may be NAMED.
  await pool.query(`delete from user_follows where follower_id = $1 or followee_id = $1`, [fx.subject]);
  await pool.query(`insert into user_follows (follower_id, followee_id) values ($1,$2),($2,$1)`, [fx.subject, fx.follower]);

  // The reviewer's actions (the reviewer is a fixed audit actor): two on a real proposal, one on
  // a proposal that no longer exists, and one proposer action that is NOT a review action.
  await appendAudit(pool, { actorUserId: fx.reviewer, action: "proposal.start_review", targetType: "proposal", targetId: fx.p2, namespaceId: fx.ns, after: { state: "under_review" } });
  await appendAudit(pool, { actorUserId: fx.reviewer, action: "proposal.accept", targetType: "proposal", targetId: fx.p2, namespaceId: fx.ns, after: { state: "accepted", revisionNo: 2 } });
  await appendAudit(pool, { actorUserId: fx.reviewer, action: "proposal.reject", targetType: "proposal", targetId: fx.ghostProposal, namespaceId: fx.ns, after: { state: "rejected" } });
  await appendAudit(pool, { actorUserId: fx.reviewer, action: "proposal.created", targetType: "proposal", targetId: fx.p2, namespaceId: fx.ns });
});

after(async () => {
  if (!enabled) return;
  // Best effort, in dependency order. The fixed users, the namespace and the group stay.
  const run = async (sql: string, params: unknown[]) => { try { await pool.query(sql, params); } catch { /* leave it */ } };
  const fresh = [fx.subject, fx.hidden, fx.inactive, fx.erased].filter(Boolean);
  await run(`delete from conversations where id = any($1::uuid[])`, [fx.conversations]);
  await run(`delete from proposals where id = any($1::uuid[])`, [[fx.p1, fx.p2, fx.p3].filter(Boolean)]);
  await run(`delete from skill_requests where id = any($1::uuid[])`, [[fx.r1, fx.r2].filter(Boolean)]);
  await run(`delete from feature_ideas where id = any($1::uuid[])`, [[fx.idea1, fx.idea2].filter(Boolean)]);
  await run(`delete from skill_collections where id = $1`, [fx.collection || null]);
  // Published versions are immutable (§7): deleting a skill that has one needs the guard's switch,
  // which is transaction-local.
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local skilly.allow_version_delete = 'on'");
    await c.query(`delete from skills where id = any($1::uuid[])`, [[fx.skillA, fx.skillB].filter(Boolean)]);
    await c.query("commit");
  } catch {
    await c.query("rollback").catch(() => undefined);
  } finally {
    c.release();
  }
  await run(`delete from oauth_clients where id = $1`, [fx.client || null]);
  await run(`delete from ai_usage where user_id = any($1::uuid[])`, [fresh]);
  await run(`delete from user_follows where follower_id = any($1::uuid[]) or followee_id = any($1::uuid[])`, [fresh]);
  await run(`delete from group_memberships where user_id = any($1::uuid[])`, [fresh]);
  for (const id of fresh) await run(`delete from users where id = $1`, [id]);
  await pool.end();
});

// ── The gate (§76.2) ────────────────────────────────────────────────────────

test("gate: 401, then 403 for every id, then 404 for unknown and erased; inactive opens", { skip: !enabled }, async () => {
  assert.deepEqual(await authorizeOverview(null, fx.subject), { ok: false, status: 401, error: "unauthenticated" });

  const nsAdmin: Access = { userId: fx.peer, isPlatformAdmin: false, namespaceRoles: new Map([[fx.ns, "namespace_admin"]]) };
  const member: Access = { userId: fx.peer, isPlatformAdmin: false, namespaceRoles: new Map([[fx.ns, "namespace_member"]]) };
  for (const access of [nsAdmin, member]) {
    for (const id of [fx.subject, fx.erased, randomUUID(), "not-a-uuid"]) {
      const gate = await authorizeOverview(access, id);
      assert.equal(gate.ok === false && gate.status, 403, "the role is checked before the id");
    }
  }

  for (const id of [randomUUID(), "not-a-uuid", fx.erased]) {
    const gate = await authorizeOverview(admin(fx.viewer), id);
    assert.equal(gate.ok === false && gate.status, 404, `404 for ${id}`);
  }
  assert.equal((await authorizeOverview(admin(fx.viewer), fx.inactive)).ok, true, "an inactive account has an overview");
  assert.equal((await getUserOverview(await ctxFor(fx.inactive))).user.status, "inactive");
});

// ── Account and header counts (§76.4) ───────────────────────────────────────

test("overview: the Account section and every header count match the seeded rows", { skip: !enabled }, async () => {
  const o = await getUserOverview(await ctxFor(fx.subject));
  assert.equal(o.isSelf, false);
  assert.equal(o.user.userId, fx.subject);
  assert.equal(o.user.status, "active");
  assert.equal(o.user.jobTitle, "Engineer");
  assert.equal(o.user.department, "R&D");
  assert.equal(o.user.officeLocation, "Sofia");
  assert.equal(o.user.lastSeenPage, "Catalog");
  assert.ok(o.user.firstSeen && o.user.lastSeen && o.user.createdAt);
  assert.equal(o.user.isPlatformAdmin, false);
  assert.deepEqual(o.user.roles, [{ role: "namespace_admin", namespaceSlug: "ov-ns", groupName: "Ov Admins" }]);
  assert.deepEqual(o.user.groups, ["Ov Admins"]);
  assert.deepEqual(o.user.follows, { following: 1, followers: 1 });

  assert.deepEqual(o.counts, {
    proposals: 2,
    reviews: 0,
    skills: 1,
    requests: 2,
    ideas: 1,
    messages: 4, // 2 discussion (the removed comment is not counted) + 1 proposal + 1 request
    directChats: 1, // the empty direct conversation is not a chat
    installs: 3, // 2 used install tokens + 1 agent install; the unused token is not an install
    picks: 5, // 1 rating + 2 watches + 1 hype + 1 collection
    achievements: 12,
    integrations: null,
    audit: 0,
  });

  assert.equal((await getUserOverview(await ctxFor(fx.viewer, fx.viewer))).isSelf, true);
});

// ── Lists ───────────────────────────────────────────────────────────────────

test("lists: newest first, paged with hasMore, and mapped", { skip: !enabled }, async () => {
  const page1 = await list(fx.subject, "proposals.proposals", 1, 0);
  assert.equal(page1.total, 2);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.items[0]!.id, fx.p2, "the newest proposal first");
  assert.equal(page1.items[0]!.title, `Title ov-a-${rid}`, "an existing skill's title");
  assert.deepEqual(page1.meta, { byState: { accepted: 1, proposed: 1 } });
  const page2 = await list(fx.subject, "proposals.proposals", 1, 1);
  assert.equal(page2.hasMore, false);
  assert.equal(page2.items[0]!.id, fx.p1);
  assert.equal(page2.items[0]!.title, `Ov New Skill ${rid}`, "a new skill's title comes from its latest revision");
  assert.equal(page2.items[0]!.isNewSkill, true);

  const assigned = await list(fx.subject, "reviews.assigned");
  assert.deepEqual(assigned.items.map((i) => i.id), [fx.p3]);

  const maintains = await list(fx.subject, "skills.maintains");
  assert.equal(maintains.total, 1);
  assert.deepEqual(maintains.items[0]!.skill, { namespaceSlug: "ov-ns", slug: `ov-a-${rid}`, title: `Title ov-a-${rid}` });
  assert.deepEqual(maintains.meta, { adminNamespaces: ["ov-ns"] });
  assert.equal((await list(fx.subject, "skills.versions")).items[0]!.semver, "1.0.0");

  const requests = await list(fx.subject, "requests.requests");
  assert.equal(requests.total, 2);
  const byId = Object.fromEntries(requests.items.map((i) => [i.id as string, i]));
  assert.equal(byId[fx.r1]!.posted, true);
  assert.equal(byId[fx.r1]!.fulfilled, false);
  assert.equal(byId[fx.r2]!.posted, false);
  assert.equal(byId[fx.r2]!.fulfilled, true);

  assert.deepEqual((await list(fx.subject, "ideas.suggested")).items.map((i) => i.id), [fx.idea1]);
  const upvoted = await list(fx.subject, "ideas.upvoted");
  assert.equal(upvoted.total, 1);
  assert.equal(upvoted.items[0]!.title, VOTED_IDEA);

  const installed = await list(fx.subject, "installs.installed");
  assert.equal(installed.total, 2);
  assert.deepEqual(installed.items.map((i) => i.state), ["active", "inactive"], "newest install first; the expired one is inactive");
  assert.equal(installed.items[0]!.pinnedSemver, "1.0.0");
  assert.equal(installed.items[1]!.pinnedSemver, null, "null = latest");
  assert.equal((await list(fx.subject, "installs.agent")).items[0]!.client, "aion");
  assert.equal((await list(fx.subject, "installs.downloads")).total, 1);

  assert.equal((await list(fx.subject, "picks.ratings")).items[0]!.stars, 4);
  assert.equal((await list(fx.subject, "picks.watches")).total, 2);
  assert.equal((await list(fx.subject, "picks.hypes")).total, 1);
  const collections = await list(fx.subject, "picks.collections");
  assert.deepEqual(collections.items.map((i) => [i.name, i.skills]), [[`Ov picks ${rid}`, 1]]);

  const badges = await list(fx.subject, "achievements.badges", 10, 0);
  assert.equal(badges.total, 12, "the retired key is not counted");
  assert.equal(badges.items.length, 10);
  assert.equal(badges.hasMore, true);
  const moreBadges = await list(fx.subject, "achievements.badges", 25, 10);
  assert.equal(moreBadges.items.length, 2, "Show more returns the rest, with no gap and no repeat");
  assert.equal(moreBadges.hasMore, false);
  const badgeKeys = [...badges.items, ...moreBadges.items].map((i) => i.key);
  assert.equal(new Set(badgeKeys).size, 12);
  assert.equal(badgeKeys.includes("ov_retired_badge"), false);

  assert.equal((await list(fx.subject, "integrations.mcp")).items[0]!.clientName, "Ov MCP Client");
  assert.deepEqual((await list(fx.subject, "integrations.keys")).items, [
    { kind: "marketplace", live: 1 },
    { kind: "agent", live: 0 },
    { kind: "usage", held: true },
  ]);
  const ai = await list(fx.subject, "integrations.ai");
  assert.equal(ai.total, 2);
  assert.deepEqual(Object.fromEntries(ai.items.map((i) => [i.feature, i.calls])), { ov_feature_a: 2, ov_feature_b: 1 });
});

test("comments and thread messages: an excerpt, never the body, and no removed comment", { skip: !enabled }, async () => {
  const disc = await list(fx.subject, "messages.discussion");
  assert.equal(disc.total, 2);
  assert.deepEqual(disc.items.map((i) => i.id), [fx.m2, fx.m1], "newest first");
  // Mention tokens become labels, whitespace runs collapse (§76.5).
  assert.equal(disc.items[1]!.excerpt, `Great skill @Ov Peer see #ov-ns/ov-b-${rid} second line`);
  assert.equal(disc.items[1]!.isReply, false);
  assert.equal(disc.items[0]!.isReply, true);
  assert.equal(disc.items[0]!.excerpt, `${"y".repeat(140)}…`, "cut at 140 with an ellipsis");
  for (const i of disc.items) assert.equal("body" in i, false, "the full body never leaves the server");
  assert.equal(JSON.stringify(disc).includes(`REMOVED-COMMENT-${rid}`), false);

  const prop = await list(fx.subject, "messages.proposals");
  assert.deepEqual(prop.items.map((i) => [i.proposalId, i.excerpt]), [[fx.p1, "Please review when you can"]]);
  const req = await list(fx.subject, "messages.requests");
  assert.deepEqual(req.items.map((i) => [i.requestId, i.excerpt]), [[fx.r1, "Any update on this?"]]);
});

// ── Direct chats, follows, and everything that must stay out ────────────────

/** Every response the three endpoints can give for one subject, as one string. */
async function everything(subjectId: string): Promise<string> {
  const ctx = await ctxFor(subjectId);
  const parts: unknown[] = [await getUserOverview(ctx), await exportUserOverview(ctx, "0.0.0-test")];
  for (const section of OVERVIEW_SECTIONS) {
    for (const name of OVERVIEW_LISTS[section] as readonly string[]) {
      parts.push(await getOverviewList(ctx, `${section}.${name}` as OverviewListKey, 100, 0));
    }
  }
  return JSON.stringify(parts);
}

test("direct chats: the peer and the two counts — and no message body in any response", { skip: !enabled }, async () => {
  const peers = await list(fx.subject, "directChats.peers");
  assert.equal(peers.total, 1);
  assert.equal(peers.items.length, 1);
  const row = peers.items[0]!;
  assert.deepEqual(row.peer, { userId: fx.peer, displayName: "Ov Peer", avatar: null });
  assert.equal(row.sent, 2);
  assert.equal(row.received, 1);
  assert.ok(row.firstAt && row.lastAt && String(row.firstAt) < String(row.lastAt));

  const all = await everything(fx.subject);
  assert.equal(all.includes(DM_SENT), false, "a direct message the subject sent is never returned");
  assert.equal(all.includes(DM_RECEIVED), false, "nor one they received");
});

test("follows are two numbers: nobody is named in any response", { skip: !enabled }, async () => {
  const all = await everything(fx.subject);
  assert.equal(all.includes(fx.follower), false, "the followee/follower id appears nowhere");
  assert.equal(all.includes("Ov Follower Person"), false, "nor their name");
  assert.ok(all.includes('"follows":{"following":1,"followers":1}'));
});

test("no token, install URL, IP address or user agent in any response", { skip: !enabled }, async () => {
  const all = await everything(fx.subject);
  for (const secret of [CLIENT_IP, CLIENT_UA, fx.tokenHash, "hashed_token", "client_ip", "clientIp", "clientUserAgent", "token_enc"]) {
    assert.equal(all.includes(secret), false, `${secret} is not returned`);
  }
});

// ── Hidden by the user (§76.6) ──────────────────────────────────────────────

test("hidden rules: hidden values are absent from the overview, the lists and the export", { skip: !enabled }, async () => {
  const ctx = await ctxFor(fx.hidden);
  const o = await getUserOverview(ctx);
  assert.deepEqual(o.user.jobTitle, { hidden: true });
  assert.deepEqual(o.user.department, { hidden: true });
  assert.deepEqual(o.user.officeLocation, { hidden: true });
  // Visits ride on the same toggle. (If another test file has switched visits off for the
  // platform, the marker reads `off` — never a value.)
  assert.ok(typeof o.user.visitFrequency === "object" && o.user.visitFrequency !== null, "visit frequency is masked");
  assert.ok(typeof o.counts.achievements === "object" && o.counts.achievements !== null, "no achievement count");

  const upvoted = await getOverviewList(ctx, "ideas.upvoted", 100, 0);
  assert.deepEqual(upvoted, { items: [], total: null, hasMore: false, hidden: true });
  const badges = await getOverviewList(ctx, "achievements.badges", 100, 0);
  assert.equal(badges.items.length, 0);
  assert.equal(badges.total, null);

  const exp = await exportUserOverview(ctx, "0.0.0-test");
  assert.deepEqual(exp.sections.ideas.lists.upvoted, { total: null, items: [], hidden: true });
  assert.equal(exp.sections.achievements.lists.badges!.items.length, 0);

  const all = await everything(fx.hidden);
  assert.equal(all.includes(HIDDEN_TITLE), false, "the hidden job title never leaves the server");
  assert.equal(all.includes(VOTED_IDEA), false, "nor the idea they upvoted");
});

// ── Audit (§76.8) ───────────────────────────────────────────────────────────

const auditRows = async (action: string, actor: string, target: string) => (await pool.query<{ after: unknown }>(
  `select after from audit_log where action = $1 and actor_user_id = $2 and target_type = 'user' and target_id = $3 order by created_at`,
  [action, actor, target],
)).rows;

test("audit: one view row per admin, person and day; none for the admin's own; every export", { skip: !enabled }, async () => {
  assert.equal(await recordOverviewView(fx.viewer, fx.subject), true, "the first open of the day is recorded");
  assert.equal(await recordOverviewView(fx.viewer, fx.subject), false, "the second is not");
  assert.equal((await auditRows(OVERVIEW_VIEWED_ACTION, fx.viewer, fx.subject)).length, 1);
  // Another admin's first open is their own row.
  assert.equal(await recordOverviewView(fx.reviewer, fx.subject), true);

  const ownBefore = (await auditRows(OVERVIEW_VIEWED_ACTION, fx.viewer, fx.viewer)).length;
  assert.equal(await recordOverviewView(fx.viewer, fx.viewer), false, "the admin's own overview writes none");
  assert.equal((await auditRows(OVERVIEW_VIEWED_ACTION, fx.viewer, fx.viewer)).length, ownBefore);

  const exp = await exportUserOverview(await ctxFor(fx.subject), "0.0.0-test");
  const counts = overviewExportCounts(exp);
  await recordOverviewExport(fx.viewer, fx.subject, counts);
  await recordOverviewExport(fx.viewer, fx.subject, counts);
  const exported = await auditRows(OVERVIEW_EXPORTED_ACTION, fx.viewer, fx.subject);
  assert.equal(exported.length, 2, "every export is recorded");
  const after = exported[0]!.after as { rows: Record<string, unknown> };
  assert.deepEqual(Object.keys(after), ["rows"]);
  assert.deepEqual(Object.keys(after.rows).sort(), [...OVERVIEW_SECTIONS].sort());
  for (const v of Object.values(after.rows)) assert.equal(typeof v, "number", "row counts only, never content");
  assert.equal(after.rows.proposals, 2);

  // Both kinds appear in the subject's own "Events about their account" list, newest first.
  const events = await list(fx.subject, "audit.events");
  assert.equal(events.total, 4);
  assert.deepEqual(
    events.items.map((i) => i.action).sort(),
    [OVERVIEW_EXPORTED_ACTION, OVERVIEW_EXPORTED_ACTION, OVERVIEW_VIEWED_ACTION, OVERVIEW_VIEWED_ACTION],
  );
  assert.ok(events.items.some((i) => i.actorName === "Ov Viewer"));
  const stamps = events.items.map((i) => String(i.at));
  assert.deepEqual(stamps, [...stamps].sort().reverse());
});

test("reviews: review actions from the audit log, a deleted proposal with no link, no proposer action", { skip: !enabled }, async () => {
  const ctx = await ctxFor(fx.reviewer);
  const expected = Number((await q1<{ n: string }>(
    `select count(*)::text as n from audit_log where actor_user_id = $1 and action like 'proposal.%' and action not in ('proposal.created','proposal.revise','proposal.resubmit','proposal.deleted','proposal.import','proposal.routed_to_review')`,
    [fx.reviewer],
  )).n);
  const page = await getOverviewList(ctx, "reviews.actions", 100, 0);
  assert.equal(page.total, expected);
  assert.equal((await getUserOverview(ctx)).counts.reviews, expected);

  const mine = page.items.filter((i) => i.proposalId === fx.p2);
  assert.deepEqual(mine.map((i) => [i.action, i.withEdit]).sort(), [["proposal.accept", true], ["proposal.start_review", false]]);
  assert.ok(mine.every((i) => i.title === `Title ov-a-${rid}` && i.namespaceSlug === "ov-ns"));
  const ghost = page.items.find((i) => i.targetId === fx.ghostProposal);
  assert.ok(ghost, "the action on a deleted proposal is still listed");
  assert.equal(ghost.proposalId, null, "with no proposal to link to");
  assert.equal(page.items.some((i) => i.action === "proposal.created"), false);

  // "Actions they took" lists every row with them as actor, review action or not.
  const actions = await getOverviewList(ctx, "audit.actions", 100, 0);
  assert.ok(actions.items.some((i) => i.action === "proposal.created" && i.targetId === fx.p2));
});

test("the gate records the open: a section read on its own still leaves the day's row", { skip: !enabled }, async () => {
  // The peer (as a platform admin) has not opened this run's subject: reading ONE section, with no
  // overview call before it, must leave the same trace the page would.
  const views = async (actor: string, target: string) => (await auditRows(OVERVIEW_VIEWED_ACTION, actor, target)).length;
  assert.equal(await views(fx.peer, fx.subject), 0);
  const gate = await openOverview(admin(fx.peer), fx.subject);
  assert.equal(gate.ok, true);
  if (!gate.ok) return;
  assert.equal(await views(fx.peer, fx.subject), 1, "recorded before anything is read");
  await getOverviewList(gate.ctx, "directChats.peers", 10, 0);
  // The page's other calls that day add nothing.
  await openOverview(admin(fx.peer), fx.subject);
  await openOverview(admin(fx.peer), fx.subject);
  assert.equal(await views(fx.peer, fx.subject), 1);

  // A refused caller leaves no row; nor does an unknown or erased account; nor the admin's own.
  const refused = await openOverview({ userId: fx.follower, isPlatformAdmin: false, namespaceRoles: new Map() }, fx.subject);
  assert.equal(refused.ok === false && refused.status, 403);
  assert.equal(await views(fx.follower, fx.subject), 0);
  for (const id of [randomUUID(), fx.erased]) {
    const missing = await openOverview(admin(fx.peer), id);
    assert.equal(missing.ok === false && missing.status, 404);
  }
  assert.equal(await views(fx.peer, fx.erased), 0);
  const ownBefore = await views(fx.peer, fx.peer);
  assert.equal((await openOverview(admin(fx.peer), fx.peer)).ok, true);
  assert.equal(await views(fx.peer, fx.peer), ownBefore);
});

// ── Export (§76.9) ──────────────────────────────────────────────────────────

test("export: the shape, complete lists beyond one page, and the cap", { skip: !enabled }, async () => {
  const ctx = await ctxFor(fx.subject);
  const exp = await exportUserOverview(ctx, "9.9.9");
  assert.deepEqual(Object.keys(exp), ["exportedAt", "exportedBy", "appVersion", "user", "sections"]);
  assert.equal(exp.appVersion, "9.9.9");
  assert.deepEqual(exp.exportedBy, { userId: fx.viewer, displayName: "Ov Viewer" });
  assert.ok(!Number.isNaN(Date.parse(exp.exportedAt)));
  assert.equal(exp.user.userId, fx.subject);
  assert.deepEqual(Object.keys(exp.sections), [...OVERVIEW_SECTIONS]);
  for (const section of OVERVIEW_SECTIONS) {
    assert.deepEqual(Object.keys(exp.sections[section].lists), [...OVERVIEW_LISTS[section]], `${section} carries every list`);
  }
  assert.equal(exp.sections.proposals.total, 2);
  assert.equal(exp.sections.proposals.lists.proposals!.items.length, 2);
  assert.equal(exp.sections.integrations.total, null);
  // Twelve badges: the page shows ten first, the export all of them.
  assert.equal(exp.sections.achievements.lists.badges!.items.length, 12);
  assert.equal(exp.sections.achievements.lists.badges!.truncated, undefined);
  // The same excerpts as the page.
  assert.ok(exp.sections.messages.lists.discussion!.items.some((i) => i.excerpt === `Great skill @Ov Peer see #ov-ns/ov-b-${rid} second line`));
  assert.equal(overviewExportCounts(exp).picks, 5);

  // A cap of one cuts every longer list and says so, with the real total.
  const capped = await exportUserOverview(ctx, "9.9.9", 1);
  const watches = capped.sections.picks.lists.watches!;
  assert.equal(watches.items.length, 1);
  assert.equal(watches.truncated, true);
  assert.equal(watches.total, 2);
  assert.equal(capped.sections.picks.lists.ratings!.truncated, undefined, "a list within the cap is not marked");
});

// ── The audit `actor` filter, the card and the picker (§76.10) ──────────────

test("GET /api/audit?actor=: exact, inside the caller's scope, and a user id only", { skip: !enabled }, async () => {
  const mine = await listAudit({ all: true, namespaceIds: [] }, { actor: fx.reviewer, limit: 500 });
  assert.ok(mine.length >= 4);
  assert.ok(mine.every((r) => r.actorUserId === fx.reviewer), "only that actor's rows");
  assert.ok(mine.some((r) => r.targetId === fx.ghostProposal));
  const others = await listAudit({ all: true, namespaceIds: [] }, { actor: fx.peer, limit: 500 });
  assert.equal(others.some((r) => r.targetId === fx.ghostProposal), false);

  // One more AND: a namespace admin of ANOTHER namespace still sees none of these rows.
  assert.deepEqual(await listAudit({ all: false, namespaceIds: [randomUUID()] }, { actor: fx.reviewer }), []);
  const scoped = await listAudit({ all: false, namespaceIds: [fx.ns] }, { actor: fx.reviewer, limit: 500 });
  assert.ok(scoped.length >= 4 && scoped.every((r) => r.namespaceId === fx.ns && r.actorUserId === fx.reviewer));

  assert.equal(isAuditActorId(fx.reviewer), true);
  for (const bad of ["", "nope", "1 or 1=1", `${fx.reviewer}'`]) assert.equal(isAuditActorId(bad), false, `422 for ${JSON.stringify(bad)}`);
});

test("card: erased is true for a tombstone only; the picker lookup never finds one", { skip: !enabled }, async () => {
  assert.equal((await getUserCard(fx.erased))?.erased, true);
  assert.equal((await getUserCard(fx.subject))?.erased, false);
  assert.equal((await getUserCard(fx.inactive))?.erased, false);

  assert.equal((await findUserForPicker(fx.subject))?.userId, fx.subject);
  assert.equal((await findUserForPicker(fx.inactive))?.status, "inactive");
  assert.equal(await findUserForPicker(fx.erased), null);
  assert.equal(await findUserForPicker(randomUUID()), null);
  assert.equal(await findUserForPicker("not-a-uuid"), null);
});
