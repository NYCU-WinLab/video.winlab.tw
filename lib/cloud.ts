import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";

// The lab's own cloud (portal.winlab.tw/cloud), reached as the admin who is
// importing a video: video is a portal /developers application on Keycloak
// with the scope cloud, so the admin consents at Keycloak and the token runs
// only the portal's cloud actions, with that member's own access and file log
// (portal issue 721). Video holds no key to the file service and keeps no
// token on the server: the tokens ride in a sealed, short-lived cookie that
// is cleared after an import. Playback never touches the cloud; a video is
// copied into video's own storage once.

const issuer = () =>
  (process.env.AUTH_KEYCLOAK_ISSUER ?? "").replace(/\/$/, "");
const portal = () =>
  (process.env.PORTAL_URL ?? "https://portal.winlab.tw").replace(/\/$/, "");
const site = () => (process.env.AUTH_URL ?? "").replace(/\/$/, "");

export const canLinkCloud = () =>
  Boolean(process.env.CLOUD_CLIENT_ID && process.env.AUTH_KEYCLOAK_ISSUER);

function client() {
  if (!canLinkCloud()) throw new Error("lab cloud is not set up");
  return {
    id: process.env.CLOUD_CLIENT_ID!,
    secret: process.env.CLOUD_CLIENT_SECRET || null,
    redirectUri: `${site()}/cloud/callback`,
  };
}

/** A PKCE verifier and where to send the admin to consent with it. The email
 * only fills in Keycloak's sign-in form: a browser signed in as someone else
 * skips the form, and exchangeCode refuses that account. */
export function authorizeUrl(state: string, email: string) {
  const { id, redirectUri } = client();
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: id,
    redirect_uri: redirectUri,
    scope: "openid portal-cloud",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    login_hint: email,
  });
  return {
    verifier,
    url: `${issuer()}/protocol/openid-connect/auth?${query}`,
  };
}

const secure = () => site().startsWith("https://");

/** On an https site a __Host- cookie, which another *.winlab.tw site cannot
 * set for this host. */
export function cookieOf(name: "state" | "token") {
  return {
    name: secure() ? `__Host-cloud_${name}` : `cloud_${name}`,
    options: {
      httpOnly: true,
      secure: secure(),
      sameSite: "lax" as const,
      path: "/",
    },
  };
}

/** Keycloak refused the code or refresh token, or the portal refused the
 * token: link again. */
export class TokenRevoked extends Error {
  constructor(message = "The lab cloud link ended, connect again") {
    super(message);
  }
}

/** The browser is signed in to Keycloak with an account that is not the
 * admin's own. */
export class OtherAccount extends Error {}

export type CloudToken = {
  /** The video account that linked it; another one never uses it. */
  email: string;
  access: string;
  refresh: string;
  /** Epoch ms, a little early. */
  accessUntil: number;
  refreshUntil: number;
};

function credentials(): Record<string, string> {
  const { id, secret } = client();
  return secret
    ? {
        authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString("base64")}`,
      }
    : {};
}

async function token(
  email: string,
  params: Record<string, string>,
): Promise<CloudToken> {
  const { id, secret, redirectUri } = client();
  const response = await fetch(`${issuer()}/protocol/openid-connect/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...credentials(),
    },
    body: new URLSearchParams({
      ...params,
      ...(secret ? {} : { client_id: id }),
      redirect_uri: redirectUri,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 400) {
    const answer = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    if (answer?.error === "invalid_grant") throw new TokenRevoked();
  }
  if (!response.ok)
    throw new Error(`Keycloak token failed: ${response.status}`);
  const body = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    refresh_expires_in?: number;
    scope?: string;
  };
  if (!body.access_token || !body.refresh_token)
    throw new Error("Keycloak token answer is missing fields");
  // The admin may have unticked the scope on the consent page.
  if (
    !String(body.scope ?? "")
      .split(" ")
      .includes("portal-cloud")
  )
    throw new TokenRevoked("The lab cloud was not allowed");
  const now = Date.now();
  return {
    email,
    access: body.access_token,
    refresh: body.refresh_token,
    accessUntil: now + ((body.expires_in ?? 300) - 30) * 1000,
    refreshUntil: now + ((body.refresh_expires_in ?? 1800) - 30) * 1000,
  };
}

/** Whether Keycloak issued this access token to the account that signs in to
 * video as `email`: the same verified address auth.ts asks for. The token
 * comes straight from Keycloak over TLS, so its claims are read as they are. */
function belongsTo(email: string, access: string) {
  const claims = JSON.parse(
    Buffer.from(access.split(".")[1] ?? "", "base64url").toString("utf8"),
  ) as { email?: unknown; email_verified?: unknown };
  return (
    claims.email_verified === true &&
    typeof claims.email === "string" &&
    claims.email.trim().toLowerCase() === email.trim().toLowerCase()
  );
}

/** The tokens for a consent, only when it is the admin's own account. Those
 * of another account are dropped, not revoked: revoking could end a link
 * that account's owner is using. */
export async function exchangeCode(
  email: string,
  code: string,
  verifier: string,
) {
  const t = await token(email, {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
  });
  if (!belongsTo(email, t.access)) throw new OtherAccount();
  return t;
}

export const refreshToken = (t: CloudToken) =>
  token(t.email, { grant_type: "refresh_token", refresh_token: t.refresh });

/** Ends the consent session at Keycloak. Best effort: an unused refresh
 * token also ends by itself. */
export async function revokeToken(t: CloudToken) {
  await fetch(`${issuer()}/protocol/openid-connect/revoke`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...credentials(),
    },
    body: new URLSearchParams({
      ...(client().secret ? {} : { client_id: client().id }),
      token: t.refresh,
      token_type_hint: "refresh_token",
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
}

// The cookie holds the tokens sealed with AES-256-GCM, under a key derived
// from AUTH_SECRET, so the browser cannot read or change them.
function key() {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  return Buffer.from(
    hkdfSync("sha256", secret, "video", "lab cloud token", 32),
  );
}

export function seal(t: CloudToken) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify(t), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function unseal(value: string | undefined): CloudToken | null {
  if (!value) return null;
  try {
    const raw = Buffer.from(value, "base64url");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key(),
      raw.subarray(0, 12),
    );
    decipher.setAuthTag(raw.subarray(12, 28));
    const text = Buffer.concat([
      decipher.update(raw.subarray(28)),
      decipher.final(),
    ]).toString("utf8");
    return JSON.parse(text) as CloudToken;
  } catch {
    return null;
  }
}

/** The only portal actions video calls: it reads, never writes. */
export const CLOUD_CALLS = [
  "list_files",
  "list_shared_files",
  "get_file_download",
] as const;
type Call = (typeof CLOUD_CALLS)[number];

async function call<T>(access: string, name: Call, input: object): Promise<T> {
  if (!CLOUD_CALLS.includes(name)) throw new Error(`not a cloud call: ${name}`);
  const response = await fetch(`${portal()}/api/actions/${name}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${access}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response || response.status >= 500)
    throw new Error("The lab cloud is not reachable, try again later");
  const body = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  if (response.status === 401) throw new TokenRevoked();
  if (!response.ok) throw new Error(body?.error ?? "The lab cloud refused it");
  return body as T;
}

export type CloudEntry = {
  id: string;
  name: string;
  kind: "folder" | "file";
  size: number;
};

/** A name video can play, by its extension. */
export const isVideoName = (name: string) =>
  /\.(mp4|m4v|mov|webm|mkv)$/i.test(name);

/** One folder of the admin's own files (null: the top), or what others
 * shared with them; files that are not videos are left out. */
export async function listCloudFolder(
  access: string,
  folder: string | null | "shared",
) {
  const answer =
    folder === "shared"
      ? await call<{ entries: CloudEntry[] }>(access, "list_shared_files", {})
      : await call<{
          entries: CloudEntry[];
          trail: { id: string; name: string }[];
        }>(access, "list_files", { folder_id: folder });
  return {
    entries: answer.entries
      .filter((e) => e.kind === "folder" || isVideoName(e.name))
      .map(({ id, name, kind, size }) => ({ id, name, kind, size })),
    trail: "trail" in answer ? answer.trail : [],
  };
}

/** Where to read one file once, as this admin (the portal logs it as their
 * download): name, size, sha256 and an address that works for 5 minutes. */
export const cloudDownload = (access: string, id: string) =>
  call<{ name: string; size: number; sha256: string; url: string }>(
    access,
    "get_file_download",
    { id },
  );

/** Passes a body through, counting and hashing it, and fails it past
 * `limit` bytes. */
export function measure(limit: number) {
  const hash = createHash("sha256");
  let seen = 0;
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > limit) {
        controller.error(new Error("the file is larger than it said"));
        return;
      }
      hash.update(chunk);
      controller.enqueue(chunk);
    },
  });
  return { stream, seen: () => seen, sha256: () => hash.digest("hex") };
}
