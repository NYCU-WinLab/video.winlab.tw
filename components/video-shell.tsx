import { auth, signOut } from "@/auth";
import { AppShell } from "@/components/app-shell";
import { AccountMenu } from "@/components/account-menu";
import { runningBuild } from "@/lib/build";

type Crumb = { label: string; href: string; tip: string };

const ADMIN_PAGES = [
  {
    label: "Videos",
    href: "/admin",
    tip: "Upload, transcripts and who can see each video",
  },
  {
    label: "Users",
    href: "/admin/users",
    tip: "Who can sign in, and their tags",
  },
  {
    label: "Tags",
    href: "/admin/tags",
    tip: "Groups that lock videos to their members",
  },
];

// Video's corners: the lab, Video and the page in the breadcrumb; the pages
// of the current area and the account in the top right; the build in the
// bottom left. The admin area shows its own pages.
export async function VideoShell({
  page,
  area = "main",
  layout,
  actions,
  children,
}: {
  page?: Crumb;
  area?: "main" | "admin";
  layout?: "column" | "spotlight" | "wide";
  /** Controls for this page in the top right, before the account. */
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const session = await auth();
  const isAdmin = session?.user.isAdmin ?? false;
  const breadcrumb: Crumb[] = [
    { label: "WinLab", href: "https://portal.winlab.tw", tip: "WinLab portal" },
    { label: "Video", href: "/", tip: "All videos" },
    ...(area === "admin"
      ? [{ label: "Admin", href: "/admin", tip: "Manage videos and users" }]
      : []),
    ...(page ? [page] : []),
  ];
  const nav =
    area === "admin"
      ? ADMIN_PAGES
      : isAdmin
        ? [{ label: "Admin", href: "/admin", tip: "Manage videos and users" }]
        : [];

  return (
    <AppShell
      layout={layout}
      breadcrumb={breadcrumb}
      nav={nav}
      actions={actions}
      build={runningBuild()}
      account={
        session
          ? {
              label: session.user.name ?? session.user.email ?? "Account",
              tip: session.user.email ?? "Your account",
              menu: (
                <AccountMenu
                  signOutAction={async () => {
                    "use server";
                    await signOut({ redirectTo: "/login" });
                  }}
                />
              ),
            }
          : {
              label: "Sign in",
              href: "/login",
              tip: "Password, passkey, WinLab or Google",
            }
      }
    >
      {children}
    </AppShell>
  );
}
