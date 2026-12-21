"use client";

import { ChevronRight, FileVideo, Folder, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

export type CloudFile = { id: string; name: string; size: number };

type Entry = {
  id: string;
  name: string;
  kind: "folder" | "file";
  size: number;
};
type Answer =
  | { linked: false; available: boolean }
  | {
      linked: true;
      entries: Entry[];
      trail: { id: string; name: string }[];
    }
  | { error: string };

/**
 * The admin's own lab cloud, folders and videos only: open a folder, pick a
 * video. Without a link in this browser, one button to connect, which comes
 * back to the admin page with this dialog open.
 */
export function CloudPicker({
  picked,
  onPick,
  onLinked,
  disabled,
}: {
  picked: CloudFile | null;
  onPick: (file: CloudFile | null) => void;
  /** Whether this browser has a working link, once known. */
  onLinked: (linked: boolean) => void;
  disabled?: boolean;
}) {
  const [folder, setFolder] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);

  useEffect(() => {
    let live = true;
    const query = folder ? `?folder=${encodeURIComponent(folder)}` : "";
    fetch(`/api/cloud/files${query}`)
      .then((r) => r.json() as Promise<Answer>)
      .catch(() => ({ error: "The lab cloud is not reachable" }))
      .then((a) => {
        if (!live) return;
        setAnswer(a);
        onLinked("linked" in a && a.linked);
      });
    return () => {
      live = false;
    };
  }, [folder, onLinked]);

  function open(next: string | null) {
    setAnswer(null);
    setFolder(next);
  }

  if (!answer) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  if ("error" in answer) {
    return <p className="type-caption text-destructive">{answer.error}</p>;
  }
  if (!answer.linked) {
    return (
      <a
        href={`/cloud/connect?next=${encodeURIComponent("/admin")}`}
        className={cn(buttonVariants({ variant: "outline" }), "w-full")}
      >
        Connect
      </a>
    );
  }

  const crumbs = [
    { id: null as string | null, name: "Lab cloud" },
    ...(folder === "shared"
      ? [{ id: "shared", name: "Shared with me" }]
      : answer.trail),
  ];
  const rows: Entry[] =
    folder === null
      ? [
          { id: "shared", name: "Shared with me", kind: "folder", size: 0 },
          ...answer.entries,
        ]
      : answer.entries;

  return (
    <div className="space-y-2">
      {crumbs.length > 1 && (
        <nav className="flex flex-wrap items-center gap-1 type-caption">
          {crumbs.map((c, i) => (
            <span key={c.id ?? "top"} className="flex items-center gap-1">
              {i > 0 && (
                <ChevronRight className="size-3 text-muted-foreground" />
              )}
              {i === crumbs.length - 1 ? (
                <span className="text-foreground">{c.name}</span>
              ) : (
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => open(c.id)}
                >
                  {c.name}
                </button>
              )}
            </span>
          ))}
        </nav>
      )}
      <ul className="max-h-64 overflow-y-auto rounded-control border border-input p-1">
        {rows.length === 0 && (
          <li className="px-3 py-2 type-caption text-muted-foreground">
            No videos
          </li>
        )}
        {rows.map((e) => {
          const chosen = picked?.id === e.id;
          const Icon =
            e.kind === "file" ? FileVideo : e.id === "shared" ? Users : Folder;
          return (
            <li key={e.id}>
              <Button
                type="button"
                variant="ghost"
                disabled={disabled}
                aria-pressed={e.kind === "file" ? chosen : undefined}
                className={cn(
                  "h-auto min-h-10 w-full justify-start gap-2 px-3 py-2 font-normal",
                  chosen && "bg-muted",
                )}
                onClick={() =>
                  e.kind === "folder"
                    ? open(e.id)
                    : onPick(
                        chosen
                          ? null
                          : { id: e.id, name: e.name, size: e.size },
                      )
                }
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-left">
                  {e.name}
                </span>
                {e.kind === "file" && (
                  <span className="type-caption text-muted-foreground">
                    {formatBytes(e.size)}
                  </span>
                )}
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
