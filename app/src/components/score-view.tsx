/**
 * A take's ABC score, drawn as a staff and playable.
 *
 * The engine (yue2.cpp) composes in ABC — a text format that is exact and
 * unreadable. Reading it back as notation is the difference between "it says
 * D4A4d4c8d8A4-" and "that is the melody of the verse"; and hearing it before
 * spending two minutes on a render is the difference between choosing a
 * composition and finding out afterwards.
 *
 * Two halves:
 *  - rendering: abcjs, loaded on demand (it is ~1 MB and only this panel
 *    needs it), drawn into a container that re-renders on width changes.
 *  - playing: our own scheduler, not abcjs's synth. abcjs's downloads
 *    General-MIDI soundfonts from a CDN, which is exactly what a machine
 *    behind this one's hosts/proxy setup cannot reach — a preview that fails
 *    only on some machines is worse than a plain tone. The instrument is a
 *    piano sprite that ships with the app (30 notes of Salamander Grand Piano
 *    V3, one sample every three semitones, built by scripts/make-score-piano.mjs);
 *    if it cannot be loaded, the oscillator bank below still plays the tune,
 *    just without an instrument. The note list comes from the same parse the
 *    staff is drawn from, so what you hear is what you see.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckIcon,
  ClipboardCopyIcon,
  PauseIcon,
  PlayIcon,
  ScrollTextIcon,
  SquareArrowOutUpRightIcon,
} from "@/lib/icons";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { formatDuration } from "@/lib/format";
import { useModels } from "@/lib/queries";
import { useSessionStore } from "@/lib/session-store";
import { cn } from "@/lib/utils";

type AbcModule = typeof import("abcjs");
type TuneObject = ReturnType<AbcModule["renderAbc"]>[number];

/**
 * One load per page, shared by every score on it. abcjs is CommonJS, so the
 * namespace module may arrive on `default` depending on the interop; both
 * shapes are accepted rather than betting on one.
 */
let abcPromise: Promise<AbcModule> | null = null;
function loadAbc(): Promise<AbcModule> {
  if (!abcPromise) {
    abcPromise = import("abcjs").then((mod) => {
      const m = mod as unknown as { default?: AbcModule };
      return (m.default ?? (mod as unknown as AbcModule)) as AbcModule;
    });
  }
  return abcPromise;
}

/** One trimmed note in the sprite: where it starts in the buffer, and how
 *  much of it is there. */
interface PianoNote {
  midi: number;
  offset: number;
  dur: number;
}

interface Piano {
  buffer: AudioBuffer;
  notes: PianoNote[];
}

/**
 * The sprite, fetched and decoded once for the whole page — 90 s of mono PCM
 * is 7.6 MB on disk and ~63 MB decoded, which is why the panel holds one copy
 * rather than one per score. `null` means "no instrument here": a stripped
 * build or a browser that will not decode it. That is not an error state —
 * the oscillators cover it.
 */
let pianoPromise: Promise<Piano | null> | null = null;

function loadPiano(): Promise<Piano | null> {
  if (!pianoPromise) {
    pianoPromise = (async () => {
      try {
        const base = import.meta.env.BASE_URL;
        const [wav, map] = await Promise.all([
          fetch(`${base}score-piano/piano-sprite.wav`),
          fetch(`${base}score-piano/piano-sprite.json`),
        ]);
        if (!wav.ok || !map.ok) throw new Error("sprite missing");
        const sprite = (await map.json()) as { sampleRate: number; programs: PianoNote[] };
        // An offline context only to decode: the buffer it returns belongs to
        // no context and plays in any of them.
        const decoder = new OfflineAudioContext(1, 1, sprite.sampleRate || 44100);
        const buffer = await decoder.decodeAudioData(await wav.arrayBuffer());
        return { buffer, notes: sprite.programs };
      } catch {
        return null;
      }
    })();
  }
  return pianoPromise;
}

/** The nearest sampled note. The farthest a score can be from one is a
 *  semitone and a half, which playbackRate carries comfortably. */
function nearestNote(notes: PianoNote[], pitch: number): PianoNote {
  let best = notes[0]!;
  for (const note of notes) {
    if (Math.abs(note.midi - pitch) < Math.abs(best.midi - pitch)) best = note;
  }
  return best;
}

interface ScoreNote {
  /** MIDI pitch. */
  pitch: number;
  /** Seconds from the start of the score. */
  at: number;
  dur: number;
  /** Which voice it came from — the melody is voiced differently from the
   *  accompaniment. */
  voice: number;
  volume: number;
}

interface Parsed {
  notes: ScoreNote[];
  duration: number;
}

/** One abcjs timing event, kept to the four numbers the playhead needs. */
interface CursorEvent {
  ms: number;
  left: number;
  top: number;
  height: number;
  width: number;
}

/**
 * Give every staff system an end the playhead can reach.
 *
 * abcjs positions a bar line by its *first* note, so the last note of a system
 * (usually the longest one — a held whole note) had nothing after it on the
 * same line: the interpolation below refuses to cross into the next system, so
 * the line simply stood still for that note's whole length and then jumped to
 * the left margin. Every line ended on a freeze.
 *
 * The fix is a synthetic event at the right edge of the system, timed at the
 * moment the next system's first note starts. The line then travels the rest of
 * the line while the last note sounds and lands at the far end exactly as the
 * next line begins.
 */
function withSystemEnds(events: CursorEvent[]): CursorEvent[] {
  if (events.length < 2) return events;
  const out = [...events];
  let i = 0;
  while (i < out.length) {
    const top = out[i]!.top;
    let end = i;
    let right = 0;
    let height = 0;
    while (end < out.length && Math.abs(out[end]!.top - top) < 1) {
      right = Math.max(right, out[end]!.left + out[end]!.width);
      height = Math.max(height, out[end]!.height);
      end += 1;
    }
    const next = out[end];
    if (next && right > 0) {
      out.splice(end, 0, { ms: next.ms, left: right, top, height, width: 0 });
      i = end + 1;
    } else {
      i = end;
    }
  }
  return out;
}

/**
 * Turn the flattened note events into seconds.
 *
 * abcjs reports `start`/`duration` in whole notes, and the conversion is the
 * one its own player uses: seconds = millisecondsPerMeasure / 1000, divided
 * by how many whole notes a measure holds (its `meterSize`, `num/den`). Doing
 * it by hand from `Q:1/4=…` is where a 6/8 score comes out six times too long
 * — a beat in 6/8 is a dotted quarter, not a quarter.
 */
function toNotes(tune: TuneObject): Parsed {
  const flat = tune.setUpAudio({});
  const meter = tune.getMeterFraction?.() ?? { num: 4, den: 4 };
  const meterSize = (meter.num || 4) / (meter.den || 4);
  const msPerMeasure = tune.millisecondsPerMeasure?.(flat.tempo) ?? 0;
  let secondPerWhole = msPerMeasure / 1000 / meterSize;
  if (!Number.isFinite(secondPerWhole) || secondPerWhole <= 0) {
    secondPerWhole = (60 * 4) / (flat.tempo || 120);
  }
  const notes: ScoreNote[] = [];
  flat.tracks.forEach((track, voice) => {
    for (const ev of track) {
      if (ev.cmd !== "note" || !ev.duration) continue;
      notes.push({
        pitch: ev.pitch,
        at: ev.start * secondPerWhole,
        dur: ev.duration * secondPerWhole,
        voice,
        volume: ev.volume ?? 90,
      });
    }
  });
  notes.sort((a, b) => a.at - b.at);
  return { notes, duration: flat.totalDuration * secondPerWhole };
}

/** One run of the preview: the clock everything is scheduled against, plus the
 *  voices playing into it. */
interface Audition {
  ctx: AudioContext;
  nodes: AudioScheduledSourceNode[];
  startedAt: number;
  from: number;
  /** The piano samples, or null to fall back to oscillators. */
  piano: Piano | null;
}

/** Length of the fade at the end of a note, so notes do not click. */
const RELEASE_S = 0.06;

/**
 * Master level of the sampled piano. Measured against the approved demo
 * (the same eight bars, peak-normalised to 0.9) and against the library's own
 * takes: at 1.7 a dense passage lands near the -19 LUFS a rendered song sits
 * at, a little under the demo so that a score with chord symbols does not
 * spend its life against the limiter below.
 */
const PIANO_LEVEL = 1.7;

/** A written note is damped this long after it ends — the way a key release
 *  stops a string. Long enough that a legato line still sings. */
const PIANO_RELEASE_S = 0.18;

function scheduleOscillators(aud: Audition, notes: ScoreNote[]) {
  const { ctx, startedAt, from } = aud;
  for (const note of notes) {
    const end = note.at + note.dur;
    if (end <= from) continue;
    // A note already sounding when playback starts begins at the playhead
    // rather than in the past, which is what resuming from the middle means.
    const startAt = startedAt + Math.max(0, note.at - from);
    const stopAt = startedAt + (end - from);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    // Track 0 is the melody (abcjs puts the voices in score order); the rest
    // is accompaniment — including the chord track abcjs derives from the
    // "D"/"G" chord symbols.
    const melody = note.voice === 0;
    osc.type = melody ? "triangle" : "sine";
    osc.frequency.value = 440 * Math.pow(2, (note.pitch - 69) / 12);
    const peak = Math.min(0.14, 0.02 + (note.volume / 127) * 0.12) * (melody ? 1 : 0.62);
    const held = Math.max(0.01, stopAt - startAt - RELEASE_S);
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(peak, startAt + 0.012);
    gain.gain.setValueAtTime(peak, startAt + held);
    gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);
    osc.connect(gain).connect(ctx.destination);
    osc.start(startAt);
    osc.stop(stopAt + 0.02);
    aud.nodes.push(osc);
  }
}

/**
 * The sampled half: each note is one slice of the sprite, pitched by
 * playbackRate and damped when the written note ends. The sample brings its
 * own attack, decay and release, so the only envelope here is the note-off.
 */
function schedulePiano(aud: Audition, notes: ScoreNote[]) {
  const { ctx, startedAt, from, piano } = aud;
  if (!piano) return;
  // Only a safety net: unity gain plus a six-note chord can cross full scale,
  // and clipping in a preview sounds like a bug in the engine.
  const master = ctx.createDynamicsCompressor();
  master.threshold.value = -2;
  master.knee.value = 0;
  master.ratio.value = 20;
  master.attack.value = 0.003;
  master.release.value = 0.15;
  master.connect(ctx.destination);
  for (const note of notes) {
    const end = note.at + note.dur;
    if (end <= from) continue;
    const pick = nearestNote(piano.notes, note.pitch);
    const rate = Math.pow(2, (note.pitch - pick.midi) / 12);
    // Resuming in the middle of a note skips into the sample by the same
    // amount of music the playhead has already passed.
    const skip = Math.max(0, from - note.at);
    const left = Math.min(note.dur - skip, pick.dur / rate - skip);
    // Nothing usable left of a three-second sample.
    if (left <= 0.03) continue;
    const startAt = startedAt + Math.max(0, note.at - from);
    const stopAt = startAt + left;
    const gain = ctx.createGain();
    const melody = note.voice === 0;
    const peak = (note.volume / 127) * (melody ? 1 : 0.62) * PIANO_LEVEL;
    const release = Math.min(PIANO_RELEASE_S, left * 0.4);
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(peak, startAt + 0.004);
    gain.gain.setValueAtTime(peak, stopAt - release);
    gain.gain.linearRampToValueAtTime(0.0001, stopAt);
    const source = ctx.createBufferSource();
    source.buffer = piano.buffer;
    source.playbackRate.value = rate;
    source.connect(gain).connect(master);
    source.start(startAt, pick.offset + skip * rate, left * rate);
    source.stop(stopAt + 0.05);
    aud.nodes.push(source);
  }
}

function schedule(aud: Audition, notes: ScoreNote[], onEnd: () => void) {
  if (aud.piano) schedulePiano(aud, notes);
  else scheduleOscillators(aud, notes);
  const tail = notes.reduce((max, n) => Math.max(max, n.at + n.dur), 0);
  const ms = Math.max(0, (tail - aud.from) * 1000) + 120;
  // Returned so the caller can cancel it: a preview that is paused before its
  // natural end must not have the old "finished" timer fire and reset the
  // readout (or silence a fresh run started in the meantime).
  return window.setTimeout(onEnd, ms);
}

export interface ScoreViewProps {
  /** ABC as the engine wrote it (Sound.score). */
  score: string;
  /** Rendered inside a panel: tighter padding, shorter staff viewport. */
  compact?: boolean;
  /** Preview only: transport and readout, no copy / show-text / use-in-composer
   *  actions. For a surface that already owns those (the score editor). */
  bare?: boolean;
  className?: string;
}

export function ScoreView({ score, compact = false, bare = false, className }: ScoreViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  /** The scrolling paper the staff sits on — its width is what the staff has
   *  to fit, and what the redraw watches. */
  const frameRef = useRef<HTMLDivElement>(null);
  const audRef = useRef<Audition | null>(null);
  const parsedRef = useRef<Parsed | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [source, setSource] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [copied, setCopied] = useState(false);
  const endTimer = useRef<number>(0);
  /** Bumped by every start and every silence, so a start still waiting on the
   *  sprite cannot begin playing after the user has moved on. */
  const startSeq = useRef(0);
  /** Where a paused preview stopped, so resuming continues instead of
   *  restarting a two-minute score from the top. */
  const pausedAt = useRef(0);
  /** The playhead drawn over the staff, and where abcjs says each event sits
   *  (its own coordinates, which the host's `zoom` then scales). */
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const timingsRef = useRef<CursorEvent[]>([]);
  const timeRef = useRef(0);

  /**
   * Put the playhead where `ms` says.
   *
   * abcjs's own animation is driven by its synth's clock; ours is a WebAudio
   * scheduler, so the cursor is positioned from that same clock instead. The
   * x between two events is interpolated the way abcjs's own cursor does it
   * (its `beatCallback` maps elapsed time onto the gap between the two
   * notes' x positions), which is what makes the line travel along a held
   * note rather than jump.
   */
  const paintCursor = useCallback((ms: number) => {
    const cursor = cursorRef.current;
    const timings = timingsRef.current;
    if (!cursor) return;
    if (!timings.length || ms <= 0.01) {
      cursor.style.display = "none";
      return;
    }
    let lo = 0;
    let hi = timings.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (timings[mid]!.ms <= ms) {
        idx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (idx < 0) {
      cursor.style.display = "none";
      return;
    }
    const at = timings[idx]!;
    const next = timings[idx + 1];
    let x = at.left;
    // Only travel between events that share a system. The x of the first note
    // on the next line is far to the left, so interpolating across the break
    // walks the playhead backwards along the finished line before it jumps —
    // it should hold at the last note of the line and arrive at the next one.
    if (next && next.ms > at.ms && Math.abs(next.top - at.top) < 1) {
      const share = Math.min(1, Math.max(0, (ms - at.ms) / (next.ms - at.ms)));
      x = at.left + (next.left - at.left) * share;
    }
    cursor.style.display = "block";
    cursor.style.left = `${x}px`;
    cursor.style.top = `${at.top}px`;
    cursor.style.height = `${at.height}px`;
  }, []);

  // Which model the composer is on decides whether this score can be handed
  // back to it: only a model with a score stage can sing one.
  const modelId = useSessionStore((s) => s.settings.modelId);
  const patchSettings = useSessionStore((s) => s.patchSettings);
  const { data: models } = useModels();
  const model = models?.find((m) => m.id === modelId);
  const canReuse = (model?.engines ?? []).some((e) => e.id === "yue2cpp" && e.available);

  /** Silence the voices, keeping the preview's position. */
  const silence = () => {
    window.clearTimeout(endTimer.current);
    // A start waiting on the sprite must not fire after this: the run it was
    // preparing is the one being cancelled.
    startSeq.current += 1;
    const aud = audRef.current;
    audRef.current = null;
    setPlaying(false);
    if (!aud) return;
    for (const node of aud.nodes) {
      try {
        node.stop();
      } catch {
        /* already stopped */
      }
    }
    void aud.ctx.close().catch(() => {});
  };

  const stop = () => {
    silence();
    pausedAt.current = 0;
    setTime(0);
  };

  // Draw on mount, and again whenever the container changes width (a resized
  // details panel would otherwise keep the staff at the old width).
  useEffect(() => {
    let alive = true;
    let drawnAt = 0;
    const host = hostRef.current;
    const frame = frameRef.current;
    if (!host || !frame) return;
    setState("loading");

    const draw = async (width: number) => {
      const abc = await loadAbc();
      if (!alive) return;
      host.textContent = "";
      host.style.zoom = "1";
      // Lay the staff out wider than the panel and then scale it down: the
      // same number of pixels holds more measures at a smaller size, which is
      // how a lead sheet reads. (abcjs has no "shrink to fit" — its own
      // `scale` option shrinks the drawing inside an unchanged viewport, so
      // the staff ends up clipped.)
      const layout = Math.max(560, Math.round(width * 1.5));
      host.style.width = `${layout}px`;
      try {
        const tunes = abc.renderAbc(host, score, {
          add_classes: true,
          staffwidth: layout,
          paddingtop: compact ? 0 : 4,
          paddingbottom: 0,
          paddingleft: 0,
          paddingright: 0,
          // The staff is black-on-white SVG: ink fixed to the paper, not the
          // theme, so the dark palettes cannot render it invisible.
          foregroundColor: "#141414",
          format: {
            gchordfont: "14px Inter",
            vocalfont: "14px Inter",
            voicefont: "12px Inter",
            partsfont: "12px Inter",
            measurefont: "12px Inter",
            tempofont: "12px Inter",
          },
        });
        const tune = tunes?.[0];
        if (!tune) throw new Error("no tune");
        // Fit what was actually drawn (abcjs overshoots `staffwidth` a
        // little), never upscaling past 1:1.
        const svg = host.querySelector("svg");
        const natural = svg ? svg.getBoundingClientRect().width : layout;
        const zoom = Math.max(0.35, Math.min(1, (width - 6) / Math.max(1, natural)));
        host.style.width = `${natural}px`;
        host.style.zoom = String(zoom);
        const parsed = toNotes(tune);
        parsedRef.current = parsed;
        setDuration(parsed.duration);
        // The playhead: a div inside the zoomed host, so abcjs's own
        // coordinates (from the diagram's origin) need no conversion.
        const cursor = document.createElement("div");
        cursor.className = "abcjs-cursor";
        cursor.style.cssText =
          "position:absolute;left:0;top:0;width:2px;border-radius:2px;" +
          // A fixed magenta rather than a theme colour: the staff is black on
          // white paper in every palette, so the line has to read on paper —
          // the amber accent is barely visible on white at this width.
          "background:#e0218a;opacity:0.85;pointer-events:none;display:none;z-index:1";
        host.style.position = "relative";
        host.appendChild(cursor);
        cursorRef.current = cursor;
        try {
          const timing = new abc.TimingCallbacks(tune, {});
          timingsRef.current = withSystemEnds(
            timing.noteTimings
              .filter(
                (ev) =>
                  ev.type === "event" &&
                  typeof ev.left === "number" &&
                  typeof ev.top === "number",
              )
              .map((ev) => ({
                ms: ev.milliseconds,
                left: ev.left as number,
                top: ev.top as number,
                height: ev.height ?? 0,
                // Not on the type in every abcjs release; a system whose notes
                // carry no width still gets its end from the last note's left.
                width: typeof ev.width === "number" ? (ev.width as number) : 0,
              })),
          );
        } catch {
          timingsRef.current = [];
        }
        paintCursor(timeRef.current * 1000);
        setState("ready");
        drawnAt = width;
      } catch {
        parsedRef.current = null;
        timingsRef.current = [];
        cursorRef.current = null;
        setState("failed");
      }
    };

    void draw(frame.clientWidth);
    const observer = new ResizeObserver(() => {
      const width = frame.clientWidth;
      if (!alive || Math.abs(width - drawnAt) < 24) return;
      void draw(width);
    });
    observer.observe(frame);
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [score, compact, paintCursor]);

  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps -- unmount only

  // Fetch the piano while the score is still being read: by the time Preview
  // is pressed the sprite is decoded and playback starts on the downbeat.
  useEffect(() => {
    void loadPiano();
  }, []);

  // The cursor follows the readout, so there is one answer to "where is the
  // playhead" — whether it came from the scheduler or from a pause.
  useEffect(() => {
    timeRef.current = time;
    paintCursor(time * 1000);
  }, [time, paintCursor]);

  // Move the readout while a preview is running.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const aud = audRef.current;
      if (aud) setTime(Math.min(duration, aud.from + (aud.ctx.currentTime - aud.startedAt)));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, duration]);

  /** Start (or resume) from `from` seconds. */
  const start = (from: number) => {
    const parsed = parsedRef.current;
    if (!parsed || !parsed.notes.length) return;
    const seq = ++startSeq.current;
    // The context is opened inside the click, before the sprite load: a
    // context created after an await may be refused as not user-initiated.
    const ctx = new AudioContext();
    void ctx.resume();
    setPlaying(true);
    setTime(from);
    window.clearTimeout(endTimer.current);
    void loadPiano().then((piano) => {
      if (seq !== startSeq.current) {
        void ctx.close().catch(() => {});
        return;
      }
      const aud: Audition = { ctx, nodes: [], startedAt: ctx.currentTime + 0.06, from, piano };
      audRef.current = aud;
      endTimer.current = schedule(aud, parsed.notes, stop);
    });
  };

  const toggle = () => {
    if (playing) {
      const aud = audRef.current;
      const at = aud ? Math.min(duration, aud.from + (aud.ctx.currentTime - aud.startedAt)) : 0;
      silence();
      pausedAt.current = at;
      setTime(at);
      return;
    }
    const from = pausedAt.current > 0.15 && pausedAt.current < duration - 0.1 ? pausedAt.current : 0;
    start(from);
  };

  const reuse = () => {
    patchSettings({ score, cot: "full" });
    toast.success("The score is in the composer", {
      description: "Change the styles or the lyrics, keep the composition, and render again.",
    });
  };

  const copy = () => {
    const clip = navigator.clipboard;
    if (!clip) {
      toast.error("Could not copy the score");
      return;
    }
    void clip.writeText(score).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => toast.error("Could not copy the score"),
    );
  };

  const pct = duration ? Math.min(100, (time / duration) * 100) : 0;

  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          onClick={toggle}
          disabled={state !== "ready" || !duration}
          aria-label={playing ? "Stop the score preview" : "Play the score"}
        >
          {playing ? <PauseIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
          {playing ? "Pause" : "Preview"}
        </Button>
        <span className="text-muted-foreground font-(family-name:--font-log) text-[11px] tabular-nums">
          {formatDuration(time)} / {formatDuration(duration)}
        </span>

        <div className="ml-auto flex items-center gap-1">
          {!bare && (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={source ? "Hide the score text" : "Show the score as text"}
                aria-pressed={source}
                className={cn(source && "bg-muted")}
                onClick={() => setSource((v) => !v)}
              >
                <ScrollTextIcon />
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label="Copy the score" onClick={copy}>
                {copied ? <CheckIcon /> : <ClipboardCopyIcon />}
              </Button>
              {canReuse && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  aria-label="Use this score in the composer"
                  onClick={reuse}
                >
                  <SquareArrowOutUpRightIcon className="size-3.5" />
                  Use this score
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {/* The finished preview runs down this line; clicking it is not a seek,
          it is just where you are. */}
      <div className="bg-border/70 mt-2 h-0.5 w-full overflow-hidden rounded-full">
        <div className="bg-primary h-full" style={{ width: `${pct}%` }} />
      </div>

      {state === "failed" ? (
        <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
          This score could not be drawn — the text below is exactly what the engine wrote.
        </p>
      ) : (
        <div
          ref={frameRef}
          className={cn(
            // Music on paper: black ink on a white page in every theme, the
            // way a score is meant to be read, rather than staff lines in the
            // page's own muted grey.
            "mt-2 overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg bg-white p-2 text-black ring-1 ring-inset ring-black/15",
            compact ? "max-h-72" : "max-h-[26rem]",
            state === "loading" && "min-h-16",
          )}
          aria-busy={state === "loading"}
        >
          <div ref={hostRef} data-i18n-skip className="abc-score" role="img" aria-label="Score" />
        </div>
      )}

      {(source || state === "failed") && (
        <pre className="bg-muted/50 ring-border mt-2 max-h-56 overflow-auto overscroll-contain rounded-lg p-2 font-mono text-[11px] leading-relaxed whitespace-pre ring-1 ring-inset">
          {score}
        </pre>
      )}
    </div>
  );
}
