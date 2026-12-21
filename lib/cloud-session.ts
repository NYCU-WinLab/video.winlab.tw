import { cookies } from "next/headers";
import {
  type CloudToken,
  cookieOf,
  refreshToken,
  revokeToken,
  seal,
  TokenRevoked,
  unseal,
} from "@/lib/cloud";

/**
 * The lab cloud token in this browser's cookie, for this admin only, fresh
 * (refreshed and written back when its access token ran out). Null when
 * there is none or it no longer works: then the admin connects again. Only
 * route handlers call it, since it may set a cookie.
 */
export async function cloudToken(email: string): Promise<CloudToken | null> {
  const jar = await cookies();
  const cookie = cookieOf("token");
  const t = unseal(jar.get(cookie.name)?.value);
  if (!t || t.email !== email || t.refreshUntil < Date.now()) {
    if (t) jar.set(cookie.name, "", { ...cookie.options, maxAge: 0 });
    return null;
  }
  if (t.accessUntil > Date.now()) return t;
  try {
    const fresh = await refreshToken(t);
    jar.set(cookie.name, seal(fresh), {
      ...cookie.options,
      maxAge: Math.max(
        60,
        Math.floor((fresh.refreshUntil - Date.now()) / 1000),
      ),
    });
    return fresh;
  } catch (err) {
    if (!(err instanceof TokenRevoked)) throw err;
    jar.set(cookie.name, "", { ...cookie.options, maxAge: 0 });
    return null;
  }
}

/** Forgets the token: the cookie goes, and Keycloak ends its session. */
export async function dropCloudToken(t: CloudToken | null) {
  const jar = await cookies();
  const cookie = cookieOf("token");
  jar.set(cookie.name, "", { ...cookie.options, maxAge: 0 });
  if (t) await revokeToken(t);
}
