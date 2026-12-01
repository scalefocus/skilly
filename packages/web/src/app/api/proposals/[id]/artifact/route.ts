// Download a proposal's hosted bundle for review. Gated exactly like the proposal detail
// (reviewer of the namespace or the submitter — 404 otherwise, so restricted proposals
// never leak). Streams the immutable uploaded artifact; not an install, not counted.
// A stored bundle that fails the §6 archive entry check is not served (409, after the gate).
import { getServerSession } from "next-auth";
import { authOptions } from "../../../../../lib/auth";
import { resolveUserAccess } from "../../../../../lib/access";
import { pool } from "../../../../../lib/db";
import { getProposalDetail } from "../../../../../lib/proposals";
import { enforceRateLimit } from "../../../../../lib/ratelimit";
import { withSystemLog } from "../../../../../lib/apiLog";
import { proposalArtifactResponse } from "../../../../../lib/proposalArtifact";

export const dynamic = "force-dynamic";

// System-logged (§25) so a 409 refusal reaches platform admins — there is no sweep (§6).
export const GET = withSystemLog("/api/proposals/[id]/artifact", async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  const oid = (session as { oid?: string } | null)?.oid;
  if (!oid) return Response.json({ error: "unauthenticated" }, { status: 401 });
  const access = await resolveUserAccess(oid);
  if (!access.userId) return Response.json({ error: "unknown user" }, { status: 403 });
  const limited = enforceRateLimit("download", access.userId, 60);
  if (limited) return limited;

  const detail = await getProposalDetail(pool, (await ctx.params).id, access, access.userId);
  if (!detail) return Response.json({ error: "not found" }, { status: 404 });

  const latest = detail.revisions.at(-1);
  const key = latest?.payload.artifactObjectKey;
  if (!latest || !key) return Response.json({ error: "this proposal has no hosted bundle (pointer source)" }, { status: 404 });

  return proposalArtifactResponse({
    artifactObjectKey: key,
    artifactFilename: latest.payload.artifactFilename,
    slug: latest.payload.metadata?.skillSlug,
    version: detail.proposedSemver,
    revisionNo: latest.revisionNo,
  });
});
