import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OVERVIEW_EXCERPT_LEN,
  OVERVIEW_LISTS,
  OVERVIEW_PAGE_FIRST,
  OVERVIEW_PAGE_MAX,
  OVERVIEW_REVIEW_ACTIONS,
  OVERVIEW_SECTIONS,
  isOverviewMasked,
  overviewExcerpt,
  overviewExportFilename,
  overviewHiddenRules,
  overviewMask,
  overviewPaging,
  resolveOverviewList,
  shouldAuditOverviewView,
  showOverviewLink,
} from "./user-overview.js";

const USER = "11111111-2222-3333-4444-555555555555";
const SKILL = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

// ── Sections and lists (§76.10) ─────────────────────────────────────────────

test("every section has at least one list, and its first list is the default", () => {
  for (const section of OVERVIEW_SECTIONS) {
    const lists = OVERVIEW_LISTS[section];
    assert.ok(lists.length > 0, section);
    assert.deepEqual(resolveOverviewList(section), { section, list: lists[0], key: `${section}.${lists[0]}` });
    assert.deepEqual(resolveOverviewList(section, ""), resolveOverviewList(section), "an empty list value is no list");
    for (const list of lists) {
      assert.deepEqual(resolveOverviewList(section, list), { section, list, key: `${section}.${list}` });
    }
  }
});

test("an unknown section or list is refused", () => {
  assert.equal(resolveOverviewList("account"), null, "the Account section has no list endpoint");
  assert.equal(resolveOverviewList("export"), null);
  assert.equal(resolveOverviewList("nope"), null);
  assert.equal(resolveOverviewList(undefined), null);
  assert.equal(resolveOverviewList("messages", "direct"), null, "direct messages are not a list of the messages section");
  assert.equal(resolveOverviewList("proposals", "__proto__"), null);
});

test("paging: default 10, capped at 100, junk falls back", () => {
  assert.deepEqual(overviewPaging(undefined, undefined), { limit: OVERVIEW_PAGE_FIRST, offset: 0 });
  assert.deepEqual(overviewPaging("25", "10"), { limit: 25, offset: 10 });
  assert.deepEqual(overviewPaging("5000", "0"), { limit: OVERVIEW_PAGE_MAX, offset: 0 });
  assert.deepEqual(overviewPaging("0", "-3"), { limit: OVERVIEW_PAGE_FIRST, offset: 0 });
  assert.deepEqual(overviewPaging("abc", "1.5"), { limit: OVERVIEW_PAGE_FIRST, offset: 0 });
});

// ── Excerpts (§76.5) ────────────────────────────────────────────────────────

test("excerpt: a short message is returned whole", () => {
  assert.equal(overviewExcerpt("Looks good to me."), "Looks good to me.");
  assert.equal(overviewExcerpt(""), "");
});

test("excerpt: whitespace runs, newlines included, collapse to one space", () => {
  assert.equal(overviewExcerpt("first line\n\n  second\tline  "), "first line second line");
});

test("excerpt: markdown is left as typed", () => {
  assert.equal(overviewExcerpt("**bold** and `code`\n- item"), "**bold** and `code` - item");
});

test("excerpt: mention tokens become their labels, an unknown token stays as typed", () => {
  const labels: Record<string, string> = { [`<@${USER}>`]: "@Ada Lovelace", [`<#${SKILL}>`]: "#global/pdf-tools" };
  const body = `Ask <@${USER}> about <#${SKILL}> first`;
  assert.equal(overviewExcerpt(body, (t) => labels[t]), "Ask @Ada Lovelace about #global/pdf-tools first");
  assert.equal(overviewExcerpt(body), body, "no resolver: tokens are kept");
});

test("excerpt: the cut lands at 140 characters and ends with an ellipsis", () => {
  const exact = "x".repeat(OVERVIEW_EXCERPT_LEN);
  assert.equal(overviewExcerpt(exact), exact, "exactly 140 is not cut");
  const long = overviewExcerpt("y".repeat(OVERVIEW_EXCERPT_LEN + 1));
  assert.equal(long, `${"y".repeat(OVERVIEW_EXCERPT_LEN)}…`);
  assert.equal(Array.from(long).length, OVERVIEW_EXCERPT_LEN + 1);
});

test("excerpt: the label counts toward the 140, not the token's raw width", () => {
  const body = `<@${USER}> ${"z".repeat(200)}`;
  const out = overviewExcerpt(body, () => "@Al");
  assert.ok(out.startsWith("@Al zzz"));
  assert.equal(Array.from(out).length, OVERVIEW_EXCERPT_LEN + 1);
});

test("excerpt: an emoji at the cut is not split", () => {
  const out = overviewExcerpt(`${"a".repeat(OVERVIEW_EXCERPT_LEN - 1)}😀😀`);
  assert.equal(out, `${"a".repeat(OVERVIEW_EXCERPT_LEN - 1)}😀…`);
});

// ── Hidden by the user (§76.6) ──────────────────────────────────────────────

const allShown = { directoryHidden: false, achievementsHidden: false, ideaVotesHidden: false, achievementsEnabled: true, visitsEnabled: true };

test("hidden rules: nothing hidden shows everything", () => {
  assert.deepEqual(overviewHiddenRules(allShown), { directory: "shown", visits: "shown", achievements: "shown", votes: "shown" });
});

test("hidden rules: each Profile toggle hides its own values only", () => {
  assert.deepEqual(overviewHiddenRules({ ...allShown, directoryHidden: true }), { directory: "hidden", visits: "hidden", achievements: "shown", votes: "shown" });
  assert.deepEqual(overviewHiddenRules({ ...allShown, achievementsHidden: true }), { directory: "shown", visits: "shown", achievements: "hidden", votes: "shown" });
  assert.deepEqual(overviewHiddenRules({ ...allShown, ideaVotesHidden: true }), { directory: "shown", visits: "shown", achievements: "shown", votes: "hidden" });
});

test("hidden rules: a platform switch reads off, and wins over the person's toggle", () => {
  assert.equal(overviewHiddenRules({ ...allShown, achievementsEnabled: false }).achievements, "off");
  assert.equal(overviewHiddenRules({ ...allShown, achievementsEnabled: false, achievementsHidden: true }).achievements, "off");
  assert.equal(overviewHiddenRules({ ...allShown, visitsEnabled: false }).visits, "off");
  assert.equal(overviewHiddenRules({ ...allShown, visitsEnabled: false, directoryHidden: true }).visits, "off");
  // The directory fields have no platform switch: only the person's toggle hides them.
  assert.equal(overviewHiddenRules({ ...allShown, visitsEnabled: false }).directory, "shown");
});

test("mask markers", () => {
  assert.deepEqual(overviewMask("hidden"), { hidden: true });
  assert.deepEqual(overviewMask("off"), { off: true });
  assert.equal(overviewMask("shown"), null);
  assert.equal(isOverviewMasked({ hidden: true }), true);
  assert.equal(isOverviewMasked({ off: true }), true);
  assert.equal(isOverviewMasked({ hidden: false }), false);
  assert.equal(isOverviewMasked("Engineer"), false);
  assert.equal(isOverviewMasked(null), false);
  assert.equal(isOverviewMasked(7), false);
});

// ── Audit (§76.8) ───────────────────────────────────────────────────────────

test("opening an overview is audited once a day, and never for the admin's own", () => {
  assert.equal(shouldAuditOverviewView({ isSelf: false, viewedToday: false }), true);
  assert.equal(shouldAuditOverviewView({ isSelf: false, viewedToday: true }), false);
  assert.equal(shouldAuditOverviewView({ isSelf: true, viewedToday: false }), false);
  assert.equal(shouldAuditOverviewView({ isSelf: true, viewedToday: true }), false);
});

test("review actions never include the proposer's own", () => {
  const set = new Set<string>(OVERVIEW_REVIEW_ACTIONS);
  for (const proposerAction of ["proposal.created", "proposal.revise", "proposal.resubmit", "proposal.deleted"]) {
    assert.equal(set.has(proposerAction), false, proposerAction);
  }
  for (const reviewerAction of ["proposal.accept", "proposal.reject", "proposal.request_changes", "proposal.start_review"]) {
    assert.equal(set.has(reviewerAction), true, reviewerAction);
  }
});

// ── Hover card row and export name (§76.7, §76.9) ───────────────────────────

test("the hover card row is for platform admins, on a resolved, non-erased card", () => {
  assert.equal(showOverviewLink({ viewerIsPlatformAdmin: true, card: { erased: false } }), true);
  assert.equal(showOverviewLink({ viewerIsPlatformAdmin: true, card: {} }), true, "an older payload without the field is not a tombstone");
  assert.equal(showOverviewLink({ viewerIsPlatformAdmin: true, card: { erased: true } }), false);
  assert.equal(showOverviewLink({ viewerIsPlatformAdmin: true, card: null }), false, "a bubble whose id resolved to nothing");
  assert.equal(showOverviewLink({ viewerIsPlatformAdmin: false, card: { erased: false } }), false);
});

test("the export file name carries the id and the UTC date only", () => {
  assert.equal(overviewExportFilename(USER, new Date("2026-11-30T23:59:59.000Z")), `skilly-user-overview-${USER}-2026-11-30.json`);
});
