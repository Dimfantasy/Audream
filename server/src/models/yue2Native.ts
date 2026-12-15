/**
 * The native YuE2 engine — `yue2.cpp`'s `yue-server` — as a second engine for
 * models whose family ships one.
 *
 * Why a second engine at all: audio.cpp's `yue2` loader runs the same backbone
 * and returns audio, but it does not hand back the ABC score the model wrote,
 * and it ignores the score on the way in. The native engine's whole point is
 * the score: the model plans symbols first (melody + chords, or melody only,
 * or none), the plan is a text document the user can read and edit, and it
 * comes back with the render. That is what makes "keep the composition, change
 * the performance" possible.
 *
 * This is not a `GenerationModel`: it is a helper `AudioCppModel.generate()`
 * delegates to when the request names this engine. The model entry, its
 * licence, its download and its file layout stay audio.cpp's; only the
 * inference process differs.
 *
 * Where things live (all overridable):
 *
 *   AUDREAM_YUE2_BIN        yue-server.exe
 *                           default: <install>/tools/yue2-cpp, the engine root
 *                           every other engine lives in (see engines.ts)
 *   AUDREAM_YUE2_MODEL_DIR  folder holding the native GGUFs
 *                           default: <models>/yue2-native, else
 *                           <root>/data/models/yue2-native
 *   AUDREAM_YUE2_PORT       loopback port, default 8097
 *
 * The native weights are a different package from audio.cpp's (`BF16` backbone
 * + F32 VAE, not the q8 audio.cpp layout), so a machine can have one, both or
 * neither. `nativeEngineState()` is what the model card reports.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { concatAudio, decodeWav, frameCount, resampleAudio, trimRange, type Audio } from "../audio/dsp.js";
import { getConfig, MAX_LORA_MOUNTS } from "../config.js";
import { assertDownloadable, downloadToFile, fmtBytes, XetBlockedError } from "../download.js";
import { envVar } from "../env.js";
import { CancelledJob, ModelError } from "../errors.js";
import { getLogger } from "../logging.js";
import { findInstalled } from "./lora.js";
import {
  HF_HOST,
  HF_MIRROR_HOST,
  listRepoWeights,
  weightsUrl,
  type DownloadSource,
  type WeightsLocation,
} from "./hubSource.js";
import { chosenBinary } from "./yue2Engine.js";
import { loraAdaptersDir } from "./lora.js";
import type { GenerateOptions } from "./types.js";

const log = getLogger("audream.yue2native");

export const YUE2_BIN_ENV = "AUDREAM_YUE2_BIN";
export const YUE2_MODEL_DIR_ENV = "AUDREAM_YUE2_MODEL_DIR";
export const YUE2_PORT_ENV = "AUDREAM_YUE2_PORT";

/** One backbone quant of the same YuE2 model, as the hub publishes it. */
export interface NativeBackbone {
  id: string;
  /** What the picker calls it. Sizes are the hub's own. */
  label: string;
  file: string;
  bytes: number;
  /** Rough VRAM this quant wants, for the label. */
  vram: string;
}

/**
 * The backbones published for this engine. They are the same model at three
 * precisions — one of them is enough, and the lighter ones are what a 7–8 GB
 * card can actually hold. Before this the app only ever fetched the BF16
 * file, so a small card was told "7.2 GB" and nothing else.
 *
 * Q5_K_M used to be a fourth choice and is gone on purpose: it saves 320 MB
 * over Q6_K and costs the most audible quality of the set, so there was no
 * card it made sense on. The file is still on the hub; the app no longer
 * offers it, and picking it in a saved setting falls back to Q8_0.
 */
export const NATIVE_BACKBONES: readonly NativeBackbone[] = [
  {
    id: "bf16",
    label: "BF16 原始权重（最准，显存最吃）",
    file: "YuE2-3B-BF16.gguf",
    bytes: 7_166_072_352,
    vram: "12 GB+",
  },
  {
    id: "q8_0",
    label: "Q8_0 接近无损（推荐）",
    file: "YuE2-3B-Q8_0.gguf",
    bytes: 3_810_232_064,
    vram: "8 GB",
  },
  {
    id: "q6_k",
    label: "Q6_K 均衡",
    file: "YuE2-3B-Q6_K.gguf",
    bytes: 2_943_331_072,
    vram: "7 GB",
  },
];

export const DEFAULT_BACKBONE_ID = "q8_0";

const VAE_FILE = "YuE2-Vae-F32.gguf";
const VAE_BYTES = 530_497_344;
const TRANSCRIBER_FILE = "SheetSage2-F32.gguf";
/**
 * The audio→semantic-codes head (Mothersuperior's tokenizer, a head on the
 * MERT beside it). Optional: without it the engine simply has no `/tokenize`
 * route, which is what a take the app did not generate needs before it can be
 * continued.
 */
const TOKENIZER_FILE = "yue2-mothersuperior-realaudio-tokenizer-v4-F32.gguf";
const NATIVE_BIN_NAME = "yue-server.exe";
const DEFAULT_PORT = 8097;

/** The backbone the user picked, falling back to the recommended one. */
export function backboneById(id: string | null | undefined): NativeBackbone {
  return (
    NATIVE_BACKBONES.find((b) => b.id === id) ??
    NATIVE_BACKBONES.find((b) => b.id === DEFAULT_BACKBONE_ID)!
  );
}

/** The backbone setting, if the config is up (tests and the CLI may not be). */
function configuredBackbone(): NativeBackbone {
  let id: string | null = null;
  try {
    id = getConfig().settings.yue2_native_backbone ?? null;
  } catch {
    /* config not constructed yet */
  }
  return backboneById(id);
}

export interface NativeEnginePaths {
  bin: string;
  modelDir: string;
  model: string;
  /** Which quant the engine will load (`NativeBackbone.id`). */
  backbone: string;
  vae: string;
  /** Optional: enables the engine's recording→score route. The studio does not
   *  use it yet, but starting the server with it costs nothing. */
  transcriber: string | null;
  /** Optional: enables `/tokenize`, which turns a recording into the semantic
   *  stream a continuation needs. */
  tokenizer: string | null;
  port: number;
  /** Why the engine cannot run, or null when it can. */
  missing: string | null;
}

/**
 * Candidate roots a copy of Audream keeps `tools\yue2-cpp` under, nearest
 * first:
 *
 *   - the executable's own directory — an installed app carries `node.exe`
 *     beside `Audream.exe`, and the installer stages the engine at
 *     `<root>\tools\yue2-cpp`;
 *   - two levels above the server's working directory — `<root>\server` in a
 *     checkout, `<root>\app\server` in an installed app;
 *   - the parent of the data directory, which is what this engine used to
 *     assume and still has to work for anyone who moved the data folder.
 *
 * Resolving through this list is what makes a copied folder work on another
 * machine, where the data directory may be the default `%USERPROFILE%\.audream`
 * and the old single guess would look for the engine under the user's home.
 */
function engineRoots(): string[] {
  const roots = [dirname(process.execPath), resolve(process.cwd(), "..", "..")];
  try {
    roots.push(dirname(getConfig().paths.root));
  } catch {
    /* config not built yet (tests, CLI before startup) */
  }
  return [...new Set(roots)];
}

function engineBinIn(root: string): string {
  return join(root, "tools", "yue2-cpp", NATIVE_BIN_NAME);
}

/**
 * Every place a `yue-server.exe` may be, best first.
 *
 * The canonical one is `<engine root>/yue2-cpp` — see `engines.ts` — which for
 * a desktop install is `<install>/tools/yue2-cpp`, the folder the installer
 * fills and the folder every other engine now lives in. The rest is how an
 * older build worked it out, so a data directory or a copied app from before
 * this rule still starts.
 */
function engineBinCandidates(): string[] {
  const list: string[] = [];
  try {
    list.push(join(getConfig().paths.engines, "yue2-cpp", NATIVE_BIN_NAME));
    list.push(join(getConfig().paths.base, "bin", "yue2-cpp", NATIVE_BIN_NAME));
  } catch {
    /* config not built yet (tests, CLI before startup) */
  }
  for (const root of engineRoots()) list.push(engineBinIn(root));
  return [...new Set(list)];
}

function firstExisting(paths: string[]): string {
  return paths.find((path) => existsSync(path)) ?? paths[0]!;
}

/** Where the native engine is on this machine, and whether it is complete. */
export function nativeEnginePaths(): NativeEnginePaths | null {
  let modelsDir: string;
  try {
    modelsDir = getConfig().paths.models;
  } catch {
    return null;
  }
  // Where the weights live, in order of authority:
  //   1. an explicit override;
  //   2. `<data dir>/models/yue2-native` — the folder the download writes to
  //      and the model manager counts as this install's weights.
  // There used to be a third guess — `<some root>/data/models/yue2-native`,
  // for a copied folder — and it was dropped: `paths.models` already *is*
  // `<install>/data/models` on a desktop install, so that guess only ever
  // matched an unrelated folder further up the tree. Seen in the wild: a
  // checkout run two levels below the real install happily reported the real
  // install's weights as its own.
  const modelDirs = [
    ...(envVar(YUE2_MODEL_DIR_ENV) ? [envVar(YUE2_MODEL_DIR_ENV) as string] : []),
    join(modelsDir, "yue2-native"),
  ];
  // A directory that exists but is empty is not where the weights are — the
  // download creates it before the first byte arrives — so prefer the one that
  // actually holds a backbone. Any quant counts: which one was downloaded is
  // the user's call, not a reason to say the engine has no weights.
  const holdsBackbone = (dir: string) =>
    NATIVE_BACKBONES.some((b) => existsSync(join(dir, b.file)));
  const modelDir = modelDirs.find(holdsBackbone) ?? modelDirs[0];

  const bin = envVar(YUE2_BIN_ENV) ?? chosenBinary() ?? firstExisting(engineBinCandidates());
  const rawPort = envVar(YUE2_PORT_ENV);
  const port = rawPort && /^\d+$/.test(rawPort) ? Number(rawPort) : DEFAULT_PORT;

  // The configured quant when it is on disk; otherwise whichever quant is,
  // most precise first. A saved "q8_0" on a machine that has BF16 must load
  // the BF16 it finds rather than report the engine as missing.
  const configured = configuredBackbone();
  const installedBackbones = NATIVE_BACKBONES.filter((b) => existsSync(join(modelDir, b.file)));
  const backbone =
    installedBackbones.find((b) => b.id === configured.id) ?? installedBackbones[0] ?? configured;

  const model = join(modelDir, backbone.file);
  const vae = join(modelDir, VAE_FILE);
  const transcriber = join(modelDir, TRANSCRIBER_FILE);
  const tokenizer = join(modelDir, TOKENIZER_FILE);

  const missing: string[] = [];
  if (!existsSync(bin)) missing.push(`engine binary (${bin})`);
  if (!existsSync(model)) missing.push(backbone.file);
  if (!existsSync(vae)) missing.push(VAE_FILE);

  return {
    bin,
    modelDir,
    model,
    backbone: backbone.id,
    vae,
    transcriber: existsSync(transcriber) ? transcriber : null,
    tokenizer: existsSync(tokenizer) ? tokenizer : null,
    port,
    missing: missing.length ? missing.join(", ") : null,
  };
}

/** What the model card says about the native engine. */
export function nativeEngineState(): { available: boolean; reason: string | null } {
  const paths = nativeEnginePaths();
  if (!paths) return { available: false, reason: "还没有数据目录" };
  if (paths.missing) {
    // Where to get it, not just what is missing: this line is shown on the
    // composer, and "Not installed: X.gguf" left nowhere to go.
    return {
      available: false,
      reason: `权重还没下载（缺 ${paths.missing}）。在 设置 → 模型与引擎 → 引擎模型 里下载。`,
    };
  }
  return { available: true, reason: null };
}

/* ----------------------------------------------------- the weight package */

/**
 * The native engine's weights are a package of its own, not audio.cpp's
 * quantised one: a backbone GGUF plus an F32 VAE, both published under the
 * names below. audio.cpp's `Yue2-3B-GGUF` package cannot stand in for either —
 * its tokenizer lives in a sidecar JSON the native engine never reads (it
 * demands one inside the GGUF), and its F16 VAE loads but then kills the
 * decoder at the first frame.
 *
 * Source: `Serveurperso/YuE2-GGUF` on Hugging Face (CC BY-NC 4.0, not gated),
 * plus a byte-identical copy this project publishes on ModelScope — see
 * `NATIVE_PACKAGE_REPO_MS`.
 * Its file list is exactly the quants `NATIVE_BACKBONES` names, plus one VAE:
 *
 *   YuE2-3B-BF16.gguf 7.17 GB   YuE2-3B-Q8_0.gguf 3.81 GB
 *   YuE2-3B-Q6_K.gguf 2.94 GB   YuE2-Vae-F32.gguf 530 MB
 *   (MERT-v2 / SheetSage2 / tokenizer are unused here)
 */
export const NATIVE_PACKAGE_REPO = "Serveurperso/YuE2-GGUF";

/**
 * The same files on ModelScope (魔搭), published under this project's own
 * namespace because the Hugging Face repo has no ModelScope counterpart:
 * `Serveurperso/YuE2-GGUF` 404s there, and hf-mirror.com only forwards the
 * origin, so a mainland network had exactly one slow route to 7.7 GB.
 *
 * The mirror is a byte-for-byte copy of the upstream GGUFs (same names, sizes
 * and sha256, CC BY-NC 4.0, attribution on the model card), and it is what the
 * 魔搭 preference should actually use for this package. ModelScope's CDN is
 * reachable directly and measured about 4x the throughput of the mirror host
 * from this network, which is the whole point of publishing it.
 *
 * Kept as a fallback rather than the only source: a self-published repo can be
 * renamed or deleted, and that must never leave the engine unable to install.
 */
export const NATIVE_PACKAGE_REPO_MS = "catterda/YuE2-3B-GGUF";

/** The files one download pulls: the chosen backbone and the VAE. */
export function nativePackageFiles(
  backboneId?: string | null,
): { name: string; bytes: number }[] {
  const backbone = backboneById(backboneId ?? configuredBackbone().id);
  return [
    { name: backbone.file, bytes: backbone.bytes },
    { name: VAE_FILE, bytes: VAE_BYTES },
  ];
}

export interface NativePackageInfo {
  /** A backbone and the VAE are on disk, so the engine can run. */
  installed: boolean;
  /** The backbone's bytes plus the VAE's — what a fresh install downloads. */
  bytes_total: number;
  bytes_present: number;
  files: { name: string; bytes: number; present: boolean }[];
  /** Where the files live (or would). */
  dir: string;
  /** The engine binary is present too, so the model can actually run. */
  engine_binary: boolean;
  /** Every quant the hub publishes, with what this machine has. */
  backbones: (NativeBackbone & { present: boolean })[];
  /** The quant the engine loads here (configured when installed, else the best one present). */
  selected: string;
}

function sizeOnDisk(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

export function nativePackageInfo(): NativePackageInfo | null {
  const paths = nativeEnginePaths();
  if (!paths) return null;
  const backbones = NATIVE_BACKBONES.map((b) => ({
    ...b,
    present: sizeOnDisk(join(paths.modelDir, b.file)) > 0,
  }));
  const anyBackbone = backbones.find((b) => b.present) ?? null;
  const vaeSize = sizeOnDisk(join(paths.modelDir, VAE_FILE));
  const configured = backboneById(configuredBackbone().id);
  const backbone = anyBackbone
    ? (backbones.find((b) => b.id === paths.backbone && b.present) ?? anyBackbone)
    : { ...configured, present: false };
  return {
    installed: anyBackbone !== null && vaeSize > 0,
    bytes_total: backbone.bytes + VAE_BYTES,
    bytes_present: backbones.reduce((sum, b) => sum + (b.present ? b.bytes : 0), 0) + vaeSize,
    files: [
      { name: backbone.file, bytes: backbone.bytes, present: backbone.present },
      { name: VAE_FILE, bytes: VAE_BYTES, present: vaeSize > 0 },
    ],
    dir: paths.modelDir,
    engine_binary: existsSync(paths.bin),
    backbones,
    selected: backbone.id,
  };
}

/**
 * The transcriber head's companion: the engine opens it beside
 * `SheetSage2-F32.gguf` by a name compiled into its own binary, so this module
 * never passes it and no constant existed. It is still 2.4 GB of the package
 * (its only reader is the transcriber), so deleting the weights has to take it.
 */
const MERT_FILE = "MERT-v2-FullSong-F32.gguf";

/**
 * Delete the native engine's weights: every backbone, the VAE and the two
 * optional heads. The engine binary stays — it is the app's, not a download.
 *
 * Files are removed by name rather than emptying `modelDir`, because the folder
 * can be pointed anywhere with `AUDREAM_YUE2_MODEL_DIR`; only what this module
 * knows it wrote is touched. `.part` files go too, so a cancelled transfer does
 * not leave gigabytes with no row to find them by.
 */
export async function removeNativePackage(): Promise<{ files: string[]; bytes: number }> {
  const paths = nativeEnginePaths();
  const removed: string[] = [];
  let bytes = 0;
  if (!paths) return { files: removed, bytes };
  const names = [
    ...NATIVE_BACKBONES.map((b) => b.file),
    VAE_FILE,
    TRANSCRIBER_FILE,
    MERT_FILE,
    TOKENIZER_FILE,
  ];
  for (const name of names) {
    for (const suffix of ["", ".part", ".part.meta"]) {
      const file = join(paths.modelDir, `${name}${suffix}`);
      const size = sizeOnDisk(file);
      if (size === 0) continue;
      try {
        await rm(file, { force: true });
        bytes += size;
        if (suffix === "") removed.push(name);
      } catch {
        // Locked by a running engine: the rest still goes, and the caller
        // reports what was actually removed rather than claiming success.
      }
    }
  }
  return { files: removed, bytes };
}

export interface NativePackageProgress {
  (fraction: number, message?: string): void;
}/**
 * Where the package is fetched from, best source first.
 *
 * Three places now hold the same two files: the origin on huggingface.co, its
 * mirror host, and the ModelScope copy this project publishes. The preference
 * decides the order — and the other two stay behind it as retries, because a
 * failed transfer used to be a failed install.
 *
 * Before the ModelScope copy existed, a 魔搭 preference could only mean "the
 * origin is out of reach", so the mirror went first; the transfer then sat at
 * 0% on any machine that had picked it. That is what this list fixes.
 */
export function nativePackageHosts(preference: DownloadSource): WeightsLocation[] {
  const scope: WeightsLocation = {
    source: "modelscope",
    repo: NATIVE_PACKAGE_REPO_MS,
    host: null,
    glob: null,
  };
  const origin: WeightsLocation = {
    source: "hf",
    repo: NATIVE_PACKAGE_REPO,
    host: HF_HOST,
    glob: null,
  };
  const mirror: WeightsLocation = { ...origin, host: HF_MIRROR_HOST };
  if (preference === "modelscope") return [scope, mirror, origin];
  if (preference === "hf-mirror") return [mirror, origin, scope];
  return [origin, mirror, scope];
}

/**
 * Every other place the same file lives, for the retry after a failed
 * transfer. `tried` is skipped so a host is never asked twice, and the order
 * follows the preference list, so the retry goes down the list rather than
 * bouncing between two hosts.
 */
export function alternatePackageUrls(
  name: string,
  tried: string,
  hosts: WeightsLocation[],
): string[] {
  const urls: string[] = [];
  for (const host of hosts) {
    const url = weightsUrl(host, name);
    if (url !== tried && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

/**
 * Hosts a pasted YuE2 weight link may come from: the two Hugging Face spellings
 * this engine already downloads from, ModelScope, and whatever accelerator is
 * configured in Settings → 模型与引擎 (`AUDREAM_ENGINE_HOSTS` adds another).
 *
 * The file name check alone says nothing about who serves the bytes, and these
 * bytes are parsed by ggml inside a native process — so the host is part of the
 * trust decision, not an afterthought.
 */
export const WEIGHT_HOSTS_ENV = "AUDREAM_ENGINE_HOSTS";

export function allowedWeightHosts(): Set<string> {
  const hosts = new Set<string>([HF_HOST, HF_MIRROR_HOST, "modelscope.cn", "www.modelscope.cn"]);
  try {
    const prefix = getConfig().settings.accelerator_prefix?.trim() ?? "";
    if (prefix) hosts.add(new URL(prefix).host.toLowerCase());
  } catch {
    // Config not constructed yet: the hubs above are still allowed.
  }
  for (const raw of (envVar(WEIGHT_HOSTS_ENV) ?? "").split(",")) {
    const host = raw.trim().toLowerCase();
    if (host) hosts.add(host);
  }
  return hosts;
}

/**
 * Fetch the package into the engine's weight folder.
 *
 * `urls` are direct links the user pasted (their accelerator in front of the
 * hub's own), the same escape hatch the audio.cpp engine install has: a
 * network that cannot reach the hub can still install, the host has to be one
 * `allowedWeightHosts()` names, the file names in those links are checked
 * against the two this engine reads, and the byte count has to match the
 * published size.
 */
export async function downloadNativePackage(options: {
  preference: DownloadSource;
  token: string | null;
  urls?: string[] | null;
  /** Which quant to fetch; the configured one when omitted. */
  backbone?: string | null;
  progress?: NativePackageProgress;
}): Promise<void> {
  const paths = nativeEnginePaths();
  if (!paths) throw new ModelError("The yue2.cpp engine has no place to put its weights yet.");
  const dir = paths.modelDir;
  mkdirSync(dir, { recursive: true });

  const wanted = nativePackageFiles(options.backbone);
  const byName = new Map(wanted.map((file) => [file.name, file]));
  /** Every name a pasted link may carry: any quant, plus the VAE. A paste is
   *  how someone installs a quant the picker does not list — or the same
   *  files from their own mirror. */
  const anyName = new Map<string, { name: string; bytes: number }>([
    ...NATIVE_BACKBONES.map((b) => [b.file, { name: b.file, bytes: b.bytes }] as const),
    [VAE_FILE, { name: VAE_FILE, bytes: VAE_BYTES }] as const,
  ]);
  const parts: { name: string; url: string; size: number; sha256: string | null }[] = [];
  /** Every source the package lives on, preference first. Used both to read a
   *  listing and to retry a file when the source that answered the listing
   *  cannot deliver the bytes. */
  const packageHosts = nativePackageHosts(options.preference);

  const pasted = (options.urls ?? []).filter((url) => url.trim());
  if (pasted.length) {
    const hosts = allowedWeightHosts();
    for (const raw of pasted) {
      let parsed: URL;
      try {
        parsed = new URL(raw.trim());
      } catch {
        throw new ModelError(`"${raw}" 不是一个完整链接——必须以 https:// 开头。`);
      }
      if (parsed.protocol !== "https:") {
        // Remote links must be https; a loopback http server is what a local
        // mirror or a test run uses, and it can never leave this machine.
        const loopback = ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
        if (!(parsed.protocol === "http:" && loopback)) {
          throw new ModelError(`"${raw}" 不是 https——只接受 https 链接。`);
        }
      } else if (!hosts.has(parsed.hostname.toLowerCase())) {
        throw new ModelError(
          `"${raw}" 是从 ${parsed.hostname} 下载的。粘贴的权重链接只能来自 ` +
            `${HF_HOST}、${HF_MIRROR_HOST}、ModelScope，或「设置 → 模型与引擎」里填的加速前缀。`,
        );
      }
      const name = basename(decodeURIComponent(parsed.pathname));
      const known = anyName.get(name);
      if (!known) {
        throw new ModelError(
          `That link is for ${name}. This engine reads one of ${NATIVE_BACKBONES.map((b) => b.file).join(", ")} ` +
            `plus ${VAE_FILE}.`,
        );
      }
      parts.push({ name, url: parsed.toString(), size: known.bytes, sha256: null });
    }
    const backbones = parts.filter((part) => part.name !== VAE_FILE);
    if (backbones.length > 1) {
      throw new ModelError(
        `Paste one backbone, not ${backbones.length} — they are alternative versions of the same model.`,
      );
    }
    for (const file of byName.values()) {
      if (!parts.some((part) => part.name === file.name)) {
        throw new ModelError(`These links are missing ${file.name}. Paste it too, or drop the paste.`);
      }
    }
  } else {
    // Every source, in the order nativePackageHosts() decided: the listing is
    // read from the first one that answers, and the files are fetched from the
    // one it answered on — with the others kept for the retry below.
    const failures: string[] = [];
    let location: WeightsLocation | null = null;
    for (const candidate of packageHosts) {
      try {
        const listed = await listRepoWeights(candidate, options.token);
        const found: typeof parts = [];
        for (const file of listed) {
          const name = basename(file.path);
          const wanted = byName.get(name);
          if (!wanted) continue;
          found.push({
            name,
            url: weightsUrl(candidate, file.path),
            size: file.size || wanted.bytes,
            sha256: file.sha256,
          });
        }
        const missing = wanted.filter((f) => !found.some((p) => p.name === f.name));
        if (missing.length) {
          throw new Error(
            `${candidate.repo} no longer publishes ${missing.map((f) => f.name).join(", ")}`,
          );
        }
        parts.push(...found);
        location = candidate;
        break;
      } catch (exc) {
        failures.push(`${candidate.host ?? candidate.repo}: ${exc instanceof Error ? exc.message : String(exc)}`);
      }
    }
    if (location === null) {
      throw new ModelError(
        `Could not read the YuE2 weight package:\n${failures.join("\n")}\n\n` +
          `Check the network, switch the download source in Settings → 模型与引擎, ` +
          `or paste the two file links through your own accelerator (the 链接 button next to Download).`,
      );
    }
    log.info(
      `native package: reading ${location.repo} from ` +
        `${location.source === "modelscope" ? "ModelScope" : (location.host ?? "the hub")}`,
    );
  }

  // Order the transfer the way the engine wants them listed, so progress does
  // not jump around between runs.
  parts.sort((a, b) => a.name.localeCompare(b.name));
  const total = parts.reduce((sum, part) => sum + part.size, 0);
  let done = 0;

  for (const part of parts) {
    const dest = join(dir, part.name);
    const existing = sizeOnDisk(dest);
    if (existing > 0 && existing === part.size) {
      done += part.size;
      continue;
    }
    // Both hosts pass HF's Xet redirect through, and that host is unreachable
    // on a mainland network: say so before spending half a minute at 0%. It is
    // inside `fetchInto` so the mirror *and* the origin fallback below get it.
    const fetchInto = async (url: string) => {
      await assertDownloadable(
        url,
        `用页面上的「加速链接」把这两条直链前面加上你的代理前缀，或者从别的机器下好后放进 ${dir}`,
      );
      return downloadToFile(url, dest, {
        headers: {
          "user-agent": "audream",
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        },
        // A pasted link has no hub checksum, but the published size is known:
        // an exact byte count still rejects a wrong or truncated file.
        expectedBytes: part.size || undefined,
        expectedSha256: part.sha256,
        onProgress: (transferred, received) => {
          const size = part.size || received || 0;
          const fraction = total ? (done + Math.min(transferred, size)) / total : 0;
          // The byte count is in the message because a 7.2 GB part takes a
          // long time to move a whole percent: "0%" with a number that climbs
          // reads as working, "0%" alone reads as stuck.
          options.progress?.(
            Math.min(0.99, fraction),
            `Downloading ${part.name} — ${fmtBytes(done + transferred)} / ${fmtBytes(total)}`,
          );
        },
      });
    };
    options.progress?.(total ? done / total : 0, `Downloading ${part.name}`);
    let result: { bytes: number; sha256: string | null } | null = null;
    let lastError: unknown = null;
    // The source that answered the listing first, then every other source the
    // same file lives on: a host that lists a file but will not deliver it
    // (blocked, throttled, or a redirect this network cannot reach) costs a
    // retry, not the install. A Xet block is not retried — every host is the
    // same 302 to a host this machine cannot reach.
    for (const url of [part.url, ...alternatePackageUrls(part.name, part.url, packageHosts)]) {
      try {
        result = await fetchInto(url);
        break;
      } catch (exc) {
        if (exc instanceof CancelledJob) throw exc;
        if (exc instanceof XetBlockedError) throw exc;
        lastError = exc;
        const host = url.startsWith("https://") ? new URL(url).host : url;
        log.warning(
          `native package: ${part.name} from ${host} failed ` +
            `(${exc instanceof Error ? exc.message : String(exc)})`,
        );
      }
    }
    if (result === null) throw lastError ?? new ModelError(`${part.name} could not be downloaded.`);
    if (part.sha256 && result.sha256 && result.sha256 !== part.sha256) {
      throw new ModelError(
        `${part.name} did not match the hub's checksum — the download was corrupted. Try again.`,
      );
    }
    done += part.size || result.bytes;
  }

  const check = nativePackageInfo();
  if (!check?.installed) {
    throw new ModelError(
      `The download finished but ${check?.files.filter((f) => !f.present).map((f) => f.name).join(", ")} ` +
        `is still missing from ${dir}.`,
    );
  }
  options.progress?.(1, "Native package installed");
}

/* ------------------------------------------------------------- the process */

let child: ChildProcess | null = null;
let childPort: number | null = null;
/** Last time the engine did work, and how many callers are inside it now. */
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

/** The model path a server already listening on `port` reports, if any. */
async function servedModel(port: number): Promise<string | null> {
  try {
    const res = await fetch(`${portBase(port)}/props`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { model?: string };
    return body.model ?? null;
  } catch {
    return null;
  }
}

/**
 * Start the engine if it is not already up. A server already listening on the
 * port is adopted when it runs our weights — the user may be keeping one
 * resident themselves — and refused when it runs someone else's, because
 * silently rendering with different weights than the picker named is the one
 * wrong answer here.
 */
async function ensureServer(paths: NativeEnginePaths): Promise<void> {
  if (child && !child.killed && childPort === paths.port && (await ping(paths.port))) return;

  if (await ping(paths.port)) {
    const served = await servedModel(paths.port);
    if (served && served.toLowerCase() !== paths.model.toLowerCase()) {
      throw new ModelError(
        `Port ${paths.port} already runs yue2.cpp with different weights (${served}). ` +
          `Close that server, or set ${YUE2_PORT_ENV} to a free port.`,
      );
    }
    child = null;
    childPort = paths.port;
    return;
  }

  const args = [
    "--model",
    paths.model,
    "--vae",
    paths.vae,
    "--port",
    String(paths.port),
    "--host",
    "127.0.0.1",
  ];
  if (paths.transcriber) args.push("--transcriber", paths.transcriber);
  // Enables `/tokenize`: a take the app did not generate has no semantic
  // stream of its own, and that is the only way to give it one.
  if (paths.tokenizer) args.push("--tokenizer", paths.tokenizer);
  // The adapters folder is scanned once at engine start, and its subfolder
  // names are what a request's `adapters` entries refer to. Passing it even
  // when it is empty keeps a start-with-none / add-one / restart cycle from
  // needing a different argv.
  const adapters = loraAdaptersDir();
  if (existsSync(adapters)) args.push("--adapters", adapters);

  log.info(`starting yue2.cpp: ${paths.bin} --model ${paths.model} --port ${paths.port}`);
  const proc = spawn(paths.bin, args, {
    cwd: paths.modelDir,
    windowsHide: true,
    stdio: "ignore",
  });
  child = proc;
  childPort = paths.port;
  proc.on("exit", (code) => {
    if (child === proc) {
      child = null;
      childPort = null;
    }
    log.info(`yue2.cpp exited (${code ?? "killed"})`);
  });
  proc.on("error", (exc) => {
    log.error(`yue2.cpp could not start: ${exc.message}`);
    if (child === proc) {
      child = null;
      childPort = null;
    }
  });

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await ping(paths.port)) return;
    if (proc.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (process.env.AUDREAM_DEBUG_CHILD) log.info("debug: engine did not answer in time");
  throw new ModelError(
    `yue2.cpp did not answer on port ${paths.port}. Check that ${paths.bin} starts ` +
      `by hand, or set ${YUE2_BIN_ENV} / ${YUE2_MODEL_DIR_ENV} to the right paths.`,
  );
}

/** The adapter names the running engine has actually scanned, or null when it
 *  does not answer. `/props` only lists what `adapter_scan` accepted, so a
 *  folder the parser refused is simply absent. */
async function loadedAdapters(port: number): Promise<Set<string> | null> {
  try {
    const res = await fetch(`${portBase(port)}/props`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { adapters?: { name?: string; ok?: boolean }[] };
    const names = new Set<string>();
    for (const entry of body.adapters ?? []) {
      if (typeof entry.name === "string" && entry.ok !== false) names.add(entry.name);
    }
    return names;
  } catch {
    return null;
  }
}

/**
 * Refuse to render with an adapter the engine never loaded.
 *
 * The engine answers "adapter not found" for a name it does not know, but only
 * after the request has run the composition stage — minutes of GPU time spent
 * to fail at the end. Asking `/props` first turns that into an immediate, clear
 * error that also says what to do about it.
 */
async function requireLoadedAdapters(port: number, wanted: { name: string }[]): Promise<void> {
  if (wanted.length === 0) return;
  const loaded = await loadedAdapters(port);
  if (!loaded) return;
  const missing = wanted.map((entry) => entry.name).filter((name) => !loaded.has(name));
  if (missing.length === 0) return;
  throw new ModelError(
    `yue2.cpp 没加载这些 LoRA：${missing.join("、")}。` +
      `可能是文件里的张量名它不认识（换一个适配器），或者在引擎启动之后才放进去的（重新生成一次让它重扫）。`,
  );
}

/** The publisher's instrumental adapter on the LoRA shelf. */
export const INSTRUMENTAL_LORA = "yue2-instrumental";

/**
 * The instrumental adapter to mount for a render with no words, or null.
 *
 * Silencing the vocal voice makes an instrumental, but the model still wrote a
 * song: the accompaniment underneath a melody that is no longer there repeats
 * one figure, which is what "纯音乐听起来很空、一个旋律反复" is. The
 * Mothersuperior adapter is trained on exactly this case — no lyrics, `cot:
 * full`, the tune carried by instruments. Measured on this machine at 70 bpm:
 * the plain model wrote 98 accompaniment notes in 9 pitches for a 40 s render,
 * the same prompt with the adapter wrote 199 in 15.
 *
 * Only mounted when it is installed *and* the running engine has scanned it:
 * the engine reads its adapters folder once at start, and naming one it has not
 * seen fails the render at the end of the composition stage. Everything here is
 * a per-request mount, so switching does not restart the engine.
 */
async function instrumentalAdapter(port: number): Promise<{ name: string; scale: number } | null> {
  if (!findInstalled("yue2", INSTRUMENTAL_LORA)?.loadable) return null;
  const loaded = await loadedAdapters(port);
  if (!loaded?.has(INSTRUMENTAL_LORA)) return null;
  return { name: INSTRUMENTAL_LORA, scale: 1 };
}

/** Kill the engine, if this process started it. Registered at first use. */
export function stopNativeEngine(): void {
  const proc = child;
  child = null;
  childPort = null;
  if (!proc) return;
  try {
    proc.kill();
  } catch {
    /* already gone */
  }
}

/**
 * Stop an idle yue2.cpp engine, for the same tick that auto-unloads audio.cpp
 * models. An adopted server (not our child) is left alone. Busy calls hold
 * `active`, so a render/plan/transcription is never cut short.
 */
export function maybeAutoStopNativeEngine(idleMinutes: number): boolean {
  if (idleMinutes <= 0 || active > 0 || child === null) return false;
  if (Date.now() - lastUsed < idleMinutes * 60_000) return false;
  stopNativeEngine();
  return true;
}

let exitHook = false;
function armExitHook(): void {
  if (exitHook) return;
  exitHook = true;
  process.once("exit", stopNativeEngine);
}

/* ------------------------------------------------------------- job plumbing */

/**
 * The chord plan the composer is held to, in the engine's own shape.
 *
 * Only chord *symbols* are constrained — every note, where a symbol stands and
 * how often it is written stay the planner's — which is what makes this a
 * lever on the arrangement rather than on the tune. Measured on this machine:
 * a four-section plan came back with exactly the requested chords and none of
 * the model's own loop.
 */
export interface HarmonyRequest {
  /** Section name (as the plan's `% name` comment writes it, lower case) to
   *  the chord symbols it cycles. `"*"` covers sections with no list. */
  chords?: Record<string, string[]>;
  /** Logits against a chord heard among the recent changes being written
   *  again — the one-progression loop. */
  strength?: number;
  /** Logits for a chord root outside the key the plan is in. */
  outside_bonus?: number;
  /** Logits against a section opening on the previous section's chords. */
  section_strength?: number;
  /** Section names the plan must write, in order. */
  follow?: string[];
}

/** A caller's override of one AR stage's sampling, before it is clamped. */
export interface SamplingOverride {
  temperature?: number | null;
  topP?: number | null;
  topK?: number | null;
  repetitionPenalty?: number | null;
  penaltyWindow?: number | null;
  minTokens?: number | null;
}

/**
 * The audio-codes stage's sampling, in the engine's shape, or null when the
 * caller left every field alone.
 *
 * This is the stage that writes the codec stream the decoder turns into audio,
 * so it — not the score stage — is the one whose repetition penalty decides
 * what a listener hears. The engine fills the fields it is not given from the
 * checkpoint's own preset (`1.0 / 0.95 / 100 / 1.2 / 50 / 200`), so only what
 * was set here is sent. Ranges are the protocol's own (`sampling.h`): window
 * can never exceed 100, which is also why a larger one used to be refused
 * outright.
 */
export function semanticSamplingForRequest(
  input: SamplingOverride | null | undefined,
): Record<string, number> | null {
  if (!input) return null;
  const out: Record<string, number> = {};
  const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
  if (input.temperature != null) out.temperature = clamp(input.temperature, 0, 5);
  if (input.topP != null) out.top_p = clamp(input.topP, 0.01, 1);
  if (input.topK != null) out.top_k = Math.max(1, Math.round(input.topK));
  if (input.repetitionPenalty != null) {
    out.repetition_penalty = clamp(input.repetitionPenalty, 0.01, 4);
  }
  if (input.penaltyWindow != null) out.penalty_window = clamp(Math.round(input.penaltyWindow), 1, 100);
  if (input.minTokens != null) out.min_tokens = Math.max(0, Math.round(input.minTokens));
  return Object.keys(out).length ? out : null;
}

interface SynthRequest {
  style: string;
  lyrics: string;
  abc?: string;
  cot: "full" | "melody" | "off";
  /** Chord plan for the composition stage. Ignored when `abc` is supplied,
   *  since that score is already written. */
  harmony?: HarmonyRequest;
  /** The audio-codes stage's sampling. Only the fields set here are sent; the
   *  engine fills the rest from the checkpoint's own preset. */
  semantic_sampling?: Record<string, number>;
  /** LoRAs stacked on the backbone, by the name the engine scanned them as
   *  (the adapters folder's subfolder name). */
  adapters?: { name: string; scale: number }[];
  /** Omitted when the length is left to the model: the engine then sings the
   *  score it planned, whole, instead of cutting it to a requested length. */
  duration?: number;
  steps?: number;
  seed?: number;
  /** Composition-stage seed (the melody), separate from `seed` (the voice). */
  lm_seed?: number;
  /** Classifier-free guidance on the singing stage; the engine's own default
   *  is -1, which means off. */
  cfg_scale?: number;
  /** Continuation: `source_tokens` is the semantic stream of an earlier song
   *  and [`source_start`, `source_end`) the section of it the model sings on
   *  from. Mutually exclusive with `semantic_tokens`. */
  source_tokens?: string;
  source_start?: number;
  /** -1 means "to the end of the source". */
  source_end?: number;
  /** The composition model's sampling. Sent whole rather than as a partial
   *  object: the engine replaces the struct it is given, so anything left out
   *  would fall back to zero rather than to its default. */
  abc_sampling?: {
    temperature: number;
    top_p: number;
    top_k: number;
    repetition_penalty: number;
    penalty_window: number;
    min_tokens: number;
    max_tokens: number;
  };
  output_format: string;
}

type JobState = "queued" | "running" | "done" | "failed" | "cancelled";

async function submit(port: number, body: SynthRequest): Promise<string> {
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
    throw new ModelError(`yue2.cpp refused the request: ${message || res.statusText}`);
  }
  const parsed = JSON.parse(text) as { id?: string };
  if (!parsed.id) throw new ModelError("yue2.cpp returned no job id.");
  return parsed.id;
}

async function jobState(port: number, id: string): Promise<{ status: JobState; error?: string }> {
  const res = await fetch(`${portBase(port)}/job?id=${encodeURIComponent(id)}`, {
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) throw new ModelError(`yue2.cpp job lookup failed: ${text}`);
  const body = JSON.parse(text) as { status?: string; error?: string };
  return { status: (body.status as JobState) ?? "running", error: body.error };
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

interface ResultPart {
  type: string;
  body: Buffer;
}

/**
 * A recording's semantic stream, read off its audio by the engine's
 * `/tokenize` route.
 *
 * A take this app generated carries the stream the engine produced, and a
 * continuation is just that stream handed back. A take it did not generate —
 * an import, or one made before the stream was kept — has none, which is why
 * extending it used to fail with "no stream to continue from". This is how one
 * is made: 25 codes per second of audio, the same list the request's
 * `source_tokens` takes.
 *
 * Needs the tokenizer head (`TOKENIZER_FILE`) beside MERT in the weights
 * folder; without it the engine serves no `/tokenize` at all.
 */
async function tokenizeAudioInner(wavPath: string): Promise<string> {
  const paths = nativeEnginePaths();
  if (!paths) throw new ModelError("The yue2.cpp engine is not available on this machine.");
  if (paths.missing) {
    throw new ModelError(`yue2.cpp needs ${paths.missing} before it can read a recording.`);
  }
  if (!paths.tokenizer) {
    throw new ModelError(
      "这个声音没有自己的语义流，而本机没装音频编码器（" +
        `${TOKENIZER_FILE}）：装到权重目录后就能从任意音频接着写。`,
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
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);

  log.info(`tokenizing ${wavPath} (${(audio.length / 1e6).toFixed(1)} MB)`);
  const res = await fetch(`${portBase(paths.port)}/tokenize`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([head, audio, tail]),
    signal: AbortSignal.timeout(300_000),
  });
  const text = await res.text();
  if (!res.ok) throw new ModelError(`yue2.cpp could not read that recording: ${text}`);
  const id = (JSON.parse(text) as { id?: string }).id;
  if (!id) throw new ModelError("yue2.cpp returned no job id for the recording.");

  const started = Date.now();
  for (;;) {
    const poll = await jobState(paths.port, id);
    if (poll.status === "done") break;
    if (poll.status === "failed") {
      throw new ModelError(`yue2.cpp could not read that recording: ${poll.error ?? "unknown error"}`);
    }
    if (poll.status === "cancelled") throw new ModelError("Reading the recording was cancelled.");
    if (Date.now() - started > 900_000) {
      await cancel(paths.port, id);
      throw new ModelError("Reading the recording took longer than 15 minutes.");
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  const result = await fetch(
    `${portBase(paths.port)}/job?id=${encodeURIComponent(id)}&result=1`,
    { signal: AbortSignal.timeout(120_000) },
  );
  const raw = Buffer.from(await result.arrayBuffer());
  if (!result.ok) throw new ModelError(`yue2.cpp result fetch failed: ${raw.toString("utf8")}`);
  // The route answers one JSON part; older builds wrap it in multipart.
  const contentType = result.headers.get("content-type") ?? "";
  const json = contentType.includes("multipart")
    ? splitMultipart(raw, contentType).find((part) => part.type.includes("application/json"))?.body
    : raw;
  const codes = json ? (JSON.parse(json.toString("utf8")) as { codes?: string }).codes : null;
  if (!codes) throw new ModelError("yue2.cpp finished but returned no semantic stream.");
  log.info(`tokenized: ${codes.split(",").length} codes in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  return codes;
}

/**
 * A recording's ABC score, read off its audio by the engine's own
 * `/transcribe` route — the SheetSage2 head plus the MERT GGUF beside it.
 *
 * This is the same engine's idea of a score, which is the point: what comes
 * back is accepted verbatim as a request's `abc`, so "listen to this, then
 * write more like it" is one hop. The audio.cpp transcriber in
 * `audio/scoreTranscribe.ts` is a different feature — it reads a score to look
 * at, and its output never goes back into a generation.
 *
 * Needs `TRANSCRIBER_FILE` beside MERT; without it the engine serves no
 * `/transcribe` at all.
 */
async function transcribeAudioInner(
  wavPath: string,
  options: { melodyOnly?: boolean } = {},
): Promise<string> {
  const paths = nativeEnginePaths();
  if (!paths) throw new ModelError("The yue2.cpp engine is not available on this machine.");
  if (paths.missing) {
    throw new ModelError(`yue2.cpp needs ${paths.missing} before it can read a score off a recording.`);
  }
  if (!paths.transcriber) {
    throw new ModelError(
      "本机没装转谱权重（" +
        `${TRANSCRIBER_FILE}）：「设置 → 插件 → YuE2 转谱」装上，就能从音频取一份参考谱。`,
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
  // Presence is what matters to the engine: any field named `melody_only` drops
  // the chord symbols from the score it writes.
  const melody = options.melodyOnly
    ? Buffer.from(
        `\r\n--${boundary}\r\nContent-Disposition: form-data; name="melody_only"\r\n\r\n1`,
      )
    : Buffer.alloc(0);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);

  log.info(`transcribing ${wavPath} (${(audio.length / 1e6).toFixed(1)} MB)`);
  const res = await fetch(`${portBase(paths.port)}/transcribe`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([head, audio, melody, tail]),
    signal: AbortSignal.timeout(600_000),
  });
  // The route only exists when the engine was started with `--transcriber`, so a
  // server kept alive from before the weights landed answers 404 here.
  if (res.status === 404) {
    throw new ModelError("引擎是在装转谱权重之前启动的：重启 Audream 后再试一次。");
  }
  const text = await res.text();
  if (!res.ok) throw new ModelError(`yue2.cpp could not read a score from that recording: ${text}`);
  const id = (JSON.parse(text) as { id?: string }).id;
  if (!id) throw new ModelError("yue2.cpp returned no job id for the recording.");

  const started = Date.now();
  for (;;) {
    const poll = await jobState(paths.port, id);
    if (poll.status === "done") break;
    if (poll.status === "failed") {
      throw new ModelError(
        `yue2.cpp could not read a score from that recording: ${poll.error ?? "unknown error"}`,
      );
    }
    if (poll.status === "cancelled") throw new ModelError("Reading the score was cancelled.");
    if (Date.now() - started > 1_200_000) {
      await cancel(paths.port, id);
      throw new ModelError("Reading the score took longer than 20 minutes.");
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  const result = await fetch(
    `${portBase(paths.port)}/job?id=${encodeURIComponent(id)}&result=1`,
    { signal: AbortSignal.timeout(120_000) },
  );
  const raw = Buffer.from(await result.arrayBuffer());
  if (!result.ok) throw new ModelError(`yue2.cpp result fetch failed: ${raw.toString("utf8")}`);
  const contentType = result.headers.get("content-type") ?? "";
  const json = contentType.includes("multipart")
    ? splitMultipart(raw, contentType).find((part) => part.type.includes("application/json"))?.body
    : raw;
  const score = json ? (JSON.parse(json.toString("utf8")) as { abc?: string }).abc : null;
  if (!score?.trim()) throw new ModelError("yue2.cpp finished but returned no score.");
  log.info(`transcribed: ${score.length} chars in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  return score;
}

/** Split a `multipart/mixed` body into its parts, boundary from the header. */
export function splitMultipart(body: Buffer, contentType: string): ResultPart[] {
  const match = /boundary="?([^";]+)"?/i.exec(contentType);
  if (!match) throw new ModelError("yue2.cpp returned a multipart body without a boundary.");
  const delim = Buffer.from(`--${match[1]}`);
  const parts: ResultPart[] = [];
  let at = body.indexOf(delim);
  while (at !== -1) {
    const next = body.indexOf(delim, at + delim.length);
    if (next === -1) break;
    let chunk = body.subarray(at + delim.length, next);
    // Each chunk starts with CRLF and ends with the CRLF before the next
    // boundary; strip both so the headers parse and the audio keeps every byte.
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

interface FetchedResult {
  audio: Audio;
  sampleRate: number;
  score: string | null;
  seed: number | null;
  tokens: string | null;
}

async function fetchResult(port: number, id: string): Promise<FetchedResult> {
  const res = await fetch(`${portBase(port)}/job?id=${encodeURIComponent(id)}&result=1`, {
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ModelError(`yue2.cpp result fetch failed: ${text || res.statusText}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  const body = Buffer.from(await res.arrayBuffer());
  const parts = splitMultipart(body, contentType);

  let score: string | null = null;
  let seed: number | null = null;
  let tokens: string | null = null;
  let audio: Audio | null = null;
  let sampleRate = 48_000;

  for (const part of parts) {
    if (part.type.includes("application/json")) {
      try {
        const replay = JSON.parse(part.body.toString("utf8")) as {
          abc?: string;
          seed?: number;
          lm_seed?: number;
          semantic_tokens?: string;
        };
        if (typeof replay.abc === "string" && replay.abc.trim()) score = replay.abc;
        if (typeof replay.seed === "number" && replay.seed >= 0) seed = replay.seed;
        // The replay request the engine hands back carries the stream the song
        // was sung from. Kept rather than dropped: it is the only way to
        // continue this take later — the weights that would tokenise the audio
        // again are not part of this install (see `NATIVE_BACKBONES`).
        if (typeof replay.semantic_tokens === "string" && replay.semantic_tokens.trim()) {
          tokens = replay.semantic_tokens;
        }
      } catch {
        /* a part we cannot read is not a reason to throw the audio away */
      }
      continue;
    }
    if (part.type.startsWith("audio/") || part.type.includes("octet-stream")) {
      // WAV only: anything else would need a decoder this server does not have.
      // `output_format: "wav16"` is what the request asks for.
      if (part.body.subarray(0, 4).toString("ascii") !== "RIFF") continue;
      const decoded = decodeWav(part.body);
      audio = decoded.audio;
      sampleRate = decoded.sampleRate;
    }
  }
  if (!audio) throw new ModelError("yue2.cpp finished but returned no audio.");
  return { audio, sampleRate, score, seed, tokens };
}

/* ------------------------------------------------------------- composition */

/**
 * The composition stage on its own: the score, without the song.
 *
 * The engine has no "plan only" endpoint — its pipeline always ends in audio —
 * but the composition is decided from the words and the styles, while
 * `duration` only decides how much of the finished score gets *sung*. Asking
 * for a couple of seconds therefore runs the compose pass in full and the
 * singing pass for one frame, and the ABC that comes back is the whole song.
 * Measured on this machine: ~16 s and ~400 kB, against minutes for a render.
 *
 * That matters because it turns "what will this composition sound like?" into a
 * question you can ask before spending a render on it, and gives the studio a
 * way to hand the user a score to edit.
 */
export interface ScoreDraft {
  style: string;
  lyrics: string;
  cot: "full" | "melody";
  /** Composition-stage sampling temperature (the composer's own knob). */
  temperature?: number;
  /** Composition-stage seed, so the same words can be re-rolled or held. */
  melodySeed?: number;
  /** Chord plan, when the composer should be held to one. */
  harmony?: HarmonyRequest | null;
}

/** A chord symbol the engine accepts, i.e. one that opens on its own root. */
const CHORD_SYMBOL = /^[A-G]/;

/**
 * The chord plan in the engine's shape, or null when there is nothing to hold
 * the composer to.
 *
 * A symbol the engine's parser would refuse is dropped here rather than
 * failing a render minutes in, and a section left with no symbol goes with it:
 * the engine rejects the whole request ("a symbol starting with its root A-G")
 * rather than skipping the entry.
 */
export function harmonyForRequest(
  input:
    | {
        chords?: Record<string, string[]> | null;
        strength?: number | null;
        outsideBonus?: number | null;
        sectionStrength?: number | null;
        follow?: string[] | null;
      }
    | null
    | undefined,
): HarmonyRequest | null {
  if (!input) return null;
  const out: HarmonyRequest = {};
  const chords: Record<string, string[]> = {};
  for (const [rawName, list] of Object.entries(input.chords ?? {})) {
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    const symbols = (list ?? []).map((s) => s.trim()).filter((s) => CHORD_SYMBOL.test(s));
    if (symbols.length) chords[name] = symbols;
  }
  if (Object.keys(chords).length) out.chords = chords;
  // Zero is the engine's own "off", so it is left out rather than sent; the
  // ceiling is the engine's own (0-64).
  for (const [key, value] of [
    ["strength", input.strength],
    ["outside_bonus", input.outsideBonus],
    ["section_strength", input.sectionStrength],
  ] as const) {
    if (value != null && value > 0) out[key] = Math.min(value, 64);
  }
  const follow = (input.follow ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (follow.length) out.follow = follow;
  return Object.keys(out).length ? out : null;
}

async function draftNativeScoreInner(draft: ScoreDraft): Promise<string> {
  const paths = nativeEnginePaths();
  if (!paths) throw new ModelError("The yue2.cpp engine is not available on this machine.");
  if (paths.missing) {
    throw new ModelError(
      `Writing a score needs the yue2.cpp engine: ${paths.missing} is missing. ` +
        `Install it, or use audio.cpp and let the model compose as it sings.`,
    );
  }
  await ensureServer(paths);
  armExitHook();

  const body: SynthRequest = {
    style: draft.style.trim() || "instrumental",
    lyrics: draft.lyrics,
    cot: draft.cot,
    // Two seconds is the shortest the engine takes without complaint. The
    // score itself is not shortened by it — see the note above.
    duration: 2,
    steps: 1,
    output_format: "wav16",
  };
  if (draft.melodySeed != null && draft.melodySeed >= 0) body.lm_seed = draft.melodySeed;
  if (draft.harmony) body.harmony = draft.harmony;
  if (draft.temperature != null) {
    body.abc_sampling = {
      temperature: draft.temperature,
      top_p: 0.9,
      top_k: 30,
      repetition_penalty: 1.005,
      penalty_window: 100,
      min_tokens: 32,
      max_tokens: 4096,
    };
  }

  log.info(`composing a score: ${draft.lyrics.length} chars of lyrics`);
  const id = await submit(paths.port, body);
  const started = Date.now();
  let state: JobState = "queued";
  while (state !== "done") {
    const poll = await jobState(paths.port, id);
    state = poll.status;
    if (state === "failed") {
      throw new ModelError(`The engine could not write a score: ${poll.error ?? "unknown error"}`);
    }
    if (state === "cancelled") throw new ModelError("The score was cancelled.");
    if (Date.now() - started > 900_000) {
      await cancel(paths.port, id);
      throw new ModelError("Writing the score took longer than 15 minutes.");
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  const score = await fetchScoreOnly(paths.port, id);
  if (!score) throw new ModelError("The engine finished but returned no score.");
  log.info(`score written: ${score.length} chars in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  return score;
}

/** The ABC out of a finished job, without decoding the throwaway audio. */
async function fetchScoreOnly(port: number, id: string): Promise<string | null> {
  const res = await fetch(`${portBase(port)}/job?id=${encodeURIComponent(id)}&result=1`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ModelError(`yue2.cpp result fetch failed: ${text || res.statusText}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  const body = Buffer.from(await res.arrayBuffer());
  for (const part of splitMultipart(body, contentType)) {
    if (!part.type.includes("application/json")) continue;
    try {
      const replay = JSON.parse(part.body.toString("utf8")) as { abc?: string };
      if (typeof replay.abc === "string" && replay.abc.trim()) return replay.abc;
    } catch {
      /* a part we cannot read is not a failure yet */
    }
  }
  return null;
}

/* ----------------------------------------------------------------- generate */

/**
 * The same score with every bar of its Vocal voice turned into a rest.
 *
 * The ABC carries two voices, `V: Vocal` (track 0, what gets sung) and
 * `V: Ins` (track 1, the accompaniment). Blanking the vocal one is how an
 * instrumental is asked for on this engine: the melody the singer would follow
 * is gone, the accompaniment and the bar count stay exactly where they were, so
 * the arrangement and the length do not shift.
 *
 * Chord symbols live on the vocal lines and go with them — the engine's own
 * parser accepts a plain `Z|` run there, which is what makes this a textual
 * edit rather than a score rewrite.
 */
export function blankVocalVoice(abc: string): string {
  const out: string[] = [];
  let voice: "vocal" | "ins" | null = null;
  let bars = 0;
  const flush = () => {
    if (voice === "vocal" && bars > 0) out.push(`${"Z|".repeat(bars)}`);
    bars = 0;
  };
  for (const line of abc.split(/\r?\n/)) {
    const text = line.trim();
    const decl = /^V:\s*([^\s]+)/.exec(text);
    if (decl) {
      flush();
      voice = decl[1]!.toLowerCase().startsWith("v") ? "vocal" : "ins";
      out.push(line);
      continue;
    }
    // `%` comments and `X:`/`K:`-style headers are not bars. Everything else
    // under a vocal voice is music, whatever it starts with: a decoration
    // (`!mf!`), a grace note or an articulation in front of the first note
    // failed a stricter test, the line was left standing, and the engine sang
    // what was on it — the "偶尔还是有人声" that only some compositions showed.
    const music = !/^%/.test(text) && !/^[A-Za-z]+:/.test(text);
    if (voice === "vocal" && music) {
      bars += Math.max(1, (text.match(/\|/g) ?? []).length);
      continue;
    }
    if (bars > 0) flush();
    out.push(line);
  }
  flush();
  return out.join("\n");
}

// The score's own clock and the cut to a take's length live on their own (see
// `score.ts`): reading a stored take needs the same rule as rendering it.
import { trimScoreToSeconds } from "./score.js";
export { trimScoreToSeconds };

/**
 * Run one song through the native engine, reporting progress and honouring
 * cancellation. `options.score` is the ABC score to sing — empty lets the model
 * write one, which is the studio's default.
 */
async function generateNativeInner(
  prompt: string,
  durationS: number,
  options: GenerateOptions,
): Promise<{ audio: Audio; sampleRate: number; score: string | null; tokens: string | null }> {
  const paths = nativeEnginePaths();
  if (!paths) throw new ModelError("The yue2.cpp engine is not available on this machine.");
  if (paths.missing) {
    throw new ModelError(
      `The yue2.cpp engine needs ${paths.missing}. Install it, or pick the audio.cpp engine.`,
    );
  }
  await ensureServer(paths);
  armExitHook();

  const { progress } = options;
  const lyrics = (options.lyrics ?? "").trim();
  // The chord plan, already sanitised: it only ever reaches a stage that is
  // writing a score of its own.
  const harmony = harmonyForRequest(options.harmony ?? null);
  // The audio-codes stage's sampling, same idea: only what was set.
  const semanticSampling = semanticSamplingForRequest(options.semanticSampling ?? null);
  // A continuation does not plan anything: the stream it is handed already
  // decides the melody, and the engine itself forces the score mode off when a
  // supplied stream has no score beside it (pipeline.h). Sending one anyway
  // would buy a composition pass nobody listens to and a score that does not
  // match the song.
  const continuing = options.continueFrom ?? null;
  // yue2.cpp always plans a vocal line. With no lyrics the model writes its
  // own words and sings them — the protocol says empty lyrics mean "compose on
  // its own", not "instrumental", and measured here an `[instrumental]` lyric
  // marker or an "instrumental, no vocals" style still came back with a full
  // vocal melody (199 and 238 notes). The voices live in the score, so an
  // instrumental is made there: compose first, silence the Vocal voice, then
  // render that score. It costs one extra composition pass (~16 s), and it is
  // the only lever this engine gives.
  const requestedCot = options.cot ?? "full";
  let cot = continuing ? "off" : requestedCot;
  let score = continuing ? null : options.score?.trim() || null;
  if (!lyrics && !continuing) {
    // `cot: off` sends no score at all, so there would be nothing to silence.
    if (cot === "off") cot = "full";
    progress?.(0.02, "Planning the score");
    score = blankVocalVoice(
      score ?? (await draftNativeScore({ style: prompt, lyrics, cot, harmony })),
    );
  }
  // 纯音乐 also carries the instrumental adapter when it is on disk — see
  // `instrumentalAdapter`. A continuation has no score to blank, so there the
  // adapter is the only lever: an instrumental take extended used to come back
  // with a singer on it.
  const adapters = [...(options.lora ?? [])];
  if (!lyrics) {
    const instrumental = await instrumentalAdapter(paths.port).catch(() => null);
    if (
      instrumental &&
      adapters.length < MAX_LORA_MOUNTS &&
      !adapters.some((entry) => entry.name === instrumental.name)
    ) {
      adapters.push(instrumental);
      log.info(`${continuing ? "延长" : "纯音乐"}：挂上 ${INSTRUMENTAL_LORA} 适配器`);
    }
  }
  const body: SynthRequest = {
    style: prompt,
    lyrics,
    cot,
    output_format: "wav16",
  };
  // A supplied score is already written, so the plan means nothing here; with
  // no score the engine composes inside this same request, which is where the
  // chord plan has to ride along.
  if (harmony && !(cot !== "off" && score)) body.harmony = harmony;
  // The render is where the audio-codes stage actually runs, with or without a
  // supplied score, so this goes on the render request and nowhere else.
  if (semanticSampling) body.semantic_sampling = semanticSampling;
  // No `duration` at all is the engine's "you decide": it sings the whole
  // composition instead of cutting it to a requested length.
  if (!options.autoDuration) body.duration = durationS;
  if (cot !== "off" && score) body.abc = score;
  if (continuing) {
    // The engine counts the section inside `duration`: the budget it writes is
    // `duration * 25 - section` frames, so the caller asks for section + new.
    body.source_tokens = continuing.tokens;
    body.source_start = Math.max(0, continuing.startS);
    body.source_end = continuing.endS;
    progress?.(0.02, "Opening the earlier take");
  }
  // A LoRA is merged into the weights at load, so the engine needs a restart
  // when the set changes — that is `stopNativeEngine()` in the settings path,
  // not something this request can do.
  if (adapters.length) {
    await requireLoadedAdapters(paths.port, adapters);
    body.adapters = adapters;
  }
  if (options.steps != null) body.steps = Math.max(1, Math.trunc(options.steps));
  if (options.seed != null) body.seed = options.seed;
  if (options.melodySeed != null) body.lm_seed = options.melodySeed;
  if (options.cfg != null) body.cfg_scale = options.cfg;
  if (options.abcTemperature != null) {
    body.abc_sampling = {
      temperature: options.abcTemperature,
      top_p: 0.9,
      top_k: 30,
      repetition_penalty: 1.005,
      penalty_window: 100,
      min_tokens: 32,
      max_tokens: 4096,
    };
  }

  progress?.(score ? 0.05 : 0.02, score ? "Rendering" : "Starting yue2.cpp");
  const id = await submit(paths.port, body);
  progress?.(0.05, score ? "Rendering" : "Planning the score");

  const handle = progress?.handle;
  const started = Date.now();
  // The engine reports no numeric progress, so the bar is an honest estimate:
  // a warm 5070 Ti renders roughly at 0.3x real time, and the engine's own
  // benchmark puts 270 s of song in 85 s of pipeline. It never reaches 0.95
  // until the job actually says done. With the length left to the model there
  // is nothing to scale from, so a two-minute song is assumed.
  const estimateS = Math.max(30, (options.autoDuration ? 120 : durationS) * 0.45);
  let waited = 0;
  let state: JobState = "queued";
  while (state !== "done") {
    if (handle?.cancelled) {
      await cancel(paths.port, id);
      throw new CancelledJob("Cancelled the yue2.cpp render");
    }
    const poll = await jobState(paths.port, id);
    state = poll.status;
    if (state === "failed") {
      throw new ModelError(`yue2.cpp could not render this song: ${poll.error ?? "unknown error"}`);
    }
    if (state === "cancelled") throw new CancelledJob("The yue2.cpp render was cancelled");
    waited = (Date.now() - started) / 1000;
    const fraction = Math.min(0.9, 0.05 + (waited / estimateS) * 0.85);
    progress?.(fraction, waited > estimateS * 1.5 ? "Still rendering" : "Rendering");
    if (waited > 1800) {
      await cancel(paths.port, id);
      throw new ModelError("yue2.cpp did not finish within 30 minutes.");
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  progress?.(0.92, "Fetching the render");
  const result = await fetchResult(paths.port, id);
  progress?.(0.98, "Decoding");
  const renderedS = result.audio[0] ? result.audio[0].length / result.sampleRate : 0;
  // The score is the whole composition; the audio is however much of it was
  // asked for. Cut the score to the take so the panel's clock and the file's
  // length say the same thing — see `trimScoreToSeconds`.
  const renderedScore =
    result.score && renderedS > 0 ? trimScoreToSeconds(result.score, renderedS) : result.score;
  log.info(
    `yue2.cpp finished: ${id} · ${result.audio[0]?.length ?? 0} samples · ` +
      `${result.score ? `score returned${renderedScore !== result.score ? " (cut to the render)" : ""}` : "no score"}` +
      `${result.tokens ? ` · ${result.tokens.split(",").length} frames` : ""}`,
  );
  return {
    audio: result.audio,
    sampleRate: result.sampleRate,
    score: renderedScore,
    tokens: result.tokens,
  };
}

/* ---------------------------------------------------------- continuation */

/** The part of an earlier take a continuation is conditioned on, in seconds. */
export const EXTEND_CONTEXT_S = 30;

/**
 * What to hand the engine when a take is extended.
 *
 * The section has to end where the source ends — the model writes on from its
 * last frame — and the render's own length is `window + what is still wanted`,
 * because the engine counts the section inside `duration`. Both are returned
 * in seconds and in the frames the engine rounds them to, since the caller
 * trims exactly the frames that came back rather than the seconds it asked
 * for; a half frame of disagreement here is a click at the seam.
 */
export interface NativeExtendPlan {
  /** First second of the source that is fed back, and the last. */
  startS: number;
  endS: number;
  /** `endS - startS`: how much of the source the render repeats at its head. */
  windowS: number;
  /** What to pass as the render length: the window plus the new material. */
  renderS: number;
  /** The window in the engine's frames (25 a second), for the trim. */
  sectionFrames: number;
  /** `sectionFrames / 25`: how many seconds of the render the section covers. */
  sectionS: number;
}

/** 25 semantic frames a second — the engine's frame rate. */
const FRAMES_PER_S = 25;

export function planNativeExtend(
  sourceS: number,
  targetS: number,
  contextS: number = EXTEND_CONTEXT_S,
): NativeExtendPlan {
  const endS = Math.max(0, sourceS);
  const rawWindow = Math.min(Math.max(0, contextS), endS);
  const startS = endS - rawWindow;
  const startFrame = Math.round(startS * FRAMES_PER_S);
  const endFrame = Math.round(endS * FRAMES_PER_S);
  const snappedStart = startFrame / FRAMES_PER_S;
  const snappedEnd = endFrame / FRAMES_PER_S;
  const windowS = snappedEnd - snappedStart;
  return {
    startS: snappedStart,
    endS: snappedEnd,
    windowS,
    renderS: windowS + Math.max(0, targetS - snappedEnd),
    sectionFrames: endFrame - startFrame,
    sectionS: (endFrame - startFrame) / FRAMES_PER_S,
  };
}

/**
 * Keep what a continuation wrote past its section, and that alone.
 *
 * The render repeats the section it was conditioned on — the same codes, sung
 * again — so the head is dropped and the rest is trimmed back to the target.
 * The source's own samples are untouched, which is what makes the seam
 * inaudible: it is the same sample boundary `extendWindowed` joins at, and the
 * caller gets the source's rate back only when it was already the engine's.
 */
export function spliceNativeExtend(
  source: { audio: Audio; sampleRate: number },
  rendered: { audio: Audio; sampleRate: number },
  plan: NativeExtendPlan,
  targetS: number,
): { audio: Audio; sampleRate: number } {
  const rate = rendered.sampleRate;
  const producedS = frameCount(rendered.audio) / rate - plan.sectionS;
  if (producedS <= 0.05) {
    throw new ModelError(
      "yue2.cpp returned the section it was given and nothing after it — nothing was written.",
    );
  }
  const sourceAtRate =
    source.sampleRate === rate ? source.audio : resampleAudio(source.audio, source.sampleRate, rate);
  const tail = trimRange(rendered.audio, rate, plan.sectionS, Number.MAX_SAFE_INTEGER);
  // The engine renders whole frames, so the tail can land a hair past the
  // target; the last pass of `extendWindowed` is trimmed the same way.
  const wantS = Math.max(0.01, targetS - frameCount(sourceAtRate) / rate);
  const kept = frameCount(tail) / rate > wantS + 0.01 ? trimRange(tail, rate, 0, wantS) : tail;
  return { audio: concatAudio([sourceAtRate, kept], rate), sampleRate: rate };
}

/* ------------------------------------------------------------ use tracking */

/**
 * Public entry points. Every engine call marks it busy and touches it on the
 * way out; that keeps the idle auto-stop away from a render, a score draft or
 * a transcription, which can take longer than the idle window.
 */
export async function tokenizeAudio(
  ...args: Parameters<typeof tokenizeAudioInner>
): Promise<Awaited<ReturnType<typeof tokenizeAudioInner>>> {
  beginUse();
  try {
    return await tokenizeAudioInner(...args);
  } finally {
    endUse();
  }
}

export async function transcribeAudio(
  ...args: Parameters<typeof transcribeAudioInner>
): Promise<Awaited<ReturnType<typeof transcribeAudioInner>>> {
  beginUse();
  try {
    return await transcribeAudioInner(...args);
  } finally {
    endUse();
  }
}

export async function draftNativeScore(
  ...args: Parameters<typeof draftNativeScoreInner>
): Promise<Awaited<ReturnType<typeof draftNativeScoreInner>>> {
  beginUse();
  try {
    return await draftNativeScoreInner(...args);
  } finally {
    endUse();
  }
}

export async function generateNative(
  ...args: Parameters<typeof generateNativeInner>
): Promise<Awaited<ReturnType<typeof generateNativeInner>>> {
  beginUse();
  try {
    return await generateNativeInner(...args);
  } finally {
    endUse();
  }
}
