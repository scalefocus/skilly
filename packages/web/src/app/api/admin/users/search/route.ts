// Platform-admin: typeahead over non-erased users for the "Delete User Info" pickers (§4) and the
// "User overview" card (§76.7). `?id=<userId>` returns that one account instead — what
// `/admin?deleteUser=<id>` uses to put a person in the picker (§76.10).
import { currentAccess } from "../../../../../lib/guard";
import { searchUsers } from "../../../../../lib/eraseUser";
import { findUserForPicker } from "../../../../../lib/userOverview";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const access = await currentAccess();
  if (!access) return Response.json({ error: "unauthenticated" }, { status: 401 });
  if (!access.isPlatformAdmin) return Response.json({ error: "platform admin required" }, { status: 403 });

  const params = new URL(req.url).searchParams;
  const id = params.get("id");
  if (id !== null) {
    // An unknown, malformed or erased id is simply no result — never an error (§76.10).
    const user = await findUserForPicker(id.trim());
    return Response.json({ users: user ? [user] : [] });
  }

  const q = (params.get("q") ?? "").trim();
  if (q.length < 3) return Response.json({ users: [] });
  return Response.json({ users: await searchUsers(q) });
}
