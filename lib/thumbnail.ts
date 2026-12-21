import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { storePath } from "@/lib/storage";

const run = promisify(execFile);

const dbPath = process.env.DATABASE_PATH ?? "./data/app.db";
export const thumbDir =
  process.env.THUMB_DIR ?? path.join(path.dirname(dbPath), "thumbs");

/** How long a failed generation is remembered before we try again. */
const FAILURE_TTL_MS = 24 * 60 * 60 * 1000;

const inflight = new Map<string, Promise<string | null>>();

export function thumbPath(id: string) {
  return path.join(thumbDir, `${id}.jpg`);
}

function failedPath(id: string) {
  return path.join(thumbDir, `${id}.failed`);
}

function recentlyFailed(id: string) {
  try {
    return Date.now() - fs.statSync(failedPath(id)).mtimeMs < FAILURE_TTL_MS;
  } catch {
    return false;
  }
}

/**
 * Return the on-disk path of the thumbnail for a video, generating it with
 * ffmpeg on first use. Resolves to null when generation fails; the failure is
 * remembered for FAILURE_TTL_MS so a broken file does not respawn ffmpeg on
 * every grid render.
 */
export function ensureThumbnail(
  id: string,
  filename: string,
  duration: number | null,
): Promise<string | null> {
  const out = thumbPath(id);
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (recentlyFailed(id)) return Promise.resolve(null);
  const pending = inflight.get(id);
  if (pending) return pending;

  const job = generate(id, out, filename, duration).finally(() =>
    inflight.delete(id),
  );
  inflight.set(id, job);
  return job;
}

async function generate(
  id: string,
  out: string,
  filename: string,
  duration: number | null,
): Promise<string | null> {
  fs.mkdirSync(thumbDir, { recursive: true });
  const tmp = `${out}.tmp`;
  // Grab a frame a little way in so we skip black intro frames.
  const seek = duration && duration > 20 ? Math.min(duration * 0.1, 60) : 3;
  try {
    await run(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        seek.toFixed(1),
        "-i",
        storePath(filename),
        "-frames:v",
        "1",
        "-vf",
        "scale=640:-2",
        "-q:v",
        "4",
        "-f",
        "image2",
        "-y",
        tmp,
      ],
      { timeout: 120_000 },
    );
    fs.renameSync(tmp, out);
    fs.rmSync(failedPath(id), { force: true });
    return out;
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(failedPath(id), "");
    console.error(`thumbnail failed for ${filename}:`, err);
    return null;
  }
}

/** Duration in seconds via ffprobe on the stored file, or null when it fails. */
export async function probeDuration(filename: string): Promise<number | null> {
  try {
    const { stdout } = await run(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        storePath(filename),
      ],
      { timeout: 60_000 },
    );
    const seconds = Number.parseFloat(stdout.trim());
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  } catch (err) {
    console.error(`ffprobe failed for ${filename}:`, err);
    return null;
  }
}

/** Thumbnail directory is writable (used by /api/health). */
export async function thumbDirWritable() {
  try {
    await fs.promises.mkdir(thumbDir, { recursive: true });
    await fs.promises.access(thumbDir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}
