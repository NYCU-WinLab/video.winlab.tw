import { eq } from "drizzle-orm";
import { after } from "next/server";
import { db } from "@/lib/db";
import { videos } from "@/lib/schema";
import { storeDelete } from "@/lib/storage";
import { ensureThumbnail, probeDuration } from "@/lib/thumbnail";
import { claimSubmit, submitTranscription } from "@/lib/transcribe";

/** Where a new video's file goes in storage: `<id>-<name>`. */
export function storageName(id: string, name: string) {
  return `${id}-${name.replace(/[^\w.-]+/g, "_")}`;
}

/**
 * Records a video whose file is already in storage, then, after the
 * response, probes its duration, renders a thumbnail and submits it for a
 * transcript. Both an upload and an import from the lab cloud end here.
 */
export async function addVideo(input: {
  id: string;
  filename: string;
  title: string;
  size: number;
  mimeType: string;
  createdBy: string;
}) {
  const row = {
    ...input,
    duration: null,
    createdAt: Date.now(),
    transcriptStatus: "pending",
    transcriptJobId: null,
    transcriptToken: null,
    transcriptError: null,
    transcriptIdempotencyKey: null,
  };
  try {
    await db.insert(videos).values(row);
  } catch (err) {
    await storeDelete(input.filename).catch(() => {});
    throw err;
  }
  // Claimed now, so a poll before after() runs sees the submit in flight.
  claimSubmit(row.id);
  after(() => submitTranscription(row));
  after(async () => {
    const duration = await probeDuration(input.filename);
    if (duration) {
      await db.update(videos).set({ duration }).where(eq(videos.id, input.id));
    }
    await ensureThumbnail(input.id, input.filename, duration);
  });
  return row;
}
