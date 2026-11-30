// User activity overview (SKILLY_SPEC.md §76): one read-only page per account for platform admins.
// This file is the whole server side: the gate, the Account section, every header count, the
// paged lists, the JSON export and the two audit rows.
//
// Three rules shape every query here:
//   1. A direct message's body is never selected. Direct chats are counted and their peers named
//      (§76.1 decision 5, §24): the only `messages.body` reads are for skill, proposal and request
//      threads, which a platform admin can already open.
//   2. What the person hid on Profile is never read for the response (§76.6): a masked list is not
//      queried at all, and a masked value is replaced before it is returned.
//   3. Never a token, an install URL, an IP address or a user agent (§76.1 decision 9).
import { pool } from "./db";
import { appendAudit } from "./audit";
import { nameSql, userLabel } from "./userLabel";
import { resolveMentions, type ResolvedMention } from "./mentions";
import { resolveUserAccessById } from "./access";
import type { EffectiveAccess } from "@skilly/shared";
import { ACHIEVEMENTS } from "@skilly/shared/achievements";
import { classifyVisits, VISIT_WINDOW_DAYS, type VisitFrequency } from "@skilly/shared/visits";
import {
  OVERVIEW_EXPORTED_ACTION,
  OVERVIEW_EXPORT_CAP,
  OVERVIEW_LISTS,
  OVERVIEW_REVIEW_ACTIONS,
  OVERVIEW_SECTIONS,
  OVERVIEW_VIEWED_ACTION,
  overviewExcerpt,
  overviewHiddenRules,
  overviewMask,
  shouldAuditOverviewView,
  type OverviewListKey,
  type OverviewMasked,
  type OverviewSection,
} from "@skilly/shared/user-overview";

type Access = EffectiveAccess & { userId: string | null };
type Row = Record<string, unknown>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_SQL = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
// Trusted constants only — never user input.
const REVIEW_IN = OVERVIEW_REVIEW_ACTIONS.map((a) => `'${a}'`).join(",");
const OPEN_STATES = `('proposed','under_review','changes_requested','awaiting_destination')`;
// The badges the catalog knows. A retired key still has rows; filtering in SQL keeps the count,
// the level and the paged rows in step (a filter applied after paging would not).
const BADGE_IN = ACHIEVEMENTS.map((a) => a.key).filter((k) => /^[a-z0-9_]+$/.test(k)).map((k) => `'${k}'`).join(",");

const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string | Date).toISOString());
const num = (v: unknown): number => Number(v ?? 0);

// ── The subject and the gate (§76.2) ────────────────────────────────────────

interface SubjectRow {
  id: string;
  display_name: string;
  email: string;
  status: "active" | "inactive";
  avatar: string | null;
  created_at: Date;
  first_seen: Date | null;
  last_seen: Date | null;
  last_seen_page: string | null;
  job_title: string | null;
  department: string | null;
  office_location: string | null;
  directory_hidden: boolean;
  achievements_hidden: boolean;
  idea_votes_hidden: boolean;
  hero_at: Date | null;
  achievements_enabled: boolean;
  visits_enabled: boolean;
  visits_since: string | null;
  visit_days: string[];
  today: string;
}

/** The account an overview is about, or null for an unknown, malformed or ERASED id (→ 404). */
async function loadSubject(id: string): Promise<SubjectRow | null> {
  if (!UUID_RE.test(id)) return null; // a malformed id is a 404, not a Postgres cast error
  const { rows } = await pool.query<SubjectRow>(
    `select u.id, u.display_name, u.email, u.status, u.avatar, u.created_at, u.first_seen, u.last_seen,
            u.last_seen_page, u.job_title, u.department, u.office_location,
            u.directory_hidden, u.achievements_hidden, u.idea_votes_hidden, u.hero_at,
            coalesce((select value from platform_settings where key = 'achievements_enabled') <> 'false'::jsonb, true) as achievements_enabled,
            coalesce((select value from platform_settings where key = 'visits_enabled') <> 'false'::jsonb, true) as visits_enabled,
            (select value #>> '{}' from platform_settings where key = 'visits_since') as visits_since,
            array(select d.day::text from user_visit_days d
                   where d.user_id = u.id and d.day > (now() at time zone 'utc')::date - $2::int
                   order by d.day) as visit_days,
            ((now() at time zone 'utc')::date)::text as today
       from users u
      where u.id = $1::uuid and u.erased_at is null`,
    [id, VISIT_WINDOW_DAYS],
  );
  return rows[0] ?? null;
}

interface Ctx {
  subject: SubjectRow;
  viewer: Access & { userId: string };
  rules: ReturnType<typeof overviewHiddenRules>;
}

export type OverviewGate =
  | { ok: true; ctx: Ctx }
  | { ok: false; status: 401 | 403 | 404; error: string };

/**
 * Who may open whose overview (§76.2): platform admins only, for any account that is not erased.
 * The role is checked BEFORE the id, so a viewer who is not a platform admin gets 403 for every
 * id and learns nothing about which exist.
 */
export async function authorizeOverview(access: Access | null, id: string): Promise<OverviewGate> {
  if (!access?.userId) return { ok: false, status: 401, error: "unauthenticated" };
  if (!access.isPlatformAdmin) return { ok: false, status: 403, error: "platform admin required" };
  const subject = await loadSubject(id);
  if (!subject) return { ok: false, status: 404, error: "not found" };
  return {
    ok: true,
    ctx: {
      subject,
      viewer: access as Access & { userId: string },
      rules: overviewHiddenRules({
        directoryHidden: subject.directory_hidden,
        achievementsHidden: subject.achievements_hidden,
        ideaVotesHidden: subject.idea_votes_hidden,
        achievementsEnabled: subject.achievements_enabled,
        visitsEnabled: subject.visits_enabled,
      }),
    },
  };
}

/**
 * The gate for a READ of someone's overview — the overview call and every section call (§76.8):
 * authorize, then make sure today's `user.overview_viewed` row exists BEFORE anything is read.
 * Recording here, not only in the overview route, is what makes the audit hold: a section
 * endpoint called on its own returns the same rows the page shows, so it must leave the same
 * trace. The row is still written at most once per admin, per person, per UTC day, and a failed
 * audit write fails the request.
 */
export async function openOverview(access: Access | null, id: string): Promise<OverviewGate> {
  const gate = await authorizeOverview(access, id);
  if (gate.ok) await recordOverviewView(gate.ctx.viewer.userId, gate.ctx.subject.id);
  return gate;
}

// ── The lists (§76.4) ───────────────────────────────────────────────────────

const SKILL_COLS = `n.slug as ns_slug, s.slug as skill_slug, s.title as skill_title`;
const SKILL_JOIN = (on: string) => `join skills s on s.id = ${on} join namespaces n on n.id = s.namespace_id`;
const skillOf = (r: Row) => ({ namespaceSlug: r.ns_slug as string, slug: r.skill_slug as string, title: r.skill_title as string });

/** A proposal's skill title and slug, read from the latest revision until the skill exists (§8). */
const PROPOSAL_TITLE_JOIN = `
  left join skills s on s.id = p.target_skill_id
  left join lateral (
    select payload from proposal_revisions where proposal_id = p.id order by revision_no desc limit 1
  ) lr on true`;
const PROPOSAL_TITLE = `coalesce(s.title, lr.payload->'metadata'->>'title') as title`;

interface ListDef {
  /** A scalar count; `$1` is the subject's id, always written `$1::uuid`. */
  count: string;
  /** One page, newest first; `$1::uuid` the subject, `$2` the limit, `$3` the offset. */
  rows: string;
  map: (r: Row) => Row;
  /** A line the page shows above the rows (a breakdown, the level, the administered namespaces). */
  meta?: (c: Ctx) => Promise<Row>;
  /** Non-null = the list is hidden by the user or switched off: it is never queried. */
  masked?: (c: Ctx) => OverviewMasked | null;
  /** The rows carry a message `body` to turn into an excerpt and then drop (§76.5). */
  excerpt?: true;
}

const proposalRow = (r: Row) => ({
  id: r.id,
  title: (r.title as string | null) ?? "(untitled)",
  namespaceSlug: r.ns_slug,
  proposedSemver: r.proposed_semver,
  state: r.state,
  isNewSkill: r.is_new === true,
  at: iso(r.created_at),
});

const LISTS: Record<OverviewListKey, ListDef> = {
  "proposals.proposals": {
    count: `select count(*) from proposals where submitted_by = $1::uuid`,
    rows: `select p.id, p.state::text as state, p.proposed_semver, p.created_at, (p.target_skill_id is null) as is_new,
                  n.slug as ns_slug, ${PROPOSAL_TITLE}
             from proposals p
             join namespaces n on n.id = p.target_namespace_id
             ${PROPOSAL_TITLE_JOIN}
            where p.submitted_by = $1::uuid
            order by p.created_at desc, p.id
            limit $2 offset $3`,
    map: proposalRow,
    meta: async (c) => {
      const { rows } = await pool.query<{ state: string; n: number }>(
        `select state::text as state, count(*)::int as n from proposals where submitted_by = $1::uuid group by state order by state`,
        [c.subject.id],
      );
      return { byState: Object.fromEntries(rows.map((r) => [r.state, r.n])) };
    },
  },

  // From the audit log, so bounded by its retention (§76.4): a trim removes the oldest rows.
  "reviews.actions": {
    count: `select count(*) from audit_log where actor_user_id = $1::uuid and action in (${REVIEW_IN})`,
    rows: `with a as (
             select id, action, target_id, namespace_id, after, created_at
               from audit_log
              where actor_user_id = $1::uuid and action in (${REVIEW_IN})
              order by created_at desc, id
              limit $2 offset $3
           )
           select a.id, a.action, a.target_id, a.created_at,
                  coalesce(a.after ? 'revisionNo', false)
                    and a.action in ('proposal.accept','proposal.request_changes','proposal.reject') as with_edit,
                  p.id as proposal_id, n.slug as ns_slug, ${PROPOSAL_TITLE}
             from a
             left join proposals p on p.id = (case when a.target_id ~ '${UUID_SQL}' then a.target_id::uuid end)
             left join namespaces n on n.id = coalesce(p.target_namespace_id, a.namespace_id)
             ${PROPOSAL_TITLE_JOIN}
            order by a.created_at desc, a.id`,
    map: (r) => ({
      id: r.id,
      action: r.action,
      withEdit: r.with_edit === true,
      // Null once the proposal is gone: the row then shows the id with no link (§76.4).
      proposalId: r.proposal_id ?? null,
      targetId: r.target_id ?? null,
      title: r.title ?? null,
      namespaceSlug: r.ns_slug ?? null,
      at: iso(r.created_at),
    }),
  },
  "reviews.assigned": {
    count: `select count(*) from proposals where assignee_id = $1::uuid and state in ${OPEN_STATES}`,
    rows: `select p.id, p.state::text as state, p.proposed_semver, p.created_at, (p.target_skill_id is null) as is_new,
                  p.turn_due_at, n.slug as ns_slug, ${PROPOSAL_TITLE}
             from proposals p
             join namespaces n on n.id = p.target_namespace_id
             ${PROPOSAL_TITLE_JOIN}
            where p.assignee_id = $1::uuid and p.state in ${OPEN_STATES}
            order by p.created_at desc, p.id
            limit $2 offset $3`,
    map: (r) => ({ ...proposalRow(r), dueAt: iso(r.turn_due_at) }),
  },

  "skills.maintains": {
    count: `select count(*) from skill_maintainers where user_id = $1::uuid`,
    rows: `select s.id, ${SKILL_COLS}, s.visibility::text as visibility, s.status::text as status, m.created_at
             from skill_maintainers m ${SKILL_JOIN("m.skill_id")}
            where m.user_id = $1::uuid
            order by m.created_at desc, s.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, skill: skillOf(r), visibility: r.visibility, archived: r.status === "archived", since: iso(r.created_at) }),
    // The namespaces they administer: an implicit maintainer of every skill in them (§19). Roles
    // apply only to an enabled account (invariant #1 resolves nothing for an inactive one).
    meta: async (c) => {
      if (c.subject.status !== "active") return { adminNamespaces: [] };
      const { rows } = await pool.query<{ slug: string }>(
        `select distinct n.slug
           from group_memberships gm
           join role_mappings rm on rm.group_id = gm.group_id and rm.role = 'namespace_admin'
           join namespaces n on n.id = rm.namespace_id
          where gm.user_id = $1::uuid
          order by n.slug`,
        [c.subject.id],
      );
      return { adminNamespaces: rows.map((r) => r.slug) };
    },
  },
  "skills.versions": {
    count: `select count(*) from skill_versions where created_by = $1::uuid`,
    rows: `select v.id, v.semver, v.status::text as status, v.created_at, ${SKILL_COLS}
             from skill_versions v ${SKILL_JOIN("v.skill_id")}
            where v.created_by = $1::uuid
            order by v.created_at desc, v.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, skill: skillOf(r), semver: r.semver, status: r.status, at: iso(r.created_at) }),
  },

  "requests.requests": {
    count: `select count(*) from skill_requests where requester_user_id = $1::uuid or fulfilled_by_user_id = $1::uuid`,
    rows: `select r.id, r.title, r.state, r.created_at, r.fulfilled_at,
                  coalesce(r.requester_user_id = $1::uuid, false) as posted,
                  coalesce(r.fulfilled_by_user_id = $1::uuid, false) as fulfilled
             from skill_requests r
            where r.requester_user_id = $1::uuid or r.fulfilled_by_user_id = $1::uuid
            order by r.created_at desc, r.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, title: r.title, state: r.state, posted: r.posted === true, fulfilled: r.fulfilled === true, at: iso(r.created_at), fulfilledAt: iso(r.fulfilled_at) }),
  },

  // Platform admins always see the proposer (§60.1 decision 8), so the attribution toggle does
  // not apply here.
  "ideas.suggested": {
    count: `select count(*) from feature_ideas where author_id = $1::uuid`,
    rows: `select i.id, coalesce(nullif(i.title, ''), left(i.description, 80)) as title, i.status, i.outcome, i.created_at
             from feature_ideas i
            where i.author_id = $1::uuid
            order by i.created_at desc, i.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, title: r.title, status: r.status, outcome: r.outcome ?? null, at: iso(r.created_at) }),
  },
  // §60.1 decision 19: a hidden voter is hidden from everyone, platform admins included.
  "ideas.upvoted": {
    count: `select count(*) from feature_idea_votes where user_id = $1::uuid`,
    rows: `select i.id, coalesce(nullif(i.title, ''), left(i.description, 80)) as title, i.status, v.created_at
             from feature_idea_votes v join feature_ideas i on i.id = v.idea_id
            where v.user_id = $1::uuid
            order by v.created_at desc, i.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, title: r.title, status: r.status, at: iso(r.created_at) }),
    masked: (c) => overviewMask(c.rules.votes),
  },

  // A comment a moderator deleted is not listed, tombstone or not (§76.5). The inner joins drop a
  // thread whose skill, proposal or request is gone (§24).
  "messages.discussion": {
    count: `select count(*) from messages m
              join conversations c on c.id = m.conversation_id and c.subject_type = 'skill'
              join skills s on s.id = c.subject_id
             where m.author_id = $1::uuid and m.removed_at is null`,
    rows: `select m.id, m.body, m.created_at, (m.parent_id is not null) as is_reply, ${SKILL_COLS}
             from messages m
             join conversations c on c.id = m.conversation_id and c.subject_type = 'skill'
             ${SKILL_JOIN("c.subject_id")}
            where m.author_id = $1::uuid and m.removed_at is null
            order by m.created_at desc, m.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, skill: skillOf(r), isReply: r.is_reply === true, at: iso(r.created_at), body: r.body }),
    excerpt: true,
  },
  "messages.proposals": {
    count: `select count(*) from messages m
              join conversations c on c.id = m.conversation_id and c.subject_type = 'proposal'
              join proposals p on p.id = c.subject_id
             where m.author_id = $1::uuid and m.removed_at is null`,
    rows: `select m.id, m.body, m.created_at, p.id as proposal_id, n.slug as ns_slug, ${PROPOSAL_TITLE}
             from messages m
             join conversations c on c.id = m.conversation_id and c.subject_type = 'proposal'
             join proposals p on p.id = c.subject_id
             join namespaces n on n.id = p.target_namespace_id
             ${PROPOSAL_TITLE_JOIN}
            where m.author_id = $1::uuid and m.removed_at is null
            order by m.created_at desc, m.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, proposalId: r.proposal_id, title: (r.title as string | null) ?? "(untitled)", namespaceSlug: r.ns_slug, at: iso(r.created_at), body: r.body }),
    excerpt: true,
  },
  "messages.requests": {
    count: `select count(*) from messages m
              join conversations c on c.id = m.conversation_id and c.subject_type = 'request'
              join skill_requests r on r.id = c.subject_id
             where m.author_id = $1::uuid and m.removed_at is null`,
    rows: `select m.id, m.body, m.created_at, r.id as request_id, r.title
             from messages m
             join conversations c on c.id = m.conversation_id and c.subject_type = 'request'
             join skill_requests r on r.id = c.subject_id
            where m.author_id = $1::uuid and m.removed_at is null
            order by m.created_at desc, m.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, requestId: r.request_id, title: r.title, at: iso(r.created_at), body: r.body }),
    excerpt: true,
  },

  // §76.1 decision 5: who, how many and when. `messages.body` is NOT in this query, by design —
  // the server never reads a direct message for this page, it counts rows.
  "directChats.peers": {
    count: `select count(*)
              from conversation_participants me
              join conversations c on c.id = me.conversation_id and c.subject_type = 'direct'
              join conversation_participants other on other.conversation_id = c.id and other.user_id <> me.user_id
             where me.user_id = $1::uuid
               and exists (select 1 from messages m where m.conversation_id = c.id)`,
    rows: `select pu.id as peer_id, ${nameSql("pu.display_name", "pu.email")} as peer_name, pu.avatar as peer_avatar,
                  st.sent, st.received, st.first_at, st.last_at
             from conversation_participants me
             join conversations c on c.id = me.conversation_id and c.subject_type = 'direct'
             join conversation_participants other on other.conversation_id = c.id and other.user_id <> me.user_id
             join users pu on pu.id = other.user_id
             join lateral (
               select count(*) filter (where m.author_id = me.user_id)::int as sent,
                      count(*) filter (where m.author_id <> me.user_id)::int as received,
                      min(m.created_at) as first_at, max(m.created_at) as last_at
                 from messages m where m.conversation_id = c.id
             ) st on true
            where me.user_id = $1::uuid and st.last_at is not null
            order by st.last_at desc, c.id
            limit $2 offset $3`,
    map: (r) => ({
      peer: { userId: r.peer_id, displayName: r.peer_name, avatar: r.peer_avatar ?? null },
      sent: num(r.sent),
      received: num(r.received),
      firstAt: iso(r.first_at),
      lastAt: iso(r.last_at),
    }),
  },

  // Personal installs only: a system installation has no owner (§23). No token, no install URL,
  // no client IP, no user agent — those columns are not selected.
  "installs.installed": {
    count: `select count(*) from tokens t where t.user_id = $1::uuid and t.type = 'install' and t.used_at is not null and not t.is_system`,
    rows: `select t.id, t.pinned_semver, t.last_served_semver, t.used_at, t.expires_at, t.last_cloned_at,
                  (t.expires_at is not null and t.expires_at <= now()) as inactive,
                  s.tool_harness, ${SKILL_COLS}
             from tokens t ${SKILL_JOIN("t.skill_id")}
            where t.user_id = $1::uuid and t.type = 'install' and t.used_at is not null and not t.is_system
            order by t.used_at desc, t.id
            limit $2 offset $3`,
    map: (r) => ({
      id: r.id,
      skill: skillOf(r),
      pinnedSemver: r.pinned_semver ?? null, // null = latest
      lastServedSemver: r.last_served_semver ?? null,
      tool: r.tool_harness,
      installedAt: iso(r.used_at),
      expiresAt: iso(r.expires_at), // null = never
      state: r.inactive === true ? "inactive" : "active",
      lastFetchAt: iso(r.last_cloned_at),
    }),
  },
  "installs.agent": {
    count: `select count(*) from agent_installs where user_id = $1::uuid`,
    rows: `select a.id, a.source, a.first_cloned_at, a.last_cloned_at, a.last_served_semver, ${SKILL_COLS}
             from agent_installs a ${SKILL_JOIN("a.skill_id")}
            where a.user_id = $1::uuid
            order by a.last_cloned_at desc, a.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, skill: skillOf(r), client: r.source, lastServedSemver: r.last_served_semver ?? null, firstSyncAt: iso(r.first_cloned_at), lastSyncAt: iso(r.last_cloned_at) }),
  },
  "installs.downloads": {
    count: `select count(*) from skill_downloads where user_id = $1::uuid`,
    rows: `select d.first_at, s.id, ${SKILL_COLS}
             from skill_downloads d ${SKILL_JOIN("d.skill_id")}
            where d.user_id = $1::uuid
            order by d.first_at desc, s.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, skill: skillOf(r), at: iso(r.first_at) }),
  },

  "picks.ratings": {
    count: `select count(*) from skill_ratings where user_id = $1::uuid`,
    rows: `select r.stars, r.rated_semver, r.updated_at, s.id, ${SKILL_COLS}
             from skill_ratings r ${SKILL_JOIN("r.skill_id")}
            where r.user_id = $1::uuid
            order by r.updated_at desc, s.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, skill: skillOf(r), stars: num(r.stars), ratedSemver: r.rated_semver ?? null, at: iso(r.updated_at) }),
  },
  "picks.watches": {
    count: `select count(*) from skill_watches where user_id = $1::uuid`,
    rows: `select w.created_at, s.id, ${SKILL_COLS}
             from skill_watches w ${SKILL_JOIN("w.skill_id")}
            where w.user_id = $1::uuid
            order by w.created_at desc, s.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, skill: skillOf(r), since: iso(r.created_at) }),
  },
  "picks.hypes": {
    count: `select count(*) from skill_hypes where user_id = $1::uuid`,
    rows: `select h.id, h.created_at, ${SKILL_COLS}
             from skill_hypes h ${SKILL_JOIN("h.skill_id")}
            where h.user_id = $1::uuid
            order by h.created_at desc, h.id
            limit $2 offset $3`,
    map: (r) => ({ id: String(r.id), skill: skillOf(r), at: iso(r.created_at) }),
  },
  "picks.collections": {
    count: `select count(*) from skill_collections where owner_id = $1::uuid`,
    rows: `select c.id, c.name, c.created_at,
                  (select count(*) from skill_collection_items i where i.collection_id = c.id)::int as skills
             from skill_collections c
            where c.owner_id = $1::uuid
            order by c.created_at desc, c.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, name: r.name, skills: num(r.skills), at: iso(r.created_at) }),
  },

  "achievements.badges": {
    count: `select count(*) from user_achievements where user_id = $1::uuid and key in (${BADGE_IN})`,
    rows: `select a.key, a.earned_at from user_achievements a
            where a.user_id = $1::uuid and a.key in (${BADGE_IN})
            order by a.earned_at desc, a.key
            limit $2 offset $3`,
    map: (r) => ({ key: r.key, at: iso(r.earned_at) }),
    meta: async (c) => ({ heroAt: iso(c.subject.hero_at) }),
    masked: (c) => overviewMask(c.rules.achievements),
  },

  "integrations.mcp": {
    count: `select count(*) from oauth_grants where user_id = $1::uuid`,
    rows: `select g.id, c.client_name, g.created_at, g.last_used_at, g.revoked_at
             from oauth_grants g join oauth_clients c on c.id = g.client_id
            where g.user_id = $1::uuid
            order by g.created_at desc, g.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, clientName: r.client_name, connectedAt: iso(r.created_at), lastUsedAt: iso(r.last_used_at), revokedAt: iso(r.revoked_at) }),
  },
  // Numbers only: how many live keys, never a key (§76.4).
  "integrations.keys": {
    count: `select 3`,
    rows: `select k.kind, k.n, k.held
             from (values
               ('marketplace', (select count(*) from tokens where user_id = $1::uuid and type = 'marketplace' and (expires_at is null or expires_at > now()))::int, null::boolean, 1),
               ('agent',       (select count(*) from tokens where user_id = $1::uuid and type = 'agent' and (expires_at is null or expires_at > now()))::int, null::boolean, 2),
               ('usage',       null::int, exists(select 1 from usage_report_keys where user_id = $1::uuid), 3)
             ) as k(kind, n, held, ord)
            order by k.ord
            limit $2 offset $3`,
    map: (r) => (r.kind === "usage" ? { kind: r.kind, held: r.held === true } : { kind: r.kind, live: num(r.n) }),
  },
  // Calls per feature — `ai_usage` holds no prompt and no output, so there is nothing more to show.
  "integrations.ai": {
    count: `select count(distinct feature) from ai_usage where user_id = $1::uuid`,
    rows: `select u.feature, count(*)::int as calls, max(u.created_at) as last_at
             from ai_usage u
            where u.user_id = $1::uuid
            group by u.feature
            order by max(u.created_at) desc, u.feature
            limit $2 offset $3`,
    map: (r) => ({ feature: r.feature, calls: num(r.calls), lastAt: iso(r.last_at) }),
  },

  "audit.actions": {
    count: `select count(*) from audit_log where actor_user_id = $1::uuid`,
    rows: `select a.id, a.action, a.target_type, a.target_id, n.slug as ns_slug, a.created_at
             from audit_log a left join namespaces n on n.id = a.namespace_id
            where a.actor_user_id = $1::uuid
            order by a.created_at desc, a.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, action: r.action, targetType: r.target_type, targetId: r.target_id ?? null, namespaceSlug: r.ns_slug ?? null, at: iso(r.created_at) }),
  },
  // Rows ABOUT the account: provisioning, deactivation, and every time an admin opened or
  // exported this overview (§76.8). `($1::uuid)::text` keeps $1 a uuid for the whole statement.
  "audit.events": {
    count: `select count(*) from audit_log where target_type = 'user' and target_id = ($1::uuid)::text`,
    rows: `select a.id, a.action, a.source::text as source, a.created_at, a.actor_user_id,
                  case when a.actor_user_id is not null then ${nameSql("u.display_name", "u.email")} end as actor_name
             from audit_log a left join users u on u.id = a.actor_user_id
            where a.target_type = 'user' and a.target_id = ($1::uuid)::text
            order by a.created_at desc, a.id
            limit $2 offset $3`,
    map: (r) => ({ id: r.id, action: r.action, source: r.source, actorUserId: r.actor_user_id ?? null, actorName: r.actor_name ?? null, at: iso(r.created_at) }),
  },
};

/** Which lists add up to each section's header count (§76.4). `integrations` has none. */
const SECTION_COUNT: Record<OverviewSection, readonly OverviewListKey[]> = {
  proposals: ["proposals.proposals"],
  reviews: ["reviews.actions"],
  skills: ["skills.maintains"],
  requests: ["requests.requests"],
  ideas: ["ideas.suggested"],
  messages: ["messages.discussion", "messages.proposals", "messages.requests"],
  directChats: ["directChats.peers"],
  installs: ["installs.installed", "installs.agent"],
  picks: ["picks.ratings", "picks.watches", "picks.hypes", "picks.collections"],
  achievements: ["achievements.badges"],
  integrations: [],
  audit: ["audit.actions"],
};

export type OverviewCount = number | OverviewMasked | null;

/**
 * Every header count in ONE statement (§76.10): a row of scalar subqueries, each an indexed
 * per-user lookup. A masked list contributes no subquery at all, so the hidden number is never read.
 */
async function loadCounts(c: Ctx): Promise<Record<OverviewSection, OverviewCount>> {
  const keys = [...new Set(Object.values(SECTION_COUNT).flat())];
  const live = keys.filter((k) => !LISTS[k].masked?.(c));
  const totals: Partial<Record<OverviewListKey, number>> = {};
  if (live.length) {
    const select = live.map((k, i) => `(${LISTS[k].count})::int as c${i}`).join(", ");
    const { rows } = await pool.query<Record<string, number>>(`select ${select}`, [c.subject.id]);
    live.forEach((k, i) => { totals[k] = num(rows[0]?.[`c${i}`]); });
  }
  const out = {} as Record<OverviewSection, OverviewCount>;
  for (const section of OVERVIEW_SECTIONS) {
    const parts = SECTION_COUNT[section];
    if (parts.length === 0) { out[section] = null; continue; }
    // A single-list section that is masked shows the marker in place of its number.
    const mask = parts.length === 1 ? LISTS[parts[0]!].masked?.(c) : null;
    out[section] = mask ?? parts.reduce((sum, k) => sum + (totals[k] ?? 0), 0);
  }
  return out;
}

// ── Account (§76.4 row 1) ───────────────────────────────────────────────────

type Maskable<T> = T | OverviewMasked;

export interface OverviewRole {
  role: "platform_admin" | "namespace_admin" | "namespace_member";
  /** Null for a platform-level role. */
  namespaceSlug: string | null;
  /** The Entra group that grants it. */
  groupName: string;
}

export interface OverviewUser {
  userId: string;
  displayName: string;
  email: string;
  status: "active" | "inactive";
  avatar: string | null;
  createdAt: string;
  firstSeen: string | null;
  lastSeen: string | null;
  lastSeenPage: string | null;
  visitFrequency: Maskable<VisitFrequency | null>;
  jobTitle: Maskable<string | null>;
  department: Maskable<string | null>;
  officeLocation: Maskable<string | null>;
  /** Effective, resolved from SCIM groups (invariant #1): always false for a disabled account. */
  isPlatformAdmin: boolean;
  /** What the person's groups map to. It applies only while the account is enabled. */
  roles: OverviewRole[];
  groups: string[];
  /** Two numbers, never names (§35.1). */
  follows: { following: number; followers: number };
}

async function loadAccount(c: Ctx): Promise<OverviewUser> {
  const u = c.subject;
  const bootstrapGroup = process.env.SKILLY_BOOTSTRAP_ADMIN_GROUP?.trim() || null;
  const [roles, groups, follows, access] = await Promise.all([
    pool.query<{ role: OverviewRole["role"]; ns_slug: string | null; group_name: string }>(
      `select rm.role::text as role, n.slug as ns_slug, g.display_name as group_name
         from group_memberships gm
         join groups g on g.id = gm.group_id
         join role_mappings rm on rm.group_id = g.id
         left join namespaces n on n.id = rm.namespace_id
        where gm.user_id = $1::uuid
        order by (rm.namespace_id is null) desc, n.slug, rm.role, lower(g.display_name)`,
      [u.id],
    ),
    pool.query<{ display_name: string; entra_object_id: string }>(
      `select g.display_name, g.entra_object_id
         from group_memberships gm join groups g on g.id = gm.group_id
        where gm.user_id = $1::uuid
        order by lower(g.display_name)`,
      [u.id],
    ),
    pool.query<{ following: number; followers: number }>(
      `select (select count(*) from user_follows where follower_id = $1::uuid)::int as following,
              (select count(*) from user_follows where followee_id = $1::uuid)::int as followers`,
      [u.id],
    ),
    resolveUserAccessById(u.id),
  ]);

  const roleRows: OverviewRole[] = roles.rows.map((r) => ({ role: r.role, namespaceSlug: r.ns_slug, groupName: r.group_name }));
  // The bootstrap admin group grants platform admin with no role mapping behind it (§5).
  const bootstrap = bootstrapGroup ? groups.rows.find((g) => g.entra_object_id === bootstrapGroup) : undefined;
  if (bootstrap && !roleRows.some((r) => r.role === "platform_admin" && r.groupName === bootstrap.display_name)) {
    roleRows.unshift({ role: "platform_admin", namespaceSlug: null, groupName: bootstrap.display_name });
  }

  const dirMask = overviewMask(c.rules.directory);
  const visitMask = overviewMask(c.rules.visits);
  return {
    userId: u.id,
    displayName: userLabel(u.display_name, u.email),
    email: u.email ?? "",
    status: u.status,
    avatar: u.avatar,
    createdAt: iso(u.created_at)!,
    firstSeen: iso(u.first_seen),
    lastSeen: iso(u.last_seen),
    lastSeenPage: u.last_seen_page,
    visitFrequency:
      visitMask ?? classifyVisits({ firstSeen: u.first_seen, visitsSince: u.visits_since, today: u.today, activeDays: u.visit_days ?? [] }),
    jobTitle: dirMask ?? u.job_title,
    department: dirMask ?? u.department,
    officeLocation: dirMask ?? u.office_location,
    isPlatformAdmin: access.isPlatformAdmin === true,
    roles: roleRows,
    groups: groups.rows.map((g) => g.display_name),
    follows: { following: num(follows.rows[0]?.following), followers: num(follows.rows[0]?.followers) },
  };
}

// ── The three reads (§76.10) ────────────────────────────────────────────────

export interface UserOverview {
  user: OverviewUser;
  counts: Record<OverviewSection, OverviewCount>;
  isSelf: boolean;
}

/** The identity card, the Account section and every header count. Writes nothing. */
export async function getUserOverview(c: Ctx): Promise<UserOverview> {
  const [user, counts] = await Promise.all([loadAccount(c), loadCounts(c)]);
  return { user, counts, isSelf: c.viewer.userId === c.subject.id };
}

export interface OverviewPage {
  items: Row[];
  /** Null when the list is hidden by the user or switched off. */
  total: number | null;
  hasMore: boolean;
  meta?: Row;
  hidden?: true;
  off?: true;
}

/** What a mention token reads as in an excerpt (§76.5): `@Name`, `#ns/slug`. */
function mentionLabel(r: ResolvedMention | undefined): string | undefined {
  if (!r) return undefined;
  if (r.kind === "user") return r.erased ? r.name : `@${r.name}`;
  if (r.state === "ok") return `#${r.ns}/${r.slug}`;
  // A platform admin can see every skill, so this does not occur; kept for the shared type.
  if (r.state === "restricted") return "a restricted skill";
  return r.label ? `#${r.label}` : "a deleted skill";
}

/** Replace each row's message `body` with its excerpt, so a full message never leaves this file. */
async function excerptRows(c: Ctx, items: Row[]): Promise<Row[]> {
  const mentions = await resolveMentions(c.viewer, items.map((i) => String(i.id)));
  return items.map(({ body, ...rest }) => ({ ...rest, excerpt: overviewExcerpt(String(body ?? ""), (t) => mentionLabel(mentions[t])) }));
}

async function loadRows(c: Ctx, def: ListDef, limit: number, offset: number): Promise<Row[]> {
  const { rows } = await pool.query<Row>(def.rows, [c.subject.id, limit, offset]);
  const items = rows.map(def.map);
  return def.excerpt ? excerptRows(c, items) : items;
}

/** A list's total. A count that names no parameter (the fixed three key rows) binds none. */
async function loadTotal(c: Ctx, def: ListDef): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(`select (${def.count})::int as n`, def.count.includes("$1") ? [c.subject.id] : []);
  return num(rows[0]?.n);
}

/** One page of one list, newest first. `key` comes from `resolveOverviewList`, never raw input. */
export async function getOverviewList(c: Ctx, key: OverviewListKey, limit: number, offset: number): Promise<OverviewPage> {
  const def = LISTS[key];
  const mask = def.masked?.(c);
  if (mask) return { items: [], total: null, hasMore: false, ...mask };
  const [total, items, meta] = await Promise.all([
    loadTotal(c, def),
    loadRows(c, def, limit, offset),
    def.meta ? def.meta(c) : Promise.resolve(undefined),
  ]);
  return { items, total, hasMore: offset + limit < total, ...(meta ? { meta } : {}) };
}

// ── Export (§76.9) ──────────────────────────────────────────────────────────

interface ExportList { total: number | null; items: Row[]; truncated?: true; meta?: Row; hidden?: true; off?: true }

export interface OverviewExport {
  exportedAt: string;
  exportedBy: { userId: string; displayName: string };
  appVersion: string;
  user: OverviewUser;
  sections: Record<OverviewSection, { total: OverviewCount; lists: Record<string, ExportList> }>;
}

/**
 * The whole overview as one object: every list complete (cut at `cap` rows and marked
 * `truncated`), under the same hidden rules and with the same excerpts as the page. Writes nothing;
 * the route records `user.overview_exported` with `overviewExportCounts`.
 */
export async function exportUserOverview(c: Ctx, appVersion: string, cap = OVERVIEW_EXPORT_CAP): Promise<OverviewExport> {
  const [overview, viewer] = await Promise.all([
    getUserOverview(c),
    pool.query<{ display_name: string; email: string }>(`select display_name, email from users where id = $1::uuid`, [c.viewer.userId]),
  ]);
  const sections = {} as OverviewExport["sections"];
  // One section at a time: an export is rare and may be large, and it must not take the whole pool.
  for (const section of OVERVIEW_SECTIONS) {
    const lists: Record<string, ExportList> = {};
    for (const list of OVERVIEW_LISTS[section] as readonly string[]) {
      const def = LISTS[`${section}.${list}` as OverviewListKey];
      const mask = def.masked?.(c);
      if (mask) { lists[list] = { total: null, items: [], ...mask }; continue; }
      const rows = await loadRows(c, def, cap + 1, 0);
      const meta = def.meta ? await def.meta(c) : undefined;
      const truncated = rows.length > cap;
      const items = truncated ? rows.slice(0, cap) : rows;
      // An untruncated list's total is what was read; a cut one asks for the real number.
      const total = truncated ? await loadTotal(c, def) : items.length;
      lists[list] = { total, items, ...(truncated ? { truncated: true as const } : {}), ...(meta ? { meta } : {}) };
    }
    sections[section] = { total: overview.counts[section], lists };
  }
  return {
    exportedAt: new Date().toISOString(),
    exportedBy: { userId: c.viewer.userId, displayName: userLabel(viewer.rows[0]?.display_name, viewer.rows[0]?.email) },
    appVersion,
    user: overview.user,
    sections,
  };
}

/** Rows per section in an export — the `after` of its audit row. Numbers only, never content. */
export function overviewExportCounts(e: OverviewExport): Record<string, number> {
  const out: Record<string, number> = {};
  for (const section of OVERVIEW_SECTIONS) {
    out[section] = Object.values(e.sections[section].lists).reduce((sum, l) => sum + l.items.length, 0);
  }
  return out;
}

// ── Audit (§76.8) ───────────────────────────────────────────────────────────

/**
 * Record that `viewerId` opened `subjectId`'s overview: at most one `user.overview_viewed` per
 * admin, per person, per UTC day, and none for the admin's own. Best effort by design — two tabs
 * opened in the same instant may both write, an open is never left unrecorded. Returns whether a
 * row was written.
 */
export async function recordOverviewView(viewerId: string, subjectId: string): Promise<boolean> {
  const isSelf = viewerId === subjectId;
  let viewedToday = false;
  if (!isSelf) {
    const { rows } = await pool.query(
      `select 1 from audit_log
        where actor_user_id = $1::uuid and action = $3 and target_type = 'user' and target_id = ($2::uuid)::text
          and created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
        limit 1`,
      [viewerId, subjectId, OVERVIEW_VIEWED_ACTION],
    );
    viewedToday = rows.length > 0;
  }
  if (!shouldAuditOverviewView({ isSelf, viewedToday })) return false;
  await appendAudit(pool, { actorUserId: viewerId, action: OVERVIEW_VIEWED_ACTION, targetType: "user", targetId: subjectId });
  return true;
}

/** Record an export: every one, the admin's own included, because a file leaves skilly. */
export async function recordOverviewExport(viewerId: string, subjectId: string, counts: Record<string, number>): Promise<void> {
  await appendAudit(pool, { actorUserId: viewerId, action: OVERVIEW_EXPORTED_ACTION, targetType: "user", targetId: subjectId, after: { rows: counts } });
}

/**
 * One non-erased account by id, in the shape of the Administration user pickers — what
 * `/admin?deleteUser=<id>` needs to put a person in *Find a user to delete* (§76.10). Null for an
 * unknown, malformed or erased id.
 */
export async function findUserForPicker(id: string): Promise<{ userId: string; displayName: string; email: string; status: "active" | "inactive"; avatar: string | null } | null> {
  if (!UUID_RE.test(id)) return null;
  const { rows } = await pool.query<{ id: string; display_name: string; email: string; status: "active" | "inactive"; avatar: string | null }>(
    `select id, display_name, email, status, avatar from users where id = $1::uuid and erased_at is null`,
    [id],
  );
  const r = rows[0];
  return r ? { userId: r.id, displayName: userLabel(r.display_name, r.email), email: r.email, status: r.status, avatar: r.avatar } : null;
}
