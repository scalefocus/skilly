// e2e: the §29 MCP connect flow — an approved client → authorize → consent → a single-use
// authorization code, plus the /mcp-server page and the admin card.
//
// §77: nothing registers itself. `/oauth/register` is retired (410), and a client exists only
// because a platform admin approved it — so this spec creates its clients the way an admin does,
// through POST /api/admin/mcp/clients, and deletes them when it is done.
//
// DOCUMENTED BOUNDARY: the token endpoint and the MCP endpoint itself live on the WORKER (§29
// "Shape & placement"), and this suite runs against the web dev server only. So this spec covers
// everything web owns — client approval, the consent screen's contents and both of its outcomes, the
// Connections list, and revocation — and stops at the hand-off carrying the code. The worker half
// (code exchange, PKCE verification, refresh rotation, reuse detection, every tool and resource
// read, and the server metadata) is covered by the worker's own integration suites
// (packages/worker/src/mcp/*.test.ts, packages/worker/src/integration/mcpApprovedClients.test.ts).
import { test, expect, devSignIn } from "./fixtures";
import { acceptNextDialog, gotoReady, reloadReady } from "./helpers/ready";

const REDIRECT = "http://127.0.0.1:8976/callback";
// A fixed, valid PKCE pair — S256 is mandatory (OAuth 2.1) and the challenge is checked on the
// worker, so the e2e only needs a well-formed one.
const CODE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

type Page = import("@playwright/test").Page;
/** A client as POST /api/admin/mcp/clients returns it (§77.12). */
type ApprovedClient = { id: string; clientId: string; clientName: string; source: string };

// Approve a client by hand, as a platform admin does on the Administration card. The caller must be
// signed in (devSignIn) — there is no unauthenticated way to create a client any more.
async function approveClient(page: Page, name = "e2e MCP client", redirectUris: string[] = [REDIRECT]): Promise<ApprovedClient> {
  const res = await page.request.post("/api/admin/mcp/clients", {
    data: { source: "manual", clientName: name, redirectUris },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as ApprovedClient;
}

// Deleting a client removes its grants too (§77 decision 12), so this also tidies any connection.
async function removeClient(page: Page, client: ApprovedClient): Promise<void> {
  await page.request.delete(`/api/admin/mcp/clients/${client.id}`).catch(() => null);
}

// One client for every test that only reads the authorize page. Nothing ever approves a connection
// through it. Cached per worker process: the file runs in the single-worker `exclusive` project
// (groups.ts), in order, and a worker restarted after a failure creates it anew.
const SHARED_CLIENT_NAME = `Consent Screen Client ${Date.now()}`;
let shared: ApprovedClient | undefined;
async function sharedClient(page: Page): Promise<ApprovedClient> {
  shared ??= await approveClient(page, SHARED_CLIENT_NAME);
  return shared;
}

// The click-to-copy toast specifically. `role="status"` is NOT unique on an authed page — the shell
// also renders the §31.4 badge-earned toast, the §23 update notice and the header search's
// empty-state bubble as live regions, so a bare getByRole("status") is a strict-mode violation the
// moment the dev user has an unearned badge waiting.
const copyToast = (page: Page) => page.locator(".toast");

// The Claude Code command for a scope (§29): `user` = Every project (the default), `local` = This project.
const claudeCodeCmd = (scope: "user" | "local") =>
  new RegExp(`^claude mcp add --transport http --scope ${scope} skilly https?:\\/\\/\\S+\\/mcp$`);

// The text of a connect snippet (§29). The box named `name` is the click target, but its text also
// holds the positioned `copy` pill, so a text assertion on the box reads "…/mcpcopy". Assert on the
// <code> inside it; click the box itself.
const snippet = (page: Page, name: string) =>
  page.getByRole("button", { name }).locator(".code-cmd");

// The consent form's submit (§29): the POST the Approve / Decline buttons make.
const isConsentSubmit = (r: import("@playwright/test").Response) =>
  r.request().method() === "POST" && new URL(r.url()).pathname === "/oauth/consent";

function authorizeUrl(clientId: string, extra: Record<string, string> = {}) {
  const p = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: CODE_CHALLENGE,
    code_challenge_method: "S256",
    state: "e2e-state",
    ...extra,
  });
  return `/oauth/authorize?${p.toString()}`;
}

test.describe("MCP connect flow (§29)", () => {
  // The shared client is this file's own; remove it when the file is done.
  test.afterAll(async ({ browser }) => {
    if (!shared) return;
    const page = await browser.newPage();
    try {
      await devSignIn(page);
      await removeClient(page, shared);
    } finally {
      shared = undefined;
      await page.close();
    }
  });

  // §77.3: the endpoint that answered an anonymous POST with a working client_id is retired.
  test("the registration endpoint is retired: 410 for every method, and nothing is created", async ({ page }) => {
    // Deliberately signed OUT — this is the caller the security review described. The body is one
    // the old endpoint accepted (RFC 7591).
    const name = `Self-registered ${Date.now()}`;
    const res = await page.request.post("/oauth/register", {
      data: { client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" },
    });
    expect(res.status()).toBe(410);
    expect(res.headers()["cache-control"]).toContain("no-store");
    const body = await res.json();
    expect(body.error).toBe("registration_not_supported");
    expect(body.error_description).toMatch(/A platform administrator approves MCP clients/);
    expect(body).not.toHaveProperty("client_id");

    expect((await page.request.get("/oauth/register")).status()).toBe(410);
    expect((await page.request.put("/oauth/register", { data: {} })).status()).toBe(410);
    expect((await page.request.delete("/oauth/register")).status()).toBe(410);

    // No row was written: an admin sees no client by that name, approved or not.
    await devSignIn(page);
    const status = await (await page.request.get("/api/admin/mcp")).json();
    const names = [...status.approvedClients, ...status.unreviewedClients].map((c: { clientName: string }) => c.clientName);
    expect(names).not.toContain(name);
  });

  // §77.12: every client-management route is platform-admin only.
  test("the client-management routes refuse a caller who is not signed in", async ({ page }) => {
    const id = "00000000-0000-4000-8000-000000000000";
    const manual = { source: "manual", clientName: "Nobody", redirectUris: [REDIRECT] };
    expect((await page.request.get("/api/admin/mcp")).status()).toBe(403);
    expect((await page.request.post("/api/admin/mcp/clients", { data: manual })).status()).toBe(403);
    expect((await page.request.post("/api/admin/mcp/clients/preview", { data: { url: "https://tool.example/client.json" } })).status()).toBe(403);
    expect((await page.request.patch(`/api/admin/mcp/clients/${id}`, { data: { clientName: "x" } })).status()).toBe(403);
    expect((await page.request.delete(`/api/admin/mcp/clients/${id}`)).status()).toBe(403);
    expect((await page.request.post(`/api/admin/mcp/clients/${id}`, { data: { blocked: true } })).status()).toBe(403);
  });

  test("an admin approves a client by hand: an issued client ID, no secret, and validation", async ({ page }) => {
    await devSignIn(page);
    const client = await approveClient(page, `Approved By Hand ${Date.now()}`);
    try {
      expect(client.clientId).toMatch(/^mcp_[A-Za-z0-9_-]{24}$/);
      expect(client.source).toBe("manual");
      expect(client).not.toHaveProperty("clientSecret");
      expect(client).not.toHaveProperty("client_secret");

      // A non-loopback http return address is refused, as it always was.
      const bad = await page.request.post("/api/admin/mcp/clients", {
        data: { source: "manual", clientName: "Bad redirect", redirectUris: ["http://evil.example.com/cb"] },
      });
      expect(bad.status()).toBe(422);
      expect((await bad.json()).error).toBe("invalid_redirect_uris");
    } finally {
      await removeClient(page, client);
    }
  });

  test("the consent screen names the client and states what it can and cannot do", async ({ page }) => {
    await devSignIn(page);
    const client = await sharedClient(page);
    await page.goto(authorizeUrl(client.clientId));

    await expect(page.getByRole("heading", { name: `Connect ${SHARED_CLIENT_NAME} to skilly` })).toBeVisible();
    // §77.6: where the browser goes next, from THIS request's return address — and who vouches for
    // the client. Nothing the client declared about itself is shown.
    await expect(page.getByTestId("consent-destination")).toHaveText("After you answer, your browser returns to 127.0.0.1 on this computer.");
    await expect(page.getByTestId("consent-vouch")).toHaveText("Approved for this registry by its administrators.");
    // The boundaries a user is agreeing to must be on the screen, not just in the docs.
    await expect(page.getByText(/approve or reject proposals/)).toBeVisible();
    await expect(page.getByText(/administer the platform/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Decline" })).toBeVisible();
  });

  test("an unverifiable client_id or redirect_uri renders an error — it never redirects", async ({ page }) => {
    await devSignIn(page);
    await page.goto(authorizeUrl("mcp_does_not_exist"));
    await expect(page.getByRole("heading", { name: /isn.t valid/ })).toBeVisible();
    await expect(page.getByText("This client isn't registered here.")).toBeVisible();
    expect(page.url()).toContain("/oauth/authorize");

    // A single, genuinely unregistered redirect_uri: the mismatch is what's reported.
    const client = await sharedClient(page);
    const mismatch = new URLSearchParams({
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: "https://evil.example.com/cb",
      code_challenge: CODE_CHALLENGE,
      code_challenge_method: "S256",
      state: "e2e-state",
    });
    await page.goto(`/oauth/authorize?${mismatch.toString()}`);
    await expect(page.getByText(/does not match the return addresses approved for this client/)).toBeVisible();
    // Parsed host, not a substring: the unregistered URI is legitimately present in the query we
    // sent, so only the document's own host tells us whether we were redirected to it.
    expect(new URL(page.url()).host).not.toBe("evil.example.com");
    expect(new URL(page.url()).pathname).toBe("/oauth/authorize");
  });

  // §77.6: a tool that presents its published identity, which no admin has approved here. The
  // client is checked BEFORE sign-in, so a signed-out visitor gets the page too — never a sign-in
  // prompt for a client that cannot be used.
  test("an identity URL nobody approved gets the 'isn't approved' page, before any sign-in", async ({ page }) => {
    const identity = `https://unapproved-${Date.now()}.example/oauth/client-metadata.json`;
    await page.goto(authorizeUrl(identity));
    await expect(page.getByRole("heading", { name: /isn.t valid/ })).toBeVisible();
    await expect(page.getByText("This client isn't approved on this registry.")).toBeVisible();
    await expect(page.getByText(/Ask a platform administrator to approve it on the Administration page/)).toBeVisible();
    // The URL is printed so an admin can copy it — as text, never as a link: the caller chose it.
    await expect(page.getByTestId("refused-client-id")).toHaveText(identity);
    await expect(page.locator(`a[href="${identity}"]`)).toHaveCount(0);
    // Still on the authorize URL: not sent to sign in, and not sent to the client.
    expect(new URL(page.url()).pathname).toBe("/oauth/authorize");
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  });

  // OAuth 2.1: a repeated parameter is rejected outright. Smuggling a second redirect_uri past a
  // registered one must NOT resolve to the registered value and sail through as verified. §29.
  test("a redirect_uri supplied twice is rejected rather than resolved to the registered one", async ({ page }) => {
    await devSignIn(page);
    const client = await sharedClient(page);
    await page.goto(`${authorizeUrl(client.clientId)}&redirect_uri=${encodeURIComponent("https://evil.example.com/cb")}`);
    await expect(page.getByText(/redirect_uri parameter was supplied more than once/)).toBeVisible();
    // Still on the registry's own authorize URL. Assert on the parsed host/path, not the raw string:
    // "evil.example.com" legitimately appears in the query we sent, so a substring check would fail
    // on a correct result. What matters is that we never NAVIGATED there.
    const landed = new URL(page.url());
    expect(landed.host).not.toBe("evil.example.com");
    expect(landed.pathname).toBe("/oauth/authorize");
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  });

  test("a missing PKCE challenge renders the error page — it is never redirected to the client (§49.5)", async ({ page }) => {
    await devSignIn(page);
    const client = await sharedClient(page);
    const p = new URLSearchParams({
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: REDIRECT,
      state: "s",
    });
    // The redirect_uri IS verified here, and the endpoint still does not redirect: an authorize
    // endpoint that bounces a malformed request before consent is an open redirector. The OAuth
    // error code lands on the page instead (§49.5).
    const res = await page.request.get(`/oauth/authorize?${p.toString()}`, { maxRedirects: 0 });
    expect(res.status()).toBe(200);
    expect(res.headers().location).toBeUndefined();
    const html = await res.text();
    expect(html).toContain("PKCE is required");
    expect(html).toContain("invalid_request");
    expect(html).not.toContain("Approve");
  });

  test("approving mints a code and lists the connection; revoking removes it", async ({ page }) => {
    await devSignIn(page);
    // Unique per run: a grant survives a failed attempt, so a retry (CI runs with retries:1) would
    // otherwise find TWO connections under the same name and trip strict mode on the listing below.
    const name = `Approve Then Revoke ${Date.now()}`;
    const client = await approveClient(page, name);
    await page.goto(authorizeUrl(client.clientId));

    // The loopback redirect won't resolve — that's fine, we only need the URL the browser was sent to.
    const [nav, consent] = await Promise.all([
      page.waitForRequest((r) => r.url().startsWith(REDIRECT), { timeout: 15_000 }).catch(() => null),
      page.waitForResponse(isConsentSubmit, { timeout: 15_000 }),
      page.getByRole("button", { name: "Approve" }).click(),
    ]);
    // §29: the submit answers with skilly's own hand-off page — a 200, never a redirect. (Status and
    // headers only: the body is gone the moment the page navigates on. It is read in the test below.)
    expect(consent.status()).toBe(200);
    expect(consent.headers().location).toBeUndefined();
    expect(consent.headers()["content-type"]).toContain("text/html");
    const landed = nav?.url() ?? page.url();
    expect(landed).toContain("code=");
    expect(landed).toContain("state=e2e-state");
    // RFC 9207: the issuer is echoed so the client can bind the response.
    expect(landed).toContain("iss=");

    // The grant now shows on the MCP page, and can be revoked from there.
    const list = await (await page.request.get("/api/mcp/connections")).json();
    const conn = (list.connections as Array<{ grantId: string; clientName: string }>).find(
      (c) => c.clientName === name,
    );
    expect(conn, JSON.stringify(list)).toBeTruthy();

    // The hand-off page sends the browser to the loopback callback, which refuses the connection.
    // Let that navigation finish failing before we navigate away, or this goto races it and is
    // interrupted ("interrupted by another navigation to chrome-error://chromewebdata/"). The page
    // passes through /oauth/consent on the way, so wait until it has left /oauth/ altogether.
    await page.waitForURL((u) => !u.toString().includes("/oauth/"), { timeout: 15_000 }).catch(() => {});

    await page.goto("/mcp-server");
    await expect(page.getByRole("heading", { name: "MCP server" })).toBeVisible();
    // In the Connections list — the name is on the page twice, because a client approved by hand
    // with no tag is also listed under "Other approved clients" (§77.9).
    await expect(page.getByTestId("mcp-connections").getByText(name)).toBeVisible();
    await expect(page.getByTestId("other-clients").getByText(name)).toBeVisible();
    // No credential is ever shown in a connect snippet — that's the point of the OAuth flow.
    await expect(page.getByText("x-access-token")).toHaveCount(0);

    const del = await page.request.delete(`/api/mcp/connections/${conn!.grantId}`);
    expect(del.ok(), await del.text()).toBeTruthy();
    const after = await (await page.request.get("/api/mcp/connections")).json();
    expect(
      (after.connections as Array<{ grantId: string }>).some((c) => c.grantId === conn!.grantId),
    ).toBeFalsy();
    await removeClient(page, client);
  });

  test("declining sends access_denied back to the client and creates no connection", async ({ page }) => {
    await devSignIn(page);
    const name = `Declining ${Date.now()}`;
    const client = await approveClient(page, name);
    await page.goto(authorizeUrl(client.clientId));

    const [nav] = await Promise.all([
      page.waitForRequest((r) => r.url().startsWith(REDIRECT), { timeout: 15_000 }).catch(() => null),
      page.getByRole("button", { name: "Decline" }).click(),
    ]);
    expect(nav?.url() ?? page.url()).toContain("error=access_denied");

    const list = await (await page.request.get("/api/mcp/connections")).json();
    expect(
      (list.connections as Array<{ clientName: string }>).some((c) => c.clientName === name),
    ).toBeFalsy();
    await removeClient(page, client);
  });

  // §29: every answer of the consent submit is a page. Submitted through the API context (same
  // session cookie) so the bodies can be read — in the browser the hand-off page is replaced by the
  // next navigation as soon as it arrives.
  test("the consent submit answers with a hand-off page, and a replayed request with the 400 page", async ({ page }) => {
    await devSignIn(page);
    const name = `Hand-off ${Date.now()}`;
    const client = await approveClient(page, name);
    await page.goto(authorizeUrl(client.clientId));
    const requestId = await page.locator('input[name="requestId"]').getAttribute("value");
    expect(requestId).toBeTruthy();

    // maxRedirects: 0 — a redirect answer must be seen as one, not followed to a dead loopback port.
    const first = await page.request.post("/oauth/consent", {
      form: { requestId: requestId!, decision: "deny" },
      maxRedirects: 0,
    });
    expect(first.status(), await first.text()).toBe(200);
    expect(first.headers().location).toBeUndefined();
    expect(first.headers()["content-type"]).toContain("text/html");
    expect(first.headers()["cache-control"]).toContain("no-store");
    const handoff = await first.text();
    // The automatic step and the Continue link go to the same place: the approved return address.
    const target = `${REDIRECT}?error=access_denied`;
    expect(handoff).toContain(`<meta http-equiv="refresh" content="0;url=${target}`);
    expect(handoff).toContain(`href="${target}`);
    expect(handoff).toContain("state=e2e-state");
    expect(handoff).toContain("You declined");
    expect(handoff).toContain(name);
    expect(handoff).not.toMatch(/<script/i);

    // Single-use: the same id again is refused — as a page a person can read, not JSON on a blank
    // tab — and it sends nobody anywhere.
    const replay = await page.request.post("/oauth/consent", {
      form: { requestId: requestId!, decision: "approve" },
      maxRedirects: 0,
    });
    expect(replay.status()).toBe(400);
    expect(replay.headers()["content-type"]).toContain("text/html");
    const refused = await replay.text();
    expect(refused).toContain("expired or was already answered");
    expect(refused).not.toContain('http-equiv="refresh"');
    expect(refused).not.toContain(REDIRECT);

    // The replayed Approve authorized nothing.
    const list = await (await page.request.get("/api/mcp/connections")).json();
    expect(
      (list.connections as Array<{ clientName: string }>).some((c) => c.clientName === name),
    ).toBeFalsy();
    await removeClient(page, client);
  });

  // The regression case for the incident behind v2.66.1 (§22, §29). A deployment's edge proxy
  // replaced skilly's CSP with its own, whose `form-action` did not name the client's origin.
  // Browsers enforce `form-action` across redirects, so the consent form's 303 to the client was
  // dropped: Approve did nothing, and the retry met an already-consumed request. The submit now
  // answers with a same-origin page that navigates on, which `form-action` does not govern.
  test("Approve still reaches the client when an edge proxy replaces the CSP with a strict one", async ({ page }) => {
    await devSignIn(page);
    const name = `Edge CSP ${Date.now()}`;
    const client = await approveClient(page, name);

    // What a hardening edge does: discard the app's policy and send its own. Scripts stay allowed
    // so the dev app shell behaves as usual; `form-action 'self'` is the part under test.
    const EDGE_CSP =
      "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'; " +
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data:; font-src 'self'; connect-src 'self'";
    await page.route(
      (url) => url.pathname === "/oauth/authorize" || url.pathname === "/oauth/consent",
      async (route) => {
        // maxRedirects: 0 — a redirect answer has to reach the BROWSER, where form-action is enforced.
        const response = await route.fetch({ maxRedirects: 0 });
        const headers: Record<string, string> = { ...response.headers(), "content-security-policy": EDGE_CSP };
        delete headers["content-security-policy-report-only"];
        await route.fulfill({ response, headers });
      },
    );

    const consentScreen = await page.goto(authorizeUrl(client.clientId));
    // The edge policy is what the document was served with — otherwise this test proves nothing.
    expect(consentScreen?.headers()["content-security-policy"]).toBe(EDGE_CSP);

    // No `.catch` here: under the old redirect this request is never made, and the test must fail.
    const [nav, consent] = await Promise.all([
      page.waitForRequest((r) => r.url().startsWith(REDIRECT), { timeout: 15_000 }),
      page.waitForResponse(isConsentSubmit, { timeout: 15_000 }),
      page.getByRole("button", { name: "Approve" }).click(),
    ]);
    expect(consent.headers()["content-security-policy"]).toBe(EDGE_CSP);
    expect(nav.url()).toContain("code=");
    expect(nav.url()).toContain("state=e2e-state");

    // The approval created a connection; deleting the client ends it (§77 decision 12).
    const list = await (await page.request.get("/api/mcp/connections")).json();
    expect(
      (list.connections as Array<{ clientName: string }>).some((c) => c.clientName === name),
      JSON.stringify(list),
    ).toBeTruthy();
    const del = await page.request.delete(`/api/admin/mcp/clients/${client.id}`);
    expect(del.status(), await del.text()).toBe(204);
    const after = await (await page.request.get("/api/mcp/connections")).json();
    expect((after.connections as Array<{ clientName: string }>).some((c) => c.clientName === name)).toBeFalsy();
  });

  test("the MCP page shows the server URL and the connect snippets", async ({ page }) => {
    await devSignIn(page);
    await page.goto("/mcp-server");
    // The copy affordance is the box itself, named per field (§29) — not a "Copy" button beside it.
    // Neither box renders until the server URL has loaded, and a cold `next dev` route compile can
    // outlast the default expect timeout, so the first wait is explicit.
    const code = snippet(page, "Copy the Claude Code command");
    await expect(code).toBeVisible({ timeout: 30_000 });
    // Asserted WITH the URL: a bare `getByText("claude mcp add …")` also matches the truncated
    // command the page used to render mid-fetch, so it proved nothing about the URL being there.
    // A fresh context has nothing stored, so the toggle starts on Every project (`--scope user`).
    await expect(code).toHaveText(claudeCodeCmd("user"));
    await expect(page.getByRole("button", { name: "Every project" })).toHaveAttribute("aria-pressed", "true");

    // VS Code reads `servers`, never `mcpServers` (the page once shipped the wrong key).
    const vscode = snippet(page, "Copy the VS Code configuration");
    await expect(vscode).toContainText('"servers"');
    await expect(vscode).not.toContainText("mcpServers");
    await expect(vscode).toContainText(/"url": "https?:\/\/\S+"/);

    const cursor = snippet(page, "Copy the Cursor configuration");
    await expect(cursor).toContainText('"mcpServers"');
    await expect(cursor).toContainText(/"url": "https?:\/\/\S+"/);

    // Claude Desktop / claude.ai: connector steps plus the bare URL to paste — no JSON.
    await expect(page.getByText("Add custom connector")).toBeVisible();
    await expect(snippet(page, "Copy the server URL")).toHaveText(/^https?:\/\/\S+\/mcp$/);
  });

  // §77.9: each block renders from the client that holds its tag. Claude Code and VS Code publish
  // their own identity, so their snippets carry no client ID; Cursor and Claude were approved by
  // hand (migration 0116), so theirs carry the ID skilly issued.
  test("the MCP page: Cursor and Claude carry a client ID, Claude Code and VS Code do not", async ({ page }) => {
    await devSignIn(page);
    await page.goto("/mcp-server");
    const claudeCode = snippet(page, "Copy the Claude Code command");
    await expect(claudeCode).toHaveText(claudeCodeCmd("user"), { timeout: 30_000 });
    await expect(claudeCode).not.toContainText("--client-id");

    const vscode = snippet(page, "Copy the VS Code configuration");
    await expect(vscode).not.toContainText("clientId");
    await expect(page.getByText("Needs VS Code 1.123 or later.")).toHaveCount(0);

    const cursor = snippet(page, "Copy the Cursor configuration");
    await expect(cursor).toContainText('"auth"');
    await expect(cursor).toContainText(/"CLIENT_ID": "mcp_[0-9a-f]{24}"/);
    await expect(cursor).not.toContainText("CLIENT_SECRET");

    await expect(page.getByText("Use your own OAuth client")).toBeVisible();
    await expect(snippet(page, "Copy the Claude client ID")).toHaveText(/^mcp_[0-9a-f]{24}$/);

    // The card says what a client ID is, and that nothing secret goes into a config.
    await expect(page.getByText(/Some clients need a client ID, which identifies the client and is not a secret/)).toBeVisible();

    // The API the page reads: a client ID for a hand-approved client, none for an identity one.
    const info = await (await page.request.get("/api/mcp/connections")).json();
    expect(info.clients.claude_code).toEqual({ source: "metadata", blocked: false });
    expect(info.clients.vscode).toEqual({ source: "metadata", blocked: false });
    expect(info.clients.cursor).toMatchObject({ source: "manual", blocked: false });
    expect(info.clients.cursor.clientId).toMatch(/^mcp_/);
    expect(info.clients.claude.clientId).toMatch(/^mcp_/);
  });

  // §77.9: a blocked client's block says so and shows no snippet; unblocking brings it back.
  test("the MCP page: a blocked tool shows a notice in place of its snippet", async ({ page }) => {
    await devSignIn(page);
    const status = await (await page.request.get("/api/admin/mcp")).json();
    const cursorClient = (status.approvedClients as Array<{ id: string; app: string | null }>).find((c) => c.app === "cursor");
    expect(cursorClient, "the built-in Cursor client").toBeTruthy();
    const setBlocked = (blocked: boolean) => page.request.post(`/api/admin/mcp/clients/${cursorClient!.id}`, { data: { blocked } });
    try {
      expect((await setBlocked(true)).ok()).toBeTruthy();
      await page.goto("/mcp-server");
      await expect(snippet(page, "Copy the Claude Code command")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText("A platform administrator has blocked this client.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Copy the Cursor configuration" })).toHaveCount(0);
    } finally {
      expect((await setBlocked(false)).ok()).toBeTruthy();
    }
    await reloadReady(page);
    await expect(snippet(page, "Copy the Cursor configuration")).toBeVisible({ timeout: 30_000 });
  });

  // §29: one toggle drives Claude Code, VS Code and Cursor, and is remembered in this browser.
  test("the scope toggle switches the snippets and survives a reload", async ({ page }) => {
    await devSignIn(page);
    await page.goto("/mcp-server");
    const code = snippet(page, "Copy the Claude Code command");
    // The command renders only after the client fetch, so the page is hydrated once it is visible.
    await expect(code).toHaveText(claudeCodeCmd("user"), { timeout: 30_000 });
    await expect(page.getByText("Run MCP: Open User Configuration from the Command Palette")).toBeVisible();
    await expect(page.getByText("Save as ~/.cursor/mcp.json")).toBeVisible();

    await page.getByRole("button", { name: "This project" }).click();
    await expect(code).toHaveText(claudeCodeCmd("local"));
    await expect(page.getByRole("button", { name: "This project" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Run it inside the project folder.")).toBeVisible();
    await expect(page.getByText("Save as .vscode/mcp.json in the workspace")).toBeVisible();
    await expect(page.getByText("Save as .cursor/mcp.json in the project")).toBeVisible();

    await reloadReady(page);
    await expect(code).toHaveText(claudeCodeCmd("local"), { timeout: 30_000 });
    await expect(page.getByRole("button", { name: "This project" })).toHaveAttribute("aria-pressed", "true");

    // Back to the default, so the stored choice is the one a fresh visit would make anyway.
    await page.getByRole("button", { name: "Every project" }).click();
    await expect(code).toHaveText(claudeCodeCmd("user"));
  });

  // §29: clicking anywhere in a connect snippet copies the whole thing, the same UX as §23's
  // install-command row. Clipboard permissions are Chromium-only — the suite's only project.
  test("clicking a connect snippet copies it to the clipboard", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await devSignIn(page);
    await page.goto("/mcp-server");

    await page.getByRole("button", { name: "Copy the Claude Code command" }).click();
    await expect(copyToast(page)).toHaveText("✓ Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(claudeCodeCmd("user"));

    await page.getByRole("button", { name: "Copy the VS Code configuration" }).click();
    const vscode = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
    expect(vscode).toMatchObject({ servers: { skilly: { type: "http" } } });
    expect(vscode.servers.skilly.url).toMatch(/^https?:\/\/\S+\/mcp$/);

    await page.getByRole("button", { name: "Copy the Cursor configuration" }).click();
    const cursor = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
    // §77.9: Cursor was approved by hand, so its entry carries the client ID — and never a secret.
    expect(Object.keys(cursor.mcpServers.skilly)).toEqual(["url", "auth"]);
    expect(cursor.mcpServers.skilly.url).toMatch(/^https?:\/\/\S+\/mcp$/);
    expect(Object.keys(cursor.mcpServers.skilly.auth)).toEqual(["CLIENT_ID"]);
    expect(cursor.mcpServers.skilly.auth.CLIENT_ID).toMatch(/^mcp_/);
  });

  // §29: the pill is a sibling of the scrolling box, not a child, so "click the field" and "click
  // the button" only behave identically because the interactive attributes sit on the wrapper.
  // Clicking the pill directly is the case that regresses silently if that ever moves.
  test("clicking the copy pill itself copies, not just the field", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await devSignIn(page);
    await page.goto("/mcp-server");
    await page.evaluate(() => navigator.clipboard.writeText("sentinel"));

    const box = page.getByRole("button", { name: "Copy the Claude Code command" });
    await box.waitFor({ timeout: 30_000 });
    // Click the pill's own centre — not the box's.
    const pill = await box.evaluate((el) => {
      const r = el.querySelector("span.btn")!.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.click(pill.x, pill.y);
    await expect(copyToast(page)).toHaveText("✓ Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(claudeCodeCmd("user"));
  });

  // §29: a drag-select inside a snippet must NOT be hijacked into a full copy — the click event
  // that follows mouseup sees a live selection and is ignored, so a user grabbing just the URL out
  // of a JSON block keeps both their selection and their clipboard. This also guards the
  // `display:block` override: text inside a flex container is not drag-selectable in Chromium at
  // all, so a regression back to .code's flex would fail the precondition below.
  test("drag-selecting inside a snippet does not copy the whole snippet", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await devSignIn(page);
    await page.goto("/mcp-server");
    await page.evaluate(() => navigator.clipboard.writeText("sentinel"));

    const box = page.getByRole("button", { name: "Copy the VS Code configuration" });
    // Derive the drag from the rendered <code> rather than hard-coded pixels: the vertical middle
    // of the block lands on an inner JSON line, which is wide enough to select real characters.
    const geo = await box.evaluate((el) => {
      const r = el.querySelector("code")!.getBoundingClientRect();
      return { x: r.left + 12, y: r.top + r.height / 2 };
    });
    await page.mouse.move(geo.x, geo.y);
    await page.mouse.down();
    await page.mouse.move(geo.x + 200, geo.y, { steps: 10 });
    await page.mouse.up();

    // Precondition, asserted so a drag that selected nothing fails loudly instead of masquerading
    // as a working guard.
    expect(await page.evaluate(() => (window.getSelection()?.toString() ?? "").trim())).not.toBe("");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("sentinel");
  });

  test("the account menu links to the MCP page", async ({ page }) => {
    await devSignIn(page);
    await page.goto("/");
    await page.getByRole("button", { name: /account/i }).click();
    const item = page.getByRole("menuitem", { name: "MCP server" });
    await expect(item).toBeVisible();
    // Never /mcp: that is the worker's endpoint, and behind the proxy the page there is unreachable
    // (§13). proxyRouting.test.ts guards the proxy side; this guards the link.
    await expect(item).toHaveAttribute("href", "/mcp-server");
  });

  test("the admin card reports status and can toggle the server off and back on", async ({ page }) => {
    await devSignIn(page);
    await page.goto("/admin");
    const card = page.locator("section", { has: page.getByRole("heading", { name: "MCP server" }) }).first();
    await card.getByRole("heading", { name: "MCP server" }).click();
    await expect(card.getByText(/Switch off|Switch on/)).toBeVisible();

    // Off is a KILL-SWITCH, not a purge: grants survive, and the /mcp-server page still lists them.
    const off = await page.request.patch("/api/admin/settings", { data: { mcpEnabled: false } });
    expect(off.ok(), await off.text()).toBeTruthy();
    const disabled = await (await page.request.get("/api/mcp/connections")).json();
    expect(disabled.enabled).toBe(false);
    // The retired registration endpoint answers the same with MCP off as with it on (§77.3).
    const reg = await page.request.post("/oauth/register", { data: { redirect_uris: [REDIRECT] } });
    expect(reg.status()).toBe(410);

    const on = await page.request.patch("/api/admin/settings", { data: { mcpEnabled: true } });
    expect(on.ok(), await on.text()).toBeTruthy();
    const enabled = await (await page.request.get("/api/mcp/connections")).json();
    expect(enabled.enabled).toBe(true);
  });

  // §77.10: the Administration card is where a client comes to exist. By hand: a name and return
  // addresses in, a client ID out — then delete it, which is confirmed and cannot be undone.
  test("the admin card adds a client by hand, shows its client ID, and deletes it", async ({ page }) => {
    await devSignIn(page);
    await gotoReady(page, "/admin");
    const card = page.locator('section[data-last-card="mcp"]');
    const head = card.locator(".admin-card-head");
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();

    // The built-in entries are listed as approved, and say they came with the upgrade.
    const approved = card.getByTestId("mcp-approved-client");
    await expect(approved.filter({ hasText: "Claude Code" }).first()).toBeVisible({ timeout: 30_000 });
    await expect(approved.filter({ hasText: "Claude Code" }).first()).toContainText("Added at upgrade");
    await expect(approved.filter({ hasText: "Claude Code" }).first()).toContainText("https://claude.ai/oauth/claude-code-client-metadata");

    const name = `Card Client ${Date.now()}`;
    await card.getByRole("button", { name: "Add a client" }).click();
    const form = card.getByTestId("mcp-add-client");
    await form.getByRole("button", { name: "By hand" }).click();
    await form.getByLabel("Name").fill(name);
    await form.getByLabel("Return addresses, one per line").fill("http://localhost:8787/callback\nhttp://127.0.0.1:8787/callback");
    await form.getByRole("button", { name: "Add", exact: true }).click();

    // The new client ID is shown once, in a copy field, and the client is in the approved list.
    const issued = card.getByTestId("mcp-issued-client-id");
    await expect(issued).toContainText(name, { timeout: 15_000 });
    await expect(issued.locator(".code-cmd")).toHaveText(/^mcp_[A-Za-z0-9_-]{24}$/);
    const row = approved.filter({ hasText: name });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("client ID");
    await expect(row).toContainText("leads to this computer");
    await expect(row).toContainText("Approved by");

    // It is usable at once: /oauth/authorize serves it.
    const clientId = await row.getAttribute("data-client-id");
    expect(clientId).toMatch(/^mcp_/);
    const check = await page.request.get(authorizeUrl(clientId!, { redirect_uri: "http://localhost:50123/callback" }), { maxRedirects: 0 });
    expect(await check.text()).toContain("localhost on this computer");

    const confirmed = acceptNextDialog(page);
    await row.getByRole("button", { name: "Delete" }).click();
    await confirmed;
    await expect(row).toHaveCount(0, { timeout: 15_000 });

    // Deleted means gone: the same request is now an unknown client.
    const gone = await page.request.get(authorizeUrl(clientId!, { redirect_uri: "http://localhost:50123/callback" }), { maxRedirects: 0 });
    // (React escapes the apostrophe in the served HTML.)
    expect(await gone.text()).toMatch(/This client isn(&#x27;|')t registered here\./);
  });
});
