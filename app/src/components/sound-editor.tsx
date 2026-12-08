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
  /** Where a running selection preview has to stop; null for plain playback. */
  const previewEndRef = useRef<number | null>(null);
  /** The `seekRequest.n` this editor has already carried out. */
  const handledSeekRef = useRef(0);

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
  const sharedPlaying = usePlayerStore((s) => s.playing);
  const markPlaying = usePlayerStore((s) => s.setPlaying);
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
  const positionOf = usePlayerStore((s) => s.positionOf);
  const publishPosition = usePlayerStore((s) => s.setPosition);
  const seekRequest = usePlayerStore((s) => s.seekRequest);
  const requestSeek = usePlayerStore((s) => s.seek);
  const audible = playingId === sound.id;
  const mine = audible && owner === playerToken;
  /** What the transport shows: this editor's own state when it is the one
   *  playing, and — when another player owns the sound — only if that player's
   *  element is really running. A claim that never started is not playback. */
  const transportPlaying = mine ? isPlaying : audible && sharedPlaying;
  /** The shared playhead, but only when it was measured on this take: a
   *  position carried over from another one is not this clip's. */
  const mirrored = positionOf === sound.id ? sharedPosition : null;
  const shownTime = mine ? currentTime : mirrored ?? currentTime;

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
   * The peaks the player is built with: the take's own row carries 256, the
   * detail read carries 2048 and usually arrives a moment later.
   *
   * The player is deliberately **not** rebuilt or re-configured for the finer
   * set. `setOptions({ peaks, duration })` on a player whose media is still
   * loading aborts that load in this WaveSurfer, and the abort leaves the
   * element with no source at all — a zombie transport: its button flipped to
   * "pause", nothing was audible, and only the bottom player (which owns a
   * separate element and its own source) could actually play the take. Since a
   * refetch hands back a new array with the same values, depending on
   * `sound.peaks` itself also rebuilt the player on every tag save.
   */
  const peaksRef = useRef<number[] | undefined>(waveform.data?.peaks ?? sound.peaks);
  peaksRef.current = waveform.data?.peaks ?? sound.peaks;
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
    const peaks = peaksRef.current ?? sound.peaks;
    void ws
      .load(sound.file, [peaks], sound.duration_s)
      .catch((err: unknown) => {
        // A load that a newer one replaced is not a failure: it happens
        // whenever this effect re-runs with a refetched sound, and the instance
        // that replaced it is already drawing. Only a real error disables the
        // player — reporting the abort painted "音频不可用" over a good take.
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
    // The end of a preview that is running: set when playback was started on
    // the selection, null for ordinary playback. The stopping itself lives in
    // the `timeupdate` handler below — WaveSurfer's own `region-out` tracks the
    // renderer's playhead, which knows nothing about a seek made from
    // elsewhere, so a selection drawn ahead of the playhead never fired it.
    ws.on("play", () => {
      setIsPlaying(true);
      if (usePlayerStore.getState().owner === playerToken) markPlaying(true);
    });
    ws.on("pause", () => {
      setIsPlaying(false);
      previewEndRef.current = null;
      // Paused by anything at all — this transport, a media key, the source
      // going away — so the claim must not outlive the sound it named.
      if (usePlayerStore.getState().owner === playerToken) {
        markPlaying(false);
        release(sound.id);
      }
    });
    ws.on("ready", () => setWaveReady(true));
    ws.on("finish", () => {
      // Walked off the end: this element is no longer playing, so the claim it
      // holds is gone with it. The take is not "in progress" — reopening it
      // starts at the top, like any other take.
      setIsPlaying(false);
      release(sound.id);
    });
    // WaveSurfer emits `timeupdate` on every animation frame while it plays, so
    // this runs about sixty times a second. The clock below only ever shows
    // whole seconds, and a store write is a re-render of every view that
    // mirrors it — the dock included — so both are throttled here. The playhead
    // itself is drawn by WaveSurfer frame by frame and is not affected.
    //
    // What must *not* happen is publishing a position for a take this element is
    // not the one playing: a mirror's element sits wherever it was last left,
    // and echoing that time into the shared position makes every other view jump
    // to it — the "it remembers where I was" jump. Only the audible owner
    // publishes; a view that is mirroring derives its playhead, never feeds it.
    let lastPublish = 0;
    ws.on("timeupdate", (t: number) => {
      setCurrentTime((prev) => (Math.floor(prev) === Math.floor(t) ? prev : t));
      if (
        usePlayerStore.getState().owner === playerToken &&
        performance.now() - lastPublish > 200
      ) {
        lastPublish = performance.now();
        publishPosition(t, sound.id);
      }
      // A selection preview stops at the selection's end, wherever the playhead
      // started, and never runs on into the rest of the clip.
      const end = previewEndRef.current;
      if (end === null || !ws.isPlaying() || t < end - 0.03) return;
      const region = activeRegionRef.current;
      if (loopRef.current && region && region.end - region.start > 0.05) {
        // Back to the start; `setTime` emits `timeupdate` synchronously, and
        // the emitted time is below `end`, so this cannot re-enter.
        ws.setTime(region.start);
        return;
      }
      // Clear the target *before* seeking: `setTime(end)` emits `timeupdate`
      // with `t === end`, which would run this branch again, seek again, and
      // recurse until the stack gives out.
      previewEndRef.current = null;
      ws.setTime(end);
      ws.pause();
      release(sound.id);
    });
    // Clicking the wave picks a position. Announce it: the dock's bar is the
    // same timeline, and without this the dock kept playing from its own
    // position while this cursor snapped back to where the dock was.
    ws.on("interaction", (t: number) => {
      publishPosition(t, sound.id);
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
  }, [sound.id, sound.file, sound.duration_s, peaksKey, release, playerToken, markPlaying]);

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
    // Only a position measured on *this* take: mirroring another one's
    // playhead is what parked a freshly opened editor at the end of a shorter
    // clip, where playing has nowhere left to go. And never at the very end —
    // a playhead parked on the last sample reads as "the clip is over" and its
    // play button does nothing, which is not what a mirror should cause.
    if (mirrored === null) return;
    const total = ws.getDuration();
    const target = total > 0 ? Math.min(mirrored, Math.max(0, total - 0.05)) : mirrored;
    if (Math.abs((ws.getCurrentTime() ?? 0) - target) > 0.2) {
      ws.setTime(target);
    }
  }, [audible, mine, mirrored]);

  // A seek asked for from another timeline — the dock's bar, usually. The
  // player that owns the sound is the one that has to move: when this editor is
  // audible it seeks itself, and when the dock owns the sound the dock has
  // already seeked its own element, so all this does is keep the two agree.
  //
  // Each request is applied **once**, and it is consumed the moment it arrives —
  // even by a view that will not carry it out. Leaving it marked "not handled"
  // because another player owned the take is what made an old position come
  // back: the effect re-runs as soon as this transport stops mirroring (pausing
  // is enough), finds the request still unhandled, and jumps the playhead to
  // where the waveform had been clicked minutes earlier — and pressing play
  // then dragged the audio to that spot. That is the "history" the panel seemed
  // to remember.
  useEffect(() => {
    const req = seekRequest;
    if (!req || req.id !== sound.id) return;
    if (handledSeekRef.current === req.n) return;
    handledSeekRef.current = req.n;
    // Another player carried it out; this view only mirrors.
    if (audible && !mine) return;
    const ws = wsRef.current;
    if (!ws) return;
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
    const total = ws.getDuration();
    claim(sound.id, playerToken);
    const media = ws.getMediaElement();
    // The sink is applied *alongside* the play, not before it: awaiting
    // `setSinkId` put the play off the click's own turn, and on this webview
    // that delay ran to well over a second — long enough to look like the
    // button had done nothing, which is when people press it again.
    if (media) void applySink(media, sinkId);
    // Where playback starts: the selection's own start when there is one —
    // wherever the playhead happens to sit — otherwise the playhead, unless it
    // is parked on the last sample (a clip that has run to its end has nowhere
    // left to play from, and pressing play there replays it from the top).
    //
    // This is an explicit seek, not WaveSurfer's `region.play()`: that starts
    // from the current playhead whenever it is inside the region, so "play the
    // selection" resumed from where the selection was drawn, and a selection
    // drawn *behind* the playhead did nothing at all.
    const hasRegion = Boolean(region && region.end - region.start > 0.05);
    const start = hasRegion
      ? (region as Region).start
      : total > 0 && ws.getCurrentTime() >= total - 0.05
        ? 0
        : ws.getCurrentTime();
    previewEndRef.current = hasRegion ? (region as Region).end : null;
    ws.setTime(start);
    // WaveSurfer can park a seek as "pending" instead of moving the element;
    // when the play below starts from the element, that would start at the old
    // spot. The element is the authority, so make it match.
    if (media && Math.abs(media.currentTime - start) > 0.05) media.currentTime = start;
    // Played through the element itself. WaveSurfer watches its element for
    // play/pause and drives its own cursor from it, so this is the same play —
    // but the element's promise is the only one that says *why* a play did not
    // start: WaveSurfer swallows an `AbortError`, and a swallowed abort is a
    // button that flips its icon while nothing plays.
    const p = media ? media.play() : ws.play();
    // A play that never started must not leave the store claiming the clip is
    // playing: that is the flag every other transport reads.
    void Promise.resolve(p).catch((error: unknown) => {
      release(sound.id);
      // A play the browser refused or interrupted is not a broken clip — a
      // gesture may be required, and the next press can be allowed — so the
      // transport stays usable instead of reporting the take as unavailable.
      const name = error instanceof DOMException ? error.name : "";
      if (name !== "NotAllowedError" && name !== "AbortError") {
        setFailed(true);
      }
    });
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
