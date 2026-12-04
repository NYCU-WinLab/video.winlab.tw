import { Readable } from "node:stream";
import { lastSyncAt } from "./sync-state";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "./db";
import { davGet } from "./nextcloud";
import { transcriptSegments, videos, type Video } from "./schema";

const baseUrl = () =>
  (process.env.TRANSCRIBE_URL ?? "https://transcribe.winlab.tw").replace(
    /\/$/,
    "",
  );

/** Transcribe service-account credential (`sa_<uuid>.<secret>`). Required for
 * every new submission. Jobs it creates are owned by the account, so transcribe
 * returns no per-job owner_token and reads must carry this bearer. */
const saToken = () => process.env.TRANSCRIBE_SA_TOKEN?.trim() || null;

/** Legacy personal app token (`tk_…`). Read-only fallback for jobs that were
 * submitted with it before the service account existed. Remove it (and the 404
 * fallback in `readWithFallback`) once no tk_ jobs are pending. */
const legacyToken = () => process.env.TRANSCRIBE_TOKEN?.trim() || null;

const bearer = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const MAX_SUBMIT_TRIES = 3;
const MAX_RETRY_WAIT_MS = 30_000;
let warnedSa401 = false;
/** Videos with a submit in flight in this process. */
const submitting = new Set<string>();

/** Retry-After header (seconds) in ms, capped; `fallbackMs` if absent. */
function retryAfterMs(res: Response, fallbackMs: number) {
  const secs = Number(res.headers.get("retry-after"));
  return Number.isFinite(secs) && secs > 0
    ? Math.min(secs * 1000, MAX_RETRY_WAIT_MS)
    : fallbackMs;
}

/** GET with the service account; on 404 retry with the legacy tk_ token when
 * configured, then (for legacy anonymous jobs that carry an owner_token)
 * without a bearer. */
async function readWithFallback(
  url: string,
  hasOwnerToken: boolean,
  timeoutMs: number,
): Promise<Response> {
  const attempts: Record<string, string>[] = [];
  const sa = saToken();
  const tk = legacyToken();
  if (sa) attempts.push(bearer(sa));
  if (tk) attempts.push(bearer(tk));
  if (hasOwnerToken || attempts.length === 0) attempts.push({});
  let res!: Response;
  let saw404 = false;
  for (let i = 0; i < attempts.length; i++) {
    res = await fetch(url, {
      headers: attempts[i],
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (sa && i === 0 && res.status === 401 && !warnedSa401) {
      warnedSa401 = true;
      console.warn(
        "transcribe rejected the TRANSCRIBE_SA_TOKEN credential (401); it may be revoked",
      );
    }
    if (res.status === 404) saw404 = true;
    const fallThrough =
      res.status === 404 || res.status === 401 || res.status === 403;
    if (!fallThrough || i === attempts.length - 1) break;
    await res.body?.cancel();
  }
  // Every attempt was 404/401/403 and at least one said 404: report 404 so the
  // caller treats the job as not found rather than as a credential problem.
  if (saw404 && (res.status === 401 || res.status === 403)) {
    await res.body?.cancel();
    return new Response(null, { status: 404 });
  }
  return res;
}

type JobCreate = { job_id: string; owner_token: string | null };
type JobStatus = {
  stage: string;
  progress: number;
  error_message: string | null;
};
type Transcript = {
  segments: { start: number; end: number; text: string; speaker?: string }[];
};

/** Retryable submit failure: the same Idempotency-Key is reused next try. */
class RetryableSubmitError extends Error {
  constructor(
    message: string,
    readonly waitMs: number,
  ) {
    super(message);
  }
}

/** One multipart POST, re-streaming the file from Nextcloud (a streamed body
 * cannot be replayed). Throws RetryableSubmitError for network errors, 5xx,
 * 409 and 429; any other failure throws a plain Error. */
async function postJobOnce(
  video: Video,
  token: string,
  idempotencyKey: string,
): Promise<JobCreate> {
  const upstream = await davGet(video.filename);
  if (!upstream.ok || !upstream.body) {
    throw new Error(`WebDAV GET failed: ${upstream.status}`);
  }

  const boundary = "----winlabvideo" + crypto.randomUUID().replace(/-/g, "");
  const enc = new TextEncoder();
  const head = enc.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${video.filename}"\r\n` +
      `Content-Type: ${video.mimeType}\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  // Node's web ReadableStream is async-iterable at runtime; TS lib.dom doesn't know.
  const fileBody = upstream.body as unknown as AsyncIterable<Uint8Array>;
  async function* concat() {
    yield head;
    for await (const chunk of fileBody) yield chunk;
    yield tail;
  }

  try {
    const res = await fetch(`${baseUrl()}/api/jobs`, {
      method: "POST",
      headers: {
        ...bearer(token),
        "Idempotency-Key": idempotencyKey,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      body: Readable.toWeb(Readable.from(concat())) as ReadableStream,
      // @ts-expect-error duplex is required by undici for streaming bodies
      duplex: "half",
    });
    if (!res.ok) {
      const text = await res.text();
      const msg = `transcribe submit failed: ${res.status} ${text}`;
      // 409 is only transient (reservation contention) when it says when to retry.
      if (res.status === 409 && res.headers.has("retry-after")) {
        throw new RetryableSubmitError(msg, retryAfterMs(res, 1000));
      }
      if (res.status === 429) {
        throw new RetryableSubmitError(msg, retryAfterMs(res, 5000));
      }
      if (res.status >= 500) {
        throw new RetryableSubmitError(msg, retryAfterMs(res, 1000));
      }
      throw new Error(msg);
    }
    // Inside the try: a failed body read retries with the same key and the
    // server replays the job.
    return (await res.json()) as JobCreate;
  } catch (err) {
    if (err instanceof RetryableSubmitError || !isNetworkError(err)) throw err;
    throw new RetryableSubmitError(
      `transcribe submit failed: ${err instanceof Error ? err.message : String(err)}`,
      1000,
    );
  }
}

/** Errors thrown by fetch itself or by reading a response body (not our own
 * deliberate non-retryable `Error`s, which carry the "submit failed" prefix). */
const isNetworkError = (err: unknown) =>
  !(err instanceof Error && err.message.startsWith("transcribe submit failed:"));

/** Stream the video out of Nextcloud into a multipart POST to the
 * transcribe service, and mark the video pending/error accordingly.
 * One Idempotency-Key per call: retries within the call reuse it, so
 * transcribe never creates a second job; a later resubmit gets a new key. */
export async function submitTranscription(video: Video) {
  submitting.add(video.id);
  let idempotencyKey = "(none)";
  try {
    const token = saToken();
    if (!token) {
      throw new Error(
        "TRANSCRIBE_SA_TOKEN is not set; cannot submit to transcribe",
      );
    }
    idempotencyKey = `video:${video.id}:${crypto.randomUUID()}`;
    let job: JobCreate | null = null;
    for (let attempt = 1; !job; attempt++) {
      try {
        job = await postJobOnce(video, token, idempotencyKey);
      } catch (err) {
        if (!(err instanceof RetryableSubmitError)) throw err;
        if (attempt >= MAX_SUBMIT_TRIES) {
          throw new Error(
            `${err.message} (gave up after ${MAX_SUBMIT_TRIES} tries)`,
          );
        }
        await sleep(err.waitMs);
      }
    }
    await db
      .update(videos)
      .set({
        transcriptStatus: "pending",
        transcriptJobId: job.job_id,
        transcriptToken: job.owner_token ?? null,
        transcriptError: null,
      })
      .where(eq(videos.id, video.id));
  } catch (err) {
    const message = `${err instanceof Error ? err.message : String(err)} [Idempotency-Key ${idempotencyKey}]`;
    console.error(`transcribe submit failed for ${video.id}: ${message}`);
    // Never overwrite a row that already got a job id (concurrent success).
    await db
      .update(videos)
      .set({ transcriptStatus: "error", transcriptError: message })
      .where(and(eq(videos.id, video.id), isNull(videos.transcriptJobId)));
  } finally {
    submitting.delete(video.id);
  }
}

/** True while a submit for this video is running in this process. */
export const isSubmitting = (id: string) => submitting.has(id);

export type JobLive = {
  stage: string;
  progress: number;
  queuePosition: number | null;
};

/** Job ids are only valid when the submit response actually carried one;
 * an older API version left the literal string "undefined" behind. A job
 * is reachable with its per-job owner token, or with a configured service
 * credential (service-submitted jobs never get an owner token). */
export function hasJob(video: Pick<Video, "transcriptJobId" | "transcriptToken">) {
  return (
    !!video.transcriptJobId &&
    video.transcriptJobId !== "undefined" &&
    (!!video.transcriptToken || saToken() !== null || legacyToken() !== null)
  );
}

/** Job page on transcribe.winlab.tw. Only readable in a browser that holds
 * the owner token, but handy for the admin who submitted it. */
export function transcribeJobUrl(video: Video) {
  return hasJob(video) ? `${baseUrl()}/jobs/${video.transcriptJobId}` : null;
}

const importing = new Map<string, Promise<JobLive | null>>();

/** Poll the transcribe job for a pending video; on done, ingest segments.
 * Returns the live upstream status when it was reachable. Concurrent calls
 * for the same video (admin page, watch-page poll, background tick) share
 * one in-flight refresh so the import never runs twice at once. */
export function refreshTranscription(video: Video): Promise<JobLive | null> {
  if (video.transcriptStatus !== "pending") return Promise.resolve(null);
  const pending = importing.get(video.id);
  if (pending) return pending;
  const job = refreshOnce(video)
    .catch((err) => {
      console.error(`transcript refresh failed for ${video.id}:`, err);
      return null;
    })
    .finally(() => importing.delete(video.id));
  importing.set(video.id, job);
  return job;
}

async function refreshOnce(video: Video): Promise<JobLive | null> {
  if (!hasJob(video)) {
    if (submitting.has(video.id)) return null; // submit still running
    await db
      .update(videos)
      .set({
        transcriptStatus: "error",
        transcriptError: "submit returned no job id; retry",
      })
      .where(eq(videos.id, video.id));
    return null;
  }
  const qs = video.transcriptToken
    ? `?owner_token=${encodeURIComponent(video.transcriptToken)}`
    : "";
  let res: Response;
  try {
    res = await readWithFallback(
      `${baseUrl()}/api/jobs/${video.transcriptJobId}${qs}`,
      !!video.transcriptToken,
      8000,
    );
  } catch {
    return null; // transcribe unreachable; try again next poll
  }
  if (res.status === 404) {
    await res.body?.cancel();
    await db
      .update(videos)
      .set({ transcriptStatus: "error", transcriptError: "job not found" })
      .where(eq(videos.id, video.id));
    return null;
  }
  if (!res.ok) {
    await res.body?.cancel();
    return null; // transient; try again next poll
  }
  const status = (await res.json()) as JobStatus & {
    queue_position?: number | null;
  };
  const live: JobLive = {
    stage: status.stage,
    progress: status.progress,
    queuePosition: status.queue_position ?? null,
  };

  if (status.stage === "error") {
    await db
      .update(videos)
      .set({
        transcriptStatus: "error",
        transcriptError: status.error_message ?? "transcription failed",
      })
      .where(eq(videos.id, video.id));
    return live;
  }
  if (status.stage !== "done") return live;

  let trRes: Response;
  try {
    trRes = await readWithFallback(
      `${baseUrl()}/api/jobs/${video.transcriptJobId}/transcript.json${qs}`,
      !!video.transcriptToken,
      30_000,
    );
  } catch {
    return live;
  }
  if (!trRes.ok) {
    await trRes.body?.cancel();
    return live;
  }
  const transcript = (await trRes.json()) as Transcript;

  const rows = transcript.segments.map((s, idx) => ({
    videoId: video.id,
    idx,
    start: s.start,
    end: s.end,
    text: s.text,
    speaker: s.speaker ?? null,
  }));
  // better-sqlite3 transactions are synchronous: everything inside runs
  // atomically, so a crash mid-import can never leave a half-written set.
  db.transaction((tx) => {
    tx.delete(transcriptSegments)
      .where(eq(transcriptSegments.videoId, video.id))
      .run();
    for (let i = 0; i < rows.length; i += 500) {
      tx.insert(transcriptSegments).values(rows.slice(i, i + 500)).run();
    }
    tx.update(videos)
      .set({ transcriptStatus: "done", transcriptError: null })
      .where(eq(videos.id, video.id))
      .run();
  });
  return live;
}

/** Sync every pending video against transcribe and return the live status
 * per video id, so admin pages can show what is actually running. */
export async function syncPending(rows: Video[], concurrency = 4) {
  const live = new Map<string, JobLive | null>();
  const queue = rows.filter((v) => v.transcriptStatus === "pending");
  const workers = Array.from({ length: concurrency }, async () => {
    for (let v = queue.shift(); v; v = queue.shift()) {
      live.set(v.id, await refreshTranscription(v));
    }
  });
  await Promise.all(workers);
  return live;
}

/** True when the background poller ran recently enough that page loads can
 * skip their own upstream round-trips. */
export function recentlySynced(maxAgeMs = 60_000) {
  const at = lastSyncAt();
  return at !== null && Date.now() - at < maxAgeMs;
}

export function describeJob(status: string, live: JobLive | null | undefined) {
  if (status !== "pending") return status;
  if (live === undefined) return "pending";
  if (live === null) return "pending · transcribe unreachable";
  if (live.stage === "queued")
    return live.queuePosition !== null
      ? `queued · #${live.queuePosition}`
      : "queued";
  if (live.stage === "done") return "done · importing";
  return `${live.stage} · ${Math.round(live.progress * 100)}%`;
}

/** Reachability check for /api/health: asks transcribe's own health
 * endpoint. OPTIONS on /api/jobs answered 405 when healthy and a stray 500
 * now and then, which showed up as an error span. */
export async function transcribePing(timeoutMs = 5000) {
  try {
    const res = await fetch(`${baseUrl()}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel();
    return res.status < 500;
  } catch {
    return false;
  }
}
