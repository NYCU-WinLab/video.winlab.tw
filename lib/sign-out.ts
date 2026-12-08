"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getToken } from "next-auth/jwt";
import { signOut } from "@/auth";

// Ends the video session, and for a Keycloak sign-in the Keycloak session
// too (RP-initiated logout), so the next visit asks for the lab account
// again instead of signing straight back in. Keycloak sends the browser back
// to /login, which must be a post-logout redirect URI of the client.
export async function signOutEverywhere(): Promise<void> {
  const authUrl = process.env.AUTH_URL ?? "";
  const token = await getToken({
    req: { headers: await headers() },
    secret: process.env.AUTH_SECRET,
    secureCookie: authUrl.startsWith("https://"),
  });
  const idToken = token?.keycloakIdToken;
  const issuer = process.env.AUTH_KEYCLOAK_ISSUER;

  await signOut({ redirect: false });

  if (!idToken || !issuer || !authUrl) redirect("/login");
  const url = new URL(`${issuer.replace(/\/$/, "")}/protocol/openid-connect/logout`);
  url.searchParams.set("id_token_hint", idToken);
  url.searchParams.set("post_logout_redirect_uri", new URL("/login", authUrl).toString());
  redirect(url.toString());
}
