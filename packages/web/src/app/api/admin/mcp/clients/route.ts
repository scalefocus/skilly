// §77.12: approve a new MCP client. Platform admin only — this is the ONLY way a client comes to
// exist (the registration endpoint is retired, §77.3).
//
//   { source: "metadata", url, redirectUris, clientName?, app? }  — by its identity URL. The server
//       fetches the document again and accepts only the ticked addresses it finds there.
//   { source: "manual", clientName, redirectUris, app? }          — by hand; skilly issues the ID.
//
// 201 with the client · 409 `client_exists` · 422 for a validation failure, with `detail`.
import { currentAccess } from "../../../../../lib/guard";
import { MCP_CLIENT_ADMIN_LIMIT, createClient, type CreateClientInput } from "../../../../../lib/mcpClients";
import { enforceRateLimit } from "../../../../../lib/ratelimit";
import { withSystemLog } from "../../../../../lib/apiLog";

export const dynamic = "force-dynamic";

export const POST = withSystemLog("/api/admin/mcp/clients", async function POST(req: Request) {
  const access = await currentAccess();
  if (!access?.userId || !access.isPlatformAdmin) {
    return Response.json({ error: "platform admin required" }, { status: 403 });
  }
  const limited = enforceRateLimit("mcp-client-admin", access.userId, MCP_CLIENT_ADMIN_LIMIT);
  if (limited) return limited;

  const body = (await req.json().catch(() => null)) as CreateClientInput | null;
  if (typeof body !== "object" || body === null) {
    return Response.json({ error: "invalid_body", detail: "expected a JSON object" }, { status: 422 });
  }
  const result = await createClient(body, access.userId);
  if (!result.ok) return Response.json({ error: result.error, detail: result.detail }, { status: result.status });
  return Response.json(result.client, { status: 201 });
});
