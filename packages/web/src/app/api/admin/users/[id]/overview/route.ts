// Platform-admin: one account's activity overview — the identity card, the Account section and
// every header count (SKILLY_SPEC.md §76.10). The gate records the open: at most one
// `user.overview_viewed` per admin, per person, per UTC day, and none for the admin's own (§76.8).
import { currentAccess } from "../../../../../../lib/guard";
import { getUserOverview, openOverview } from "../../../../../../lib/userOverview";
import { withSystemLog } from "../../../../../../lib/apiLog";

export const dynamic = "force-dynamic";

export const GET = withSystemLog("/api/admin/users/[id]/overview", async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  // 401, then 403, then 404 — the role before the id, so a non-admin learns nothing about ids (§76.2).
  // The open is recorded inside the gate, BEFORE anything is read: if the audit write fails, so
  // does the request — an open is never left unrecorded.
  const gate = await openOverview(await currentAccess(), (await ctx.params).id);
  if (!gate.ok) return Response.json({ error: gate.error }, { status: gate.status });

  return Response.json(await getUserOverview(gate.ctx), { headers: { "cache-control": "no-store" } });
});
