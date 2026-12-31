/**
 * The native acemusic.cpp engine (`am-server`) behind ACE Music V1 Flash.
 *
 * The adapter owns a loopback child process and speaks the engine's own small
 * HTTP protocol:
 *
 *   POST /synth              caption + lyrics -> { id }
 *   GET  /job?id=…           { status, seconds[] } (no error, no percentage)
 *   GET  /job?id=…&result=1  multipart: each track's replay JSON + raw latents
 *   GET  /job?id=…&stream=T  the WAV for one track; the audio lives nowhere else
 *
 * The engine's worker is FIFO and its job status has no error field, so the
 * last lines of its stderr are kept to explain a failed render. The replay
 * request the engine returns carries the plan, the ABC score, the music codes
 * and the two seeds; this module returns the plan and score to the caller so
 * they can be kept beside the take.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { decodeWav, type Audio } from "../audio/dsp.js";
import { envVar } from "../env.js";
import { CancelledJob, ModelError } from "../errors.js";
import { getLogger } from "../logging.js";
import { chosenAcemusicBinary } from "./acemusicEngine.js";
import {
  acemusicEffectivePrecision,
  acemusicWeightsDir,
  type AcemusicWeightFile,
} from "./acemusicWeights.js";
import {
  ACEMUSIC_CONTINUE_ENCODER,
  ACEMUSIC_CONTINUE_FOLDER,
  ACEMUSIC_CONTINUE_TOKENIZER,
} from "./acemusicContinue.js";
import type { GenerateOptions } from "./types.js";

const log = getLogger("audream.acemusicnative");

export const ACEMUSIC_BIN_ENV = "AUDREAM_ACEMUSIC_BIN";
export const ACEMUSIC_MODEL_DIR_ENV = "AUDREAM_ACEMUSIC_MODEL_DIR";
export const ACEMUSIC_PORT_ENV = "AUDREAM_ACEMUSIC_PORT";
export const ACEMUSIC_LOW_VRAM_ENV = "AUDREAM_ACEMUSIC_LOW_VRAM";

const DEFAULT_PORT = 8087;
const MAX_JOB_MS = 30 * 60 * 1000;
const MAX_TRANSCRIBE_MS = 20 * 60 * 1000;
const MAX_PLAN_DRAFT_MS = 5 * 60 * 1000;

export interface AcemusicNativePaths {
  bin: string;
  modelDir: string;
  lm: string;
  dit: string;
  decoder: string;
  transcriber: string | null;
  /** The two optional Settings → Plugins weights; null until both are on disk. */
  encoder: string | null;
  tokenizer: string | null;
  precision: string;
  port: number;
  /** Why this engine cannot start, or null when it can. */
  missing: string | null;
}

function sizeOnDisk(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function present(dir: string, file: AcemusicWeightFile): boolean {
  return sizeOnDisk(join(dir, file.name)) === file.bytes;
}

/**
 * Where the engine, its weights and its port are on this machine.
 *
 * The selected precision is the app's saved model variant, not an override
 * invented here: a different precision is a different process start.
 */
export function acemusicNativePaths(): AcemusicNativePaths | null {
  let defaultModelDir: string;
  try {
    defaultModelDir = acemusicWeightsDir();
  } catch {
    return null;
  }
  const modelDir = envVar(ACEMUSIC_MODEL_DIR_ENV) ?? defaultModelDir;
  // A pick that names an undownloaded precision must not disable a complete
  // bundle that is actually on disk (the model row reports that one as
  // in use). Prefer the saved pick only when it is complete.
  const precision = acemusicEffectivePrecision(modelDir);
  const file = (component: AcemusicWeightFile["component"]): string => {
    const entry = precision.files.find((item) => item.component === component);
    return entry ? join(modelDir, entry.name) : "";
  };
  const lm = file("lm");
  const dit = file("dit");
  const decoder = file("decoder");
  const transcriber = file("transcriber");
  const audioEncoder = file("audio-encoder");
  // The continuation plugin's own folder, beside acemusic-native: the encoder
  // and tokenizer are shared by every precision, so they are not in a bundle.
  const continueDir = join(dirname(defaultModelDir), ACEMUSIC_CONTINUE_FOLDER);
  const optional = (entry: { name: string; bytes: number }): string | null => {
    const path = join(continueDir, entry.name);
    return sizeOnDisk(path) === entry.bytes ? path : null;
  };
  const encoder = optional(ACEMUSIC_CONTINUE_ENCODER);
  const tokenizer = optional(ACEMUSIC_CONTINUE_TOKENIZER);
  const missingFiles = precision.files.filter((entry) => !present(modelDir, entry));
  const bin = envVar(ACEMUSIC_BIN_ENV) ?? chosenAcemusicBinary() ?? "";
  const rawPort = envVar(ACEMUSIC_PORT_ENV);
  const port = rawPort && /^\d+$/.test(rawPort) ? Number(rawPort) : DEFAULT_PORT;

  let missing: string | null = null;
  if (!bin || sizeOnDisk(bin) === 0) {
    missing = "acemusic.cpp 引擎还没安装（设置 → 模型与引擎 → 引擎模型里下载它）";
  } else if (missingFiles.length) {
    missing =
      `ACE Music 的 ${precision.label} 权重还没下完整（缺 ${missingFiles
        .map((entry) => entry.name)
        .join("、")}），去设置 → 模型与引擎把它下载完`;
  }

  return {
    bin,
    modelDir,
    lm,
    dit,
    decoder,
    transcriber: transcriber && audioEncoder ? transcriber : null,
    encoder,
    tokenizer,
    precision: precision.id,
    port,
    missing,
  };
}

/** What the engine picker and the model status ask: can this machine render? */
export function acemusicNativeState(): { available: boolean; reason: string | null } {
  const paths = acemusicNativePaths();
  if (!paths) {
    return { available: false, reason: "ACE Music 的模型目录读不出来" };
  }
  if (paths.missing) return { available: false, reason: paths.missing };
  return { available: true, reason: null };
}

/* ------------------------------------------------------------- the process */

interface ChildState {
  /** Null when the server was already listening and we adopted it. */
  proc: ChildProcess | null;
  port: number;
  key: string;
  lines: string[];
}

let child: ChildState | null = null;
/** The last process's stderr, kept after it exits so a failed start can say why. */
let lastLines: string[] = [];
let exitHook = false;
/** When the engine last did any work, and how many callers are using it now. */
let lastUsed = 0;
let active = 0;

function beginUse(): void {
  active += 1;
  lastUsed = Date.now();
}

function endUse(): void {
  active = Math.max(0, active - 1);
  lastUsed = Date.now();
}

function portBase(port: number): string {
  return `http://127.0.0.1:${port}`;
}

async function ping(port: number, path = "/health", timeoutMs = 2500): Promise<boolean> {
  try {
    const res = await fetch(`${portBase(port)}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Let a just-killed child release its listening socket before starting over. */
async function waitPortClosed(port: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await ping(port, "/health", 800))) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
}

interface EngineProps {
  lm?: string;
  dit?: string;
  decoder?: string;
  transcriber?: boolean;
  encoder?: boolean;
  tokenizer?: boolean;
  sample_rate?: number;
}

async function props(port: number): Promise<EngineProps | null> {
  try {
    const res = await fetch(`${portBase(port)}/props`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    return (await res.json()) as EngineProps;
  } catch {
    return null;
  }
}

function samePath(a: string, b: string): boolean {
  const left = resolve(a);
  const right = resolve(b);
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function processKey(paths: AcemusicNativePaths): string {
  return [
    paths.bin,
    paths.lm,
    paths.dit,
    paths.decoder,
    paths.transcriber ?? "",
    paths.encoder ?? "",
    paths.tokenizer ?? "",
    envVar(ACEMUSIC_LOW_VRAM_ENV) === "1" ? "low" : "resident",
  ]
    .map((part) => part.toLowerCase())
    .join("|");
}

function stopChild(): void {
  const current = child;
  child = null;
  if (!current) return;
  try {
    current.proc?.kill();
  } catch {
    /* already gone */
  }
}

/** Kill the engine, if this process started it. Registered at first use. */
export function stopAcemusicEngine(): void {
  stopChild();
}

/**
 * Stop the engine we started and wait for it to release the GGUFs. Deleting
 * weights on Windows needs the child actually gone: `kill()` returns before
 * the process has let go of the files.
 */
export async function stopAcemusicEngineAndWait(timeoutMs = 10_000): Promise<void> {
  const current = child;
  if (!current) return;
  const proc = current.proc;
  child = null;
  if (!proc) return; // adopted server we do not own: cannot stop it
  if (proc.exitCode !== null) return;
  await new Promise<void>((resolveExit) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolveExit();
    };
    timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      finish();
    }, timeoutMs);
    proc.once("exit", finish);
    if (proc.exitCode !== null) {
      finish();
      return;
    }
    try {
      proc.kill();
    } catch {
      finish();
    }
  });
  await waitPortClosed(current.port, 5_000);
}

/**
 * Stop an idle engine, for the same tick that auto-unloads audio.cpp models.
 * Only a process this app started is ours to stop; an adopted server is left
 * alone. Callers update `lastUsed` on entry and exit, so a job longer than the
 * idle window is not mistaken for an idle one.
 */
export function maybeAutoStopAcemusicEngine(idleMinutes: number): boolean {
  if (idleMinutes <= 0 || active > 0) return false;
  const current = child;
  if (!current || current.proc === null) return false;
  if (Date.now() - lastUsed < idleMinutes * 60_000) return false;
  stopChild();
  return true;
}

function armExitHook(): void {
  if (exitHook) return;
  exitHook = true;
  process.once("exit", stopAcemusicEngine);
}

function errorTail(): string {
  const lines = child?.lines ?? lastLines;
  const bad = lines
    .filter((line) =>
      /(FATAL|failed|error|cannot|refused|out of memory|oom)/i.test(line),
    )
    .slice(-4);
  const picked = bad.length ? bad : lines.slice(-4);
  const text = picked.join(" ").replace(/\s+/g, " ").trim();
  return text.length > 1200 ? `${text.slice(0, 1200)}…` : text;
}

/** Whether a listening server reports the weights this request named. */
function sameEngineProps(paths: AcemusicNativePaths, served: EngineProps | null): boolean {
  if (!served?.lm || !served.dit || !served.decoder) return false;
  if (!samePath(served.lm, paths.lm) || !samePath(served.dit, paths.dit)) return false;
  if (!samePath(served.decoder, paths.decoder)) return false;
  // A server started before the transcriber weights landed serves no
  // `/transcribe`; adopting it would make every read-score fail until a
  // restart. Older engines do not report the field, so only a definite
  // `false` is treated as a mismatch.
  if (paths.transcriber && served.transcriber === false) return false;
  // A server started before the continuation plugin's weights landed serves
  // no /vae or /tokenize; it has to be restarted to pick them up.
  if (paths.encoder && served.encoder !== true) return false;
  if (paths.tokenizer && served.tokenizer !== true) return false;
  return true;
}

/**
 * Start the engine if it is not already up, and adopt an existing loopback
 * server only when it runs our weights. A different server on the same port is
 * refused rather than silently rendering with something else's models.
 *
 * Serialised: a cold start takes up to three minutes, and the plan/score
 * endpoints run outside the generation worker. Two callers entering together
 * must wait for one start rather than each killing the other's half-started
 * child (and leaking the survivor's process).
 */
let ensureQueue: Promise<void> = Promise.resolve();

function ensureServer(paths: AcemusicNativePaths): Promise<void> {
  const run = ensureQueue.then(
    () => ensureServerInner(paths),
    () => ensureServerInner(paths),
  );
  ensureQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function ensureServerInner(paths: AcemusicNativePaths): Promise<void> {
  if (paths.missing) throw new ModelError(paths.missing);
  const key = processKey(paths);

  if (child && child.port === paths.port) {
    if (child.key === key && (await ping(paths.port))) {
      if (child.proc !== null) return;
      if (sameEngineProps(paths, await props(paths.port))) return;
    }
    const wasOurs = child.proc !== null;
    stopChild();
    if (wasOurs) await waitPortClosed(paths.port);
  }

  if (await ping(paths.port)) {
    const served = await props(paths.port);
    if (sameEngineProps(paths, served)) {
      child = {
        proc: null,
        port: paths.port,
        key,
        lines: [],
      };
      return;
    }
    throw new ModelError(
      `端口 ${paths.port} 上已经有一个别的 acemusic.cpp 服务在跑` +
        `${served?.lm ? `（${served.lm}）` : ""}。` +
        `关掉它，或者用 ${ACEMUSIC_PORT_ENV} 给 Audream 换一个端口。`,
    );
  }

  const args = [
    "--lm",
    paths.lm,
    "--dit",
    paths.dit,
    "--decoder",
    paths.decoder,
    "--host",
    "127.0.0.1",
    "--port",
    String(paths.port),
  ];
  if (paths.transcriber) args.push("--transcriber", paths.transcriber);
  if (paths.encoder) args.push("--encoder", paths.encoder);
  if (paths.tokenizer) args.push("--tokenizer", paths.tokenizer);
  if (envVar(ACEMUSIC_LOW_VRAM_ENV) === "1") args.push("--low-vram");

  log.info(
    `starting acemusic.cpp: ${paths.bin} --lm ${paths.lm} --dit ${paths.dit} ` +
      `--decoder ${paths.decoder} --port ${paths.port}` +
      `${paths.encoder ? ` --encoder ${paths.encoder}` : ""}` +
      `${paths.tokenizer ? ` --tokenizer ${paths.tokenizer}` : ""}`,
  );
  const proc = spawn(paths.bin, args, {
    cwd: paths.modelDir,
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const state: ChildState = { proc, port: paths.port, key, lines: [] };
  child = state;
  lastLines = state.lines;

  proc.stderr?.setEncoding("utf8");
  let buffered = "";
  proc.stderr?.on("data", (chunk: string) => {
    buffered += chunk;
    const lines = buffered.split(/\r?\n/);
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      state.lines.push(line);
      if (state.lines.length > 80) state.lines.shift();
    }
  });
  proc.on("exit", (code) => {
    lastLines = state.lines;
    if (child === state) child = null;
    log.info(`acemusic.cpp exited (${code ?? "killed"})`);
  });
  proc.on("error", (exc) => {
    log.error(`acemusic.cpp could not start: ${exc.message}`);
    if (child === state) child = null;
  });

  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (await ping(paths.port)) {
      const served = await props(paths.port);
      if (sameEngineProps(paths, served)) return;
      if (served !== null) {
        // Someone else owns the port now; never hand requests to it.
        stopChild();
        throw new ModelError(
          `端口 ${paths.port} 上已经有一个别的 acemusic.cpp 服务在跑` +
            `${served.lm ? `（${served.lm}）` : ""}。` +
            `关掉它，或者用 ${ACEMUSIC_PORT_ENV} 给 Audream 换一个端口。`,
        );
      }
    }
    if (proc.exitCode !== null || child !== state) break;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  const tail = errorTail();
  stopChild();
  throw new ModelError(
    `acemusic.cpp 没能在端口 ${paths.port} 上启动。` +
      `${tail ? `引擎输出：${tail}` : `检查 ${paths.bin} 是否能手动启动。`}`,
  );
}

/* --------------------------------------------------------------- job plumbing */

export interface AcemusicSynthRequest {
  caption: string;
  lyrics: string;
  abc?: boolean;
  /** false stops after the plan (and score when asked): no codes, no audio. */
  music?: boolean;
  /** Continuation: the source's music codes and the [start, end) seconds that
   *  open the song; its raw latents travel in the multipart `src_latents`. */
  source_tokens?: string;
  source_start?: number;
  source_end?: number;
  plan?: string;
  score?: string;
  bpm?: number;
  keyscale?: string;
  timesignature?: string;
  duration?: number;
  lm_seed?: number;
  seed?: number;
  sampler?: "ab3" | "euler";
  steps?: number;
  streaming?: boolean;
  output_format: "wav16" | "wav24" | "wav32";
  synth_batch_size?: number;
  lm_batch_size?: number;
  music_tokens?: string;
  plan_sampling?: AcemusicSampling;
  abc_sampling?: AcemusicSampling;
  music_sampling?: AcemusicSampling;
}

/** One language-model stage's recipe. Missing fields keep the engine's value. */
export interface AcemusicSampling {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  repetition_penalty?: number;
  penalty_window?: number;
}

const ACE_SAMPLING_BOUNDS: Record<
  keyof AcemusicSampling,
  { min: number; max: number; integer: boolean }
> = {
  temperature: { min: 0.05, max: 2, integer: false },
  top_p: { min: 0.01, max: 1, integer: false },
  top_k: { min: 1, max: 1000, integer: true },
  repetition_penalty: { min: 1, max: 2, integer: false },
  penalty_window: { min: 0, max: 100, integer: true },
};

/**
 * The workbench stores each stage's overrides as a JSON object under its key
 * in the string-only request options. Read only the numeric fields the engine
 * knows, clamped to the bounds it accepts; a malformed value is ignored rather
 * than sent to a 500.
 */
export function parseAcemusicSampling(raw: string | undefined): AcemusicSampling | undefined {
  if (!raw?.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const source = parsed as Record<string, unknown>;
  const out: AcemusicSampling = {};
  for (const [field, bounds] of Object.entries(ACE_SAMPLING_BOUNDS) as [
    keyof AcemusicSampling,
    { min: number; max: number; integer: boolean },
  ][]) {
    const value = source[field];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const clamped = Math.min(bounds.max, Math.max(bounds.min, value));
    out[field] = bounds.integer ? Math.trunc(clamped) : clamped;
  }
  return Object.keys(out).length ? out : undefined;
}

function findRequestOption(
  options: Record<string, string> | null | undefined,
  key: string,
): string | undefined {
  return options?.[key];
}

/**
 * A workbench request in the engine's protocol.
 *
 * `abc` is "write a score first"; it is forced on when a score is supplied,
 * because the engine reads a given score as a cover melody. The top-level
 * bpm/keyscale/timesignature values are hard constraints and win over the plan
 * the model might write; `duration` is left out when the model is allowed to
 * plan its own length. Tempo/key/metre come from the same style-element row
 * the other models use (`requestOptions`).
 */
export function acemusicSynthRequest(
  prompt: string,
  durationS: number,
  options: GenerateOptions,
): AcemusicSynthRequest {
  const request: AcemusicSynthRequest = {
    caption: prompt.trim(),
    lyrics: (options.lyrics ?? "").trim(),
    streaming: false,
    output_format: "wav24",
    synth_batch_size: 1,
    lm_batch_size: 1,
  };
  const musicTokens = options.musicTokens?.trim();
  const continuation = options.aceContinueFrom;
  const sourceTokens = continuation?.tokens.trim();
  if (continuation && sourceTokens) {
    // A continuation writes on from the source's codes: no music_tokens, and
    // the engine renders it in windows, which needs streaming true.
    request.source_tokens = sourceTokens;
    request.source_start = continuation.startS;
    request.source_end = continuation.endS;
    request.streaming = true;
  } else if (musicTokens) {
    // The codes are the performance's low-level state; the LM stages that
    // would otherwise write a plan/score are skipped by the engine.
    request.music_tokens = musicTokens;
  } else {
    const score = options.score?.trim();
    if (score) {
      request.score = score;
      request.abc = true;
    } else if (options.cot !== "off") {
      request.abc = true;
    }
  }
  if (options.plan?.trim()) request.plan = options.plan.trim();
  if (!options.autoDuration) request.duration = durationS;
  if (options.seed != null) request.seed = options.seed;
  if (options.melodySeed != null) request.lm_seed = options.melodySeed;
  if (options.steps != null) {
    request.steps = Math.min(100, Math.max(1, Math.trunc(options.steps)));
  }

  const opts = options.requestOptions ?? null;
  // Tempo/key/metre constrain how the plan is written. A replay already has
  // its codes and their plan, so changing these must not steer the render
  // underneath the saved arrangement; the plan's own values win. The UI drops
  // the replay when they change; this is the server-side guarantee for direct
  // API callers.
  // Without a plan the codes are conditioned by the request itself
  // (caption, lyrics, bpm, key, metre); only a replay that carries its own
  // plan keeps those values untouched.
  if (!musicTokens || !request.plan) {
    const bpm = Number(findRequestOption(opts, "bpm"));
    if (Number.isFinite(bpm) && bpm >= 0.08 && bpm <= 300) request.bpm = bpm;
    const key = findRequestOption(opts, "keyscale")?.trim();
    if (key) request.keyscale = key;
    const meter = findRequestOption(opts, "timesignature")?.trim();
    if (meter) {
      // The engine's plan writes the numerator only ("4" for 4/4).
      const match = /^(\d{1,2})(?:\s*\/\s*\d{1,2})?$/.exec(meter);
      if (match) request.timesignature = match[1];
    }
  }
  const sampler = findRequestOption(opts, "sampler");
  if (sampler === "ab3" || sampler === "euler") request.sampler = sampler;
  for (const stage of ["plan_sampling", "abc_sampling", "music_sampling"] as const) {
    const sampling = parseAcemusicSampling(findRequestOption(opts, stage));
    if (sampling) request[stage] = sampling;
  }
  return request;
}

type JobState = "running" | "done" | "failed" | "cancelled";

async function submit(port: number, body: AcemusicSynthRequest): Promise<string> {
  const res = await fetch(`${portBase(port)}/synth`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      /* plain text */
    }
    throw new ModelError(`acemusic.cpp 拒绝了这次请求：${message || res.statusText}`);
  }
  const parsed = JSON.parse(text) as { id?: string };
  if (!parsed.id) throw new ModelError("acemusic.cpp 没有返回任务 id。");
  return parsed.id;
}

/**
 * Submit a continuation to `/synth` as multipart: the request as a file part
 * named `request` and the source's raw f32 latents as `src_latents`. The JSON
 * route alone cannot carry the latents, so the engine will not accept a
 * continuation without both parts.
 */
async function submitContinuation(
  port: number,
  body: AcemusicSynthRequest,
  latents: Buffer,
): Promise<string> {
  const boundary = `----audreamace${Date.now().toString(16)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="request"; filename="request.json"\r\n` +
      "Content-Type: application/json\r\n\r\n",
  );
  const request = Buffer.from(JSON.stringify(body), "utf8");
  const mid = Buffer.from(
    `\r\n--${boundary}\r\nContent-Disposition: form-data; name="src_latents"; filename="source.f32"\r\n` +
      "Content-Type: application/octet-stream\r\n\r\n",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const res = await fetch(`${portBase(port)}/synth`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([head, request, mid, latents, tail]),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      /* plain text */
    }
    throw new ModelError(`acemusic.cpp 拒绝了这次续写：${message || res.statusText}`);
  }
  const parsed = JSON.parse(text) as { id?: string };
  if (!parsed.id) throw new ModelError("acemusic.cpp 没有返回续写任务 id。");
  return parsed.id;
}

async function jobState(port: number, id: string): Promise<{ status: JobState; seconds: number[] }> {
  const res = await fetch(`${portBase(port)}/job?id=${encodeURIComponent(id)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) throw new ModelError(`acemusic.cpp 查询任务失败：${text}`);
  const body = JSON.parse(text) as { status?: string; seconds?: number[] };
  return {
    status: (body.status as JobState) ?? "running",
    seconds: Array.isArray(body.seconds) ? body.seconds : [],
  };
}

async function cancel(port: number, id: string): Promise<void> {
  try {
    await fetch(`${portBase(port)}/job?id=${encodeURIComponent(id)}&cancel=1`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    /* best effort: the job is abandoned either way */
  }
}

function failureMessage(prefix: string): ModelError {
  const tail = errorTail();
  return new ModelError(`${prefix}${tail ? `：${tail}` : "（引擎没有留下原因）"}`);
}

interface MultipartPart {
  type: string;
  body: Buffer;
}

/** Split a `multipart/mixed` body into its parts. */
export function splitAcemusicMultipart(body: Buffer, contentType: string): MultipartPart[] {
  const match = /boundary="?([^";]+)"?/i.exec(contentType);
  if (!match) throw new ModelError("acemusic.cpp 返回了没有 boundary 的 multipart 结果。");
  const delim = Buffer.from(`--${match[1]}`);
  const parts: MultipartPart[] = [];
  let at = body.indexOf(delim);
  while (at !== -1) {
    const next = body.indexOf(delim, at + delim.length);
    if (next === -1) break;
    let chunk = body.subarray(at + delim.length, next);
    if (chunk.subarray(0, 2).toString() === "\r\n") chunk = chunk.subarray(2);
    if (chunk.subarray(-2).toString() === "\r\n") chunk = chunk.subarray(0, chunk.length - 2);
    const headerEnd = chunk.indexOf("\r\n\r\n");
    if (headerEnd === -1) {
      at = next;
      continue;
    }
    const headers = chunk.subarray(0, headerEnd).toString("latin1");
    const type = /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim() ?? "";
    parts.push({ type, body: chunk.subarray(headerEnd + 4) });
    at = next;
  }
  return parts;
}

interface AcemusicReplay {
  plan?: string;
  score?: string;
  music_tokens?: string;
  lm_seed?: number;
  seed?: number;
  abc?: boolean;
}

/**
 * The engine writes a forced tempo through its own number formatter, which
 * turns 90 into `9e+01`. That is valid YAML and parses back to 90, but it reads
 * like noise in the workbench; the plan is kept in the ordinary decimal spelling
 * instead. Only the two plan fields that can come from request-level overrides
 * are touched — the model-written caption is left as it wrote it.
 */
export function tidyAcemusicPlan(plan: string): string {
  return plan
    .replace(/^(\s*(?:bpm|duration)\s*:\s*)([+-]?\d+(?:\.\d+)?e[+-]?\d+)\s*$/gim, (
      _whole,
      prefix: string,
      value: string,
    ) => `${prefix}${Number(value)}`)
    .trim();
}

/**
 * Put the workbench's requested length into a plan written by the engine.
 *
 * The plan-only request (`music: false`) is sent with that same duration; this
 * keeps the field authoritative for a plan the user edits in the workbench.
 * Other fields are left exactly as the engine wrote them.
 */
export function setAcemusicPlanDuration(plan: string, seconds: number): string {
  const clean = tidyAcemusicPlan(plan);
  if (!Number.isFinite(seconds) || seconds <= 0) return clean;
  const value = String(seconds);
  if (/^\s*duration\s*:/m.test(clean)) {
    return clean.replace(/^(\s*duration\s*:\s*).*$/m, `$1${value}`);
  }
  return `${clean}\nduration: ${value}`;
}

/**
 * The caption a plan carries, for a request that supplied no style of its own.
 *
 * The engine will not start from an empty caption even when it is handed a
 * complete plan. A plan is a rewritten description of the style, so its own
 * `caption` field is the faithful stand-in for the blank box. The field is
 * YAML, usually folded over several indented lines; read just that field and
 * leave the rest alone. Null when there is no caption to take.
 */
export function acemusicPlanCaption(plan: string | null | undefined): string | null {
  const lines = (plan ?? "").replace(/\r\n?/g, "\n").split("\n");
  const parts: string[] = [];
  let inCaption = false;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    const field = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (field) {
      if (inCaption) break;
      if (field[1] !== "caption") continue;
      inCaption = true;
      const value = field[2]!.trim();
      // A block scalar marker is YAML punctuation, not text.
      if (value && !/^[>|][+-]?$/.test(value)) parts.push(value);
      continue;
    }
    if (inCaption && line.trim()) parts.push(line.trim());
  }
  let caption = parts.join(" ").replace(/\s+/g, " ").trim();
  if (!caption) return null;
  if (
    (caption.startsWith('"') && caption.endsWith('"')) ||
    (caption.startsWith("'") && caption.endsWith("'"))
  ) {
    caption = caption.slice(1, -1);
  }
  return caption || null;
}

/** The first track's replay request out of a finished job's multipart result. */
export function parseAcemusicReplay(
  body: Buffer,
  contentType: string,
): AcemusicReplay {
  const parts = splitAcemusicMultipart(body, contentType);
  for (const part of parts) {
    if (!part.type.includes("application/json")) continue;
    try {
      return JSON.parse(part.body.toString("utf8")) as AcemusicReplay;
    } catch {
      /* a part we cannot read is not a reason to throw the audio away */
    }
  }
  return {};
}

async function fetchReplay(port: number, id: string): Promise<AcemusicReplay> {
  const res = await fetch(`${portBase(port)}/job?id=${encodeURIComponent(id)}&result=1`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ModelError(`acemusic.cpp 取结果失败：${text || res.statusText}`);
  }
  return parseAcemusicReplay(
    Buffer.from(await res.arrayBuffer()),
    res.headers.get("content-type") ?? "",
  );
}

async function fetchTrack(
  port: number,
  id: string,
  track: number,
): Promise<{ audio: Audio; sampleRate: number }> {
  const res = await fetch(
    `${portBase(port)}/job?id=${encodeURIComponent(id)}&stream=${track}`,
    { signal: AbortSignal.timeout(MAX_JOB_MS) },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ModelError(`acemusic.cpp 取音频失败：${text || res.statusText}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.subarray(0, 4).toString("ascii") !== "RIFF") {
    throw new ModelError("acemusic.cpp 返回的音频不是 WAV。");
  }
  return decodeWav(buffer);
}

/* --------------------------------------------------------------- generate */

async function generateAcemusicNativeInner(
  prompt: string,
  durationS: number,
  options: GenerateOptions,
): Promise<{
  audio: Audio;
  sampleRate: number;
  score: string | null;
  plan: string | null;
  musicTokens: string | null;
  lmSeed: number | null;
}> {
  const paths = acemusicNativePaths();
  if (!paths) throw new ModelError("ACE Music 的引擎目录读不出来。");
  if (paths.missing) throw new ModelError(paths.missing);
  await ensureServer(paths);
  armExitHook();

  const body = acemusicSynthRequest(prompt, durationS, options);
  const progress = options.progress;
  progress?.(0.02, "Starting acemusic.cpp");
  const id = options.aceContinueFrom
    ? await submitContinuation(paths.port, body, Buffer.from(options.aceContinueFrom.latents))
    : await submit(paths.port, body);
  const started = Date.now();
  const handle = progress?.handle;
  const estimateS = Math.max(30, (options.autoDuration ? 120 : durationS) * 0.45);
  let waited = 0;

  for (;;) {
    if (handle?.cancelled) {
      await cancel(paths.port, id);
      throw new CancelledJob("Cancelled the acemusic.cpp render");
    }
    const poll = await jobState(paths.port, id);
    if (poll.status === "done") break;
    if (poll.status === "failed") throw failureMessage("acemusic.cpp 渲染失败");
    if (poll.status === "cancelled") throw new CancelledJob("The acemusic.cpp render was cancelled");
    waited = (Date.now() - started) / 1000;
    progress?.(
      Math.min(0.9, 0.05 + (waited / estimateS) * 0.85),
      waited > estimateS * 1.5 ? "Still rendering" : "Rendering",
    );
    if (waited * 1000 > MAX_JOB_MS) {
      await cancel(paths.port, id);
      throw new ModelError("acemusic.cpp 在 30 分钟内没有完成。");
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1000));
  }

  progress?.(0.92, "Fetching the render");
  const replay = await fetchReplay(paths.port, id);
  const { audio, sampleRate } = await fetchTrack(paths.port, id, 0);
  progress?.(0.98, "Decoding");
  log.info(
    `acemusic.cpp finished: ${id} · ${audio[0]?.length ?? 0} samples · ` +
      `${replay.plan ? "plan returned" : "no plan"}` +
      `${replay.score ? " · score returned" : ""}`,
  );
  return {
    audio,
    sampleRate,
    score: replay.score?.trim() || null,
    plan: replay.plan ? tidyAcemusicPlan(replay.plan) : null,
    musicTokens: replay.music_tokens?.trim() || null,
    lmSeed: replay.lm_seed ?? null,
  };
}

/**
 * Write only the arrangement plan.
 *
 * `music: false` is the engine's own plan-only stage: its language model
 * writes the plan and stops there, without music codes, a score or audio.
 * The request carries the duration the workbench will render, and nothing is
 * saved.
 */
async function draftAcemusicPlanInner(
  prompt: string,
  options: {
    lyrics?: string;
    durationS: number;
    lmSeed?: number | null;
    requestOptions?: Record<string, string> | null;
  },
): Promise<string> {
  const paths = acemusicNativePaths();
  if (!paths) throw new ModelError("ACE Music 的引擎目录读不出来。");
  if (paths.missing) throw new ModelError(paths.missing);
  await ensureServer(paths);
  armExitHook();

  const body = acemusicSynthRequest(prompt, options.durationS, {
    lyrics: options.lyrics,
    cot: "off",
    autoDuration: false,
    melodySeed: options.lmSeed ?? undefined,
    requestOptions: options.requestOptions,
  });
  // The engine's plan-only stage: stop after the plan, without rendering.
  body.music = false;
  const id = await submit(paths.port, body);
  const started = Date.now();
  for (;;) {
    const poll = await jobState(paths.port, id);
    if (poll.status === "done") break;
    if (poll.status === "failed") throw failureMessage("acemusic.cpp 写不出编曲方案");
    if (poll.status === "cancelled") throw new CancelledJob("The acemusic.cpp plan draft was cancelled");
    if (Date.now() - started > MAX_PLAN_DRAFT_MS) {
      await cancel(paths.port, id);
      throw new ModelError("acemusic.cpp 写编曲方案超过 5 分钟。");
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  const replay = await fetchReplay(paths.port, id);
  if (!replay.plan?.trim()) throw new ModelError("acemusic.cpp 写完了，但没有返回编曲方案。");
  log.info(`wrote an arrangement plan in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return setAcemusicPlanDuration(replay.plan, options.durationS);
}

/**
 * Write only the ABC score (and the plan that comes with it).
 *
 * `music: false` with a score requested is the engine's own score-only
 * stage: its language model writes the plan and the score, then stops before
 * any music codes or audio. Nothing is saved; `durationS` omitted lets the
 * plan pick the length from the lyrics.
 */
async function draftAcemusicScoreInner(
  prompt: string,
  options: {
    lyrics?: string;
    durationS?: number | null;
    temperature?: number | null;
    melodySeed?: number | null;
    bpm?: number | null;
    keyscale?: string | null;
    timesignature?: string | null;
  },
): Promise<{ score: string; plan: string }> {
  if (!prompt.trim()) {
    throw new ModelError("ACE Music 写谱前需要先写风格描述。");
  }
  const paths = acemusicNativePaths();
  if (!paths) throw new ModelError("ACE Music 的引擎目录读不出来。");
  if (paths.missing) throw new ModelError(paths.missing);
  await ensureServer(paths);
  armExitHook();

  const requestOptions: Record<string, string> = {};
  if (options.temperature != null) {
    requestOptions.abc_sampling = JSON.stringify({ temperature: options.temperature });
  }
  if (options.bpm != null) requestOptions.bpm = String(options.bpm);
  if (options.keyscale?.trim()) requestOptions.keyscale = options.keyscale.trim();
  if (options.timesignature?.trim()) requestOptions.timesignature = options.timesignature.trim();
  const hasDuration = options.durationS != null && options.durationS > 0;
  const body = acemusicSynthRequest(prompt, hasDuration ? options.durationS! : 1, {
    lyrics: options.lyrics,
    cot: "full",
    autoDuration: !hasDuration,
    melodySeed: options.melodySeed ?? undefined,
    requestOptions: Object.keys(requestOptions).length ? requestOptions : null,
  });
  // The engine writes the plan and the score, then stops: no codes, no audio.
  body.music = false;
  const id = await submit(paths.port, body);
  const started = Date.now();
  for (;;) {
    const poll = await jobState(paths.port, id);
    if (poll.status === "done") break;
    if (poll.status === "failed") throw failureMessage("acemusic.cpp 写不出乐谱");
    if (poll.status === "cancelled") throw new CancelledJob("The acemusic.cpp score draft was cancelled");
    if (Date.now() - started > MAX_PLAN_DRAFT_MS) {
      await cancel(paths.port, id);
      throw new ModelError("acemusic.cpp 写乐谱超过 5 分钟。");
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  const replay = await fetchReplay(paths.port, id);
  const score = replay.score?.trim() ?? "";
  if (!score) throw new ModelError("acemusic.cpp 写完了，但没有返回乐谱。");
  log.info(`wrote an ABC score in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return { score, plan: replay.plan ? tidyAcemusicPlan(replay.plan) : "" };
}

/** Poll a /vae or /tokenize job to its end and fetch its result body. */
async function waitAcemusicToolJob(
  port: number,
  id: string,
  label: string,
): Promise<Buffer> {
  const started = Date.now();
  for (;;) {
    const poll = await jobState(port, id);
    if (poll.status === "done") break;
    if (poll.status === "failed") throw failureMessage(`${label}失败`);
    if (poll.status === "cancelled") throw new CancelledJob(`The acemusic.cpp ${label} was cancelled`);
    if (Date.now() - started > MAX_TRANSCRIBE_MS) {
      await cancel(port, id);
      throw new ModelError(`acemusic.cpp ${label}超过 20 分钟。`);
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  const res = await fetch(`${portBase(port)}/job?id=${encodeURIComponent(id)}&result=1`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ModelError(`acemusic.cpp 取${label}结果失败：${text || res.statusText}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Turn a WAV recording into the raw f32 latents a continuation carries
 * (`[T, 128]` at 25 frames a second). Needs the encoder weight from Settings
 * → Plugins → 音乐续写（ACE Music 专用）.
 */
async function encodeAcemusicAudioInner(audioPath: string): Promise<Buffer> {
  const paths = acemusicNativePaths();
  if (!paths) throw new ModelError("ACE Music 的引擎目录读不出来。");
  if (paths.missing) throw new ModelError(paths.missing);
  if (!paths.encoder) {
    throw new ModelError(
      "ACE Music 续写/换风格插件还没装好：设置 → 插件 → 音乐续写与换风格（ACE Music 专用）里下载它的权重。",
    );
  }
  await ensureServer(paths);
  armExitHook();
  const audio = await readFile(audioPath);
  const boundary = `----audreamvae${Date.now().toString(16)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="source.wav"\r\n` +
      "Content-Type: audio/wav\r\n\r\n",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const res = await fetch(`${portBase(paths.port)}/vae`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([head, audio, tail]),
    signal: AbortSignal.timeout(600_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      /* plain text */
    }
    throw new ModelError(`acemusic.cpp 读不出这段音频的 latents：${message || res.statusText}`);
  }
  const id = (JSON.parse(text) as { id?: string }).id;
  if (!id) throw new ModelError("acemusic.cpp 没有返回 VAE 任务 id。");
  const latents = await waitAcemusicToolJob(paths.port, id, "音频编码");
  if (latents.length === 0 || latents.length % (128 * 4) !== 0) {
    throw new ModelError("acemusic.cpp 返回的 latents 长度不对。");
  }
  return latents;
}

/** Read music codes off latents with the tokenizer weight (and the LM's LoRA). */
async function tokenizeAcemusicLatentsInner(
  latents: Buffer | Uint8Array,
  caption: string,
  lyrics: string,
): Promise<string> {
  const paths = acemusicNativePaths();
  if (!paths) throw new ModelError("ACE Music 的引擎目录读不出来。");
  if (paths.missing) throw new ModelError(paths.missing);
  if (!paths.tokenizer) {
    throw new ModelError(
      "ACE Music 续写/换风格插件还没装好：设置 → 插件 → 音乐续写与换风格（ACE Music 专用）里下载它的权重。",
    );
  }
  await ensureServer(paths);
  armExitHook();
  const boundary = `----audreamtok${Date.now().toString(16)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="src_latents"; filename="source.f32"\r\n` +
      "Content-Type: application/octet-stream\r\n\r\n",
  );
  const fields = Buffer.from(
    `\r\n--${boundary}\r\nContent-Disposition: form-data; name="caption"\r\n\r\n${caption}` +
      `\r\n--${boundary}\r\nContent-Disposition: form-data; name="lyrics"\r\n\r\n${lyrics}` +
      `\r\n--${boundary}--\r\n`,
  );
  const res = await fetch(`${portBase(paths.port)}/tokenize`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([head, Buffer.from(latents), fields]),
    signal: AbortSignal.timeout(600_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      /* plain text */
    }
    throw new ModelError(`acemusic.cpp 读不出这段音频的音乐码：${message || res.statusText}`);
  }
  const id = (JSON.parse(text) as { id?: string }).id;
  if (!id) throw new ModelError("acemusic.cpp 没有返回 Tokenize 任务 id。");
  const body = await waitAcemusicToolJob(paths.port, id, "音频分词");
  let codes = "";
  try {
    codes = String((JSON.parse(body.toString("utf8")) as { codes?: string }).codes ?? "").trim();
  } catch {
    /* reported below */
  }
  if (!codes) throw new ModelError("acemusic.cpp 分词完成，但没有返回音乐码。");
  return codes;
}

/* -------------------------------------------------------------- transcribe */

/**
 * A recording's ABC score, read by the engine's own MERT/SheetSage2 pair.
 *
 * This is the same engine whose score an ACE Music request accepts, so what
 * comes back goes straight into its score box. Needs the transcriber weights;
 * without them the engine serves no `/transcribe` route.
 */
async function transcribeAcemusicAudioInner(
  wavPath: string,
  options: { melodyOnly?: boolean } = {},
): Promise<string> {
  const paths = acemusicNativePaths();
  if (!paths) throw new ModelError("ACE Music 的引擎目录读不出来。");
  if (paths.missing) throw new ModelError(paths.missing);
  if (!paths.transcriber) {
    throw new ModelError(
      "ACE Music 的转谱权重（SheetSage2 + MERT）不在硬盘上：在设置 → 模型与引擎 → ACE Music 里重新下载所选精度。",
    );
  }
  await ensureServer(paths);
  armExitHook();

  const audio = await readFile(wavPath);
  const boundary = `----audream${Date.now().toString(16)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="source.wav"\r\n` +
      "Content-Type: audio/wav\r\n\r\n",
  );
  const melody = options.melodyOnly
    ? Buffer.from(
        `\r\n--${boundary}\r\nContent-Disposition: form-data; name="melody_only"\r\n\r\n1`,
      )
    : Buffer.alloc(0);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);

  log.info(`transcribing ${wavPath} (${(audio.length / 1e6).toFixed(1)} MB) with acemusic.cpp`);
  const res = await fetch(`${portBase(paths.port)}/transcribe`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([head, audio, melody, tail]),
    signal: AbortSignal.timeout(600_000),
  });
  if (res.status === 404) {
    throw new ModelError("引擎是在装转谱权重之前启动的：重启 Audream 后再试一次。");
  }
  const text = await res.text();
  if (!res.ok) throw new ModelError(`acemusic.cpp 读不出这份录音的谱：${text}`);
  const id = (JSON.parse(text) as { id?: string }).id;
  if (!id) throw new ModelError("acemusic.cpp 没有返回转谱任务 id。");

  const started = Date.now();
  for (;;) {
    const poll = await jobState(paths.port, id);
    if (poll.status === "done") break;
    if (poll.status === "failed") throw failureMessage("acemusic.cpp 转谱失败");
    if (poll.status === "cancelled") throw new CancelledJob("The acemusic.cpp transcription was cancelled");
    if (Date.now() - started > MAX_TRANSCRIBE_MS) {
      await cancel(paths.port, id);
      throw new ModelError("acemusic.cpp 转谱超过 20 分钟。");
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1000));
  }

  const result = await fetch(
    `${portBase(paths.port)}/job?id=${encodeURIComponent(id)}&result=1`,
    { signal: AbortSignal.timeout(120_000) },
  );
  const raw = await result.text();
  if (!result.ok) throw new ModelError(`acemusic.cpp 取转谱结果失败：${raw}`);
  const score = (JSON.parse(raw) as { abc?: string }).abc;
  if (!score?.trim()) throw new ModelError("acemusic.cpp 转谱完成，但没有返回乐谱。");
  log.info(`transcribed: ${score.length} chars in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  return score;
}

/* ------------------------------------------------------------ use tracking */

/**
 * Public entry points. Every call marks the engine busy and touches it on the
 * way out, so the idle tick never stops a running plan, render or
 * transcription — including the two readers that do not go through the job
 * worker and therefore are invisible to `jobs.busy`.
 */
export async function generateAcemusicNative(
  ...args: Parameters<typeof generateAcemusicNativeInner>
): Promise<Awaited<ReturnType<typeof generateAcemusicNativeInner>>> {
  beginUse();
  try {
    return await generateAcemusicNativeInner(...args);
  } finally {
    endUse();
  }
}

export async function draftAcemusicPlan(
  ...args: Parameters<typeof draftAcemusicPlanInner>
): Promise<Awaited<ReturnType<typeof draftAcemusicPlanInner>>> {
  beginUse();
  try {
    return await draftAcemusicPlanInner(...args);
  } finally {
    endUse();
  }
}

export async function transcribeAcemusicAudio(
  ...args: Parameters<typeof transcribeAcemusicAudioInner>
): Promise<Awaited<ReturnType<typeof transcribeAcemusicAudioInner>>> {
  beginUse();
  try {
    return await transcribeAcemusicAudioInner(...args);
  } finally {
    endUse();
  }
}

export async function draftAcemusicScore(
  ...args: Parameters<typeof draftAcemusicScoreInner>
): Promise<Awaited<ReturnType<typeof draftAcemusicScoreInner>>> {
  beginUse();
  try {
    return await draftAcemusicScoreInner(...args);
  } finally {
    endUse();
  }
}

export async function encodeAcemusicAudioToLatents(audioPath: string): Promise<Buffer> {
  beginUse();
  try {
    return await encodeAcemusicAudioInner(audioPath);
  } finally {
    endUse();
  }
}

export async function tokenizeAcemusicLatents(
  latents: Buffer | Uint8Array,
  caption: string,
  lyrics: string,
): Promise<string> {
  beginUse();
  try {
    return await tokenizeAcemusicLatentsInner(latents, caption, lyrics);
  } finally {
    endUse();
  }
}
