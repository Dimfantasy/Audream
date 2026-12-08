/**
 * The waveform editor on a sound's detail page.
 *
 * Follows the layout every desktop audio editor shares (Audacity, Ocenaudio,
 * Descript): a large waveform you drag across to make a selection, a time
 * ruler under it, and a single toolbar of tools that act on the selection or
 * the whole clip. Parameterised tools (gain, EQ, pitch/time) open a small
 * popover with a slider and an Apply — no tab pages, no separate form.
 *
 * Every tool is non-destructive: Apply creates a new derived sound (see
 * `Sound.parent_id`) and navigates there. The clip on screen is never
 * overwritten.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin, { type Region } from "wavesurfer.js/dist/plugins/regions.esm.js";
import TimelinePlugin from "wavesurfer.js/dist/plugins/timeline.esm.js";
import { useTheme } from "next-themes";
import {
  EarIcon,
  FileMusicIcon,
  Loader2Icon,
  PaintbrushIcon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
  SparklesIcon,
  XIcon,
} from "@/lib/icons";

import { Button } from "@/components/ui/button";
import { PeakWave } from "@/components/peak-wave";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DEFAULT_REPAINT,
  RepaintControls,
  type RepaintOptions,
} from "@/components/repaint-controls";
import { Separator } from "@/components/ui/separator";
import { SoundProcessDialog } from "@/components/sound-process-dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatClock, formatDuration } from "@/lib/format";
import { useModels, useRepaintSound, useSoundWaveform } from "@/lib/queries";
import { useJobStream } from "@/hooks/use-job-stream";
import { usePlayerStore } from "@/lib/player-store";
import { playbackLevel, usePlaybackPrefs } from "@/lib/playback-prefs";
import { applySink, useOutputStore } from "@/lib/audio-output";
import { useUiPrefs } from "@/lib/ui-prefs";
import { themeWaveColors } from "@/lib/wave-colors";
import { cn } from "@/lib/utils";
import type { Sound } from "@/lib/api";

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name);
  return value.trim() || fallback;
}

type Selection = { start: number; end: number } | null;

/* --------------------------------------------------------------- toolbar */

function Tool({
  label,
  icon: Icon,
  onClick,
  disabled,
  active,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={active}
          disabled={disabled}
          onClick={onClick}
          className={cn(active && "bg-muted")}
        >
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** An icon tool that opens a popover with one or two sliders and an Apply. */
function ParamTool({
  label,
  icon: Icon,
  disabled,
  children,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={label} disabled={disabled}>
              <Icon />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" className="w-72 space-y-4 p-4">
        <p className="text-sm font-semibold tracking-tight">{label}</p>
        {children}
      </PopoverContent>
    </Popover>
  );
}

/* ---------------------------------------------------------------- editor */

export function SoundEditor({
  sound,
  onScore,
  onUnderstand,
  scoring = false,
  scoreProgress = 0,
}: {
  sound: Sound;
  /** Read a score from the highlighted range, or from the whole clip when
   *  there is none. The reading is a job: this component only asks for it. */
  onScore?: (range: { start_s: number; end_s: number } | null) => void;
  /** Open the listener (MOSS-Music): describe the clip, or transcribe the words. */
  onUnderstand?: (selection: { start: number; end: number } | null) => void;
  /** A score is being read right now (it is slow — about a minute per 20 s). */
  scoring?: boolean;
  scoreProgress?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<ReturnType<typeof RegionsPlugin.create> | null>(null);
  const activeRegionRef = useRef<Region | null>(null);
  const loopRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [selection, setSelection] = useState<Selection>(null);
  const [loop, setLoop] = useState(false);
  const [failed, setFailed] = useState(false);
  /** True once wavesurfer has fetched the audio and drawn its own wave; until
   *  then `PeakWave` shows the precomputed peaks instead of an empty box. */
  const [waveReady, setWaveReady] = useState(false);
  const { resolvedTheme } = useTheme();
  const palette = useUiPrefs((s) => s.palette);

  const navigate = useNavigate();
  const repaint = useRepaintSound();
  const { data: models } = useModels();
  /** The same picture, at 2048 peaks rather than the 256 in the row: the
   *  server measures it once per take and keeps it on disk, so this costs one
   *  small request and nothing after that. Optional — the row's peaks are
   *  already enough to draw. */
  const waveform = useSoundWaveform(sound.id);
  const playingId = usePlayerStore((s) => s.playingId);
  const claim = usePlayerStore((s) => s.play);
  const release = usePlayerStore((s) => s.stop);
  const sinkId = useOutputStore((s) => s.sinkId);
  const volume = usePlaybackPrefs((s) => s.volume);
  const muted = usePlaybackPrefs((s) => s.muted);

  // Follow the dock's slider while this editor is the one playing.
  useEffect(() => {
    wsRef.current?.setVolume(muted ? 0 : volume);
  }, [volume, muted]);
  // This editor's own instance token, and the one the store says is audible.
  // The dock can be playing the same sound; then `audible` is true while
  // `mine` is false, and the transport below shows the dock's state instead
  // of pretending nothing is playing.
  const playerToken = useId();
  const owner = usePlayerStore((s) => s.owner);
  const sharedPosition = usePlayerStore((s) => s.position);
  const publishPosition = usePlayerStore((s) => s.setPosition);
  const seekRequest = usePlayerStore((s) => s.seekRequest);
  const requestSeek = usePlayerStore((s) => s.seek);
  const audible = playingId === sound.id;
  const mine = audible && owner === playerToken;
  /** What the transport shows: this editor's own state when it is the one
   *  playing, the owner's otherwise. */
  const transportPlaying = mine ? isPlaying : audible;
  const shownTime = mine ? currentTime : audible ? sharedPosition : currentTime;

  // 音频处理's dialog: open state only. It owns its own parameters, because a
  // pass is a thing you set up and then drop — the editor no longer keeps half
  // a dozen settings that only exist while a popover is open.
  const [processOpen, setProcessOpen] = useState(false);

  /* ------------------------------------------------------------- repaint */
  /**
   * Repaint is the one tool here that is not DSP: it hands the highlighted
   * range back to the model that made the clip and asks for that stretch
   * again, keeping everything outside it sample-for-sample. So it is a render
   * — a queued job with a progress bar — rather than a synchronous edit, and
   * the result lands as a new derived sound like every other tool's does.
   */
  const [repaint0, setRepaint0] = useState<RepaintOptions>(DEFAULT_REPAINT);
  const [repaintJobId, setRepaintJobId] = useState<string | null>(null);
  const { job: repaintJob } = useJobStream(repaintJobId);

  /** Whether anything installed can repaint at all. The source's own model is
   *  what the server will reach for, but a clip made by a model that cannot
   *  repaint is still repaintable by one that can, so the question is about
   *  the catalogue rather than about this sound. */
  const canRepaint = Boolean(models?.some((m) => m.task === "gen" && m.supports.repaint));

  // Land on the repainted clip the moment it exists, exactly as the DSP tools
  // navigate to what they produced.
  useEffect(() => {
    if (!repaintJob || repaintJobId === null) return;
    if (repaintJob.status === "done") {
      const created = repaintJob.result?.sounds?.[0];
      setRepaintJobId(null);
      if (created) navigate(`/sounds/${created}`);
    } else if (repaintJob.status === "error" || repaintJob.status === "cancelled") {
      setRepaintJobId(null);
      if (repaintJob.error) toast.error("Repaint failed", { description: repaintJob.error });
    }
  }, [repaintJob, repaintJobId, navigate]);

  loopRef.current = loop;

  /**
   * The peaks the player is created with, held in a ref.
   *
   * The create effect below must not depend on `sound.peaks` *itself*: every
   * refetch of the take (adding a tag, a favourite, a focus refresh) hands back
   * a new array with the same values, and rebuilding the player for that tore
   * down a playing element while the transport kept showing it as playing —
   * the clip went silent and the button said otherwise until it was clicked
   * twice. Keyed on what actually changes the picture instead: the file, the
   * length, and how many peaks there are.
   */
  const peaksRef = useRef(sound.peaks);
  peaksRef.current = sound.peaks;
  const peaksKey = sound.peaks?.length ?? 0;

  const colors = () => {
    const wave = themeWaveColors(120);
    return {
      waveColor: wave.wave,
      progressColor: wave.progress,
      cursorColor: wave.cursor,
    };
  };

  useEffect(() => {
    if (!containerRef.current) return;
    const regions = RegionsPlugin.create();
    const ws = WaveSurfer.create({
      container: containerRef.current,
      height: 120,
      ...colors(),
      cursorWidth: 1,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      normalize: true,
      plugins: [
        regions,
        TimelinePlugin.create({
          height: 16,
          style: { fontSize: "10px", color: cssVar("--muted-foreground", "#888") },
        }),
      ],
    });
    wsRef.current = ws;
    regionsRef.current = regions;
    // The app's level (the dock's slider), set after creation because
    // WaveSurfer takes it as a call rather than an option.
    ws.setVolume(playbackLevel());

    /**
     * Draw from the peaks the take already carries, and let the media element
     * stream the file.
     *
     * Handing wavesurfer a `url` alone makes it download the *whole* file and
     * decode it before it draws anything — a 56 MB take is a second or two of
     * nothing, and a bigger one used to stay blank. Peaks plus a duration take
     * the decode out of the path entirely; the source is still set on the
     * media element, so playback streams instead of waiting for a blob.
     */
    void ws.load(sound.file, [peaksRef.current], sound.duration_s).catch((err: unknown) => {
      // A load that a newer one replaced is not a failure: it happens whenever
      // this effect re-runs with a refetched sound, and the instance that
      // replaced it is already drawing. Only a real error disables the player —
      // reporting the abort painted "音频不可用" over a perfectly good take.
      if (err instanceof DOMException && err.name === "AbortError") return;
      setFailed(true);
    });

    // Drag on empty waveform = new selection. Only one selection at a time,
    // like every editor: a new drag replaces the previous region.
    regions.enableDragSelection({
      color: "color-mix(in oklch, var(--primary) 22%, transparent)",
    });
    regions.on("region-created", (region) => {
      activeRegionRef.current?.remove();
      activeRegionRef.current = region;
      setSelection({ start: region.start, end: region.end });
    });
    regions.on("region-updated", (region) => {
      if (region === activeRegionRef.current) {
        setSelection({ start: region.start, end: region.end });
      }
    });
    // Reaching the end of the selection: loop it or stop, but never run on
    // into the rest of the clip — that's what "preview the selection" means.
    regions.on("region-out", (region) => {
      if (region !== activeRegionRef.current || !ws.isPlaying()) return;
      if (loopRef.current) region.play();
      else {
        ws.pause();
        // A selection preview that stops at its end is a stop, not a pause the
        // store should keep advertising as "playing".
        release(sound.id);
      }
    });

    ws.on("play", () => setIsPlaying(true));
    ws.on("pause", () => setIsPlaying(false));
    ws.on("ready", () => setWaveReady(true));
    ws.on("finish", () => {
      setIsPlaying(false);
      release(sound.id);
    });
    ws.on("timeupdate", (t: number) => {
      setCurrentTime(t);
      // The dock mirrors this while it is the one not playing, so the shared
      // position is where a second player's playhead comes from.
      publishPosition(t);
    });
    // Clicking the wave picks a position. Announce it: the dock's bar is the
    // same timeline, and without this the dock kept playing from its own
    // position while this cursor snapped back to where the dock was.
    ws.on("interaction", (t: number) => {
      publishPosition(t);
      requestSeek(sound.id, t);
    });
    ws.on("error", () => setFailed(true));

    return () => {
      wsRef.current = null;
      regionsRef.current = null;
      activeRegionRef.current = null;
      // The transport must not outlive the player it was showing. A rebuild
      // (or leaving the page) stops the audio without pausing the element that
      // made it, so anything still reading `playingId` would keep offering to
      // pause a clip nobody is playing — and that button, being "already
      // playing", only turned itself off when clicked.
      setIsPlaying(false);
      if (usePlayerStore.getState().owner === playerToken) release(sound.id);
      try {
        ws.destroy();
      } catch {
        /* destroy during an in-flight load */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sound.id, sound.file, sound.duration_s, peaksKey, release, playerToken]);

  /**
   * Swap the coarse picture for the detailed one once it arrives.
   *
   * `setOptions` with peaks and a duration replaces the buffer the renderer
   * draws from, so this repaints without touching the media element — playback
   * and the playhead carry on where they were. Until then the 256 peaks are on
   * screen, which is why nothing here waits.
   */
  useEffect(() => {
    const ws = wsRef.current;
    const peaks = waveform.data?.peaks;
    if (!ws || !peaks?.length) return;
    ws.setOptions({
      peaks: [peaks],
      duration: waveform.data?.duration_s ?? sound.duration_s,
    });
  }, [waveform.data, sound.duration_s]);

  useEffect(() => {
    const ws = wsRef.current;
    if (!ws) return;
    const frame = requestAnimationFrame(() => ws.setOptions(colors()));
    return () => cancelAnimationFrame(frame);
    // The colour theme repaints the wave as well as a light/dark flip does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedTheme, palette]);

  // Another player owns this sound now (the dock, usually): fall silent so
  // the clip is not heard twice, and keep the playhead on the owner's
  // position so the two transports agree about where the music is.
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws) return;
    if (!audible) {
      if (ws.isPlaying()) ws.pause();
      return;
    }
    if (mine) return;
    if (ws.isPlaying()) ws.pause();
    if (Math.abs((ws.getCurrentTime() ?? 0) - sharedPosition) > 0.2) {
      ws.setTime(sharedPosition);
    }
  }, [audible, mine, sharedPosition]);

  // A seek asked for from another timeline — the dock's bar, usually. The
  // player that owns the sound is the one that has to move: when this editor is
  // audible it seeks itself, and when the dock owns the sound the dock has
  // already seeked its own element, so all this does is keep the two agree.
  useEffect(() => {
    const req = seekRequest;
    if (!req || req.id !== sound.id) return;
    const ws = wsRef.current;
    if (!ws) return;
    if (audible && !mine) return;
    ws.setTime(req.t);
    setCurrentTime(req.t);
  }, [seekRequest, sound.id, audible, mine]);

  const toggle = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || failed) return;
    // Audible through someone else (the dock, usually): this button is that
    // transport's mirror, so it stops it rather than starting a second copy.
    if (audible && !mine) {
      release(sound.id);
      return;
    }
    // Otherwise the element is the one who knows. Reading `audible` here made
    // a stale "playing" flag leave the button doing nothing but flipping its
    // own icon: a press has to either start the clip or stop it.
    if (ws.isPlaying()) {
      ws.pause();
      release(sound.id);
      return;
    }
    const region = activeRegionRef.current;
    // A clip that has run to its end has nowhere left to play from: the
    // playhead is on the last sample, so play() ends immediately and the
    // button looks like it did nothing. Pressing play there replays the clip.
    const total = ws.getDuration();
    if (!region && total > 0 && ws.getCurrentTime() >= total - 0.05) ws.setTime(0);
    claim(sound.id, playerToken);
    const start = () => {
      // With a selection, play *it* (from its start), like an editor.
      const p = region ? region.play() : ws.play();
      // A play that never started must not leave the store claiming the clip
      // is playing: that is the flag every other transport reads.
      void Promise.resolve(p).catch(() => {
        release(sound.id);
        setFailed(true);
      });
    };
    const media = ws.getMediaElement();
    if (media) void applySink(media, sinkId).then(start);
    else start();
  }, [audible, mine, claim, release, sound.id, failed, sinkId, playerToken]);

  const clearSelection = () => {
    activeRegionRef.current?.remove();
    activeRegionRef.current = null;
    setSelection(null);
  };

  const selectAll = () => {
    if (!regionsRef.current) return;
    activeRegionRef.current?.remove();
    activeRegionRef.current = regionsRef.current.addRegion({
      start: 0,
      end: sound.duration_s,
      color: "color-mix(in oklch, var(--primary) 22%, transparent)",
    });
    setSelection({ start: 0, end: sound.duration_s });
  };

  /** Send the highlighted range off to be repainted. */
  const startRepaint = () => {
    if (!selection) return;
    const ws = wsRef.current;
    if (ws?.isPlaying()) {
      ws.pause();
      release(sound.id);
    }
    repaint.mutate(
      {
        source_sound_id: sound.id,
        start_s: selection.start,
        end_s: selection.end,
        prompt: repaint0.prompt.trim() || null,
        strength: repaint0.strength,
        mode: repaint0.mode,
      },
      { onSuccess: (ref) => setRepaintJobId(ref.job_id) },
    );
  };

  const repainting = repaintJobId !== null || repaint.isPending;
  const busy = repainting;
  const hasSelection = selection !== null && selection.end - selection.start > 0.005;

  return (
    <div
      className="focus-visible:ring-ring/50 rounded-lg outline-none focus-visible:ring-3"
      tabIndex={0}
      role="group"
      aria-label={`${sound.name} editor — space to play, Escape to clear selection`}
      onKeyDown={(e) => {
        if (e.key === " " || e.code === "Space") {
          e.preventDefault();
          toggle();
        } else if (e.key === "Escape") {
          clearSelection();
        } else if ((e.key === "a" || e.key === "A") && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          selectAll();
        }
      }}
    >
      {/* Waveform + ruler */}
      <div className="relative">
        {/* Drawn from the peaks on the first frame. wavesurfer only paints after
            it has downloaded the whole file, which for a long take is a visible
            pause and, on a failed fetch, nothing at all. */}
        <PeakWave
          peaks={sound.peaks}
          height={120}
          progress={sound.duration_s > 0 ? Math.min(1, currentTime / sound.duration_s) : 0}
          className={cn(
            "pointer-events-none absolute inset-x-0 top-0 transition-opacity",
            waveReady && "opacity-0",
          )}
        />
        <div
          ref={containerRef}
          className={cn("relative w-full cursor-text transition-opacity", failed && "opacity-40")}
          aria-hidden="true"
        />
      </div>      {failed && <p className="text-muted-foreground mt-1 text-xs">Audio unavailable</p>}

      {/* Transport + readout */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          size="icon"
          onClick={toggle}
          disabled={failed}
          aria-label={transportPlaying ? "Pause" : hasSelection ? "Play selection" : "Play"}
          // The theme's colour, not ink: this is the one button on the page
          // that is unambiguously "play the sound", and the waveform beside it
          // is already in that colour. Text flips with the ground so the glyph
          // stays readable whichever end of the theme it is.
          className={cn(
            "rounded-full bg-(--accent-ink) text-(--background) hover:bg-(--accent-ink)/90",
            transportPlaying && "ring-4 ring-(--accent-ink)/20",
          )}
        >
          {transportPlaying ? <PauseIcon /> : <PlayIcon className="ml-0.5" />}
        </Button>
        <Tool
          label={loop ? "Loop selection: on" : "Loop selection"}
          icon={RepeatIcon}
          active={loop}
          onClick={() => setLoop((v) => !v)}
        />
        {/* A readout, not a control. Dragging here belongs to the waveform
            below (that gesture draws a selection), and the dock's timeline is
            the one bar that seeks: two draggable bars for one playhead fight
            each other. Whole seconds, because a tenth counting up flickers. */}
        <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
          {formatClock(shownTime)} / {formatClock(sound.duration_s ?? 0)}
        </span>

        <div className="text-muted-foreground ml-auto flex items-center gap-2 text-xs">
          {hasSelection && selection ? (
            <>
              <span className="tabular-nums">
                Selection {formatDuration(selection.start)} – {formatDuration(selection.end)}
                <span className="text-foreground ml-1.5 font-medium">
                  ({formatDuration(selection.end - selection.start)})
                </span>
              </span>
              <Button variant="ghost" size="icon-sm" aria-label="Clear selection" onClick={clearSelection}>
                <XIcon />
              </Button>
            </>
          ) : (
            <span>Drag on the waveform to select · ⌘A selects all</span>
          )}
        </div>
      </div>

      <Separator className="my-3" />

      {/* Tools */}
      <div className="flex flex-wrap items-center gap-1">
        {/* One door to every DSP effect. It used to be eight buttons, each of
            which wrote its own derived sound — three effects left three rows
            in the take's family. The dialog ticks what you want, runs it as a
            single pass, and lets you hear the result against the original
            before anything is kept. */}
        <Button
          size="sm"
          variant="outline"
          className="h-7 gap-1.5 px-2 text-xs"
          disabled={failed}
          onClick={() => {
            const ws = wsRef.current;
            if (ws?.isPlaying()) {
              ws.pause();
              release(sound.id);
            }
            setProcessOpen(true);
          }}
        >
          <SparklesIcon className="size-3.5" aria-hidden="true" />
          音频处理
        </Button>

        <Separator orientation="vertical" className="mx-1 !h-5" />

        {/* Repaint sits apart from 音频处理 because it is the one tool here that
            is not DSP: it hands the highlighted range back to the model that
            made the clip and asks for that stretch again, keeping everything
            outside it sample-for-sample. A processing pass cannot do that. */}
        {canRepaint && (
          <ParamTool
            label={hasSelection ? "Repaint selection" : "Repaint — select a range first"}
            icon={PaintbrushIcon}
            disabled={busy || !hasSelection}
          >
            <p className="text-muted-foreground text-xs leading-relaxed">
              {selection
                ? `Regenerates ${formatDuration(selection.start)}–${formatDuration(selection.end)} and keeps the rest of the clip untouched.`
                : "Regenerates the highlighted range and keeps the rest of the clip untouched."}
            </p>
            <RepaintControls
              value={repaint0}
              onChange={setRepaint0}
              placeholder={sound.prompt}
              idPrefix="repaint-editor"
            />
            <Button size="sm" className="w-full" disabled={busy || !hasSelection} onClick={startRepaint}>
              Repaint selection
            </Button>
          </ParamTool>
        )}

        {/* Reading a score is analysis, not editing: it writes no new sound,
            so it sits at the end, past a separator, away from the tools that
            change the clip. With a range highlighted it reads that range and
            keeps it as one of the take's section scores (three at most). */}
        {onScore && (
          <>
            <Separator orientation="vertical" className="mx-1 !h-5" />
            <Tool
              label={
                hasSelection
                  ? "From audio to score (selection)"
                  : "From audio to score (whole clip)"
              }
              icon={FileMusicIcon}
              disabled={scoring || failed}
              onClick={() =>
                onScore(
                  hasSelection && selection
                    ? { start_s: selection.start, end_s: selection.end }
                    : null,
                )
              }
            />
          </>
        )}

        {/* Listening is analysis too: it writes nothing, so it sits beside the
            score tool rather than among the edit tools. */}
        {onUnderstand && (
          <>
            <Separator orientation="vertical" className="mx-1 !h-5" />
            <Tool
              label="Understand the audio · MOSS-Music"
              icon={EarIcon}
              disabled={failed}
              // The marked stretch travels with the click: the dialog used to
              // open on 0…30 s and ignore the selection, which for a shorter
              // take meant "the whole thing, every time".
              onClick={() => onUnderstand(hasSelection ? selection : null)}
            />
          </>
        )}

        {(busy || scoring) && (
          <span className="text-muted-foreground ml-auto inline-flex items-center gap-1.5 text-xs">
            <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
            {scoring ? (
              <>
                <span>Reading the score…</span>
                <span className="tabular-nums">{Math.round(scoreProgress * 100)}%</span>
              </>
            ) : repainting ? (
              // The model render is the slow one, so it says how far along it
              // is rather than only that it is happening.
              `Repainting…${repaintJob ? ` ${Math.round(repaintJob.progress * 100)}%` : ""}`
            ) : (
              "Rendering…"
            )}
          </span>
        )}
      </div>

      <SoundProcessDialog
        sound={sound}
        open={processOpen}
        onOpenChange={setProcessOpen}
        selection={hasSelection ? selection : null}
      />
    </div>
  );
}
