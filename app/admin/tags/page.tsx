import { PageHeader } from "@/components/page-header";
import { VideoShell } from "@/components/video-shell";
import { asc, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AdminTags, type AdminTagRow } from "@/components/admin-tags";
import { CreateTagDialog } from "@/components/create-tag-dialog";
import { db } from "@/lib/db";
import { tags, userTags, videoTags } from "@/lib/schema";

export const dynamic = "force-dynamic";

export default async function AdminTagsPage() {
  const session = await auth();
  if (!session?.user.isAdmin) redirect("/");

  const [tagRows, userLinks, videoLinks] = await Promise.all([
    db
      .select()
      .from(tags)
      .orderBy(asc(sql`lower(${tags.name})`)),
    db.select().from(userTags),
    db.select().from(videoTags),
  ]);

  const rows: AdminTagRow[] = tagRows.map((tag) => ({
    ...tag,
    users: userLinks.filter((l) => l.tagId === tag.id).length,
    videos: videoLinks.filter((l) => l.tagId === tag.id).length,
  }));

  return (
    <VideoShell
      area="admin"
      page={{
        label: "Tags",
        href: "/admin/tags",
        tip: "Groups that lock videos",
      }}
    >
      <div className="flex flex-col gap-8">
        <PageHeader title="Tags" actions={<CreateTagDialog />} />
        <AdminTags tags={rows} />
      </div>
    </VideoShell>
  );
}
