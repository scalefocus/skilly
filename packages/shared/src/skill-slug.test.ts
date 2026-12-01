// The skill slug shape (SKILLY_SPEC.md §78.4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isSkillSlug, normalizeSkillSlug, INVALID_SLUG_CODE, INVALID_SLUG_MESSAGE, SKILL_SLUG_MAX_LEN } from "./skill-slug.js";
import { isImportableName } from "./repo-import.js";

const GOOD = ["a", "7", "pdf-tools", "a1", "1a", "a--b", "a-", "x".repeat(SKILL_SLUG_MAX_LEN)];
const BAD: unknown[] = [
  "", " ", "A", "Pdf-Tools", "pdf_tools", "-pdf", "pdf tools", "pdf.tools", "pdf/tools", "pdf\\tools",
  'pdf"; filename*=UTF-8\'\'x.html; y="', "pdf\ntools", "пдф", "pdf-é", "x".repeat(SKILL_SLUG_MAX_LEN + 1),
  5, true, {}, ["pdf"], null, undefined,
];

test("isSkillSlug: lowercase letters, digits and hyphens, starting with a letter or digit, 1–64 characters", () => {
  for (const s of GOOD) assert.ok(isSkillSlug(s), JSON.stringify(s));
  for (const s of BAD) assert.ok(!isSkillSlug(s), JSON.stringify(s));
  assert.equal(SKILL_SLUG_MAX_LEN, 64);
});

test("isSkillSlug does not trim — a padded slug is not in the shape", () => {
  assert.ok(!isSkillSlug(" pdf-tools"));
  assert.ok(!isSkillSlug("pdf-tools "));
  assert.ok(!isSkillSlug("pdf-tools\n"));
});

test("normalizeSkillSlug trims, then requires the shape; it never lowercases", () => {
  assert.deepEqual(normalizeSkillSlug("  pdf-tools\n"), { ok: true, slug: "pdf-tools" });
  for (const s of GOOD) assert.deepEqual(normalizeSkillSlug(s), { ok: true, slug: s });
  // A bundle's SKILL.md `name` must equal the slug exactly (§6), so an uppercase slug is refused,
  // not rewritten.
  assert.deepEqual(normalizeSkillSlug("PDF-Tools"), { ok: false, error: INVALID_SLUG_MESSAGE });
  for (const s of BAD) assert.deepEqual(normalizeSkillSlug(s), { ok: false, error: INVALID_SLUG_MESSAGE }, JSON.stringify(s));
});

test("the refusal names the rule and the limit", () => {
  assert.equal(INVALID_SLUG_CODE, "invalid_slug");
  assert.equal(
    INVALID_SLUG_MESSAGE,
    "the skill slug must be lowercase letters, digits and hyphens, start with a letter or digit, and be at most 64 characters",
  );
});

test("the repository import's name check IS the slug shape (one rule, §78.4)", () => {
  for (const s of GOOD) assert.equal(isImportableName(s as string), true, JSON.stringify(s));
  for (const s of BAD) assert.equal(isImportableName(s as string), false, JSON.stringify(s));
});
