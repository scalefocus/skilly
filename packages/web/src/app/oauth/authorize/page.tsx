// §29 OAuth authorize + consent. A SERVER component, because this is the one leg of the flow that
// needs the Auth.js/Entra session — which is why the authorization endpoint lives in `web` while
// the token endpoint and the MCP endpoint live on the worker.
//
// Flow: validate the request, THE CLIENT FIRST (§77.6: only a client a platform admin approved gets
// any further) → if signed out, bounce through sign-in and come back here → show the consent screen
// naming the client, where the browser returns to, and exactly what the client will be able to do →
// the user approves or declines, and POST /oauth/consent hands the browser back to the client either
// way (through its own hand-off page, never a redirect — see lib/consentPages.ts).
//
// Security notes that matter on this page:
//   - an unverifiable client_id / redirect_uri is NEVER redirected to (that would make skilly an
//     open redirector); the user sees an error instead (RFC 6749 §4.1.2.1);
//   - nothing the client declared about itself is shown as its identity: the heading carries the
//     approved name, and the line under it says where THIS request's return address leads;
//   - the consent form carries only an opaque request id — the validated request is held
//     server-side, so no hidden field can be tampered with between render and submit;
//   - the page is never cached.
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../lib/auth";
import { resolveUserAccess } from "../../../lib/access";
import { getMcpEnabled } from "../../../lib/settings";
import { checkAuthorizeRequest, stashAuthorizeRequest, publicBaseUrl } from "../../../lib/mcpOauth";
import { consentScreenModel } from "../../../lib/consentPages";

export const dynamic = "force-dynamic";

const shell: React.CSSProperties = {
  maxWidth: 520,
  margin: "48px auto",
  padding: "28px 30px",
  border: "1px solid var(--line)",
  borderRadius: "var(--radius-lg, 14px)",
  background: "var(--surface)",
  color: "var(--ink)",
  fontFamily: "var(--font-body)",
};

/**
 * The non-redirecting error page. `lead` is printed in bold ahead of the message, and `printed` as
 * plain mono text under it — the identity URL an unapproved client sent (§77.6). It is text an
 * admin can copy, never a link: the caller chose it.
 */
function ErrorCard({ message, lead, printed }: { message: string; lead?: string; printed?: string }) {
  return (
    <div style={shell}>
      <h1 style={{ fontSize: 19, margin: "0 0 10px", fontFamily: "var(--font-display, var(--font-body))" }}>
        This connection request isn&rsquo;t valid
      </h1>
      <p style={{ fontSize: 14, lineHeight: 1.6, color: "var(--muted)", margin: "0 0 14px" }}>
        {lead && <strong style={{ color: "var(--ink)" }}>{lead}</strong>}
        {lead && !message.startsWith(",") ? " " : ""}
        {message}
      </p>
      {printed && (
        <p
          data-testid="refused-client-id"
          style={{ fontSize: 12.5, lineHeight: 1.6, margin: "0 0 14px", fontFamily: "var(--font-mono)", overflowWrap: "anywhere", userSelect: "all" }}
        >
          {printed}
        </p>
      )}
      <p style={{ fontSize: 13, lineHeight: 1.6, color: "var(--faint)", margin: 0 }}>
        Nothing was authorized. This is usually a misconfigured client — check the MCP server URL in
        its settings, or start again from the <a href="/mcp-server">MCP page</a>.
      </p>
    </div>
  );
}

export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!(await getMcpEnabled())) {
    return <ErrorCard message="A platform administrator has turned the MCP server off on this registry." />;
  }

  const sp = await searchParams;
  // Preserve repeats rather than collapsing them: a parameter supplied more than once must be
  // REJECTED (OAuth 2.1), and checkAuthorizeRequest can only see that if we append every value.
  // Collapsing to v[0] here silently resolved `redirect_uri=<registered>&redirect_uri=<attacker>`
  // to the registered value and treated it as verified. §29.
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (typeof v === "string") params.append(k, v);
    else if (Array.isArray(v)) for (const one of v) params.append(k, one);
  }

  // Before sign-in on purpose (§77.6): a client that is not approved never reaches a sign-in page.
  const check = await checkAuthorizeRequest(params);
  if (!check.ok) {
    // §49.5: every malformed request gets the page — this endpoint never redirects before consent.
    return <ErrorCard message={check.error} lead={check.lead} printed={check.printed} />;
  }

  const session = await getServerSession(authOptions);
  const oid = (session as { oid?: string } | null)?.oid;
  if (!oid) {
    // Sign in first, then come straight back to this exact authorize URL.
    const callbackUrl = `/oauth/authorize?${params.toString()}`;
    redirect(`/api/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  }
  const access = await resolveUserAccess(oid);
  if (!access.userId) {
    return <ErrorCard message="Your account isn't provisioned in this registry yet — ask an administrator to check your directory sync." />;
  }

  const requestId = await stashAuthorizeRequest(access.userId, check.client, check.request);
  const screen = consentScreenModel(check.client, check.request);

  const row: React.CSSProperties = { fontSize: 13.5, lineHeight: 1.7, margin: 0, color: "var(--ink)" };
  return (
    <div style={shell}>
      <h1 style={{ fontSize: 19, margin: "0 0 6px", fontFamily: "var(--font-display, var(--font-body))" }}>
        Connect <strong>{screen.clientName}</strong> to skilly?
      </h1>
      <p data-testid="consent-destination" style={{ fontSize: 13, color: "var(--muted)", lineHeight: 1.6, margin: "0 0 4px" }}>
        After you answer, your browser returns to{" "}
        <strong style={{ color: "var(--ink)", fontFamily: "var(--font-mono)", fontWeight: 600 }}>{screen.destination}</strong>.
      </p>
      <p data-testid="consent-vouch" style={{ fontSize: 12.5, color: "var(--faint)", lineHeight: 1.6, margin: "0 0 18px" }}>
        {screen.vouch}
      </p>

      <p style={{ fontSize: 13.5, color: "var(--muted)", lineHeight: 1.6, margin: "0 0 10px" }}>
        Signed in as <strong style={{ color: "var(--ink)" }}>{session?.user?.name ?? "you"}</strong>. If you approve, this
        client will be able to act as you — with exactly your permissions, nothing more:
      </p>
      <ul style={{ margin: "0 0 16px", padding: "0 0 0 20px", display: "grid", gap: 6 }}>
        <li style={row}>read the catalog you can already see, including skill contents</li>
        <li style={row}>create install commands for skills you can access</li>
        <li style={row}>submit proposals, comments, ratings and skill requests as you</li>
      </ul>
      <p style={{ fontSize: 13, color: "var(--muted)", lineHeight: 1.6, margin: "0 0 4px" }}>It will not be able to:</p>
      <ul style={{ margin: "0 0 18px", padding: "0 0 0 20px", display: "grid", gap: 6 }}>
        <li style={row}>approve or reject proposals — review decisions stay in the browser</li>
        <li style={row}>administer the platform, or delete anything permanently</li>
      </ul>

      <p style={{ fontSize: 12.5, color: "var(--faint)", lineHeight: 1.6, margin: "0 0 20px" }}>
        Anything it creates is marked as coming from an agent, and you can revoke this connection at
        any time from the <a href="/mcp-server">MCP page</a>.
      </p>

      <form method="post" action="/oauth/consent" style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
        <input type="hidden" name="requestId" value={requestId} />
        <button type="submit" name="decision" value="deny" className="btn btn-sm">
          Decline
        </button>
        <button type="submit" name="decision" value="approve" className="btn btn-sm btn-primary">
          Approve
        </button>
      </form>

      <p style={{ fontSize: 11.5, color: "var(--faint)", margin: "18px 0 0", fontFamily: "var(--font-mono)" }}>
        {publicBaseUrl()}/mcp
      </p>
    </div>
  );
}
