import { auth } from "@/auth";
import { canLinkCloud, listCloudFolder, TokenRevoked } from "@/lib/cloud";
import { cloudToken, dropCloudToken } from "@/lib/cloud-session";

export const runtime = "nodejs";

/**
 * GET /api/cloud/files?folder=<id|shared>: one folder of the admin's own lab
 * cloud (the top without a folder), folders and videos only, as that admin.
 * { linked: false } when this browser has no working link.
 */
export async function GET(req: Request) {
  const session = await auth();
  const email = session?.user.email;
  if (!session?.user.isAdmin || !email)
    return Response.json({ error: "forbidden" }, { status: 403 });
  if (!canLinkCloud())
    return Response.json({ linked: false, available: false });
  const t = await cloudToken(email);
  if (!t) return Response.json({ linked: false, available: true });
  const folder = new URL(req.url).searchParams.get("folder") || null;
  try {
    return Response.json({
      linked: true,
      ...(await listCloudFolder(t.access, folder)),
    });
  } catch (err) {
    if (err instanceof TokenRevoked) {
      await dropCloudToken(null);
      return Response.json({ linked: false, available: true });
    }
    return Response.json(
      { error: err instanceof Error ? err.message : "failed" },
      { status: 502 },
    );
  }
}
