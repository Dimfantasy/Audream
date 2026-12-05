/**
 * Lifecycle of the managed `audiocpp_server` child process.
 *
 * Audream has always shipped this binary — it comes down in the same release
 * archive as `audiocpp_cli` — and never run it. That left Audream
 * reimplementing, in TypeScript, work the runtime already does natively:
 * resolving which Hugging Face files a package needs, fetching them, and
 * deciding whether a package on disk counts as installed. Two implementations
 * of one job, and they disagreed — weights installed by a standalone audio.cpp
 * were invisible to Audream and vice versa, because each looked for its own
 * bookkeeping.
 *
 * It now runs inference too. A one-shot `audiocpp_cli` reloaded the model on
 * every single generation: measured against Stable Audio Small, ~8.5s of a
 * ~8.8s invocation was process startup and model load, and the same request
 * against a resident model came back in ~190ms. The CLI path survives as the
 * fallback for an install whose binary has no management endpoints.
 *
 * The awkward corner is cancellation. audio.cpp exposes no per-request cancel,
 * so stopping a generation means killing the process running it — which takes
 * the resident model down with it and makes the next request pay the load
 * again. That trade is deliberate: cancelling is occasional, and the reload
 * was being paid every time.
 *
 * Modelled closely on `llm/runtime.ts`, which does the same dance for
 * llama-server. The differences are all in what makes this one *optional*:
 * the management endpoints are an opt-in build flag upstream
 * (`-DAUDIOCPP_BUILD_NATIVE_MODEL_MANAGER=ON`), and a user pointing
 * AUDREAM_AUDIOCPP_BIN at their own build may well have a binary without
 * them — or no `audiocpp_server` beside it at all. Every entry point here can
 * answer "not available", and the caller falls back to the legacy downloader.
 */

import { type ChildProcessByStdio, spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";

import {
  assertDiskSpace,
  freeBytesAt,
  MODEL_HEADROOM_BYTES,
  TransferRate,
  type FreeBytesFn,
} from "../download.js";
import { CancelledJob, ModelError } from "../errors.js";
import { sseData } from "../audio/sse.js";
import { findBinary } from "./audiocppBinary.js";

type ServerProcess = ChildProcessByStdio<null, Readable, Readable>;

export const SERVER_NAME =
  process.platform === "win32" ? "audiocpp_server.exe" : "audiocpp_server";

const HEALTH_TIMEOUT_MS = 60_000;
const HEALTH_POLL_MS = 250;
/** Management calls are metadata-sized; a download's own progress is polled
 *  separately, so nothing here should ever take long. */
const CALL_TIMEOUT_MS = 30_000;

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : null;
      srv.close(() => (port ? resolve(port) : reject(new Error("could not allocate a port"))));
    });
  });
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The `audiocpp_server` that belongs to the `audiocpp_cli` we resolved.
 *
 * Deliberately a sibling lookup rather than its own PATH search: the two
 * binaries share a release archive and a set of runtime DLLs, so pairing a
 * managed CLI with some other server found on PATH could mix versions whose
 * model_specs disagree.
 */
export async function findServerBinary(): Promise<string | null> {
  const cli = await findBinary();
  if (cli === null) return null;
  const candidate = join(dirname(cli), SERVER_NAME);
  if (!(await isFile(candidate))) return null;
  try {
    await access(candidate, fsConstants.X_OK);
  } catch {
    return null;
  }
  return candidate;
}

/** Why management is unavailable, in words a user could act on. */
export type UnavailableReason = "no-binary" | "no-server" | "no-management";

export interface ManagementCapability {
  available: boolean;
  reason: UnavailableReason | null;
  serverPath: string | null;
}

interface RunningServer {
  proc: ServerProcess;
  baseUrl: string;
  binaryPath: string;
  modelsRoot: string;
  stderrTail: string[];
  /** Model ids loaded into *this* process. A replacement process starts with
   *  none, however many were resident in the one it replaced. */
  resident: Set<string>;
}

interface Health {
  status?: string;
  backend?: string;
  ui_management?: boolean;
}

/**
 * `GET /v1/ui/models/install-status?id=…`, verbatim.
 *
 * `state` runs idle → queued → … → cancelled, but the state names are not the
 * reliable part: `exit_code` stays -1 until the job finishes and is then 0 for
 * success, which is what this code keys off. A failed install reports state
 * "cancelled" with the real reason in `message`.
 */
export interface InstallStatus {
  id: string;
  state: string;
  message: string;
  exit_code: number;
  downloaded_bytes: number;
  total_bytes: number;
  progress_percent: number;
  started_at_ms: number;
  finished_at_ms: number;
}

const INSTALL_POLL_MS = 700;
/** Loading a multi-GB package off a cold disk is slow; this is not a request. */
const LOAD_TIMEOUT_MS = 10 * 60_000;
/** How often an in-flight generation checks whether the job was cancelled. */
const CANCEL_POLL_MS = 250;

/** Just enough of `ProgressFn` to notice a cancellation, without importing it. */
export interface ProgressLike {
  handle?: { cancelled: boolean };
}

/** One item from `streamTask`: an event's audio as it arrives, then the end. */
export type StreamTaskEvent =
  | { kind: "audio"; audio: string | null; isFinal: boolean }
  | { kind: "done"; ttftMs: number | null };

/** One item from `streamSpeech`: raw interleaved s16le PCM, then the end. */
export type StreamSpeechEvent =
  | { kind: "pcm"; pcm: Buffer }
  | { kind: "done"; ttftMs: number | null };

/** One audio artifact from `/v1/tasks/run` — `audio` is a base64 WAV. */
export interface TaskAudio {
  id?: string;
  audio: string;
  sample_rate?: number;
  channels?: number;
}

/**
 * A task response.
 *
 * Single-output tasks answer with `audio` at the top level; separation answers
 * with `named_audio_outputs` and no top-level audio, one entry per stem, named
 * by whatever the loader produced rather than a fixed vocals/drums/bass/other.
 */
export interface TaskResult {
  audio?: string;
  sample_rate?: number;
  channels?: number;
  named_audio_outputs?: TaskAudio[];
  /** Speech recognition answers with text instead of audio. */
  text?: string;
  language?: string;
  segments?: unknown;
  timing?: Record<string, number>;
}

/** Pull the human part out of audio.cpp's `{"error":{"message":…}}` body. */
function extractError(text: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } };
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // Not JSON — the raw body is the best we have.
  }
  return text.slice(0, 400);
}

/**
 * What to add when a request fails on a word the model does not take.
 *
 * "unsupported OmniVoice instruct items: '语速偏快'" is a precise message and a
 * dead end: the words came from a 演绎 preset written for a different family,
 * and the fix is picking from OmniVoice's own list. Naming that list is the
 * difference between a report and a way out. Other failures get no hint.
 */
function instructHint(detail: string): string {
  if (!/unsupported OmniVoice instruct items/i.test(detail)) return "";
  return (
    "（OmniVoice 的「演绎」指令只认它自己的词：性别（男/女）、年龄（儿童/少年/青年/中年/老年）、" +
    "音调（极低/偏低/中等/偏高/极高音调）、口音（american accent 等）或中文方言（四川话等）、耳语；" +
    "每组选一个，口音和方言不能同时用。在「演绎」卡里点选，别写「语速偏快」这种句子——" +
    "它来自别的模型，OmniVoice 不认。）"
  );
}

export class AudioCppRuntime {
  /** How free disk space is measured before a package install. Replaced by
   *  tests. */
  freeBytes: FreeBytesFn = freeBytesAt;
  private running: RunningServer | null = null;
  private starting: Promise<RunningServer> | null = null;
  private lastUsed = Date.now();
  /** Cached negative result, so a machine without management doesn't pay a
   *  spawn-and-time-out on every status refresh. Cleared by `reconfigure()`. */
  private unavailable: UnavailableReason | null = null;

  /**
   * Forget what we learned about the binary.
   *
   * Called when the mode or the models root changes: the user may have just
   * pointed us at a different audio.cpp, and the running process is bound to
   * the old one's root.
   */
  async reconfigure(): Promise<void> {
    this.unavailable = null;
    await this.stop();
  }

  async capability(): Promise<ManagementCapability> {
    if (this.unavailable !== null) {
      return { available: false, reason: this.unavailable, serverPath: null };
    }
    if ((await findBinary()) === null) {
      return { available: false, reason: "no-binary", serverPath: null };
    }
    const server = await findServerBinary();
    if (server === null) {
      return { available: false, reason: "no-server", serverPath: null };
    }
    return { available: true, reason: null, serverPath: server };
  }

  get isRunning(): boolean {
    return this.running !== null;
  }

  touch(): void {
    this.lastUsed = Date.now();
  }

  /**
   * Base URL of a server serving `modelsRoot`, starting one if needed.
   *
   * Returns null rather than throwing when management simply isn't available
   * on this install — that is an expected configuration, not a failure, and
   * every caller has a legacy path to fall back to.
   */
  async ensureRunning(modelsRoot: string, backend: string | null): Promise<string | null> {
    return (await this.ensureServer(modelsRoot, backend))?.baseUrl ?? null;
  }

  private async ensureServer(
    modelsRoot: string,
    backend: string | null,
  ): Promise<RunningServer | null> {
    if (this.running && this.running.modelsRoot === modelsRoot) {
      this.lastUsed = Date.now();
      return this.running;
    }
    // Pointed somewhere else since it started — the models root is set once,
    // at startup, so a new root means a new process.
    if (this.running) await this.stop();

    if (this.starting) {
      const r = await this.starting;
      this.lastUsed = Date.now();
      return r;
    }

    const cap = await this.capability();
    if (!cap.available || cap.serverPath === null) {
      this.unavailable = cap.reason;
      return null;
    }

    this.starting = this.start(cap.serverPath, modelsRoot, backend);
    try {
      const r = await this.starting;
      this.running = r;
      this.lastUsed = Date.now();
      return r;
    } catch (exc) {
      // A server that won't start is indistinguishable, from here, from one
      // built without management. Remember it so we stop retrying, and let
      // the caller use the downloader that does work.
      this.unavailable = "no-management";
      log(`audio.cpp management unavailable: ${String(exc)}`);
      return null;
    } finally {
      this.starting = null;
    }
  }

  private async start(
    binaryPath: string,
    modelsRoot: string,
    backend: string | null,
  ): Promise<RunningServer> {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const args = [
      // `--ui` without `--config` is audio.cpp's documented "native
      // model-management host" mode, and it is the only way to get the
      // management endpoints: `--no-ui` is rejected outright unless a
      // `--config` is supplied. The embedded WebUI comes along with it, but it
      // is bound to 127.0.0.1 on a port we picked and never linked to.
      "--ui",
      "--ui-management",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
    ];
    if (backend) args.push("--backend", backend);

    const proc = spawn(binaryPath, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      // The runtime DLLs sit beside the binary; on Windows they are found
      // relative to the working directory of the process that loads them.
      cwd: dirname(binaryPath),
    });

    const stderrTail: string[] = [];
    const onOutput = (chunk: Buffer) => {
      const lines = chunk.toString("utf-8").split(/\r?\n/).filter(Boolean);
      stderrTail.push(...lines);
      if (stderrTail.length > 40) stderrTail.splice(0, stderrTail.length - 40);
    };
    proc.stdout.on("data", onOutput);
    proc.stderr.on("data", onOutput);

    let exited: { code: number | null } | null = null;
    proc.on("exit", (code) => {
      exited = { code };
      if (this.running?.proc === proc) this.running = null;
    });

    try {
      const health = await this.waitForHealth(baseUrl, () => exited, stderrTail);
      // The management endpoints are an opt-in build flag upstream
      // (-DAUDIOCPP_BUILD_NATIVE_MODEL_MANAGER=ON), and /health says outright
      // whether this build has them. Much better than discovering it from a
      // 404 partway through someone's download.
      if (health.ui_management !== true) {
        throw new ModelError(
          "this audiocpp_server was built without the native model manager " +
            "(--ui-management is inert), so downloads fall back to Audream's own.",
        );
      }
      await this.setModelsRoot(baseUrl, modelsRoot);
    } catch (exc) {
      proc.kill();
      throw exc;
    }

    return { proc, baseUrl, binaryPath, modelsRoot, stderrTail, resident: new Set() };
  }

  private async waitForHealth(
    baseUrl: string,
    getExited: () => { code: number | null } | null,
    stderrTail: string[],
  ): Promise<Health> {
    const deadline = Date.now() + HEALTH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const exited = getExited();
      if (exited) {
        throw new ModelError(
          `audiocpp_server exited (code ${exited.code}) before it became ready.\n\n` +
            stderrTail.slice(-15).join("\n"),
        );
      }
      try {
        const resp = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
        if (resp.ok) return (await resp.json()) as Health;
      } catch {
        // Not up yet — keep polling.
      }
      await new Promise((r) => setTimeout(r, HEALTH_POLL_MS));
    }
    throw new ModelError(
      `audiocpp_server did not become ready within ${HEALTH_TIMEOUT_MS / 1000}s.\n\n` +
        stderrTail.slice(-15).join("\n"),
    );
  }

  /**
   * Point the server at our packages folder.
   *
   * This is the hinge of the whole arrangement: in managed mode it is our own
   * `<base>/models/audiocpp`, and in external mode it is the user's audio.cpp
   * models folder — at which point both installs are managing one directory
   * and finally agree about what is installed.
   */
  private async setModelsRoot(baseUrl: string, modelsRoot: string): Promise<void> {
    const resp = await fetch(`${baseUrl}/v1/ui/models-root`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: modelsRoot }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    if (!resp.ok) {
      throw new ModelError(
        `audiocpp_server refused models root '${modelsRoot}' (HTTP ${resp.status}). ` +
          `Check the folder exists and is writable.`,
      );
    }
  }

  /* ------------------------------------------------------------- requests */

  /** A management call against the running server, or null if unavailable. */
  async request<T>(
    modelsRoot: string,
    backend: string | null,
    path: string,
    init?: { method?: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<T | null> {
    const server = await this.ensureServer(modelsRoot, backend);
    if (server === null) return null;
    return await this.send<T>(server, path, init);
  }

  private async send<T>(
    server: RunningServer,
    path: string,
    init?: { method?: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<T | null> {
    this.lastUsed = Date.now();
    const resp = await fetch(`${server.baseUrl}${path}`, {
      method: init?.method ?? "GET",
      headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init?.signal ?? AbortSignal.timeout(init?.timeoutMs ?? CALL_TIMEOUT_MS),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new ModelError(
        `audio.cpp management call ${path} failed (HTTP ${resp.status})${
          text ? `: ${extractError(text)}` : ""
        }`,
      );
    }
    if (resp.status === 204) return null;
    return (await resp.json()) as T;
  }

  /* -------------------------------------------------------------- packages */

  /**
   * Install one package through audio.cpp's own package manager.
   *
   * Returns false when this install has no management support, which is the
   * caller's cue to fall back to Audream's downloader rather than fail. Any
   * other problem — a package the runtime rejects, a download that dies — is
   * thrown, because at that point delegation *was* the path taken and a silent
   * fallback would just download the same broken thing twice.
   */
  async installPackage(
    packageId: string,
    modelsRoot: string,
    backend: string | null,
    progress?: (fraction: number, message: string) => void,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const started = await this.request<InstallStatus>(modelsRoot, backend, "/v1/ui/models/install", {
      method: "POST",
      body: { id: packageId },
    });
    if (started === null) return false;

    try {
      await this.pollInstall(packageId, modelsRoot, backend, progress, signal);
    } catch (exc) {
      // Whatever went wrong — the user cancelled (the progress callback throws
      // CancelledJob), the runtime failed, the poll died — an install still
      // queued on the other side would keep pulling gigabytes and leave
      // staging files behind. Stopping is cheap and safe if it already ended.
      await this.stopInstall(packageId, modelsRoot, backend);
      throw exc;
    }
    return true;
  }

  private async pollInstall(
    packageId: string,
    modelsRoot: string,
    backend: string | null,
    progress?: (fraction: number, message: string) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const rate = new TransferRate();
    let spaceChecked = false;
    for (;;) {
      if (signal?.aborted) throw new ModelError("Download cancelled");

      const status = await this.request<InstallStatus>(
        modelsRoot,
        backend,
        `/v1/ui/models/install-status?id=${encodeURIComponent(packageId)}`,
      );
      if (status === null) throw new ModelError("audio.cpp stopped reporting install status");

      // audio.cpp does the transfer here, so the size is only known once it
      // reports one. The first report that carries a total is the earliest
      // point to say "this will not fit"; throwing stops the install (see
      // installPackage) before most of it has been written.
      if (!spaceChecked && status.total_bytes > 0) {
        spaceChecked = true;
        try {
          await assertDiskSpace({
            path: modelsRoot,
            neededBytes: status.total_bytes,
            alreadyBytes: status.downloaded_bytes,
            headroomBytes: MODEL_HEADROOM_BYTES,
            freeBytes: this.freeBytes,
          });
        } catch (exc) {
          throw new ModelError(exc instanceof Error ? exc.message : String(exc));
        }
      }

      if (progress) {
        // Prefer real byte counts; `progress_percent` is -1 until the runtime
        // knows a total, and a bar that starts at -1% helps nobody. Held
        // inside 5%-95% so it never claims done before the files are in place.
        const fraction =
          status.total_bytes > 0
            ? status.downloaded_bytes / status.total_bytes
            : Math.max(0, status.progress_percent) / 100;
        const detail =
          status.total_bytes > 0
            ? rate.line(status.downloaded_bytes, status.total_bytes)
            : status.message;
        progress(0.05 + 0.9 * Math.min(1, fraction), `Downloading — ${detail}`);
      }

      // exit_code is the only unambiguous "finished" signal: it stays -1 while
      // the job runs, whatever the state is called.
      if (status.exit_code >= 0 || status.finished_at_ms > 0) {
        if (status.exit_code === 0) return;
        throw new ModelError(
          `audio.cpp could not install ${packageId}: ${status.message || "unknown error"}`,
        );
      }
      await new Promise((r) => setTimeout(r, INSTALL_POLL_MS));
    }
  }

  async stopInstall(packageId: string, modelsRoot: string, backend: string | null): Promise<void> {
    await this
      .request(modelsRoot, backend, "/v1/ui/models/install/stop", {
        method: "POST",
        body: { id: packageId },
      })
      .catch(() => undefined);
  }

  /**
   * Remove one package precision through the runtime.
   *
   * Necessary rather than cosmetic now that several catalog entries share a
   * directory: deleting `ACE-Step1.5-GGUF` wholesale to remove the turbo build
   * would take the base build with it. audio.cpp deletes per package.
   */
  async deletePackage(
    packageId: string,
    modelsRoot: string,
    backend: string | null,
  ): Promise<boolean> {
    const done = await this.request(modelsRoot, backend, "/v1/ui/models/delete", {
      method: "POST",
      body: { id: packageId },
    });
    return done !== null;
  }

  /* ------------------------------------------------------------- inference */

  /**
   * Make a model resident.
   *
   * `id` is ours to choose and `path` is the weights we resolved, so Audream
   * keeps owning model identity — the runtime is being told what to hold, not
   * asked what it has.
   */
  async loadModel(
    req: {
      id: string;
      path: string;
      family: string;
      task: string;
      /** "offline" (audio.cpp's default) or "streaming"; one entry is one mode. */
      mode?: string;
      loadOptions?: Record<string, string>;
    },
    modelsRoot: string,
    backend: string | null,
  ): Promise<boolean> {
    const server = await this.ensureServer(modelsRoot, backend);
    if (server === null) return false;
    await this.send<{ loaded?: boolean }>(server, "/v1/models/load", {
      method: "POST",
      body: { ...req, load_options: req.loadOptions },
      timeoutMs: LOAD_TIMEOUT_MS,
    });
    // Recorded against the process that answered, not whichever is current
    // now: if this one was replaced while the load was in flight, the new one
    // must not be credited with a model it never saw.
    server.resident.add(req.id);
    return true;
  }

  async unloadModel(id: string, modelsRoot: string, backend: string | null): Promise<void> {
    this.running?.resident.delete(id);
    await this
      .request(modelsRoot, backend, "/v1/models/unload", { method: "POST", body: { id } })
      .catch(() => undefined);
  }

  /**
   * Whether `id` is loaded in the server process running right now.
   *
   * A model's own record of "I am resident" outlives the process it was
   * loaded into: a cancel, the idle stop, or a settings change pointing at a
   * different models folder all replace or end the process, and the next
   * request then reaches a server that answers "unknown model id". This is
   * how a model notices and loads itself again.
   */
  isResident(id: string): boolean {
    return this.running?.resident.has(id) ?? false;
  }

  /**
   * Run one inference request against a resident model.
   *
   * Returns null when management is unavailable, so the caller falls back to a
   * one-shot CLI invocation exactly as before.
   *
   * Cancellation is a blunt instrument here: audio.cpp exposes no per-request
   * cancel, so the only way to actually stop a generation is to kill the
   * process running it. That is what `progress.handle.cancelled` triggers
   * below — deliberate, and the cost is that the resident model dies with it
   * and the next request pays the load again. Cancelling is rare; paying eight
   * seconds on every generation was not.
   */
  async runTask(
    body: Record<string, unknown>,
    modelsRoot: string,
    backend: string | null,
    progress?: ProgressLike,
  ): Promise<TaskResult | null> {
    const baseUrl = await this.ensureRunning(modelsRoot, backend);
    if (baseUrl === null) return null;
    this.lastUsed = Date.now();

    const abort = new AbortController();
    let cancelled = false;
    // Poll rather than await a signal: the job system cancels by setting a
    // flag on the handle (see jobs.ts), and nothing pushes an event when it
    // flips.
    const watch = progress?.handle
      ? setInterval(() => {
          if (!progress.handle?.cancelled || cancelled) return;
          cancelled = true;
          abort.abort();
          void this.stop();
        }, CANCEL_POLL_MS)
      : null;

    try {
      // Audream calls these request_options (matching --request-option).
      // audio.cpp's generic task JSON parser reads them from `options`.
      // Sending request_options on the wire silently drops every family knob,
      // including Fish's required reference_text. Keep the translation here
      // so the HTTP API, MCP and CLI adapter share the Audream contract.
      const { request_options, ...request } = body;
      if (request_options !== undefined) request["options"] = request_options;
      const resp = await fetch(`${baseUrl}/v1/tasks/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal: abort.signal,
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        const detail = text ? `: ${extractError(text)}` : "";
        throw new ModelError(
          `audio.cpp could not run this request (HTTP ${resp.status})${detail}` +
            instructHint(detail),
        );
      }
      return (await resp.json()) as TaskResult;
    } catch (exc) {
      if (cancelled) throw new CancelledJob();
      throw exc;
    } finally {
      if (watch) clearInterval(watch);
    }
  }

  /**
   * Run one request through a resident *streaming* model, yielding each
   * event's audio (a base64 WAV) as audio.cpp produces it.
   *
   * Uses `/v1/tasks/stream` with `stream_format: "sse"`. `body` is the same
   * flat body `/v1/tasks/run` is sent, so voice, seed and request options
   * resolve exactly as they do for a finished read; `streamBody` reshapes it. The model must have been loaded with
   * `mode: "streaming"`; an offline entry is refused upstream.
   *
   * Returns null when management is unavailable (no server on this build).
   *
   * `signal` is how the caller says the listener went away. Aborting the
   * fetch alone may leave audio.cpp finishing a sentence nobody hears, and it
   * exposes no per-request cancel, so an abort before the stream completed
   * also stops the process — the same trade `runTask` makes on cancel.
   */
  async streamTask(
    body: Record<string, unknown>,
    modelsRoot: string,
    backend: string | null,
    signal: AbortSignal,
  ): Promise<AsyncGenerator<StreamTaskEvent> | null> {
    const baseUrl = await this.ensureRunning(modelsRoot, backend);
    if (baseUrl === null) return null;
    this.lastUsed = Date.now();

    const abort = new AbortController();
    const onAbort = () => abort.abort();
    if (signal.aborted) abort.abort();
    else signal.addEventListener("abort", onAbort, { once: true });

    let resp: Response;
    try {
      resp = await fetch(`${baseUrl}/v1/tasks/stream`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        // Upstream's documented shape for this route: the model id at the top,
        // the task fields under `request` (see audio.cpp app/server/api.md).
        body: JSON.stringify(streamBody(body)),
        signal: abort.signal,
      });
    } catch (exc) {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) throw new CancelledJob();
      throw exc;
    }
    if (!resp.ok || resp.body === null) {
      signal.removeEventListener("abort", onAbort);
      const text = await resp.text().catch(() => "");
      throw new ModelError(
        `audio.cpp could not stream this request (HTTP ${resp.status})` +
          (text ? `: ${extractError(text)}` : ""),
      );
    }

    const stream = resp.body;
    const isSse = (resp.headers.get("content-type") ?? "").includes("text/event-stream");
    return (async function* (runtime: AudioCppRuntime) {
      let finished = false;
      try {
        const messages = isSse
          ? sseMessages(stream as unknown as AsyncIterable<Uint8Array>)
          : jsonMessages(stream as unknown as AsyncIterable<Uint8Array>);
        for await (const parsed of messages) {
          runtime.lastUsed = Date.now();
          if (parsed["type"] === "task.stream.event") {
            const event = (parsed["event"] ?? {}) as Record<string, unknown>;
            const isFinal = event["is_final"] === true;
            const audios = eventAudio(event);
            if (!audios.length) yield { kind: "audio", audio: null, isFinal };
            for (const audio of audios) yield { kind: "audio", audio, isFinal };
          } else if (parsed["type"] === "task.stream.done") {
            finished = true;
            const result = (parsed["result"] ?? {}) as Record<string, unknown>;
            const timing = (result["timing"] ?? {}) as Record<string, unknown>;
            yield {
              kind: "done",
              ttftMs: typeof timing["ttft_ms"] === "number" ? timing["ttft_ms"] : null,
            };
          } else if ("error" in parsed) {
            throw new ModelError(`audio.cpp stream failed: ${extractError(JSON.stringify(parsed))}`);
          }
        }
        finished = true;
      } catch (exc) {
        if (signal.aborted) throw new CancelledJob();
        throw exc;
      } finally {
        signal.removeEventListener("abort", onAbort);
        if (!finished) {
          abort.abort();
          // Only kill the runtime if the listener actually left mid-read: a
          // stream that errored upstream has already stopped on its own.
          if (signal.aborted) await runtime.stop();
        }
      }
    })(this);
  }

  /**
   * Stream one TTS line over `/v1/audio/speech` (OpenAI-shaped SSE), yielding
   * raw 16-bit PCM as each chunk is made.
   *
   * Preferred over `streamTask` because it actually streams on the builds we
   * run: `/v1/tasks/stream` there holds every event until the line is done.
   * The catch is that its deltas carry no sample rate, so the caller has to
   * know it already (see `AudioCppModel.speakStream`).
   *
   * Cancellation works like `streamTask`: a listener leaving mid-stream stops
   * the process, since audio.cpp has no per-request cancel.
   */
  async streamSpeech(
    body: Record<string, unknown>,
    modelsRoot: string,
    backend: string | null,
    signal: AbortSignal,
  ): Promise<AsyncGenerator<StreamSpeechEvent> | null> {
    const baseUrl = await this.ensureRunning(modelsRoot, backend);
    if (baseUrl === null) return null;
    this.lastUsed = Date.now();
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    if (signal.aborted) abort.abort();
    else signal.addEventListener("abort", onAbort, { once: true });

    let resp: Response;
    try {
      resp = await fetch(`${baseUrl}/v1/audio/speech`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ ...body, response_format: "pcm", stream_format: "sse" }),
        signal: abort.signal,
      });
    } catch (exc) {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) throw new CancelledJob();
      throw exc;
    }
    if (!resp.ok || resp.body === null) {
      signal.removeEventListener("abort", onAbort);
      const text = await resp.text().catch(() => "");
      throw new ModelError(
        `audio.cpp could not stream this request (HTTP ${resp.status})` +
          (text ? `: ${extractError(text)}` : ""),
      );
    }
    const stream = resp.body as unknown as AsyncIterable<Uint8Array>;
    return (async function* (runtime: AudioCppRuntime) {
      let finished = false;
      try {
        for await (const msg of sseMessages(stream)) {
          runtime.lastUsed = Date.now();
          if (msg["type"] === "speech.audio.delta" && typeof msg["audio"] === "string") {
            yield { kind: "pcm", pcm: Buffer.from(msg["audio"], "base64") };
          } else if (msg["type"] === "speech.audio.done") {
            finished = true;
            const timing = (msg["timing"] ?? {}) as Record<string, unknown>;
            yield {
              kind: "done",
              ttftMs: typeof timing["ttft_ms"] === "number" ? timing["ttft_ms"] : null,
            };
          } else if ("error" in msg) {
            throw new ModelError(`audio.cpp stream failed: ${extractError(JSON.stringify(msg))}`);
          }
        }
        finished = true;
      } catch (exc) {
        if (signal.aborted) throw new CancelledJob();
        throw exc;
      } finally {
        signal.removeEventListener("abort", onAbort);
        if (!finished) {
          abort.abort();
          if (signal.aborted) await runtime.stop();
        }
      }
    })(this);
  }

  /* -------------------------------------------------------------- shutdown */

  /** Called by the same 30s tick that drives `ModelManager.maybeAutoUnload`. */
  async maybeAutoStop(idleMinutes: number): Promise<boolean> {
    if (idleMinutes <= 0 || this.running === null) return false;
    if (Date.now() - this.lastUsed < idleMinutes * 60_000) return false;
    await this.stop();
    return true;
  }

  async stop(): Promise<void> {
    const r = this.running;
    this.running = null;
    if (!r) return;
    await new Promise<void>((resolve) => {
      r.proc.once("exit", () => resolve());
      r.proc.kill();
      setTimeout(resolve, 3_000).unref();
    });
  }
}

function log(message: string): void {
  process.stderr.write(`${message}\n`);
}

/** `{ model, family, ...fields }` → `{ model, stream_format, request: fields }`. */
export function streamBody(body: Record<string, unknown>): Record<string, unknown> {
  const { model, family: _family, ...request } = body;
  return { model, stream_format: "sse", request };
}

/** SSE `data:` payloads as parsed messages, up to `[DONE]`. */
async function* sseMessages(body: AsyncIterable<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  for await (const data of sseData(body)) {
    if (data === "[DONE]") return;
    try {
      yield JSON.parse(data) as Record<string, unknown>;
    } catch {
      // A line that isn't JSON carries nothing we can play.
    }
  }
}

/**
 * The one-body answer, as the same messages SSE would have sent.
 *
 * Some audio.cpp builds ignore `stream_format: "sse"` on `/v1/tasks/stream`
 * and send `{ events, result }` once the run is over (seen on the build the
 * dev machine runs). Nothing arrives early that way, but the audio is the
 * same, so it is played rather than refused.
 */
async function* jsonMessages(body: AsyncIterable<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const parts: Buffer[] = [];
  for await (const chunk of body) parts.push(Buffer.from(chunk));
  const text = Buffer.concat(parts).toString("utf8");
  const parsed = JSON.parse(text) as Record<string, unknown>;
  if ("error" in parsed) throw new ModelError(`audio.cpp stream failed: ${extractError(text)}`);
  for (const event of (parsed["events"] as unknown[] | undefined) ?? []) {
    yield { type: "task.stream.event", event };
  }
  yield { type: "task.stream.done", result: parsed["result"] ?? {} };
}

/**
 * An event's audio, wherever this build put it: `audio` at the top, or one
 * entry per chunk in `named_audio_outputs` (Supertonic, on the dev build).
 */
export function eventAudio(event: Record<string, unknown>): string[] {
  if (typeof event["audio"] === "string") return [event["audio"]];
  const named = event["named_audio_outputs"];
  if (!Array.isArray(named)) return [];
  return named
    .map((o) => (o as { audio?: unknown }).audio)
    .filter((a): a is string => typeof a === "string");
}

/**
 * The `/v1/tasks/run`-style TTS body as a `/v1/audio/speech` body.
 *
 * The speech route reads the text as `input` and a built-in voice as
 * `voice`; everything that isn't a named field goes in `options`, which is
 * where the task route puts steps and cfg too.
 */
export function speechBody(body: Record<string, unknown>): Record<string, unknown> {
  const options = { ...((body["options"] as Record<string, string> | undefined) ?? {}) };
  if (body["num_inference_steps"] !== undefined) {
    options["num_inference_steps"] = String(body["num_inference_steps"]);
  }
  if (body["guidance_scale"] !== undefined) options["guidance_scale"] = String(body["guidance_scale"]);
  const out: Record<string, unknown> = { model: body["model"], input: body["text"] };
  if (body["voice_id"] !== undefined) out["voice"] = body["voice_id"];
  if (body["voice_ref"] !== undefined) out["voice_ref"] = body["voice_ref"];
  if (body["seed"] !== undefined) out["seed"] = body["seed"];
  if (Object.keys(options).length) out["options"] = options;
  return out;
}
