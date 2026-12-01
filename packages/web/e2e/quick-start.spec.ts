// e2e: the Quick start page's two connect steps (SKILLY_SPEC.md §23). "Two more ways to connect
// your agent" renders in position 4 with its same-tab Marketplaces button; "Work with skilly from
// your agent" renders in position 5 with the MCP server button and its own screenshot. The closing
// card carries both links.
import { authedTest as test, expect } from "./fixtures";

test.describe("Quick start — connect step (§23)", () => {
  test("step 4 renders after Install, before the MCP step, with the Marketplaces link", async ({ page }) => {
    await page.goto("/quick-start", { waitUntil: "domcontentloaded" });
    const headings = page.locator("main section h2");
    await expect(headings.filter({ hasText: "Two more ways to connect your agent" })).toBeVisible({ timeout: 25_000 });
    const titles = await headings.allTextContents();
    const i = titles.indexOf("Two more ways to connect your agent");
    expect(titles[i - 1]).toBe("Install it into your agent");
    expect(titles[i + 1]).toBe("Work with skilly from your agent");

    const card = page.locator("main section", { hasText: "Two more ways to connect your agent" });
    const mkt = card.getByRole("link", { name: /^Marketplaces/ });
    await expect(mkt).toHaveAttribute("href", "/catalog/marketplaces");
    // Same-tab: internal buttons never carry the external new-tab target.
    await expect(mkt).not.toHaveAttribute("target", "_blank");
    // The MCP server button moved to step 5, which is about using it.
    await expect(card.getByRole("link", { name: /^MCP server/ })).toHaveCount(0);
    await expect(card.getByText("Step 5 shows how.")).toBeVisible();
    await expect(card.locator("img")).toHaveAttribute("src", "/quickstart/connect.png");
  });

  // §23 Step 5 — how to use the MCP server: connect, what to ask, the boundary, safety.
  test("step 5 renders between the connect step and Manage, with the MCP server link and screenshot", async ({ page }) => {
    await page.goto("/quick-start", { waitUntil: "domcontentloaded" });
    const headings = page.locator("main section h2");
    await expect(headings.filter({ hasText: "Work with skilly from your agent" })).toBeVisible({ timeout: 25_000 });
    const titles = await headings.allTextContents();
    const i = titles.indexOf("Work with skilly from your agent");
    expect(titles[i - 1]).toBe("Two more ways to connect your agent");
    expect(titles[i + 1]).toBe("Manage what you've installed");

    const card = page.locator("main section", { hasText: "Work with skilly from your agent" });
    const mcp = card.getByRole("link", { name: /^MCP server/ });
    await expect(mcp).toHaveAttribute("href", "/mcp-server");
    await expect(mcp).not.toHaveAttribute("target", "_blank");
    await expect(card.locator("img")).toHaveAttribute("src", "/quickstart/mcp.png");
    await expect(card.locator("img")).toHaveAttribute("alt", "The MCP server page showing how to connect Claude Code, Claude Desktop, VS Code and Cursor");
    // The screenshot is a real file, not a broken image. It loads lazily, so bring it into view.
    await card.locator("img").scrollIntoViewIfNeeded();
    await expect.poll(() => card.locator("img").evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 25_000 }).toBeGreaterThan(0);

    // What to ask, in the reader's words — and no command: the MCP page hands that out.
    await expect(card.getByText(/Search skilly for a skill that writes release notes/)).toBeVisible();
    await expect(card.getByText(/exactly your permissions/)).toBeVisible();
    await expect(card.getByText(/claude mcp add/)).toHaveCount(0);
    await expect(card.locator("pre, .code")).toHaveCount(0);
  });

  test("the MCP server button lands on the MCP page", async ({ page }) => {
    await page.goto("/quick-start", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".colophon-version")).toBeVisible({ timeout: 25_000 });
    const card = page.locator("main section", { hasText: "Work with skilly from your agent" });
    await card.getByRole("link", { name: /^MCP server/ }).click({ timeout: 25_000 });
    await expect(page).toHaveURL(/\/mcp-server$/, { timeout: 25_000 });
    await expect(page.getByRole("heading", { name: "MCP server" })).toBeVisible({ timeout: 25_000 });
  });

  test("the closing card links to Marketplaces and MCP server", async ({ page }) => {
    await page.goto("/quick-start", { waitUntil: "domcontentloaded" });
    const cta = page.locator(".qs-cta");
    await expect(cta.getByRole("link", { name: "Marketplaces" })).toHaveAttribute("href", "/catalog/marketplaces", { timeout: 25_000 });
    await expect(cta.getByRole("link", { name: "MCP server" })).toHaveAttribute("href", "/mcp-server");
  });

  // §23 / §31.5 — the achievements card: unnumbered, sits between the last step and the contribute
  // card, and carries the single in-app button into the profile's Achievements card.
  test("the achievements card renders after the last step, before contribute", async ({ page }) => {
    await page.goto("/quick-start", { waitUntil: "domcontentloaded" });
    const headings = page.locator("main section h2");
    await expect(headings.filter({ hasText: "Collect the badges as you go" })).toBeVisible({ timeout: 25_000 });
    const titles = await headings.allTextContents();
    const i = titles.indexOf("Collect the badges as you go");
    expect(titles[i - 1]).toBe("Stay in the loop");
    expect(titles[i + 1]).toBe("Want to contribute a skill?");

    const card = page.locator("main section", { hasText: "Collect the badges as you go" });
    const link = card.getByRole("link", { name: /^My achievements/ });
    await expect(link).toHaveAttribute("href", "/profile#achievements");
    await expect(link).not.toHaveAttribute("target", "_blank");
    await expect(card.locator("img")).toHaveAttribute("src", "/quickstart/achievements.png");
  });

  test("the My achievements button lands on the profile's Achievements card", async ({ page }) => {
    await page.goto("/quick-start", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".colophon-version")).toBeVisible({ timeout: 25_000 });
    const card = page.locator("main section", { hasText: "Collect the badges as you go" });
    await card.getByRole("link", { name: /^My achievements/ }).click({ timeout: 25_000 });
    await expect(page).toHaveURL(/\/profile#achievements$/, { timeout: 25_000 });
    await expect(page.getByTestId("achievements-card")).toBeVisible({ timeout: 25_000 });
  });

  test("the Marketplaces button lands on the directory", async ({ page }) => {
    await page.goto("/quick-start", { waitUntil: "domcontentloaded" });
    // Wait for the shell to hydrate before clicking: a click that races a dev-server recompile /
    // hydration can be swallowed, and the assertion below would then time out on the old URL.
    await expect(page.locator(".colophon-version")).toBeVisible({ timeout: 25_000 });
    const card = page.locator("main section", { hasText: "Two more ways to connect your agent" });
    await card.getByRole("link", { name: /^Marketplaces/ }).click({ timeout: 25_000 });
    // Generous: the first hit on /catalog/marketplaces pays the `next dev` on-demand compile.
    await expect(page).toHaveURL(/\/catalog\/marketplaces$/, { timeout: 25_000 });
    await expect(page.locator(".colophon-version")).toBeVisible({ timeout: 25_000 });
  });
});
