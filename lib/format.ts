export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = "B";
  for (const u of units) {
    value /= 1024;
    unit = u;
    if (value < 1024) break;
  }
  return `${value.toFixed(1)} ${unit}`;
}

export function formatDuration(seconds: number) {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${m}:${String(sec).padStart(2, "0")}`;
}

export function formatDate(ms: number) {
  return new Date(ms).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/**
 * The one way to render a plain count in a table (viewers, users, videos).
 * Thousands are grouped so long lists stay readable; render it in `font-mono`
 * like every other data token.
 */
export function formatCount(n: number) {
  return n.toLocaleString("en-US");
}

/** Badge variant for each transcript status (DESIGN.md, Status). */
export function transcriptVariant(status: string) {
  if (status === "done") return "success" as const;
  if (status === "error") return "destructive" as const;
  if (status === "pending") return "default" as const;
  return "muted" as const;
}
