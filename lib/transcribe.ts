import { Readable } from "node:stream";
import { lastSyncAt } from "./sync-state";
import { and, eq, isNull, or } from "drizzle-orm";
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
const saToken = () => usable(process.env.TRANSCRIBE_SA_TOKEN);

/** Legacy personal app token (`tk_…`). Read-only fallback for jobs that were
 * submitted with it before the service account existed. Remove it (and the 404
 * fallback in `readWithFallback`) once no tk_ jobs are pending. */
const legacyToken = () => usable(process.env.TRANSCRIBE_TOKEN);

/** A credential goes into a header only when it is printable ASCII without
 * spaces. Otherwise fetch rejects the header and echoes the whole value in its
 * error message, which would reach logs and the stored transcript error. */
function usable(raw: string | undefined) {
  const value = raw?.trim();
  return value && /^[\x21-\x7e]+$/.test(value) ? value : null;
}

/** Why TRANSCRIBE_SA_TOKEN cannot submit, or null when it can. */
export function saTokenProblem() {
  if (!process.env.TRANSCRIBE_SA_TOKEN?.trim())
    return "TRANSCRIBE_SA_TOKEN is not set; cannot submit to transcribe";
  if (!saToken())
    return "TRANSCRIBE_SA_TOKEN holds spaces or control characters";
  return null;
}

const bearer = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const MAX_SUBMIT_TRIES = 3;
const MAX_RETRY_WAIT_MS = 30_000;
/** End-to-end deadline for one submit attempt (WebDAV stream, POST and
 * response body). Without it a stalled peer holds the in-flight claim forever. */
export const SUBMIT_DEADLINE_MS = 30 * 60_000;
let warnedSa401 = false;
/** Videos with a submit in flight in this process. instrumentation.ts (the
 * background poller) and route handlers are bundled separately, so the set
 * lives on globalThis, like lib/sync-state.ts. */
const g = globalThis as unknown as { transcribeSubmitting?: Set<string> };
const submitting = (g.transcribeSubmitting ??= new Set<string>());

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
  let rejected = false;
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
    if (res.status === 401 || res.status === 403) rejected = true;
    const fallThrough =
      res.status === 404 || res.status === 401 || res.status === 403;
    if (!fallThrough || i === attempts.length - 1) break;
    await res.body?.cancel();
  }
  // A refused credential (revoked, expired, missing scope) cannot see its own
  // jobs, so a 404 from another credential proves nothing. Only a 404 from
  // every attempt means the job is gone; otherwise keep the row pending.
  if (
    rejected &&
    (res.status === 404 || res.status === 401 || res.status === 403)
  ) {
    await res.body?.cancel();
    return new Response(null, { status: 503 });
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

/** 409 with Retry-After: transcribe is still creating the job (spooling a large
 * file). It does not count toward MAX_SUBMIT_TRIES; only the deadline bounds it. */
class SpoolingSubmitError extends RetryableSubmitError {}

/** One multipart POST, re-streaming the file from Nextcloud (a streamed body
 * cannot be replayed). Throws RetryableSubmitError for network errors, 5xx,
 * 409 and 429; any other failure throws a plain Error. */
async function postJobOnce(
  video: Video,
  token: string,
  idempotencyKey: string,
): Promise<JobCreate> {
  const controller = new AbortController();
  // Per-attempt abort (cleanup below) combined with the end-to-end deadline.
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(SUBMIT_DEADLINE_MS),
  ]);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const upstream = await davGet(video.filename, null, signal);
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel();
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
    // Read through an explicit reader so the `finally` below can cancel the
    // upstream stream even while the generator still holds it.
    const upstreamReader = upstream.body.getReader();
    reader = upstreamReader;
    async function* concat() {
      yield head;
      for (;;) {
        const { done, value } = await upstreamReader.read();
        if (done) break;
        yield value;
      }
      yield tail;
    }

    const res = await fetch(`${baseUrl()}/api/jobs`, {
      method: "POST",
      headers: {
        ...bearer(token),
        "Idempotency-Key": idempotencyKey,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      body: Readable.toWeb(Readable.from(concat())) as ReadableStream,
      signal,
      // @ts-expect-error duplex is required by undici for streaming bodies
      duplex: "half",
    });
    if (!res.ok) {
      const text = await res.text();
      const msg = `transcribe submit failed: ${res.status} ${text}`;
      // 409 is only transient (reservation contention) when it says when to retry.
      if (res.status === 409 && res.headers.has("retry-after")) {
        throw new SpoolingSubmitError(msg, retryAfterMs(res, 1000));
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
    const job = (await res.json()) as JobCreate | null;
    if (typeof job?.job_id !== "string" || !job.job_id) {
      throw new RetryableSubmitError(
        "transcribe submit failed: response carried no job id",
        1000,
      );
    }
    return job;
  } catch (err) {
    if (err instanceof RetryableSubmitError || !isNetworkError(err)) throw err;
    if (signal.aborted && !controller.signal.aborted) {
      throw new RetryableSubmitError(
        `transcribe submit failed: timed out after ${Math.round(SUBMIT_DEADLINE_MS / 60_000)} minutes`,
        1000,
      );
    }
    // Only the error name: a fetch error message can echo request headers.
    throw new RetryableSubmitError(
      `transcribe submit failed: network error (${err instanceof Error ? err.name : "unknown"})`,
      1000,
    );
  } finally {
    // On an early non-2xx undici stops pulling the request body; without this
    // Nextcloud keeps streaming. Abort the POST and cancel the WebDAV body.
    controller.abort();
    await reader?.cancel().catch(() => {});
  }
}

/** Errors thrown by fetch itself or by reading a response body (not our own
 * deliberate non-retryable `Error`s, which carry the "submit failed" prefix). */
const isNetworkError = (err: unknown) =>
  !(
    err instanceof Error && err.message.startsWith("transcribe submit failed:")
  );

/** Stream the video out of Nextcloud into a multipart POST to the
 * transcribe service, and mark the video pending/error accordingly.
 * One Idempotency-Key per call: retries within the call reuse it, so
 * transcribe never creates a second job; a resubmit reuses the stored key unless the failure was a confirmed
 * rejection. */
export async function submitTranscription(video: Video) {
  submitting.add(video.id);
  let idempotencyKey = "(none)";
  let confirmedNotCreated = false;
  try {
    const problem = saTokenProblem();
    const token = saToken();
    if (problem || !token) throw new Error(problem ?? "no credential");
    // The key is stored before the first POST so it survives a restart: a
    // resubmit of a row that has a key and no job id reuses it, and Transcribe
    // returns the job it may already hold instead of creating a second one.
    const [row] = await db
      .select({
        key: videos.transcriptIdempotencyKey,
        jobId: videos.transcriptJobId,
      })
      .from(videos)
      .where(eq(videos.id, video.id));
    if (row?.key && !row.jobId) {
      idempotencyKey = row.key;
    } else {
      idempotencyKey = `video:${video.id}:${crypto.randomUUID()}`;
      await db
        .update(videos)
        .set({ transcriptIdempotencyKey: idempotencyKey })
        .where(eq(videos.id, video.id));
    }
    let job: JobCreate | null = null;
    const deadline = Date.now() + SUBMIT_DEADLINE_MS;
    for (let attempt = 1; !job; ) {
      try {
        job = await postJobOnce(video, token, idempotencyKey);
      } catch (err) {
        if (!(err instanceof RetryableSubmitError)) {
          // A definite rejection means no job exists: the next try needs a new key.
          confirmedNotCreated = !isNetworkError(err);
          throw err;
        }
        if (err instanceof SpoolingSubmitError) {
          // Job is being created: wait, do not spend a try, stop at the deadline.
          const left = deadline - Date.now();
          if (left <= 0) {
            throw new Error(
              `${err.message} (gave up after ${Math.round(SUBMIT_DEADLINE_MS / 60_000)} minutes)`,
            );
          }
          await sleep(Math.min(err.waitMs, left));
          continue;
        }
        if (attempt++ >= MAX_SUBMIT_TRIES) {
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
        transcriptIdempotencyKey: null,
      })
      .where(eq(videos.id, video.id));
  } catch (err) {
    const message = `${err instanceof Error ? err.message : String(err)} [Idempotency-Key ${idempotencyKey}]`;
    console.error(`transcribe submit failed for ${video.id}: ${message}`);
    // Never overwrite a row that already got a job id (concurrent success).
    await db
      .update(videos)
      .set({
        transcriptStatus: "error",
        transcriptError: message,
        // Keep the key unless Transcribe definitely did not create a job.
        ...(confirmedNotCreated ? { transcriptIdempotencyKey: null } : {}),
      })
      .where(and(eq(videos.id, video.id), isNull(videos.transcriptJobId)));
  } finally {
    submitting.delete(video.id);
  }
}

/** Claims the video for one submit. False when a submit is already running.
 * The check and the claim run in one tick, so two retries cannot both pass. */
export function claimSubmit(id: string) {
  if (submitting.has(id)) return false;
  submitting.add(id);
  return true;
}

/** Drops a claim whose submit never started. */
export const releaseSubmit = (id: string) => void submitting.delete(id);

export type JobLive = {
  stage: string;
  progress: number;
  queuePosition: number | null;
};

/** Job ids are only valid when the submit response actually carried one;
 * an older API version left the literal string "undefined" behind. A job
 * is reachable with its per-job owner token, or with a configured service
 * credential (service-submitted jobs never get an owner token). */
export function hasJob(
  video: Pick<Video, "transcriptJobId" | "transcriptToken">,
) {
  return (
    !!video.transcriptJobId &&
    video.transcriptJobId !== "undefined" &&
    (!!video.transcriptToken || saToken() !== null || legacyToken() !== null)
  );
}

/** Job page on transcribe.winlab.tw. The page needs a human owner, so only
 * rows with an owner token get a link; service-account jobs have none. */
export function transcribeJobUrl(
  video: Pick<Video, "transcriptJobId" | "transcriptToken">,
) {
  return hasJob(video) && video.transcriptToken
    ? `${baseUrl()}/jobs/${video.transcriptJobId}`
    : null;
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

/** The row still points at the job this refresh read; a resubmit since then
 * must not be overwritten by the old job's outcome. */
const sameJob = (video: Video) =>
  and(
    eq(videos.id, video.id),
    eq(videos.transcriptJobId, video.transcriptJobId ?? ""),
  );

async function refreshOnce(video: Video): Promise<JobLive | null> {
  if (!hasJob(video)) {
    if (submitting.has(video.id)) return null; // submit still running
    await db
      .update(videos)
      .set({
        transcriptStatus: "error",
        transcriptError: "submit returned no job id; retry",
      })
      // A submit may have saved a job id since this row was read.
      .where(
        and(
          eq(videos.id, video.id),
          eq(videos.transcriptStatus, "pending"),
          or(
            isNull(videos.transcriptJobId),
            eq(videos.transcriptJobId, "undefined"),
          ),
        ),
      );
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
      .where(sameJob(video));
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
      .where(sameJob(video));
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
    // A resubmit since this refresh read the row owns it now: keep its state.
    const current = tx
      .select({ id: videos.id })
      .from(videos)
      .where(sameJob(video))
      .get();
    if (!current) return;
    tx.delete(transcriptSegments)
      .where(eq(transcriptSegments.videoId, video.id))
      .run();
    for (let i = 0; i < rows.length; i += 500) {
      tx.insert(transcriptSegments)
        .values(rows.slice(i, i + 500))
        .run();
    }
    tx.update(videos)
      .set({ transcriptStatus: "done", transcriptError: null })
      .where(sameJob(video))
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
