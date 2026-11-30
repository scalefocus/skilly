// User activity overview (SKILLY_SPEC.md §76): the pure rules shared by the web API, the page and
// the tests — which sections and lists exist, how a message becomes an excerpt, what a person's
// Profile toggles hide, and when opening an overview writes its audit row. No DB, no React.
import { splitMentionSegments } from "./mentions.js";

/** The sections of the page, in page order (§76.4). `account` is not here: it has no list. */
export const OVERVIEW_SECTIONS = [
  "proposals",
  "reviews",
  "skills",
  "requests",
  "ideas",
  "messages",
  "directChats",
  "installs",
  "picks",
  "achievements",
  "integrations",
  "audit",
] as const;
export type OverviewSection = (typeof OVERVIEW_SECTIONS)[number];

/** The lists inside each section, in page order. The first one is the section's default. */
export const OVERVIEW_LISTS = {
  proposals: ["proposals"],
  reviews: ["actions", "assigned"],
  skills: ["maintains", "versions"],
  requests: ["requests"],
  ideas: ["suggested", "upvoted"],
  messages: ["discussion", "proposals", "requests"],
  directChats: ["peers"],
  installs: ["installed", "agent", "downloads"],
  picks: ["ratings", "watches", "hypes", "collections"],
  achievements: ["badges"],
  integrations: ["mcp", "keys", "ai"],
  audit: ["actions", "events"],
} as const satisfies Record<OverviewSection, readonly string[]>;

export type OverviewListKey = { [S in OverviewSection]: `${S}.${(typeof OVERVIEW_LISTS)[S][number]}` }[OverviewSection];

export function isOverviewSection(v: unknown): v is OverviewSection {
  return typeof v === "string" && (OVERVIEW_SECTIONS as readonly string[]).includes(v);
}

/**
 * Resolve the `:section` path segment and the optional `list` query value to one known list, or
 * null when either is unknown (the route answers 404, §76.10). No `list` = the section's first.
 */
export function resolveOverviewList(section: unknown, list?: string | null): { section: OverviewSection; list: string; key: OverviewListKey } | null {
  if (!isOverviewSection(section)) return null;
  const lists = OVERVIEW_LISTS[section] as readonly string[];
  const name = list == null || list === "" ? lists[0]! : list;
  if (!lists.includes(name)) return null;
  return { section, list: name, key: `${section}.${name}` as OverviewListKey };
}

/** Rows a section shows first, rows *Show more* adds, and the most one request may ask for (§76.3). */
export const OVERVIEW_PAGE_FIRST = 10;
export const OVERVIEW_PAGE_MORE = 25;
export const OVERVIEW_PAGE_MAX = 100;

/** `limit` / `offset` query values as safe integers: default 10, capped at 100, never negative. */
export function overviewPaging(limit: unknown, offset: unknown): { limit: number; offset: number } {
  const l = Number(limit);
  const o = Number(offset);
  return {
    limit: Number.isInteger(l) && l > 0 ? Math.min(l, OVERVIEW_PAGE_MAX) : OVERVIEW_PAGE_FIRST,
    offset: Number.isInteger(o) && o > 0 ? o : 0,
  };
}

/** A list in the export is cut here and marked `truncated` (§76.9). */
export const OVERVIEW_EXPORT_CAP = 10_000;
/** Exports one admin may take per hour before the route answers 429 (§76.9). */
export const OVERVIEW_EXPORTS_PER_HOUR = 10;

/** How much of a comment or thread message the overview shows (§76.5). */
export const OVERVIEW_EXCERPT_LEN = 140;

/**
 * The excerpt of a message body (§76.5): each mention token becomes its label, markdown stays as
 * typed, every run of whitespace (newlines included) becomes one space, and a longer text is cut at
 * 140 characters with an ellipsis. `labelOf` gets the token and returns the text to show for it;
 * a token it does not know is kept as typed.
 */
export function overviewExcerpt(body: string, labelOf: (token: string) => string | undefined = () => undefined, max = OVERVIEW_EXCERPT_LEN): string {
  const flat = splitMentionSegments(body ?? "")
    .map((s) => (s.type === "text" ? s.text : (labelOf(s.token) ?? s.token)))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  // Count by code point so an emoji at the cut is never split in half.
  const chars = Array.from(flat);
  return chars.length <= max ? flat : `${chars.slice(0, max).join("")}…`;
}

/** In place of a value the person hid on Profile (§76.6). The value itself never leaves the server. */
export interface OverviewHidden { hidden: true }
/** In place of a value whose feature is switched off for the platform (§76.6). */
export interface OverviewOff { off: true }
export type OverviewMasked = OverviewHidden | OverviewOff;

export function isOverviewMasked(v: unknown): v is OverviewMasked {
  return typeof v === "object" && v !== null && (("hidden" in v && v.hidden === true) || ("off" in v && v.off === true));
}

export type OverviewVisibility = "shown" | "hidden" | "off";

export interface OverviewHiddenInput {
  /** `users.directory_hidden` — *Hide my job title, office and department* (§28). */
  directoryHidden: boolean;
  /** `users.achievements_hidden` (§31). */
  achievementsHidden: boolean;
  /** `users.idea_votes_hidden` — *Show me on feature ideas I upvote* set to Hidden (§60). */
  ideaVotesHidden: boolean;
  /** The platform's `achievements_enabled` switch (§31.7). */
  achievementsEnabled: boolean;
  /** The platform's `visits_enabled` switch (§67.6). */
  visitsEnabled: boolean;
}

/**
 * What the overview may show of the four things a person can hide (§76.6). One rule for every
 * viewer, the admin's own overview and the export included. A platform switch wins over the
 * person's toggle: *Switched off for the platform* says nothing about what they chose.
 */
export function overviewHiddenRules(i: OverviewHiddenInput): {
  directory: Exclude<OverviewVisibility, "off">;
  visits: OverviewVisibility;
  achievements: OverviewVisibility;
  votes: Exclude<OverviewVisibility, "off">;
} {
  return {
    directory: i.directoryHidden ? "hidden" : "shown",
    visits: !i.visitsEnabled ? "off" : i.directoryHidden ? "hidden" : "shown",
    achievements: !i.achievementsEnabled ? "off" : i.achievementsHidden ? "hidden" : "shown",
    votes: i.ideaVotesHidden ? "hidden" : "shown",
  };
}

/** The marker the API puts in place of a value that is not `shown`, or null when it is. */
export function overviewMask(v: OverviewVisibility): OverviewMasked | null {
  return v === "hidden" ? { hidden: true } : v === "off" ? { off: true } : null;
}

/** The audit actions the overview itself writes (§76.8). */
export const OVERVIEW_VIEWED_ACTION = "user.overview_viewed";
export const OVERVIEW_EXPORTED_ACTION = "user.overview_exported";

/**
 * Whether opening an overview writes `user.overview_viewed` (§76.8): never for the admin's own,
 * and only when that admin has no such row for that person since 00:00 UTC today.
 */
export function shouldAuditOverviewView(i: { isSelf: boolean; viewedToday: boolean }): boolean {
  return !i.isSelf && !i.viewedToday;
}

/**
 * The audit actions that count as a review action in the Reviews section (§76.4). The proposer's
 * own actions (`proposal.created`, `proposal.revise`, `proposal.resubmit`) are deliberately absent.
 */
export const OVERVIEW_REVIEW_ACTIONS = [
  "proposal.start_review",
  "proposal.request_changes",
  "proposal.accept",
  "proposal.reject",
  "proposal.owner_accepted",
  "proposal.scan_override",
  "proposal.policy_override",
  "proposal.retargeted",
  "proposal.assigned",
  "proposal.unassigned",
] as const;

/**
 * Whether the hover card shows its *Activity overview* row (§76.7): platform admins only, never on
 * an erased tombstone, and never before the card has resolved to a real user.
 */
export function showOverviewLink(i: { viewerIsPlatformAdmin: boolean; card: { erased?: boolean } | null }): boolean {
  return i.viewerIsPlatformAdmin && i.card !== null && i.card.erased !== true;
}

/** The export's file name (§76.9): the id and the UTC date, never the name or the email. */
export function overviewExportFilename(userId: string, at: Date): string {
  return `skilly-user-overview-${userId}-${at.toISOString().slice(0, 10)}.json`;
}
