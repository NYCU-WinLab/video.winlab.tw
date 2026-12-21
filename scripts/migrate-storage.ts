// One-off: copies every file referenced by the videos table from Nextcloud
// into VIDEO_DIR. Read only on the Nextcloud side. Safe to run again: files
// that already exist locally with the remote size are skipped.
//
//   bun scripts/migrate-storage.ts [--dry-run]
//
// Needs DATABASE_PATH, VIDEO_DIR and the NEXTCLOUD_* variables of the app.
import { stat } from "node:fs/promises";
import Database from "better-sqlite3";
import { davGet } from "../lib/nextcloud";
import { storePath, storePut } from "../lib/storage";

const dryRun = process.argv.includes("--dry-run");

async function localSize(filename: string) {
  try {
    const s = await stat(storePath(filename));
    return s.isFile() ? s.size : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

async function copyOne(filename: string): Promise<"copied" | "skipped"> {
  const res = await davGet(filename);
  try {
    if (!res.ok || !res.body) throw new Error(`WebDAV GET failed: ${res.status}`);
    const header = res.headers.get("Content-Length");
    const length = header === null ? NaN : Number(header);
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new Error("Remote Content-Length is missing");
    }
    if ((await localSize(filename)) === length) {
      await res.body.cancel();
      return "skipped";
    }
    if (dryRun) {
      await res.body.cancel();
      return "copied";
    }
    // storePut writes a temp file, checks the byte size and renames it.
    await storePut(filename, res.body, length);
    return "copied";
  } catch (e) {
    await res.body?.cancel().catch(() => {});
    throw e;
  }
}

const db = new Database(process.env.DATABASE_PATH ?? "./data/app.db", {
  readonly: true,
});
const names = [
  ...new Set(
    (db.prepare("SELECT filename FROM videos").all() as { filename: string }[])
      .map((r) => r.filename)
      .filter(Boolean),
  ),
];
db.close();

let copied = 0;
let skipped = 0;
const failed: string[] = [];
for (const [i, name] of names.entries()) {
  try {
    const r = await copyOne(name);
    if (r === "copied") copied++;
    else skipped++;
    console.log(
      `[${i + 1}/${names.length}] ${r === "copied" && dryRun ? "would copy" : r} ${name}`,
    );
  } catch (e) {
    failed.push(name);
    console.error(
      `[${i + 1}/${names.length}] failed ${name}: ${(e as Error).message}`,
    );
  }
}

console.log(
  `${dryRun ? "Dry run: " : ""}${dryRun ? "would copy" : "copied"} ${copied}, skipped ${skipped}, failed ${failed.length}`,
);
process.exit(failed.length ? 1 : 0);
