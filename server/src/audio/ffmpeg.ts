/**
 * ffmpeg, for the one job that needs it: putting a story's mixdown back onto
 * the film it was written against.
 *
 * Audream deliberately ships no ffmpeg — every other audio job it does is its
 * own DSP — but there is no way to mux an MP4 without one, and pretending
 * WebCodecs can do it frame-accurately would be a worse promise. So the export
 * looks for one that is already on the machine: the copy HOT-Step carries
 * beside its own tools (installed as a plugin), one named by
 * `AUDREAM_FFMPEG`, or whatever is on PATH. Missing entirely is a real state
 * on a clean install, and it is reported as such rather than as a failed job.
 *
 * The video stream is **copied**, never re-encoded: the picture is the part of
 * the film the user already has, and re-encoding it would cost minutes and
 * quality for nothing. Only the audio is encoded, from the story's own mix.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Where the export can find an ffmpeg. Cached because the answer cannot
 *  change without a restart (a plugin installed mid-session is picked up on
 *  the next launch, which is when its files arrive anyway). */
let cached: string | null | undefined;

export function findFfmpeg(enginesRoot: string): string | null {
  if (cached !== undefined) return cached;

  const candidates: string[] = [];
  const fromEnv = process.env.AUDREAM_FFMPEG?.trim();
  if (fromEnv) candidates.push(fromEnv);

  // HOT-Step ships one in its own tree, under the engine root every other
  // engine lives in (see `engines.ts`). Enumerated rather than guessed at a
  // version string, since the build folder is named after the release.
  const appDir = join(enginesRoot, "hotstep", "app");
  try {
    for (const build of readdirSync(appDir)) {
      candidates.push(join(appDir, build, "server", "ffmpeg.exe"));
    }
  } catch {
    /* not installed, which is the normal case on a fresh machine */
  }

  const found = candidates.find((path) => existsSync(path));
  if (found) {
    cached = found;
    return found;
  }
  const onPath = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
  cached = onPath.status === 0 ? "ffmpeg" : null;
  return cached;
}

/** Forget the cached answer. Only tests need this. */
export function resetFfmpegCache(): void {
  cached = undefined;
}

export interface FilmSpec {
  /** The imported video, as stored. */
  videoPath: string;
  /** The story's mixdown, or null when there is nothing audible to lay on. */
  mixPath: string | null;
  /** Source in-point in the video, and where the band sits on the story. The
   *  mix is cut at `startS` and the picture at `inS`: both stand at the same
   *  story second, which is the whole reason the band has two numbers. */
  inS: number;
  startS: number;
  spanS: number;
  outPath: string;
}

/**
 * The command line that muxes one film.
 *
 * Separate from running it so the arguments can be asserted without a
 * dependency on a real ffmpeg being installed.
 */
export function filmArgs(spec: FilmSpec): string[] {
  const args = ["-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats"];
  // Seeking before the input is the fast path with a copied stream. A film
  // that starts at zero — every fresh import — is exact either way.
  if (spec.inS > 0) args.push("-ss", spec.inS.toFixed(3));
  if (spec.spanS > 0) args.push("-t", spec.spanS.toFixed(3));
  args.push("-i", spec.videoPath);
  if (spec.mixPath) {
    if (spec.startS > 0) args.push("-ss", spec.startS.toFixed(3));
    if (spec.spanS > 0) args.push("-t", spec.spanS.toFixed(3));
    args.push(
      "-i",
      spec.mixPath,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      // Neither stream runs past the band: both inputs were cut to it above,
      // so the film ends where the band does even when the mix is shorter
      // and its tail is silence.
    );
  } else {
    // Nothing to mix down: the film keeps whatever sound it came with.
    args.push("-map", "0:v:0", "-map", "0:a?", "-c", "copy");
  }
  args.push("-movflags", "+faststart", spec.outPath);
  return args;
}

export interface RunProgress {
  /** 0–1, from ffmpeg's own clock against the span being written. */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
  /** Kills the child if it outlives this. Encoding never takes this long; a
   *  hung process holding a file open forever is the failure it prevents. */
  timeoutMs?: number;
}

/** Run it, streaming progress back, and fail with ffmpeg's own words. */
export function runFfmpeg(
  bin: string,
  args: string[],
  spanS: number,
  progress: RunProgress = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = "";
    let settled = false;
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = progress.timeoutMs
      ? setTimeout(() => {
          child.kill();
          finish(new Error("The film export took too long and was stopped."));
        }, progress.timeoutMs)
      : null;

    progress.signal?.addEventListener("abort", () => {
      child.kill();
      finish(new Error("The film export was cancelled."));
    });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (!progress.onProgress || spanS <= 0) return;
      // `out_time_ms` is microseconds despite the name.
      for (const line of chunk.split("\n")) {
        const match = /^out_time_ms=(\d+)/.exec(line.trim());
        if (!match) continue;
        const seconds = Number(match[1]) / 1_000_000;
        progress.onProgress(Math.max(0, Math.min(0.99, seconds / spanS)));
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on("error", (error) => {
      finish(
        new Error(
          `ffmpeg could not be started (${error.message}). Install it, or set AUDREAM_FFMPEG to its path.`,
        ),
      );
    });
    child.on("close", (code) => {
      if (code === 0) {
        progress.onProgress?.(1);
        finish(null);
        return;
      }
      const tail = stderr.trim().split("\n").slice(-3).join(" · ");
      finish(new Error(`ffmpeg failed (exit ${code}): ${tail || "no output"}`));
    });
  });
}
