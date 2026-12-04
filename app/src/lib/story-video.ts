/**
 * Importing a reference video, and the addresses it is served at.
 *
 * The server never decodes video — Audream ships no ffmpeg and needs none —
 * so everything that has to *know* what is in the file happens here, in the
 * browser that is going to play it: length and frame size off a `<video>`
 * element, and the contact sheet off a canvas. If this browser cannot decode
 * the file, no other part of the app can either, and saying so at import time
 * is the honest place to say it.
 */

import type { StoryVideo } from "@/lib/api";
import { encodeWav } from "@/lib/audio-file";

/** One cell of the contact sheet. 16:9 at a size that still reads on the
 *  timeline's band; the band stretches cells to fit its zoom anyway. */
export const FRAME_W = 160;
export const FRAME_H = 90;

/** How many cells a sheet may hold. Past this the strip is drawing frames
 *  nobody can distinguish, and the upload is all overhead. */
const MAX_FRAMES = 40;

/** One cell per this many seconds of film, so a short clip is sampled as
 *  densely as a long one looks even — past `MAX_FRAMES` a cell covers several
 *  seconds and the band reads as "here is what it looks like", which is all a
 *  strip this size can say. */
const SECONDS_PER_FRAME = 1;

/** Where the video itself is served. `v` is the import's own timestamp: a
 *  replaced video gets a new row, and a stale cached copy would otherwise
 *  play the old film under the new trim. */
export function storyVideoUrl(storyId: string, video: Pick<StoryVideo, "created_at">): string {
  return `/api/stories/${encodeURIComponent(storyId)}/video?v=${encodeURIComponent(video.created_at)}`;
}

/** And its contact sheet, on the same terms. */
export function storyVideoSpriteUrl(
  storyId: string,
  video: Pick<StoryVideo, "created_at">,
): string {
  return `/api/stories/${encodeURIComponent(storyId)}/video/sprite?v=${encodeURIComponent(video.created_at)}`;
}

export interface VideoProbe {
  durationS: number;
  width: number;
  height: number;
}

/** What a failure at import means, in words that point at the file rather than
 *  at the app. */
export class VideoImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VideoImportError";
  }
}

const UNDECODABLE =
  "This browser can't decode that video. H.265/HEVC (common in .mov and some .mp4) is the usual cause — export it as H.264 MP4 and try again.";

function waitFor(el: HTMLVideoElement, event: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new VideoImportError(UNDECODABLE));
    }, timeoutMs);
    const ok = (): void => {
      cleanup();
      resolve();
    };
    const bad = (): void => {
      cleanup();
      reject(new VideoImportError(UNDECODABLE));
    };
    const cleanup = (): void => {
      window.clearTimeout(timer);
      el.removeEventListener(event, ok);
      el.removeEventListener("error", bad);
    };
    el.addEventListener(event, ok, { once: true });
    el.addEventListener("error", bad, { once: true });
  });
}

/**
 * A `<video>` over the chosen file, ready to be read.
 *
 * Caller must call `close()` — it revokes the object URL and drops the media
 * resource, and without it the file stays open for as long as the page lives.
 */
function openVideo(file: Blob): { el: HTMLVideoElement; close: () => void } {
  const url = URL.createObjectURL(file);
  const el = document.createElement("video");
  el.preload = "metadata";
  el.muted = true;
  el.playsInline = true;
  el.src = url;
  return {
    el,
    close: () => {
      el.removeAttribute("src");
      el.load();
      URL.revokeObjectURL(url);
    },
  };
}

/**
 * Length and frame size, read before anything is uploaded.
 *
 * A file that reports no metadata may still be playable-ish, but a timeline
 * band needs a length, so this is where a file the app cannot handle is
 * refused — with the codec named, because "failed to import" sends people
 * looking at the app instead of at their export settings.
 */
export async function probeVideo(file: Blob): Promise<VideoProbe> {
  const { el, close } = openVideo(file);
  try {
    el.load();
    await waitFor(el, "loadedmetadata", 12_000);
    const durationS = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    if (durationS === 0) throw new VideoImportError(UNDECODABLE);
    return { durationS, width: el.videoWidth, height: el.videoHeight };
  } finally {
    close();
  }
}

/** Draw one frame into `ctx`, cropped to fill rather than letterboxed: a band
 *  of thumbnails reads as "what is on screen" far better when it is all
 *  picture and no black bars. */
function drawCover(ctx: CanvasRenderingContext2D, el: HTMLVideoElement, x: number): void {
  const vw = el.videoWidth;
  const vh = el.videoHeight;
  if (vw === 0 || vh === 0) return;
  const scale = Math.max(FRAME_W / vw, FRAME_H / vh);
  const sw = FRAME_W / scale;
  const sh = FRAME_H / scale;
  ctx.drawImage(el, (vw - sw) / 2, (vh - sh) / 2, sw, sh, x, 0, FRAME_W, FRAME_H);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : "");
    };
    reader.onerror = () => reject(new VideoImportError("That contact sheet could not be read back."));
    reader.readAsDataURL(blob);
  });
}

export interface ContactSheet {
  /** The whole sheet as base64 PNG, ready for the server. */
  png: string;
  frames: number;
  width: number;
  height: number;
}

/**
 * Sample the film into one wide PNG.
 *
 * Seeking is the only way a browser will give you a frame that is not the
 * first one, and it costs a decode each time, so cells that never arrive are
 * skipped rather than faulting the import: a band with a few gaps still tells
 * you what is where, and the video itself is already usable.
 */
export async function contactSheet(file: Blob, probe: VideoProbe): Promise<ContactSheet> {
  const count = Math.min(MAX_FRAMES, Math.max(1, Math.ceil(probe.durationS / SECONDS_PER_FRAME)));
  const { el, close } = openVideo(file);
  el.preload = "auto";
  try {
    el.load();
    await waitFor(el, "loadedmetadata", 12_000);
    const sheet = document.createElement("canvas");
    sheet.width = FRAME_W * count;
    sheet.height = FRAME_H;
    const ctx = sheet.getContext("2d");
    if (!ctx) throw new VideoImportError("This browser has no canvas, so the contact sheet cannot be drawn.");
    // Cells that never got a frame stay this colour rather than transparent:
    // on the band, a gap should look like a gap in the picture, not a hole.
    ctx.fillStyle = "#111";
    ctx.fillRect(0, 0, sheet.width, sheet.height);

    for (let i = 0; i < count; i += 1) {
      const at = ((i + 0.5) * probe.durationS) / count;
      try {
        el.currentTime = at;
        await waitFor(el, "seeked", 4_000);
        // The frame is painted on the next animation frame after `seeked` in
        // Chromium; drawing straight away can catch the previous one.
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        drawCover(ctx, el, i * FRAME_W);
      } catch {
        /* a cell the decoder would not give up; the rest of the sheet stands */
      }
    }
    const png = await new Promise<Blob | null>((resolve) => sheet.toBlob(resolve, "image/png"));
    if (!png) throw new VideoImportError("That contact sheet could not be encoded.");
    return { png: await blobToBase64(png), frames: count, width: FRAME_W, height: FRAME_H };
  } finally {
    close();
  }
}

/**
 * Nothing longer than this gets its audio lifted out on import.
 *
 * The soundtrack becomes a real library sound — PCM WAV, about 11 MB a minute
 * — so a two-hour film would put a gigabyte in the library as a side effect of
 * dropping a video on a timeline. Past this the picture is still imported; the
 * sound is the user's to bring in themselves if they want it.
 */
export const MAX_SOUNDTRACK_S = 15 * 60;

/** The film's sound could not be lifted out — no audio track, a codec this
 *  browser will not decode, or a film deliberately too long to do it to. */
export class NoSoundtrackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoSoundtrackError";
  }
}

/**
 * The film's own audio, as a WAV the library can hold.
 *
 * Decoded with Web Audio rather than pulled out of the container by hand: the
 * browser already has the AAC/Opus decoder that plays the thing, and asking
 * the same decoder for the samples costs one `decodeAudioData`. It goes out as
 * a sound and then onto track 0 as a muted clip, because a film's soundtrack
 * is something you arrange against — and because keeping it on the video
 * element would mean a second copy of the audio playing beside the timeline.
 */
export async function soundtrackOf(file: Blob, probe: VideoProbe): Promise<Blob> {
  if (probe.durationS > MAX_SOUNDTRACK_S) {
    throw new NoSoundtrackError(
      "That film is longer than 15 minutes, so its audio was not lifted out. The picture is still imported.",
    );
  }
  const bytes = await file.arrayBuffer();
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(bytes);
    return encodeWav(decoded);
  } catch {
    throw new NoSoundtrackError(
      "That video's audio could not be decoded, so only the picture was imported.",
    );
  } finally {
    void ctx.close();
  }
}
