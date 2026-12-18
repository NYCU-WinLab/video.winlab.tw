import Link from "next/link";
import { redirect } from "next/navigation";
import { auth, keycloakEnabled, signIn } from "@/auth";
import { SignInForm } from "@/components/sign-in-form";
import { VideoShell } from "@/components/video-shell";
import { NOT_ALLOWED } from "@/lib/login-codes";
import { safeNext } from "@/lib/safe-next";

const MESSAGES: Record<string, string> = {
  AccessDenied: NOT_ALLOWED,
  CredentialsSignin: "Wrong email or password.",
  Verification: "That sign-in link is no longer valid.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const { error, next: rawNext } = await searchParams;
  // The page the member opened before sign-in; only paths on this site.
  const next = safeNext(rawNext);
  const session = await auth();
  if (session) redirect(next);

  const message = error
    ? (MESSAGES[error] ?? "Sign-in failed, try again.")
    : null;

  return (
    <VideoShell layout="spotlight">
      <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
        <h1 className="text-center text-title font-medium">WinLab Video</h1>
        {message && (
          <p
            role="alert"
            className="rounded-control bg-destructive/10 px-4 py-2 text-destructive"
          >
            {message}
          </p>
        )}
        <SignInForm
          next={next}
          keycloakAction={
            keycloakEnabled
              ? async () => {
                  "use server";
                  await signIn("keycloak", { redirectTo: next });
                }
              : undefined
          }
          googleAction={async () => {
            "use server";
            await signIn("google", { redirectTo: next });
          }}
        />
        <Link
          href="/manual"
          className="self-center rounded-control text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          第一次登入？看教學
        </Link>
      </div>
    </VideoShell>
  );
}
