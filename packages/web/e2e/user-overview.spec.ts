// e2e: the user activity overview (SKILLY_SPEC.md §76) — one read-only page per account for
// platform admins. Covers the two ways in (the hover card's *Activity overview* row and the
// *User overview* card on Administration), the identity card, stat strip and Account section, a
// lazily loaded section with an excerpt that links to its thread, the three shortcuts (Audit log
// with the *Actor* chip, Delete user info with the person preselected, Export), and the note on
// Profile. Runs against the dev stack (SKILLY_DEV_AUTH=1): every dev user is a platform admin.
// Opt-in, not part of `pnpm -r test`.
//
// Accepted gap (§76.13): the dev sign-in provider signs in platform admins only, so no spec can
// check that the hover-card row is absent for other users — a unit test covers the card's rule
// (`showOverviewLink`) and the integration tests cover the endpoints' 403.
//
// Class: the `discussion` group (groups.ts) — one test posts a probe comment on a seeded skill's
// thread, which the other discussion specs read. It is deleted in `finally` and swept at the start.
//
// Hardening (helpers/ready.ts): every navigation waits for the hydrated shell, and each click that
// loads data is paired with the response it must trigger.
import { readFile } from "node:fs/promises";
import { test, expect, devSignIn, signedInDisplayName, type Page } from "./fixtures";
import { NAV_TIMEOUT, awaitApi, clickAndAwait, gotoLoaded, gotoReady, probe } from "./helpers/ready";

const OVERVIEW = /\/api\/admin\/users\/[^/]+\/overview$/;
const CARD_API = /\/api\/users\/[^/]+\/card/;
const DISCUSSION_API = "/api/skills/global/pdf-tools/discussion";
const PROBE_LEAD = "e2e overview probe ";

const header = (page: Page, title: string) => page.getByRole("button", { name: new RegExp(`^${title}`) });

async function me(page: Page): Promise<{ userId: string }> {
  const res = await page.request.get("/api/me");
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { userId: string };
}

/** A seeded colleague who is not the signed-in user — the subject of someone else's overview. */
async function colleague(page: Page): Promise<{ userId: string; displayName: string }> {
  const res = await page.request.get("/api/admin/users/search?q=alice");
  expect(res.ok(), await res.text()).toBe(true);
  const { users } = (await res.json()) as { users: { userId: string; displayName: string }[] };
  const own = (await me(page)).userId;
  const other = users.find((u) => u.userId !== own);
  expect(other, "the dev seed has a user matching 'alice'").toBeTruthy();
  return other!;
}

test.describe("user activity overview (§76)", () => {
  test.beforeEach(async ({ page }) => {
    await devSignIn(page);
  });

  test("the hover card's Activity overview row opens the page: identity, stat strip, Account", async ({ page }) => {
    test.setTimeout(180_000); // the first hit compiles the page and its API route
    const name = signedInDisplayName();
    await gotoReady(page, "/profile");

    // Scoped to <main>: the topbar account menu renders the same person's bubble (see
    // directory-hover-card.spec.ts).
    const bubble = page.getByRole("main").getByRole("button", { name: `${name} — profile` });
    await expect(bubble).toBeVisible();
    await clickAndAwait(page, () => bubble.hover(), CARD_API);
    const card = page.getByRole("dialog", { name: new RegExp(`${name} — profile`) });
    const row = card.getByTestId("dircard-overview");
    await expect(row).toBeVisible(); // a platform admin sees the row, on their own card too
    await expect(row).toHaveAttribute("href", /^\/admin\/users\/[0-9a-f-]{36}$/);

    await Promise.all([awaitApi(page, OVERVIEW), row.click()]);
    await expect(page).toHaveURL(/\/admin\/users\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { name: "User overview." })).toBeVisible({ timeout: NAV_TIMEOUT });

    const identity = page.getByTestId("ov-identity");
    await expect(identity).toContainText(name);
    await expect(identity.getByTestId("ov-status")).toHaveText("Enabled");
    // Your own overview has no Reach out and no Delete user info (§76.7).
    await expect(identity.getByRole("button", { name: "Reach out" })).toHaveCount(0);
    await expect(identity.getByTestId("ov-delete-link")).toHaveCount(0);
    await expect(identity.getByTestId("ov-export")).toBeVisible();

    await expect(page.getByTestId("ov-stats").getByRole("button")).toHaveCount(6);
    // Account starts open; every other section starts collapsed.
    await expect(header(page, "Account")).toHaveAttribute("aria-expanded", "true");
    await expect(header(page, "Proposals")).toHaveAttribute("aria-expanded", "false");
    const account = page.getByTestId("ov-account");
    await expect(account).toContainText("Status");
    await expect(account).toContainText("Platform admin");
    await expect(page.getByTestId("ov-follows")).toContainText(/Follows \d+ (person|people) · followed by \d+/);
  });

  test("a section loads when opened: a comment's excerpt links to its thread", async ({ page }) => {
    test.setTimeout(180_000);
    // Sweep a probe an earlier attempt left behind, then post this run's.
    const thread = (await (await page.request.get(`${DISCUSSION_API}?offset=0`)).json()) as { messages: { id: string; body?: string }[] };
    for (const m of thread.messages) {
      if (m.body?.startsWith(PROBE_LEAD)) await page.request.delete(`${DISCUSSION_API}/${m.id}`);
    }
    const body = probe("overview probe");
    const posted = await page.request.post(DISCUSSION_API, { data: { body } });
    expect(posted.ok(), await posted.text()).toBe(true);
    const postedJson = (await posted.json()) as { id?: string; message?: { id: string } };
    const id = postedJson.id ?? postedJson.message?.id;
    expect(id, "the POST returns the comment's id").toBeTruthy();

    try {
      const { userId } = await me(page);
      await gotoLoaded(page, `/admin/users/${userId}`, OVERVIEW);
      await expect(page.getByRole("heading", { name: "User overview." })).toBeVisible({ timeout: NAV_TIMEOUT });

      await clickAndAwait(
        page,
        () => header(page, "Comments and messages").click(),
        /\/overview\/messages\?list=discussion/,
      );
      const list = page.getByTestId("ov-list-messages-discussion");
      const row = list.getByTestId("ov-row").filter({ hasText: body });
      await expect(row).toBeVisible();
      await expect(row.getByTestId("ov-excerpt")).toHaveText(body);
      await expect(row.getByRole("link", { name: "PDF Tools" })).toHaveAttribute("href", "/skills/global/pdf-tools");
      // The stat strip opens a section too: Direct chats jumps to its card.
      await page.getByTestId("ov-stat-directChats").click();
      await expect(header(page, "Direct chats")).toHaveAttribute("aria-expanded", "true");
    } finally {
      await page.request.delete(`${DISCUSSION_API}/${id}`).catch(() => {});
    }
  });

  test("Administration → User overview: find a person and land on their overview", async ({ page }) => {
    test.setTimeout(180_000);
    const other = await colleague(page);
    await gotoReady(page, "/admin");
    await expect(page.getByRole("heading", { name: "Run the platform." })).toBeVisible({ timeout: NAV_TIMEOUT });

    const cardHeader = header(page, "User overview");
    if ((await cardHeader.getAttribute("aria-expanded")) !== "true") await cardHeader.click();
    await expect(cardHeader).toHaveAttribute("aria-expanded", "true");

    const picker = page.getByTestId("user-overview-picker");
    await clickAndAwait(page, () => picker.getByPlaceholder("Search by name or email…").fill("alice"), /\/api\/admin\/users\/search\?q=alice/);
    // By class, not by role: each option holds the person's avatar bubble, which is a
    // `role="button"` of its own with the same name.
    await Promise.all([
      awaitApi(page, OVERVIEW),
      picker.locator(".taginput-opt").filter({ hasText: other.displayName }).click(),
    ]);
    await expect(page).toHaveURL(new RegExp(`/admin/users/${other.userId}$`));
    await expect(page.getByTestId("ov-identity")).toContainText(other.displayName);
    // Someone else's overview carries all four shortcuts.
    await expect(page.getByTestId("ov-identity").getByRole("button", { name: "Reach out" })).toBeVisible();
    await expect(page.getByTestId("ov-delete-link")).toBeVisible();
  });

  test("shortcuts: Audit log with the Actor chip, Delete user info preselected, Export", async ({ page }) => {
    test.setTimeout(240_000);
    const other = await colleague(page);
    const overviewUrl = `/admin/users/${other.userId}`;

    // Audit log → /audit?actor=<id>, with a removable chip.
    await gotoLoaded(page, overviewUrl, OVERVIEW);
    await Promise.all([
      awaitApi(page, new RegExp(`/api/audit\\?.*actor=${other.userId}`)),
      page.getByTestId("ov-audit-link").click(),
    ]);
    await expect(page).toHaveURL(new RegExp(`/audit\\?actor=${other.userId}$`));
    const chip = page.getByTestId("audit-actor-chip");
    await expect(chip).toContainText(`Actor: ${other.displayName}`);
    await chip.getByRole("button", { name: "Remove the actor filter" }).click();
    await expect(chip).toHaveCount(0);
    await expect(page).toHaveURL(/\/audit$/);

    // Delete user info → Administration, the card open, the person in the picker. Nothing is
    // deleted: the typed confirmation is never reached here.
    await gotoLoaded(page, overviewUrl, OVERVIEW);
    await Promise.all([
      awaitApi(page, new RegExp(`/api/admin/users/search\\?id=${other.userId}`)),
      page.getByTestId("ov-delete-link").click(),
    ]);
    await expect(page.getByRole("heading", { name: "Run the platform." })).toBeVisible({ timeout: NAV_TIMEOUT });
    await expect(header(page, "Delete User Info")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".user-picked")).toContainText(other.displayName);
    await expect(page).toHaveURL(/\/admin$/); // the parameter is stripped
    await expect(page.getByRole("button", { name: "Erase user" })).toHaveCount(0);

    // Export → a JSON file named by id and date, holding the sections.
    await gotoLoaded(page, overviewUrl, OVERVIEW);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("ov-export").click()]);
    expect(download.suggestedFilename()).toMatch(new RegExp(`^skilly-user-overview-${other.userId}-\\d{4}-\\d{2}-\\d{2}\\.json$`));
    const file = JSON.parse(await readFile(await download.path(), "utf8")) as { user: { userId: string }; sections: Record<string, { lists: Record<string, unknown> }> };
    expect(file.user.userId).toBe(other.userId);
    expect(Object.keys(file.sections)).toContain("directChats");
    expect(Object.keys(file.sections.messages!.lists)).toEqual(["discussion", "proposals", "requests"]);
  });

  test("Profile tells every user the page exists", async ({ page }) => {
    await gotoReady(page, "/profile");
    const note = page.getByTestId("profile-admin-overview-note");
    await expect(note).toContainText("Platform admins can open an activity overview of your account");
    await expect(note).toContainText("never the text");
  });
});
