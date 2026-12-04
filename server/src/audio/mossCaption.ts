/**
 * Audio → text with MOSS-Music, through HOT-Step's `ace-caption` CLI.
 *
 * MOSS-Music is not an audio.cpp family (audio.cpp 0.9.6 has no music
 * understanding loader), so its weights cannot be loaded by the engine this app
 * otherwise runs everything through. HOT-Step-CPP — the ACE-Step engine YuE2
 * Studio also ships — carries the caption CLI for it, and its GGUF pair is what
 * `ace-caption` reads:
 *
 *   <models>/moss/moss-lm-q8_0.gguf     the Qwen3 backbone
 *   <models>/moss/moss-aud-f16.gguf     the audio tower
 *
 * Both are also plugin weights (设置 → 插件), because they are not a generation
 * model: nothing in the composer's picker should offer them.
 *
 * Device: the CLI is built with both CPU and CUDA backends and picks CUDA by
 * itself when `ggml-cuda.dll` sits beside it and an NVIDIA driver answers. The
 * installer ships the CPU DLLs only; installing the HOT-Step pack (设置 → 插件)
 * adds the CUDA pair, after which the same binary runs on the GPU — about 10x
 * faster, and that is what `mossBackend()` reports to the dialog. The job stays
 * cancellable either way.
 *
 * Where things live (all overridable):
 *
 *   AUDREAM_MOSS_BIN        ace-caption.exe
 *                           default: <install>/tools/hotstep-caption/ace-caption.exe
 *                           (the engine root — see engines.ts)
 *   AUDREAM_MOSS_MODEL_DIR  folder holding the GGUF pair
 *                           default: <models>/moss
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { getConfig } from "../config.js";
import { CancelledJob, ModelError } from "../errors.js";
import { detectBackend } from "../models/audiocppBinary.js";
import type { ProgressFn } from "../models/audiocpp.js";

export const MOSS_BIN_ENV = "AUDREAM_MOSS_BIN";
export const MOSS_DIR_ENV = "AUDREAM_MOSS_MODEL_DIR";
export const MOSS_FOLDER = "moss";
const BIN_NAME = "ace-caption.exe";
const LM_FILE = "moss-lm-q8_0.gguf";
const AUD_FILE = "moss-aud-f16.gguf";
/** CPU listening of a five-minute clip still has to fit under one job. */
const TIMEOUT_S = 1800;

/** How much of a take is heard when the request names no window, and the most
 *  it may ask for. Four seconds of listening per second of audio on this
 *  machine's CPU build: five minutes of clip is already twenty minutes of
 *  work, which is what `TIMEOUT_S` above is sized for. */
export const DEFAULT_LISTEN_S = 30;
export const MAX_LISTEN_S = 300;

export type CaptionMode = "prose" | "lyrics";

export interface MossPaths {
  bin: string;
  modelDir: string;
}

/** The same root list `yue2Native` uses: beside the executable, two levels above
 *  the server's working dir (a checkout's `server`, an installed `app\server`),
 *  and the data directory's parent. */
function roots(): string[] {
  const list = [dirname(process.execPath), resolve(process.cwd(), "..", "..")];
  try {
    list.push(dirname(getConfig().paths.root));
  } catch {
    /* config not built yet (tests, CLI before startup) */
  }
  return [...new Set(list)];
}

function firstFile(paths: string[]): string | null {
  return paths.find((path) => existsSync(path)) ?? null;
}

function modelsDir(): string | null {
  try {
    return getConfig().paths.models;
  } catch {
    return null;
  }
}

/** Every place `ace-caption.exe` may be, best first: the canonical
 *  `<engine root>/hotstep-caption` (`engines.ts`), then the folders an older
 *  build used, so a copied app keeps starting. */
function captionBinCandidates(): string[] {
  const list: string[] = [];
  try {
    list.push(join(getConfig().paths.engines, "hotstep-caption", BIN_NAME));
    list.push(join(getConfig().paths.base, "bin", "hotstep-caption", BIN_NAME));
  } catch {
    /* config not built yet */
  }
  for (const root of roots()) list.push(join(root, "tools", "hotstep-caption", BIN_NAME));
  return [...new Set(list)];
}

/** Where the CLI and its weights are, or which half is missing and why. */
export function mossState(): (MossPaths & { ok: true }) | { ok: false; reason: string } {
  const bin = firstFile([
    process.env[MOSS_BIN_ENV]?.trim() ?? "",
    ...captionBinCandidates(),
  ].filter(Boolean));
  if (bin === null) {
    return {
      ok: false,
      reason:
        "The MOSS-Music listener is not installed — Settings → Plugins → \"MOSS listener · ace-caption\" " +
        "installs it (4.8 MB), or put ace-caption.exe under tools\\hotstep-caption.",
    };
  }
  // Same rule as the native YuE2 weights: `<models>/moss`, full stop. The
  // old "maybe some root two levels up has a data\models\moss" guess is gone —
  // it could match an unrelated folder and report another install's weights.
  const candidates = [
    process.env[MOSS_DIR_ENV]?.trim() ?? "",
    ...(modelsDir() ? [join(modelsDir()!, MOSS_FOLDER)] : []),
  ].filter(Boolean);
  const modelDir = candidates.find((dir) => existsSync(join(dir, LM_FILE)) && existsSync(join(dir, AUD_FILE)));
  if (modelDir === undefined) {
    return {
      ok: false,
      reason: "The MOSS-Music weights are not installed — Settings → Plugins → Understand audio has the download.",
    };
  }
  const lm = join(modelDir, LM_FILE);
  if (!existsSync(join(modelDir, AUD_FILE)) || !existsSync(lm)) {
    return { ok: false, reason: "The MOSS-Music weights are incomplete — both GGUF files are needed." };
  }
  return { ok: true, bin, modelDir };
}

/** Rough wall time. Measured here: the CUDA build listens to 30 s in about
 *  12 s once warm, while the CPU build needs roughly four seconds per second
 *  of audio. Used for the progress bar's pacing, never for a promise. */
export function estimateSeconds(audioSeconds: number, backend: MossBackend = "cpu"): number {
  if (backend === "cuda") return Math.round(12 + audioSeconds * 0.5);
  return Math.round(12 + audioSeconds * 4.2);
}

export type MossBackend = "cuda" | "cpu";

/**
 * Which backend the listener will actually use.
 *
 * Not a config value: the CLI decides for itself at load time, and it can only
 * pick CUDA when the CUDA kernels ship beside it (`ggml-cuda.dll`, which the
 * HOT-Step pack adds) *and* a driver answers. Both halves are cheap to check,
 * so the dialog can say "GPU" before a minute-long job starts rather than
 * after it.
 */
export function mossBackend(): MossBackend {
  const state = mossState();
  if (!state.ok) return "cpu";
  const kernels = join(dirname(state.bin), "ggml-cuda.dll");
  if (!existsSync(kernels)) return "cpu";
  return detectBackend() === "cuda" ? "cuda" : "cpu";
}

/**
 * The stretch of a take the listener is given, in seconds.
 *
 * The caller asks for a window off the waveform; this is where a stale one
 * (the take was trimmed since) becomes something that exists, a window with
 * no end becomes the opening `DEFAULT_LISTEN_S`, and a long selection is cut
 * at `MAX_LISTEN_S` instead of running the job past its timeout.
 */
export function captionWindow(
  duration: number,
  start: number,
  end: number | null,
): { start: number; end: number } {
  const from = Math.max(0, Math.min(start, Math.max(0, duration - 0.2)));
  const wanted = end ?? from + DEFAULT_LISTEN_S;
  const to = Math.min(duration, Math.max(from + 0.2, Math.min(wanted, from + MAX_LISTEN_S)));
  return { start: from, end: Math.max(from + 0.001, to) };
}

/**
 * One caption. `progress` carries the job handle, so cancelling the job kills
 * the child instead of leaving an eight-core process behind for minutes.
 *
 * Returns the text plus the backend the CLI reported while loading, so the
 * dialog can say "CUDA0" instead of the user having to guess from timings.
 */
export async function captionAudio(
  wavPath: string,
  options: {
    mode: CaptionMode;
    prompt?: string | null;
    maxSeconds: number;
    progress?: ProgressFn;
  },
): Promise<{ text: string; backend: string }> {
  const state = mossState();
  if (!state.ok) throw new ModelError(state.reason);
  const expected = mossBackend();
  const deviceLabel = expected === "cuda" ? "GPU" : "CPU";

  const tmp = await mkdtemp(join(tmpdir(), "audream-moss-"));
  try {
    const out = join(tmp, "caption.txt");
    const args = [
      "--models",
      state.modelDir,
      "--src-audio",
      wavPath,
      "--mode",
      options.mode,
      "--max-seconds",
      String(Math.max(5, Math.round(options.maxSeconds))),
      "-o",
      out,
    ];
    const prompt = options.prompt?.trim();
    if (prompt) args.push("--prompt", prompt);

    const handle = options.progress?.handle;
    const started = Date.now();
    const estimate = estimateSeconds(options.maxSeconds, expected) * 1000;
    /** What the CLI says it loaded onto ("CUDA0", "CPU"); replaced as soon as
     *  its `[Load] MOSS backend:` line arrives, so the report is the truth and
     *  not the guess `expected` started from. */
    let backend = expected === "cuda" ? "CUDA" : "CPU";

    await new Promise<void>((done, fail) => {
      const child = spawn(state.bin, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      const tail: string[] = [];
      let settled = false;
      const finish = (exc?: Error): void => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        if (exc) fail(exc);
        else done();
      };
      // The CLI prints where it got to; the bar moves on its own until the
      // model starts writing, because there is no per-token progress.
      let generating = false;
      const timer = setInterval(() => {
        if (handle?.cancelled) {
          child.kill();
          finish(new CancelledJob());
          return;
        }
        if (Date.now() - started > TIMEOUT_S * 1000) {
          child.kill();
          finish(new ModelError("The MOSS-Music listener did not finish in time."));
          return;
        }
        const share = Math.min(0.92, (Date.now() - started) / estimate);
        options.progress?.(
          generating ? 0.2 + 0.75 * share : 0.05 + 0.15 * share,
          generating ? `Listening on ${backend}` : `Loading the listener (${deviceLabel})`,
        );
      }, 1000);

      const feed = (chunk: Buffer): void => {
        for (const line of chunk.toString("utf-8").split(/\r\n|\r|\n/)) {
          const text = line.trim();
          if (!text) continue;
          tail.push(text);
          if (tail.length > 30) tail.splice(0, tail.length - 30);
          const device = /MOSS backend:\s*(\S+)/.exec(text);
          if (device?.[1]) backend = device[1];
          if (!generating && text.startsWith("[MOSS]") && text.includes("->")) {
            generating = true;
            options.progress?.(0.2, `Listening on ${backend}`);
          }
        }
      };
      child.stdout.on("data", feed);
      child.stderr.on("data", feed);
      child.on("error", (exc) => finish(new ModelError(`Could not run ace-caption: ${exc.message}`)));
      child.on("close", (code) => {
        if (settled) return;
        if (code !== 0) {
          finish(new ModelError(`ace-caption exited with code ${code}.\n\n${tail.slice(-12).join("\n")}`));
          return;
        }
        finish();
      });
    });

    const text = (await readFile(out, "utf-8").catch(() => "")).trim();
    if (!text) {
      throw new ModelError("The listener finished but wrote no description.");
    }
    return { text, backend };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
