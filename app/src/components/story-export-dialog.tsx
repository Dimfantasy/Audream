/**
 * "Export" asks what you mean.
 *
 * A story can leave as two very different files: a WAV of the timeline, which
 * lands in the library like every other take, or an MP4 of the timeline laid
 * back onto the reference video. They used to be two buttons in two places —
 * the bar's Export and a menu item on the video band — which reads as one
 * export that sometimes produces a film and sometimes does not. This is the
 * same click, asking once.
 *
 * Nothing here chooses for you: with no video the second option is shown
 * unavailable rather than hidden, because "why can't I export a film" is a
 * question the dialog should already have answered.
 */

import { useEffect, useState } from "react";
import { CheckIcon, ClapperboardIcon, DownloadIcon, MusicIcon } from "@/lib/icons";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

export type ExportKind = "audio" | "film";

export interface StoryExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The timeline has something audible to mix down. */
  hasAudio: boolean;
  /** The story has a reference video to lay the mix onto. */
  hasVideo: boolean;
  /** A job for either kind is already running. */
  busy: boolean;
  onExport: (kind: ExportKind) => void;
}

export function StoryExportDialog({
  open,
  onOpenChange,
  hasAudio,
  hasVideo,
  busy,
  onExport,
}: StoryExportDialogProps) {
  const [kind, setKind] = useState<ExportKind>("audio");

  // Every opening starts from what this story can actually do: a video with no
  // lines yet can still become a film, and a script with no video cannot.
  useEffect(() => {
    if (!open) return;
    setKind(hasAudio ? "audio" : "film");
  }, [open, hasAudio]);

  const option = (
    id: ExportKind,
    icon: React.ReactNode,
    title: string,
    detail: string,
    available: boolean,
  ) => (
    <button
      type="button"
      role="radio"
      aria-checked={kind === id}
      disabled={!available}
      onClick={() => setKind(id)}
      className={cn(
        "border-border flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors",
        kind === id && "border-primary/60 bg-primary/5",
        !available && "opacity-50",
      )}
    >
      <span className="text-muted-foreground mt-0.5">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="text-muted-foreground block text-xs leading-relaxed">{detail}</span>
      </span>
      <span className="border-border mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border">
        {kind === id && <CheckIcon className="size-3" />}
      </span>
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Export this story</DialogTitle>
          <DialogDescription>
            The mixdown on its own, or the mixdown laid onto the reference video.
          </DialogDescription>
        </DialogHeader>
        <div role="radiogroup" aria-label="Export format" className="space-y-2">
          {option(
            "audio",
            <MusicIcon className="size-4" />,
            "Audio (WAV)",
            hasAudio
              ? "The timeline mixed down, saved into the library like any other take."
              : "Nothing audible on the timeline yet — add a clip first.",
            hasAudio,
          )}
          {option(
            "film",
            <ClapperboardIcon className="size-4" />,
            "Video and audio (MP4)",
            hasVideo
              ? "The picture is copied as it is; only the sound is replaced by the mixdown."
              : "This story has no reference video. Import one on the timeline first.",
            hasVideo,
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            onClick={() => onExport(kind)}
            disabled={busy || (kind === "audio" ? !hasAudio : !hasVideo)}
          >
            <DownloadIcon />
            Export
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface FilmReadyDialogProps {
  open: boolean;
  /** What the story was called when the film was written. */
  name: string;
  bytes: number;
  onSave: () => void;
  onClose: () => void;
}

/**
 * The film is written: say so where it cannot be missed.
 *
 * A toast with a download action is what this used to be, and a toast is a
 * corner of the screen for twelve seconds — exactly the wrong place for the
 * one moment the export produces something. This waits until it is dismissed.
 */
export function FilmReadyDialog({ open, name, bytes, onSave, onClose }: FilmReadyDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>The film is ready</DialogTitle>
          <DialogDescription>
            {name}.mp4
            {bytes > 0 ? ` · ${formatBytes(bytes)}` : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button onClick={onSave}>
            <DownloadIcon />
            Save the film
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
