/**
 * "Understand this audio" — MOSS-Music listens to a take and writes what it
 * hears.
 *
 * Not a generation: the text is for the person, so it stays in this dialog
 * rather than becoming a sound or being stored on the take. `prose` describes
 * style, instrumentation, mood and production; `lyrics` transcribes the words.
 * The listener is CPU-bound (about four seconds per second of audio), so the
 * job is cancellable and the dialog reports how far along it is.
 *
 * Which part of the take it hears is a decision, not a preset: the whole clip
 * is drawn as a waveform and a drag marks the stretch to listen to, with the
 * marked stretch playable first. "The first twenty seconds" was wrong for a
 * song whose interesting part is the chorus, and a dropdown of lengths could
 * not say "from 1:12 to 1:40".
 */

import { useEffect, useRef, useState } from "react";
import { CopyIcon, Loader2Icon, PauseIcon, PlayIcon } from "@/lib/icons";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin, { type Region } from "wavesurfer.js/dist/plugins/regions.esm.js";
import TimelinePlugin from "wavesurfer.js/dist/plugins/timeline.esm.js";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useJobStream } from "@/hooks/use-job-stream";
import { api, errorMessage } from "@/lib/api";
import type { Job, Sound, UnderstandCapability } from "@/lib/api";
import { applySink, useOutputStore } from "@/lib/audio-output";
import { formatDuration } from "@/lib/format";
import { usePlayerStore } from "@/lib/player-store";
import { playbackLevel } from "@/lib/playback-prefs";

/** Asking in Chinese is what makes the answer Chinese: the CLI's own prompt is
 *  an English one. Editable, because "describe the mix" and "describe the drum
 *  sound" are different questions. */
const STYLE_PROMPT =
  "请用中文描述这段音频：风格与流派、速度与调性、配器与编制、情绪与氛围、制作特点。";

/** The opening window when the dialog opens, and the most that can be asked
 *  for in one go (the server's own cap; it is CPU time, not a preference). */
const OPENING_WINDOW_S = 30;
const MAX_WINDOW_S = 300;

type Mode = "prose" | "lyrics";

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name);
  return value.trim() || fallback;
}

const selectionColor = "color-mix(in oklch, var(--primary) 24%, transparent)";

export function UnderstandDialog({
  sound,
  open,
  onOpenChange,
  initialRange = null,
}: {
  sound: Sound;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The stretch marked in the editor, used when the dialog opens. Without it
   *  the dialog opened on 0…30 s every time, whatever was selected on the page
   *  behind it — the selection was right there and the dialog ignored it. */
  initialRange?: { start: number; end: number } | null;
}) {
  const [mode, setMode] = useState<Mode>("prose");
  const [prompt, setPrompt] = useState(STYLE_PROMPT);
  const [range, setRange] = useState<{ start: number; end: number } | null>(initialRange);
  const [playing, setPlaying] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  /** What the server says the listener will run on, and how long 30 s of audio
   *  takes there. Fetched when the dialog opens: the copy and the progress
   *  pacing both depend on CPU vs GPU, which is a 10x difference. */
  const [capability, setCapability] = useState<UnderstandCapability | null>(null);
  /** The device the finished run reported ("CUDA0" / "CPU"), and how long it
   *  took — so "was this the GPU?" has an answer on screen. */
  const [ranOn, setRanOn] = useState<{ backend: string; seconds: number } | null>(null);
  const { job, error: streamError } = useJobStream(jobId);
  const running = jobId !== null;

  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<ReturnType<typeof RegionsPlugin.create> | null>(null);
  const regionRef = useRef<Region | null>(null);
  const claim = usePlayerStore((s) => s.play);
  const release = usePlayerStore((s) => s.stop);
  const sinkId = useOutputStore((s) => s.sinkId);
  const { resolvedTheme } = useTheme();
  /** Where the preview should stop, in seconds. Stopping here rather than
   *  through `play(from, to)`: WaveSurfer's own stop point is applied on the
   *  first frame of playback, which on this element is already past it — the
   *  preview was paused before a single sample was heard. */
  const stopAt = useRef<number | null>(null);
  /** The editor's selection as it was when the dialog opened. Read inside the
   *  waveform effect through a ref: re-creating WaveSurfer because the range
   *  object changed identity would throw away the region the user just drew. */
  const openingRange = useRef(initialRange);
  openingRange.current = initialRange;

  const duration = sound.duration_s;
  /** What the request will name. A take shorter than the opening window is
   *  heard whole, and a selection is clamped to the server's cap. */
  const span = range ?? { start: 0, end: Math.min(duration, OPENING_WINDOW_S) };
  const length = Math.max(0, Math.min(span.end, duration) - Math.max(0, span.start));

  useEffect(() => {
    if (!job) return;
    if (job.status === "done") {
      setJobId(null);
      const finished = job as Job & {
        result?: { text?: string; backend?: string; seconds?: number } | null;
      };
      const answer = typeof finished.result?.text === "string" ? finished.result.text : "";
      if (answer) setText(answer);
      else toast.error("The listener finished without an answer");
      if (typeof finished.result?.backend === "string") {
        setRanOn({
          backend: finished.result.backend,
          seconds: typeof finished.result.seconds === "number" ? finished.result.seconds : 0,
        });
      }
    } else if (job.status === "error") {
      setJobId(null);
      toast.error(job.error || "The listener failed");
    } else if (job.status === "cancelled") {
      setJobId(null);
      toast.message("听辨已取消");
    }
  }, [job]);

  // Which device this machine will listen on. A refusal here is not worth a
  // toast: the dialog still opens so the take can be heard and the selection
  // set, and the server's own error explains a missing listener.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void api.understandCapability().then(
      (next) => {
        if (alive) setCapability(next);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [open]);

  // Each opening starts from the selection on the page behind it, not from the
  // range the dialog was left with last time.
  useEffect(() => {
    if (open) setRange(initialRange);
  }, [open, initialRange]);

  // The stream itself failed (the job may still finish server-side): stop
  // showing progress rather than leaving the button disabled forever.
  useEffect(() => {
    if (!streamError) return;
    setJobId(null);
    toast.error(streamError);
  }, [streamError]);

  /* ------------------------------------------------------------ the waveform */

  useEffect(() => {
    if (!open || host === null) return;
    const container = host;
    const regions = RegionsPlugin.create();
    const ws = WaveSurfer.create({
      container,
      height: 64,
      waveColor: cssVar("--muted-foreground", "#888"),
      progressColor: cssVar("--primary", "#eee"),
      cursorColor: cssVar("--ring", "#aaa"),
      cursorWidth: 1,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      normalize: true,
      peaks: [sound.peaks],
      duration,
      url: sound.file,
      plugins: [
        regions,
        TimelinePlugin.create({
          height: 14,
          style: { fontSize: "10px", color: cssVar("--muted-foreground", "#888") },
        }),
      ],
    });
    wsRef.current = ws;
    regionsRef.current = regions;
    // The app's level, so an audition here matches what the row plays at.
    ws.setVolume(playbackLevel());

    // Drag on the waveform marks the stretch to listen to. One at a time: a
    // new drag replaces the last selection, as in the editor behind this.
    regions.enableDragSelection({ color: selectionColor });
    regions.on("region-created", (region) => {
      regionRef.current?.remove();
      regionRef.current = region;
      setRange({ start: region.start, end: region.end });
    });
    regions.on("region-updated", (region) => {
      if (region !== regionRef.current) return;
      setRange({ start: region.start, end: region.end });
    });
    // The end of the selection is `play(start, end)`'s own stop point, not a
    // `region-out` handler: the plugin also reports "out" for the first tick
    // of a play that starts at the selection's edge, which paused the preview
    // the instant it began.
    ws.on("play", () => setPlaying(true));
    ws.on("pause", () => {
      setPlaying(false);
      stopAt.current = null;
    });
    // The end of the selection: pause there, and put the playhead back on the
    // mark so pressing play again replays it from the start.
    ws.on("timeupdate", (t: number) => {
      const end = stopAt.current;
      if (end === null || t < end) return;
      stopAt.current = null;
      ws.pause();
      ws.setTime(Math.max(0, regionRef.current?.start ?? 0));
    });
    ws.on("finish", () => {
      setPlaying(false);
      release(sound.id);
    });

    // Draw what will be heard: the editor's selection when there is one, the
    // opening window otherwise. Never a region over the *whole* take: dragging
    // inside a region moves it, so a region covering every sample left no empty
    // space to start a new selection — which is why a 29-second take could not
    // be marked at all.
    ws.on("ready", () => {
      if (regionRef.current) return;
      const opening = openingRange.current;
      const whole = opening !== null && opening.end - opening.start >= duration - 0.05;
      if (opening !== null && opening.end > opening.start + 0.05 && !whole) {
        const start = Math.max(0, Math.min(opening.start, duration - 0.2));
        const end = Math.max(start + 0.2, Math.min(opening.end, duration));
        regionRef.current = regions.addRegion({ start, end, color: selectionColor });
        setRange({ start, end });
        return;
      }
      if (duration > OPENING_WINDOW_S + 0.05) {
        regionRef.current = regions.addRegion({ start: 0, end: OPENING_WINDOW_S, color: selectionColor });
        setRange({ start: 0, end: OPENING_WINDOW_S });
        return;
      }
      // Shorter than the window: the whole take is the selection, and no region
      // is drawn so there is somewhere to drag.
      setRange(null);
    });

    return () => {
      wsRef.current = null;
      regionsRef.current = null;
      regionRef.current = null;
      setPlaying(false);
      release(sound.id);
      try {
        ws.destroy();
      } catch {
        /* destroy during an in-flight load */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one waveform per take, while the dialog is open
  }, [open, host, sound.id, sound.file, sound.peaks, duration]);

  // Theme swap: the bars were painted with the old palette.
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws) return;
    const frame = requestAnimationFrame(() =>
      ws.setOptions({
        waveColor: cssVar("--muted-foreground", "#888"),
        progressColor: cssVar("--primary", "#eee"),
        cursorColor: cssVar("--ring", "#aaa"),
      }),
    );
    return () => cancelAnimationFrame(frame);
  }, [resolvedTheme]);

  const select = (start: number, end: number): void => {
    const regions = regionsRef.current;
    if (!regions) return;
    regionRef.current?.remove();
    const region = regions.addRegion({
      start: Math.max(0, start),
      end: Math.min(duration, end),
      color: selectionColor,
    });
    regionRef.current = region;
    setRange({ start: Math.max(0, start), end: Math.min(duration, end) });
  };

  const toggle = (): void => {
    const ws = wsRef.current;
    if (!ws) return;
    if (ws.isPlaying()) {
      ws.pause();
      release(sound.id);
      return;
    }
    claim(sound.id, "understand");
    const region = regionRef.current;
    const from = region ? region.start : 0;
    const to = region ? region.end : duration;
    const start = () => {
      ws.setTime(from);
      stopAt.current = to;
      void ws.play().catch(() => {
        stopAt.current = null;
        toast.error("Could not play this audio");
      });
    };
    const media = ws.getMediaElement();
    if (media) void applySink(media, sinkId).then(start);
    else start();
  };

  const start = (): void => {
    if (running) return;
    if (length < 0.2) {
      toast.error("Mark a stretch of the take first");
      return;
    }
    wsRef.current?.pause();
    setText("");
    setRanOn(null);
    setCopied(false);
    const from = Math.max(0, span.start);
    const to = Math.min(duration, Math.min(span.end, from + MAX_WINDOW_S));
    void api
      .understandSound(sound.id, {
        mode,
        prompt: mode === "prose" ? prompt : null,
        start_s: Math.round(from * 10) / 10,
        end_s: Math.round(to * 10) / 10,
      })
      .then((ref) => setJobId(ref.job_id), (error) => toast.error(errorMessage(error)));
  };

  const copy = (): void => {
    const clip = navigator.clipboard;
    if (!clip) {
      toast.error("Could not copy the text");
      return;
    }
    void clip.writeText(text).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => toast.error("Could not copy the text"),
    );
  };

  const tooLong = length > MAX_WINDOW_S;

  return (
    <Dialog open={open} onOpenChange={(next) => (running ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Understand this audio</DialogTitle>
          <DialogDescription>
            MOSS-Music listens to the clip and writes what it hears — style, instrumentation,
            mood, production, or the words being sung.{" "}
            {capability === null
              ? null
              : capability.backend === "cuda"
                ? "This machine has CUDA, so it listens on the GPU — about a dozen seconds for thirty."
                : "No CUDA listener is installed here, so it listens on the processor — minutes for a long clip."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label className="text-xs">What to listen for</Label>
            <div className="bg-muted/60 mt-1.5 grid grid-cols-2 gap-1 rounded-lg p-1">
              {(
                [
                  { id: "prose", label: "Style and arrangement" },
                  { id: "lyrics", label: "Lyrics" },
                ] as { id: Mode; label: string }[]
              ).map((option) => (
                <Button
                  key={option.id}
                  type="button"
                  size="sm"
                  variant={mode === option.id ? "default" : "ghost"}
                  className="h-7 text-xs"
                  onClick={() => setMode(option.id)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          </div>

          {mode === "prose" && (
            <div>
              <Label htmlFor="understand-prompt" className="text-xs">
                Prompt
              </Label>
              <Textarea
                id="understand-prompt"
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                rows={2}
                className="mt-1.5 text-xs"
              />
            </div>
          )}

          <div>
            <div className="flex items-baseline justify-between gap-2">
              <Label className="text-xs">What to hear</Label>
              <span className="text-muted-foreground text-[11px] tabular-nums" data-i18n-skip>
                {formatDuration(Math.max(0, span.start))} – {formatDuration(Math.min(span.end, duration))}
                {" · "}
                {formatDuration(length)}
              </span>
            </div>
            <div
              ref={setHost}
              className="border-border/60 mt-1.5 w-full overflow-hidden rounded-lg border"
              style={{ minHeight: 78 }}
              aria-hidden="true"
            />
            <div className="mt-1.5 flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                aria-label={playing ? "Pause the selection" : "Play the selection"}
                onClick={toggle}
                disabled={running}
              >
                {playing ? <PauseIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
                {playing ? "Pause" : "Play the selection"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => select(0, duration)}
              >
                The whole take
              </Button>
              <span className="text-muted-foreground ml-auto text-[11px]">
                Drag the waveform to mark a stretch
              </span>
            </div>
            {tooLong && (
              <p className="text-muted-foreground mt-1 text-[11px]">
                It listens to five minutes at a time; the rest of the selection is skipped.
              </p>
            )}
          </div>

          {text && (
            <div>
              <Label className="text-xs">What it heard</Label>
              <div className="border-border/60 mt-1.5 max-h-56 overflow-y-auto rounded-lg border p-2.5">
                <p className="text-xs leading-relaxed whitespace-pre-wrap" data-i18n-skip>
                  {text}
                </p>
              </div>
              {ranOn && (
                <p className="text-muted-foreground mt-1 text-[11px]" data-i18n-skip>
                  {ranOn.backend}
                  {ranOn.seconds > 0 ? ` · ${ranOn.seconds}s` : ""}
                </p>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          {running && (
            <span className="text-muted-foreground mr-auto inline-flex items-center gap-1.5 text-xs">
              <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
              {job?.message || "Listening…"}{" "}
              <span className="tabular-nums">
                {job ? `${Math.round(job.progress * 100)}%` : "0%"}
              </span>
            </span>
          )}
          {/* A five-minute listen on the CPU build is not something to sit
              through because the button was missing. Cancel is the job's own
              cancel endpoint: the server kills the CLI, no orphan process. */}
          {running && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (!jobId) return;
                const id = jobId;
                setJobId(null);
                void api.cancelJob(id).catch(() => toast.error("无法取消这次听辨"));
              }}
            >
              取消
            </Button>
          )}
          {text && !running && (
            <Button variant="outline" size="sm" onClick={copy}>
              <CopyIcon className="size-3.5" />
              {copied ? "Copied" : "Copy the text"}
            </Button>
          )}
          <Button
            size="sm"
            onClick={start}
            disabled={running || length < 0.2 || (mode === "prose" && prompt.trim() === "")}
          >
            {running ? "Listening…" : "Listen"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
