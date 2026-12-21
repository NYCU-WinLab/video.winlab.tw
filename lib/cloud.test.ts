import { createHash } from "node:crypto";
import { expect, test } from "bun:test";

process.env.AUTH_SECRET ??= "cloud-test-secret";
process.env.AUTH_URL ??= "https://video.example.test";
process.env.AUTH_KEYCLOAK_ISSUER ??= "https://auth.example.test/realms/winlab";
process.env.CLOUD_CLIENT_ID ??= "video-test";

const { authorizeUrl, isVideoName, measure, seal, unseal } =
  await import("./cloud");

const token = {
  email: "admin@example.test",
  access: "a",
  refresh: "r",
  accessUntil: 1,
  refreshUntil: 2,
};

test("the token cookie opens only as written", () => {
  const sealed = seal(token);
  expect(sealed).not.toContain("admin@");
  expect(unseal(sealed)).toEqual(token);
  // One changed character and it is nothing.
  const flipped = sealed.slice(0, -2) + (sealed.endsWith("A") ? "BB" : "AA");
  expect(unseal(flipped)).toBeNull();
  expect(unseal(undefined)).toBeNull();
  expect(unseal("not a cookie")).toBeNull();
});

test("it asks Keycloak for the cloud scope only, with S256", () => {
  const { url, verifier } = authorizeUrl("s", "admin@example.test");
  const q = new URL(url).searchParams;
  expect(q.get("scope")).toBe("openid portal-cloud");
  expect(q.get("login_hint")).toBe("admin@example.test");
  expect(q.get("redirect_uri")).toBe(
    "https://video.example.test/cloud/callback",
  );
  expect(q.get("code_challenge")).toBe(
    createHash("sha256").update(verifier).digest("base64url"),
  );
});

test("only video files are offered", () => {
  expect(isVideoName("talk.MP4")).toBe(true);
  expect(isVideoName("clip.webm")).toBe(true);
  expect(isVideoName("notes.pdf")).toBe(false);
  expect(isVideoName("mp4")).toBe(false);
});

async function pass(chunks: string[], limit: number) {
  const m = measure(limit);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const x of chunks) c.enqueue(new TextEncoder().encode(x));
      c.close();
    },
  }).pipeThrough(m.stream);
  const text = await new Response(body).text();
  return { text, seen: m.seen(), sha256: m.sha256() };
}

test("a copy is counted and hashed on the way", async () => {
  const r = await pass(["hel", "lo"], 5);
  expect(r).toEqual({
    text: "hello",
    seen: 5,
    sha256: createHash("sha256").update("hello").digest("hex"),
  });
});

test("a copy longer than the cloud said fails", async () => {
  await expect(pass(["hello", "!"], 5)).rejects.toThrow();
});
