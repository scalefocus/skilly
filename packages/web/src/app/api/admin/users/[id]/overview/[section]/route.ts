// Platform-admin: one page of one list of a user's activity overview (SKILLY_SPEC.md §76.10).
// `?list=` picks a list inside a section that has several; `?limit=` (default 10, capped at 100)
// and `?offset=` page it, newest first. It goes through the same gate as the overview call, so a
// section read on its own still leaves the day's `user.overview_viewed` row (§76.8); after the
// page's own overview call that row already exists and nothing more is written.
import { currentAccess } from "../../../../../../../lib/guard";
import { getOverviewList, openOverview } from "../../../../../../../lib/userOverview";
import { withSystemLog } from "../../../../../../../lib/apiLog";
import { overviewPaging, resolveOverviewList } from "@skilly/shared/user-overview";

export const dynamic = "force-dynamic";

export const GET = withSystemLog("/api/admin/users/[id]/overview/[section]", async function GET(req: Request, ctx: { params: Promise<{ id: string; section: string }> }) {
  const { id, section } = await ctx.params;
  // The gate first: a caller who is not a platform admin gets 403 whatever they ask for.
  const gate = await openOverview(await currentAccess(), id);
  if (!gate.ok) return Response.json({ error: gate.error }, { status: gate.status });

  const url = new URL(req.url);
  // The section and list are matched against the fixed set — never interpolated into SQL.
  const target = resolveOverviewList(section, url.searchParams.get("list"));
  if (!target) return Response.json({ error: "unknown section or list" }, { status: 404 });

  const { limit, offset } = overviewPaging(url.searchParams.get("limit"), url.searchParams.get("offset"));
  return Response.json(await getOverviewList(gate.ctx, target.key, limit, offset), { headers: { "cache-control": "no-store" } });
});
