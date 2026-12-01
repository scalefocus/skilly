// The retired Dynamic Client Registration endpoint (SKILLY_SPEC.md §77.3).
//
// It used to answer an unauthenticated POST with a working client_id for a client whose name and
// return address the caller chose. A security review reported exactly that, and no amount of
// hardening makes an endpoint that creates state for an anonymous caller attributable. So nothing
// registers itself any more: a platform admin approves each client on the Administration page, and
// the server metadata advertises no `registration_endpoint`.
//
// Every method gets the same `410 Gone`. The handler reads no body and touches no database, so it
// needs no rate limit, and it answers the same whether MCP is on or off. The route stays on WEB —
// the proxy split is unchanged (§13) — so an old client sees this answer rather than a 404.
import { publicBaseUrl } from "../../../lib/mcpOauth";

export const dynamic = "force-dynamic";

function gone(): Response {
  return Response.json(
    {
      error: "registration_not_supported",
      error_description: `This registry does not accept client registrations. A platform administrator approves MCP clients. See ${publicBaseUrl()}/mcp-server.`,
    },
    { status: 410, headers: { "cache-control": "no-store" } },
  );
}

export async function GET() {
  return gone();
}
export async function POST() {
  return gone();
}
export async function PUT() {
  return gone();
}
export async function PATCH() {
  return gone();
}
export async function DELETE() {
  return gone();
}
export async function OPTIONS() {
  return gone();
}
// HEAD carries no body, but it must carry the same status.
export async function HEAD() {
  return new Response(null, { status: 410, headers: { "cache-control": "no-store" } });
}
