import { afterAll, beforeEach, expect, mock, test } from "bun:test";

// GET /cloud/callback with a stand-in Keycloak: which lab account may be
// linked to the admin signed in to video.
let claims: Record<string, unknown> = {};
const jwt = (body: object) =>
  `h.${Buffer.from(JSON.stringify(body)).toString("base64url")}.s`;
const keycloak = Bun.serve({
  port: 0,
  fetch: () =>
    Response.json({
      access_token: jwt(claims),
      refresh_token: "r",
      scope: "openid portal-cloud",
    }),
});
const before = process.env.AUTH_KEYCLOAK_ISSUER;
afterAll(() => {
  keycloak.stop(true);
  if (before === undefined) delete process.env.AUTH_KEYCLOAK_ISSUER;
  else process.env.AUTH_KEYCLOAK_ISSUER = before;
});

const jar = new Map<string, string>();
mock.module("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { value: jar.get(name) } : undefined,
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));
mock.module("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
mock.module("@/auth", () => ({
  auth: async () => ({
    user: { email: "Admin@example.test", isAdmin: true },
  }),
}));

beforeEach(() => {
  process.env.AUTH_SECRET ??= "cloud-test-secret";
  process.env.AUTH_URL ??= "https://video.example.test";
  process.env.CLOUD_CLIENT_ID ??= "video-test";
  process.env.AUTH_KEYCLOAK_ISSUER = keycloak.url.origin;
});

/** Comes back from Keycloak as the account with these claims. */
async function comeBack(account: Record<string, unknown>) {
  const { GET } = await import("@/app/cloud/callback/route");
  const { cookieOf, unseal } = await import("./cloud");
  claims = account;
  jar.clear();
  jar.set(
    cookieOf("state").name,
    JSON.stringify({
      state: "s",
      verifier: "v",
      email: "Admin@example.test",
      next: "/admin",
    }),
  );
  const to = await GET(
    new Request("https://video.example.test/cloud/callback?state=s&code=c"),
  ).then(
    () => null,
    (e: Error) => e.message,
  );
  return { to, token: unseal(jar.get(cookieOf("token").name)) };
}

test("the admin's own lab account is linked", async () => {
  const { to, token } = await comeBack({
    email: "admin@example.test",
    email_verified: true,
  });
  expect(to).toBe("redirect /admin?cloud=open");
  expect(token?.email).toBe("Admin@example.test");
});

test("another lab account is refused before any cookie is set", async () => {
  for (const account of [
    { email: "other@example.test", email_verified: true },
    // Anyone can type an address into Keycloak: only a verified one counts.
    { email: "admin@example.test", email_verified: false },
    {},
  ]) {
    const { to, token } = await comeBack(account);
    expect(token).toBeNull();
    expect(to).toBe("redirect /admin?cloud=other");
  }
});
