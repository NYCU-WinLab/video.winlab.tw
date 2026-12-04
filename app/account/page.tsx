import { redirect } from "next/navigation";
import { auth } from "@/auth";
import {
  AccountPasskeys,
  type PasskeyRow,
} from "@/components/account-passkeys";
import { AccountPasswordForm } from "@/components/account-password-form";
import { PageHeader } from "@/components/page-header";
import { Section } from "@/components/section";
import { VideoShell } from "@/components/video-shell";
import { findUser } from "@/lib/access";
import { listPasskeys } from "@/lib/webauthn";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const session = await auth();
  const email = session?.user.email;
  if (!email) redirect("/login");

  const user = await findUser(email);
  const passkeys: PasskeyRow[] = (await listPasskeys(email)).map((p) => ({
    id: p.id,
    name: p.name,
    createdAt: p.createdAt,
    lastUsedAt: p.lastUsedAt,
  }));

  return (
    <VideoShell
      page={{
        label: "Account",
        href: "/account",
        tip: "Password and passkeys",
      }}
    >
      <div className="flex flex-col gap-8">
        <PageHeader title="Account" />
        <Section title="Password">
          <p className="text-muted-foreground">
            Signed in as {email}.{" "}
            {user?.passwordHash
              ? "Change it here."
              : "You have no password yet, set one here."}
          </p>
          <AccountPasswordForm
            email={email}
            hasPassword={Boolean(user?.passwordHash)}
          />
        </Section>
        <Section title="Passkeys">
          <p className="text-muted-foreground">
            Sign in with Touch ID, Windows Hello or a security key. A passkey
            only works on the site it was created on.
          </p>
          <AccountPasskeys passkeys={passkeys} />
        </Section>
      </div>
    </VideoShell>
  );
}
