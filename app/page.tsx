import { and, eq } from "drizzle-orm";
import { auth } from "@/auth";
import { LibraryProvider, LibraryToolbar } from "@/components/library-toolbar";
import { PageHeader } from "@/components/page-header";
import { VideoShell } from "@/components/video-shell";
import { VideoLibrary, type LibraryItem } from "@/components/video-library";
import { viewableVideoIds } from "@/lib/access";
import { db } from "@/lib/db";
import { videos, watchProgress } from "@/lib/schema";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await auth();
  const email = session?.user.email ?? "";

  const rows = await db
    .select({ video: videos, progress: watchProgress })
    .from(videos)
    .leftJoin(
      watchProgress,
      and(
        eq(watchProgress.videoId, videos.id),
        eq(watchProgress.userEmail, email),
      ),
    );

  // Tag locks are enforced here, not in the UI: a hidden card must also be
  // an unreachable video.
  const visible = await viewableVideoIds(
    email,
    session?.user.isAdmin ?? false,
    rows.map((r) => r.video.id),
  );

  const items: LibraryItem[] = rows
    .filter(({ video }) => visible.has(video.id))
    .map(({ video, progress }) => ({
      id: video.id,
      title: video.title,
      createdAt: video.createdAt,
      duration: video.duration,
      position: progress?.position ?? null,
    }));

  return (
    <VideoShell layout="wide">
      <LibraryProvider>
        <div className="flex flex-col gap-8">
          <PageHeader title="Videos" actions={<LibraryToolbar />} />
          <VideoLibrary items={items} />
        </div>
      </LibraryProvider>
    </VideoShell>
  );
}
