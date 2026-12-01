// One MCP client, platform admin only (§29, §77.12).
//
//   POST   { blocked }  — block / unblock, platform-wide. Blocking refuses its token exchanges and
//                         every MCP request under it WITHOUT revoking anyone's grant, so unblocking
//                         restores service without re-onboarding the org. This is the per-client
//                         incident control, and the reversible one.
//   PATCH  { clientName?, app?, redirectUris?, approved? }
//                       — edit a client, refresh one approved by its identity URL (`redirectUris`
//                         triggers a new fetch), or approve one that registered itself before
//                         approval was required (`approved: true`).
//   DELETE              — remove the client. Its grants, tokens and pending consents go with it, so
//                         it is NOT reversible: those people connect again.
import { currentAccess } from "../../../../../../lib/guard";
import { setClientBlocked } from "../../../../../../lib/mcpOauth";
import { MCP_CLIENT_ADMIN_LIMIT, deleteClient, updateClient, type ClientPatch } from "../../../../../../lib/mcpClients";
import { enforceRateLimit } from "../../../../../../lib/ratelimit";
import { withSystemLog } from "../../../../../../lib/apiLog";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function adminUserId(): Promise<string | null> {
  const access = await currentAccess();
  return access?.userId && access.isPlatformAdmin ? access.userId : null;
}

const forbidden = () => Response.json({ error: "platform admin required" }, { status: 403 });

export async function POST(req: Request, ctx: Ctx) {
  const userId = await adminUserId();
  if (!userId) return forbidden();
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { blocked?: unknown };
  if (typeof body.blocked !== "boolean") {
    return Response.json({ error: "blocked must be true or false" }, { status: 422 });
  }
  const done = await setClientBlocked(id, body.blocked, userId);
  return done ? Response.json({ ok: true, blocked: body.blocked }) : Response.json({ error: "no such client" }, { status: 404 });
}

export const PATCH = withSystemLog("/api/admin/mcp/clients/[id]", async function PATCH(req: Request, ctx: Ctx) {
  const userId = await adminUserId();
  if (!userId) return forbidden();
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as ClientPatch | null;
  if (typeof body !== "object" || body === null) {
    return Response.json({ error: "invalid_body", detail: "expected a JSON object" }, { status: 422 });
  }
  // `redirectUris` may make skilly fetch an identity document, so it draws on the same budget as
  // preview and create.
  if (body.redirectUris !== undefined) {
    const limited = enforceRateLimit("mcp-client-admin", userId, MCP_CLIENT_ADMIN_LIMIT);
    if (limited) return limited;
  }
  const result = await updateClient(id, body, userId);
  if (!result.ok) return Response.json({ error: result.error, detail: result.detail }, { status: result.status });
  return Response.json(result.client);
});

export const DELETE = withSystemLog("/api/admin/mcp/clients/[id]", async function DELETE(_req: Request, ctx: Ctx) {
  const userId = await adminUserId();
  if (!userId) return forbidden();
  const { id } = await ctx.params;
  const done = await deleteClient(id, userId);
  return done ? new Response(null, { status: 204 }) : Response.json({ error: "no such client" }, { status: 404 });
});
