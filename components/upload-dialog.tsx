"use client";

import { FileVideo, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { type CloudFile, CloudPicker } from "@/components/cloud-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import type { CloudReturn } from "@/lib/cloud-return";
import {
  MAX_TITLE_LENGTH,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_LABEL,
} from "@/lib/limits";
import { cn } from "@/lib/utils";

export function UploadDialog({
  cloud = false,
  returned = null,
}: {
  /** Whether admins can import from their lab cloud here. */
  cloud?: boolean;
  /** Back from connecting the lab cloud. */
  returned?: CloudReturn | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(returned === "open");
  const [source, setSource] = useState<"device" | "cloud">(
    returned ? "cloud" : "device",
  );
  const [cloudFile, setCloudFile] = useState<CloudFile | null>(null);
  const [linked, setLinked] = useState(false);

  // Drop ?cloud= from the address, so a reload does not open it again.
  useEffect(() => {
    if (!returned) return;
    if (returned === "failed") toast.error("Could not connect the lab cloud");
    if (returned === "other") {
      toast.error(
        "Not connected: this browser is signed in to a lab account with a different email. Sign out, then sign in with your own lab account",
        { duration: 15_000 },
      );
    }
    router.replace("/admin");
  }, [returned, router]);
  const [uploading, setUploading] = useState(false);
  const [percent, setPercent] = useState(0);
  const [fileName, setFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // The body is the raw file; the server streams it to storage instead of
  // parsing a multipart form in memory.
  function upload(file: File, title: string) {
    return new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/videos");
      xhr.setRequestHeader("X-Video-Title", encodeURIComponent(title));
      xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
      xhr.setRequestHeader("Content-Type", file.type || "video/mp4");
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          setPercent(Math.round((e.loaded / e.total) * 100));
        }
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) return resolve();
        if (xhr.status === 413) {
          return reject(
            new Error(
              `File is larger than the ${MAX_UPLOAD_LABEL} upload limit`,
            ),
          );
        }
        try {
          reject(new Error(JSON.parse(xhr.responseText).error));
        } catch {
          reject(new Error(`upload failed (${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error("network error during upload"));
      xhr.send(file);
    });
  }

  async function importFromCloud(file: CloudFile, title: string) {
    const response = await fetch("/api/videos/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: file.id, title }),
    });
    if (response.ok) return;
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? `import failed (${response.status})`);
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (source === "cloud") {
      const title = String(form.get("title") ?? "").trim();
      if (!cloudFile || !title) {
        toast.error("Video and title are required");
        return;
      }
      setUploading(true);
      try {
        await importFromCloud(cloudFile, title);
        toast.success("Video imported");
        setCloudFile(null);
        setOpen(false);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Import failed");
      } finally {
        setUploading(false);
      }
      return;
    }
    const file = form.get("file");
    const title = form.get("title");
    if (
      !(file instanceof File) ||
      !file.size ||
      typeof title !== "string" ||
      !title.trim()
    ) {
      toast.error("File and title are required");
      return;
    }
    if (title.trim().length > MAX_TITLE_LENGTH) {
      toast.error(`Title is longer than ${MAX_TITLE_LENGTH} characters`);
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error(`File is larger than the ${MAX_UPLOAD_LABEL} upload limit`);
      return;
    }
    setUploading(true);
    setPercent(0);
    try {
      await upload(file, title.trim());
      toast.success("Video uploaded");
      setOpen(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (uploading) return; // don't close mid-upload
        if (!next) setFileName(null); // reset picker when the dialog closes
        setOpen(next);
      }}
    >
      <DialogTrigger render={<Button />}>
        <Upload />
        Upload video
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Upload video</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="title">Title</Label>
            <Input
              id="title"
              name="title"
              required
              maxLength={MAX_TITLE_LENGTH}
              disabled={uploading}
            />
          </div>
          {cloud && (
            <div className="grid grid-cols-2 gap-1 rounded-control bg-muted p-1">
              {(
                [
                  ["device", "This device"],
                  ["cloud", "Lab cloud"],
                ] as const
              ).map(([value, label]) => (
                <Button
                  key={value}
                  type="button"
                  variant={source === value ? "outline" : "ghost"}
                  aria-pressed={source === value}
                  disabled={uploading}
                  onClick={() => setSource(value)}
                >
                  {label}
                </Button>
              ))}
            </div>
          )}
          {source === "cloud" ? (
            <CloudPicker
              picked={cloudFile}
              onPick={setCloudFile}
              onLinked={setLinked}
              disabled={uploading}
            />
          ) : (
            <div className="space-y-2">
              <Label htmlFor="file">
                File (mp4, H.264 recommended, up to {MAX_UPLOAD_LABEL})
              </Label>
              <input
                ref={fileInputRef}
                id="file"
                name="file"
                type="file"
                accept="video/*"
                required
                disabled={uploading}
                className="sr-only"
                onChange={(e) =>
                  setFileName(e.currentTarget.files?.[0]?.name ?? null)
                }
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  if (uploading) return;
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  if (uploading) return;
                  const input = fileInputRef.current;
                  const dropped = e.dataTransfer.files;
                  if (input && dropped.length > 0) {
                    input.files = dropped;
                    setFileName(dropped[0].name);
                  }
                }}
                className={cn(
                  "flex w-full flex-col items-center justify-center gap-2 rounded-control border border-dashed border-input px-4 py-6 text-center transition-colors outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
                  dragging && "border-ring bg-muted",
                )}
              >
                <FileVideo
                  className="size-6 text-muted-foreground"
                  strokeWidth={1.5}
                />
                {fileName ? (
                  <span className="break-all">{fileName}</span>
                ) : (
                  <span className="type-caption">
                    Drag a video here, or click to choose
                  </span>
                )}
              </button>
            </div>
          )}
          {uploading && source === "device" && (
            <div className="space-y-1">
              <Progress value={percent} />
              <p className="text-body text-muted-foreground">
                {percent < 100
                  ? `Uploading… ${percent}%`
                  : "Transferring to storage…"}
              </p>
            </div>
          )}
          {(source === "device" || linked) && (
            <Button type="submit" disabled={uploading} className="w-full">
              {uploading
                ? source === "cloud"
                  ? "Importing…"
                  : "Uploading…"
                : source === "cloud"
                  ? "Import"
                  : "Upload"}
            </Button>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
