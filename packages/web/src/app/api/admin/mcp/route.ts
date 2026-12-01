// §29 Administration → MCP server: status for the admin card. Platform admin only.
//
// §77.12: the client list is three values — the clients an admin approved (or the release shipped),
// the clients that registered themselves before approval was required and nobody has approved, and
// how many of those there are in all (the card lists the 200 most recently used).
import { currentAccess } from "../../../../lib/guard";
import { publicBaseUrl } from "../../../../lib/mcpOauth";
import { adminMcpStatus } from "../../../../lib/mcpClients";
import { getPlatformSettings } from "../../../../lib/settings";
import { pool } from "../../../../lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const access = await currentAccess();
  if (!access?.isPlatformAdmin) return Response.json({ error: "platform admin required" }, { status: 403 });
  const [settings, status] = await Promise.all([getPlatformSettings(pool), adminMcpStatus()]);
  return Response.json({
    enabled: settings.mcpEnabled,
    accessTtlMinutes: settings.mcpAccessTtlMinutes,
    refreshTtlDays: settings.mcpRefreshTtlDays,
    maxInlineUploadBytes: settings.mcpMaxInlineUploadBytes,
    maxResourceBytes: settings.mcpMaxResourceBytes,
    serverUrl: `${publicBaseUrl()}/mcp`,
    ...status,
  });
}
