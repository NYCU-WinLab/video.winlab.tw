import { PageHeader } from "@/components/page-header";
import { VideoShell } from "@/components/video-shell";
import { asc, count, eq, sql } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { LinkRow } from "@/components/link-row";
import { UploadDialog } from "@/components/upload-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableEmpty } from "@/components/table-note";
import { db } from "@/lib/db";
import {
  formatBytes,
  formatCount,
  formatDate,
  transcriptVariant,
} from "@/lib/format";
import { tags, videoTags, videos, watchProgress } from "@/lib/schema";
import { describeJob, recentlySynced, syncPending } from "@/lib/transcribe";
import { Badge } from "@/components/ui/badge";
import { canLinkCloud } from "@/lib/cloud";
import { cloudReturn } from "@/lib/cloud-return";

export const dynamic = "force-dynamic";

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ cloud?: string }>;
}) {
  const { cloud } = await searchParams;
  const session = await auth();
  if (!session?.user.isAdmin) redirect("/");

  const videoRows = await db
    .select({
      video: videos,
      viewers: count(watchProgress.userEmail),
    })
    .from(videos)
    .leftJoin(watchProgress, eq(watchProgress.videoId, videos.id))
    .groupBy(videos.id)
    .orderBy(asc(sql`lower(${videos.title})`));

  const locks = await db
    .select({ videoId: videoTags.videoId, name: tags.name })
    .from(videoTags)
    .innerJoin(tags, eq(tags.id, videoTags.tagId));
  const lockedTo = new Map<string, string[]>();
  for (const lock of locks) {
    lockedTo.set(lock.videoId, [
      ...(lockedTo.get(lock.videoId) ?? []),
      lock.name,
    ]);
  }

  // Pull live status from transcribe for anything still pending; this also
  // imports finished transcripts nobody has opened yet.
  const live = recentlySynced()
    ? new Map()
    : await syncPending(videoRows.map((r) => r.video));
  const fresh = await db.select().from(videos);
  const statusOf = new Map(fresh.map((v) => [v.id, v.transcriptStatus]));

  return (
    <VideoShell area="admin" layout="wide">
      <div className="flex flex-col gap-8">
        <PageHeader title="Videos" actions={
            <UploadDialog
              cloud={canLinkCloud()}
              returned={cloudReturn(cloud)}
            />
          } />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Title</TableHead>
              <TableHead>Viewers</TableHead>
              <TableHead>Transcript</TableHead>
              <TableHead>Visible to</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Uploaded</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {videoRows.map(({ video, viewers }) => {
              const status = statusOf.get(video.id) ?? video.transcriptStatus;
              return (
                <LinkRow key={video.id} href={`/admin/videos/${video.id}`}>
                  <TableCell>
                    <Link
                      href={`/admin/videos/${video.id}`}
                      className="rounded-control outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      {video.title}
                    </Link>
                  </TableCell>
                  <TableCell className="font-mono">
                    {formatCount(viewers)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={transcriptVariant(status)}>
                      {describeJob(status, live.get(video.id))}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {lockedTo.get(video.id)?.join(", ") ?? "Everyone"}
                  </TableCell>
                  <TableCell className="font-mono">
                    {formatBytes(video.size)}
                  </TableCell>
                  <TableCell className="font-mono">
                    {formatDate(video.createdAt)}
                  </TableCell>
                </LinkRow>
              );
            })}
            {videoRows.length === 0 && (
              <TableEmpty colSpan={6}>No videos yet.</TableEmpty>
            )}
          </TableBody>
        </Table>
      </div>
    </VideoShell>
  );
}
