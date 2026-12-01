// e2e (API level): the version and the slug are validated at submit (SKILLY_SPEC.md §78.3, §78.4).
// The December 2026 security review stored a version holding a double quote and a `filename*`
// parameter through `POST /api/proposals`; the routes now refuse it — and a new skill's slug of the
// wrong shape — with 422 before anything is read or written. Signed in through the dev stack
// (SKILLY_DEV_AUTH=1), driving the real routes. Write-free: every request here is refused, so
// there is nothing to clean up.
import { randomUUID } from "node:crypto";
import { test, expect, devSignIn } from "./fixtures";

/** The payload of the report: it ended the quoted filename and added its own parameter. */
const REPORT_PAYLOAD = `1.0.0"; filename*=UTF-8''x.html; y="`;
const VERSION_MESSAGE = "the version must be a valid semver (e.g. 1.2.3)";

test.describe("submit validation (§78)", () => {
  test("POST /api/proposals and /api/publish refuse an invalid version or slug, and store nothing", async ({ page }) => {
    await devSignIn(page);
    // A marker no other spec uses: whatever a refused request carried must not exist afterwards.
    const marker = `e2e-sv-${Date.now().toString(36)}`;
    // `metadata` overrides the defaults key by key. A `skillSlug: undefined` override really sends no
    // slug (JSON drops the key) — a defaulted parameter would have quietly sent the marker instead.
    const body = (over: Record<string, unknown>, metadata: Record<string, unknown> = {}) => ({
      namespaceSlug: "team-a",
      semver: "1.0.0",
      metadata: { skillSlug: marker, title: `${marker} title`, description: "submit validation probe", toolHarness: "generic", visibility: "org", categories: [], ...metadata },
      artifactObjectKey: `uploads/nobody/${marker}.bundle`,
      ...over,
    });

    // A handful of cases per route — the full tables are unit-tested (shared semver / skill-slug
    // tests); this proves the routes are wired, and stays far inside the per-user rate limit
    // (30 a minute) that other specs' submissions share.
    for (const route of ["/api/proposals", "/api/publish"]) {
      // The version: the report's payload, a short one, a non-string; then an over-long one.
      for (const semver of [REPORT_PAYLOAD, "1.2", 7]) {
        const res = await page.request.post(route, { data: body({ semver }) });
        expect(res.status(), `${route} ${JSON.stringify(semver)}`).toBe(422);
        expect(await res.json()).toEqual({ error: VERSION_MESSAGE, code: "invalid_version" });
      }
      const long = await page.request.post(route, { data: body({ semver: `1.0.0-${"a".repeat(59)}` }) });
      expect(long.status()).toBe(422);
      expect(await long.json()).toEqual({ error: "the version must be at most 64 characters", code: "invalid_version" });

      // A NEW skill's slug: a quote and a parameter, an uppercase letter, missing.
      for (const slug of [`${marker}"; filename*=UTF-8''evil.html; y="`, `${marker}-UPPER`, undefined]) {
        const res = await page.request.post(route, { data: body({}, { skillSlug: slug }) });
        expect(res.status(), `${route} ${JSON.stringify(slug)}`).toBe(422);
        const j = await res.json();
        expect(j.code).toBe("invalid_slug");
        expect(j.error).toMatch(/^the skill slug must be lowercase letters, digits and hyphens/);
        expect(JSON.stringify(j)).not.toContain("evil.html"); // the refusal never repeats the value
      }
    }

    // Control: a valid version and slug get PAST the check and meet the routes' ordinary answers.
    const noNamespace = await page.request.post("/api/proposals", { data: body({ namespaceSlug: `${marker}-no-such-namespace` }) });
    expect(noNamespace.status()).toBe(404);
    const noBundle = await page.request.post("/api/publish", { data: { ...body({}), artifactObjectKey: undefined } });
    expect(noBundle.status()).toBe(422);
    expect((await noBundle.json()).code).toBeUndefined();

    // Nothing was stored for this user under the marker.
    const mine = await (await page.request.get("/api/proposals")).json();
    expect(JSON.stringify(mine.mine ?? [])).not.toContain(marker);
  });

  test("resubmit refuses an invalid version before it looks at the proposal", async ({ page }) => {
    await devSignIn(page);
    for (const newSemver of [REPORT_PAYLOAD, "1.2", 7]) {
      const res = await page.request.post(`/api/proposals/${randomUUID()}/actions`, { data: { action: "resubmit", newSemver } });
      expect(res.status(), JSON.stringify(newSemver)).toBe(422);
      expect(await res.json()).toEqual({ error: VERSION_MESSAGE, code: "invalid_version" });
    }
  });
});
