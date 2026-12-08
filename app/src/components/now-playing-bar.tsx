/**
 * The app's bottom player, laid out like a music app's: the sound on the
 * left, transport and a timeline in the middle, close on the right. It sits
 * on the shell's ground under the floating panels (see `App.tsx`).
 *
 * It drives a plain `<audio>` element rather than a WaveSurfer instance. The
 * dock is one thin line, not a waveform, and owning the element directly is
 * what makes scrubbing seamless: the drag writes `currentTime` on every
 * pointer move while playback carries on, and the bar is redrawn each frame
 * from the element, not from the 4 Hz `timeupdate`.
 *
 * Opened by a Library row's title or tile (`sound-card.tsx`). The shared
 * `playingId` keeps it and any inline waveform from both being audible:
 * claiming playback here pauses them, and another player claiming it pauses
 * this one.
 */

import { useSidebar } from "@/components/ui/sidebar";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  DownloadIcon,
  ExpandIcon,
  ListEndIcon,
  Maximize2Icon,
  MoreHorizontalIcon,
  PauseIcon,
  PlayIcon,
  Repeat1Icon,
  RepeatIcon,
  SkipBackIcon,
  SkipForwardIcon,
  StarIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "@/lib/icons";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { SoundTileArt } from "@/components/sound-card";
import { useSoundDownload } from "@/components/download-sound";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatClock, formatDuration } from "@/lib/format";
import { useDetailStore } from "@/lib/detail-store";
import { useSettings, useUpdateSound } from "@/lib/queries";
import type { Sound } from "@/lib/api";
import { DOCK_OWNER, usePlayerStore } from "@/lib/player-store";
import { usePlaybackPrefs, LOOP_TITLE } from "@/lib/playback-prefs";
import { applySink, useOutputStore } from "@/lib/audio-output";
import { cn } from "@/lib/utils";

export function NowPlayingBar() {
  const { state: sidebarState } = useSidebar();
  const sound = usePlayerStore((s) => s.sound);
  const setSound = usePlayerStore((s) => s.setSound);
  const queue = usePlayerStore((s) => s.queue);
  const playingId = usePlayerStore((s) => s.playingId);
  const owner = usePlayerStore((s) => s.owner);
  const sharedPlaying = usePlayerStore((s) => s.playing);
  const markPlaying = usePlayerStore((s) => s.setPlaying);
  const sharedPosition = usePlayerStore((s) => s.position);
  const positionOf = usePlayerStore((s) => s.positionOf);
  const claim = usePlayerStore((s) => s.play);
  const release = usePlayerStore((s) => s.stop);
  const sinkId = useOutputStore((s) => s.sinkId);
  const setPosition = usePlayerStore((s) => s.setPosition);
  const announceSeek = usePlayerStore((s) => s.seek);
  const seekRequest = usePlayerStore((s) => s.seekRequest);
  const { autoplay, loop, setAutoplay, cycleLoop } = usePlaybackPrefs();
  const volume = usePlaybackPrefs((s) => s.volume);
  const muted = usePlaybackPrefs((s) => s.muted);
  const setVolume = usePlaybackPrefs((s) => s.setVolume);
  const setMuted = usePlaybackPrefs((s) => s.setMuted);

  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  /** True while the timeline is being dragged: the frame loop must not pull
   *  the playhead back out from under the pointer. */
  const dragging = useRef(false);
  /* What moves with playback — the two timelines and the clock — is written
   * straight to the DOM by the frame loop below instead of living in React
   * state. Sixty state updates a second re-rendered this whole bar (and, via
   * the shared position, the details panel), which left React no idle slice
   * at all. A route change in react-router 7 is a low-priority update: with a
   * page that still had a chunk to fetch or a list to mount, that update never
   * got to commit while sound was playing, so the sidebar looked dead until
   * playback stopped. */
  const clockRef = useRef<HTMLSpanElement>(null);
  const wideFillRef = useRef<HTMLSpanElement>(null);
  const wideKnobRef = useRef<HTMLSpanElement>(null);
  const narrowFillRef = useRef<HTMLSpanElement>(null);
  const narrowKnobRef = useRef<HTMLSpanElement>(null);
  /** The last position the store was told about: the mirror players and the
   *  rows only need it about once a second, not sixty times. */
  const publishedAt = useRef(-1);

  const index = sound ? queue.findIndex((s) => s.id === sound.id) : -1;
  const prev = index > 0 ? queue[index - 1] : null;
  const next = index >= 0 && index < queue.length - 1 ? queue[index + 1] : null;

  // This bar and the details panel's waveform can both be showing the sound
  // that is audible. `audible` is "the clip is playing (anywhere)", `mine` is
  // "this element is the one making it" — the mirror shows the owner's state
  // and position instead of reading as paused at 0:00.
  const audible = sound !== null && playingId === sound.id;
  const mine = audible && owner === DOCK_OWNER;
  // A mirror only claims to be playing when the owner's element really is:
  // `audible` alone says "someone took this clip", which is how a claim that
  // never started left both transports offering to pause a silent clip.
  const transportPlaying = mine ? playing : audible && sharedPlaying;
  /** The other transport's playhead, but only when it belongs to this take. */
  const mirrored = positionOf === sound?.id ? sharedPosition : null;
  const shownTime = audible && !mine ? mirrored ?? time : time;

  const open = useCallback(
    (s: typeof sound) => {
      if (!s) return;
      claim(s.id, DOCK_OWNER);
      setSound(s);
    },
    [claim, setSound],
  );

  // A new sound: load it and start, from the top. A take is not "in progress"
  // after you leave it — coming back to it starts it over, and because the
  // details view mirrors whatever this element is doing, both views open at
  // 0:00 instead of disagreeing about which take's playhead is which.
  useEffect(() => {
    const a = audioRef.current;
    if (!a || !sound) return;
    setTime(0);
    setDuration(sound.duration_s || 0);
    a.src = sound.file;
    claim(sound.id, DOCK_OWNER);
    void applySink(a, sinkId).then(() =>
      a.play().catch(() => {
        setPlaying(false);
        release(sound.id);
      }),
    );
    // sinkId is applied by its own effect below; it must not reload the sound.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sound?.id]);

  useEffect(() => {
    const a = audioRef.current;
    if (a) void applySink(a, sinkId);
  }, [sinkId]);

  // A row's waveform asked to play from a point, or another timeline asked to
  // move the playhead: jump there. `kind: "seek"` is the second case — it must
  // not start playback, because a seek is not a play.
  useEffect(() => {
    const a = audioRef.current;
    if (!a || !sound || !seekRequest || seekRequest.id !== sound.id) return;
    const go = () => {
      // The dock can have moved to another take while this one was still
      // loading; a request is only ever carried out on the take it named.
      if (usePlayerStore.getState().sound?.id !== seekRequest.id) return;
      a.currentTime = seekRequest.t;
      setTime(seekRequest.t);
      setPosition(seekRequest.t, seekRequest.id);
      if (seekRequest.kind === "play") {
        claim(seekRequest.id, DOCK_OWNER);
        void a.play().catch(() => {
          setPlaying(false);
          release(seekRequest.id);
        });
      }
    };
    if (a.readyState >= 1) go();
    else a.addEventListener("loadedmetadata", go, { once: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new request is the trigger
  }, [seekRequest]);

  // Ownership decides who is audible. When this element owns the sound it
  // plays; when the details panel's editor took over (or nothing is playing)
  // it falls silent — so the clip is never heard twice, and this bar's
  // transport mirrors the one that is actually playing.
  useEffect(() => {
    const a = audioRef.current;
    if (!a || !sound) return;
    if (playingId === sound.id && owner === DOCK_OWNER) {
      if (a.paused) {
        void a.play().catch(() => {
          setPlaying(false);
          release(sound.id);
        });
      }
    } else if (!a.paused) {
      a.pause();
    }
  }, [playingId, owner, sound, release]);

  // The output level. Applies on mount and on every change of the slider, and
  // is set on the element rather than in an initial JSX prop so a play started
  // from anywhere gets the level the bar is showing.
  useEffect(() => {
    const a = audioRef.current;
    if (a) a.volume = muted ? 0 : volume;
  }, [volume, muted, sound?.id]);

  // Redraw the clock and bar every frame while playing, so the bar moves
  // smoothly instead of in timeupdate's quarter-second steps.
  //
  // Written to the DOM, not to state: see the note on `clockRef`. The store
  // hears about the position about once a second, which is all a mirror player
  // or a progress strip needs; state (`time`) is only touched when playback
  // starts or stops, where the value has to survive a re-render.
  useEffect(() => {
    const id = sound?.id;
    if (!playing || !id) return;
    let raf = 0;
    const tick = () => {
      const a = audioRef.current;
      // `seekable` is empty until the media is actually loaded. Without this
      // the frame loop would drag the playhead back to 0 on a sound whose file
      // cannot be reached — which is what "the bar will not move" looks like
      // when the cause is really the file, not the bar.
      if (a && !dragging.current && a.seekable.length > 0) {
        const now = a.currentTime;
        const span = a.duration || 0;
        const at = span > 0 ? Math.min(100, (now / span) * 100) : 0;
        if (clockRef.current) clockRef.current.textContent = formatClock(now);
        for (const el of [wideFillRef.current, narrowFillRef.current]) {
          if (el) el.style.width = `${at}%`;
        }
        for (const el of [wideKnobRef.current, narrowKnobRef.current]) {
          if (el) el.style.left = `${at}%`;
        }
        if (now - publishedAt.current >= 1) {
          publishedAt.current = now;
          // Attributed to the take this element is playing, and to *that* take
          // only: this id is a dependency of the loop, so a switch to another
          // sound restarts it. It used to be captured once — the effect did not
          // rerun when only the sound changed — so after next → back the
          // position was still stamped with the take in between: the details
          // view's mirror never matched the take on screen, its clock froze at
          // the pause point, and its transport only stopped whatever else was
          // playing.
          setPosition(now, id);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, sound?.id, setPosition]);

  const toggle = () => {
    const a = audioRef.current;
    if (!a || !sound) return;
    // One transport: while the clip is playing somewhere else — the details
    // panel's waveform, usually — this button is that transport's mirror, so
    // it stops it wherever it is running.
    if (audible && owner !== DOCK_OWNER) {
      release(sound.id);
      return;
    }
    // Its own element decides from here, not the shared flag: a stale "playing"
    // left the button doing nothing but flipping its icon.
    if (!a.paused) {
      a.pause();
      release(sound.id);
      return;
    }
    claim(sound.id, DOCK_OWNER);
    // A clip that has run to its end has no position left to play from; a
    // player that is asked again should replay it rather than sit silent.
    if (a.ended) a.currentTime = 0;
    // A play that never started must not leave the store claiming the clip is
    // playing — every other transport reads that flag.
    void a.play().catch(() => {
      setPlaying(false);
      release(sound.id);
    });
  };

  /* ------------------------------------------------------------ scrubbing */
  /**
   * Where the bar is dragged to. Clamped, written to the element and to the
   * shared position, and announced to whoever else is showing this sound.
   *
   * The announcement is the point: this bar can be dragged while the details
   * panel's waveform is the one actually playing, and before it existed the
   * drag moved this element (paused, silent) while the editor kept playing from
   * its own position — the bar looked stuck. Now the audible player does the
   * seeking, and its position comes back here through the store.
   */
  const seekTo = (t: number) => {
    const a = audioRef.current;
    const total = duration || sound?.duration_s || 0;
    if (!a || !sound || total <= 0) return;
    const clamped = Math.max(0, Math.min(total, t));
    setTime(clamped);
    setPosition(clamped, sound.id);
    announceSeek(sound.id, clamped);
    try {
      a.currentTime = clamped;
    } catch {
      // No metadata yet: the bar still follows the pointer, and the next
      // `timeupdate` puts it back where the element actually is.
    }
  };

  if (!sound) return null;
  // The element's own duration wins once it has metadata; before that the
  // record's `duration_s` is what the bar is drawn from — a fresh install has
  // sounds whose media has not been loaded yet, and a zero here is what makes
  // a timeline feel dead.
  const total = duration || sound.duration_s || 0;
  const pct = total ? Math.min(100, (shownTime / total) * 100) : 0;

  return (
    <div
      role="region"
      aria-label="Now playing"
      className={cn(
        "bg-sidebar expanded:bg-transparent fixed right-0 left-(--rail-w,0px) bottom-(--tabbar-h,0px) z-40 grid h-(--dock-h,80px) grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-4 expanded:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] expanded:pr-2",
        // Its edges line up with the panels above: left with the first
        // panel (just past the sidebar), right with their 8px margin.
        sidebarState === "collapsed" ? "expanded:pl-[calc(var(--sidebar-width-icon)+1rem)]" : "expanded:pl-(--sidebar-width)",
      )}
    >
      <audio
        ref={audioRef}
        preload="auto"
        // "one" is the element's own loop, so `ended` never fires for it.
        loop={loop === "one"}
        onPlay={() => {
          publishedAt.current = -1;
          setPlaying(true);
          if (usePlayerStore.getState().owner === DOCK_OWNER) markPlaying(true);
        }}
        onPause={(e) => {
          // The frame loop is gone from here on, so hand React the position it
          // stopped at — the clock must not freeze a second short. Only the
          // owner publishes: when the details panel took the transport over,
          // the shared position is *its* answer to give.
          const at = e.currentTarget.currentTime;
          publishedAt.current = -1;
          setTime(at);
          setPlaying(false);
          const state = usePlayerStore.getState();
          // While this element is still the one that owns the take, a pause
          // means the clip stopped: say so, publish where it stopped — against
          // this take — and drop the claim. A pause caused by another player
          // taking the transport over gets none of this; that position is
          // theirs, and their element is the one now running.
          //
          // `playing` is cleared here explicitly, not only through the release:
          // a release that does not apply (the claim has already moved to
          // another take) would otherwise leave "something is playing" standing
          // while this element sits paused.
          if (state.owner === DOCK_OWNER) {
            markPlaying(false);
            setPosition(at, sound.id);
            release(sound.id);
          }
        }}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || sound.duration_s || 0)}
        onEnded={() => {
          setPlaying(false);
          // The clip is over: it is not a take that was paused somewhere, so
          // the next time it is opened it starts at the top. That is the same
          // thing `claim` does for any take that stopped being audible.
          release(sound.id);
          // The queue decides: `all` wraps to the first sound, and either loop
          // mode continues on its own — Autoplay is what "off" still needs.
          if (loop === "all") {
            const nextUp = next ?? (queue.length > 1 ? queue[0] : null);
            if (nextUp && nextUp.id !== sound.id) open(nextUp);
            return;
          }
          if (autoplay && next) open(next);
        }}
      />

      {/* Narrow windows have no room for the centre column; the timeline runs
          along the dock's top edge instead, with a taller hit area than it
          looks. */}
      <Timeline
        className="absolute inset-x-0 -top-2 h-4 expanded:hidden"
        pct={pct}
        shown={shownTime}
        total={total}
        dragging={dragging}
        onSeek={seekTo}
        fillRef={narrowFillRef}
        knobRef={narrowKnobRef}
      />

      {/* The sound */}
      <div className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden="true"
          className="bg-muted text-foreground/55 ring-border flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-sm ring-1 ring-inset"
        >
          <SoundTileArt sound={sound} />
        </span>
        <div className="min-w-0">
          <p
            data-i18n-skip
            className="truncate text-sm font-medium"
            title={sound.prompt || sound.name}
          >
            {sound.name}
          </p>
          <p className="readout text-muted-foreground truncate">
            {sound.seed != null ? `No. ${sound.seed} · ` : ""}
            {formatDuration(sound.duration_s)}
          </p>
        </div>
        <PlayerMenu sound={sound} />
      </div>

      {/* Transport and timeline */}
      <div className="flex min-w-0 flex-col items-center gap-1.5 max-expanded:order-last max-expanded:hidden">
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Autoplay the next sound"
            aria-pressed={autoplay}
            title={autoplay ? "Autoplay is on: the next sound plays when this one ends" : "Autoplay is off"}
            className={cn(autoplay ? "text-foreground bg-accent" : "text-muted-foreground")}
            onClick={() => setAutoplay(!autoplay)}
          >
            <ListEndIcon />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Previous" disabled={!prev} onClick={() => open(prev)}>
            <SkipBackIcon />
          </Button>
          <Button
            size="icon"
            className="relative rounded-full"
            aria-label={transportPlaying ? "Pause" : "Play"}
            onClick={toggle}
          >
            {transportPlaying ? <PauseIcon /> : <PlayIcon />}
            {transportPlaying && (
              <span aria-hidden="true" className="bg-signal ring-sidebar absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2" />
            )}
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Next" disabled={!next} onClick={() => open(next)}>
            <SkipForwardIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={
              loop === "off" ? "Loop off" : loop === "all" ? "Looping the list" : "Looping this sound"
            }
            aria-pressed={loop !== "off"}
            title={LOOP_TITLE[loop]}
            className={cn(loop !== "off" ? "text-foreground bg-accent" : "text-muted-foreground")}
            onClick={() => cycleLoop()}
          >
            {loop === "one" ? <Repeat1Icon /> : <RepeatIcon />}
          </Button>
          {/* Level, after the transport and set apart from it: it is the one
              control here that is not about *which* sound and *where*, so a
              gap wide enough to read as a new group keeps it from looking like
              another transport button. The number is shared with every player
              in the app (see `playback-prefs`); dragging it off zero un-mutes,
              which is what a hand on a volume slider means. */}
          <span aria-hidden="true" className="bg-border mx-2 h-5 w-px" />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={muted ? "Unmute" : "Mute"}
            aria-pressed={muted}
            title={muted ? "Muted — click to restore the level" : "Mute"}
            className={cn(muted ? "text-muted-foreground" : "text-foreground")}
            onClick={() => setMuted(!muted)}
          >
            {muted || volume === 0 ? <VolumeXIcon /> : <Volume2Icon />}
          </Button>
          <Slider
            aria-label="Volume"
            thumbLabel="Volume"
            className="w-20 shrink-0"
            min={0}
            max={100}
            step={1}
            value={[Math.round((muted ? 0 : volume) * 100)]}
            onValueChange={([next]) => {
              setVolume(next / 100);
              if (muted && next > 0) setMuted(false);
            }}
            title={`Volume ${Math.round((muted ? 0 : volume) * 100)}%`}
          />
        </div>
        <div className="flex w-full items-center gap-2">
          <span ref={clockRef} className="readout text-muted-foreground w-10 text-right tabular-nums">{formatClock(shownTime)}</span>
          <Timeline
            className="relative h-4 flex-1"
            pct={pct}
            shown={shownTime}
            total={total}
            dragging={dragging}
            onSeek={seekTo}
            fillRef={wideFillRef}
            knobRef={wideKnobRef}
          />
          <span className="readout text-muted-foreground w-10 tabular-nums">{formatClock(total)}</span>
        </div>
      </div>

      {/* Close; on narrow windows the play button and the mute live here
          instead — the centre column is hidden at those widths, and a player
          with no level control at all is worse than a crowded corner. */}
      <div className="flex items-center justify-end gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={muted ? "Unmute" : "Mute"}
          aria-pressed={muted}
          title={muted ? "Muted — click to restore the level" : "Mute"}
          className={cn("expanded:hidden", muted ? "text-muted-foreground" : "text-foreground")}
          onClick={() => setMuted(!muted)}
        >
          {muted || volume === 0 ? <VolumeXIcon /> : <Volume2Icon />}
        </Button>
        <Button size="icon-sm" className="rounded-full expanded:hidden" aria-label={transportPlaying ? "Pause" : "Play"} onClick={toggle}>
          {transportPlaying ? <PauseIcon /> : <PlayIcon />}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Close player"
          onClick={() => {
            audioRef.current?.pause();
            release(sound.id);
            setSound(null);
          }}
        >
          <XIcon />
        </Button>
      </div>
    </div>
  );
}

/**
 * The dock's timeline — the bar you click to jump and drag to scrub.
 *
 * The drag listens on `window` rather than using pointer capture. Capture is
 * a single call that can throw: a build that refuses it for an element that is
 * not the pointer's own hit target turns the whole `pointerdown` into a no-op,
 * which reads as "the bar will not drag on this machine" while the identical
 * build drags fine on another. Window listeners cannot fail that way, and they
 * keep the drag alive when the pointer leaves the thin bar.
 */
function Timeline({
  className,
  pct,
  shown,
  total,
  dragging,
  onSeek,
  fillRef,
  knobRef,
}: {
  className?: string;
  pct: number;
  shown: number;
  total: number;
  dragging: { current: boolean };
  onSeek: (t: number) => void;
  /** The played part and the playhead, for the dock's frame loop to move
   *  without a re-render. `pct` is the value they are drawn at until then. */
  fillRef?: RefObject<HTMLSpanElement | null>;
  knobRef?: RefObject<HTMLSpanElement | null>;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  /** Set once a pointer event has arrived: the mouse fallback below is only
   *  for a renderer that never sends pointer events at all. */
  const sawPointer = useRef(false);
  /** Takes the active drag's window listeners back off, or null. */
  const detach = useRef<null | (() => void)>(null);

  const seekAt = (clientX: number) => {
    const el = trackRef.current;
    if (!el || total <= 0) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0) return;
    onSeek(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * total);
  };

  const endDrag = () => {
    detach.current?.();
    detach.current = null;
    dragging.current = false;
  };

  /** Follow the pointer from anywhere on the page until it is released. */
  const follow = (clientX: number, eventName: "pointermove" | "mousemove") => {
    detach.current?.();
    const move = (event: Event) => {
      const { clientX: x } = event as MouseEvent;
      seekAt(x);
    };
    const up = () => endDrag();
    window.addEventListener(eventName, move, true);
    window.addEventListener(eventName === "pointermove" ? "pointerup" : "mouseup", up, true);
    window.addEventListener(eventName === "pointermove" ? "pointercancel" : "blur", up, true);
    detach.current = () => {
      window.removeEventListener(eventName, move, true);
      window.removeEventListener(eventName === "pointermove" ? "pointerup" : "mouseup", up, true);
      window.removeEventListener(eventName === "pointermove" ? "pointercancel" : "blur", up, true);
    };
    seekAt(clientX);
  };

  // A drag interrupted by the dock disappearing must not leave the frame loop
  // thinking the pointer still owns the playhead.
  useEffect(() => () => endDrag(), []);

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label="Position"
      aria-valuemin={0}
      aria-valuemax={Math.round(total)}
      aria-valuenow={Math.round(Math.min(shown, total))}
      aria-valuetext={`${formatClock(shown)} of ${formatClock(total)}`}
      className={cn(
        "group/scrub focus-visible:ring-ring/50 flex cursor-pointer touch-none items-center rounded outline-none focus-visible:ring-2",
        className,
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        sawPointer.current = true;
        dragging.current = true;
        follow(event.clientX, "pointermove");
      }}
      onMouseDown={(event) => {
        if (sawPointer.current || event.button !== 0) return;
        dragging.current = true;
        follow(event.clientX, "mousemove");
      }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 15 : 5;
        if (event.key === "ArrowRight") onSeek(Math.min(total, shown + step));
        else if (event.key === "ArrowLeft") onSeek(Math.max(0, shown - step));
        else if (event.key === "Home") onSeek(0);
        else return;
        event.preventDefault();
      }}
    >
      <span className="bg-border relative h-1 w-full overflow-hidden rounded-full group-hover/scrub:h-1.5">
        {/* The played part in the theme's colour, the same colour the
            waveform and the play button use. */}
        <span
          ref={fillRef}
          className="absolute inset-y-0 left-0"
          style={{ width: `${pct}%`, background: "var(--accent-ink)" }}
        />
      </span>
      {/* The playhead: the beak, the one yellow on screen. */}
      <span
        ref={knobRef}
        aria-hidden="true"
        className="bg-signal absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform group-hover/scrub:scale-100 scale-75"
        style={{ left: `${pct}%` }}
      />
    </div>
  );
}

/**
 * The playing sound's menu, beside its title in the player: what you most
 * often want to do with what you are hearing, without finding its row.
 */
function PlayerMenu({ sound }: { sound: Sound }) {
  const openDetails = useDetailStore((s) => s.open);
  const setSound = usePlayerStore((s) => s.setSound);
  const update = useUpdateSound();
  const { data: settings } = useSettings();
  const download = useSoundDownload({ sound, format: settings?.output_format });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`More actions for ${sound.name}`}>
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-48">
        <DropdownMenuItem onClick={() => openDetails(sound)}>
          <Maximize2Icon />
          Details
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to={`/sounds/${sound.id}`}>
            <ExpandIcon />
            Open full page
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() =>
            update.mutate(
              { id: sound.id, patch: { favorite: !sound.favorite } },
              { onSuccess: () => setSound({ ...sound, favorite: !sound.favorite }) },
            )
          }
        >
          <StarIcon className={sound.favorite ? "fill-current" : ""} />
          {sound.favorite ? "Unfavourite" : "Favourite"}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={download.start}>
          <DownloadIcon />
          Download
        </DropdownMenuItem>
      </DropdownMenuContent>
      {download.dialog}
    </DropdownMenu>
  );
}
