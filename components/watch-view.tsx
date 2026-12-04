"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { VideoPlayer } from "@/components/video-player";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

// Placeholder rows mimicking the transcript list while the job is still
// running. Widths vary so the shimmer reads as text, not a solid block.
const SKELETON_WIDTHS = [
  "w-5/6",
  "w-2/3",
  "w-11/12",
  "w-3/5",
  "w-3/4",
  "w-5/6",
  "w-2/3",
];

function TranscriptSkeleton() {
  return (
    <div className="flex-1 space-y-3 overflow-hidden p-2">
      {SKELETON_WIDTHS.map((w, i) => (
        <div key={i} className="flex gap-3 px-2 py-1.5">
          <Skeleton className="h-4 w-10 shrink-0" />
          <Skeleton className={cn("h-4", w)} />
        </div>
      ))}
    </div>
  );
}

export type Segment = {
  start: number;
  end: number;
  text: string;
  speaker: string | null;
};

type Props = {
  videoId: string;
  title: string;
  createdAt: number;
  src: string;
  initialPosition: number;
  isAdmin: boolean;
  transcriptStatus: string;
  transcriptError: string | null;
  segments: Segment[];
};

function formatTimestamp(seconds: number) {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${m}:${String(sec).padStart(2, "0")}`;
}

export function WatchView({
  videoId,
  title,
  createdAt,
  src,
  initialPosition,
  isAdmin,
  transcriptStatus,
  transcriptError,
  segments: initialSegments,
}: Props) {
  const [status, setStatus] = useState(transcriptStatus);
  const [error, setError] = useState(transcriptError);
  const [segments, setSegments] = useState(initialSegments);
  const [currentTime, setCurrentTime] = useState(initialPosition);

  const seekRef = useRef<((t: number) => void) | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  const registerSeek = useCallback((fn: (t: number) => void) => {
    seekRef.current = fn;
  }, []);

  // Poll while the transcription job is still running.
  useEffect(() => {
    if (status !== "pending") return;
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/transcript/${videoId}`);
        if (!res.ok) return;
        const data = (await res.json()) as {
          status: string;
          error: string | null;
          segments: Segment[];
        };
        setStatus(data.status);
        setError(data.error);
        if (data.status === "done") setSegments(data.segments);
      } catch {
        // transient; next tick retries
      }
    }, 15_000);
    return () => clearInterval(interval);
  }, [status, videoId]);

  const activeIdx = segments.findLastIndex((s) => s.start <= currentTime);

  // Follow playback like a live chat; while paused there are no time
  // updates, so the list simply stays where it is.
  useEffect(() => {
    if (activeIdx < 0) return;
    const list = listRef.current;
    const el = activeRef.current;
    if (!list || !el) return;
    list.scrollTo({
      top: el.offsetTop - list.clientHeight / 2 + el.clientHeight / 2,
      behavior: "smooth",
    });
  }, [activeIdx]);

  async function retry() {
    setStatus("pending");
    setError(null);
    const res = await fetch(`/api/transcript/${videoId}/retry`, {
      method: "POST",
    });
    if (!res.ok) {
      setStatus("error");
      toast.error("Failed to start transcription");
    }
  }

  return (
    // Desktop: one row, video left and transcript right, both exactly the
    // height the page hands us (the parent is a flex column capped at the
    // viewport). The video box drops its 16:9 ratio and letterboxes inside,
    // so the two columns always share the same height and never overflow.
    // On wide screens the view is pinned between the top and bottom corner
    // bands, so the player and the transcript share one height and the page
    // never scrolls.
    <div className="flex flex-col gap-6 lg:fixed lg:inset-x-4 lg:top-24 lg:bottom-24 lg:flex-row">
      <div className="flex min-w-0 flex-col gap-4 lg:flex-1 lg:self-center">
        <div className="relative aspect-video w-full overflow-hidden rounded-control bg-muted">
          <VideoPlayer
            videoId={videoId}
            src={src}
            initialPosition={initialPosition}
            onTimeChange={setCurrentTime}
            registerSeek={registerSeek}
          />
        </div>
        <div>
          <h1 className="text-title font-medium">{title}</h1>
          <p className="font-mono text-muted-foreground">
            {new Date(createdAt).toLocaleDateString("en-US", {
              dateStyle: "medium",
            })}
          </p>
        </div>
      </div>

      <aside className="flex h-96 min-h-0 flex-col gap-2 lg:h-full lg:w-104 lg:shrink-0">
        <h2 className="font-semibold">Transcript</h2>

        {status === "pending" ? (
          <div className="flex flex-1 flex-col overflow-hidden">
            <TranscriptSkeleton />
            <p className="shrink-0 py-3 text-center text-muted-foreground">
              Transcribing… this can take a while.
            </p>
          </div>
        ) : status === "done" && segments.length > 0 ? (
          <div ref={listRef} className="-mx-2 min-h-0 flex-1 overflow-y-auto">
            {segments.map((seg, i) => (
              <button
                key={i}
                ref={i === activeIdx ? activeRef : undefined}
                type="button"
                onClick={() => seekRef.current?.(seg.start)}
                className={cn(
                  "flex w-full gap-3 rounded-control px-2 py-1.5 text-left outline-none transition-colors duration-state hover:bg-muted focus-visible:relative focus-visible:z-10 focus-visible:ring-3 focus-visible:ring-ring/50",
                  i === activeIdx && "bg-muted",
                )}
              >
                <span className="shrink-0 font-mono text-muted-foreground">
                  {formatTimestamp(seg.start)}
                </span>
                <span>
                  {seg.speaker && (
                    <span className="mr-1 text-muted-foreground">
                      {seg.speaker}:
                    </span>
                  )}
                  {seg.text}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground">
            {status === "done" && segments.length === 0 && (
              <p>No speech detected.</p>
            )}
            {(status === "error" || status === "none") && (
              <>
                <p>
                  {status === "error"
                    ? `Transcription failed${error ? `: ${error}` : "."}`
                    : "No transcript yet."}
                </p>
                {isAdmin && (
                  <Button variant="outline" onClick={retry}>
                    {status === "error" ? "Retry" : "Generate transcript"}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
