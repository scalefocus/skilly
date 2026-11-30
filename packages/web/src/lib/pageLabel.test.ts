// Unit tests for the presence page-beacon route→label resolver (SKILLY_SPEC.md §4). Pure — no
// React, no DB. Run via `pnpm --filter @skilly/web test:unit`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveStaticPageLabel } from "./pageLabel";

test("resolveStaticPageLabel: exact match for the home route", () => {
  assert.equal(resolveStaticPageLabel("/"), "Overview");
});

test("resolveStaticPageLabel: prefix match for fixed pages", () => {
  assert.equal(resolveStaticPageLabel("/catalog"), "Catalog");
  assert.equal(resolveStaticPageLabel("/admin"), "Administration");
  assert.equal(resolveStaticPageLabel("/system-log"), "System log");
  assert.equal(resolveStaticPageLabel("/whats-new"), "What's new");
  // §26 Naming: the propose page is labelled as a destination ("Propose skills"), like its sidebar item.
  assert.equal(resolveStaticPageLabel("/propose"), "Propose skills");
  // The achievements hall (§31.5) beacons a generic label; the page overrides it with the person's name.
  assert.equal(resolveStaticPageLabel("/achievements/123e4567-e89b-12d3-a456-426614174000"), "Achievements");
});

test("resolveStaticPageLabel: dynamic-title routes fall back to their generic default", () => {
  // The specific title (e.g. "Skill: <name>") is applied client-side once the page's own data
  // has loaded (usePageLabelOverride) — this resolver only ever sees the static default.
  assert.equal(resolveStaticPageLabel("/skills/marketing/seo-checklist"), "Skill");
  assert.equal(resolveStaticPageLabel("/requests/abc-123"), "Requested skills");
  assert.equal(resolveStaticPageLabel("/proposals/xyz-789"), "Review queue");
});

test("resolveStaticPageLabel: longest-prefix match doesn't get shadowed", () => {
  // /system-log must resolve to its own label, not fall through to an unrelated shorter prefix.
  assert.equal(resolveStaticPageLabel("/system-log"), "System log");
  assert.notEqual(resolveStaticPageLabel("/system-log"), resolveStaticPageLabel("/"));
  // The Marketplaces page nests under /catalog in the URL but is its own page (§30.6 Page 3).
  assert.equal(resolveStaticPageLabel("/catalog/marketplaces"), "Marketplaces");
  assert.equal(resolveStaticPageLabel("/catalog"), "Catalog");
  // §73.8 Administration → Signing is its own page, not "Administration"; §73.7 /verify has its own label.
  assert.equal(resolveStaticPageLabel("/admin/signing"), "Signing");
  assert.equal(resolveStaticPageLabel("/verify"), "Verify files");
  // §76: the user activity overview is labelled by its name, never by whose overview it is.
  assert.equal(resolveStaticPageLabel("/admin/users/11111111-2222-3333-4444-555555555555"), "User overview");
});

test("resolveStaticPageLabel: unrecognized routes resolve to null (nothing to beacon)", () => {
  assert.equal(resolveStaticPageLabel("/tokens"), null);
  assert.equal(resolveStaticPageLabel("/some-unmapped-route"), null);
});
