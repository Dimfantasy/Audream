/**
 * The reference video, as a panel.
 *
 * It used to be a window pinned to the viewport, which is right for a monitor
 * and wrong for a canvas: pan the board and the picture stayed where it was,
 * an object floating over the workspace rather than on it. As a panel it is
 * the same kind of thing as the script and the timeline — it goes where the
 * layout puts it, it pans and zooms with the canvas, and its card resizes like
 * any other.
 *
 * What it still does on its own is follow the transport: press play and the
 * film plays, scrub and it jumps. It is a second consumer of the same clock the
 * audio uses (`lib/transport-store`), never a second source of truth.
 *
 * Silent: the film's own audio was lifted out onto track 0 at import (see
 * `lib/story-video`), so the picture never plays a second copy of a sound the
 * timeline is already mixing.
 */

import { useEffect, useRef } from "react";

import { formatDuration } from "@/lib/format";
import { storyVideoUrl } from "@/lib/story-video";
import { useTransportStore } from "@/lib/transport-store";
import type { StoryVideo } from "@/lib/api";

/** How far the picture may be from the sound before it is pulled back. Wide
 *  enough that the correction itself cannot be seen, narrow enough that a
 *  dropped frame or a stall does not leave the film a second behind. */
const DRIFT_TOLERANCE_S = 0.22;

export interface StoryVideoPaneProps {
  storyId: string;
  video: StoryVideo;
  /** Whether the story transport is running — the page owns that flag. */
  playing: boolean;
}

export function StoryVideoPane({ storyId, video, playing }: StoryVideoPaneProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timeRef = useRef<HTMLSpanElement | null>(null);

  const spanS = Math.max(0, video.out_s - video.in_s);

  // Read through refs inside the subscription: the store fires sixty times a
  // second, and re-subscribing on every render would make that churn.
  const playingRef = useRef(playing);
  playingRef.current = playing;

  /**
   * Put the picture where the sound is.
   *
   * Before the band the video is not playing at all; after it, it holds its
   * last frame rather than rolling on past the arrangement. Inside it, the
   * source second is the band's own arithmetic — the same one the strip draws
   * with, so a click on the strip lands on the frame under the pointer.
   */
  const sync = (at: number): void => {
    const el = videoRef.current;
    if (!el) return;
    const inside = at >= video.start_s && at <= video.start_s + spanS;
    const source = video.in_s + Math.min(spanS, Math.max(0, at - video.start_s));
    if (timeRef.current) {
      timeRef.current.textContent = formatDuration(Math.max(0, at - video.start_s));
    }
    if (!inside || !playingRef.current) {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - source) > 0.08) el.currentTime = source;
      return;
    }
    if (el.paused) {
      el.currentTime = source;
      void el.play().catch(() => {
        /* the story's own play button was the gesture; if this still refuses,
           the worst case is a still frame, not a broken transport */
      });
      return;
    }
    if (Math.abs(el.currentTime - source) > DRIFT_TOLERANCE_S) el.currentTime = source;
  };

  const syncRef = useRef(sync);
  syncRef.current = sync;

  useEffect(() => {
    const unsubscribe = useTransportStore.subscribe((state) => {
      syncRef.current(state.at);
    });
    return unsubscribe;
  }, []);

  // Starting and stopping is an event, not a clock value: at the moment play
  // is pressed the store may still be showing the old position.
  useEffect(() => {
    syncRef.current(useTransportStore.getState().at);
  }, [playing]);

  return (
    <div data-video-pane className="flex min-h-0 flex-1 flex-col">
      {/* `object-contain` in a black box: the panel's shape is the layout's
          business, and a film squeezed into someone else's aspect ratio is
          worse than two bars. */}
      <div className="relative min-h-0 flex-1 bg-black">
        <video
          key={video.filename}
          ref={videoRef}
          src={storyVideoUrl(storyId, video)}
          className="absolute inset-0 h-full w-full object-contain"
          muted
          playsInline
          preload="auto"
          // The transport drives it; native controls would be a second way to
          // move a playhead that is not this element's.
        />
      </div>
      <div className="text-muted-foreground flex shrink-0 items-center justify-between px-2 py-1 font-(family-name:--font-log) text-[10px] tabular-nums">
        <span ref={timeRef}>0:00</span>
        <span>
          {formatDuration(video.in_s)}–{formatDuration(video.out_s)} of{" "}
          {formatDuration(video.duration_s)}
        </span>
      </div>
    </div>
  );
}
