import { eq } from "drizzle-orm";
import { auth } from "@/auth";
import { canView } from "@/lib/access";
import { db } from "@/lib/db";
import { videos } from "@/lib/schema";
import { storeGet } from "@/lib/storage";

export const runtime = "nodejs";

const PASSTHROUGH_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "etag",
];

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await params;
  const [video] = await db.select().from(videos).where(eq(videos.id, id));
  if (!video) return Response.json({ error: "not found" }, { status: 404 });
  if (!(await canView(session.user.email, session.user.isAdmin, id))) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }

  const file = await storeGet(video.filename, req.headers.get("range"));
  if (file.status === 404) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  if (file.status === 416) {
    return new Response(null, { status: 416, headers: file.headers });
  }

  const headers = new Headers();
  for (const name of PASSTHROUGH_HEADERS) {
    const value = file.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!headers.has("content-type")) headers.set("content-type", video.mimeType);
  headers.set("accept-ranges", "bytes");

  return new Response(file.body, { status: file.status, headers });
}
