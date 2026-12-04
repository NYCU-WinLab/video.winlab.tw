import { eq } from "drizzle-orm";
import { after } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { videos } from "@/lib/schema";
import {
  claimSubmit,
  releaseSubmit,
  saTokenProblem,
  submitTranscription,
} from "@/lib/transcribe";

export const runtime = "nodejs";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user.isAdmin) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }

  const { id } = await params;
  // Checked before the row is reset, so a missing credential keeps the old
  // transcript visible.
  const problem = saTokenProblem();
  if (problem) return Response.json({ error: problem }, { status: 503 });
  const [video] = await db.select().from(videos).where(eq(videos.id, id));
  if (!video) return Response.json({ error: "not found" }, { status: 404 });
  if (!claimSubmit(id)) {
    return Response.json(
      { error: "submit already in progress" },
      { status: 409 },
    );
  }

  try {
    await db
      .update(videos)
      .set({
        transcriptStatus: "pending",
        transcriptError: null,
        transcriptJobId: null,
        transcriptToken: null,
      })
      .where(eq(videos.id, id));
  } catch (err) {
    releaseSubmit(id);
    throw err;
  }
  // submitTranscription releases the claim when it ends.
  after(() => submitTranscription({ ...video }));

  return Response.json({ ok: true, status: "pending" });
}
