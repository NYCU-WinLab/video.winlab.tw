import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { authorizeUrl, canLinkCloud, cookieOf } from "@/lib/cloud";
import { safeNext } from "@/lib/safe-next";

// GET /cloud/connect?next=<path>: sends an admin to Keycloak to let video
// read their lab cloud for an import. A random state and the PKCE verifier
// in a short-lived cookie tie the answer at /cloud/callback to this browser
// and this admin.
export async function GET(req: Request) {
  const next = safeNext(new URL(req.url).searchParams.get("next"));
  const session = await auth();
  if (!session?.user.isAdmin || !session.user.email) redirect("/");
  if (!canLinkCloud()) redirect(next);
  const state = randomBytes(24).toString("base64url");
  const { url, verifier } = authorizeUrl(state, session.user.email);
  const cookie = cookieOf("state");
  (await cookies()).set(
    cookie.name,
    JSON.stringify({ state, verifier, email: session.user.email, next }),
    { ...cookie.options, maxAge: 600 },
  );
  redirect(url);
}
