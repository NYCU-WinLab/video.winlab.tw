import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, access, constants, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

const dbPath = () => process.env.DATABASE_PATH ?? "./data/app.db";

/** Directory that holds the video files (default: videos/ next to the database). */
export const videoDir = () =>
  path.resolve(
    process.env.VIDEO_DIR ?? path.join(path.dirname(dbPath()), "videos"),
  );

/** Absolute path of a stored file. Throws when the name escapes VIDEO_DIR. */
export function storePath(filename: string) {
  if (
    !filename ||
    filename.includes("\0") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename === "." ||
    filename === ".."
  ) {
    throw new Error("Invalid file name");
  }
  const root = videoDir();
  const full = path.resolve(root, filename);
  if (path.dirname(full) !== root) throw new Error("Invalid file name");
  return full;
}

/**
 * Streams `body` (exactly `length` bytes) to a temp file, then renames it into
 * place. A length mismatch or a stream error leaves no file behind.
 */
export async function storePut(
  filename: string,
  body: ReadableStream<Uint8Array>,
  length: number,
) {
  const dest = storePath(filename);
  await mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.${Date.now()}.part`;
  try {
    await pipeline(
      Readable.fromWeb(body as NodeReadableStream<Uint8Array>),
      createWriteStream(tmp),
    );
    const { size } = await stat(tmp);
    if (size !== length) {
      throw new Error(`Stored ${size} bytes, expected ${length}`);
    }
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Parses a single `bytes=` range. Returns null when it is not satisfiable. */
function parseRange(header: string, size: number) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return null;
    start = Math.max(size - n, 0);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return null;
  return { start, end };
}

/** A Web Response with 200 or 206, or 416 on a bad range, or 404 if missing. */
export async function storeGet(
  filename: string,
  range?: string | null,
): Promise<Response> {
  const file = storePath(filename);
  let size: number;
  try {
    const s = await stat(file);
    if (!s.isFile()) return new Response(null, { status: 404 });
    size = s.size;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return new Response(null, { status: 404 });
    }
    throw e;
  }
  const base = { "Accept-Ranges": "bytes" };
  const stream = (start: number, end: number) =>
    Readable.toWeb(
      createReadStream(file, { start, end }),
    ) as unknown as ReadableStream<Uint8Array>;

  if (!range) {
    return new Response(size ? stream(0, size - 1) : null, {
      status: 200,
      headers: { ...base, "Content-Length": String(size) },
    });
  }
  const r = parseRange(range, size);
  if (!r) {
    return new Response(null, {
      status: 416,
      headers: { ...base, "Content-Range": `bytes */${size}` },
    });
  }
  return new Response(stream(r.start, r.end), {
    status: 206,
    headers: {
      ...base,
      "Content-Length": String(r.end - r.start + 1),
      "Content-Range": `bytes ${r.start}-${r.end}/${size}`,
    },
  });
}

/** Removes a stored file. A missing file is fine. */
export async function storeDelete(filename: string) {
  await rm(storePath(filename), { force: true });
}

/** True when the video directory exists (or can be made) and is writable. */
export async function storePing() {
  try {
    const dir = videoDir();
    await mkdir(dir, { recursive: true });
    await access(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}
