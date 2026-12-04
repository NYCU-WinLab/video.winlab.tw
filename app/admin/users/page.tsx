import { PageHeader } from "@/components/page-header";
import { VideoShell } from "@/components/video-shell";
import { asc, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AdminUsers, type AdminUserRow } from "@/components/admin-users";
import { CreateUserDialog } from "@/components/create-user-dialog";
import { isBootstrapAdmin } from "@/lib/access";
import { db } from "@/lib/db";
import { tags, userTags, users } from "@/lib/schema";

export const dynamic = "force-dynamic";

export default async function AdminUsersPage() {
  const session = await auth();
  if (!session?.user.isAdmin) redirect("/");

  const [userRows, tagRows, assigned] = await Promise.all([
    db
      .select()
      .from(users)
      .orderBy(asc(sql`lower(${users.email})`)),
    db
      .select()
      .from(tags)
      .orderBy(asc(sql`lower(${tags.name})`)),
    db.select().from(userTags),
  ]);

  const tagsOf = new Map<string, string[]>();
  for (const row of assigned) {
    tagsOf.set(row.userEmail, [
      ...(tagsOf.get(row.userEmail) ?? []),
      row.tagId,
    ]);
  }

  const rows: AdminUserRow[] = userRows.map((user) => ({
    email: user.email,
    name: user.name,
    role: user.role,
    createdAt: user.createdAt,
    tagIds: tagsOf.get(user.email) ?? [],
    locked: isBootstrapAdmin(user.email),
  }));

  return (
    <VideoShell
      area="admin"
      page={{ label: "Users", href: "/admin/users", tip: "Who can sign in" }}
    >
      <div className="flex flex-col gap-8">
        <PageHeader title="Users" actions={<CreateUserDialog />} />
        <AdminUsers users={rows} tags={tagRows} />
      </div>
    </VideoShell>
  );
}
