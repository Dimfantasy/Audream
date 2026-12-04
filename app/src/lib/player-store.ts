/**
 * One global "who is playing" store. Every waveform player watches `playingId`
 * and pauses itself the moment another sound takes over, so only one sound is
 * ever audible.
 *
 * `sound` is a second, coarser piece of state: the sound bound to the fixed
 * player at the bottom of the app (`NowPlayingBar`). Setting it is how a
 * Library row says "play this and keep it visible while I scroll away" — the
 * bar is a distinct player instance from whatever inline waveform triggered
 * it, so it needs the whole `Sound`, not just an id, to render on its own.
 *
 * `owner` is the third: *which instance* is emitting `playingId`. Sound id
 * alone was not enough — the bottom player and the details panel's waveform
 * can show the same sound, and both read "playingId === my sound" as "I may
 * play", so opening the details of what the dock is already playing started a
 * second copy of it and left the two transports showing opposite states. With
 * an owner, exactly one instance is audible for a sound, and the other one
 * mirrors it (same play/pause icon, same position) instead of racing it.
 */

import { create } from "zustand";
import type { Sound } from "@/lib/api";

/** The bottom player's instance token. Players that are not the dock get a
 *  token of their own (the details panel's editor uses `useId`). */
export const DOCK_OWNER = "dock";

interface PlayerState {
  playingId: string | null;
  /** Which instance is actually emitting `playingId`. Null when silent. */
  owner: string | null;
  /** The sound the fixed bottom player is showing, or null when it's closed. */
  sound: Sound | null;
  /** Claim playback for `id`. Every other player pauses. */
  play: (id: string, owner?: string) => void;
  /** Release playback if `id` currently owns it (omit to always release). */
  stop: (id?: string) => void;
  /** Open (or close, with null) the fixed bottom player on this sound. */
  setSound: (sound: Sound | null) => void;
  /** The list the bottom player steps through with previous / next: the
   *  Library sets it to whatever it is showing. */
  queue: Sound[];
  setQueue: (queue: Sound[]) => void;
  /** Where the audible player is, in seconds: for rows that draw progress,
   *  and for a second player mirroring the one that owns the sound. */
  position: number;
  setPosition: (t: number) => void;
  /** A request for the bottom player to jump to `t` (and play). `n` makes a
   *  repeat request for the same time a new one. `kind: "seek"` moves the
   *  playhead without claiming playback — see `seek()`. */
  seekRequest: { id: string; t: number; n: number; kind: "play" | "seek" } | null;
  /** Open `sound` in the bottom player, playing from `t` seconds. */
  playAt: (sound: Sound, t: number) => void;
  /**
   * Move the playhead of `id` to `t`, wherever it is being played.
   *
   * The dock's bar and the details panel's waveform are two views of one
   * timeline: dragging either has to move the *audio*, not just the handle
   * that was dragged. A seek is not a play — whoever is already audible does
   * the seeking, and nothing starts playing because a bar was dragged.
   */
  seek: (id: string, t: number) => void;
}

export const usePlayerStore = create<PlayerState>((set) => ({
  playingId: null,
  owner: null,
  sound: null,
  play: (id, owner) => set({ playingId: id, owner: owner ?? id }),
  stop: (id) =>
    set((s) =>
      id === undefined || s.playingId === id ? { playingId: null, owner: null } : s,
    ),
  setSound: (sound) => set({ sound }),
  queue: [],
  setQueue: (queue) => set({ queue }),
  position: 0,
  setPosition: (position) => set({ position }),
  seekRequest: null,
  playAt: (sound, t) =>
    set((s) => ({
      sound,
      playingId: sound.id,
      owner: DOCK_OWNER,
      seekRequest: { id: sound.id, t, n: (s.seekRequest?.n ?? 0) + 1, kind: "play" },
    })),
  seek: (id, t) =>
    set((s) => ({
      // The readout that is mirroring the owner comes from here, so the handle
      // under the pointer moves at once, before the audio has finished seeking.
      position: t,
      seekRequest: { id, t, n: (s.seekRequest?.n ?? 0) + 1, kind: "seek" },
    })),
}));
