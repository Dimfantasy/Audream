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
 *
 * ## The contract, in one place
 *
 * Everything below used to be implicit, and each piece of it produced a
 * transport that lied in its own way, so it is written down here:
 *
 * - `playingId` is *what* is audible: a take's id, or another player's own id
 *   (the story timeline, a sample, the studio's audition) for media that is
 *   not a library take. `owner` is *which element* emits it. A take player
 *   claims with the take's id as both, so its mirrors can match on the id.
 * - `playing` is whether that element is **really running**. A claim says
 *   only "this element may be the one"; the owner's own play/pause events set
 *   `playing`. A mirror shows the pause icon only on `playing` — a claim that
 *   never started (a blocked play, the element that got no source) is not
 *   playback, and offering to pause it is a button that does nothing.
 * - `position` + `positionOf` are the audible element's playhead and the take
 *   it was measured on. A position is **never** applied to another take; a
 *   shorter one would land at its end, where playing has nowhere to go. Nor is
 *   it kept for a take that stopped being audible: coming back to a take
 *   starts it from the top, which is what every list player does — a take that
 *   was left half-heard is not "in progress", it is a take you stopped.
 * - `seekRequest` is how another view asks the audible element to move. A seek
 *   is not a play: dragging either timeline must not start anything.
 * - One element at a time. Claiming makes every other player pause (each one's
 *   effect watches `playingId`/`owner`); an element that pauses while it is the
 *   owner **releases** the claim, so a claim never outlives the sound it named
 *   — that is what made pausing from a media key, the OS overlay, or after the
 *   other surface took over leave a dead "playing" behind.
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
  /**
   * Whether the owner's element is *really* running.
   *
   * A claim is not playback: an element that was asked to play and never
   * started — a blocked play, a sink change, a source still loading — leaves
   * the claim behind, and every transport that read "someone is playing this"
   * then offered to pause a clip that was already silent, so the button only
   * flipped its own icon. The owner's own `play` / `pause` events set this,
   * and the mirror players read it: what they show is what is audible.
   */
  playing: boolean;
  setPlaying: (playing: boolean) => void;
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
  /**
   * Which take that position was measured on.
   *
   * A position only means something for the sound it was measured on. Carried
   * onto another take it made a freshly opened editor seek to the previous
   * take's playhead — and when the new take is shorter, that lands at (or past)
   * its end: the playhead jumped to the end, and playing from there ended
   * immediately, so the transport looked broken while the bottom player, which
   * has its own element, still knew where it was.
   */
  positionOf: string | null;
  /** Omit `id` to attribute the position to whatever is currently claimed. */
  setPosition: (t: number, id?: string) => void;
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
  playing: false,
  sound: null,
  setPlaying: (playing) => set({ playing }),
  play: (id, owner) =>
    set((s) => ({
      playingId: id,
      owner: owner ?? id,
      playing: false,
      // Where this take starts: where the *audible* player already is when the
      // claim is for the same take (a second view taking over mid-clip), and
      // the top otherwise. A take that was paused and switched away from is not
      // resumed — see the contract above — and a position measured on another
      // take is never applied to this one.
      position: s.positionOf === id ? s.position : 0,
      positionOf: id,
    })),
  stop: (id) =>
    set((s) => {
      // Only a stop that applies to the audible take releases it; anything else
      // (a player releasing a take it never played) is not a stop.
      if (id !== undefined && s.playingId !== id) return s;
      return { playingId: null, owner: null, playing: false };
    }),
  setSound: (sound) => set({ sound }),
  queue: [],
  setQueue: (queue) => set({ queue }),
  position: 0,
  positionOf: null,
  setPosition: (position, id) =>
    set((s) => ({ position, positionOf: id ?? s.playingId ?? s.positionOf })),
  seekRequest: null,
  playAt: (sound, t) =>
    set((s) => ({
      sound,
      playingId: sound.id,
      owner: DOCK_OWNER,
      playing: false,
      position: t,
      positionOf: sound.id,
      seekRequest: { id: sound.id, t, n: (s.seekRequest?.n ?? 0) + 1, kind: "play" },
    })),
  seek: (id, t) =>
    set((s) => ({
      // The readout that is mirroring the owner comes from here, so the handle
      // under the pointer moves at once, before the audio has finished seeking.
      position: t,
      positionOf: id,
      seekRequest: { id, t, n: (s.seekRequest?.n ?? 0) + 1, kind: "seek" },
    })),
}));
