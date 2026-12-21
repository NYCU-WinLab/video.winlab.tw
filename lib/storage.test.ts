import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "bun:test";

const dir = path.join(mkdtempSync(path.join(tmpdir(), "store-")), "videos");
process.env.VIDEO_DIR = dir;

const { storeDelete, storeGet, storePath, storePing, storePut } =
  await import("./storage");

const bytes = new TextEncoder().encode("0123456789");
const body = () =>
  new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes.slice(0, 4));
      c.enqueue(bytes.slice(4));
      c.close();
    },
  });

test("put, ranged get and delete", async () => {
  expect(await storePing()).toBe(true);
  await storePut("a.mp4", body(), 10);

  const full = await storeGet("a.mp4");
  expect(full.status).toBe(200);
  expect(full.headers.get("Accept-Ranges")).toBe("bytes");
  expect(await full.text()).toBe("0123456789");

  const mid = await storeGet("a.mp4", "bytes=2-5");
  expect(mid.status).toBe(206);
  expect(mid.headers.get("Content-Range")).toBe("bytes 2-5/10");
  expect(await mid.text()).toBe("2345");

  const open = await storeGet("a.mp4", "bytes=7-");
  expect(await open.text()).toBe("789");
  expect(open.headers.get("Content-Range")).toBe("bytes 7-9/10");

  const suffix = await storeGet("a.mp4", "bytes=-3");
  expect(await suffix.text()).toBe("789");

  const bad = await storeGet("a.mp4", "bytes=20-30");
  expect(bad.status).toBe(416);
  expect(bad.headers.get("Content-Range")).toBe("bytes */10");
  expect((await storeGet("a.mp4", "nonsense")).status).toBe(416);

  await storeDelete("a.mp4");
  await storeDelete("a.mp4");
  expect((await storeGet("a.mp4")).status).toBe(404);
});

test("a wrong length leaves nothing behind", async () => {
  await expect(storePut("b.mp4", body(), 11)).rejects.toThrow();
  expect(readdirSync(dir)).toEqual([]);
});

test("names that escape the directory are rejected", () => {
  for (const n of ["../x", "a/../../x", "/etc/passwd", "..", "", "a\\b"]) {
    expect(() => storePath(n)).toThrow();
  }
  expect(storePath("ok.mp4")).toBe(path.join(dir, "ok.mp4"));
});
