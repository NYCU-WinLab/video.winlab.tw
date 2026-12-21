import { auth } from "@/auth";
import { cloudDownload, isVideoName, measure, TokenRevoked } from "@/lib/cloud";
import { cloudToken, dropCloudToken } from "@/lib/cloud-session";
import { addVideo, storageName } from "@/lib/ingest";
import {
  MAX_TITLE_LENGTH,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_LABEL,
} from "@/lib/limits";
import { storeDelete, storePut } from "@/lib/storage";

export const runtime = "nodejs";

const MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
};

const refuse = (error: string, status = 400) =>
  Response.json({ error }, { status });

/**
 * POST /api/videos/import { id, title }: copies one video from the admin's
 * own lab cloud into video's storage, as that admin, then adds it like an
 * upload. The size and sha256 the portal gives are checked against the
 * bytes that arrived; anything else is removed again. The cloud token is
 * dropped afterwards, so video keeps none.
 */
export async function POST(req: Request) {
  const session = await auth();
  const email = session?.user.email;
  if (!session?.user.isAdmin || !email) return refuse("forbidden", 403);
  const input = (await req.json().catch(() => null)) as {
    id?: unknown;
    title?: unknown;
  } | null;
  const id = typeof input?.id === "string" ? input.id : "";
  const title = typeof input?.title === "string" ? input.title.trim() : "";
  if (!id || !title) return refuse("file and title are required");
  if (title.length > MAX_TITLE_LENGTH)
    return refuse(`title is longer than ${MAX_TITLE_LENGTH} characters`);

  const t = await cloudToken(email);
  if (!t) return refuse("connect the lab cloud first", 401);
  let file: Awaited<ReturnType<typeof cloudDownload>>;
  try {
    file = await cloudDownload(t.access, id);
  } catch (err) {
    if (err instanceof TokenRevoked) {
      await dropCloudToken(null);
      return refuse("connect the lab cloud first", 401);
    }
    return refuse(err instanceof Error ? err.message : "failed", 502);
  }
  if (!isVideoName(file.name)) return refuse("this file is not a video");
  if (file.size <= 0) return refuse("this file is empty");
  if (file.size > MAX_UPLOAD_BYTES)
    return refuse(`file is larger than the ${MAX_UPLOAD_LABEL} limit`, 413);

  const response = await fetch(file.url).catch(() => null);
  if (!response?.ok || !response.body)
    return refuse("The lab cloud is not reachable, try again later", 502);
  const videoId = crypto.randomUUID();
  const filename = storageName(videoId, file.name);
  const counted = measure(file.size);
  try {
    await storePut(
      filename,
      response.body.pipeThrough(counted.stream),
      file.size,
    );
  } catch (err) {
    await storeDelete(filename).catch(() => {});
    throw err;
  }
  if (counted.seen() !== file.size || counted.sha256() !== file.sha256) {
    await storeDelete(filename).catch(() => {});
    return refuse("the copy did not match the cloud file, try again", 502);
  }

  const ext = file.name.split(".").pop()!.toLowerCase();
  const row = await addVideo({
    id: videoId,
    filename,
    title,
    size: file.size,
    mimeType: MIME[ext] ?? "video/mp4",
    createdBy: email,
  });
  await dropCloudToken(t);
  return Response.json(row, { status: 201 });
}
