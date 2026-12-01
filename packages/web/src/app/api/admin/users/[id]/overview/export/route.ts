// Platform-admin: a user's activity overview as a JSON file (SKILLY_SPEC.md §76.9) — what the page
// shows, every list complete, under the same hidden rules. Every export writes
// `user.overview_exported`, the admin's own included, because a file leaves skilly (§76.8).
import { currentAccess } from "../../../../../../../lib/guard";
import { authorizeOverview, exportUserOverview, overviewExportCounts, recordOverviewExport } from "../../../../../../../lib/userOverview";
import { withSystemLog } from "../../../../../../../lib/apiLog";
import { enforceRateLimit } from "../../../../../../../lib/ratelimit";
import { OVERVIEW_EXPORTS_PER_HOUR } from "@skilly/shared/user-overview";
import { overviewExportDisposition } from "../../../../../../../lib/downloadNames";
import { APP_VERSION } from "@skilly/shared/version";

export const dynamic = "force-dynamic";

export const GET = withSystemLog("/api/admin/users/[id]/overview/export", async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const gate = await authorizeOverview(await currentAccess(), (await ctx.params).id);
  if (!gate.ok) return Response.json({ error: gate.error }, { status: gate.status });
  const { viewer, subject } = gate.ctx;

  const limited = enforceRateLimit("user-overview-export", viewer.userId, OVERVIEW_EXPORTS_PER_HOUR, 3_600_000);
  if (limited) return limited;

  const data = await exportUserOverview(gate.ctx, APP_VERSION);
  // Before the file leaves: a failed audit write fails the export.
  await recordOverviewExport(viewer.userId, subject.id, overviewExportCounts(data));

  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      // The id and the UTC date — never the person's name or email (§76.9).
      "content-disposition": overviewExportDisposition(subject.id, new Date()), // §78.6
      "cache-control": "no-store",
    },
  });
});
