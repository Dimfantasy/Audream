/**
 * How the bottom player behaves when a sound ends.
 *
 * Two independent things, because they answer different questions:
 *
 * - `autoplay`: go on to the next sound in the list when one ends.
 * - `loop`: what "the end of the list" means. `off` stops there, `all` wraps
 *   round to the first sound, `one` plays the same sound again.
 *
 * They used to be two booleans, and `repeat` won over `autoplay` — so the loop
 * button could only ever mean "this one sound, forever", and turning it on
 * quietly cancelled the playlist. A three-state loop is what the button on
 * every music player actually is: off → queue → one.
 *
 * `volume` / `muted` live here too rather than in a player of their own: the
 * app has several players (the dock, a row's waveform, the details panel), and
 * a volume that only turned one of them down would read as a broken slider.
 *
 * Remembered in this browser.
 */

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type LoopMode = "off" | "all" | "one";

interface PlaybackPrefs {
  autoplay: boolean;
  loop: LoopMode;
  setAutoplay: (on: boolean) => void;
  /** The dock's loop button: off → all → one → off. */
  cycleLoop: () => void;
  /** Output level, 0..1, for every player in the app. The dock's slider is
   *  where it is set; the rows and the details panel follow it. Separate from
   *  `muted` so muting is a toggle that remembers the level it goes back to. */
  volume: number;
  muted: boolean;
  setVolume: (level: number) => void;
  setMuted: (on: boolean) => void;
}

const NEXT_LOOP: Record<LoopMode, LoopMode> = { off: "all", all: "one", one: "off" };

export const LOOP_TITLE: Record<LoopMode, string> = {
  off: "Loop is off: playback stops at the end of the list",
  all: "Looping the list: the next sound plays, and the last wraps to the first",
  one: "Looping this sound: it repeats instead of moving on",
};

export const usePlaybackPrefs = create<PlaybackPrefs>()(
  persist(
    (set) => ({
      autoplay: false,
      loop: "off",
      setAutoplay: (autoplay) => set({ autoplay }),
      cycleLoop: () => set((state) => ({ loop: NEXT_LOOP[state.loop] })),
      volume: 1,
      muted: false,
      // Clamped here rather than at the call sites: a slider, a keyboard step
      // and a stored value from an older build all land on the same number.
      setVolume: (level) =>
        set({ volume: Math.min(1, Math.max(0, Number.isFinite(level) ? level : 1)) }),
      setMuted: (muted) => set({ muted }),
    }),
    {
      name: "audream.playback",
      // v2 replaced `repeat: boolean` with `loop: "off" | "all" | "one"`.
      version: 2,
      migrate: (persisted, version) => {
        const old = (persisted ?? {}) as { autoplay?: boolean; repeat?: boolean; loop?: LoopMode };
        if (version < 2) {
          return {
            autoplay: Boolean(old.autoplay),
            loop: old.repeat ? "one" : "off",
          } as PlaybackPrefs;
        }
        return {
          autoplay: Boolean(old.autoplay),
          loop: old.loop === "all" || old.loop === "one" ? old.loop : "off",
        } as PlaybackPrefs;
      },
      // localStorage can be missing or throw (private windows, blocked storage).
      storage: createJSONStorage(() => {
        try {
          return window.localStorage;
        } catch {
          return {
            getItem: () => null,
            setItem: () => {},
            removeItem: () => {},
          };
        }
      }),
      partialize: (s) => ({
        autoplay: s.autoplay,
        loop: s.loop,
        volume: s.volume,
        muted: s.muted,
      }),
    },
  ),
);

/**
 * The level to set on a player right now, mute folded in.
 *
 * For the places that create their player inside an effect — a WaveSurfer
 * instance or a bare `<audio>` — where a hook value would be one render stale
 * by the time the element exists. Components that already subscribe to the
 * store use `volume`/`muted` directly and let this function be their settler.
 */
export function playbackLevel(): number {
  const { volume, muted } = usePlaybackPrefs.getState();
  return muted ? 0 : volume;
}
