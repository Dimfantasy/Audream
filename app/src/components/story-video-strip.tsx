/**
 * The reference video's band on the timeline.
 *
 * One row under the ruler, above the lanes, as wide as the video is long. It
 * is not a clip — it is never played, mixed or exported — but it is the same
 * kind of thing spatially: something that starts somewhere and lasts a while,
 * whose edges you can drag and whose middle you can click to jump to.
 *
 * The pictures on it are one contact sheet, sampled once at import and stored
 * beside the video (see `lib/story-video`). Drawing it here rather than
 * fetching frames from the file is what makes reopening a two-hour story
 * instant: the band is a PNG the browser already has, not a hundred seeks.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ClapperboardIcon,
  FilmIcon,
  ScissorsIcon,
  Trash2Icon,
  EllipsisIcon,
  UploadIcon,
} from "@/lib/icons";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { StoryVideo, StoryVideoPatch } from "@/lib/api";

/** The row's height. Tall enough that a 16:9 thumbnail is recognisable, short
 *  enough that it does not push the first lane off a laptop screen. */
export const VIDEO_STRIP_HEIGHT = 44;

/** The shortest band a drag may leave, matching the server's own floor. */
const MIN_SPAN_S = 0.2;

/** The widest bitmap the band draws into. At a long story's most zoomed-out
 *  scale the band can be millions of pixels wide, and a canvas that wide is
 *  memory the GPU does not have; past this the cells stretch, which reads as
 *  blur rather than as a bug. */
const MAX_BITMAP_W = 4096;

/** The band's fill, shared by both states: with a contact sheet it is black
 *  behind the pictures, and before one arrives it is the muted panel colour so
 *  the band is still visibly there. Written once because a two-word className
 *  inside a JSX expression reads to the translation audit as interface text. */
const BAND_FILL = "absolute inset-0";

export interface StoryVideoStripProps {
  video: StoryVideo;
  /** The contact sheet's address, or null before the first one was uploaded. */
  spriteUrl: string | null;
  pxPerSecond: number;
  /** The track header column's width, so the band starts where the lanes do. */
  gutter: number;
  /** Where the last clip ends, in story seconds — what "trim to the story"
   *  trims to. */
  storyEndS: number;
  onSeek: (at: number) => void;
  onTrim: (patch: StoryVideoPatch) => void;
  onReplace: () => void;
  onRemove: () => void;
  /** Lay the story's mixdown onto this film and write an MP4. */
  onExportFilm?: () => void;
  readOnly?: boolean;
}

export function StoryVideoStrip({
  video,
  spriteUrl,
  pxPerSecond,
  gutter,
  storyEndS,
  onSeek,
  onTrim,
  onReplace,
  onRemove,
  onExportFilm,
  readOnly = false,
}: StoryVideoStripProps) {
  /** The trim being dragged, shown immediately and committed on release — the
   *  band must follow the pointer, not wait for a round trip. */
  const [draft, setDraft] = useState<StoryVideoPatch | null>(null);
  const shown = { ...video, ...draft };
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [sheet, setSheet] = useState<HTMLImageElement | null>(null);

  const spanS = Math.max(MIN_SPAN_S, shown.out_s - shown.in_s);
  const widthPx = Math.max(2, spanS * pxPerSecond);

  // One decode per import. Keyed on the import's timestamp through the URL, so
  // a replaced video never draws the previous film's frames.
  useEffect(() => {
    if (!spriteUrl || video.sprite_frames === 0) {
      setSheet(null);
      return;
    }
    const img = new Image();
    img.onload = () => setSheet(img);
    img.onerror = () => setSheet(null);
    img.src = spriteUrl;
    return () => {
      img.onload = null;
      img.onerror = null;
    };
  }, [spriteUrl, video.sprite_frames]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !sheet) return;
    const cssWidth = Math.max(1, Math.round(widthPx));
    const bitmapW = Math.min(MAX_BITMAP_W, cssWidth);
    const bitmapH = VIDEO_STRIP_HEIGHT - 8;
    if (canvas.width !== bitmapW) canvas.width = bitmapW;
    if (canvas.height !== bitmapH) canvas.height = bitmapH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, bitmapW, bitmapH);
    const scale = bitmapW / cssWidth;
    const cells = video.sprite_frames;
    const cellW = video.sprite_w;
    const cellH = video.sprite_h;
    if (!cells || !cellW || !cellH) return;
    const srcSpan = Math.max(0.001, video.duration_s);
    for (let i = 0; i < cells; i += 1) {
      const from = (i * srcSpan) / cells - shown.in_s;
      const to = ((i + 1) * srcSpan) / cells - shown.in_s;
      const x0 = Math.max(0, from * pxPerSecond);
      const x1 = Math.min(widthPx, to * pxPerSecond);
      if (x1 <= x0) continue;
      // Cropped at either end: the sheet cell is drawn in proportion, so a
      // partially visible frame shows the right part of the picture.
      const sx = ((x0 - from * pxPerSecond) / ((to - from) * pxPerSecond)) * cellW;
      const sw = ((x1 - x0) / ((to - from) * pxPerSecond)) * cellW;
      ctx.drawImage(sheet, i * cellW + sx, 0, sw, cellH, x0 * scale, 0, (x1 - x0) * scale, bitmapH);
    }
  }, [sheet, video, shown.in_s, pxPerSecond, widthPx]);

  useEffect(() => {
    draw();
  }, [draw]);

  /* ------------------------------------------------------------- gestures */

  const dragRef = useRef<{
    edge: "in" | "out";
    pointerId: number;
    originX: number;
    /** The trim as it was when the drag started. Every move computes from
     *  this, not from the last move's result: the pointer's offset from where
     *  it went down *is* the delta, and applying that to an already-moved
     *  value compounds it — twelve small steps become twelve times the drag. */
    base: { start_s: number; in_s: number; out_s: number };
    patch: StoryVideoPatch;
    moved: boolean;
  } | null>(null);

  const startEdge = (edge: "in" | "out") => (event: React.PointerEvent) => {
    if (readOnly) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const base = { start_s: video.start_s, in_s: video.in_s, out_s: video.out_s };
    dragRef.current = {
      edge,
      pointerId: event.pointerId,
      originX: event.clientX,
      base,
      patch: { ...base },
      moved: false,
    };
  };

  const moveEdge = (event: React.PointerEvent): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dt = (event.clientX - drag.originX) / pxPerSecond;
    if (Math.abs(event.clientX - drag.originX) > 2) drag.moved = true;
    if (drag.edge === "in") {
      // Dragging the head consumes source seconds *and* moves the band right,
      // the way a trim does in an editor: the tail stays where it is. Both
      // edges of the interval move by the same amount, so whatever the drag
      // cannot spend — the head reaching the file's start, the band reaching
      // zero — is dropped rather than clamped on one side only.
      const { in_s: in0, start_s: start0 } = drag.base;
      const delta = Math.max(
        -Math.min(in0, start0),
        Math.min(dt, video.out_s - MIN_SPAN_S - in0),
      );
      drag.patch = {
        start_s: start0 + delta,
        in_s: in0 + delta,
        out_s: drag.base.out_s,
      };
    } else {
      drag.patch = {
        start_s: drag.base.start_s,
        in_s: drag.base.in_s,
        out_s: Math.max(
          drag.base.in_s + MIN_SPAN_S,
          Math.min(video.duration_s, drag.base.out_s + dt),
        ),
      };
    }
    setDraft({ start_s: drag.patch.start_s, in_s: drag.patch.in_s, out_s: drag.patch.out_s });
  };

  const endEdge = (event: React.PointerEvent): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDraft(null);
    if (!drag.moved) return;
    onTrim({
      start_s: round3(drag.patch.start_s!),
      in_s: round3(drag.patch.in_s!),
      out_s: round3(drag.patch.out_s!),
    });
  };

  /** Click or drag along the band to move the playhead, like the ruler. */
  const scrub = (event: React.PointerEvent): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    const at = video.start_s + Math.max(0, Math.min(spanS, (event.clientX - rect.left) / pxPerSecond));
    onSeek(round3(at));
  };

  const trimToStory = (): void => {
    const out = Math.min(video.duration_s, Math.max(video.in_s + MIN_SPAN_S, storyEndS - video.start_s + video.in_s));
    if (Math.abs(out - video.out_s) < 0.01) return;
    onTrim({ out_s: round3(out) });
  };
  const canTrimToStory =
    !readOnly && storyEndS > video.start_s + MIN_SPAN_S && Math.abs(storyEndS - video.start_s + video.in_s - video.out_s) > 0.01;

  return (
    <div
      className="border-border/60 relative flex shrink-0 border-b"
      style={{ height: VIDEO_STRIP_HEIGHT }}
      data-story-video
    >
      <div
        className="bg-card border-border sticky left-0 z-20 flex h-full shrink-0 items-center gap-1.5 border-r px-2"
        style={{ width: gutter }}
      >
        <FilmIcon className="text-muted-foreground size-3.5 shrink-0" />
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-[11px]">Video</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-6 shrink-0"
              aria-label="Video options"
            >
              <EllipsisIcon className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            <DropdownMenuItem onSelect={onReplace}>
              <UploadIcon className="size-3.5" />
              Replace the video…
            </DropdownMenuItem>
            {onExportFilm && (
              <DropdownMenuItem onSelect={onExportFilm}>
                <ClapperboardIcon className="size-3.5" />
                Export the film…
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={!canTrimToStory} onSelect={trimToStory}>
              <ScissorsIcon className="size-3.5" />
              Trim the video to the story
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onRemove}>
              <Trash2Icon className="size-3.5" />
              Remove the video
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* The band. Its left edge is where the video starts on the story; a
          trimmed head moves that edge right, so the band is never drawn from
          a source second it does not play. */}
      <div
        className="group absolute inset-y-1 overflow-hidden rounded-sm ring-1 ring-black/30"
        style={{ left: gutter + video.start_s * pxPerSecond, width: widthPx }}
        data-video-band
      >
        <div
          className={cn(BAND_FILL, sheet ? "bg-black" : "bg-muted/60")}
          onPointerDown={(event) => {
            (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
            scrub(event);
          }}
          onPointerMove={(event) => {
            if (event.buttons === 1) scrub(event);
          }}
        >
          <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
        </div>
        {!readOnly && (
          <>
            <span
              role="separator"
              aria-label="Trim the start of the video"
              className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize bg-white/40 opacity-70 transition-opacity group-hover:opacity-100"
              onPointerDown={startEdge("in")}
              onPointerMove={moveEdge}
              onPointerUp={endEdge}
              onPointerCancel={endEdge}
            />
            <span
              role="separator"
              aria-label="Trim the end of the video"
              className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize bg-white/40 opacity-70 transition-opacity group-hover:opacity-100"
              onPointerDown={startEdge("out")}
              onPointerMove={moveEdge}
              onPointerUp={endEdge}
              onPointerCancel={endEdge}
            />
          </>
        )}
      </div>
    </div>
  );
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
