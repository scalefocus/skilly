// §29: the caller's own live MCP connections — one row per client they have authorized. Powers the
// Connections list on /mcp-server. Read-only; revocation is the DELETE on [grantId].
//
// §77.12: it also carries `clients`, the approved clients the Connect card renders from — the four
// documented tools by tag (null when none is set up) and any other usable client. A client ID is an
// identifier, not a credential, so every signed-in user may see it.
import { currentAccess } from "../../../../lib/guard";
import { listConnections, publicBaseUrl } from "../../../../lib/mcpOauth";
import { connectClients } from "../../../../lib/mcpClients";
import { getPlatformSettings } from "../../../../lib/settings";
import { pool } from "../../../../lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const access = await currentAccess();
  if (!access?.userId) return Response.json({ error: "unauthenticated" }, { status: 401 });
  const [settings, connections, clients] = await Promise.all([
    getPlatformSettings(pool),
    listConnections(access.userId),
    connectClients(),
  ]);
  return Response.json({
    // The page still renders (and still lists connections to revoke) when MCP is switched off —
    // "off" is a kill-switch, not a purge (§29).
    enabled: settings.mcpEnabled,
    serverUrl: `${publicBaseUrl()}/mcp`,
    connections,
    clients,
  });
}
