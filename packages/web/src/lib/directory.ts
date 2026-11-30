// Entra directory profile — job title / office / department (SKILLY_SPEC.md §5, §28).
//
// Two things live here: the READ side that backs the hover card (`getUserCard`), and the web-tier
// WRITE side that refreshes the signing-in user's own three fields from Graph `/me` with their
// delegated User.Read token (the same token the provider already uses for the profile photo).
// The other writer is Graph reconciliation in the worker; both overwrite unconditionally.
import { pool } from "./db";
import { userLabel } from "./userLabel";
import { ONLINE_WINDOW_MINUTES } from "./presence";
import { followableSql } from "@skilly/shared/follows";
import { classifyVisits, NEW_USER_DAYS, VISIT_WINDOW_DAYS, type VisitFrequency } from "@skilly/shared/visits";

/** What `GET /api/users/:id/card` returns. Badges are deliberately NOT here — the bubble already
 *  holds the whole `/api/leaders` map for the page (§21) and reads them from memory. */
export interface UserCard {
  userId: string;
  displayName: string;
  email: string;
  jobTitle: string | null;
  officeLocation: string | null;
  department: string | null;
  /** UTC ISO of the user's last authenticated activity, or null if never seen. */
  lastSeen: string | null;
  /** `last_seen` within the FIXED 5-minute window — never the admin-selected one (§4). */
  online: boolean;
  /** §31.10 the person's level = badges earned, or null when the line must not show (level 0,
   *  opted out, or achievements off). The client renders it against the catalog size it imports. */
  achievementCount: number | null;
  /** §31.10 — `users.hero_at` is stamped. The count alone cannot say "Hero": once the catalog
   *  grows past a Hero's tally the level stops equalling the total, and they are still a Hero. */
  achievementHero: boolean;
  /** §35.4 — active, not erased, allows follows. Viewer-independent: whether THIS viewer follows
   *  the person comes from `/api/me/following`, never from here. */
  followable: boolean;
  /** §67.4 — the Visits label's key, or null when the row must not show (opted out, erased,
   *  switched off, or fewer than 7 days observed). Only the label leaves the server, never days. */
  visitFrequency: VisitFrequency | null;
  /** §67.3 — first visit within the last 30 days, active, not opted out, switch on. */
  newUser: boolean;
  /** §76.10 — a GDPR tombstone. Viewer-independent; the card uses it only to leave the
   *  platform admins' *Activity overview* row off (an erased account has no overview). */
  erased: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The hover card's data for one user. Any signed-in user may read any user's card — skilly has no
 * per-user visibility model (invariant #7 governs skills). Returns null for an unknown id (→ 404).
 *
 * The three directory fields come back **null** when the user opted out (`directory_hidden`) or has
 * been erased — they are never serialized to another person's browser in that case. Name, email and
 * presence are unaffected by the opt-out; they are already visible across the app. The same opt-out
 * (and the `visits_enabled` switch) also hides Visits and New user (§67.4).
 */
export async function getUserCard(userId: string): Promise<UserCard | null> {
  if (!UUID_RE.test(userId)) return null; // malformed id → 404, not a Postgres cast error
  const { rows } = await pool.query<{
    id: string;
    display_name: string;
    email: string;
    job_title: string | null;
    office_location: string | null;
    department: string | null;
    directory_hidden: boolean;
    erased_at: Date | null;
    last_seen: Date | null;
    online: boolean;
    achievements_hidden: boolean;
    achievement_count: string;
    achievement_hero: boolean;
    achievements_enabled: boolean;
    followable: boolean;
    status: string;
    first_seen: Date | null;
    recently_first_seen: boolean;
    visit_days: string[];
    today: string;
    visits_since: string | null;
    visits_enabled: boolean;
  }>(
    `select id, display_name, email, job_title, office_location, department, directory_hidden,
            erased_at, last_seen, ${followableSql("users")} as followable,
            (last_seen is not null and last_seen > now() - make_interval(mins => $2::int)) as online,
            achievements_hidden,
            (select count(*) from user_achievements ua where ua.user_id = users.id) as achievement_count,
            (hero_at is not null) as achievement_hero,
            coalesce((select value from platform_settings where key = 'achievements_enabled') <> 'false'::jsonb, true) as achievements_enabled,
            status, first_seen,
            (first_seen is not null and first_seen > now() - make_interval(days => $3::int)) as recently_first_seen,
            array(select d.day::text from user_visit_days d
                   where d.user_id = users.id and d.day > (now() at time zone 'utc')::date - $4::int
                   order by d.day) as visit_days,
            ((now() at time zone 'utc')::date)::text as today,
            (select value #>> '{}' from platform_settings where key = 'visits_since') as visits_since,
            coalesce((select value from platform_settings where key = 'visits_enabled') <> 'false'::jsonb, true) as visits_enabled
       from users where id = $1`,
    [userId, ONLINE_WINDOW_MINUTES, NEW_USER_DAYS, VISIT_WINDOW_DAYS],
  );
  const r = rows[0];
  if (!r) return null;

  // Opted out, or a GDPR tombstone (whose columns are already scrubbed — belt and braces): the
  // card falls back to its "No directory information" state.
  const hidden = r.directory_hidden || r.erased_at !== null;
  // The level line shows only when the feature is on, the person hasn't opted out, they aren't a
  // tombstone, and they have at least one badge — level 0 says nothing worth a line (§31.10).
  const achievementsVisible =
    r.achievements_enabled && !r.achievements_hidden && r.erased_at === null && Number(r.achievement_count) > 0;
  // §67: Visits and New user ride on the same opt-out as the directory fields, plus the platform
  // switch. The label is computed here so day counts and dates never reach another browser.
  const visitsVisible = r.visits_enabled && !hidden;
  const visitFrequency = visitsVisible
    ? classifyVisits({ firstSeen: r.first_seen, visitsSince: r.visits_since, today: r.today, activeDays: r.visit_days ?? [] })
    : null;
  const newUser = visitsVisible && r.status === "active" && r.recently_first_seen === true;
  return {
    userId: r.id,
    displayName: userLabel(r.display_name, r.email),
    email: r.email ?? "",
    jobTitle: hidden ? null : r.job_title,
    officeLocation: hidden ? null : r.office_location,
    department: hidden ? null : r.department,
    lastSeen: r.last_seen ? new Date(r.last_seen).toISOString() : null,
    online: r.online === true,
    achievementCount: achievementsVisible ? Number(r.achievement_count) : null,
    achievementHero: achievementsVisible && r.achievement_hero === true,
    followable: r.followable === true,
    visitFrequency,
    newUser,
    erased: r.erased_at !== null,
  };
}

export interface EntraDirectoryProfile {
  jobTitle: string | null;
  officeLocation: string | null;
  department: string | null;
}

/** Absent/blank → null, so clearing an attribute in Entra clears it here too (§5). */
function dirValue(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s : null;
}

/**
 * Read the signing-in user's own directory profile from Graph with their delegated token.
 * `User.Read` (already requested at sign-in for the photo) covers all three properties, so this
 * needs no new consent. Returns null on any non-2xx / network / parse failure — sign-in must never
 * depend on Graph being reachable, and a failed read must not clear stored values.
 */
export async function fetchEntraDirectoryProfile(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<EntraDirectoryProfile | null> {
  const base = process.env.GRAPH_BASE_URL ?? "https://graph.microsoft.com/v1.0";
  try {
    const res = await fetchImpl(`${base}/me?$select=jobTitle,officeLocation,department`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const j = (await res.json()) as Record<string, unknown>;
    return {
      jobTitle: dirValue(j.jobTitle),
      officeLocation: dirValue(j.officeLocation),
      department: dirValue(j.department),
    };
  } catch {
    return null;
  }
}

/** Persist a freshly-read profile onto the user's row. Unconditional overwrite (§5) — a title the
 *  person no longer holds must not survive their next sign-in. */
export async function saveDirectoryProfile(oid: string, p: EntraDirectoryProfile): Promise<void> {
  await pool.query(
    `update users set job_title = $2, office_location = $3, department = $4, updated_at = now()
      where entra_object_id = $1`,
    [oid, p.jobTitle, p.officeLocation, p.department],
  );
}
