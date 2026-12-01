// What the submit routes answer before they read or write anything (SKILLY_SPEC.md §78.3, §78.4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSubmittedVersion, checkNewSkillSlug, refusalResponse } from "./submitValidation";

/** The payload of the December 2026 report. */
const REPORT_PAYLOAD = `1.0.0"; filename*=UTF-8''x.html; y="`;

test("a valid version comes back in normal form (trimmed)", () => {
  assert.deepEqual(checkSubmittedVersion("1.2.3"), { ok: true, version: "1.2.3" });
  assert.deepEqual(checkSubmittedVersion(" 1.2.3-beta.1\n"), { ok: true, version: "1.2.3-beta.1" });
});

test("an invalid version is refused with invalid_version and the message the form shows", () => {
  for (const raw of [REPORT_PAYLOAD, "1.2", "v1.2.3", "", 7, null, undefined, { a: 1 }]) {
    assert.deepEqual(
      checkSubmittedVersion(raw),
      { ok: false, refusal: { error: "the version must be a valid semver (e.g. 1.2.3)", code: "invalid_version" } },
      JSON.stringify(raw),
    );
  }
  assert.deepEqual(checkSubmittedVersion(`1.0.0-${"a".repeat(59)}`), {
    ok: false,
    refusal: { error: "the version must be at most 64 characters", code: "invalid_version" },
  });
});

test("a new skill's slug is trimmed and must have the slug shape", () => {
  assert.deepEqual(checkNewSkillSlug(" pdf-tools "), { ok: true, slug: "pdf-tools" });
  for (const raw of ['pdf"; filename*=UTF-8\'\'x.html; y="', "PDF-Tools", "pdf_tools", "-pdf", "", "x".repeat(65), undefined, null, 5]) {
    const r = checkNewSkillSlug(raw);
    assert.equal(r.ok, false, JSON.stringify(raw));
    assert.equal(!r.ok && r.refusal.code, "invalid_slug");
    assert.match(!r.ok ? r.refusal.error : "", /^the skill slug must be lowercase letters, digits and hyphens/);
  }
});

test("the refusal is a 422 whose body is { error, code } — and never repeats the submitted value", async () => {
  const v = checkSubmittedVersion(REPORT_PAYLOAD);
  assert.equal(v.ok, false);
  const res = refusalResponse((v as { refusal: { error: string; code: "invalid_version" } }).refusal);
  assert.equal(res.status, 422);
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), { error: "the version must be a valid semver (e.g. 1.2.3)", code: "invalid_version" });
  assert.ok(!text.includes("x.html"));
});
