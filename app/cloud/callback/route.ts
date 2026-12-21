import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { cookieOf, exchangeCode, OtherAccount, seal } from "@/lib/cloud";
import type { CloudReturn } from "@/lib/cloud-return";
import { safeNext } from "@/lib/safe-next";

// GET /cloud/callback?code=&state=: Keycloak's answer. The state must match
// the cookie /cloud/connect set in this browser for the admin signed in now,
// and the lab account must be that admin's own (exchangeCode checks it);
// the tokens go back into a sealed cookie that lives as long as the refresh
// token, and is cleared after an import.
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const jar = await cookies();
  const stateCookie = cookieOf("state");
  let saved: {
    state?: string;
    verifier?: string;
    email?: string;
    next?: string;
  } = {};
  try {
    saved = JSON.parse(jar.get(stateCookie.name)?.value ?? "{}") ?? {};
  } catch {}
  jar.set(stateCookie.name, "", { ...stateCookie.options, maxAge: 0 });
  const session = await auth();
  const email = session?.user.email;
  if (!session?.user.isAdmin || !email) redirect("/");
  const back = safeNext(saved.next);
  const to = (cloud: CloudReturn) =>
    `${back}${back.includes("?") ? "&" : "?"}cloud=${cloud}`;
  const code = params.get("code");
  if (
    !saved.state ||
    !saved.verifier ||
    saved.state !== params.get("state") ||
    saved.email !== email ||
    !code
  )
    redirect(to("failed"));
  let refused: CloudReturn = "failed";
  let sealed: { value: string; maxAge: number } | null = null;
  try {
    const t = await exchangeCode(email, code, saved.verifier);
    sealed = {
      value: seal(t),
      maxAge: Math.max(60, Math.floor((t.refreshUntil - Date.now()) / 1000)),
    };
  } catch (err) {
    if (err instanceof OtherAccount) refused = "other";
  }
  if (!sealed) redirect(to(refused));
  const tokenCookie = cookieOf("token");
  jar.set(tokenCookie.name, sealed.value, {
    ...tokenCookie.options,
    maxAge: sealed.maxAge,
  });
  redirect(to("open"));
}
