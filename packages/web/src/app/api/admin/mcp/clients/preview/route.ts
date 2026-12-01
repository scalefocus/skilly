// §77.5 / §77.12: fetch a client identity document and show it to the admin. Platform admin only.
// Writes nothing.
//
//   { url }  — preview a client that is about to be approved;
//   { id }   — preview a REFRESH of a client already approved by its identity URL; the answer adds
//              `current`, the addresses approved today, so the card can mark what was added or removed.
//
// 200 { clientId, clientName, clientUri, redirectUris[{ uri, leadsTo, loopback, allowed, reason? }] }
// 422 { error, detail } where `error` is a reason of §77.5 (not_https, blocked_host, unreachable, …).
import { currentAccess } from "../../../../../../lib/guard";
import { MCP_CLIENT_ADMIN_LIMIT, previewIdentity } from "../../../../../../lib/mcpClients";
import { enforceRateLimit } from "../../../../../../lib/ratelimit";
import { withSystemLog } from "../../../../../../lib/apiLog";

export const dynamic = "force-dynamic";

export const POST = withSystemLog("/api/admin/mcp/clients/preview", async function POST(req: Request) {
  const access = await currentAccess();
  if (!access?.userId || !access.isPlatformAdmin) {
    return Response.json({ error: "platform admin required" }, { status: 403 });
  }
  const limited = enforceRateLimit("mcp-client-admin", access.userId, MCP_CLIENT_ADMIN_LIMIT);
  if (limited) return limited;

  const body = (await req.json().catch(() => null)) as { url?: unknown; id?: unknown } | null;
  if (typeof body !== "object" || body === null) {
    return Response.json({ error: "invalid_body", detail: "expected a JSON object" }, { status: 422 });
  }
  const result = await previewIdentity(body.id !== undefined ? { id: body.id } : { url: body.url });
  if (!result.ok) return Response.json({ error: result.error, detail: result.detail }, { status: result.status });
  return Response.json(result.preview);
});
