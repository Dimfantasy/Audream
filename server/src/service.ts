/**
 * The application service — everything the HTTP routes and MCP tools share.
 *
 * Routes are thin adapters over this.
 * MCP tools call the same methods, which is why the two surfaces can't drift.
 */

import { randomUUID } from "node:crypto";
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import * as dsp from "./audio/dsp.js";
import { filmArgs, findFfmpeg, runFfmpeg } from "./audio/ffmpeg.js";
import * as reference from "./audio/reference.js";
import { designInstruction, designSummary, DESIGN_SCRIPT } from "./audio/voiceDesign.js";
import { transcribeScore, transcriberPath } from "./audio/scoreTranscribe.js";
import {
  alignSyllables,
  buildSingMetadata,
  parseAbcNotes,
  singTokens,
} from "./audio/sing.js";
import {
  captionAudio,
  captionWindow,
  estimateSeconds,
  mossBackend,
  mossState,
  type CaptionMode,
} from "./audio/mossCaption.js";
import {
  VERSION,
  type AudioCppMode,
  type Config,
  type LoraMountSetting,
  type PublicSettings,
  type SettingsData,
} from "./config.js";
import {
  DEFAULT_PROFILE_ID,
  profileRoot,
  toInfo,
  uniqueId,
  writeRegistry,
  type ProfileInfo,
} from "./profiles.js";
import { Database, type ListSoundsOptions, type UpdateSoundPatch } from "./db.js";
import { normalizeChain } from "./devices.js";
import { PluginStore } from "./plugins.js";
import {
  AudioCppModel,
  backend,
  catalog,
  catalogById,
  shippedTwins,
  userModelSpecs,
  weightsKey,
  type EditSpec,
} from "./models/audiocpp.js";
import { effectiveDownloadSource } from "./models/hubSource.js";
import { autoTargetDuration } from "./models/autoDuration.js";
import {
  blankVocalVoice,
  draftNativeScore,
  downloadNativePackage,
  EXTEND_CONTEXT_S,
  nativeEnginePaths,
  nativePackageInfo,
  planNativeExtend,
  removeNativePackage,
  spliceNativeExtend,
  stopNativeEngine,
  tokenizeAudio,
  transcribeAudio,
} from "./models/yue2Native.js";
import {
  LORA_CATALOG,
  LORA_LINKS,
  aceLoraSelection,
  countAdapters,
  importLoras,
  installedLoras,
  installLora,
  loraFamilyDir,
  loraRequestEntries,
  removeLora as removeLoraEntry,
  studioAdaptersDir,
  type LoraFamily,
} from "./models/lora.js";
import {
  forgetReleaseCache,
  installYue2Engine,
  yue2EngineDir,
  yue2EngineState,
  type Yue2EngineState,
} from "./models/yue2Engine.js";
import {
  acemusicEngineDir,
  acemusicEngineState,
  forgetAcemusicReleaseCache,
  installAcemusicEngine,
  type AcemusicEngineState,
} from "./models/acemusicEngine.js";
import { ACEMUSIC_MODEL_ID } from "./models/acemusicWeights.js";
import {
  acemusicPlanCaption,
  draftAcemusicScore,
  draftAcemusicPlan,
  encodeAcemusicAudioToLatents,
  stopAcemusicEngine,
  stopAcemusicEngineAndWait,
  tokenizeAcemusicLatents,
  transcribeAcemusicAudio,
} from "./models/acemusicNative.js";
import { listGpus, pickGpu } from "./gpu.js";
import { HistoryStore } from "./history.js";
import { DOWNLOAD_FAILURES_FILE, DownloadFailureStore } from "./models/downloadFailures.js";
import { ModelManager } from "./models/manager.js";
import { cleanChoice } from "./models/mix.js";
import { probeLocalDir, type LocalProbe } from "./models/localLinks.js";
import * as audiocppBinary from "./models/audiocppBinary.js";
import { DOWNLOAD_TARGET, downloadSnapshot, type DownloadsSnapshot } from "./downloads.js";
import { applyEspeakEnv } from "./models/espeak.js";
import { migrateLayout } from "./models/audiocppMigrate.js";
import { withRequirements } from "./models/params.js";
import { llmModelSpec, weightsPath } from "./models/llmCatalog.js";
import { CancelledJob, ModelError, StreamUnsupported } from "./errors.js";
import { buildFailure } from "./failure.js";
import { JobHandle, JobManager } from "./jobs.js";
import { LlmService, type LlmStatus } from "./llm/service.js";
import type { StudioContext } from "./llm/studio.js";
import type {
  AssistantModelCard,
  AssistantProposal,
  AssistantStudio,
  AssistantTurn,
} from "./llm/assistant.js";
import { ImageService, type ImageStatus } from "./image/service.js";
import { EndpointService } from "./endpoints/service.js";
import { EndpointSource } from "./endpoints/source.js";
import { type Capabilities, capabilitiesFromEnv, withSetup } from "./capabilities.js";

/**
 * What `GET /api/models/audiocpp/runtime` answers. Shaped like `LlmStatus`'s
 * `engine` block so the Models page can render both with one component.
 */
export interface AudioCppRuntimeStatus {
  mode: AudioCppMode;
  engine: audiocppBinary.InstallStatus;
  /** Release tags of the managed installs on disk, newest first. The engine
   *  page lists them; the one in force is whichever is newest. */
  installed_versions: string[];
  /** The packages folder actually in force. */
  models_dir: string;
  /** What a managed install would use, so the UI can label an override as one
   *  and offer to clear it. */
  models_dir_default: string;
  /** The engine's release page. Static, so it is shown even when GitHub is
   *  unreachable — which is when its copy button matters most. */
  release_page: string;
  /** Where a managed install lives: `<engine root>/audiocpp`, one folder per
   *  version. Shown as the place to put a binary downloaded by hand, which is
   *  what a machine that cannot reach GitHub at all has to do. This is the
   *  folder `findBinary()` reads — not a second, parallel location. */
  install_root: string;
  /** The folder every engine lives in — `<install>/tools` on a desktop install
   *  (see `engines.ts`). Shown once, so "where do engines go" has one answer. */
  engines_root: string;
  /** The accelerator put in front of github.com URLs: the saved preference,
   *  or the one that ships with the app. Never empty. */
  accelerator: string;
  /** The engine install job that is running right now, if any. The page keeps
   *  its job id in memory, so leaving the tab and coming back used to forget
   *  an install that was still going — it read "安装" while the download
   *  carried on, and clicking it again only re-attached by luck. */
  engine_job_id: string | null;
}
import { coverArtPrompt, voiceAvatarPrompt } from "./image/prompts.js";
import { patternPng, type CoverStyle } from "./image/pattern.js";
import { imageModelSpec, removePartials as removeImagePartials } from "./image/catalog.js";
import type { EnhanceCategory, EnhanceResult, ModelContext } from "./llm/enhance.js";
import { getLogger } from "./logging.js";
import { isUncPath, isWithin, samePath } from "./pathGuards.js";
import type {
  ModelSelfTest,
  AudioCppCatalogEntry,
  ModelInfo,
  ModelMixState,
  NativePackageInfo,
  EditKind,
  GenerateRequest,
  HealthStatus,
  Job,
  McpStatus,
  McpToolInfo,
  ConvertRequest,
  Project,
  SegmentCreate,
  SegmentGenerate,
  SegmentPatch,
  RepaintRequest,
  SeparateRequest,
  Session,
  Sound,
  ProcessOp,
  SoundEditRequest,
  SoundPage,
  SpeakRequest,
  SpeakStreamRequest,
  Story,
  StoryBuilder,
  StorySegment,
  StoryTrack,
  StoryVideo,
  StoryVideoPatch,
  TagCount,
  TrackPatch,
  Voice,
  VoiceCreate,
  VoiceDesignRequest,
  VoiceDesignSave,
  VoiceExport,
  VoicePatch,
} from "./schemas.js";
import { originLabel } from "./schemas.js";
import * as skillsMod from "./skills.js";
import {
  REST_STEM_NAME,
  selectStems,
  selectionSatisfied,
  stemKey,
  type StemSelection,
} from "./stems.js";
import { StoryHub } from "./story-hub.js";
import { McpTelemetry } from "./telemetry.js";
import { UpdateChecker } from "./updateCheck.js";
import { UpdateInstaller } from "./updateInstall.js";
import { envVar } from "./env.js";
import { InstrumentLibrary, instrumentManifest } from "./instruments/index.js";

const log = getLogger("audream.service");

/** The shortest reference-video band a trim may leave. Shorter than this the
 *  band is a one-pixel line that cannot be grabbed again, and there is nothing
 *  to look at anyway. */
const MIN_VIDEO_SPAN_S = 0.2;

/** `replace(/\/+$/, "")` backtracks quadratically on a long run of slashes. */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

function now(): string {
  return new Date().toISOString();
}

/**
 * Progress callback handed to `Model.generate()`.
 *
 * The Python version was a class so a wrapper model could reach the owning
 * `JobHandle` through a public attribute; audio.cpp's `ProgressFn` already
 * declares an optional `handle` property for exactly that, so the closure
 * carries it as a property instead of needing a class.
 */
function reporter(
  handle: JobHandle,
  base: number,
  span: number,
  label: string,
  phase = "generating",
) {
  const fn = (fraction: number, message = ""): void => {
    handle.progress(base + fraction * span, message || label, phase);
  };
  return Object.assign(fn, { handle });
}

const EDIT_LABELS: Record<SoundEditRequest["op"], string> = {
  trim: "trimmed",
  normalize: "normalised",
  reverse: "reversed",
  gain: "gain",
  highpass: "high-pass",
  lowpass: "low-pass",
  pitch: "pitch shift",
  stretch: "time-stretch",
  denoise: "denoised",
  vocal: "vocal naturalised",
  peak: "peak-normalised",
};

/**
 * The order a multi-op pass runs in, regardless of what the dialog sent.
 *
 * The chain is not commutative and not all of it is obvious: a trim has to cut
 * first or it would cut the stretched audio to the wrong seconds; reverse goes
 * before the spectral passes so the de-esser sees a normal voice; pitch and
 * stretch before the level passes, because they change the length and the
 * integrated loudness; and the loudness/peak pair has to be last, or an earlier
 * gain stage would undo the number it set.
 */
const PROCESS_ORDER: SoundEditRequest["op"][] = [
  "trim",
  "reverse",
  "pitch",
  "stretch",
  "denoise",
  "vocal",
  "highpass",
  "lowpass",
  "gain",
  "normalize",
  "peak",
];

/** How a derived take is named after its source: "Night drive (extended)". */
const EDIT_KIND_LABEL: Record<EditKind, string> = {
  extend: "extended",
  cover: "cover",
  repaint: "repainted",
  restyle: "restyled",
};

/**
 * A short name for something that only has a prompt (or a line of script).
 *
 * Length is the bound, not word count: Chinese prompts have no spaces, so
 * "the first six words" was the whole 60-character sentence, and every row
 * that shows a name then wrapped into three lines. Spaces only decide *where*
 * a space-separated prompt is cut; anything longer is cut at the character.
 *
 * A structured caption starts with its first section's heading ("Global
 * Metadata: …"), and a name taken from the raw prompt was "Global Metad…" —
 * a label, on every take written that way. The heading is not part of what the
 * music is, so it is dropped before the name is cut.
 */
export function defaultName(prompt: string): string {
  const SECTION = /^(?:Global Metadata|Vocal Details|Arrangement)\s*:\s*/;
  let text = prompt.trim().replace(/\s+/g, " ");
  while (SECTION.test(text)) text = text.replace(SECTION, "");
  if (!text) return "Untitled";
  const LIMIT = 12;
  const first = text.slice(0, 1).toUpperCase();
  if (text.length <= LIMIT) return first + text.slice(1);
  const head = text.slice(0, LIMIT);
  const space = head.lastIndexOf(" ");
  const cut = space >= LIMIT * 0.6 ? head.slice(0, space) : head;
  return `${cut.trimEnd()}…`;
}

/** Format a number the way Python's `%g` does, so the refusal messages below
 *  read "10s" rather than "10.0s" and match the Python byte for byte. */
function g(value: number): string {
  return String(Number(value));
}

/**
 * Whether a request that names no prompt still has something for *this* model
 * to work with.
 *
 * The schema can only ask "is there content of some kind in the body"; it does
 * not know which model will run. A lyric sheet sent to Stable Audio, or a score
 * sent to ACE-Step, passes that check and then reaches the engine with an empty
 * caption — the take comes back, and nothing about it says the request was
 * the one that was wrong. So the second half of the rule lives here, where the
 * model is known: the words only count for a family that sings them, and the
 * score only for the engine that reads one.
 */
export function carriesContentFor(input: {
  edit: EditKind | null;
  lyrics: string | null | undefined;
  score: string | null | undefined;
  plan?: string | null | undefined;
  supportsLyrics: boolean;
  readsScore: boolean;
  readsPlan?: boolean;
}): boolean {
  if (input.edit) return true;
  if (input.supportsLyrics && (input.lyrics ?? "").trim()) return true;
  if (input.readsScore && (input.score ?? "").trim()) return true;
  if (input.readsPlan && (input.plan ?? "").trim()) return true;
  return false;
}

/**
 * Whether a stored ACE take's music codes still describe the request.
 *
 * The codes are the arrangement's low-level state; only the performance
 * choices (flow seed, steps, sampler) may differ. Everything that shaped the
 * plan, score, prompt or length has to match, or the codes belong to another
 * song and must not be reused. Exported so the boundary is tested directly.
 */
export function aceReplayMatches(input: {
  source: Sound | null;
  tokens: string;
  model: string;
  engine: string | null;
  prompt: string | null | undefined;
  lyrics: string | null | undefined;
  plan: string | null | undefined;
  score: string | null | undefined;
  melodySeed: number | null | undefined;
  durationS: number;
}): boolean {
  const { source } = input;
  if (source === null || input.tokens.trim() === "") return false;
  if ((source.plan ?? "").trim() === "") return false;
  if (source.model !== input.model) return false;
  if ((source.engine ?? null) !== (input.engine ?? null)) return false;
  if (source.prompt.trim() !== (input.prompt ?? "").trim()) return false;
  if ((source.lyrics ?? "").trim() !== (input.lyrics ?? "").trim()) return false;
  if ((source.plan ?? "").trim() !== (input.plan ?? "").trim()) return false;
  if ((source.score ?? "").trim() !== (input.score ?? "").trim()) return false;
  if ((source.melody_seed ?? null) !== (input.melodySeed ?? null)) return false;
  return source.duration_s === input.durationS;
}

/** Seed the generation. There is no global RNG to seed here (the sampler lives
 *  in the audio.cpp process and takes `--seed`), so this only *chooses* the
 *  seed — the Python `seed_everything()` also had to seed torch/numpy. */
function chooseSeed(seed: number | null | undefined): number {
  if (seed !== null && seed !== undefined) return seed;
  return Math.floor(Math.random() * 2 ** 31);
}

/**
 * The seed one take of a multi-take request renders with.
 *
 * An explicit seed is a starting point, not a demand that every take be
 * identical: take 1 uses it, take 2 uses seed + 1, and so on. That keeps the
 * takes different while the whole set stays reproducible — the library shows
 * each take's own seed, and typing that number back gives the same audio.
 * Drawing a fresh random seed for takes 2..N (what this did before) made a
 * locked seed mean nothing.
 */
export function variationSeed(seed: number | null | undefined, index: number): number {
  if (seed === null || seed === undefined) return chooseSeed(null);
  return (seed + index) % 2 ** 31;
}

/** What "New story" names a story before you name it yourself. Also the
 *  marker `pruneEmptyStories` uses to tell an abandoned one from a deliberate
 *  blank. */
const DEFAULT_STORY_TITLE = "Untitled story";

/** How many scores read off parts of one take it can keep ("audio to score").
 *  A product rule rather than a shape: the panel shows three slots, so the
 *  fourth transcription is refused before it runs, not after. */
const MAX_PART_SCORES = 3;

/**
 * How many peak values the cached detail waveform holds.
 *
 * The row peaks are 256, which is right for a 32px strip and blocky across a
 * 1200px page (wavesurfer draws 2px bars with 1px gaps, so a wide page wants
 * ~400). 2048 is four times that: enough that a maximised window still has
 * more peaks than bars, and small enough that the cache file is ~25 KB.
 */
const WAVEFORM_BUCKETS = 2048;

/** One take's cached waveform on disk. `size` and `mtime_ms` are the audio it
 *  was measured from, so a replaced file is not drawn from an old picture. */
interface CachedWaveform {
  version?: number;
  buckets?: number;
  size?: number;
  mtime_ms?: number;
  duration_s?: number;
  peaks?: number[];
}

/** Second-rounded seconds, for the ranges stored with a section score. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Families whose loader wants the reference clip's *transcript* beside the
 * clip, not the audio alone.
 *
 * Fish Audio says so outright ("BreezeTTS clone requires reference_text" is its
 * sibling in spirit); BreezeTTS 2 refuses a cloning read without it, and
 * FireRedTTS3 quietly degrades — measured 2026-11-29: without the transcript it
 * emitted a fixed 2.56 s fragment regardless of the words. OmniVoice's native
 * clone is explicit too: "OmniVoice native voice clone currently requires
 * reference_text when reference audio is provided" (audio.cpp 0.9.7). The
 * transcript comes from the voice's own clips (Voice Lab → Edit voice), which
 * is the only place that knows what was actually said in them.
 *
 * `qwen3_tts` is deliberately not in here: it *can* clone from the speaker
 * embedding alone, so it has its own branch below instead of a hard refusal.
 */
const REFERENCE_TEXT_FAMILIES = new Set([
  "fish_audio",
  "breeze_tts",
  "fireredtts3",
  "omnivoice",
]);

/** What to call those families when the message has to name one. */
const FAMILY_LABEL: Record<string, string> = {
  fish_audio: "Fish Audio",
  breeze_tts: "BreezeTTS",
  fireredtts3: "FireRedTTS3",
  omnivoice: "OmniVoice",
};

/**
 * Open a library database, optionally sweeping what a crash left behind.
 *
 * `prune` is for startup only. The sweep exists to clear sessions and stories
 * a previous *run* abandoned, and a profile switch is not a previous run — an
 * empty session you just started, switched away from and came back to is one
 * you still mean to use, not a stray.
 */
function openDatabase(path: string, prune: boolean): Database {
  const db = new Database(path);
  if (!prune) return db;
  // Strays from a crash, where the per-job cleanup never got to run.
  const pruned = db.pruneEmptySessions();
  if (pruned) log.info(`pruned ${pruned} empty session(s) left over from a previous run`);
  const prunedStories = db.pruneEmptyStories(DEFAULT_STORY_TITLE);
  if (prunedStories) log.info(`pruned ${prunedStories} unnamed empty story/stories`);
  return db;
}

export class AudreamService {
  readonly config: Config;
  /** Not `readonly`: switching profile closes this and opens the next
   *  profile's file. Everything else reaches the database through `svc.db` at
   *  call time, so the reassignment is the whole of it. */
  db: Database;
  readonly models: ModelManager;
  /** Each model's last failed download, kept on disk — see downloadFailures.ts. */
  readonly downloadFailures: DownloadFailureStore;
  /** What this server allows, from its environment at start; see capabilities.ts. */
  readonly serverCapabilities: Capabilities;
  readonly jobs: JobManager;
  readonly llm: LlmService;
  readonly image: ImageService;
  /** Custom audio endpoints — see endpoints/service.ts. */
  readonly endpoints: EndpointService;
  readonly telemetry: McpTelemetry;
  /** Live story activity — see story-hub.ts. */
  readonly stories = new StoryHub();
  /** Sampled instruments for the MIDI dry render — see instruments/index.ts.
   *  Reads the models directory at call time, like everything under `paths`. */
  readonly instruments = new InstrumentLibrary(() => this.config.paths.models);

  /** 插件权重（RVC 歌声转换、HTDemucs 分轨）：不是模型，不进选择器。 */
  readonly plugins = new PluginStore(
    () => this.config.paths.models,
    // The engine root: `<install>/tools` for a desktop install, where every
    // engine and program package lives (see `engines.ts`). The data
    // directory's children are the library, weights and settings.
    () => this.config.paths.engines,
    // Only used to recommend a build on the plugin page; a wrong guess costs
    // speed, not correctness, so a failed probe falls back to CPU.
    () => {
      try {
        return backend();
      } catch {
        return "cpu";
      }
    },
    // The user's GitHub accelerator (设置 → 引擎), used for release links only.
    () => this.config.settings.accelerator_prefix,
    undefined,
    // 13.1 的 HOT-Step 包在只支持 12.x 的驱动上加载不了后端，所以插件页
    // 推荐构建时要看驱动版本——和 audio.cpp 装引擎时的判断是同一个来源。
    () => audiocppBinary.driverCudaVersion(),
  );

  /** The daily "is there a newer version?" question — see updateCheck.ts. */
  readonly updates: UpdateChecker;
  /** Fetching, verifying, applying and rolling back an update (updateInstall.ts). */
  readonly installer: UpdateInstaller;

  constructor(config: Config) {
    this.config = config;
    this.db = openDatabase(config.paths.db, true);
    this.serverCapabilities = capabilitiesFromEnv();
    const endpointSource = new EndpointSource(
      this.serverCapabilities.custom_endpoints ? config.settings.audio_endpoints : [],
    );
    this.models = new ModelManager(
      config.paths.models,
      config.settings.effectiveHfToken(),
      config.settings.enabled_audiocpp_models,
      config.settings.effectiveAudiocppModelsDir(config.paths),
      [endpointSource],
      this.serverCapabilities.local_models,
    );
    this.models.setDownloadSource(config.settings.weights_source);
    this.models.setVariantSelection(config.settings.model_variants);
    this.models.setModelMixes(config.settings.model_mixes);
    // Older builds saved a preset as only the components that have several
    // precisions; filling the rest here keeps that from meaning "no mix".
    void this.healModelMixes();
    // Synchronous up to the first await, so every model built after this (all
    // of them are lazy) already sees the connected folders.
    void this.models.setLocalLinks(config.settings.local_model_dirs);
    this.endpoints = new EndpointService(
      config,
      this.models,
      endpointSource,
      this.serverCapabilities.custom_endpoints,
    );
    this.downloadFailures = new DownloadFailureStore(
      join(config.paths.models, DOWNLOAD_FAILURES_FILE),
    );
    this.jobs = new JobManager();
    this.llm = new LlmService(config);
    this.image = new ImageService(config);
    this.telemetry = new McpTelemetry(this.db, config);
    this.updates = new UpdateChecker(config);
    this.installer = new UpdateInstaller(config, this.updates);
  }

  /** Start the background machinery. The Python took the event loop to bind
   *  its worker thread to; here the job worker is a plain async loop. */
  start(): void {
    this.jobs.start();
    // A pick left pointing at a version that was never downloaded: the model
    // works anyway (`weightsFile()` falls back to the largest quant on disk),
    // so the page should not read "missing the selected version" — and the
    // setting should stop naming a file that is never coming.
    void this.healVariantPicks().catch(() => {});
    // Point audio.cpp's children at the vendored eSpeak-ng before anything
    // spawns one: the Kokoro/Kitten/Piper families phonemise through it and
    // the release does not ship it. Both calls are cheap; the second only
    // adds the runtime directory, which needs the binary path to know.
    applyEspeakEnv();
    void audiocppBinary
      .findBinary()
      .then((binary) => applyEspeakEnv(binary))
      .catch(() => {});
    // Tests and the dev server must not phone anyone: the endpoint counts
    // requests, and a contributor's restarts are not installs.
    if (!process.env.VITEST && this.serverCapabilities.updates) this.updates.start();
  }

  async close(): Promise<void> {
    this.jobs.stop();
    this.updates.stop();
    this.telemetry.close();
    await this.models.unload();
    // Our child process, so it does not outlive us.
    await this.models.runtime.stop();
    stopAcemusicEngine();
    await this.llm.close();
    await this.image.shutdown();
    this.db.close();
  }

  /* --------------------------------------------------------------- health */

  async health(): Promise<HealthStatus> {
    // Deviation: the Python asked torch for the device, the GPU name and VRAM.
    // There is no torch in this runtime — inference happens inside audio.cpp —
    // so `device` comes from the same ggml backend detection the model uses,
    // and the hardware detail comes from nvidia-smi (see gpu.ts). Without it
    // (Metal, AMD, Intel, CPU) those fields stay null rather than being guessed.
    // A server that doesn't show its hardware doesn't run nvidia-smi for it.
    const gpu = this.capabilities.gpu_status ? pickGpu(await listGpus()) : null;
    return {
      status: "ok",
      version: VERSION,
      device: backend(),
      gpu_name: gpu?.name ?? null,
      vram_total_mb: gpu?.vram_total_mb ?? null,
      vram_free_mb: gpu?.vram_free_mb ?? null,
      loaded_model: this.models.resident,
      queue_length: this.jobs.queueLength,
    };
  }

  /* -------------------------------------------------------------- models */

  /** What the profile may do now: the server's capabilities, narrowed by its setup. */
  get capabilities(): Capabilities {
    return withSetup(this.serverCapabilities, this.config.settings);
  }

  async listModels(): Promise<ModelInfo[]> {
    // The simple setup lists only models that run elsewhere, unless the
    // profile asked to keep the ones installed here.
    const local = this.capabilities.local_models;
    const infos = (await this.models.listInfo()).filter((m) => local || m.provider !== "local");
    for (const info of infos) {
      info.avg_duration_s = this.jobs.avgDuration("generate", info.id);
      this.overlayActiveDownload(info);
      this.overlayNativePackage(info);
      this.overlayDownloadFailure(info);
    }
    return infos;
  }

  async getModel(modelId: string): Promise<ModelInfo> {
    const info = await this.models.get(modelId).status();
    info.avg_duration_s = this.jobs.avgDuration("generate", modelId);
    this.overlayActiveDownload(info);
    this.overlayNativePackage(info);
    this.overlayDownloadFailure(info);
    return info;
  }

  /**
   * Attach the remembered download failure while it still explains something:
   * the model is not usable yet. Weights that turned up some other way (a
   * shared audio.cpp folder, a later download from another client) make the
   * old failure history rather than news, so it is not shown.
   */
  private overlayDownloadFailure(info: ModelInfo): void {
    const relevant = info.status === "not_installed" || info.status === "incomplete";
    info.download_failure = relevant ? this.downloadFailures.get(info.id) : null;
  }

  /** Dismiss a model's remembered download failure. */
  clearDownloadFailure(modelId: string): void {
    this.models.get(modelId); // an unknown id is an error, not a no-op
    this.downloadFailures.clear(modelId);
  }

  /**
   * Report `downloading` from the job queue itself rather than local model
   * state, so it's correct even if this is the first request a client has made
   * about the job (fresh load, or a reconnect after losing track of the job id
   * across a tab switch).
   */
  private overlayActiveDownload(info: ModelInfo): void {
    if (info.status === "error") return;
    const job = this.jobs.findActive("download", info.id);
    if (job === null) return;
    info.status = "downloading";
    info.active_job_id = job.id;
  }

  /**
   * The yue2.cpp weight package rides on the model record, and its running job
   * has to ride with it. Without this the row only knew about a download it
   * had started itself: switch tabs and it went back to offering "下载" while
   * the transfer was still going.
   */
  private overlayNativePackage(info: ModelInfo): void {
    if (!info.native_package) return;
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.nativePackage);
    info.native_package.active_job_id = active?.id ?? null;
  }

  submitDownload(modelId: string, variant?: string | null): Job {
    this.models.get(modelId); // validate id before queueing
    // One download per model, ever. A second click (or a second client) while
    // the first is still in flight used to queue a duplicate job that sat
    // behind it and then re-downloaded the same 3 GB from scratch the moment
    // it finished, looking exactly like a download loop. Hand back the job
    // that is already running instead — the caller subscribes to it and sees
    // the real progress.
    const active = this.jobs.findActive("download", modelId);
    if (active !== null) return active;

    // audio.cpp has no pip extras to install — it's a native binary, not a
    // Python stack — so unlike the removed model-specific models there's
    // nothing to auto-install before downloading weights.
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("downloading", `正在下载 ${modelId}`);
      const report = reporter(handle, 0.0, 1.0, `正在下载 ${modelId}`, "downloading");
      // The fetch loop reports once per chunk, so checking here is what makes
      // a cancel actually stop the transfer. Without it the job was marked
      // cancelled while the socket kept pulling the remaining gigabytes.
      const cancellable = Object.assign(
        (fraction: number, message = ""): void => {
          handle.checkCancelled();
          report(fraction, message);
        },
        { handle },
      );
      try {
        // `undefined` (not null) means "the version this model is set to run,
        // else the entry's default": a download started from a plain Download
        // button must fetch the quantisation the page shows as chosen, or the
        // row ends up with a file it never picked.
        await this.models.download(modelId, variant ?? undefined, cancellable);
      } catch (exc) {
        // Remembered so the Models page can still say why after a restart. A
        // cancel is the user's own doing and is not a failure to report.
        if (!(exc instanceof CancelledJob)) {
          this.downloadFailures.record(modelId, buildFailure(exc, { stage: "downloading" }));
        }
        throw exc;
      }
      this.downloadFailures.clear(modelId);
      // Downloading a variant *is* the choice: make it the one that runs, so
      // the page's chip and the file the next generation loads agree.
      if (variant) {
        this.config.updateSettings({
          model_variants: { ...this.config.settings.model_variants, [modelId]: variant },
        });
        this.models.setVariantSelection(this.config.settings.model_variants);
        this.models.setModelMixes(this.config.settings.model_mixes);
      }
      return { model: modelId, variant: variant ?? null };
    };

    return this.jobs.submit("download", { model: modelId, variant: variant ?? null }, runner);
  }

  /** Delete one part's own downloaded file, leaving every precision folder alone. */
  async deleteMixComponent(modelId: string, key: string, option: string): Promise<void> {
    const model = this.models.get(modelId);
    if (!(model instanceof AudioCppModel)) {
      throw new ModelError(`${modelId} has no per-component precision.`);
    }
    if (this.models.resident === modelId) await this.models.unload(modelId);
    const gone = await model.deleteComponentFile(key, option);
    if (!gone) throw new ModelError(`没有找到 ${key} 的 ${option} 文件，可能已经被删掉了。`);
    // A mix choice that pointed at the file is now incomplete; the render falls
    // back to the package precision until the part is downloaded again.
    void this.models.setModelMixes(this.config.settings.model_mixes);
  }

  /** One or more components' quantisations (MiniMax Music 3's inline list). */
  submitMixDownload(modelId: string, targets: { key: string; option: string }[]): Job {
    this.models.get(modelId); // validate id before queueing
    // One job per file, not one job for the lot: the Downloads page lists jobs,
    // and a batch that says "downloading" for four files at once tells the user
    // nothing about what is queued behind what.
    const jobs = targets.map((target) =>
      this.jobs.submit("download", { model: modelId, key: target.key, option: target.option }, async (handle: JobHandle) => {
        handle.phase("downloading", `正在下载 ${modelId} · ${target.key}`);
        const report = reporter(handle, 0.0, 1.0, `正在下载 ${modelId} · ${target.key}`, "downloading");
        const cancellable = Object.assign(
          (fraction: number, message = ""): void => {
            handle.checkCancelled();
            report(fraction, message);
          },
          { handle },
        );
        await this.models.downloadMixComponent(modelId, target.key, target.option, cancellable);
        return { model: modelId, key: target.key, option: target.option };
      }),
    );
    return jobs[0]!;
  }

  /**
   * Stop a download: a pause keeps the unfinished transfer (`.part`) so the
   * next download continues from it; a cancel deletes it.
   *
   * Waiting for the job to unwind before touching the files is what makes
   * "cancel" mean "nothing left" — removing a `.part` the transfer is still
   * writing would be undone by the next write.
   */
  async abortDownload(modelId: string, removePartial: boolean): Promise<void> {
    this.models.get(modelId); // validate id before touching anything
    const active = this.jobs.findActive("download", modelId);
    if (active !== null) {
      if (removePartial) this.jobs.cancel(active.id);
      else this.jobs.pause(active.id);
      await this.waitForJobStop(active.id);
    }
    if (!removePartial) return;
    await this.models.removePartial(modelId);
    this.downloadFailures.clear(modelId);
  }

  /**
   * The dedicated engine's weight package (yue2.cpp's BF16 backbone + F32 VAE).
   *
   * Deliberately not a model: it has no loader of its own, so listing it in the
   * catalogue would put something in the model picker that cannot generate.
   * The engine row in the composer is where the gap shows up, and this is what
   * fills it.
   */
  nativePackageStatus(): NativePackageInfo & { active_job_id: string | null } {
    const info = nativePackageInfo();
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.nativePackage);
    return {
      ...(info ?? {
        installed: false,
        bytes_total: 0,
        bytes_present: 0,
        files: [],
        dir: "",
        engine_binary: false,
      }),
      active_job_id: active?.id ?? null,
    };
  }

  submitNativePackageDownload(urls?: string[] | null, backbone?: string | null): Job {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.nativePackage);
    if (active !== null) return active;
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("downloading", "正在下载 yue2.cpp 的权重包");
      const report = reporter(handle, 0, 1, "正在下载 yue2.cpp 的权重包", "downloading");
      await downloadNativePackage({
        preference: this.models.downloadSource,
        token: this.models.hfToken,
        urls: urls ?? null,
        backbone: backbone ?? null,
        progress: (fraction, message) => {
          // The fetch loop reports once per chunk, so this is where a cancel
          // actually stops the transfer instead of only marking the job.
          handle.checkCancelled();
          report(fraction, message);
        },
      });
      return { package: DOWNLOAD_TARGET.nativePackage, dir: nativePackageInfo()?.dir ?? null };
    };
    return this.jobs.submit(
      "download",
      // The request is what a retry replays: pasted links and the backbone are
      // the difference between "resume this transfer" and "start some other
      // one", and without them Retry silently switched to the default hub.
      { model: DOWNLOAD_TARGET.nativePackage, urls: urls ?? null, backbone: backbone ?? null },
      runner,
    );
  }

  /** The yue2.cpp engine on disk, plus the newest GitHub release when reachable. */
  async yue2EngineStatus(refresh = false): Promise<Yue2EngineState> {
    // The release check is cached for ten minutes because api.github.com
    // allows 60 anonymous calls an hour and this card asks on every visit.
    // The retry button is how someone gets past it without waiting.
    if (refresh) forgetReleaseCache();
    const state = await yue2EngineState();
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.yue2Engine);
    return { ...state, active_job_id: active?.id ?? null };
  }

  /**
   * Install or update the yue2.cpp engine from `Dimfantasy/yue2.cpp-windows`.
   *
   * The installer already carries a Vulkan build, so this is an update path
   * first and a repair path second — and the only way to get the CUDA build
   * without making every user download 534 MB they may not want.
   */
  submitYue2EngineInstall(version?: string, backend?: string | null): Job {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.yue2Engine);
    if (active !== null) return active;
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("downloading", "正在下载 yue2.cpp 引擎");
      const report = reporter(handle, 0, 1, "正在下载 yue2.cpp 引擎", "downloading");
      await installYue2Engine({
        version,
        backend: backend ?? null,
        progress: (fraction, message) => {
          // The download reports once per chunk, so a cancel takes effect on
          // the next one instead of only marking the job as cancelled.
          handle.checkCancelled();
          report(fraction, message);
        },
      });
      return { engine: DOWNLOAD_TARGET.yue2Engine, dir: yue2EngineDir() };
    };
    return this.jobs.submit(
      "download",
      { model: DOWNLOAD_TARGET.yue2Engine, version: version ?? "latest", backend: backend ?? null },
      runner,
    );
  }

  /* ------------------------------------------------------ acemusic.cpp */

  /** The acemusic.cpp engine on disk, plus the newest GitHub release. */
  async acemusicEngineStatus(refresh = false): Promise<AcemusicEngineState> {
    if (refresh) forgetAcemusicReleaseCache();
    const state = await acemusicEngineState();
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.acemusicEngine);
    return { ...state, active_job_id: active?.id ?? null };
  }

  /** Install or update one acemusic.cpp build from `Dimfantasy/acemusic.cpp-windows`. */
  submitAcemusicEngineInstall(version?: string, backend?: string | null): Job {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.acemusicEngine);
    if (active !== null) return active;
    if (this.jobs.findActive("generate", ACEMUSIC_MODEL_ID) !== null) {
      throw new ModelError(
        "ACE Music is rendering right now. Wait for it to finish or cancel it before updating the engine.",
      );
    }
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("downloading", "正在下载 acemusic.cpp 引擎");
      const report = reporter(handle, 0, 1, "正在下载 acemusic.cpp 引擎", "downloading");
      // Windows cannot replace an executable another process is running.
      await stopAcemusicEngineAndWait();
      await installAcemusicEngine({
        version,
        backend: backend ?? null,
        progress: (fraction, message) => {
          handle.checkCancelled();
          report(fraction, message);
        },
      });
      return { engine: DOWNLOAD_TARGET.acemusicEngine, dir: acemusicEngineDir() };
    };
    return this.jobs.submit(
      "download",
      { model: DOWNLOAD_TARGET.acemusicEngine, version: version ?? "latest", backend: backend ?? null },
      runner,
    );
  }

  /* ---------------------------------------------------------------- lora */

  /**
   * The LoRA shelf: the curated few, the rest as links, and what is on disk.
   *
   * A LoRA is one folder under `<data>/lora/<family>/<id>` — the native engine
   * scans that folder at start and takes a request's `adapters` entry by the
   * folder name, so the shelf is literally what the engine can see. The two
   * families are kept apart because they are mounted in different places: a
   * YuE2 adapter is a knob on the composer, an ACE-Step one is a session
   * option the decoder reloads for.
   */
  loraState(): {
    catalog: typeof LORA_CATALOG;
    links: typeof LORA_LINKS;
    installed: { yue2: ReturnType<typeof installedLoras>; ace: ReturnType<typeof installedLoras> };
    mounts: { yue2: LoraMountSetting[]; ace: LoraMountSetting[] };
    dirs: { yue2: string; ace: string };
    studio: { dir: string | null; adapters: number };
  } {
    const studio = studioAdaptersDir();
    return {
      catalog: LORA_CATALOG,
      links: LORA_LINKS,
      installed: { yue2: installedLoras("yue2"), ace: installedLoras("ace") },
      mounts: { yue2: this.config.settings.lora_yue2, ace: this.config.settings.lora_ace },
      dirs: { yue2: loraFamilyDir("yue2"), ace: loraFamilyDir("ace") },
      studio: { dir: studio, adapters: studio ? countAdapters(studio) : 0 },
    };
  }

  /** Fetch one adapter from the catalogue into its folder. */
  submitLoraInstall(id: string): Job {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.lora);
    if (active !== null) return active;
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("downloading", "正在下载 LoRA");
      const report = reporter(handle, 0, 1, "正在下载 LoRA", "downloading");
      await installLora(id, {
        progress: (fraction, message) => {
          handle.checkCancelled();
          report(fraction, message);
        },
      });
      // The adapters folder is scanned when the engine starts, so a new folder
      // is invisible until it does.
      stopNativeEngine();
      return { lora: id, dir: loraFamilyDir("yue2") };
    };
    return this.jobs.submit("download", { model: DOWNLOAD_TARGET.lora, version: id }, runner);
  }

  /** Throw one adapter away, and forget it if it was mounted. */
  removeLora(family: LoraFamily, id: string): boolean {
    if (!removeLoraEntry(family, id)) return false;
    const key = family === "yue2" ? "lora_yue2" : "lora_ace";
    const mounts = this.config.settings[key];
    const kept = mounts.filter((mount) => mount.id !== id);
    if (kept.length !== mounts.length) this.config.updateSettings({ [key]: kept });
    stopNativeEngine();
    return true;
  }

  /**
   * Copy adapters out of another folder into ours.
   *
   * For YuE2 this is usually YuE2 Studio's own adapters folder — same engine,
   * same layout, so a copy instead of a download. For ACE-Step it is whatever
   * someone downloaded from the hub: one file per adapter. The engine rescans
   * its adapters folder only when it starts, so it is stopped afterwards — the
   * next render picks the new folders up (ACE's next render loads them fresh
   * either way, because an adapter is a session option).
   */
  submitLoraImport(from: string | null, family: LoraFamily = "yue2"): Job {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.lora);
    if (active !== null) return active;
    const source = from?.trim() || (family === "yue2" ? studioAdaptersDir() : null);
    if (!source) {
      throw new ModelError(
        family === "yue2"
          ? "没找到 YuE2 Studio 的适配器目录，请手动选一个文件夹。"
          : "选一个放着 ACE-Step 适配器的文件夹。",
      );
    }
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("downloading", "正在导入 LoRA");
      const report = reporter(handle, 0, 1, "正在导入 LoRA", "downloading");
      const result = await importLoras(
        source,
        {
          progress: (fraction, message) => {
            handle.checkCancelled();
            report(fraction, message);
          },
        },
        family,
      );
      stopNativeEngine();
      return {
        imported: result.imported,
        skipped: result.skipped,
        blocked: result.blocked,
        dir: loraFamilyDir(family),
      };
    };
    return this.jobs.submit("download", { model: DOWNLOAD_TARGET.lora, version: "import" }, runner);
  }

  /** Stop the package download: pause keeps the `.part`, cancel removes it. */
  async abortNativePackageDownload(removePartial: boolean): Promise<void> {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.nativePackage);
    if (active !== null) {
      if (removePartial) this.jobs.cancel(active.id);
      else this.jobs.pause(active.id);
      await this.waitForJobStop(active.id);
    }
    if (!removePartial) return;
    const info = nativePackageInfo();
    if (!info) return;
    for (const file of info.files) {
      await rm(join(info.dir, `${file.name}.part`), { force: true }).catch(() => {});
    }
  }

  /**
   * Delete the native engine's weight package.
   *
   * The model row's trash only reaches audio.cpp weights, and a native-only
   * entry has none — so 7 GB of yue2 weights had no delete path in the UI at
   * all. This is the one that removes them, leaving the engine binary alone.
   */
  async deleteNativePackage(): Promise<{ files: string[]; bytes: number }> {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.nativePackage);
    if (active !== null) {
      this.jobs.cancel(active.id);
      await this.waitForJobStop(active.id);
    }
    // The engine holds the GGUFs open while it runs, and Windows will not
    // unlink them then.
    stopNativeEngine();
    return removeNativePackage();
  }

  /* ------------------------------------------------------------ downloads */

  /**
   * Every transfer in flight, whichever store owns it.
   *
   * The job queue holds model, package and engine downloads; `PluginStore`
   * holds its own. Before this the two were only visible on the page that
   * started them, so a stuck one could hold the queue while the person who
   * started it looked at a page that said nothing.
   */
  async downloads(): Promise<DownloadsSnapshot> {
    const names = new Map<string, string>();
    const nameOf = (id: string): string | null => {
      const cached = names.get(id);
      if (cached) return cached;
      const name = this.catalogName(id);
      if (name) names.set(id, name);
      return name;
    };
    return downloadSnapshot(this.jobs.list(200), await this.plugins.status(), nameOf);
  }

  /**
   * Stop one download: a pause keeps the `.part` so the next attempt resumes,
   * a cancel throws it away.
   *
   * Waiting for the transfer to unwind before deleting anything is what makes
   * "cancel" mean "nothing left" — removing a `.part` a live socket is still
   * writing would just be recreated on the next chunk.
   */
  async stopDownload(id: string, mode: "pause" | "cancel"): Promise<void> {
    if (id.startsWith("plugin:")) {
      await this.plugins.abort(id.slice("plugin:".length), mode === "cancel");
      return;
    }
    const job = this.jobs.get(id);
    if (!job) throw new ModelError("这条下载已经不在队列里了，刷新页面看看。");
    if (job.kind !== "download") throw new ModelError("这个任务不是下载。");
    if (mode === "pause") this.jobs.pause(id);
    else this.jobs.cancel(id);
    await this.waitForJobStop(id);
    if (mode === "pause") return;
    await this.removeDownloadPartial(String(job.request.model ?? ""));
  }

  /**
   * Try a failed transfer again.
   *
   * What the page lists is a *job* — one attempt — so retry means submitting
   * the same request again, not resuming the old job (its runner is gone).
   * Every kind records its target in `job.request.model`, which is exactly
   * what the page that started it used, so this one dispatch covers models,
   * the native package, engines and the llm/image/instrument downloads.
   */
  async retryDownload(id: string): Promise<void> {
    if (id.startsWith("plugin:")) {
      const pluginId = id.slice("plugin:".length);
      await this.plugins.start(pluginId, this.plugins.failedVariant(pluginId));
      return;
    }
    const job = this.jobs.get(id);
    if (!job || job.kind !== "download") {
      throw new ModelError("这条下载记录已经不在队列里了，刷新页面后重新点下载即可。");
    }
    if (job.status === "queued" || job.status === "running") {
      throw new ModelError("这条下载还在进行中，不用重试。");
    }
    // The retry replaces the record rather than adding to it: the row the
    // person pressed is the attempt that failed, and it has been answered.
    this.jobs.forget(id);
    const request = job.request;
    const str = (value: unknown): string | undefined =>
      typeof value === "string" && value.trim() ? value : undefined;
    const model = String(request.model ?? "");
    const variant = str(request.variant);
    const version = str(request.version);
    const backend = str(request.backend);
    const urls = Array.isArray(request.urls)
      ? request.urls.filter((url): url is string => typeof url === "string")
      : [];
    if (model === DOWNLOAD_TARGET.nativePackage) {
      const backbone = str(request.backbone);
      this.submitNativePackageDownload(urls.length ? urls : null, backbone ?? null);
    } else if (model === DOWNLOAD_TARGET.yue2Engine) {
      this.submitYue2EngineInstall(version, backend ?? null);
    } else if (model === DOWNLOAD_TARGET.acemusicEngine) {
      this.submitAcemusicEngineInstall(version, backend ?? null);
    } else if (model === DOWNLOAD_TARGET.audiocppEngine) {
      // A pasted-link install has to be replayed as one: its assets are not on
      // GitHub, so the default install would fail where the last one worked.
      if (urls.length) this.submitAudiocppEngineInstallFromUrls(urls);
      else this.submitAudiocppEngineInstall(version, backend);
    } else if (model === DOWNLOAD_TARGET.llmEngine) this.submitLlmEngineInstall(version);
    else if (model.startsWith("llm:")) this.submitLlmModelDownload(model.slice("llm:".length));
    else if (model === DOWNLOAD_TARGET.imageEngine) this.submitImageEngineInstall(version);
    else if (model.startsWith("image:")) this.submitImageModelDownload(model.slice("image:".length));
    else if (model.startsWith("instrument:")) {
      this.submitInstrumentDownload(model.slice("instrument:".length));
    } else this.submitDownload(model, variant);
  }

  /**
   * Remove one settled record, so the list is something a person can keep
   * clean. Not a delete of the weights: this only forgets why it failed.
   *
   * The model page keeps its own record of the last failure
   * (`DownloadFailureStore`), and the downloads page reads job history — two
   * stores for one fact. Dismissing the row has to clear both, or the same
   * failure stays on two pages with only one of them dismissible.
   */
  async forgetDownload(id: string): Promise<boolean> {
    if (id.startsWith("plugin:")) return this.plugins.abandon(id.slice("plugin:".length));
    const job = this.jobs.get(id);
    if (!job || job.kind !== "download") return false;
    if (!this.jobs.forget(id)) return false;
    const model = String(job.request.model ?? "");
    if (model) this.downloadFailures.clear(model);
    // A paused row is the only pointer to its `.part`: forgetting the row
    // without the bytes would leave gigabytes nothing in the app mentions.
    if (job.paused) await this.removeDownloadPartial(model);
    return true;
  }

  /** Forget every finished download record — the "清空" button. Returns how
   *  many rows went away. */
  async clearDownloadHistory(): Promise<number> {
    let cleared = 0;
    for (const job of this.jobs.list(200)) {
      if (job.kind === "download" && (await this.forgetDownload(job.id))) cleared += 1;
    }
    for (const plugin of await this.plugins.status()) {
      if (await this.plugins.abandon(plugin.id)) cleared += 1;
    }
    return cleared;
  }

  /**
   * Stop a job from anywhere in the app.
   *
   * A download goes through the same path as the queue's own Cancel button:
   * stop it, wait for the transfer to unwind, delete the `.part`. Before this,
   * `POST /api/jobs/:id/cancel` only marked the job, so the prompt-assistant
   * and artwork panels left a half-written file behind while the downloads
   * page cleaned up — one word, two outcomes, depending on the button.
   */
  async cancelJob(id: string): Promise<Job | null> {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.kind === "download") {
      await this.stopDownload(id, "cancel");
      return this.jobs.get(id);
    }
    return this.jobs.cancel(id);
  }

  /** Delete what a cancelled transfer left behind, for the kinds that know
   *  where their bytes are. Every kind below streams to `<dest>.part`, so a
   *  cancel has to name each one — the fallback `models.removePartial` only
   *  understands catalogue model ids. */
  private async removeDownloadPartial(model: string): Promise<void> {
    if (model === DOWNLOAD_TARGET.nativePackage) {
      const info = nativePackageInfo();
      if (!info) return;
      for (const file of info.files) {
        await rm(join(info.dir, `${file.name}.part`), { force: true }).catch(() => {});
      }
      return;
    }
    if (model.startsWith("llm:")) {
      const spec = llmModelSpec(model.slice("llm:".length));
      if (!spec) return;
      await rm(`${weightsPath(this.config.paths.models, spec)}.part`, { force: true }).catch(() => {});
      await rm(`${weightsPath(this.config.paths.models, spec)}.part.meta`, { force: true }).catch(
        () => {},
      );
      return;
    }
    if (model.startsWith("image:")) {
      try {
        const spec = imageModelSpec(model.slice("image:".length));
        if (spec) await removeImagePartials(this.config.paths.models, spec);
      } catch {
        // Unknown artwork id: nothing to clean.
      }
      return;
    }
    if (model.startsWith("instrument:")) {
      await this.instruments
        .removePartials(model.slice("instrument:".length))
        .catch(() => {});
      return;
    }
    try {
      await this.models.removePartial(model);
      this.downloadFailures.clear(model);
    } catch {
      // Not a catalogue model: nothing here knows where its partial file is.
    }
  }

  /** A name for a download's request.model — a model, an LLM, an artwork
   *  checkpoint or an instrument, all in one lookup. */
  private catalogName(id: string): string | null {
    const llm = llmModelSpec(id);
    if (llm) return llm.name;
    try {
      const image = imageModelSpec(id);
      if (image) return image.name;
    } catch {
      // Unknown artwork id — fall through to the model registry.
    }
    const instrument = instrumentManifest(id);
    if (instrument) return instrument.label;
    try {
      return this.models.get(id).describe().name;
    } catch {
      return null;
    }
  }

  private async waitForJobStop(jobId: string, timeoutMs = 15_000): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const job = this.jobs.get(jobId);
      if (!job || ["done", "error", "cancelled"].includes(job.status)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async loadModel(modelId: string): Promise<ModelInfo> {
    return await this.models.load(modelId);
  }

  async unloadModel(modelId: string | null = null): Promise<ModelInfo | null> {
    return await this.models.unload(modelId);
  }

  async deleteWeights(modelId: string, variant: string | null = null): Promise<void> {
    if (
      modelId === ACEMUSIC_MODEL_ID &&
      this.jobs.findActive("generate", ACEMUSIC_MODEL_ID) !== null
    ) {
      throw new ModelError(
        "ACE Music is rendering right now. Wait for it to finish or cancel it before deleting its weights.",
      );
    }
    await this.models.deleteWeights(modelId, variant);
    this.downloadFailures.clear(modelId);

    // A pick that names a version we just deleted would leave the model page
    // saying it is missing the selected version with nothing to click. Point
    // the pick at a version still on disk, or drop it when none is left.
    const pick = this.config.settings.model_variants[modelId];
    if (!pick) return;
    let installed: string[] | null = null;
    try {
      const info = await this.models.get(modelId).status();
      if ((info.variants ?? []).length > 0) {
        installed = (info.variants ?? []).filter((v) => v.on_disk).map((v) => v.id);
      }
    } catch {
      // The entry left the registry with its last file; the pick is moot.
      installed = [];
    }
    if (installed === null || installed.includes(pick)) return;
    const map = { ...this.config.settings.model_variants };
    const next = installed[0];
    if (next) map[modelId] = next;
    else delete map[modelId];
    this.config.updateSettings({ model_variants: map });
    this.models.setVariantSelection(map);
  }

  /**
   * Point variant picks at a file that is on disk.
   *
   * Picking a chip for a version that is not downloaded is a download request,
   * and that is how the page reads it — but if the app is closed before the
   * download starts, the pick is left naming a file that never arrives. The
   * model still runs (the weights lookup falls back to the largest quant on
   * disk), while the row says it is missing the selected version.
   *
   * Startup only: after this, a finished download sets its own pick, a paused
   * one is left alone on purpose, and picking an undownloaded chip means the
   * row's download button, not a silent install.
   */
  async healVariantPicks(): Promise<void> {
    const picks = { ...this.config.settings.model_variants };
    let changed = false;
    for (const [id, pick] of Object.entries(picks)) {
      let model: AudioCppModel;
      try {
        const found = this.models.get(id);
        if (!(found instanceof AudioCppModel)) continue;
        model = found;
      } catch {
        continue;
      }
      if (!(model.describe().variants ?? []).length) continue;
      let info: ModelInfo;
      try {
        info = await model.status();
      } catch {
        continue;
      }
      const variants = info.variants ?? [];
      if (variants.some((v) => v.id === pick && v.on_disk)) continue;
      const onDisk = variants.filter((v) => v.on_disk);
      // Nothing downloaded at all: the pick names the file the user means to
      // fetch, and the row's button offers exactly that.
      if (onDisk.length === 0) continue;
      // Mid-download: the pick is the transfer that is paused, keep it.
      if (await model.hasPartialFor(pick)) continue;
      const largest = onDisk.reduce((best, v) =>
        (v.size_bytes ?? -1) > (best.size_bytes ?? -1) ? v : best,
      );
      picks[id] = largest.id;
      changed = true;
    }
    if (!changed) return;
    this.config.updateSettings({ model_variants: picks });
    this.models.setVariantSelection(picks);
  }

  /**
   * Per-component precision for a package model (MiniMax Music 3).
   *
   * Read: what the dialog needs — every component, its options, and which of
   * them have bytes on disk (a precision folder counts, so picking the
   * already-installed Q8 everywhere costs no download).
   *
   * Write: the whole choice at once, `null` to go back to the whole-package
   * precision. Saved in settings, so it survives a restart and the next render
   * assembles `<package>/mix` from it.
   */
  async modelMix(modelId: string): Promise<ModelMixState> {
    const model = this.models.get(modelId);
    if (!(model instanceof AudioCppModel)) {
      throw new ModelError(`${modelId} has no per-component precision.`);
    }
    const state = await model.mixState();
    if (state === null) throw new ModelError(`${modelId} has no per-component precision.`);
    // A part that is being fetched right now is server state, not dialog state:
    // switching pages and coming back must still show "downloading 43%".
    const job = this.jobs.findActive("download", modelId);
    const component = job?.request?.key;
    const option = job?.request?.option;
    if (job && typeof component === "string" && typeof option === "string") {
      for (const part of state.components) {
        for (const candidate of part.options) {
          if (part.key === component && candidate.id === option) {
            candidate.active = true;
            candidate.progress = job.progress;
          }
        }
      }
    }
    return state;
  }


  async setModelMix(modelId: string, choice: unknown): Promise<ModelInfo> {
    const model = this.models.get(modelId);
    if (!(model instanceof AudioCppModel)) {
      throw new ModelError(`${modelId} has no per-component precision.`);
    }
    const spec = model.spec.mix;
    if (!spec) throw new ModelError(`${modelId} has no per-component precision.`);
    const cleaned = cleanChoice(spec, choice);
    /**
     * A client that names only some parts must not switch the mix off: the
     * components it left out are filled from what is on disk. An empty choice
     * is the explicit "go back to the whole precision" and stays empty.
     */
    const full = Object.keys(cleaned).length > 0 ? await model.completeMixChoice(cleaned) : cleaned;
    const mixes = { ...this.config.settings.model_mixes };
    if (Object.keys(full).length === 0) delete mixes[modelId];
    else mixes[modelId] = full;
    this.config.updateSettings({ model_mixes: mixes });
    this.models.setModelMixes(mixes);
    return this.getModel(modelId);
  }

  /**
   * Complete a saved per-part precision that is missing components.
   *
   * A preset on an older build wrote only the three components that have
   * several precisions, so the saved choice had three of five keys and the mix
   * quietly switched itself off — the model then read as "not installed" with
   * every part on disk. Idempotent: a complete choice comes back unchanged.
   */
  private async healModelMixes(): Promise<void> {
    const saved = this.config.settings.model_mixes;
    if (Object.keys(saved).length === 0) return;
    const next: Record<string, Record<string, string>> = {};
    let changed = false;
    for (const [id, choice] of Object.entries(saved)) {
      let full = choice;
      try {
        const model = this.models.get(id);
        if (model instanceof AudioCppModel) full = await model.completeMixChoice(choice);
      } catch {
        // The entry left the catalogue: keep whatever was saved.
      }
      next[id] = full;
      if (Object.keys(full).length !== Object.keys(choice).length) changed = true;
    }
    if (!changed) return;
    this.config.updateSettings({ model_mixes: next });
    this.models.setModelMixes(next);
  }

  /**
   * One short render through the normal path, timed, and thrown away: the
   * quickest way to learn whether a model actually runs here, and how fast,
   * without a sound landing in the library. Loads the model if it is not
   * resident, which is part of what is being measured.
   */
  async selfTestModel(modelId: string): Promise<ModelSelfTest> {
    const model = this.models.get(modelId); // throws ModelError on an unknown id
    const info = model.describe();
    const device = (await this.health()).device;
    const fail = (error: string, elapsedS = 0): ModelSelfTest => ({
      model: modelId,
      device,
      ok: false,
      elapsed_s: elapsedS,
      rendered_s: null,
      error,
    });
    if (info.task !== "gen" && info.task !== "tts") {
      return fail(
        `${info.name} is a ${info.task} model: the self-test renders a one-second clip from a ` +
          `prompt and has nothing to feed it. Run it on a real sound instead.`,
      );
    }
    if (info.requires_voice_reference) {
      return fail(
        `${info.name} only reads with a cloned voice, so it has no voice of its own to test ` +
          `with. Try it from the Voice Lab instead.`,
      );
    }

    // Through the queue, like any render: running beside a job could load
    // this model over one that is mid-render. The route waits for the job,
    // which the runner settles; a job cancelled before it starts settles it
    // from the poll below instead.
    let settle!: (result: ModelSelfTest) => void;
    const result = new Promise<ModelSelfTest>((resolve) => (settle = resolve));
    const job = this.jobs.submit("selftest", { model: modelId }, async (handle) => {
      const started = Date.now();
      try {
        if (!model.loaded) {
          handle.phase("loading", `Loading ${info.name}`);
          await this.models.load(modelId);
        }
        this.models.touch();
        handle.phase("generating", "Self-test");
        const rendered =
          info.task === "gen"
            ? await model.generate("a single short wooden click", 1, {
                steps: info.defaults.steps ?? null,
              })
            : await model.speak("Audream self test.", {});
        const samples = rendered.audio[0]?.length ?? 0;
        settle({
          model: modelId,
          device,
          ok: true,
          elapsed_s: round3((Date.now() - started) / 1000),
          rendered_s: round3(samples / rendered.sampleRate),
          error: null,
        });
      } catch (exc) {
        settle(fail(exc instanceof Error ? exc.message : String(exc), round3((Date.now() - started) / 1000)));
      }
      return { sounds: [] };
    });
    const watch = setInterval(() => {
      const status = this.jobs.get(job.id)?.status;
      if (status === "cancelled") settle(fail("Cancelled before it ran."));
    }, 500);
    try {
      return await result;
    } finally {
      clearInterval(watch);
    }
  }

  /* ------------------------------------------------------------- generate */

  submitGenerate(request: GenerateRequest): Job {
    const model = this.models.get(request.model); // throws ModelError on unknown id
    const info = model.describe();
    // An extend names a *target* length: past the model's single-pass ceiling it
    // is rendered as a series of windows (see `extendWindowed`), so the ceiling
    // does not apply to it. Every other request is refused rather than clamped —
    // rendering something other than what was asked for is its own bug report.
    const windowedExtend = request.edit === "extend";
    if (!windowedExtend && request.duration_s > info.max_duration_s) {
      throw new ModelError(
        `${info.name} generates at most ${g(info.max_duration_s)}s; ` +
          `${g(request.duration_s)}s was requested.`,
      );
    }
    if (info.max_cfg !== null && info.max_cfg !== undefined && request.cfg !== null && request.cfg !== undefined && request.cfg > info.max_cfg) {
      // Refused rather than clamped: silently rendering at a different guidance
      // than asked for is how you get a "why does seed 7 sound different" bug
      // report. Past this ceiling the output is broadband noise, so failing
      // loudly is the kinder outcome.
      throw new ModelError(
        `${info.name} is tuned for a guidance scale of ` +
          `${g(info.defaults.cfg ?? 1.0)} and degrades into noise above ` +
          `${g(info.max_cfg)}; cfg ${g(request.cfg)} was requested. ` +
          `Lower the CFG scale to ${g(info.max_cfg)} or less.`,
      );
    }

    // A named separator is checked on submit, like the edit source above, so a
    // wrong id fails now rather than after a full render.
    if (request.separate?.model) {
      const sep = this.models.get(request.separate.model).describe();
      if (sep.task !== "sep") {
        throw new ModelError(`${sep.name} does not support stem separation.`);
      }
    }

    // Resolve the session up front rather than inside the runner: the id comes
    // back on the job's request, so a brand-new session shows up in the sidebar
    // the moment the job is queued instead of only once the first sound lands,
    // which can be minutes later.
    const hadSession = request.session_id ? this.db.getSession(request.session_id) !== null : false;
    const aceModel = info.engines?.some((e) => e.id === "acemusic") === true;
    const fallbackTitle = aceModel
      ? acemusicPlanCaption(request.plan) ||
        request.track_name?.trim() ||
        ((request.score ?? "").trim() ? "Score take" : "ACE Music")
      : "";
    const req: GenerateRequest = {
      ...request,
      session_id: this.ensureSession({
        ...request,
        title: request.prompt.trim() || fallbackTitle,
      }),
    };

    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      try {
        return await this.runGenerate(handle, req);
      } catch (exc) {
        // Cancelled or failed before writing anything: don't strand an empty
        // session in the sidebar. deleteIfEmpty only prunes a session with no
        // sounds, so a partly-successful batch stays.
        if (req.session_id && this.db.deleteIfEmpty(req.session_id)) {
          log.info(`pruned empty session ${req.session_id}`);
        }
        throw exc;
      }
    };

    try {
      return this.jobs.submit("generate", { ...req }, runner);
    } catch (exc) {
      // Too many queued generations is a 429 and the job never ran, but the
      // session was already resolved above: drop the one we just created rather
      // than leave an empty thread in the sidebar for a request that was
      // refused. A session the caller named is left alone, empty or not.
      if (!hadSession && req.session_id && this.db.deleteIfEmpty(req.session_id)) {
        log.info(`pruned empty session ${req.session_id}`);
      }
      throw exc;
    }
  }

  private async runGenerate(
    handle: JobHandle,
    req: GenerateRequest,
  ): Promise<Record<string, unknown>> {
    const model = this.models.get(req.model);
    const info = model.describe();
    const origin = req.origin ?? null;

    // An edit of an existing sound: resolve the source before loading
    // anything, so a bad id fails in milliseconds rather than after a model
    // load. The schema already guarantees `edit` and `source_sound_id` come
    // together.
    let source: Sound | null = null;
    if (req.edit && req.source_sound_id) {
      if (req.edit !== "restyle" && !info.supports[req.edit]) {
        throw new ModelError(`${info.name} cannot ${req.edit} an existing sound.`);
      }
      source = this.db.getSound(req.source_sound_id);
      if (source === null) throw new ModelError(`Source sound '${req.source_sound_id}' not found.`);
      if (req.edit === "extend" && req.duration_s <= source.duration_s) {
        throw new ModelError(
          `Extending needs a duration longer than the source (${g(round3(source.duration_s))}s).`,
        );
      }
      // A target past the model's own ceiling is not refused: it is run as a
      // series of windowed passes instead. See `extendWindowed`.
      if (req.edit === "repaint" && (req.edit_options?.repaint_end_s ?? 0) > source.duration_s) {
        throw new ModelError(`Repaint window ends past the source (${g(round3(source.duration_s))}s).`);
      }
    }

    // Which engine this render runs on, for a model that offers a choice.
    // Resolved before loading anything: asking for an engine that is not
    // installed must fail in milliseconds, not after a model load. A model
    // with no choice resolves to null and audio.cpp, exactly as before.
    let engine: string | null = null;
    if (info.engines?.length) {
      const picked = req.engine
        ? info.engines.find((e) => e.id === req.engine)
        : info.engines.find((e) => e.default);
      if (!picked) {
        throw new ModelError(
          `${info.name} does not offer the '${req.engine}' engine. ` +
            `Available: ${info.engines.map((e) => e.id).join(", ")}.`,
        );
      }
      if (!picked.available) {
        throw new ModelError(
          `${info.name} cannot run on ${picked.id} yet: ${picked.reason ?? "not installed"}. ` +
            `Pick the other engine, or install this one from the model's page.`,
        );
      }
      engine = picked.id;
    }
    const yue2Run = engine === "yue2cpp";
    const aceRun = engine === "acemusic";
    const nativeRun = yue2Run || aceRun;
    if (req.edit === "restyle" && !aceRun) {
      throw new ModelError(
        "Restyling from music codes runs on the ACE Music engine; pick an ACE Music model.",
      );
    }
    const aceSampler = aceRun
      ? String(req.request_options?.sampler ?? "ab3") === "euler"
        ? "euler"
        : "ab3"
      : null;
    /** An ACE take whose saved codes can be rendered again without its LM.
     *  Only trusted while the request still describes the same song: a changed
     *  style, lyric, plan, score, model/engine, arrangement seed or length
     *  would make those codes belong to another arrangement. */
    let aceReplay: { source: Sound; tokens: string } | null = null;
    if (req.replay_sound_id && aceRun && !req.edit) {
      const replaySource = this.db.getSound(req.replay_sound_id);
      const tokens = replaySource
        ? (this.db.getSoundMusicTokens(replaySource.id)?.trim() ?? "")
        : "";
      if (
        replaySource !== null &&
        aceReplayMatches({
          source: replaySource,
          tokens,
          model: req.model,
          engine,
          prompt: req.prompt,
          lyrics: req.lyrics,
          plan: req.plan,
          score: req.score,
          melodySeed: req.melody_seed,
          durationS: req.duration_s,
        })
      ) {
        aceReplay = { source: replaySource, tokens };
        log.info(
          `replaying ${req.replay_sound_id} from saved music codes ` +
            `(seed ${req.seed ?? "random"}, steps ${req.steps ?? "default"}, sampler ${aceSampler})`,
        );
      } else {
        log.info(`replay state for ${req.replay_sound_id} ignored: the arrangement changed`);
      }
    }

    // acemusic.cpp's language model always starts from a caption, even when a
    // plan or a score is supplied. It has no "caption-less" route, so a blank
    // style box without those is refused here rather than by the engine's 400.
    // With a plan (its own rewritten style) or a score, the effective caption
    // is filled below; that is what makes the workbench's empty style box real.
    const aceFallbackCaption =
      aceRun && !req.prompt.trim()
        ? (acemusicPlanCaption(req.plan) ??
          ((req.plan ?? "").trim()
            ? "A song following the given arrangement plan"
            : (req.score ?? "").trim()
              ? "A song performed from the given musical score"
              : ""))
        : "";
    if (aceRun && !req.prompt.trim() && !aceFallbackCaption) {
      throw new ModelError(
        `${info.name} needs a style description, or an arrangement plan / score to work from.`,
      );
    }
    const renderPrompt = req.prompt.trim() ? req.prompt : aceFallbackCaption;

    /**
     * Extending a native take is a different job from extending an audio.cpp
     * one. audio.cpp repaints past the end of the clip; yue2.cpp sings on from
     * the clip's own semantic stream — the codes it was already sung from —
     * and hands back the section it was conditioned on along with the new
     * material. So the target length is planned here (`planNativeExtend`), the
     * render is asked for section + new, and only the part past the section is
     * spliced onto the source's own samples.
     */
    const nativeExtend = yue2Run && req.edit === "extend" && source !== null;
    // ACE Music's continuation is a third kind of extend: the engine keeps the
    // source's latents for the opening section and writes the rest from the
    // source's music codes. It is not the windowed audio.cpp splice, and it
    // cannot add a new score or extend past the model's 600 s ceiling.
    const aceExtend = aceRun && req.edit === "extend" && source !== null;
    // Any library sound can be restyled through ACE Music's saved (or read)
    // music codes: the DiT conditions come from the new request, the codes
    // keep the tune, and the language model is not run.
    const aceRestyle = aceRun && req.edit === "restyle" && source !== null;
    if (nativeExtend && req.duration_s > info.max_duration_s) {
      throw new ModelError(
        `Extending on the yue2.cpp engine tops out at ${g(info.max_duration_s)}s: the ` +
          `continuation and the ${EXTEND_CONTEXT_S}s of source it is conditioned on ` +
        `come out of one render.`,
      );
    }
    if (aceExtend && req.duration_s > info.max_duration_s) {
      throw new ModelError(
        `Extending on the acemusic.cpp engine tops out at ${g(info.max_duration_s)}s: the ` +
          `source section and the new material come out of one song.`,
      );
    }
    if (aceRestyle && source && source.duration_s > info.max_duration_s) {
      throw new ModelError(
        `Restyling on acemusic.cpp supports sources up to ${g(info.max_duration_s)}s.`,
      );
    }

    // A blank prompt is only justified by content this model can actually use —
    // see `carriesContentFor`. The schema checked that the body carried
    // *something*; here is where the something has to be something for this model.
    if (!req.prompt.trim() && !carriesContentFor({
      edit: req.edit ?? null,
      lyrics: req.lyrics,
      score: req.score,
      plan: req.plan,
      supportsLyrics: info.supports.lyrics === true,
      readsScore: nativeRun,
      readsPlan: aceRun,
    })) {
      const what = [
        (req.lyrics ?? "").trim() ? "lyrics" : "",
        (req.score ?? "").trim() ? "score" : "",
        (req.plan ?? "").trim() ? "plan" : "",
      ]
        .filter(Boolean)
        .join(" / ");
      throw new ModelError(
        `${info.name} would render this request with nothing to go on: it does not ` +
          `read the ${what || "content"} it was given. Write a prompt, or pick a model that does.`,
      );
    }

    // How long the piece is. Three answers, in order of authority:
    //   - the caller states it (the normal case);
    //   - an instrumental has a length of its own. Neither estimator has
    //     anything to work with when there are no words — ACE-Step planned a
    //     nine-second phrase, MiniMax fell back to 20 s — so a family that
    //     names one is asked for it outright (see `instrumental_default_s`);
    //   - the family plans it. ACE-Step's length option documents "non-positive
    //     lets the planner choose", so the request simply carries none;
    //   - the words imply it. MiniMax Music 3 needs a positive budget and has
    //     no auto mode, so the estimate in models/autoDuration.ts supplies one.
    // An edit always carries a target of its own, so auto does not apply there.
    const autoDuration =
      !aceReplay && !req.edit && Boolean(req.auto_duration) && info.auto_duration !== null;
    const autoSeconds = autoTargetDuration({
      auto: autoDuration,
      mode: info.auto_duration ?? null,
      instrumentalDefaultS: info.instrumental_default_s,
      lyrics: info.supports.lyrics ? req.lyrics : null,
      fallbackS: info.defaults.duration_s ?? req.duration_s,
      maxS: info.max_duration_s,
    });
    const targetDurationS = autoSeconds ?? req.duration_s;
    if (autoDuration) {
      // One line, because "why is this take a different length than I asked
      // for" is a question the log should answer without a debugger.
      const noWords = !(req.lyrics ?? "").trim();
      log.info(
        `${info.id}: auto length — ` +
          (autoSeconds === null
            ? "none sent, the model plans it"
            : `budget ${autoSeconds}s, ${
                noWords ? "the instrumental default (no lyrics)" : "estimated from the lyrics"
              }`),
      );
    }

    // The native engine owns its own process, so audio.cpp's weights are not
    // resolved for it — loading them would only prove they exist.
    if (!nativeRun && !model.loaded) {
      handle.phase("loading", `Loading ${info.name}`);
      await this.models.load(req.model, (f, m) => handle.progress(f * 0.3, m, "loading"));
    }
    this.models.touch();

    // The edit routes want the clip at the model's own rate — same
    // constraint as stem separation (see runSeparate), same fix: resample
    // into a temp file rather than push that onto every library sound.
    let editSpec: EditSpec | null = null;
    let editTmp: string | null = null;
    /** Set when the extend has to be windowed: the source's own samples. */
    let windowed: { audio: dsp.Audio; sampleRate: number } | null = null;
    if (source && req.edit && !nativeExtend && !aceExtend && !aceRestyle) {
      const sourcePath = this.absolutePath(source.id);
      if (sourcePath === null) throw new ModelError(`Source sound '${source.id}' has no file on disk.`);
      let inputPath = sourcePath;
      const { audio: sourceAudio, sampleRate: sourceRate } = dsp.readWav(sourcePath);
      if (sourceRate !== info.sample_rate) {
        editTmp = await mkdtemp(join(tmpdir(), "audream-edit-resample-"));
        inputPath = join(editTmp, "resampled.wav");
        dsp.writeWav(
          inputPath,
          dsp.resampleAudio(sourceAudio, sourceRate, info.sample_rate),
          info.sample_rate,
        );
      }
      editSpec = {
        kind: req.edit,
        sourceAudioPath: inputPath,
        sourceDurationS: sourceAudio[0].length / sourceRate,
        options: req.edit_options ?? {},
      };
      // A target past what the model can render in one pass is run as a series
      // of windowed passes instead of refused — see `extendWindowed`. The
      // samples are kept rather than re-read there, since they are already
      // decoded here.
      if (req.edit === "extend" && req.duration_s > info.max_duration_s) {
        windowed = { audio: sourceAudio, sampleRate: sourceRate };
      }
    }

    // A native extend is conditioned on the take's own semantic stream, so
    // both it and the samples have to be there before anything renders. The
    // stream is only kept for takes this engine sung (see
    // `AudreamService.runGenerate`'s write-back below), which is why the
    // message names the remedy rather than a flag.
    let extend: {
      plan: ReturnType<typeof planNativeExtend>;
      audio: dsp.Audio;
      sampleRate: number;
      tokens: string;
    } | null = null;
    if (nativeExtend && source) {
      const sourcePath = this.absolutePath(source.id);
      if (sourcePath === null) throw new ModelError(`Source sound '${source.id}' has no file on disk.`);
      // A take this app did not generate (an import, or one made before the
      // engine kept its stream) has no codes of its own. Read them off the
      // audio once and keep them, so extending it works like any other take
      // and the next one does not pay for this again.
      let tokens = this.db.getSoundTokens(source.id);
      if (!tokens) {
        tokens = await tokenizeAudio(sourcePath);
        this.db.setSoundTokens(source.id, tokens);
      }
      const { audio, sampleRate } = dsp.readWav(sourcePath);
      extend = {
        plan: planNativeExtend(dsp.frameCount(audio) / sampleRate, req.duration_s),
        audio,
        sampleRate,
        tokens,
      };
    }

    // ACE Music's source material: the take's audio becomes raw latents
    // (/vae, encoder weight) and its music codes come from the codes saved
    // with the take or are read back off those latents (/tokenize, tokenizer
    // weight). Both weights live in the Settings → Plugins card for this
    // feature and nowhere else.
    let aceExtendData: {
      latents: Buffer;
      tokens: string;
      audio: dsp.Audio;
      sampleRate: number;
    } | null = null;
    if (aceExtend && source) {
      const sourcePath = this.absolutePath(source.id);
      if (sourcePath === null) throw new ModelError(`Source sound '${source.id}' has no file on disk.`);
      const { audio: sourceAudio, sampleRate: sourceRate } = dsp.readWav(sourcePath);
      let input = { path: sourcePath, audio: sourceAudio };
      let tempDir: string | null = null;
      if (sourceRate !== info.sample_rate) {
        const resampled = dsp.resampleAudio(sourceAudio, sourceRate, info.sample_rate);
        tempDir = await mkdtemp(join(tmpdir(), "audream-ace-extend-"));
        const path = join(tempDir, "source.wav");
        dsp.writeWav(path, resampled, info.sample_rate);
        input = { path, audio: resampled };
      }
      try {
        handle.phase("generating", "Reading the take for ACE Music");
        const latents = await encodeAcemusicAudioToLatents(input.path);
        const frames = latents.length / (128 * 4);
        let tokens = this.db.getSoundMusicTokens(source.id)?.trim() ?? "";
        const saved = tokens ? tokens.split(",").filter((part) => part.trim()).length : 0;
        if (!tokens || saved !== frames) {
          // The saved codes describe the last full render; after the audio was
          // trimmed, imported, or produced before the codes were kept, they no
          // longer line up with the latents of the file being extended.
          const tokenizeCaption = renderPrompt.trim() || source.prompt?.trim() || "";
          const tokenizeLyrics = (req.lyrics ?? "").trim() || source.lyrics?.trim() || "";
          tokens = await tokenizeAcemusicLatents(
            latents,
            tokenizeCaption,
            tokenizeLyrics,
          );
        }
        aceExtendData = { latents, tokens, audio: input.audio, sampleRate: info.sample_rate };
      } finally {
        if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    // ACE Music restyle: the tune comes from the take's music codes. A take
    // that already has matching codes skips the encoder/tokenizer; anything
    // else (imports, other engines, edited audio) is read through them.
    let aceRestyleCodes: string | null = null;
    if (aceRestyle && source) {
      const saved = this.db.getSoundMusicTokens(source.id)?.trim() ?? "";
      const savedCount = saved ? saved.split(",").filter((part) => part.trim()).length : 0;
      if (saved && Math.abs(savedCount / 25 - source.duration_s) <= 0.5) {
        aceRestyleCodes = saved;
      } else {
        handle.phase("generating", "Reading the take for ACE Music");
        const sourcePath = this.absolutePath(source.id);
        if (sourcePath === null) throw new ModelError(`Source sound '${source.id}' has no file on disk.`);
        const { audio: sourceAudio, sampleRate: sourceRate } = dsp.readWav(sourcePath);
        let inputPath = sourcePath;
        let tempDir: string | null = null;
        if (sourceRate !== info.sample_rate) {
          tempDir = await mkdtemp(join(tmpdir(), "audream-ace-restyle-"));
          inputPath = join(tempDir, "source.wav");
          dsp.writeWav(
            inputPath,
            dsp.resampleAudio(sourceAudio, sourceRate, info.sample_rate),
            info.sample_rate,
          );
        }
        try {
          const latents = await encodeAcemusicAudioToLatents(inputPath);
          const caption = source.prompt?.trim() || renderPrompt.trim();
          const lyrics = source.lyrics?.trim() || (req.lyrics ?? "").trim();
          aceRestyleCodes = await tokenizeAcemusicLatents(latents, caption, lyrics);
        } finally {
          if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      handle.phase("generating", "Restyling from music codes");
    }

    const soundIds: string[] = [];
    const n = req.variations;
    // An ACE Music batch is one arrangement performed several ways: hold the
    // arrangement seed across the takes and carry the first plan into the rest,
    // rather than letting every take roll its own song. The flow seed still
    // moves per take (see variationSeed).
    const aceBatchLmSeed =
      aceRun && n > 1 && aceReplay === null
        ? (req.melody_seed ?? Math.floor(Math.random() * (2 ** 31 - 1)))
        : null;
    let acePlan = aceRun ? (req.plan ?? null) : null;
    let aceScore = aceRun ? (req.score ?? null) : null;
    try {
      for (let i = 0; i < n; i++) {
        handle.checkCancelled();
        const base = 0.3 + (i / n) * 0.7;
        const span = 0.7 / n;
        const label = n > 1 ? `Variation ${i + 1}/${n}` : "Generating";
        handle.phase("generating", label);

        // A locked seed is the first take's seed; the rest walk up from it so
        // the set can be reproduced take by take (see `variationSeed`).
        const usedSeed = variationSeed(req.seed, i);

        let generated: {
          audio: dsp.Audio;
          sampleRate: number;
          score?: string | null;
          plan?: string | null;
          musicTokens?: string | null;
          lmSeed?: number | null;
          tokens?: string | null;
        };
        try {
          // A native extend is its own shape: one render conditioned on the
          // take's stream, then the new material spliced onto the source.
          if (aceRestyleCodes) {
            generated = await this.renderAcemusicRestyle(
              model,
              req,
              renderPrompt,
              source!,
              aceRestyleCodes,
              usedSeed,
              handle,
            );
          } else if (aceExtendData) {
            generated = await this.renderAcemusicExtend(
              model,
              info,
              req,
              renderPrompt,
              aceExtendData,
              usedSeed,
              handle,
            );
          } else if (extend) {
            generated = await this.renderNativeExtend(model, info, req, extend, usedSeed, handle);
          } else if (windowed) {
            // A target the model cannot reach in one render is assembled from
            // several windowed passes. Everything downstream — writing the file,
            // the peaks, the Sound row — is the same either way.
            generated = await this.extendWindowed(model, info, req, windowed, usedSeed, handle);
          } else {
            generated = await model.generate(renderPrompt, targetDurationS, {
              negativePrompt: req.negative_prompt,
              seed: usedSeed,
              steps: req.steps,
              cfg: req.cfg,
              lyrics: info.supports.lyrics ? req.lyrics : null,
              trackName: info.supports.lyrics ? req.track_name : null,
              edit: editSpec,
              engine,
              // A score and a score mode only mean anything to the engine
              // that reads them; audio.cpp ignores both.
              score: yue2Run ? req.score : aceRun ? aceScore : null,
              cot: nativeRun ? req.cot : null,
              // Letting the model pick the length: the native engine sings
              // the score it planned whole, and an audio.cpp family whose
              // length field is optional gets no field at all. Only the
              // "engine" reading reaches the adapter — the "estimate" one
              // has already become a number above, because the family in
              // question requires one.
              // A replay is a fixed-length re-render of the codes it saved:
              // the UI already resets Auto to the take's own duration, and a
              // direct caller cannot switch the saved take to another length
              // by turning Auto back on.
              autoDuration: aceReplay
                ? false
                : autoDuration && autoSeconds === null && info.auto_duration === "engine",
              // The arrangement plan is acemusic.cpp's own: empty lets its
              // language model write one; a supplied plan is what a retry or a
              // different performance is conditioned on.
              plan: aceRun ? acePlan : null,
              musicTokens: aceReplay?.tokens ?? null,
              abcTemperature: yue2Run ? req.abc_temperature : null,
              melodySeed: yue2Run
                ? req.melody_seed
                : aceRun
                  ? (aceBatchLmSeed ?? req.melody_seed)
                  : null,
              // The chord plan only means something to a stage that writes a
              // score, which is the native engine and nothing else.
              harmony: yue2Run
                ? {
                    chords: req.harmony?.chords ?? null,
                    strength: req.harmony?.strength ?? null,
                    outsideBonus: req.harmony?.outside_bonus ?? null,
                    sectionStrength: req.harmony?.section_strength ?? null,
                    follow: req.harmony?.follow ?? null,
                  }
                : null,
              semanticSampling: yue2Run
                ? {
                    temperature: req.semantic_sampling?.temperature ?? null,
                    topP: req.semantic_sampling?.top_p ?? null,
                    topK: req.semantic_sampling?.top_k ?? null,
                    repetitionPenalty: req.semantic_sampling?.repetition_penalty ?? null,
                    penaltyWindow: req.semantic_sampling?.penalty_window ?? null,
                    minTokens: req.semantic_sampling?.min_tokens ?? null,
                  }
                : null,
              // The adapters mounted in the composer, resolved against what
              // is actually on disk: a folder deleted behind the app's back
              // is skipped rather than failing the render.
              lora: yue2Run ? loraRequestEntries("yue2", this.config.settings.lora_yue2) : null,
              // ACE-Step takes one adapter, and as a session option rather
              // than a request one: merged while the decoder's weights load.
              aceLora:
                !nativeRun && info.family === "ace_step"
                  ? aceLoraSelection(this.config.settings.lora_ace)
                  : null,
              // The workbench's family-specific knobs (ACE-Step's `shift` and
              // friends), passed through as request options. A family that
              // does not list a key ignores it.
              requestOptions: wireRequestOptions(req.request_options),
              progress: reporter(handle, base, span, label),
            });
          }
        } catch (exc) {
          if (exc instanceof ModelError || exc instanceof CancelledJob) throw exc;
          // Deviation: the Python ran the exception through
          // `explain_runtime_error()`, which mapped torch OOM/CUDA failures to
          // advice. Those cases live inside the audio.cpp process now and the
          // adapter already turns its failures into ModelError with the child's
          // output attached, so anything reaching here is genuinely unexpected.
          throw new ModelError(exc instanceof Error ? exc.message : String(exc));
        }

        if (aceRun && !acePlan && generated.plan) {
          // The first take's plan is the arrangement the rest of the batch
          // should inherit.
          acePlan = generated.plan;
        }
        if (aceRun && !aceScore && generated.score) {
          // With a score requested, later takes sing the same written melody
          // as the first rather than asking the language model to write another.
          aceScore = generated.score;
        }
        handle.checkCancelled();
        handle.progress(base + span * 0.9, "Writing audio", "encoding");

        const soundId = randomUUID();
        const path = join(this.config.paths.sounds, `${soundId}.wav`);
        const settings = this.config.settings;
        const { sizeBytes, durationS, peaks, channels } = dsp.processAndWrite(
          generated.audio,
          generated.sampleRate,
          path,
          { trim: settings.trim_silence, normalizeLufs: settings.normalize_lufs },
        );

        const takeMusicTokens = aceRun
          ? generated.musicTokens ?? aceReplay?.tokens ?? null
          : null;
        const takeLmSeed = aceRun
          ? generated.lmSeed ??
            req.melody_seed ??
            aceReplay?.source.melody_seed ??
            aceBatchLmSeed ??
            null
          : null;
        const sound: Sound = {
          id: soundId,
          created_at: now(),
          model: req.model,
          prompt: req.prompt,
          negative_prompt: req.negative_prompt ?? null,
          lyrics: info.supports.lyrics ? req.lyrics ?? null : null,
          track_name: info.supports.lyrics ? req.track_name ?? null : null,
          // An extended take inherits the score of the one it continues: the
          // engine resumes from the parent's codec frames and writes no new
          // score, so without this the detail panel showed an empty score sheet
          // for every continuation of a yue2 song. The panel labels it as
          // inherited — it covers the parent's bars, not the extended ones.
          score: nativeRun
            ? generated.score ??
              (nativeExtend || aceExtend
                ? (source?.score ?? null)
                : (aceReplay?.source.score ?? null))
            : null,
          plan: aceRun ? generated.plan ?? aceReplay?.source.plan ?? null : null,
          melody_seed: takeLmSeed,
          sampler: aceSampler,
          engine,
          edit: req.edit ?? null,
          edit_options: req.edit ? req.edit_options ?? null : null,
          duration_s: round3(durationS),
          seed: usedSeed,
          steps: info.supports.steps ? req.steps ?? null : null,
          cfg: info.supports.cfg ? req.cfg ?? null : null,
          sample_rate: generated.sampleRate,
          channels,
          file: `/files/${soundId}.wav`,
          peaks,
          favorite: false,
          tags: req.tags,
          name:
            // The track name, when the model takes one, is what the take is
            // called: a song has a title, and the prompt is a description of
            // it. Falls back to the prompt for everything that has no name
            // of its own (effects, edits, instrumentals).
            (source && req.edit
              ? `${source.name} (${EDIT_KIND_LABEL[req.edit]})`
              : (info.supports.lyrics ? req.track_name?.trim() : "") || defaultName(renderPrompt)) +
            (n > 1 ? ` ${i + 1}` : ""),
          size_bytes: sizeBytes,
          session_id: req.session_id ?? null,
          source: origin?.source ?? "api",
          client: originLabel(origin),
          parent_id: source?.id ?? null,
        };
        this.db.insertSound(
          sound,
          `${soundId}.wav`,
          aceRun
            ? { musicTokens: takeMusicTokens, lmSeed: takeLmSeed, sampler: aceSampler }
            : undefined,
        );
        // The codec stream this take was sung from, kept beside it: extending
        // the take later continues from these frames instead of tokenising its
        // audio again, which this install cannot do (no tokenizer weights).
        // Only the native engine reports one, so this is a no-op elsewhere.
        if (generated.tokens) this.db.setSoundTokens(soundId, generated.tokens);
        soundIds.push(soundId);
        // After the sound is committed, never before: artwork is a follow-on
        // that must not delay or fail the generation it decorates.
        this.maybeQueueArtwork(sound);
      }
    } finally {
      if (editTmp) await rm(editTmp, { recursive: true, force: true }).catch(() => {});
    }

    this.models.touch();

    // Asked for stems rather than a mix: the render was the means, so the job
    // is not done until the split is. Reporting the mix first and separating
    // afterwards would hand back the one thing that was not wanted, and leave
    // the caller polling for the parts.
    if (req.separate && soundIds.length) {
      const sepModel = req.separate.model ?? (await this.pickSeparator());
      const stemIds: string[] = [];
      for (const id of soundIds) {
        const rendered = this.db.getSound(id);
        if (rendered === null) continue;
        const result = await this.runSeparate(
          handle,
          { model: sepModel, source_sound_id: id, stems: req.separate },
          rendered,
        );
        stemIds.push(...((result.sounds as string[]) ?? []));
      }
      this.models.touch();
      // `sounds` is what a caller lays out, so it is the stems. The mixes stay
      // in the library as their parents and are named rather than hidden.
      if (stemIds.length) return { sounds: stemIds, sources: soundIds };
    }

    return { sounds: soundIds };
  }

  /* -------------------------------------------------------------- sessions */

  listSessions(limit = 50): Session[] {
    return this.db.listSessions(limit);
  }

  getSession(sessionId: string): Session | null {
    return this.db.getSession(sessionId);
  }

  createSession(title?: string | null, projectId: string | null = null): Session {
    return this.db.createSession(randomUUID(), title || "New session", now(), projectId);
  }

  renameSession(sessionId: string, title: string): Session | null {
    return this.db.renameSession(sessionId, title);
  }

  setSessionProject(sessionId: string, projectId: string | null): Session | null {
    return this.db.setSessionProject(sessionId, projectId);
  }

  /** Delete a session and everything generated in it. */
  async deleteSession(sessionId: string): Promise<boolean> {
    if (this.db.getSession(sessionId) === null) return false;
    for (const filename of this.db.deleteSession(sessionId)) {
      // Removing the row does not reclaim the disk, and the audio is the part
      // that actually takes space.
      await unlinkQuiet(join(this.config.paths.sounds, filename));
      // The MP3 download cache is keyed by the WAV's stem (see routes/files.ts).
      // deleteSound has always swept it; deleting a whole session has to as
      // well, or every sound ever fetched as MP3 outlives its session.
      await unlinkQuiet(
        join(this.config.paths.cache, `${filename.replace(/\.[^.]*$/, "")}.mp3`),
      );
    }
    return true;
  }

  /**
   * Resolve the session a generation belongs to, creating one if needed.
   *
   * Titling it from the first prompt is what makes the sidebar readable — a
   * list of "New session" entries is no more use than a list of uuids. A stale
   * id (the session was deleted mid-compose) starts a fresh one rather than
   * failing the generation the user just asked for.
   */
  /**
   * The session this request belongs in, creating one if it doesn't exist.
   *
   * Takes the title source rather than a whole GenerateRequest so a spoken
   * read threads into the sidebar exactly like a generated sound does — the
   * title comes from the script instead of a prompt, but nothing else about
   * "which conversation is this part of" differs by task.
   */
  ensureSession(req: {
    session_id?: string | null;
    project_id?: string | null;
    title: string;
  }): string {
    if (req.session_id && this.db.getSession(req.session_id) !== null) return req.session_id;
    return this.createSession(defaultName(req.title), req.project_id ?? null).id;
  }

  /* -------------------------------------------------------------- projects */

  listProjects(): Project[] {
    return this.db.listProjects();
  }

  createProject(name: string): Project {
    return this.db.createProject(randomUUID(), name, now());
  }

  /** Rename and/or re-note an existing project; null when it is gone. */
  updateProject(projectId: string, patch: { name?: string; notes?: string | null }): Project | null {
    return this.db.updateProject(projectId, patch);
  }

  /** Delete the project. Its sounds stay in the library, just unfiled —
   *  organisation, unlike a session, isn't history worth losing. */
  deleteProject(projectId: string): boolean {
    return this.db.deleteProject(projectId);
  }

  /* --------------------------------------------------------------- stories */

  listStories(limit = 50, withTimeline = false): Story[] {
    return this.db.listStories(limit, withTimeline);
  }

  getStory(storyId: string): Story | null {
    return this.db.getStory(storyId);
  }

  createStory(
    title?: string | null,
    projectId: string | null = null,
    builder: StoryBuilder = "script",
  ): Story {
    return this.db.createStory(
      randomUUID(),
      title || DEFAULT_STORY_TITLE,
      now(),
      projectId,
      builder,
    );
  }

  renameStory(storyId: string, title: string): Story | null {
    const story = this.db.renameStory(storyId, title);
    if (story) this.stories.changed(storyId);
    return story;
  }

  /** Set the story's default delivery. Empty puts every line that has no
   *  override of its own back on the model's defaults. */
  setStoryOptions(storyId: string, options: Record<string, string>): Story | null {
    const story = this.db.setStoryOptions(storyId, options);
    if (story !== null) this.stories.changed(storyId);
    return story;
  }

  setStoryProject(storyId: string, projectId: string | null): Story | null {
    const story = this.db.setStoryProject(storyId, projectId);
    if (story) this.stories.changed(storyId);
    return story;
  }

  /** Delete a story. `deleteSounds` decides whether its generated audio goes
   *  with it or stays in the library unfiled — see `Database.deleteStory`. */
  async deleteStory(storyId: string, deleteSounds = false): Promise<boolean> {
    if (this.db.getStory(storyId) === null) return false;
    // Read before deleting: the row cascades with the story and the file would
    // be left behind with nothing left to name it.
    const video = this.db.getStoryVideo(storyId);
    for (const filename of this.db.deleteStory(storyId, deleteSounds)) {
      const stem = filename.replace(/\.[^.]*$/, "");
      await unlinkQuiet(join(this.config.paths.sounds, filename));
      await unlinkQuiet(join(this.config.paths.cache, `${stem}.mp3`));
      // Files are named after their sound, so the stem is the id the cached
      // waveform is keyed by. Deleting a story with its sounds takes those too.
      await unlinkQuiet(this.waveformPath(stem));
    }
    if (video !== null) await this.removeVideoFiles(video);
    return true;
  }

  /* ---------------------------------------------------------- story videos */

  /**
   * Attach a video to a story, replacing any it had.
   *
   * The file itself is already on disk — the route streams the upload into
   * `media/` because a two-hour film does not belong in memory — so all this
   * does is record it and drop the previous one. Lengths are clamped here
   * rather than trusted: the browser reports `duration` for some containers as
   * `Infinity` or a rounded number, and a video whose out-point is past its end
   * makes the timeline draw a band that never plays.
   */
  setStoryVideo(
    storyId: string,
    meta: { filename: string; name: string; durationS: number; width: number; height: number },
  ): StoryVideo {
    if (this.db.getStory(storyId) === null) throw new ModelError("Story not found.");
    const previous = this.db.getStoryVideo(storyId);
    const duration = Number.isFinite(meta.durationS) && meta.durationS > 0 ? meta.durationS : 0.1;
    const video: StoryVideo = {
      filename: meta.filename,
      name: meta.name,
      duration_s: round3(duration),
      width: Math.max(0, Math.round(meta.width)),
      height: Math.max(0, Math.round(meta.height)),
      start_s: 0,
      in_s: 0,
      out_s: round3(duration),
      sprite: null,
      sprite_frames: 0,
      sprite_w: 0,
      sprite_h: 0,
      created_at: now(),
    };
    const saved = this.db.setStoryVideo(storyId, video);
    if (previous !== null) void this.removeVideoFiles(previous);
    this.stories.changed(storyId);
    return saved;
  }

  /** The story's video, for the routes that answer it or its contact sheet. */
  getStoryVideo(storyId: string): StoryVideo | null {
    return this.db.getStoryVideo(storyId);
  }

  /**
   * Retrim or reposition the video.
   *
   * Order matters: `in_s` is clamped against the file, then `out_s` against
   * `in_s`, so one PATCH may move both edges and still end up a real span. A
   * request that would invert the span is pulled to the minimum rather than
   * refused — it comes from a drag, and a drag past the other handle should
   * stop at it, not fail.
   */
  updateStoryVideo(storyId: string, patch: StoryVideoPatch): StoryVideo {
    const before = this.db.getStoryVideo(storyId);
    if (before === null) throw new ModelError("This story has no video.");
    const min = MIN_VIDEO_SPAN_S;
    const duration = Math.max(before.duration_s, min);
    const startS = patch.start_s ?? before.start_s;
    const inS = Math.min(Math.max(patch.in_s ?? before.in_s, 0), duration - min);
    const outS = Math.min(Math.max(patch.out_s ?? before.out_s, inS + min), duration);
    const next = this.db.updateStoryVideo(storyId, {
      start_s: round3(Math.max(0, startS)),
      in_s: round3(inS),
      out_s: round3(outS),
    });
    if (next === null) throw new ModelError("This story has no video.");
    this.stories.changed(storyId);
    return next;
  }

  /** Record the contact sheet the browser drew from the video. Written as its
   *  own step because decoding frames happens in the client and takes a few
   *  seconds — the video is already usable while that runs. */
  async setStoryVideoSprite(
    storyId: string,
    png: Buffer,
    meta: { frames: number; width: number; height: number },
  ): Promise<StoryVideo> {
    const video = this.db.getStoryVideo(storyId);
    if (video === null) throw new ModelError("This story has no video.");
    const sprite = `${video.filename.replace(/\.[^.]*$/, "")}.sprite.png`;
    await writeFile(join(this.config.paths.media, sprite), png);
    const next = this.db.updateStoryVideo(storyId, {
      sprite,
      sprite_frames: Math.max(0, Math.round(meta.frames)),
      sprite_w: Math.max(0, Math.round(meta.width)),
      sprite_h: Math.max(0, Math.round(meta.height)),
    });
    if (next === null) throw new ModelError("This story has no video.");
    // No `stories.changed`: the band redraws from its own query refetch, and a
    // broadcast here would refetch the story mid-import for no visible change.
    return next;
  }

  /** Take the video off the story, files and all. */
  async deleteStoryVideo(storyId: string): Promise<boolean> {
    const video = this.db.deleteStoryVideo(storyId);
    if (video === null) return false;
    await this.removeVideoFiles(video);
    this.stories.changed(storyId);
    return true;
  }

  /**
   * Lay the story's mixdown onto the reference video and write an MP4 beside
   * it, so it can be downloaded.
   *
   * The picture is copied, not re-encoded — only the sound is written, and it
   * comes from the same mix the "Export to the library" button produces. A
   * story with nothing audible still exports: the film keeps its own sound
   * rather than the job refusing for a reason the user did not ask about.
   */
  submitVideoExport(storyId: string): Job {
    const story = this.db.getStory(storyId);
    if (story === null) throw new ModelError("Story not found.");
    if (story.video === null) throw new ModelError("This story has no video to export.");
    return this.jobs.submit("export", { story_id: storyId, film: true }, async (handle) => {
      const film = await this.renderStoryFilm(storyId, handle);
      return { sounds: [], story_id: storyId, film };
    });
  }

  private async renderStoryFilm(
    storyId: string,
    handle?: JobHandle,
  ): Promise<{ name: string; bytes: number }> {
    const video = this.db.getStoryVideo(storyId);
    const story = this.db.getStory(storyId);
    if (video === null || story === null) throw new ModelError("This story has no video to export.");
    const bin = findFfmpeg(this.config.paths.engines);
    if (bin === null) {
      throw new ModelError(
        "Exporting a film needs ffmpeg. Install the HOT-Step plugin (it carries one), put ffmpeg on PATH, or point AUDREAM_FFMPEG at it.",
      );
    }

    handle?.phase("encoding", "Mixing the story");
    let mix: { audio: dsp.Audio; sampleRate: number } | null = null;
    try {
      const mixed = this.mixStory(storyId, handle);
      if (mixed !== null) mix = { audio: mixed.audio, sampleRate: mixed.sampleRate };
    } catch (error) {
      // "Nothing to export" is not a failure here: a film with no mix is a
      // film with its own sound, which is what you get for importing one and
      // not arranging anything against it yet.
      if (!(error instanceof ModelError)) throw error;
      log.info(`film export: no mixdown for ${storyId} (${error.message})`);
    }

    const stem = video.filename.replace(/\.[^.]*$/, "");
    const mediaDir = this.config.paths.media;
    const mixPath = join(mediaDir, `${stem}.mix.wav`);
    const outPath = join(mediaDir, `${stem}.film.mp4`);
    if (mix) dsp.writeWav(mixPath, mix.audio, mix.sampleRate);
    const span = Math.max(0.1, video.out_s - video.in_s);
    handle?.phase("encoding", "Writing the film");
    try {
      await runFfmpeg(
        bin,
        filmArgs({
          videoPath: join(mediaDir, video.filename),
          mixPath: mix ? mixPath : null,
          inS: video.in_s,
          startS: video.start_s,
          spanS: span,
          outPath,
        }),
        span,
        {
          timeoutMs: 2 * 60 * 60 * 1000,
          onProgress: (fraction) =>
            handle?.progress(0.1 + fraction * 0.85, "Writing the film", "encoding"),
        },
      );
    } finally {
      await unlinkQuiet(mixPath);
    }
    const written = await stat(outPath);
    return { name: `${story.title}.mp4`, bytes: written.size };
  }

  /** The exported film, if one has been written for this story's video. */
  storyFilm(storyId: string): { path: string; name: string } | null {
    const video = this.db.getStoryVideo(storyId);
    const story = this.db.getStory(storyId);
    if (video === null || story === null) return null;
    const stem = video.filename.replace(/\.[^.]*$/, "");
    const path = join(this.config.paths.media, `${stem}.film.mp4`);
    if (!existsSync(path)) return null;
    return { path, name: `${story.title}.mp4` };
  }

  private async removeVideoFiles(video: StoryVideo): Promise<void> {
    const stem = video.filename.replace(/\.[^.]*$/, "");
    await unlinkQuiet(join(this.config.paths.media, video.filename));
    if (video.sprite) await unlinkQuiet(join(this.config.paths.media, video.sprite));
    // The export and any half-written mix go with the video they were made
    // from: a film with no reference behind it is not something to keep.
    await unlinkQuiet(join(this.config.paths.media, `${stem}.film.mp4`));
    await unlinkQuiet(join(this.config.paths.media, `${stem}.mix.wav`));
  }


  listSegments(storyId: string): StorySegment[] {
    return this.db.listSegments(storyId);
  }

  getSegment(segmentId: string): StorySegment | null {
    return this.db.getSegment(segmentId);
  }

  createSegment(storyId: string, values: SegmentCreate): StorySegment {
    // A clip needs a duration up front or it has no width and the
    // auto-placement after it has nothing to measure. An inserted sound gets
    // its own; a pause is *only* its duration, so the caller states it.
    let durationS: number | null = values.duration_s ?? null;
    if (values.sound_id) {
      const sound = this.db.getSound(values.sound_id);
      if (sound === null) throw new ModelError(`Sound '${values.sound_id}' not found.`);
      // A stated duration is a trimmed clip being put back; it can play less
      // of the sound than there is, never more.
      const available = Math.max(0, sound.duration_s - (values.trim_start_s ?? 0));
      durationS = values.duration_s != null ? Math.min(values.duration_s, available) : available;
    }
    const segment = this.db.createSegment(randomUUID(), storyId, now(), {
      ...values,
      durationS,
    });
    this.stories.changed(storyId);
    return segment;
  }

  updateSegment(segmentId: string, patch: SegmentPatch): StorySegment | null {
    // A clip pointed at audio that is not there plays silence and says
    // nothing about why, so the id is checked here rather than discovered at
    // playback.
    if (patch.sound_id) {
      if (this.db.getSound(patch.sound_id) === null) {
        throw new ModelError(`Sound '${patch.sound_id}' not found.`);
      }
    }
    // A move re-reads the script to match, so undoing a drag (or an agent
    // moving a clip) keeps the two views in step without a second call.
    const segment = this.db.updateSegment(segmentId, patch, { followPlacement: true });
    if (segment) this.stories.changed(segment.story_id);
    return segment;
  }

  reorderSegments(storyId: string, orderedIds: string[]): boolean {
    const ok = this.db.reorderSegments(storyId, orderedIds);
    if (ok) this.stories.changed(storyId);
    return ok;
  }

  deleteSegment(segmentId: string): boolean {
    // Read the parent before the row goes, or there is nothing left to tell.
    const storyId = this.db.getSegment(segmentId)?.story_id ?? null;
    const ok = this.db.deleteSegment(segmentId);
    if (ok && storyId) this.stories.changed(storyId);
    return ok;
  }


  listTracks(storyId: string): StoryTrack[] {
    return this.db.listTracks(storyId);
  }

  updateTrack(storyId: string, trackIndex: number, patch: TrackPatch): StoryTrack | null {
    if (this.db.getStory(storyId) === null) return null;
    // Every chain is normalised on the way in, whoever sent it, so what reads
    // back is always a chain the studio's rack can build.
    if (patch.devices !== undefined) patch = { ...patch, devices: normalizeChain(patch.devices) };
    const track = this.db.updateTrack(storyId, trackIndex, patch);
    this.stories.changed(storyId);
    return track;
  }

  /** Remove a lane and the clips on it. Returns how many clips went, or null
   *  when the story does not exist. */
  deleteTrack(storyId: string, trackIndex: number): number | null {
    if (this.db.getStory(storyId) === null) return null;
    const removed = this.db.deleteTrack(storyId, trackIndex);
    this.stories.changed(storyId);
    return removed.length;
  }

  /**
   * Which tracks are audible, and how loud.
   *
   * Solo wins over mute, as it does on any desk: the moment one track is
   * soloed the question stops being "what have I silenced" and becomes "what
   * am I listening to". Returns null for a track that should not be heard, so
   * callers can skip rather than mix in silence.
   */
  private trackGains(storyId: string): Map<number, number | null> {
    const tracks = this.db.listTracks(storyId);
    const soloing = tracks.some((t) => t.soloed);
    const gains = new Map<number, number | null>();
    for (const t of tracks) {
      const audible = soloing ? t.soloed : !t.muted;
      gains.set(t.track_index, audible ? t.gain_db : null);
    }
    // A track with no row is at defaults: audible unless something else is
    // soloed, and at unity gain.
    gains.set(Number.NaN, soloing ? null : 0);
    return gains;
  }

  /**
   * Speak one segment and attach the result to it.
   *
   * The same per-line synthesis `runSpeak` does, for one line, kept in the
   * timeline's terms: the audio lands in the library as an ordinary Sound (so
   * it is playable, renameable and exportable like anything else) and the
   * segment simply points at it. Regenerating leaves the old take in the
   * library rather than destroying it — same non-destructive bargain as
   * `editSound`.
   */
  /**
   * Transcribe a sound into an ABC score (SheetSage2 through audio.cpp).
   *
   * A job because the encoder is slow — 74 s for a 20 s excerpt on this GPU,
   * and the number grows with the clip. With a range, only that stretch is
   * sent to the model and the answer is kept as one of the take's section
   * scores (`sound_scores`), which is what the detail panel lists beside the
   * score the take was sung from. Without one the whole clip is read and kept
   * the same way, so there is one answer to "where did that score go".
   */
  submitScoreTranscription(
    soundId: string,
    range: { start_s: number; end_s: number } | null = null,
  ): Job {
    const sound = this.db.getSound(soundId);
    if (sound === null) throw new ModelError("Sound not found.");
    // Two engines can read a score, and which one is a setting rather than a
    // per-call argument: the panel is one button, and the answer decides where
    // the score can go afterwards (audio.cpp's stays in the panel, yue2's can
    // be sung back). See `ScoreEngine`.
    const engine = this.config.settings.score_engine;
    if (engine === "yue2") {
      if (!nativeEnginePaths()?.transcriber) {
        throw new ModelError(
          "yue2 的转谱权重没装：设置 → 插件 → 「音频工具 · YuE2」装上，或把起谱引擎换回 audio.cpp。",
        );
      }
    } else {
      const model = transcriberPath(this.config.paths.models);
      if (!existsSync(model)) {
        throw new ModelError(
          "The score model is not installed — Settings → Plugins → Audio to score has the download.",
        );
      }
    }
    // Every run takes one of the three slots, so the fourth says why rather
    // than transcribing for a minute and then having nowhere to put it. The
    // number is spelled out because the message is a dictionary key in the UI.
    if (this.db.countSoundScores(soundId) >= MAX_PART_SCORES) {
      throw new ModelError(
        "A take keeps at most three section scores — delete one to read another.",
      );
    }
    const filename = this.db.getFilename(soundId)!; // getSound just succeeded
    return this.jobs.submit(
      "transcribe",
      {
        model: engine === "yue2" ? "yue2-transcribe" : "sheetsage2",
        sound_id: soundId,
        start_s: range ? round2(range.start_s) : null,
        end_s: range ? round2(range.end_s) : null,
      },
      async (handle) => {
        handle.phase("transcribing", "Reading the recording");
        const { audio, sampleRate } = dsp.readWav(join(this.config.paths.sounds, filename));
        const fileSeconds = audio[0]?.length ? audio[0].length / sampleRate : sound.duration_s;
        const from = range ? Math.max(0, Math.min(range.start_s, fileSeconds)) : 0;
        const to = range ? Math.max(0, Math.min(range.end_s, fileSeconds)) : fileSeconds;
        if (to - from < 0.2) {
          throw new ModelError("That selection is too short to read a score from.");
        }
        const dir = await mkdtemp(join(tmpdir(), "audream-score-"));
        try {
          // Always round-trip through a trimmed WAV: the model gets exactly the
          // stretch asked for, and the untrimmed path keeps the same one shape.
          const input = join(dir, "input.wav");
          dsp.writeWav(
            input,
            from > 0.001 || to < fileSeconds - 0.001
              ? dsp.trimRange(audio, sampleRate, from, to)
              : audio,
            sampleRate,
          );
          // The two engines answer in the same notation but not in the same
          // file format: audio.cpp's family takes a weights path and a progress
          // reporter, yue2's takes the WAV and reads it over its own HTTP route.
          const score =
            engine === "yue2"
              ? await transcribeAudio(input)
              : await transcribeScore(input, {
                  model: transcriberPath(this.config.paths.models),
                  progress: reporter(handle, 0.05, 0.95, "Transcribing", "transcribing"),
                });
          const saved = this.db.addSoundScore({
            sound_id: soundId,
            start_s: from,
            end_s: to,
            abc: score,
            engine: engine === "yue2" ? "yue2" : "sheetsage2",
          });
          return { sounds: [], score, sound_id: soundId, score_id: saved.id };
        } finally {
          await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      },
    );
  }

  /**
   * What the understand dialog asks before it starts: is the listener
   * installed, and which device will it run on. Read-only and cheap — the
   * answer comes from the DLLs beside the CLI plus one nvidia-smi probe, not
   * from loading the 9.7 GB of weights.
   */
  captionCapability(): {
    ready: boolean;
    backend: "cuda" | "cpu";
    reason: string | null;
    estimate_seconds: number;
  } {
    const state = mossState();
    const backend = state.ok ? mossBackend() : "cpu";
    return {
      ready: state.ok,
      backend,
      reason: state.ok ? null : state.reason,
      estimate_seconds: estimateSeconds(30, backend),
    };
  }

  /**
   * Listen to a take and describe it (MOSS-Music through HOT-Step's CLI).
   *
   * A job for the same reason a transcription is one: the listener takes
   * anywhere from twelve seconds to four minutes for the first thirty seconds
   * of a clip, depending on whether the CUDA kernels are installed. "mode"
   * picks the listening task — "prose" describes style, instrumentation, mood
   * and production; "lyrics" transcribes the words (the model's strongest
   * Chinese path).
   */
  submitCaption(
    soundId: string,
    req: { mode: CaptionMode; prompt: string | null; start_s: number; end_s: number | null },
  ): Job {
    const sound = this.db.getSound(soundId);
    if (sound === null) throw new ModelError("Sound not found.");
    const state = mossState();
    if (!state.ok) throw new ModelError(state.reason);
    const filename = this.db.getFilename(soundId)!; // getSound just succeeded
    // The window is the caller's: it picked it off the waveform. Clamped to
    // the take here so a stale selection (the take was trimmed since) still
    // lands on audio instead of throw, and capped so one job stays under the
    // listener`s timeout — see `captionWindow`.
    const asked = captionWindow(sound.duration_s, req.start_s, req.end_s ?? null);
    return this.jobs.submit(
      "transcribe",
      {
        model: "moss-music",
        sound_id: soundId,
        mode: req.mode,
        start_s: Math.round(asked.start * 10) / 10,
        end_s: Math.round(asked.end * 10) / 10,
      },
      async (handle) => {
        handle.phase("listening", "Preparing the clip");
        const startedAt = Date.now();
        const { audio, sampleRate } = dsp.readWav(join(this.config.paths.sounds, filename));
        const fileSeconds = audio[0]?.length ? audio[0].length / sampleRate : sound.duration_s;
        const { start: from, end: to } = captionWindow(fileSeconds, asked.start, asked.end);
        const dir = await mkdtemp(join(tmpdir(), "audream-moss-in-"));
        try {
          const input = join(dir, "input.wav");
          const whole = from <= 0.001 && to >= fileSeconds - 0.001;
          dsp.writeWav(input, whole ? audio : dsp.trimRange(audio, sampleRate, from, to), sampleRate);
          const text = await captionAudio(input, {
            mode: req.mode,
            prompt: req.prompt,
            maxSeconds: to - from,
            progress: reporter(handle, 0.05, 0.9, "Listening", "listening"),
          });
          return {
            text: text.text,
            backend: text.backend,
            seconds: Math.round((Date.now() - startedAt) / 100) / 10,
            sound_id: soundId,
            mode: req.mode,
            start_s: from,
            end_s: to,
          };
        } finally {
          await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      },
    );
  }

  /** Drop one section score of a take; false when it is not that take's. */
  deleteSoundScore(soundId: string, scoreId: string): boolean {
    return this.db.deleteSoundScore(soundId, scoreId);
  }

  async generateSegment(
    segmentId: string,
    req: SegmentGenerate,
    handle?: JobHandle,
  ): Promise<StorySegment | null> {
    const segment = this.db.getSegment(segmentId);
    if (segment === null) return null;
    if (!segment.text.trim()) throw new ModelError("This line has no text to speak.");

    const model = this.models.get(req.model);
    const info = model.describe();
    if (info.task !== "tts") {
      throw new ModelError(`${info.name} is not a text-to-speech model.`);
    }
    const { refPath, builtinId, requestOptions } = this.resolveVoice(
      segment.voice_id ?? null, info.family,
      this.deliveryFor(segment, info.family, req.request_options),
    );
    if (!model.loaded) {
      handle?.phase("loading", `Loading ${info.name}`);
      await this.models.load(req.model, (f, m) => handle?.progress(f * 0.2, m, "loading"));
    }
    this.models.touch();

    handle?.phase("generating", "Speaking");
    const clip = await model.speak(segment.text, {
      voiceRefPath: refPath,
      voiceId: builtinId,
      seed: req.seed ?? null,
      steps: req.steps ?? null,
      cfg: req.cfg ?? null,
      loadOptions: req.load_options,
      requestOptions,
      progress: handle ? reporter(handle, 0.2, 0.7, "Speaking") : undefined,
    });

    handle?.progress(0.93, "Writing audio", "encoding");
    const story = this.db.getStory(segment.story_id);
    const sound = this.writeSound(clip.audio, clip.sampleRate, {
      model: req.model,
      prompt: segment.text.slice(0, 2000),
      name: defaultName(segment.speaker ? `${segment.speaker}: ${segment.text}` : segment.text),
      seed: req.seed ?? null,
      steps: info.supports.steps ? req.steps ?? null : null,
      cfg: info.supports.cfg ? req.cfg ?? null : null,
      projectId: story?.project_id ?? null,
      voiceId: segment.voice_id ?? null,
      // Never trim: a line's leading silence is part of its timing, and the
      // timeline positions clips itself.
      trim: false,
      normalize: true,
    });

    this.models.touch();
    const voiced = this.db.setSegmentSound(segmentId, sound.id, sound.duration_s);
    this.stories.changed(segment.story_id);

    // A line that has never been placed sits at 0:00, because until it has
    // audio there is no length to append it after — so every unvoiced line in
    // a fresh story stacks in the same spot. Now that this one has a duration,
    // lay it after whatever else is on its track. Only when it is still at
    // zero: a clip the user has already dragged somewhere keeps its place.
    if (voiced && voiced.start_s === 0) {
      const trackEnd = this.db
        .listSegments(segment.story_id)
        .filter((s) => s.id !== segmentId && s.track_index === voiced.track_index)
        .reduce((end, s) => Math.max(end, s.start_s + (s.duration_s ?? 0)), 0);
      if (trackEnd > 0) {
        return this.db.updateSegment(segmentId, { start_s: round3(trackEnd) });
      }
    }
    return voiced;
  }

  /**
   * What this line is actually read with.
   *
   * Three layers, narrowest last: the story's default delivery, then the
   * line's own override, then anything the caller sent for this take alone.
   * That order is the point of storing them at all — a script is written once
   * with one delivery and then argued with on two lines, and a re-read has to
   * reproduce those two lines rather than flattening everything back to the
   * model's defaults.
   *
   * `withRequirements` closes the trap on the way out: a family can list a knob
   * that does nothing until its companion is set (VibeVoice's `temperature`
   * needs `do_sample=true`), and a slider that silently does nothing is worse
   * than no slider at all.
   */
  private deliveryFor(
    segment: StorySegment,
    family: string,
    override?: Record<string, string>,
  ): Record<string, string> {
    const story = this.db.getStory(segment.story_id);
    return withRequirements(family, {
      ...(story?.request_options ?? {}),
      ...segment.request_options,
      ...(override ?? {}),
    });
  }

  /** Speaking a line goes through the job queue for the same reason every
   *  other generation does: it takes real time, and the UI already knows how
   *  to show a job's progress. */
  submitSegmentGenerate(segmentId: string, request: SegmentGenerate): Job {
    const segment = this.db.getSegment(segmentId);
    if (segment === null) {
      throw new ModelError("Line not found.");
    }
    const info = this.models.get(request.model).describe();
    this.resolveVoice(segment.voice_id ?? null, info.family);
    return this.jobs.submit("segment", { ...request, segment_id: segmentId }, async (handle) => {
      const segment = await this.generateSegment(segmentId, request, handle);
      return { sounds: segment?.sound_id ? [segment.sound_id] : [], segment_id: segmentId };
    });
  }

  submitStoryExport(storyId: string): Job {
    if (this.db.getStory(storyId) === null) {
      throw new ModelError("Story not found.");
    }
    return this.jobs.submit("export", { story_id: storyId }, async (handle) => {
      const sound = this.exportStory(storyId, handle);
      return { sounds: sound ? [sound.id] : [], story_id: storyId };
    });
  }

  /**
   * Cut a generated segment in two at `atS`, seconds into the clip as it plays
   * on the timeline — not into its source sound, which a trimmed clip only
   * plays part of.
   *
   * Both halves become real derived Sounds (`parent_id` pointing at the take
   * they came from) rather than start/end offsets into the original, because
   * every other thing that consumes a segment — playback, export, the library
   * — already knows how to handle a Sound and would otherwise each need to
   * learn about partial clips. Each half is cut from the part of the source
   * the clip actually plays, `trim_start_s` onward for `duration_s`, so both
   * are untrimmed clips of exactly what was heard either side of the cut. The
   * second half keeps the original's place in time by starting exactly where
   * the first half ends.
   */
  splitSegment(segmentId: string, atS: number): StorySegment[] | null {
    const segment = this.db.getSegment(segmentId);
    if (segment === null) return null;
    if (!segment.sound_id || !segment.sound) {
      throw new ModelError("This line has not been generated yet, so there is nothing to split.");
    }
    // What plays: `duration_s` of the source from `trim_start_s`, or the rest
    // of the source when no length is set — the same reading the export makes.
    const inPoint = segment.trim_start_s ?? 0;
    const available = segment.sound.duration_s - inPoint;
    const duration = Math.min(segment.duration_s ?? available, available);
    if (atS <= 0 || atS >= duration) {
      throw new ModelError("Split point has to fall inside the clip.");
    }

    const filename = this.db.getFilename(segment.sound_id);
    if (filename === null) throw new ModelError("The audio for this line is missing.");
    const { audio, sampleRate } = dsp.readWav(join(this.config.paths.sounds, filename));

    const source = segment.sound;
    const cut = inPoint + atS;
    const halves = [
      { audio: dsp.trimRange(audio, sampleRate, inPoint, cut), suffix: "a" },
      { audio: dsp.trimRange(audio, sampleRate, cut, inPoint + duration), suffix: "b" },
    ].map(({ audio: half, suffix }) =>
      this.writeSound(half, sampleRate, {
        model: source.model,
        prompt: source.prompt,
        name: `${source.name} (${suffix})`,
        seed: source.seed ?? null,
        steps: source.steps ?? null,
        cfg: source.cfg ?? null,
        projectId: source.project_id ?? null,
        parentId: source.id,
        trim: false,
        // Nor normalised: loudness is measured per file, so each half would
        // get its own gain and the level would jump where they meet. A split
        // only moves where the take is cut, never how loud it is.
        normalize: false,
      }),
    );

    // The text goes with the first half rather than being guessed at: there is
    // no honest way to know which words fell either side of an arbitrary cut,
    // and silently truncating a line's script would be worse than leaving the
    // second half's text for the user to fill in.
    //
    // The clip's edges go with the edges they belong to: the head keeps the
    // fade in and the tail takes the fade out, and neither fades at the cut,
    // where the two halves meet and should play straight through. Gain and
    // mute are the clip's, so both halves keep them. The head's trim goes to
    // 0 because its new sound already starts at the old in-point.
    const [head, rest] = [halves[0]!, halves[1]!];
    this.db.updateSegment(segmentId, {
      sound_id: head.id,
      duration_s: head.duration_s,
      trim_start_s: 0,
      fade_out_s: 0,
      // A half is no longer the take its notes describe: re-rendering them
      // would put the whole phrase back into half the space. So the cut
      // leaves two audio clips, and the notes stay on whichever of the
      // take's other clip (its cover, or its dry render) was not cut.
      ...(segment.midi ? { midi: null } : {}),
    });
    const tail = this.db.createSegment(randomUUID(), segment.story_id, now(), {
      speaker: segment.speaker,
      voice_id: segment.voice_id,
      text: "",
      language: segment.language,
      track_index: segment.track_index,
      position: segment.position + 1,
      start_s: segment.start_s + head.duration_s,
      sound_id: rest.id,
      durationS: rest.duration_s,
      fade_out_s: segment.fade_out_s,
      gain_db: segment.gain_db,
      muted: segment.muted,
    });

    this.stories.changed(segment.story_id);
    return [this.db.getSegment(segmentId)!, this.db.getSegment(tail.id)!];
  }

  /**
   * Render a take again on ACE Music from its music codes alone: no language
   * model, the new caption and lyrics (and the source's own tempo, key and
   * metre when the form did not replace them) condition the DiT while the
   * codes keep the tune. Works for any source whose codes were saved or read
   * back through the continuation plugin.
   */
  private async renderAcemusicRestyle(
    model: ReturnType<ModelManager["get"]>,
    req: GenerateRequest,
    prompt: string,
    source: Sound,
    codes: string,
    seed: number | null,
    handle: JobHandle,
  ): Promise<{
    audio: dsp.Audio;
    sampleRate: number;
    score?: string | null;
    plan?: string | null;
    musicTokens?: string | null;
    lmSeed?: number | null;
  }> {
    handle.phase("generating", "Restyling from music codes");
    const requestOptions: Record<string, string> = {
      ...(wireRequestOptions(req.request_options) ?? {}),
    };
    // Without a plan the DiT reads caption/lyrics/metas from the request.
    // Keep the source's tempo, key and metre when the form gave none; do not
    // carry the old caption, which would undo the new style.
    const planText = source.plan ?? "";
    for (const key of ["bpm", "keyscale", "timesignature"] as const) {
      if (requestOptions[key]?.trim()) continue;
      const match = new RegExp(`^\\s*${key}\\s*:\\s*([^\\r\\n]+)`, "m").exec(planText);
      const value = match?.[1]?.trim();
      if (value) requestOptions[key] = value;
    }
    return await model.generate(prompt, Math.max(1, source.duration_s), {
      seed,
      steps: req.steps,
      lyrics: req.lyrics ?? null,
      trackName: req.track_name ?? null,
      engine: "acemusic",
      score: null,
      cot: "off",
      plan: null,
      autoDuration: false,
      musicTokens: codes,
      melodySeed: req.melody_seed ?? null,
      requestOptions,
      progress: reporter(handle, 0.3, 0.7, "Restyling"),
    });
  }

  /**
   * One native ACE Music continuation: the engine keeps the original take's
   * opening latents (from 0 to its end) and writes on from its music codes, so
   * the decoded result already contains the whole source plus the new part.
   * The original samples are put back under the opening so the seam starts on
   * the take's own audio, not on a re-decoding of its latents.
   */
  private async renderAcemusicExtend(
    model: ReturnType<ModelManager["get"]>,
    info: ReturnType<ReturnType<ModelManager["get"]>["describe"]>,
    req: GenerateRequest,
    prompt: string,
    extend: { latents: Buffer; tokens: string; audio: dsp.Audio; sampleRate: number },
    seed: number | null,
    handle: JobHandle,
  ): Promise<{
    audio: dsp.Audio;
    sampleRate: number;
    score?: string | null;
    plan?: string | null;
    musicTokens?: string | null;
    lmSeed?: number | null;
  }> {
    handle.phase("generating", "Continuing with ACE Music");
    const rendered = await model.generate(prompt, req.duration_s, {
      seed,
      steps: req.steps,
      lyrics: info.supports.lyrics ? req.lyrics : null,
      trackName: info.supports.lyrics ? req.track_name : null,
      engine: "acemusic",
      score: null,
      cot: "off",
      plan: null,
      autoDuration: false,
      melodySeed: req.melody_seed ?? null,
      aceContinueFrom: {
        tokens: extend.tokens,
        startS: 0,
        endS: -1,
        latents: extend.latents,
      },
      requestOptions: wireRequestOptions(req.request_options),
      progress: reporter(handle, 0.3, 0.7, "Continuing"),
    });
    const sourceSamples = extend.audio[0]?.length ?? 0;
    if ((rendered.audio[0]?.length ?? 0) <= sourceSamples) {
      throw new ModelError("ACE Music 没有在原曲之后写出新的内容：续写结果不比原曲长。");
    }
    for (let ch = 0; ch < rendered.audio.length && ch < extend.audio.length; ch++) {
      rendered.audio[ch]!.set(extend.audio[ch]!.subarray(0, sourceSamples), 0);
    }
    return rendered;
  }

  /**
   * One native yue2.cpp continuation, spliced onto the take it continues.
   *
   * The engine re-sings the window it was handed before writing on. Those
   * frames are the same codes the source was sung from, but not the source's
   * samples: the acoustic stage draws its noise from the seed and the noise
   * depends on the whole sequence, so the re-sung window comes back close
   * (measured ~0.94 sample correlation) rather than identical. What is kept is
   * therefore the source's own samples followed by whatever the render
   * produced past the window — the seam sits on the source's last sample,
   * exactly like `extendWindowed`, and the re-sung window is dropped.
   */
  private async renderNativeExtend(
    model: ReturnType<ModelManager["get"]>,
    info: ReturnType<ReturnType<ModelManager["get"]>["describe"]>,
    req: GenerateRequest,
    extend: {
      plan: ReturnType<typeof planNativeExtend>;
      audio: dsp.Audio;
      sampleRate: number;
      tokens: string;
    },
    seed: number | null,
    handle: JobHandle,
  ): Promise<{ audio: dsp.Audio; sampleRate: number; score?: string | null; tokens?: string | null }> {
    const { plan } = extend;
    handle.phase("generating", `Continuing from the last ${Math.round(plan.windowS)}s`);
    const rendered = await model.generate(req.prompt, plan.renderS, {
      negativePrompt: req.negative_prompt,
      seed,
      steps: req.steps,
      cfg: req.cfg,
      lyrics: info.supports.lyrics ? req.lyrics : null,
      trackName: info.supports.lyrics ? req.track_name : null,
      engine: "yue2cpp",
      continueFrom: { tokens: extend.tokens, startS: plan.startS, endS: plan.endS },
      // The stream already fixed the melody, and the engine forces the score
      // mode off for a supplied stream that has no score beside it.
      score: null,
      cot: "off",
      lora: loraRequestEntries("yue2", this.config.settings.lora_yue2),
      progress: reporter(handle, 0.3, 0.6, "Continuing"),
    });

    const spliced = spliceNativeExtend(
      { audio: extend.audio, sampleRate: extend.sampleRate },
      rendered,
      plan,
      req.duration_s,
    );
    return {
      audio: spliced.audio,
      sampleRate: spliced.sampleRate,
      score: null,
      // The stream of the whole render, section included: it lines up with the
      // saved audio (the section occupies the source's own seconds), so this
      // take can be extended again.
      tokens: rendered.tokens ?? null,
    };
  }

  /**
   * Extend a clip past the model's own maximum length, by feeding it its own
   * tail.
   *
   * "Extend" is a repaint whose window starts past the end of the source, so
   * the target length is what runs into `max_duration_s` — a 60-second clip on
   * a 60-second model has nowhere to go, and every model here caps somewhere.
   *
   * The way through is that the repaint returns the clip it was given
   * **bit-for-bit** before the new material. So the model does not need the
   * whole take: hand it only the last `window` seconds, ask for
   * `window + stride` in total, and everything past `window` in the result is
   * new audio that continues from exactly where the source ended. Append it
   * and repeat until the caller's target length is reached.
   *
   * The cost is context, not continuity. Each pass sees only the previous
   * tail, so the join is seamless but long-range structure can drift — a
   * fourth pass has no memory of the opening. Feeding a longer window buys
   * coherence and costs stride, since the two must fit inside one generation:
   *
   *     window + stride ≤ max_duration_s
   *
   * Half and half is the default. It is the one split that is not obviously
   * wrong in either direction, and the caller can override it.
   */
  private async extendWindowed(
    model: ReturnType<ModelManager["get"]>,
    info: ReturnType<ReturnType<ModelManager["get"]>["describe"]>,
    req: GenerateRequest,
    source: { audio: dsp.Audio; sampleRate: number },
    seed: number | null,
    handle: JobHandle,
  ): Promise<{ audio: dsp.Audio; sampleRate: number }> {
    const rate = info.sample_rate;
    const cap = info.max_duration_s;
    // Everything below works at the model's rate; the caller resamples the
    // finished take back if the source was recorded at another.
    const sourceAtRate =
      source.sampleRate === rate
        ? source.audio
        : dsp.resampleAudio(source.audio, source.sampleRate, rate);

    const requestedWindow = req.edit_options?.extend_window_s ?? cap / 2;
    // Leave room for something to be generated, and never claim to feed more
    // tail than exists.
    const window = Math.min(
      Math.max(requestedWindow, cap * 0.1),
      cap * 0.9,
      dsp.frameCount(sourceAtRate) / rate,
    );
    const stride = cap - window;

    let take = sourceAtRate;
    const target = req.duration_s;
    const passes = Math.ceil((target - dsp.frameCount(take) / rate) / stride);

    for (let pass = 0; pass < passes; pass += 1) {
      handle.checkCancelled();
      const haveS = dsp.frameCount(take) / rate;
      if (haveS >= target - 0.01) break;

      handle.phase("generating", `Extending — pass ${pass + 1} of ${passes}`);
      handle.progress(0.3 + (pass / passes) * 0.6, `Extending — pass ${pass + 1} of ${passes}`);

      // The tail, written where the CLI can read it. A fresh directory per
      // pass rather than one file rewritten, so a crashed pass cannot leave a
      // half-written clip for the next one to read.
      const tmp = await mkdtemp(join(tmpdir(), "audream-extend-"));
      try {
        const tailPath = join(tmp, "tail.wav");
        const tail = dsp.trimRange(take, rate, haveS - window, haveS);
        dsp.writeWav(tailPath, tail, rate);

        // Ask for exactly as much as is still wanted, never more than the cap.
        const wantS = Math.min(cap, window + (target - haveS));
        const result = await model.generate(req.prompt, wantS, {
          negativePrompt: req.negative_prompt,
          seed,
          steps: req.steps,
          cfg: req.cfg,
          lyrics: req.lyrics,
          trackName: req.track_name,
          edit: {
            kind: "extend",
            sourceAudioPath: tailPath,
            sourceDurationS: window,
            options: req.edit_options ?? {},
          },
          requestOptions: wireRequestOptions(req.request_options),
        });

        const produced = dsp.frameCount(result.audio) / result.sampleRate - window;
        if (produced <= 0.01) {
          // The model returned the tail and nothing else. Continuing would
          // spin, so stop with what there is rather than looping on empty.
          break;
        }
        take = dsp.concatAudio(
          [take, dsp.trimRange(result.audio, result.sampleRate, window, Number.MAX_SAFE_INTEGER)],
          rate,
        );
      } finally {
        await rm(tmp, { recursive: true, force: true }).catch(() => {});
      }
    }

    // The final pass usually overshoots, because the model renders whole
    // seconds of its own choosing rather than stopping where asked.
    const haveS = dsp.frameCount(take) / rate;
    if (haveS > target + 0.01) take = dsp.trimRange(take, rate, 0, target);
    return { audio: take, sampleRate: rate };
  }

  /**
   * Flatten a story's timeline into one sound.
   *
   * Unlike `runSpeak`'s concatenation, this honours where clips actually sit:
   * each one is written at its own `start_s`, gaps stay silent, and clips that
   * overlap — the reason tracks exist — sum together. Muted clips are skipped
   * and per-clip gain is applied on the way in, so what you export is what the
   * timeline was playing.
   */
  exportStory(storyId: string, handle?: JobHandle): Sound | null {
    const mixed = this.mixStory(storyId, handle);
    if (mixed === null) return null;
    return this.writeSound(mixed.audio, mixed.sampleRate, {
      model: "story",
      prompt: mixed.segments
        .map((s) => (s.speaker ? `${s.speaker}: ${s.text}` : s.text))
        .join("\n")
        .slice(0, 2000),
      name: mixed.story.title,
      seed: null,
      steps: null,
      cfg: null,
      projectId: mixed.story.project_id ?? null,
      trim: false,
      // One gain over the whole mixdown, so the clips keep their levels
      // relative to each other; only the file's overall loudness moves.
      normalize: true,
    });
  }

  /**
   * The timeline, mixed down in memory.
   *
   * Split out of `exportStory` because there are two things to do with the
   * result now: write it to the library as a sound, or mux it onto the
   * reference video. Everything below the split — track gains, crossfades,
   * trims — is the same work either way.
   */
  private mixStory(
    storyId: string,
    handle?: JobHandle,
  ): { audio: dsp.Audio; sampleRate: number; story: Story; segments: StorySegment[] } | null {
    const story = this.db.getStory(storyId);
    if (story === null) return null;
    // A track's mute/solo and its gain sit on top of each clip's own — the
    // clip says "leave this line out", the track says "I am not listening to
    // this part". Both have to be honoured or the export is not what was
    // playing.
    const gains = this.trackGains(storyId);
    const trackGain = (lane: number): number | null =>
      gains.has(lane) ? gains.get(lane)! : gains.get(Number.NaN)!;
    const segments = this.db
      .listSegments(storyId)
      .filter((s) => !s.muted && s.sound_id && trackGain(s.track_index) !== null);
    if (segments.length === 0) {
      throw new ModelError("Nothing to export: no line in this story has audio yet.");
    }

    /**
     * How long each clip fades at each end.
     *
     * Two sources, taking whichever is longer. A clip's own `fade_in_s` and
     * `fade_out_s` are what someone asked for. On top of that, two clips that
     * overlap on the same lane get a crossfade across the overlap for free:
     * without one they sum, which is a lump in the level at best and a click
     * at both edges at worst, and *nobody* overlaps two clips wanting that.
     *
     * The timeline applies exactly this rule when it schedules playback, so
     * what you hear while arranging is what the mixdown writes.
     */
    const crossfades = new Map<string, { in: number; out: number }>();
    {
      const lanes = new Map<number, typeof segments>();
      for (const segment of segments) {
        const lane = lanes.get(segment.track_index) ?? [];
        lane.push(segment);
        lanes.set(segment.track_index, lane);
        crossfades.set(segment.id, {
          in: segment.fade_in_s ?? 0,
          out: segment.fade_out_s ?? 0,
        });
      }
      for (const lane of lanes.values()) {
        const order = [...lane].sort((a, b) => a.start_s - b.start_s);
        for (let i = 0; i < order.length - 1; i += 1) {
          const first = order[i];
          const next = order[i + 1];
          const firstEnd = first.start_s + (first.duration_s ?? 0);
          const overlap = firstEnd - next.start_s;
          if (overlap <= 0) continue;
          // Never longer than either clip: a short clip dropped on top of a
          // long one crossfades over its own length, not the overlap's.
          const span = Math.min(overlap, first.duration_s ?? overlap, next.duration_s ?? overlap);
          const a = crossfades.get(first.id)!;
          const b = crossfades.get(next.id)!;
          a.out = Math.max(a.out, span);
          b.in = Math.max(b.in, span);
        }
      }
    }

    handle?.phase("encoding", "Reading clips");
    const placed: { audio: dsp.Audio; startS: number }[] = [];
    let sampleRate = 0;
    for (const segment of segments) {
      const filename = this.db.getFilename(segment.sound_id!);
      if (filename === null) continue; // sound deleted out from under the story
      const clip = dsp.readWav(join(this.config.paths.sounds, filename));
      // Everything mixes at one rate, and the first clip's is as good a choice
      // as any — the same call `runSpeak` makes when joining lines.
      if (sampleRate === 0) sampleRate = clip.sampleRate;
      let audio =
        clip.sampleRate === sampleRate
          ? clip.audio
          : dsp.resampleAudio(clip.audio, clip.sampleRate, sampleRate);

      // Honour the clip's trim: what plays is `duration_s` of the source
      // starting at `trim_start_s`, not the whole file. Dropped entirely if
      // the trim leaves nothing, rather than exporting a zero-length clip.
      const from = segment.trim_start_s ?? 0;
      const length = segment.duration_s ?? null;
      if (from > 0 || length !== null) {
        const full = dsp.frameCount(audio) / sampleRate;
        const to = length === null ? full : Math.min(full, from + length);
        if (to <= from) continue;
        if (from > 0 || to < full) audio = dsp.trimRange(audio, sampleRate, from, to);
      }

      const gainDb = segment.gain_db + (trackGain(segment.track_index) ?? 0);
      // Fades last, after the trim that decides where the clip's edges are.
      // The lengths are the clip's own plus whatever an overlap on this lane
      // asks for — see `crossfades`.
      const fades = crossfades.get(segment.id);
      const faded =
        fades && (fades.in > 0 || fades.out > 0)
          ? dsp.applyFades(audio, sampleRate, fades.in, fades.out)
          : audio;
      placed.push({
        audio: gainDb ? dsp.applyGainDb(faded, gainDb) : faded,
        startS: segment.start_s,
      });
    }
    if (placed.length === 0) {
      throw new ModelError("Nothing to export: every line's audio is missing from disk.");
    }

    handle?.progress(0.7, "Mixing timeline", "encoding");
    const mixed = dsp.mixTimeline(placed, sampleRate);
    return { audio: mixed, sampleRate, story, segments };
  }

  /**
   * Resolve a saved voice id into what the model layer actually takes: a
   * reference clip on disk, or a name from the family's own builtin list.
   *
   * Shared by `runSpeak` (which resolves every line up front, before
   * synthesising anything) and by single-segment generation, so a stale voice
   * id fails the same way in both.
   */
  private resolveVoice(
    voiceId: string | null,
    family: string,
    options: Record<string, string> = {},
  ): {
    refPath: string | null;
    builtinId: string | null;
    requestOptions: Record<string, string>;
  } {
    const requestOptions = { ...options };
    if (!voiceId) return { refPath: null, builtinId: null, requestOptions };
    if (voiceId.startsWith(BUILTIN_VOICE_PREFIX)) {
      return { refPath: null, builtinId: voiceId.slice(BUILTIN_VOICE_PREFIX.length), requestOptions };
    }
    const voice = this.db.getVoice(voiceId);
    if (voice === null) throw new ModelError(`Voice '${voiceId}' not found.`);
    if (voice.kind === "builtin") {
      return { refPath: null, builtinId: voice.voice_id ?? null, requestOptions };
    }
    const refPath = this.voiceRefPath(voice.id);
    if (refPath === null) {
      throw new ModelError(`Voice '${voice.name}' has no reference clip on disk.`);
    }
    if (REFERENCE_TEXT_FAMILIES.has(family)) {
      // listVoiceSamples and voiceSampleFilenames use the same ORDER BY.
      // Never skip an untranscribed clip: its speech is still in voice_ref.
      const samples = voice.samples ?? [];
      const missing = samples.flatMap((s, i) => (s.reference_text?.trim() ? [] : [i + 1]));
      if (!samples.length || missing.length) {
        throw new ModelError(
          `${FAMILY_LABEL[family] ?? family}: voice “${voice.name}” needs a Reference Transcript` +
            (missing.length ? ` for clip(s) ${missing.join(", ")}` : "") +
            ". Open Voice Lab → Edit voice and enter the exact words spoken in each reference clip.",
        );
      }
      requestOptions.reference_text = samples.map((s) => s.reference_text!.trim()).join(" ");
    } else if (family === "qwen3_tts") {
      // Qwen3-TTS' Base checkpoint is cloning-only: the loader refuses a
      // request with no reference clip, and its ICL mode (the faithful one)
      // refuses one whose transcript it does not have. So the transcript is
      // optional here in a way it is not for Fish Audio — with every clip
      // transcribed we hand it over, and without it we ask for x-vector mode,
      // which clones from the speaker embedding alone instead of failing the
      // read over a missing transcript.
      const samples = voice.samples ?? [];
      const transcripts = samples.map((s) => s.reference_text?.trim() ?? "");
      if (transcripts.length && transcripts.every(Boolean)) {
        delete requestOptions.x_vector_only_mode;
        requestOptions.reference_text = transcripts.join(" ");
      } else {
        // A caller-supplied transcript would describe audio it never heard.
        delete requestOptions.reference_text;
        requestOptions.x_vector_only_mode = "true";
      }
    }
    return { refPath, builtinId: null, requestOptions };
  }

  /**
   * Write audio to the library as a new Sound row and file.
   *
   * The tail end of every generation path is the same — encode, measure,
   * insert — and the story paths (per-segment reads, split halves, the export
   * mixdown) each need it without also needing the job/session machinery
   * `runSpeak` wraps around it.
   */
  /**
   * Take audio that came from outside — a microphone take, a file the user
   * picked — and give it a place in the library.
   *
   * Recordings are library sounds like any other on purpose: the timeline
   * references clips by `sound_id` and the export reads them off disk, so a
   * take that lived only in the browser could be arranged and then vanish from
   * its own mixdown. The provenance fields say where it came from rather than
   * inventing a model that never ran.
   *
   * Never trimmed on the way in. A generated clip has silence at its edges
   * because the model padded it; a take has silence at its edges because the
   * person was breathing, and cutting that is an edit, not an import.
   */
  importSound(
    audio: dsp.Audio,
    sampleRate: number,
    options: {
      name: string;
      source: string;
      projectId?: string | null;
      /** Which shelf it belongs on — an imported file has no model to ask. */
      category?: "voice" | "music" | "sfx" | null;
    },
  ): Sound {
    return this.writeSound(audio, sampleRate, {
      model: options.source,
      prompt: "",
      name: options.name,
      seed: null,
      steps: null,
      cfg: null,
      projectId: options.projectId ?? null,
      trim: false,
      normalize: true,
      category: options.category ?? null,
    });
  }

  private writeSound(
    audio: dsp.Audio,
    sampleRate: number,
    meta: {
      model: string;
      prompt: string;
      name: string;
      seed: number | null;
      steps: number | null;
      cfg: number | null;
      projectId: string | null;
      parentId?: string | null;
      /** The saved Voice that read this, for spoken sounds — see `Sound.voice_id`. */
      voiceId?: string | null;
      trim: boolean;
      /** Bring it to the `normalize_lufs` setting; false writes it at the level it came in at. */
      normalize: boolean;
      /** Which shelf it belongs on, for a sound with no model to ask. */
      category?: "voice" | "music" | "sfx" | null;
    },
  ): Sound {
    const soundId = randomUUID();
    const path = join(this.config.paths.sounds, `${soundId}.wav`);
    const { sizeBytes, durationS, peaks, channels } = dsp.processAndWrite(audio, sampleRate, path, {
      trim: meta.trim,
      normalizeLufs: meta.normalize ? this.config.settings.normalize_lufs : null,
    });
    const sound: Sound = {
      id: soundId,
      created_at: now(),
      model: meta.model,
      prompt: meta.prompt,
      negative_prompt: null,
      duration_s: round3(durationS),
      seed: meta.seed,
      steps: meta.steps,
      cfg: meta.cfg,
      sample_rate: sampleRate,
      channels,
      file: `/files/${soundId}.wav`,
      peaks,
      favorite: false,
      tags: [],
      name: meta.name,
      size_bytes: sizeBytes,
      session_id: null,
      project_id: meta.projectId,
      source: "app",
      parent_id: meta.parentId ?? null,
      voice_id: meta.voiceId ?? null,
      category: meta.category ?? null,
    };
    this.db.insertSound(sound, `${soundId}.wav`);
    return sound;
  }

  /* --------------------------------------------------------------- library */

  listSounds(options: ListSoundsOptions = {}): SoundPage {
    const [items, total] = this.db.listSounds(options);
    return { items, total };
  }

  getSound(soundId: string): Sound | null {
    return this.db.getSound(soundId);
  }

  updateSound(soundId: string, patch: UpdateSoundPatch): Sound | null {
    return this.db.updateSound(soundId, patch);
  }

  async deleteSound(soundId: string): Promise<boolean> {
    const filename = this.db.deleteSound(soundId);
    if (filename === null) return false;
    const stem = filename.replace(/\.[^.]*$/, "");
    await unlinkQuiet(join(this.config.paths.sounds, filename));
    await unlinkQuiet(join(this.config.paths.cache, `${stem}.mp3`));
    // The drawn waveform belongs to this take and to nothing else: drop it in
    // the same step, or the cache slowly fills with pictures of deleted audio.
    await unlinkQuiet(this.waveformPath(soundId));
    return true;
  }

  /** Where one take's cached waveform lives. `<cache>/waveforms/<id>.json` and
   *  not a file beside the audio: the audio directory is the library, and a
   *  second file per take there would be one more thing to explain. */
  private waveformPath(soundId: string): string {
    return join(this.config.paths.cache, "waveforms", `${soundId}.json`);
  }

  /**
   * The waveform the detail view draws, at more resolution than the 256 values
   * every row carries.
   *
   * A picture of a take never changes once the audio exists, so the expensive
   * half — decoding 50 MB of PCM — is done once per take and kept on disk.
   * Every later open (another window, another browser, a reload) reads a small
   * JSON file instead of fetching and decoding the audio, which is what the
   * detail panel used to do on every visit.
   *
   * The cache names the file it was made from — byte size and mtime — so a
   * take whose audio was replaced is measured again rather than drawn from the
   * old picture. `deleteSound` removes it with the take, and it holds nothing
   * the library does not: it is a summary of a file the user already has.
   */
  async soundWaveform(
    soundId: string,
    buckets = WAVEFORM_BUCKETS,
  ): Promise<{ peaks: number[]; duration_s: number } | null> {
    const sound = this.db.getSound(soundId);
    if (sound === null) return null;
    const file = join(this.config.paths.sounds, basename(sound.file));
    const info = await stat(file).catch(() => null);
    const cachePath = this.waveformPath(soundId);
    // Read the cache before looking at the file: a picture measured from this
    // audio is still the right picture when the audio has moved or been
    // cleaned up, and there is nothing left to measure in that case.
    let cached: CachedWaveform | null = null;
    try {
      cached = JSON.parse(await readFile(cachePath, "utf8")) as CachedWaveform;
    } catch {
      // No cache yet, or one written by an older shape: measure it.
    }
    if (cached?.version === 1 && (cached.buckets ?? 0) >= buckets && cached.peaks?.length) {
      const sameFile =
        info !== null &&
        cached.size === info.size &&
        cached.mtime_ms === Math.round(info.mtimeMs);
      if (sameFile || info === null) {
        return { peaks: cached.peaks, duration_s: cached.duration_s ?? sound.duration_s };
      }
    }
    if (info === null) {
      // Listed but not on disk, and never measured: the row's own peaks are
      // still a waveform.
      return { peaks: sound.peaks, duration_s: sound.duration_s };
    }
    let peaks: number[];
    let duration = sound.duration_s;
    try {
      const { audio, sampleRate } = dsp.readWav(file);
      peaks = dsp.computePeaks(audio, buckets);
      const samples = audio[0]?.length ?? 0;
      if (samples > 0 && sampleRate > 0) duration = samples / sampleRate;
    } catch {
      // Not a WAV this module can read (an imported MP3, say). Hand back the
      // coarse peaks the row already has: a blockier picture beats a failure.
      return { peaks: sound.peaks, duration_s: sound.duration_s };
    }
    try {
      await mkdir(dirname(cachePath), { recursive: true });
      const tmp = `${cachePath}.${randomUUID()}.tmp`;
      await writeFile(
        tmp,
        JSON.stringify({
          version: 1,
          buckets,
          size: info.size,
          mtime_ms: Math.round(info.mtimeMs),
          duration_s: duration,
          peaks,
        }),
      );
      await rename(tmp, cachePath);
    } catch {
      // A cache that cannot be written still answers this request.
    }
    return { peaks, duration_s: duration };
  }

  /**
   * Delete a sound that was only made to be sent to a caller, and the session
   * the job opened for it when nothing else is in it. For routes that render
   * for another program and should leave the library as they found it.
   */
  async discardSound(soundId: string): Promise<boolean> {
    const sessionId = this.db.getSound(soundId)?.session_id ?? null;
    const deleted = await this.deleteSound(soundId);
    if (deleted && sessionId) this.db.deleteIfEmpty(sessionId);
    return deleted;
  }

  /** Tag counts, scoped by the same filters a sound list takes — the Library
   *  asks for its own shelf's counts so a tag in the menu always has something
   *  under it. */
  listTags(options: ListSoundsOptions = {}): TagCount[] {
    return this.db.listTags(options);
  }

  /**
   * One op, applied. The switch lives here rather than in `editSound` so the
   * single-op route and the 音频处理 pass cannot drift apart in what an op
   * means — a "denoise 0.4" has to be the same 0.4 whichever route asked.
   */
  private applyEditOp(audio: dsp.Audio, sampleRate: number, req: SoundEditRequest): dsp.Audio {
    let a = audio;
    try {
      switch (req.op) {
        case "trim":
          if (req.start_s === null || req.start_s === undefined || req.end_s === null || req.end_s === undefined) {
            throw new ModelError("Trim needs both start_s and end_s.");
          }
          a = dsp.trimRange(a, sampleRate, req.start_s, req.end_s);
          break;
        case "normalize":
          a = dsp.normalizeLoudness(
            a,
            sampleRate,
            req.target_lufs !== null && req.target_lufs !== undefined ? req.target_lufs : -16.0,
          );
          break;
        case "peak":
          a = dsp.peakNormalize(a, req.target_lufs !== null && req.target_lufs !== undefined ? req.target_lufs : -1.0);
          break;
        case "reverse":
          a = dsp.reverse(a);
          break;
        case "gain":
          if (req.gain_db === null || req.gain_db === undefined) {
            throw new ModelError("Gain needs gain_db.");
          }
          a = dsp.applyGainDb(a, req.gain_db);
          break;
        case "highpass":
          if (req.cutoff_hz === null || req.cutoff_hz === undefined) {
            throw new ModelError("High-pass needs cutoff_hz.");
          }
          a = dsp.highpass(a, sampleRate, req.cutoff_hz);
          break;
        case "lowpass":
          if (req.cutoff_hz === null || req.cutoff_hz === undefined) {
            throw new ModelError("Low-pass needs cutoff_hz.");
          }
          a = dsp.lowpass(a, sampleRate, req.cutoff_hz);
          break;
        case "pitch":
          if (req.semitones === null || req.semitones === undefined) {
            throw new ModelError("Pitch shift needs semitones.");
          }
          a = dsp.pitchShift(a, sampleRate, req.semitones);
          break;
        case "stretch":
          if (req.rate === null || req.rate === undefined) {
            throw new ModelError("Time-stretch needs rate.");
          }
          a = dsp.timeStretch(a, req.rate);
          break;
        case "denoise":
          a = dsp.denoise(
            a,
            sampleRate,
            req.strength !== null && req.strength !== undefined ? req.strength : 0.6,
          );
          break;
        case "vocal":
          a = dsp.naturalizeVocals(
            a,
            sampleRate,
            req.strength !== null && req.strength !== undefined ? req.strength : 0.5,
          );
          break;
        default:
          // The schema already restricts this.
          throw new ModelError(`Unknown edit op '${String(req.op)}'`);
      }
    } catch (exc) {
      // A DSP-level RangeError/TypeError becomes a 400 with its own text, the
      // same as the Python's ValueError/RuntimeError funnel.
      if (exc instanceof ModelError) throw exc;
      throw new ModelError(exc instanceof Error ? exc.message : String(exc));
    }
    return a;
  }

  /** A processing pass: the ops the dialog ticked, each applied once, in
   *  `PROCESS_ORDER` rather than in the order they were sent. */
  private chainEdits(
    audio: dsp.Audio,
    sampleRate: number,
    ops: SoundEditRequest[],
  ): { audio: dsp.Audio; applied: SoundEditRequest[] } {
    const byOp = new Map<SoundEditRequest["op"], SoundEditRequest>();
    for (const req of ops) byOp.set(req.op, req);
    const applied = PROCESS_ORDER.filter((op) => byOp.has(op)).map((op) => byOp.get(op)!);
    if (applied.length === 0) throw new ModelError("Pick at least one thing to process.");
    let a = audio;
    for (const req of applied) a = this.applyEditOp(a, sampleRate, req);
    return { audio: a, applied };
  }

  /**
   * Apply one non-destructive edit, writing a new derived sound rather than
   * touching the source — see `Sound.parent_id`.
   */
  editSound(soundId: string, req: SoundEditRequest): Sound | null {
    const source = this.db.getSound(soundId);
    if (source === null) return null;
    const filename = this.db.getFilename(soundId)!; // getSound just succeeded
    const { audio, sampleRate } = dsp.readWav(join(this.config.paths.sounds, filename));
    const a = dsp.clip(this.applyEditOp(audio, sampleRate, req));

    const newId = randomUUID();
    const path = join(this.config.paths.sounds, `${newId}.wav`);
    const size = dsp.writeWav(path, a, sampleRate);
    const peaks = dsp.computePeaks(a);
    const duration = dsp.frameCount(a) / sampleRate;

    const sound: Sound = {
      id: newId,
      created_at: now(),
      model: source.model,
      prompt: source.prompt,
      negative_prompt: source.negative_prompt,
      duration_s: round3(duration),
      seed: source.seed,
      steps: source.steps,
      cfg: source.cfg,
      sample_rate: sampleRate,
      channels: a.length,
      file: `/files/${newId}.wav`,
      peaks,
      favorite: false,
      tags: source.tags,
      name: `${source.name} (${EDIT_LABELS[req.op]})`,
      size_bytes: size,
      session_id: source.session_id,
      source: source.source,
      client: source.client,
      parent_id: source.id,
    };
    this.db.insertSound(sound, `${newId}.wav`);
    return sound;
  }

  /**
   * 音频处理：跑一遍勾选的处理，把结果写到预览文件里 —— 不建库记录。
   *
   * The dialog needs to audition the result before deciding to keep it, and a
   * library row that exists for a take nobody chose is exactly the clutter the
   * single-purpose edit buttons created. So the pass writes
   * `<cache>/previews/<token>.wav` beside a small JSON sidecar saying which
   * source and which ops, and the UI either promotes that file
   * (`saveProcessPreview`) or throws it away (`discardProcessPreview`). What is
   * saved is the bytes that were heard, not a second render of the same
   * settings.
   */
  processPreview(
    soundId: string,
    ops: SoundEditRequest[],
  ): { token: string; file: string; duration_s: number; peaks: number[]; applied: ProcessOp[] } | null {
    const source = this.db.getSound(soundId);
    if (source === null) return null;
    const filename = this.db.getFilename(soundId);
    if (filename === null) throw new ModelError("That take has no file on disk.");
    const { audio, sampleRate } = dsp.readWav(join(this.config.paths.sounds, filename));
    const { audio: processed, applied } = this.chainEdits(audio, sampleRate, ops);
    const out = dsp.clip(processed);

    const dir = join(this.config.paths.cache, "previews");
    mkdirSync(dir, { recursive: true });
    const token = randomUUID();
    dsp.writeWav(join(dir, `${token}.wav`), out, sampleRate);
    writeFileSync(
      join(dir, `${token}.json`),
      // Ids only: the sidecar travels back with the saved take as its
      // `process` list, and that is a list of ops, not of their parameters.
      JSON.stringify({ sound_id: soundId, ops: applied.map((o) => o.op), sample_rate: sampleRate }),
      "utf8",
    );
    return {
      token,
      file: `/previews/${token}.wav`,
      duration_s: round3(dsp.frameCount(out) / sampleRate),
      peaks: dsp.computePeaks(out),
      applied: applied.map((o) => o.op),
    };
  }

  /** Keep a preview: the file it wrote becomes the new take's audio, so the
   *  saved take is bit-for-bit what was auditioned. */
  saveProcessPreview(soundId: string, token: string, name?: string | null): Sound | null {
    const source = this.db.getSound(soundId);
    if (source === null) return null;
    if (!/^[0-9a-f-]{36}$/i.test(token)) throw new ModelError("Unknown preview.");
    const dir = join(this.config.paths.cache, "previews");
    const wav = join(dir, `${token}.wav`);
    const metaPath = join(dir, `${token}.json`);
    if (!existsSync(wav) || !existsSync(metaPath)) throw new ModelError("That preview has expired.");
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as {
      sound_id?: string;
      ops?: ProcessOp[];
    };
    if (meta.sound_id !== soundId) throw new ModelError("That preview belongs to another take.");

    const { audio, sampleRate } = dsp.readWav(wav);
    const newId = randomUUID();
    const target = join(this.config.paths.sounds, `${newId}.wav`);
    copyFileSync(wav, target);
    rmSync(wav, { force: true });
    rmSync(metaPath, { force: true });

    const a = dsp.clip(audio);
    const applied = meta.ops ?? [];
    const label =
      applied.length === 1 ? EDIT_LABELS[applied[0]!] : "processed";
    const sound: Sound = {
      id: newId,
      created_at: now(),
      model: source.model,
      prompt: source.prompt,
      negative_prompt: source.negative_prompt,
      duration_s: round3(dsp.frameCount(a) / sampleRate),
      seed: source.seed,
      steps: source.steps,
      cfg: source.cfg,
      sample_rate: sampleRate,
      channels: a.length,
      file: `/files/${newId}.wav`,
      peaks: dsp.computePeaks(a),
      favorite: false,
      tags: source.tags,
      name: name ?? `${source.name} (${label})`,
      size_bytes: statSync(target).size,
      session_id: source.session_id,
      source: source.source,
      client: source.client,
      parent_id: source.id,
      process: applied,
    };
    this.db.insertSound(sound, `${newId}.wav`);
    return sound;
  }

  /** Throw a preview away — the dialog's 丢弃, and what a closed dialog does. */
  discardProcessPreview(token: string): boolean {
    if (!/^[0-9a-f-]{36}$/i.test(token)) return false;
    const dir = join(this.config.paths.cache, "previews");
    const wav = join(dir, `${token}.wav`);
    const meta = join(dir, `${token}.json`);
    let removed = false;
    for (const path of [wav, meta]) {
      if (existsSync(path)) {
        rmSync(path, { force: true });
        removed = true;
      }
    }
    return removed;
  }


  /* ----------------------------------------------------------------- merge */

  /**
   * 合轨：把几条声音从 0 秒对齐叠成一条。
   *
   * 采样率不同的先重采样到最高的那一条，再逐样本相加（`mixTimeline` 就是干这件事的，
   * 故事导出也用它）。不 trim、不归一化到不同响度之外的任何处理——叠轨本来就该保持
   * 各自的比例；只是沿用设置里的响度目标，和别的产物一致。
   */
  mergeSounds(ids: string[], name: string | null, projectId: string | null = null): Sound {
    if (ids.length < 2) throw new ModelError("Pick at least two sounds to merge.");
    const sources: { sound: Sound; audio: dsp.Audio; sampleRate: number }[] = [];
    for (const id of ids) {
      const sound = this.db.getSound(id);
      if (sound === null) throw new ModelError(`Sound '${id}' not found.`);
      const filename = this.db.getFilename(id);
      if (!filename) throw new ModelError(`Sound '${id}' has no file on disk.`);
      const { audio, sampleRate } = dsp.readWav(join(this.config.paths.sounds, filename));
      sources.push({ sound, audio, sampleRate });
    }

    const rate = Math.max(...sources.map((s) => s.sampleRate));
    const layers = sources.map((s) => ({
      audio: s.sampleRate === rate ? s.audio : dsp.resampleAudio(s.audio, s.sampleRate, rate),
      startS: 0,
    }));
    const mixed = dsp.clip(dsp.mixTimeline(layers, rate));

    const newId = randomUUID();
    const path = join(this.config.paths.sounds, `${newId}.wav`);
    const { sizeBytes, durationS, peaks, channels } = dsp.processAndWrite(mixed, rate, path, {
      trim: false,
      normalizeLufs: this.config.settings.normalize_lufs,
    });

    const first = sources[0]!.sound;
    const sound: Sound = {
      id: newId,
      created_at: now(),
      model: first.model,
      prompt: name?.trim() ? name.trim() : "Merged mix",
      negative_prompt: null,
      duration_s: round3(durationS),
      seed: null,
      steps: null,
      cfg: null,
      sample_rate: rate,
      channels,
      file: `/files/${newId}.wav`,
      peaks,
      favorite: false,
      tags: [],
      name: name?.trim() ? name.trim() : "Merged mix",
      size_bytes: sizeBytes,
      session_id: first.session_id,
      // Where the sum of sounds lands: the project you merged *from*, when
      // there was one — a mix made inside a project belongs to that project,
      // and filing it afterwards would be a second, forgettable step. Without
      // one it keeps the old behaviour and inherits the session's project (or
      // nothing at all).
      project_id: projectId,
      source: first.source,
      client: first.client,
      parent_id: null,
    };
    this.db.insertSound(sound, `${newId}.wav`);
    return sound;
  }

  /* -------------------------------------------------------------- repaint */

  /**
   * Regenerate one window of an existing sound, leaving the rest of it alone.
   *
   * This is `submitGenerate` with `edit: "repaint"` underneath — the same job,
   * the same route, the same derived-sound bookkeeping. It exists as its own
   * entry point because the caller that reaches for it is the waveform editor
   * with a range highlighted, and all that caller knows is the window. Which
   * model, how long the result is, and what was being sung all follow from the
   * source, so asking for them again would be asking the wrong questions:
   * a repaint that comes back a different length, or singing something else,
   * is a new take rather than a repaint.
   *
   * Async only because choosing a model needs the catalogue's install status.
   * Everything it can refuse — a window past the end of the clip, a model that
   * cannot repaint, a clip longer than the model can hold — it refuses here,
   * on the click, rather than minutes into a render.
   */
  async submitRepaint(request: RepaintRequest): Promise<Job> {
    const source = this.db.getSound(request.source_sound_id);
    if (source === null) {
      throw new ModelError(`Sound '${request.source_sound_id}' not found.`);
    }
    if (request.end_s > source.duration_s) {
      throw new ModelError(
        `Repaint window ends past the source (${g(round3(source.duration_s))}s).`,
      );
    }

    const model = await this.pickRepainter(request.model ?? null, source.model);
    const info = this.models.get(model).describe();
    // A repaint renders the whole clip and keeps the part outside the window,
    // so a source longer than the model can render in one pass would come back
    // truncated. Extend has a windowed path for that; repaint does not, and
    // silently returning a shorter track is the worst of the options.
    if (source.duration_s > info.max_duration_s) {
      throw new ModelError(
        `${info.name} can only repaint clips up to ${g(round3(info.max_duration_s))}s; ` +
          `this one is ${g(round3(source.duration_s))}s.`,
      );
    }

    return this.submitGenerate({
      model,
      // The source's own prompt is the default on purpose: with no new
      // description, "repaint this bar" means "the same music, another roll".
      prompt: request.prompt?.trim() || source.prompt,
      negative_prompt: source.negative_prompt ?? null,
      duration_s: round3(source.duration_s),
      seed: request.seed ?? null,
      steps: info.supports.steps ? source.steps ?? null : null,
      cfg: info.supports.cfg ? source.cfg ?? null : null,
      lyrics: request.lyrics ?? source.lyrics ?? null,
      track_name: source.track_name ?? null,
      source_sound_id: source.id,
      edit: "repaint",
      edit_options: {
        repaint_start_s: round3(request.start_s),
        repaint_end_s: round3(request.end_s),
        repaint_mode: request.mode ?? null,
        repaint_strength: request.strength ?? null,
      },
      variations: request.variations,
      tags: source.tags,
      session_id: request.session_id ?? source.session_id ?? null,
      project_id: request.project_id ?? null,
      origin: request.origin ?? null,
      separate: null,
    });
  }

  /**
   * A model that can repaint, preferring the one that made the clip.
   *
   * Staying on the source's own model matters more here than anywhere else:
   * the untouched part of the render has to sound like the part being
   * replaced, and two families do not agree about that.
   */
  private async pickRepainter(
    requested: string | null,
    sourceModel: string,
  ): Promise<string> {
    if (requested) {
      const info = this.models.get(requested).describe(); // throws on unknown id
      if (!info.supports.repaint) {
        throw new ModelError(`${info.name} cannot repaint an existing sound.`);
      }
      return requested;
    }
    const able = (await this.listModels()).filter((m) => m.supports.repaint);
    const own = able.find((m) => m.id === sourceModel);
    if (own) return own.id;
    const ready = able.filter((m) => m.status === "loaded" || m.status === "installed");
    if (!ready.length) {
      throw new ModelError(
        "No installed model can repaint. Download one that can — ACE-Step — from the Models tab.",
      );
    }
    return (ready.find((m) => m.status === "loaded") ?? ready[0]).id;
  }

  /**
   * Which shelf a sound belongs to, for the work that is *made from* it.
   *
   * A sound states its own shelf when its model cannot say (an imported file),
   * and is otherwise shelved by the category of the model that made it — which
   * is right for a generated take and wrong for a derived one. A separator's
   * model is "utility" and a conversion model is "voice", so a split of a song
   * landed on no shelf at all and a re-voiced song landed under Speech.
   *
   * So a derived sound asks what it came from, walking up a few hops: a stem's
   * parent is the song, a re-voiced take's parent may be that stem. The first
   * ancestor that can say wins, and nothing found means the caller's default —
   * this never invents a shelf out of thin air.
   */
  private async sourceShelf(sound: Sound): Promise<"music" | "sfx" | "voice" | null> {
    const catalog = new Map((await this.listModels()).map((m) => [m.id, m]));
    const shelfOf = (value: string | null | undefined): "music" | "sfx" | "voice" | null =>
      value === "music" || value === "sfx" || value === "voice" ? value : null;
    let current: Sound | null = sound;
    for (let hop = 0; current !== null && hop < 4; hop++) {
      const stated = shelfOf(current.category) ?? shelfOf(catalog.get(current.model)?.category);
      if (stated !== null) return stated;
      current = current.parent_id ? this.db.getSound(current.parent_id) : null;
    }
    return null;
  }

  /* ------------------------------------------------------------- separate */

  /**
   * Split an existing library Sound into stems.
   *
   * Mirrors submitGenerate's job-submission shape — separation runs through
   * audio.cpp too and can take a while, so it's a queued job like generate,
   * not a synchronous call like editSound. Unlike generate, there's no prompt
   * or duration to validate; the only precondition is that the source sound
   * exists.
   */
  submitSeparate(request: SeparateRequest): Job {
    const model = this.models.get(request.model); // throws ModelError on unknown id
    const info = model.describe();
    if (info.task !== "sep") {
      throw new ModelError(`${info.name} does not support stem separation.`);
    }
    const source = this.db.getSound(request.source_sound_id);
    if (source === null) {
      throw new ModelError(`Sound '${request.source_sound_id}' not found.`);
    }

    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> =>
      this.runSeparate(handle, request, source);

    return this.jobs.submit("separate", { ...request }, runner);
  }

  private async runSeparate(
    handle: JobHandle,
    req: SeparateRequest,
    source: Sound,
  ): Promise<Record<string, unknown>> {
    const model = this.models.get(req.model);

    if (!model.loaded) {
      handle.phase("loading", `Loading ${model.describe().name}`);
      await this.models.load(req.model, (f, m) => handle.progress(f * 0.3, m, "loading"));
    }
    this.models.touch();

    const sourcePath = this.absolutePath(source.id);
    if (sourcePath === null) throw new ModelError(`Source sound '${source.id}' has no file on disk.`);

    // htdemucs (and presumably its sibling loaders) reject anything that
    // isn't exactly their trained rate — confirmed live: a 48kHz ACE-Step
    // source against htdemucs's 44100 fails with "sample rate mismatch",
    // not a silent resample. Convert here rather than push that requirement
    // onto every source sound.
    const info = model.describe();
    let sepInputPath = sourcePath;
    let tmpDir: string | null = null;
    const { audio: sourceAudio, sampleRate: sourceRate } = dsp.readWav(sourcePath);
    if (sourceRate !== info.sample_rate) {
      tmpDir = await mkdtemp(join(tmpdir(), "audream-sep-resample-"));
      sepInputPath = join(tmpDir, "resampled.wav");
      dsp.writeWav(
        sepInputPath,
        dsp.resampleAudio(sourceAudio, sourceRate, info.sample_rate),
        info.sample_rate,
      );
    }

    // Which shelf the stems are filed on. A stem's own model is the separator,
    // which says "utility" and would leave the pieces on no shelf at all — so
    // they take the shelf of the song they were split from. Splitting is a
    // music-side job, so a source that cannot say gets Music rather than
    // nothing.
    const shelf = (await this.sourceShelf(source)) ?? "music";

    handle.checkCancelled();
    handle.phase("generating", "Separating stems");
    let stems;
    try {
      stems = await model.separate(sepInputPath, {
        progress: reporter(handle, 0.3, 0.65, "Separating stems"),
      });
    } finally {
      if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }

    handle.checkCancelled();

    // What comes back is always the full set — the separator has no idea only
    // the vocal was wanted — so choosing happens here, before anything is
    // written. A discarded stem never becomes a library sound at all.
    const wanted = req.stems ?? null;
    const { kept, rest, missing } = selectStems(stems, wanted);
    if (kept.length === 0) {
      throw new ModelError(
        `${model.describe().name} produced ${stems.map((s) => s.stemName).join(", ") || "no stems"}` +
          (missing.length ? `; nothing matched ${missing.join(", ")}.` : "."),
      );
    }
    const write = [...kept];
    if (wanted?.rest === "merge" && rest.length) {
      // Summed rather than re-rendered: these are the pieces of one mix, so
      // adding them back together *is* the original minus what was taken out,
      // sample for sample.
      const rate = rest[0].audio.sampleRate;
      write.push({
        stemName: REST_STEM_NAME,
        audio: {
          audio: dsp.mixTimeline(
            rest.map((s) => ({ audio: s.audio.audio, startS: 0 })),
            rate,
          ),
          sampleRate: rate,
        },
      });
    }

    handle.progress(0.95, "Writing stems", "encoding");

    const soundIds: string[] = [];
    for (const { stemName, audio } of write) {
      const soundId = randomUUID();
      const path = join(this.config.paths.sounds, `${soundId}.wav`);
      const settings = this.config.settings;
      const { sizeBytes, durationS, peaks, channels } = dsp.processAndWrite(
        audio.audio,
        audio.sampleRate,
        path,
        // Stems are already normalized/trimmed as part of the source — don't
        // re-trim silence out of a stem that's legitimately silent for long
        // stretches (e.g. "vocals" on an instrumental section).
        { trim: false, normalizeLufs: settings.normalize_lufs },
      );

      const sound: Sound = {
        id: soundId,
        created_at: now(),
        model: req.model,
        prompt: source.prompt,
        negative_prompt: source.negative_prompt,
        duration_s: round3(durationS),
        seed: source.seed,
        steps: null,
        cfg: null,
        sample_rate: audio.sampleRate,
        channels,
        file: `/files/${soundId}.wav`,
        peaks,
        favorite: false,
        tags: source.tags,
        name: `${source.name} (${stemName})`,
        size_bytes: sizeBytes,
        session_id: source.session_id,
        // Filed where the song is filed: splitting a take is not a reason for
        // its pieces to leave the project it was being arranged in.
        project_id: source.project_id ?? null,
        source: source.source,
        client: source.client,
        parent_id: source.id,
        // A stem of a song is a music work, and says so: its own model cannot
        // (a separator is utility), and the Music shelf is where the rest of
        // the arrangement already is.
        category: shelf,
      };
      this.db.insertSound(sound, `${soundId}.wav`);
      soundIds.push(soundId);
    }

    this.models.touch();
    return { sounds: soundIds };
  }




  /**
   * Stems this sound has already been split into, oldest first.
   *
   * Children are matched by which model made them rather than by name: an
   * edit and a split half are also children with a "(something)" suffix, and
   * laying a trimmed copy out as though it were a stem would be wrong. Only a
   * separation model produces stems.
   */
  private async existingStems(soundId: string): Promise<{ id: string; stemName: string }[]> {
    const separators = new Set(
      (await this.listModels()).filter((m) => m.task === "sep").map((m) => m.id),
    );
    if (separators.size === 0) return [];
    const [children] = this.db.listSounds({ parent_id: soundId, limit: 64 });
    const stems = children.filter((c) => separators.has(c.model));

    // One set, not every set ever made. A sound separated twice — before this
    // reuse existed, or with two different separators — has two full sets of
    // children, and laying both out would give eight tracks of four stems.
    // Keyed by name because that is what distinguishes "vocals" from "drums",
    // keeping the newest of each.
    const newest = new Map<string, (typeof stems)[number]>();
    for (const stem of stems) {
      const seen = newest.get(stem.name);
      if (!seen || stem.created_at > seen.created_at) newest.set(stem.name, stem);
    }
    return [...newest.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      // The stem's own name is the parenthesised suffix the separation gave
      // it ("Take 3 (vocals)"), which is what a selection is matched against.
      .map((c) => ({ id: c.id, stemName: /\(([^()]*)\)\s*$/.exec(c.name)?.[1] ?? c.name }));
  }

  /* ----------------------------------------------------------- transcribe */

  /** A ready speech-recognition model, preferring one already loaded. */
  async pickTranscriber(): Promise<string> {
    const ready = (await this.listModels()).filter(
      (m) => m.task === "asr" && (m.status === "loaded" || m.status === "installed"),
    );
    if (!ready.length) {
      throw new ModelError(
        "No transcription model is installed. Download one (e.g. Qwen3-ASR) from the Models tab.",
      );
    }
    return (ready.find((m) => m.status === "loaded") ?? ready[0]).id;
  }

  /**
   * Turn a voice clip into its words. Queued like any other GPU job, so it
   * waits its turn and loads through the manager, which keeps one model
   * resident at a time.
   *
   * The clip is converted to 16 kHz mono first — what speech recognisers are
   * trained on — so an uploaded 48 kHz stereo file transcribes the same.
   */
  submitTranscribe(clip: { audio: dsp.Audio; sampleRate: number }, modelId: string, language: string | null): Job {
    const model = this.models.get(modelId); // throws ModelError on unknown id
    const info = model.describe();
    if (info.task !== "asr" || !model.transcribe) {
      throw new ModelError(`${info.name} does not transcribe speech.`);
    }
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      if (!model.loaded) {
        handle.phase("loading", `Loading ${info.name}`);
        await this.models.load(modelId, (f, m) => handle.progress(f * 0.4, m, "loading"));
      }
      this.models.touch();
      handle.checkCancelled();
      const tmp = await mkdtemp(join(tmpdir(), "audream-asr-"));
      try {
        const path = join(tmp, "clip.wav");
        const mono =
          clip.audio.length > 1
            ? [clip.audio[0]!.map((_, i) => clip.audio.reduce((t, ch) => t + ch[i]!, 0) / clip.audio.length)]
            : clip.audio;
        dsp.writeWav(path, dsp.resampleAudio(mono, clip.sampleRate, 16000), 16000);
        handle.phase("generating", "Transcribing");
        const out = await model.transcribe!(path, {
          language,
          progress: reporter(handle, 0.4, 0.55, "Transcribing"),
        });
        return { text: out.text, language: out.language, model: modelId };
      } finally {
        await rm(tmp, { recursive: true, force: true }).catch(() => {});
      }
    };
    return this.jobs.submit("transcribe", { model: modelId, language }, runner);
  }

  /** A ready stem-separation model, preferring one already loaded. Named
   *  rather than inlined so the "none installed" wording lives in one place —
   *  it is the message a user is most likely to see here. */
  private async pickSeparator(): Promise<string> {
    const ready = (await this.listModels()).filter(
      (m) => m.task === "sep" && (m.status === "loaded" || m.status === "installed"),
    );
    if (!ready.length) {
      throw new ModelError(
        "No stem-separation model is installed. Download one from the Models tab.",
      );
    }
    return (ready.find((m) => m.status === "loaded") ?? ready[0]).id;
  }

  /**
   * Open a library sound in the studio, splitting it into tracks if it can be.
   *
   * The interesting case is a mixed-down sound you want back in pieces: a
   * track whose vocal you need under new narration, a take you want to rebalance.
   * Separation already produces named stems as ordinary Sounds, so the studio
   * just needs them laid out — one per lane, all starting together, which is
   * what "back in pieces" means for something that was mixed.
   *
   * A job rather than a plain call because separation is slow, and the same
   * reason it is one endpoint rather than three round trips: a story half-built
   * because the client navigated away mid-separation is worse than no story.
   */
  submitStoryFromSound(
    soundId: string,
    options: { separate?: boolean; model?: string | null; stems?: StemSelection | null } = {},
  ): Job {
    const source = this.db.getSound(soundId);
    if (source === null) throw new ModelError(`Sound '${soundId}' not found.`);

    // A sound derived from another — a stem, a split half, an edit — has
    // already been taken apart as far as it goes. Asking a separator to split
    // a vocal stem out of a vocal stem produces four near-identical files and
    // no information, so this quietly opens it whole instead of refusing: the
    // user asked to work with it, and that part still makes sense.
    const separate = (options.separate ?? false) && source.parent_id == null;

    // An explicitly named model is checked now, so a wrong id fails on the
    // click. Choosing one automatically needs the async catalogue, so it
    // happens first thing in the runner — still before any slow work.
    if (separate && options.model) {
      const info = this.models.get(options.model).describe();
      if (info.task !== "sep") {
        throw new ModelError(`${info.name} does not support stem separation.`);
      }
    }

    return this.jobs.submit(
      "separate",
      { source_sound_id: soundId, model: options.model ?? undefined, open_in_studio: true },
      async (handle) => {
        let ids = [soundId];
        if (separate) {
          // Splitting the same sound twice would double its stems in the
          // library for no gain — separation is deterministic enough that the
          // second set is the first set again. Reuse what is there, but only
          // when it actually answers this request: a previous split that kept
          // the vocal alone has nothing to say about one that wants the drums.
          const selection = options.stems ?? null;
          const existing = await this.existingStems(soundId);
          if (existing.length && selectionSatisfied(existing.map((e) => e.stemName), selection)) {
            const { kept } = selectStems(existing, selection);
            const merged =
              selection?.rest === "merge"
                ? existing.filter((e) => stemKey(e.stemName) === REST_STEM_NAME)
                : [];
            ids = [...kept, ...merged].map((e) => e.id);
          } else {
            const sepModel = options.model ?? (await this.pickSeparator());
            const result = await this.runSeparate(
              handle,
              { model: sepModel, source_sound_id: soundId, stems: selection },
              source,
            );
            const stems = (result.sounds as string[]) ?? [];
            // A separator that produced nothing still leaves us a story worth
            // opening — the original, on one track.
            if (stems.length) ids = stems;
          }
        }

        // Stems on lanes are an arrangement, so this opens in the Music
        // Builder — there is no script to write, and the Script Builder would
        // greet a split-up track with an empty cast list.
        const story = this.createStory(source.name, null, "music");
        ids.forEach((id, lane) => {
          const sound = this.db.getSound(id);
          this.db.createSegment(randomUUID(), story.id, now(), {
            // The stem's own name is already "{source} ({stem})", so the
            // speaker column reads as the lane's label without further work.
            speaker: sound?.name ?? null,
            text: "",
            // One lane each, all starting at zero: they were simultaneous in
            // the mix and stacking them anywhere else would be a lie.
            track_index: lane,
            start_s: 0,
            sound_id: id,
            durationS: sound?.duration_s ?? null,
          });
        });
        return { story_id: story.id, sounds: ids };
      },
    );
  }

  /* ------------------------------------------------------------------ voices */

  listVoices(): Voice[] {
    return this.db.listVoices();
  }

  getVoice(voiceId: string): Voice | null {
    return this.db.getVoice(voiceId);
  }

  /**
   * Save a voice.
   *
   * A clone voice needs reference audio, which arrives one of two ways: an
   * uploaded clip (`uploadedWav`, already decoded) or an existing library
   * sound (`source_sound_id`) — the latter is what turns a generated read into
   * a reusable voice. Either way the clip is copied into the sounds directory
   * under the voice's own id, so deleting the original sound can't strand the
   * voice that was cloned from it.
   */
  createVoice(req: VoiceCreate, uploadedWav?: { audio: dsp.Audio; sampleRate: number }): Voice {
    const id = randomUUID();
    const created = now();

    if (req.kind === "builtin") {
      if (!req.voice_id) {
        throw new ModelError("A builtin voice needs the model's voice_id.");
      }
      // Validate against the family's actual list rather than trusting the
      // client: a cloning-only family (empty voice_ids) has no --voice-id to
      // select at all, so a "builtin" pointed at one would sail past every
      // check here and only fail once audio.cpp is already spawned — see the
      // Chatterbox "supports VoiceCloning and VoiceConversion" case.
      if (req.model_id) {
        const info = this.models.get(req.model_id).describe();
        if (!info.voice_ids.includes(req.voice_id)) {
          throw new ModelError(
            info.voice_ids.length === 0
              ? `${info.name} has no built-in voices — it only works from a reference ` +
                `clip. Create a "clone" voice instead.`
              : `'${req.voice_id}' isn't one of ${info.name}'s built-in voices ` +
                `(${info.voice_ids.join(", ")}).`,
          );
        }
      }
      return this.db.createVoice(
        {
          id,
          name: req.name,
          kind: "builtin",
          created_at: created,
          voice_id: req.voice_id,
          model_id: req.model_id ?? null,
          notes: req.notes ?? null,
          purpose: req.purpose,
          origin: "builtin",
        },
        null,
      );
    }

    // A clone is tied to a model too. The clip itself is portable — any
    // family that takes a --voice-ref could read it — but a voice is the
    // thing the UI picks, and letting it name its own model is what lets
    // every surface offer voices instead of models. Validated before the clip
    // is written so a typo'd or non-tts id fails at save time rather than at
    // speak time, and leaves no orphaned file behind.
    if (req.model_id) {
      const info = this.models.get(req.model_id).describe();
      if (info.task !== "tts") {
        throw new ModelError(`${info.name} is not a text-to-speech model.`);
      }
      if (!info.supports.voice_reference) {
        throw new ModelError(`${info.name} cannot read from a reference clip.`);
      }
    }

    const clip = this.prepareReferenceClip(
      uploadedWav ?? this.sourceSoundAudio(req.source_sound_id),
      req.tidy ?? false,
    );

    // The first clip takes the voice's own id, so its file keeps the
    // `voice-<id>.wav` name every clone has always had, and a one-clip voice
    // is laid out exactly as it was before voices could hold several.
    const filename = `voice-${id}.wav`;
    // Written as-is (or as tidied) rather than through processAndWrite: a
    // reference clip is an input to the model, not a deliverable, and
    // loudness-normalising it would change the voice we're trying to capture.
    dsp.writeWav(join(this.config.paths.sounds, filename), clip.audio, clip.sampleRate);

    this.db.createVoice(
      {
        id,
        name: req.name,
        kind: "clone",
        created_at: created,
        reference_file: `/files/${filename}`,
        model_id: req.model_id ?? null,
        notes: req.notes ?? null,
        purpose: req.purpose,
        origin: req.origin,
      },
      filename,
    );
    this.db.addVoiceSample({
      id,
      voice_id: id,
      filename,
      duration_s: dsp.frameCount(clip.audio) / clip.sampleRate,
      created_at: created,
      reference_text: req.reference_text,
    });
    return this.db.getVoice(id)!;
  }

  /* ------------------------------------------------------ designed voices */

  /**
   * Design a voice from words, and keep the sample that came out.
   *
   * A job rather than a direct call for the same reason a read is one: it holds
   * the GPU, and the queue is where waiting happens. What comes back is a
   * *preview* — a WAV in the cache directory plus the recipe that made it —
   * because a voice is judged by ear: the user listens, re-rolls for another
   * take if they want, and only then names it. Saving promotes that exact file
   * (`createDesignedVoice`), so what they heard is what gets kept, with no
   * second render to drift from it.
   */
  submitVoiceDesign(req: VoiceDesignRequest): Job {
    const model = this.models.get(req.model_id);
    const info = model.describe();
    if (info.task !== "tts") {
      throw new ModelError(`${info.name} is not a text-to-speech model.`);
    }
    if (!info.supports.voice_design) {
      throw new ModelError(`${info.name} can't design a voice from a description.`);
    }
    const instruct = designInstruction(req);
    const text = req.text?.trim() || DESIGN_SCRIPT;
    const summary = designSummary(req);

    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      if (!(await model.isDownloaded())) {
        throw new ModelError(
          `${info.name} has no weights on this machine yet. Download it on the Models ` +
            `page first, then design a voice with it.`,
        );
      }
      if (!model.loaded) {
        handle.phase("loading", `Loading ${info.name}`);
        await this.models.load(req.model_id, (f, m) => handle.progress(f * 0.25, m, "loading"));
      }
      this.models.touch();
      handle.checkCancelled();
      handle.phase("generating", "Designing the voice");
      const rendered = await model.design!(text, {
        instruct,
        seed: req.seed ?? null,
        steps: req.steps ?? null,
        cfg: req.cfg ?? null,
        progress: reporter(handle, 0.3, 0.6, "Designing the voice"),
      });
      handle.checkCancelled();
      handle.progress(0.95, "Saving the sample", "encoding");

      const previewId = randomUUID();
      const dir = voiceDesignDir(this.config.paths);
      await mkdir(dir, { recursive: true });
      const seconds = dsp.frameCount(rendered.audio) / rendered.sampleRate;
      dsp.writeWav(join(dir, `${previewId}.wav`), rendered.audio, rendered.sampleRate);
      // The recipe travels with the sample: saving reads it back rather than
      // trusting a client to send the same description it just rendered.
      await writeFile(
        join(dir, `${previewId}.json`),
        JSON.stringify(
          {
            preview_id: previewId,
            model: req.model_id,
            model_name: info.name,
            instruct,
            text,
            summary,
            seconds,
            seed: req.seed ?? null,
            created_at: now(),
          },
          null,
          2,
        ),
      );
      await this.pruneVoiceDesigns().catch(() => {});

      return {
        preview_id: previewId,
        seconds,
        sample_rate: rendered.sampleRate,
        instruct,
        summary,
        model: req.model_id,
        model_name: info.name,
      };
    };
    return this.jobs.submit("design", { ...req, instruct, text }, runner);
  }

  /** One preview's WAV bytes, or null once it has been pruned or saved. */
  async voiceDesignPreviewWav(previewId: string): Promise<Buffer | null> {
    const meta = await this.readVoiceDesignPreview(previewId);
    if (meta === null) return null;
    return readFile(join(voiceDesignDir(this.config.paths), `${previewId}.wav`));
  }

  /**
   * Turn a preview into a saved voice.
   *
   * The voice that lands is an ordinary *clone*: its reference clip is the
   * designed sample and the transcript is the words it read. That is the whole
   * point of designing into audio rather than storing a description — the voice
   * needs nothing from the design model afterwards, so any family that reads a
   * reference clip can speak it, it exports and imports like any other voice,
   * and it can be a conversion target. `model_id` stays null for the same
   * reason: the design checkpoint is not what will read it.
   */
  async createDesignedVoice(save: VoiceDesignSave): Promise<Voice> {
    const meta = await this.readVoiceDesignPreview(save.preview_id);
    if (meta === null) {
      throw new ModelError(
        "That design preview is gone (it only lives for a couple of hours). Design the voice again.",
      );
    }
    const path = join(voiceDesignDir(this.config.paths), `${save.preview_id}.wav`);
    const clip = dsp.readWav(path);
    const notes =
      save.notes?.trim() || `Designed from a description · ${meta.summary} (${meta.model_name})`;
    const voice = this.createVoice(
      {
        name: save.name,
        kind: "clone",
        model_id: null,
        notes,
        source_sound_id: null,
        reference_text: meta.text,
        tidy: false,
        origin: "design",
      },
      clip,
    );
    await this.removeVoiceDesign(save.preview_id);
    return voice;
  }

  /** The recipe beside a preview, or null when the id names nothing (or names
   *  something that is not a preview id — the id becomes a path here, so the
   *  round trip through a UUID is the only thing standing between a request and
   *  an arbitrary file). */
  private async readVoiceDesignPreview(previewId: string): Promise<VoiceDesignPreview | null> {
    if (!PREVIEW_ID.test(previewId)) return null;
    const dir = voiceDesignDir(this.config.paths);
    try {
      const raw = await readFile(join(dir, `${previewId}.json`), "utf8");
      const meta = JSON.parse(raw) as VoiceDesignPreview;
      return meta.preview_id === previewId ? meta : null;
    } catch {
      return null;
    }
  }

  private async removeVoiceDesign(previewId: string): Promise<void> {
    const dir = voiceDesignDir(this.config.paths);
    await rm(join(dir, `${previewId}.wav`), { force: true }).catch(() => {});
    await rm(join(dir, `${previewId}.json`), { force: true }).catch(() => {});
  }

  /** A design the user listened to and walked away from is not a deliverable.
   *  Kept for `PREVIEW_TTL_H` so a slow decision still saves the take it heard. */
  private async pruneVoiceDesigns(): Promise<void> {
    const dir = voiceDesignDir(this.config.paths);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    const cutoff = Date.now() - PREVIEW_TTL_H * 3600_000;
    for (const name of names) {
      if (!name.endsWith(".wav") && !name.endsWith(".json")) continue;
      const path = join(dir, name);
      try {
        const info = await stat(path);
        if (info.mtimeMs < cutoff) await rm(path, { force: true });
      } catch {
        // A file another request is deleting is not an error here.
      }
    }
  }

  /** A library sound's audio, for a clip taken from the library rather than
   *  uploaded. */
  private sourceSoundAudio(soundId: string | null | undefined): {
    audio: dsp.Audio;
    sampleRate: number;
  } {
    if (!soundId) {
      throw new ModelError("A clone voice needs either an uploaded clip or a source_sound_id.");
    }
    const path = this.absolutePath(soundId);
    if (path === null) throw new ModelError(`Sound '${soundId}' not found.`);
    return dsp.readWav(path);
  }

  /** Refuse a clip that cannot make a voice, then tidy it if asked. */
  private prepareReferenceClip(
    clip: { audio: dsp.Audio; sampleRate: number },
    tidy: boolean,
  ): { audio: dsp.Audio; sampleRate: number } {
    reference.checkReference(clip.audio, clip.sampleRate);
    if (!tidy) return clip;
    const audio = reference.tidyReference(clip.audio, clip.sampleRate);
    // Trimming can only shorten it; recheck so a clip that was mostly silence
    // fails with the same message rather than saving a half-second voice.
    reference.checkReference(audio, clip.sampleRate);
    return { audio, sampleRate: clip.sampleRate };
  }

  /**
   * Add another clip to a clone voice.
   *
   * Several clips of the same speaker clone better than one — more phonemes,
   * more of their range — and it means a voice can be improved later without
   * being remade under a new id, which would orphan every script line cast to
   * it. The clips are joined into the one reference file the model reads.
   */
  addVoiceSample(
    voiceId: string,
    source: { audio: dsp.Audio; sampleRate: number } | { source_sound_id: string },
    tidy = false,
    referenceText?: string | null,
  ): Voice {
    const voice = this.db.getVoice(voiceId);
    if (voice === null) throw new ModelError(`Voice '${voiceId}' not found.`);
    if (voice.kind !== "clone") {
      throw new ModelError(
        `'${voice.name}' is a built-in voice — it has no clips, the model ships it.`,
      );
    }
    const existing = voice.samples ?? [];
    if (existing.length >= reference.MAX_SAMPLES) {
      throw new ModelError(
        `'${voice.name}' already has ${reference.MAX_SAMPLES} clips. Remove one before adding another.`,
      );
    }
    const clip = this.prepareReferenceClip(
      "source_sound_id" in source ? this.sourceSoundAudio(source.source_sound_id) : source,
      tidy,
    );
    const seconds = dsp.frameCount(clip.audio) / clip.sampleRate;
    const already = existing.reduce((n, s) => n + (s.duration_s ?? 0), 0);
    if (already + seconds > reference.MAX_COMBINED_S) {
      throw new ModelError(
        `With this clip '${voice.name}' would have ${Math.round(already + seconds)}s of reference ` +
          `audio. Keep it under ${reference.MAX_COMBINED_S}s — past that, models stop listening.`,
      );
    }

    const sampleId = randomUUID();
    const filename = `voice-${voiceId}-${sampleId.slice(0, 8)}.wav`;
    dsp.writeWav(join(this.config.paths.sounds, filename), clip.audio, clip.sampleRate);
    this.db.addVoiceSample({
      id: sampleId,
      voice_id: voiceId,
      filename,
      duration_s: seconds,
      // Preserve append order even when imports add several clips in one ms.
      created_at: new Date(Math.max(Date.now(),
        Date.parse(existing[existing.length - 1]!.created_at) + 1)).toISOString(),
      reference_text: referenceText,
    });
    this.rebuildVoiceReference(voiceId);
    return this.db.getVoice(voiceId)!;
  }

  /** Remove one clip. A clone keeps at least one — with none it is not a
   *  voice — so removing the last is refused rather than leaving a voice
   *  that fails at speak time. */
  async deleteVoiceSample(voiceId: string, sampleId: string): Promise<Voice | null> {
    const voice = this.db.getVoice(voiceId);
    if (voice === null) return null;
    const samples = voice.samples ?? [];
    if (!samples.some((s) => s.id === sampleId)) return null;
    if (samples.length <= 1) {
      throw new ModelError(
        `That is the only clip '${voice.name}' has. Add another first, or delete the voice.`,
      );
    }
    const filename = this.db.deleteVoiceSample(voiceId, sampleId);
    this.rebuildVoiceReference(voiceId);
    if (filename) {
      await rm(join(this.config.paths.sounds, filename), { force: true }).catch(() => {});
    }
    return this.db.getVoice(voiceId);
  }

  /**
   * Point a clone's `--voice-ref` at the right file after its clips changed:
   * the clip itself when there is one, otherwise a freshly joined file.
   *
   * The joined file gets a new name on every rebuild rather than being
   * overwritten. The app plays `reference_file` through a plain <audio>, and a
   * browser holding the old bytes under the same URL would keep playing a
   * reference the model no longer reads.
   */
  private rebuildVoiceReference(voiceId: string): void {
    const files = this.db.voiceSampleFilenames(voiceId);
    if (files.length === 0) return;
    const dir = this.config.paths.sounds;
    let target: string;
    if (files.length === 1) {
      target = files[0]!;
    } else {
      const joined = reference.combineReferences(files.map((f) => dsp.readWav(join(dir, f))));
      target = `voice-${voiceId}-joined-${randomUUID().slice(0, 8)}.wav`;
      dsp.writeWav(join(dir, target), joined.audio, joined.sampleRate);
    }
    const previous = this.db.setVoiceFilename(voiceId, target);
    // Only a joined file is ours to delete here — a sample's own file is
    // removed with its sample, and a previous single-clip reference is still
    // that clip.
    if (previous && previous !== target && !files.includes(previous)) {
      void rm(join(dir, previous), { force: true }).catch(() => {});
    }
  }

  /**
   * A voice as a portable file — see `voiceExportSchema`.
   *
   * The clips travel, the joined reference does not: import rebuilds it, so a
   * future change to how clips are joined applies to imported voices too.
   */
  exportVoice(voiceId: string): VoiceExport | null {
    const voice = this.db.getVoice(voiceId);
    if (voice === null) return null;
    const dir = this.config.paths.sounds;
    const samples = this.db.voiceSampleFilenames(voiceId).map((filename, i) => ({
      wav_base64: readFileSync(join(dir, filename)).toString("base64"),
      duration_s: voice.samples?.[i]?.duration_s ?? null,
      reference_text: voice.samples?.[i]?.reference_text ?? null,
    }));
    return {
      format: "audream-voice",
      version: 1,
      exported_at: now(),
      voice: {
        name: voice.name,
        kind: voice.kind,
        voice_id: voice.voice_id ?? null,
        model_id: voice.model_id ?? null,
        notes: voice.notes ?? null,
        purpose: voice.purpose ?? "speech",
      },
      samples,
    };
  }

  /**
   * Recreate a voice from an exported file, under a new id.
   *
   * A name already in the library gets " (2)", " (3)"… rather than replacing
   * the existing voice: an import is a copy, and two voices called "Narrator"
   * would make every voice picker ambiguous. A model this library does not
   * know (an export from a newer Audream, or a custom entry) is dropped
   * rather than failing the import — the clips still work with any model
   * that clones, and the voice can be pointed at one afterwards. A built-in
   * whose model is unknown has nothing left to speak with, so that one fails.
   */
  async importVoice(file: VoiceExport): Promise<Voice> {
    const names = new Set(this.db.listVoices().map((v) => v.name));
    let name = file.voice.name;
    for (let n = 2; names.has(name); n++) name = `${file.voice.name} (${n})`;

    let modelId = file.voice.model_id ?? null;
    if (modelId !== null) {
      try {
        this.models.get(modelId).describe();
      } catch {
        modelId = null;
      }
    }

    if (file.voice.kind === "builtin") {
      if (modelId === null) {
        throw new ModelError(
          `'${file.voice.name}' is a built-in voice of ${file.voice.model_id ?? "an unnamed model"}, ` +
            "which this Audream doesn't have.",
        );
      }
      return this.createVoice({
        name,
        kind: "builtin",
        voice_id: file.voice.voice_id ?? null,
        model_id: modelId,
        notes: file.voice.notes ?? null,
        origin: "builtin",
      });
    }

    if (file.samples.length === 0) {
      throw new ModelError("That file has no clips in it, so there is no voice to make.");
    }
    const clips = file.samples.map((sample, i) => {
      try {
        return dsp.decodeWav(Buffer.from(sample.wav_base64, "base64"));
      } catch {
        throw new ModelError(`Clip ${i + 1} in that file isn't a readable WAV.`);
      }
    });
    const voice = this.createVoice(
      { name, kind: "clone", model_id: modelId, notes: file.voice.notes ?? null,
        reference_text: file.samples[0]?.reference_text,
        purpose: file.voice.purpose ?? "speech",
        origin: "import" },
      clips[0],
    );
    try {
      for (let i = 1; i < clips.length; i++) {
        this.addVoiceSample(voice.id, clips[i]!, false, file.samples[i]?.reference_text);
      }
    } catch (err) {
      // All or nothing: a half-imported voice would look complete and sound
      // like a fraction of the speaker.
      await this.deleteVoice(voice.id);
      throw err;
    }
    return this.db.getVoice(voice.id)!;
  }

  updateVoice(voiceId: string, patch: VoicePatch): Voice | null {
    const voice = this.db.getVoice(voiceId);
    if (voice === null) return null;
    if (patch.samples) {
      const ids = new Set(voice.samples?.map((s) => s.id));
      if (patch.samples.some((s) => !ids.has(s.id))) {
        throw new ModelError("A transcript can only be changed for this voice's own clips.");
      }
    }
    return this.db.updateVoice(voiceId, patch);
  }

  /** Deletes the voice and its reference clip. The clip lives under the
   *  voice's own id (see createVoice), so nothing else references it. */
  async deleteVoice(voiceId: string): Promise<boolean> {
    const files = new Set(this.db.voiceSampleFilenames(voiceId));
    const reference = this.db.voiceFilename(voiceId);
    if (reference) files.add(reference);
    if (!this.db.deleteVoice(voiceId)) return false;
    for (const filename of files) {
      await rm(join(this.config.paths.sounds, filename), { force: true }).catch(() => {});
    }
    return true;
  }

  /** Absolute path to a clone voice's reference clip, for `--voice-ref`. */
  private voiceRefPath(voiceId: string): string | null {
    const filename = this.db.voiceFilename(voiceId);
    return filename === null ? null : resolve(this.config.paths.sounds, filename);
  }

  /* ------------------------------------------------------------------- speak */

  submitSpeak(request: SpeakRequest): Job {
    // Every model the read touches, checked before queueing: throws
    // ModelError on an unknown id or one that cannot speak.
    for (const id of new Set([request.model, ...request.lines.map((l) => l.model ?? request.model)])) {
      const info = this.models.get(id).describe();
      if (info.task !== "tts") {
        throw new ModelError(`${info.name} is not a text-to-speech model.`);
      }
    }
    for (const line of request.lines) {
      this.resolveVoice(line.voice_id ?? null, this.models.get(line.model ?? request.model).describe().family);
    }

    // Same session handling as generate, for the same reason: a read started
    // from the composer is part of a thread, and the session has to exist by
    // the time the job is queued so the sidebar shows it immediately rather
    // than once the audio lands.
    const hadSession = request.session_id ? this.db.getSession(request.session_id) !== null : false;
    const sessionId = this.ensureSession({
      session_id: request.session_id,
      project_id: request.project_id,
      title: request.name || request.lines[0]?.text || "Spoken",
    });
    const req: SpeakRequest = { ...request, session_id: sessionId };

    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      try {
        return await this.runSpeak(handle, req, sessionId);
      } catch (exc) {
        if (this.db.deleteIfEmpty(sessionId)) {
          log.info(`pruned empty session ${sessionId}`);
        }
        throw exc;
      }
    };
    try {
      return this.jobs.submit("speak", { ...req }, runner);
    } catch (exc) {
      if (!hadSession && this.db.deleteIfEmpty(sessionId)) {
        log.info(`pruned empty session ${sessionId}`);
      }
      throw exc;
    }
  }

  /**
   * Synthesise a script, one line per audio.cpp invocation, concatenated.
   *
   * Per-line rather than one call with the whole script because that is what
   * makes multi-speaker work at all: each line can carry a different voice,
   * including voices belonging to different families. The cost is one process
   * start per turn, which is the same trade the rest of this adapter already
   * makes.
   */
  private async runSpeak(
    handle: JobHandle,
    req: SpeakRequest,
    sessionId: string | null,
  ): Promise<Record<string, unknown>> {
    const model = this.models.get(req.model);
    const info = model.describe();
    if (info.task !== "tts") {
      throw new ModelError(`${info.name} is not a text-to-speech model.`);
    }

    // Resolve every voice before synthesising anything: failing on line 40 of
    // a 60-line script after five minutes of work, because one voice id was
    // stale, is the worst possible time to find out.
    const resolved = req.lines.map((line) => {
      const family = this.models.get(line.model ?? req.model).describe().family;
      return { line, ...this.resolveVoice(line.voice_id ?? null, family,
        withRequirements(family, req.request_options)) };
    });

    const clips: { audio: dsp.Audio; sampleRate: number }[] = [];
    const n = resolved.length;
    for (let i = 0; i < n; i++) {
      handle.checkCancelled();
      const { line, refPath, builtinId, requestOptions } = resolved[i]!;
      const base = 0.2 + (i / n) * 0.7;
      const span = 0.7 / n;
      const label = n > 1 ? `Line ${i + 1}/${n}` : "Speaking";

      // A line can name its own model — a dialogue whose voices were made on
      // different families. Loading is per line so a swap happens only when
      // the model actually changes between turns.
      const lineModelId = line.model ?? req.model;
      const lineModel = this.models.get(lineModelId);
      const lineInfo = lineModel.describe();
      if (!lineModel.loaded) {
        handle.phase("loading", `Loading ${lineInfo.name}`);
        await this.models.load(lineModelId, (f, m) =>
          handle.progress(i === 0 ? f * 0.2 : base, m, "loading"),
        );
      }
      this.models.touch();
      handle.phase("generating", label);

      clips.push(
        await lineModel.speak(line.text, {
          voiceRefPath: refPath,
          voiceId: builtinId,
          // One delivery for the whole read: `speak` is the one-off path with
          // no story behind it, so there is nothing per-line to merge.
          requestOptions,
          // One seed for the whole read, not one per line: varying it between
          // turns makes the same character drift audibly mid-conversation.
          seed: req.seed ?? null,
          steps: req.steps ?? null,
          cfg: req.cfg ?? null,
          loadOptions: req.load_options,
          progress: reporter(handle, base, span, label),
        }),
      );
    }

    handle.checkCancelled();
    handle.progress(0.93, "Joining lines", "encoding");

    const sampleRate = clips[0]!.sampleRate;
    // Lines can come from different families at different rates; the join has
    // to happen at one rate, and the first line's is as good a choice as any.
    const parts = clips.map((c) =>
      c.sampleRate === sampleRate ? c.audio : dsp.resampleAudio(c.audio, c.sampleRate, sampleRate),
    );
    const joined = dsp.concatAudio(parts, sampleRate, req.gap_s);

    const soundId = randomUUID();
    const path = join(this.config.paths.sounds, `${soundId}.wav`);
    const settings = this.config.settings;
    const { sizeBytes, durationS, peaks, channels } = dsp.processAndWrite(
      joined,
      sampleRate,
      path,
      // Never trim: the gaps between turns are deliberate, and leading silence
      // is part of a performance's timing.
      { trim: false, normalizeLufs: settings.normalize_lufs },
    );

    // The script itself is the prompt — it's what you'd search the library for.
    const script = req.lines
      .map((l) => (l.speaker ? `${l.speaker}: ${l.text}` : l.text))
      .join("\n");
    const origin = req.origin ?? null;

    // One avatar can only stand for one reader: a read where every line used
    // the same saved voice gets that voice stamped on it, a mixed dialogue
    // (or a model-default read) gets nothing.
    const lineVoices = new Set(req.lines.map((l) => l.voice_id ?? null));
    const soleVoice = lineVoices.size === 1 ? savedVoiceId([...lineVoices][0]!) : null;

    const sound: Sound = {
      id: soundId,
      created_at: now(),
      model: req.model,
      prompt: script.slice(0, 2000),
      negative_prompt: null,
      duration_s: round3(durationS),
      seed: req.seed ?? null,
      steps: info.supports.steps ? req.steps ?? null : null,
      cfg: info.supports.cfg ? req.cfg ?? null : null,
      sample_rate: sampleRate,
      channels,
      file: `/files/${soundId}.wav`,
      peaks,
      favorite: false,
      tags: req.tags,
      name: req.name || defaultName(req.lines[0]!.text),
      size_bytes: sizeBytes,
      session_id: sessionId,
      project_id: req.project_id ?? null,
      source: origin?.source ?? "api",
      client: originLabel(origin),
      voice_id: soleVoice,
    };
    this.db.insertSound(sound, `${soundId}.wav`);

    this.models.touch();
    return { sounds: [soundId] };
  }

  /* ------------------------------------------------------------ speak stream */

  /**
   * Speak one line, yielding 16-bit PCM as the model produces it.
   *
   * Not a job: it holds the GPU for as long as the caller is listening and
   * gives it back when the stream ends or `signal` fires (the client hung up).
   * Throws before yielding anything if the model can't stream or the GPU is
   * taken, so the route can still answer with a normal status code.
   *
   * The first item is always `start` (rate and channels are only known once
   * the first chunk is decoded), then `audio` chunks, then `done`.
   */
  async *speakStream(
    req: SpeakStreamRequest,
    signal: AbortSignal,
  ): AsyncGenerator<SpeakStreamEvent> {
    const model = this.models.get(req.model);
    const info = model.describe();
    if (info.task !== "tts") throw new ModelError(`${info.name} is not a text-to-speech model.`);
    if (typeof model.speakStream !== "function") {
      throw new StreamUnsupported(`${info.name} can't stream. Use /api/speak instead.`);
    }
    // Same voice resolution as /api/speak, so a Fish clone gets its clips'
    // reference transcripts (and fails early, before the GPU, without them).
    const { refPath, builtinId, requestOptions } = this.resolveVoice(
      req.voice_id ?? null,
      info.family,
      withRequirements(info.family, req.request_options),
    );

    const release = this.jobs.acquireExclusive();
    const startedAt = Date.now();
    const kept: dsp.Audio[] = [];
    let sampleRate = 0;
    let channels = 0;
    let frames = 0;
    let firstAudioMs: number | null = null;
    let upstreamTtft: number | null = null;
    try {
      if (!model.loaded) await this.models.load(req.model, () => {});
      this.models.touch();
      const chunks = model.speakStream(req.text, {
        voiceRefPath: refPath,
        voiceId: builtinId,
        seed: req.seed ?? null,
        steps: req.steps ?? null,
        cfg: req.cfg ?? null,
        requestOptions,
        signal,
      });
      for await (const chunk of chunks) {
        if (signal.aborted) throw new CancelledJob();
        if (chunk.kind === "done") {
          upstreamTtft = chunk.ttftMs;
          continue;
        }
        if (sampleRate === 0) {
          sampleRate = chunk.sampleRate;
          channels = chunk.audio.length;
          firstAudioMs = Date.now() - startedAt;
          yield { kind: "start", sampleRate, channels };
        }
        // One stream, one format: a family that changed rate or layout mid-read
        // would play back garbled, so say so rather than send it.
        if (chunk.sampleRate !== sampleRate || chunk.audio.length !== channels) {
          throw new ModelError("The model changed audio format mid-stream.");
        }
        const n = dsp.frameCount(chunk.audio);
        frames += n;
        if (req.save) kept.push(chunk.audio);
        yield { kind: "audio", pcm: toPcm16(chunk.audio), frames: n };
      }
      if (sampleRate === 0) throw new ModelError(`${info.name} streamed no audio.`);

      let soundId: string | null = null;
      if (req.save) {
        const sound = this.writeSound(dsp.concatAudio(kept, sampleRate, 0), sampleRate, {
          model: req.model,
          prompt: req.text.slice(0, 2000),
          name: req.name || defaultName(req.text),
          seed: req.seed ?? null,
          steps: info.supports.steps ? req.steps ?? null : null,
          cfg: info.supports.cfg ? req.cfg ?? null : null,
          projectId: req.project_id ?? null,
          voiceId: savedVoiceId(req.voice_id),
          trim: false,
          // What was heard is what's kept: normalising afterwards would make
          // the saved file louder or quieter than the stream that played.
          normalize: false,
        });
        if (req.tags.length) this.db.updateSound(sound.id, { tags: req.tags });
        soundId = sound.id;
      }
      this.models.touch();
      yield {
        kind: "done",
        durationS: round3(frames / sampleRate),
        // Ours includes the model load and the trip through audio.cpp, which
        // is what a caller actually waits; upstream's starts once it's loaded.
        ttftMs: firstAudioMs,
        modelTtftMs: upstreamTtft,
        soundId,
      };
    } finally {
      release();
    }
  }

  /* ----------------------------------------------------------------- convert */

  submitConvert(request: ConvertRequest): Job {
    const source = this.db.getSound(request.source_sound_id);
    if (source === null) {
      throw new ModelError(`Sound '${request.source_sound_id}' not found.`);
    }
    const voice = this.db.getVoice(request.voice_id);
    if (voice === null) throw new ModelError(`Voice '${request.voice_id}' not found.`);
    if (voice.kind !== "clone") {
      throw new ModelError(
        `'${voice.name}' is a built-in voice. Voice conversion needs a cloned voice with a reference clip to match against.`,
      );
    }
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> =>
      this.runConvert(handle, request, source);
    return this.jobs.submit("convert", { ...request }, runner);
  }

  /**
   * Sing the request's lyrics on the melody in the source sound.
   *
   * The melody comes off the source's own score — the same SheetSage2
   * transcription the score panel shows — the words are what the page typed,
   * and the timbre is the chosen voice's reference clip. The runtime wants all
   * of that as its upstream metadata JSON; `audio/sing.ts` builds it.
   */
  private async runSing(
    handle: JobHandle,
    req: ConvertRequest,
    source: Sound,
    info: ModelInfo,
  ): Promise<Record<string, unknown>> {
    const lyrics = (req.lyrics ?? "").trim();
    if (!lyrics) {
      throw new ModelError("这个模型要唱你写的词——先把歌词填上。");
    }
    const words = await singTokens(lyrics);
    if (!words.tokens.length) {
      throw new ModelError(
        "歌词要用中文或英文写：这个模型的音素是拼音和 CMU 音标，其它字符没有对应的声音。",
      );
    }
    if (words.unknown.length) {
      const shown = words.unknown.slice(0, 6).join("、");
      throw new ModelError(
        `这些英文词查不到发音：${shown}。换成常见拼写，或者用中文写这一句。`,
      );
    }

    if (!this.models.get(req.model).loaded) {
      handle.phase("loading", `Loading ${info.name}`);
      await this.models.load(req.model, (f, m) => handle.progress(f * 0.2, m, "loading"));
    }
    this.models.touch();

    const sourcePath = this.absolutePath(source.id);
    if (sourcePath === null) throw new ModelError(`Source sound '${source.id}' has no file on disk.`);
    const refPath = this.voiceRefPath(req.voice_id);
    if (refPath === null) throw new ModelError(`Voice '${req.voice_id}' has no reference clip.`);

    const startS = req.source_start_s ?? null;
    const endS = req.source_end_s ?? null;
    const sliced = startS !== null || endS !== null;
    const { audio: sourceAudio, sampleRate: sourceRate } = dsp.readWav(sourcePath);
    let working = sourceAudio;
    if (sliced) {
      const from = Math.max(0, Math.round((startS ?? 0) * sourceRate));
      const to = Math.min(
        dsp.frameCount(sourceAudio),
        Math.round((endS ?? source.duration_s) * sourceRate),
      );
      if (to - from < sourceRate * 0.5) {
        throw new ModelError("那段太短了，至少给半秒的旋律。");
      }
      working = sourceAudio.map((ch) => ch.slice(from, to));
    }

    const tmp = await mkdtemp(join(tmpdir(), "audream-sing-"));
    try {
      const melodyPath = join(tmp, "melody.wav");
      dsp.writeWav(melodyPath, working, sourceRate);
      handle.phase("reading", "读旋律");
      // The family takes the weights path, resolved the same way the score
      // panel's transcription does.
      const score = await transcribeScore(melodyPath, {
        model: transcriberPath(this.config.paths.models),
        progress: reporter(handle, 0.2, 0.5, "读旋律"),
      });
      const notes = parseAbcNotes(score).filter((note) => note.midi > 0);
      if (notes.length < 2) {
        throw new ModelError(
          "那一段里没读到旋律——换一段有人声或乐器的，或者把选区拉长。",
        );
      }
      handle.checkCancelled();

      const aligned = alignSyllables(words.tokens, notes);
      const referenceSeconds = this.referenceSeconds(req.voice_id);
      // The reference clip's own words are a hint, not the song: a word the
      // dictionary cannot sing is left out instead of failing the run.
      const referenceWords = await singTokens(req.reference_text ?? "");
      const metadata = buildSingMetadata({
        tokens: aligned.tokens,
        notes: aligned.notes,
        lyrics,
        referenceSeconds,
        referenceTokens: referenceWords.tokens,
        language: words.language,
        referenceLanguage: referenceWords.tokens.length ? referenceWords.language : words.language,
      });
      const targetPath = join(tmp, "target.json");
      const referencePath = join(tmp, "reference.json");
      await writeFile(targetPath, metadata.target, "utf8");
      await writeFile(referencePath, metadata.reference, "utf8");

      handle.phase("generating", "唱");
      const sung = await (
        this.models.get(req.model) as AudioCppModel & {
          sing: (
            ref: string,
            meta: { targetPath: string; referencePath: string },
            options: Record<string, unknown>,
          ) => Promise<{ audio: Float32Array[]; sampleRate: number }>;
        }
      ).sing(refPath, { targetPath, referencePath }, {
        seed: req.seed ?? null,
        requestOptions: Object.fromEntries(
          Object.entries(req.request_options ?? {}).map(([k, v]) => [k, String(v)]),
        ),
        progress: reporter(handle, 0.5, 0.92, "唱"),
      });
      handle.checkCancelled();
      return await this.writeDerivedSound(handle, req, source, sung, { sliced, startS, endS });
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** How long a voice's reference clip is, for stretching its metadata. */
  private referenceSeconds(voiceId: string): number {
    const path = this.voiceRefPath(voiceId);
    if (path === null) return 3;
    try {
      const { audio, sampleRate } = dsp.readWav(path);
      return dsp.frameCount(audio) / sampleRate;
    } catch {
      return 3;
    }
  }

  private async runConvert(
    handle: JobHandle,
    req: ConvertRequest,
    source: Sound,
  ): Promise<Record<string, unknown>> {
    const model = this.models.get(req.model);
    const info = model.describe();
    if (info.task !== "vc") {
      throw new ModelError(`${info.name} is not a voice-conversion model.`);
    }
    // SoulX SVS sings written words on a melody it is given: the source is
    // read as a score rather than re-voiced, so it takes its own path.
    if (info.sings_from_score) return await this.runSing(handle, req, source, info);

    if (!model.loaded) {
      handle.phase("loading", `Loading ${info.name}`);
      await this.models.load(req.model, (f, m) => handle.progress(f * 0.3, m, "loading"));
    }
    this.models.touch();

    const sourcePath = this.absolutePath(source.id);
    if (sourcePath === null) throw new ModelError(`Source sound '${source.id}' has no file on disk.`);
    const refPath = this.voiceRefPath(req.voice_id);
    if (refPath === null) throw new ModelError(`Voice '${req.voice_id}' has no reference clip.`);

    // Same rate-matching rule the separation path needs — these loaders are
    // trained at one rate and reject anything else rather than resampling.
    let inputPath = sourcePath;
    let tmpDir: string | null = null;
    const { audio: sourceAudio, sampleRate: sourceRate } = dsp.readWav(sourcePath);

    // A segment is cut here, at the source's own rate, so what the engine gets
    // is exactly the stretch the page drew — resampling first and cutting
    // second would drift by a few samples at the edges.
    const startS = req.source_start_s ?? null;
    const endS = req.source_end_s ?? null;
    const sliced = startS !== null || endS !== null;
    let working = sourceAudio;
    if (sliced) {
      const from = Math.max(0, Math.round((startS ?? 0) * sourceRate));
      const to = Math.min(
        dsp.frameCount(sourceAudio),
        Math.round((endS ?? source.duration_s) * sourceRate),
      );
      if (to - from < sourceRate * 0.5) {
        throw new ModelError("That stretch is under half a second — pick a longer one.");
      }
      working = sourceAudio.map((ch) => ch.slice(from, to));
    }

    if (sliced || sourceRate !== info.sample_rate) {
      tmpDir = await mkdtemp(join(tmpdir(), "audream-vc-resample-"));
      inputPath = join(tmpDir, "input.wav");
      dsp.writeWav(
        inputPath,
        sourceRate === info.sample_rate
          ? working
          : dsp.resampleAudio(working, sourceRate, info.sample_rate),
        info.sample_rate,
      );
    }

    handle.checkCancelled();
    handle.phase("generating", "Converting voice");
    // Which conversion mode: the page's choice when the model offers more than
    // one, otherwise the model's own. Resolved from the spec rather than
    // passed through as a raw task string, so a page cannot ask for a mode the
    // model never declared.
    const cliTask =
      (info.convert_modes ?? []).find((mode) => mode.id === req.pitch_mode)?.task ?? null;
    let converted;
    try {
      converted = await model.convert(inputPath, refPath, {
        seed: req.seed ?? null,
        cliTask,
        // What a melody-rewriting model should sing, and the transcript its
        // reference clip carries. Null for every model that only re-voices.
        lyrics: req.lyrics ?? null,
        referenceText: req.reference_text ?? null,
        requestOptions: Object.fromEntries(
          Object.entries(req.request_options ?? {}).map(([k, v]) => [k, String(v)]),
        ),
        progress: reporter(handle, 0.3, 0.62, "Converting voice"),
      });
    } finally {
      if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }

    handle.checkCancelled();
    return await this.writeDerivedSound(handle, req, source, converted, { sliced, startS, endS });
  }

  /** Write a model's audio as a library take, filed where its source was. */
  private async writeDerivedSound(
    handle: JobHandle,
    req: ConvertRequest,
    source: Sound,
    converted: { audio: Float32Array[]; sampleRate: number },
    span: { sliced: boolean; startS: number | null; endS: number | null },
  ): Promise<Record<string, unknown>> {
    const { sliced, startS, endS } = span;
    handle.progress(0.95, "Writing audio", "encoding");

    const voice = this.db.getVoice(req.voice_id);
    const soundId = randomUUID();
    const path = join(this.config.paths.sounds, `${soundId}.wav`);
    const settings = this.config.settings;
    const { sizeBytes, durationS, peaks, channels } = dsp.processAndWrite(
      converted.audio,
      converted.sampleRate,
      path,
      { trim: false, normalizeLufs: settings.normalize_lufs },
    );

    const origin = req.origin ?? null;
    const sound: Sound = {
      id: soundId,
      created_at: now(),
      model: req.model,
      prompt: source.prompt,
      negative_prompt: null,
      duration_s: round3(durationS),
      seed: req.seed ?? null,
      steps: null,
      cfg: null,
      sample_rate: converted.sampleRate,
      channels,
      file: `/files/${soundId}.wav`,
      peaks,
      favorite: false,
      tags: source.tags,
      name: sliced
        ? `${source.name} ${(startS ?? 0).toFixed(1)}–${(endS ?? source.duration_s).toFixed(1)}s (${voice?.name ?? "converted"})`
        : `${source.name} (${voice?.name ?? "converted"})`,
      size_bytes: sizeBytes,
      session_id: req.session_id ?? source.session_id,
      // The page may say where the result goes; failing that, it stays with
      // the take it was converted from rather than dropping out of the
      // project it was filed under.
      project_id: req.project_id ?? source.project_id ?? null,
      source: origin?.source ?? source.source,
      client: originLabel(origin) ?? source.client,
      parent_id: source.id,
      voice_id: req.voice_id,
      // Filed where the material came from, not where the conversion model
      // lives: re-voicing a song produces music, re-voicing a read produces a
      // read. Either way the result used to be shelved as Speech, because
      // every conversion model is in that category.
      category: await this.sourceShelf(source),
    };
    this.db.insertSound(sound, `${soundId}.wav`);

    this.models.touch();
    return { sounds: [soundId] };
  }


  /** Filesystem path — MCP clients need this, HTTP clients need `file`. */
  absolutePath(soundId: string): string | null {
    const filename = this.db.getFilename(soundId);
    if (filename === null) return null;
    // Every writer stores a bare name (`<uuid>.wav`), so a row holding a path
    // is a bug or a hand-edited database. This path is handed to
    // explorer.exe and to MCP agents, so refuse to resolve outside the sounds
    // folder rather than trusting the column.
    if (filename !== basename(filename) || isAbsolute(filename) || isUncPath(filename)) {
      return null;
    }
    const full = resolve(this.config.paths.sounds, filename);
    return isWithin(full, this.config.paths.sounds) ? full : null;
  }

  /* -------------------------------------------------------------- settings */

  getSettings(): PublicSettings {
    return this.config.settings.public(this.config.paths);
  }

  async updateSettings(patch: Partial<SettingsData>): Promise<PublicSettings> {
    // A model folder on a network share is refused before it is written: the
    // next stat of it would open an SMB session and offer the user's
    // credentials to that host. Checked here rather than only in the schema
    // because every path in the settings object is resolved from a string.
    const shared = [
      patch.audiocpp_models_dir,
      ...Object.values(patch.local_model_dirs ?? {}),
    ].filter((dir): dir is string => typeof dir === "string" && dir.trim() !== "");
    if (shared.some((dir) => isUncPath(dir))) {
      throw new ModelError("Model folders have to be on this machine, not a network share.");
    }
    // Read before the patch lands: once the config has taken it, the folder we
    // would be migrating *from* is gone.
    const previousSounds = "sounds_dir" in patch ? this.config.paths.sounds : null;
    if (previousSounds !== null) this.assertSoundsDirUsable(patch.sounds_dir ?? null);
    this.config.updateSettings(patch);
    if (previousSounds !== null && previousSounds !== this.config.paths.sounds) {
      await this.moveSounds(previousSounds, this.config.paths.sounds);
    }
    if (("setup" in patch || "setup_include_local" in patch) && !this.capabilities.local_models) {
      // The simple setup hides local models and refuses to load or unload
      // them, so one left resident would hold VRAM nobody can free from here.
      await this.unloadResidentLocal();
    }
    if ("hf_token" in patch) this.models.setHfToken(this.config.settings.effectiveHfToken());
    if ("weights_source" in patch) {
      this.models.setDownloadSource(this.config.settings.weights_source);
    }
    if ("model_variants" in patch) {
      this.models.setVariantSelection(this.config.settings.model_variants);
      this.models.setModelMixes(this.config.settings.model_mixes);
    }
    if ("local_model_dirs" in patch) {
      await this.models.setLocalLinks(this.config.settings.local_model_dirs);
      // A connected model that is not in the registry would not show up in the
      // app at all — the list is the curated catalog, not the disk. Enabling
      // the ones just connected is what makes "连接" mean "现在能用了".
      const enabled = new Set(this.config.settings.enabled_audiocpp_models);
      const added = Object.keys(this.config.settings.local_model_dirs).filter((id) => !enabled.has(id));
      if (added.length > 0) {
        this.config.updateSettings({
          enabled_audiocpp_models: [...this.config.settings.enabled_audiocpp_models, ...added],
        });
        await this.models.setAudiocppEnabled(this.config.settings.enabled_audiocpp_models);
      }
      await this.adoptDownloadedModels();
    }
    if ("otel_endpoint" in patch) this.telemetry.otel.reconfigure();
    if ("enabled_audiocpp_models" in patch) {
      await this.models.setAudiocppEnabled(this.config.settings.enabled_audiocpp_models);
    }
    if ("audiocpp_mode" in patch || "audiocpp_models_dir" in patch) {
      // Where the weights live just moved, so every cached model's idea of
      // whether it is downloaded is stale.
      this.models.setAudiocppRoot(
        this.config.settings.effectiveAudiocppModelsDir(this.config.paths),
      );
      // A different folder holds a different set of weights — including, for
      // someone pointing at their own audio.cpp, models this install has never
      // downloaded but can run today.
      await this.adoptDownloadedModels();
    }
    if ("llm_mode" in patch || "llm_model" in patch) {
      // Stop the managed process rather than let the next enhance() call keep
      // talking to whatever model it already had loaded.
      this.llm.reconfigure();
    }
    if (Object.keys(patch).some((k) => k.startsWith("image_"))) {
      // Same reason: the engine may be holding the checkpoint that just
      // stopped being the one we'd use.
      await this.image.onSettingsChanged();
    }
    return this.getSettings();
  }

  private async unloadResidentLocal(): Promise<void> {
    const resident = this.models.resident;
    if (resident === null) return;
    const info = await this.models.get(resident).status();
    if (info.provider === "local") await this.models.unload(resident);
  }

  /**
   * Refuse a sounds-folder change we already know will not work.
   *
   * Checked before the patch is written rather than after, because
   * `Config.rebuildPaths` creates the directory as a side effect of applying
   * it: a path that cannot be created would otherwise throw with the new value
   * already persisted, leaving the next start pointed at a folder that isn't
   * there.
   */
  private assertSoundsDirUsable(target: string | null): void {
    if (this.jobs.hasActive()) {
      throw new ModelError(
        "Something is still generating. Let it finish or cancel it, then change the sounds folder.",
      );
    }
    const from = this.config.paths.sounds;
    const to = target?.trim() ? resolve(target.trim()) : this.config.paths.defaultSounds;
    // A network share is refused outright on Windows: resolving a UNC path
    // makes the OS contact that host (and offer it this user's credentials),
    // which no settings field should be able to trigger on its own.
    if (isUncPath(target?.trim() ?? "")) {
      throw new ModelError("The sounds folder has to be on this machine, not a network share.");
    }
    // Nested folders can't be moved into one another: the move would walk
    // into its own destination, and either folder is then a subtree of the
    // other's library.
    if (!samePath(from, to) && (isWithin(to, from) || isWithin(from, to))) {
      throw new ModelError(
        `The new sounds folder can't be inside the current one (${from}), or contain it.`,
      );
    }
    if (!target?.trim()) return;
    try {
      mkdirSync(resolve(target.trim()), { recursive: true });
    } catch (err) {
      throw new ModelError(
        `Could not use that sounds folder: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Carry the existing library across when the sounds folder changes.
   *
   * Not optional politeness: the database stores bare filenames and every
   * lookup joins them onto whatever `paths.sounds` currently is, so a change
   * without a move would leave every sound in the library pointing at a file
   * that is no longer where it is looked for. `rename` first for the common
   * same-disk case, falling back to copy-then-delete because the whole point
   * of the setting is pointing at a *different* drive.
   *
   * Only the files the database names are moved — not everything in the
   * folder. The old folder may be shared with another profile, or be a folder
   * the user already kept other things in, and none of that is ours to carry
   * off. A file that already exists at the destination is left where it is,
   * both copies intact, rather than overwritten: it may be someone's.
   *
   * Best-effort per file: one unreadable file should not strand the rest of
   * the library in the old folder, so failures are logged and the move goes on.
   */
  private async moveSounds(from: string, to: string): Promise<void> {
    let moved = 0;
    let failed = 0;
    let clashed = 0;
    for (const name of this.db.soundsDirFilenames()) {
      // Rows hold bare names; one that somehow holds a path must not steer a
      // move outside the two folders.
      if (!name || name !== basename(name) || name === "." || name === "..") {
        log.warning(`not moving library entry with unexpected filename ${JSON.stringify(name)}`);
        failed += 1;
        continue;
      }
      const src = join(from, name);
      const dst = join(to, name);
      if (!existsSync(src)) continue; // already gone; nothing to carry
      if (existsSync(dst)) {
        clashed += 1;
        log.warning(`${dst} already exists; left ${src} in place rather than overwrite it`);
        continue;
      }
      try {
        await rename(src, dst);
        moved += 1;
      } catch {
        try {
          // COPYFILE_EXCL: never clobber a file that appeared since the check.
          await copyFile(src, dst, fsConstants.COPYFILE_EXCL);
          await unlink(src).catch(() => {});
          moved += 1;
        } catch (err) {
          failed += 1;
          log.warning(`could not move ${name} to ${to}: ${String(err)}`);
        }
      }
    }
    log.info(
      `sounds folder ${from} -> ${to} (${moved} moved, ${clashed} already there, ${failed} failed)`,
    );
    if (failed > 0 || clashed > 0) {
      const parts: string[] = [];
      if (failed > 0) parts.push(`${failed} file(s) could not be moved`);
      if (clashed > 0) parts.push(`${clashed} file(s) already had a same-named file there`);
      throw new ModelError(
        `The sounds folder is now ${to}, but ${parts.join(" and ")} — those were left in ${from}. ` +
          "Sort them out by hand — the library expects them by name in the new folder.",
      );
    }
  }

  /* -------------------------------------------------------------- profiles */

  /** Every profile, and which one this server is currently running as. */
  listProfiles(): { active: string; profiles: ProfileInfo[] } {
    const registry = this.config.registry();
    return {
      active: registry.active,
      profiles: registry.profiles.map((p) => toInfo(this.config.base, p, registry.active)),
    };
  }

  /**
   * Create an empty profile. Does not switch to it — creating and opening are
   * separate decisions, and a "New profile" that yanked you out of the work
   * you were doing would be the wrong default for both of them.
   */
  createProfile(name: string): ProfileInfo {
    const trimmed = name.trim();
    if (!trimmed) throw new ModelError("A profile needs a name.");
    const registry = this.config.registry();
    const record = {
      id: uniqueId(trimmed, registry.profiles.map((p) => p.id)),
      name: trimmed,
      created_at: now(),
    };
    // The directory is made now rather than on first switch, so the profile
    // has a real `data_dir` to show in the UI and the failure (a read-only
    // disk, a bad --data-dir) surfaces here rather than mid-switch.
    mkdirSync(profileRoot(this.config.base, record.id), { recursive: true });
    writeRegistry(this.config.base, {
      ...registry,
      profiles: [...registry.profiles, record],
    });
    log.info(`created profile ${record.id} (${record.name})`);
    return toInfo(this.config.base, record, registry.active);
  }

  /** Rename a profile. The id — and so the directory on disk — is fixed at
   *  creation: renaming a directory out from under an open database is not
   *  worth the convenience of a tidy path. */
  renameProfile(id: string, name: string): ProfileInfo | null {
    const trimmed = name.trim();
    if (!trimmed) throw new ModelError("A profile needs a name.");
    const registry = this.config.registry();
    const record = registry.profiles.find((p) => p.id === id);
    if (!record) return null;
    const renamed = { ...record, name: trimmed };
    writeRegistry(this.config.base, {
      ...registry,
      profiles: registry.profiles.map((p) => (p.id === id ? renamed : p)),
    });
    return toInfo(this.config.base, renamed, registry.active);
  }

  /**
   * Forget a profile, and optionally delete its library.
   *
   * `deleteData` is off by default and the caller has to ask for it: the
   * directory holds generated audio that exists nowhere else, and "remove this
   * from the list" is a much smaller thing to want than "delete the sounds".
   */
  async deleteProfile(id: string, deleteData = false): Promise<boolean> {
    if (id === DEFAULT_PROFILE_ID) {
      throw new ModelError("The default profile cannot be deleted — it is the data directory itself.");
    }
    if (id === this.config.profile) {
      throw new ModelError("Switch to another profile before deleting this one.");
    }
    const registry = this.config.registry();
    if (!registry.profiles.some((p) => p.id === id)) return false;
    writeRegistry(this.config.base, {
      ...registry,
      profiles: registry.profiles.filter((p) => p.id !== id),
    });
    if (deleteData) {
      await rm(profileRoot(this.config.base, id), { recursive: true, force: true });
    }
    log.info(`deleted profile ${id}${deleteData ? " and its data" : ""}`);
    return true;
  }

  /**
   * Open another profile's library, in place, without restarting the server.
   *
   * The pieces that are per-profile are reconciled here; the ones that are not
   * — the loaded model in VRAM, the downloaded weights, the runtime binaries —
   * are deliberately left alone, which is what makes a switch take a moment
   * rather than a re-download. See `profiles.ts`.
   *
   * Refused while work is in flight. A generation writes its WAV into
   * `paths.sounds` and its row into the database at the end; moving both out
   * from under it mid-job would file the result in the wrong library or lose
   * it outright.
   */
  async switchProfile(id: string): Promise<{ active: string; profiles: ProfileInfo[] }> {
    if (id === this.config.profile) return this.listProfiles();
    if (!this.config.registry().profiles.some((p) => p.id === id)) {
      throw new ModelError(`No profile called "${id}".`);
    }
    if (this.jobs.hasActive()) {
      throw new ModelError(
        "Something is still generating. Let it finish or cancel it, then switch profile.",
      );
    }

    const previous = this.config.profile;
    this.db.close();
    this.config.useProfile(id);
    this.db = openDatabase(this.config.paths.db, false);
    this.telemetry.useDatabase(this.db);

    // Settings are per-profile, so the ones that describe the shared model
    // pool have to be re-applied: which audio.cpp models are on and the token
    // used to fetch gated weights.
    this.models.setHfToken(this.config.settings.effectiveHfToken());
    this.models.setDownloadSource(this.config.settings.weights_source);
    this.models.setVariantSelection(this.config.settings.model_variants);
    this.models.setModelMixes(this.config.settings.model_mixes);
    await this.models.setAudiocppEnabled(this.config.settings.enabled_audiocpp_models);
    this.models.setAudiocppRoot(
      this.config.settings.effectiveAudiocppModelsDir(this.config.paths),
    );
    // After the root is set, so it looks in the folder this profile actually
    // uses: what is on the disk is enabled here too, without a second tick.
    await this.adoptDownloadedModels();
    // Endpoints are per-profile too, and unlike weights nothing is shared.
    await this.endpoints.reload();
    this.telemetry.otel.reconfigure();
    // Both engines may be running the model the *previous* profile chose.
    this.llm.reconfigure();
    await this.image.onSettingsChanged();

    log.info(`switched profile ${previous} -> ${id} (${this.config.paths.root})`);
    return this.listProfiles();
  }

  /* ---------------------------------------------------------------- history */

  /**
   * What happened in a studio, and who caused it.
   *
   * Thin over `db.history` on purpose — history has no business logic worth
   * the name, it is a list you append to and read back. The one decision
   * here is the title, which comes from the first thing said rather than
   * being asked for: nobody names a conversation before having it.
   */
  createConversation(title: string | null, storyId: string | null) {
    return this.db.history.create(title?.trim() || "New conversation", storyId);
  }

  listConversations(limit = 50) {
    return this.db.history.list(limit);
  }

  getConversation(id: string) {
    return this.db.history.get(id);
  }

  conversationForStory(storyId: string) {
    return this.db.history.forStory(storyId);
  }

  conversationEntries(id: string) {
    return this.db.history.entries(id);
  }

  /**
   * Append, and name the conversation if it has not been named.
   *
   * A thread created before its first message has the placeholder title, and
   * the first thing a person says is a better name than anything they would
   * have typed into a "name this" box beforehand. Done here rather than in
   * the store so the store stays a list.
   */
  appendConversationEntries(id: string, entries: Parameters<typeof this.db.history.append>[1]) {
    const before = this.db.history.get(id);
    const appended = this.db.history.append(id, entries);
    if (before && before.entry_count === 0 && before.title === "New conversation") {
      const first = entries.find((e) => e.role === "user" && e.content?.trim());
      if (first?.content) this.db.history.rename(id, HistoryStore.titleFrom(first.content));
    }
    return appended;
  }

  renameConversation(id: string, title: string) {
    return this.db.history.rename(id, title.trim());
  }

  deleteConversation(id: string): boolean {
    return this.db.history.remove(id);
  }

  /* -------------------------------------------------------------------- llm */

  async llmStatus(): Promise<LlmStatus> {
    return await this.llm.status();
  }

  async enhancePrompt(input: {
    prompt: string;
    n: number;
    category?: EnhanceCategory;
    lyrics?: boolean;
    /** Model id the rewrite is actually for — resolved below into the real
     *  facts the prompt guidance is grounded in (loader family, default step
     *  count, guidance-scale ceiling), not just echoed back. */
    model?: string;
  }): Promise<EnhanceResult> {
    return await this.llm.enhance({
      prompt: input.prompt,
      n: input.n,
      category: input.category,
      lyrics: input.lyrics,
      model: input.model ? this.modelContext(input.model) : null,
    });
  }

  /** Turn a studio instruction into edits — see `llm/studio.ts`. The actions
   *  come back for the page to apply; nothing is written from here, so an
   *  agentic edit lands on the same undo stack as a manual one. */
  async studioCommand(instruction: string, context: StudioContext) {
    return await this.llm.studioCommand(instruction, context);
  }

  /**
   * One turn of the studio assistant. The catalogue it reasons over is the
   * live one — installed state, licence, limits — so a model that is not
   * ready is marked as such on its card rather than proposed and bounced.
   */
  async assistantChat(
    turns: AssistantTurn[],
    draft: AssistantProposal | null,
    studio: AssistantStudio | null = null,
  ) {
    return await this.llm.assistantChat(turns, {
      models: await this.assistantModelCards(),
      draft,
      studio,
    });
  }

  /** Empty-thread chips, from the same catalogue the chat uses. */
  async assistantOpeners(studio: AssistantStudio | null = null) {
    return await this.llm.assistantOpeners({
      models: await this.assistantModelCards(),
      studio,
    });
  }

  private async assistantModelCards(): Promise<AssistantModelCard[]> {
    const models = (await this.listModels()).filter((m) => m.task === "gen");
    return models.map((m) => ({
      id: m.id,
      name: m.name,
      vendor: m.vendor,
      category: m.category,
      family: m.family,
      license: { name: m.license.name, commercial: m.license.commercial },
      max_duration_s: m.max_duration_s,
      ready: m.status === "installed" || m.status === "loaded",
      supports: {
        lyrics: m.supports.lyrics,
        negative_prompt: m.supports.negative_prompt,
        extend: m.supports.extend,
        cover: m.supports.cover,
      },
      defaults: {
        duration_s: m.defaults.duration_s ?? 10,
        steps: m.defaults.steps ?? null,
        cfg: m.defaults.cfg ?? null,
      },
      description: m.description,
    }));
  }

  async enhanceLyrics(theme: string, style?: string | null): Promise<string> {
    return await this.llm.enhanceLyrics({ theme, style });
  }

  /**
   * The native engine's composition stage on its own: a score to read, edit and
   * audition before spending a render on it. No sound is saved — nothing but
   * the ABC text leaves this call.
   *
   * Empty lyrics is an instrumental, and the composer cannot write one: it
   * always writes a vocal line, so this asks for the score and then silences
   * the voice — the exact route an instrumental *render* takes. That makes the
   * "compose an instrumental, look at its melody, then render it" loop possible
   * without lyrics to hang it on.
   */
  async draftScore(input: {
    style: string;
    lyrics: string;
    cot: "full" | "melody";
    temperature?: number | null;
    melodySeed?: number | null;
    engine?: "yue2" | "acemusic";
    durationS?: number | null;
    bpm?: number | null;
    keyscale?: string | null;
    timesignature?: string | null;
  }): Promise<{ score: string }> {
    const instrumental = input.lyrics.trim() === "";
    if (input.engine === "acemusic") {
      const { score } = await draftAcemusicScore(input.style, {
        lyrics: input.lyrics,
        durationS: input.durationS ?? null,
        temperature: input.temperature ?? null,
        melodySeed: input.melodySeed ?? null,
        bpm: input.bpm ?? null,
        keyscale: input.keyscale ?? null,
        timesignature: input.timesignature ?? null,
      });
      return { score: instrumental ? blankVocalVoice(score) : score };
    }
    const score = await draftNativeScore({
      style: input.style,
      lyrics: input.lyrics,
      cot: input.cot,
      temperature: input.temperature ?? undefined,
      melodySeed: input.melodySeed ?? undefined,
    });
    return { score: instrumental ? blankVocalVoice(score) : score };
  }

  /**
   * ACE Music's arrangement-plan stage on its own.
   *
   * Nothing is stored: the workbench puts the text in its plan box, where it
   * can be edited before the render that will follow it.
   */
  async draftPlan(input: {
    style: string;
    lyrics: string;
    durationS: number;
    bpm?: number | null;
    keyscale?: string | null;
    timesignature?: string | null;
    lmSeed?: number | null;
  }): Promise<{ plan: string }> {
    const requestOptions: Record<string, string> = {};
    if (input.bpm != null) requestOptions.bpm = String(input.bpm);
    if (input.keyscale?.trim()) requestOptions.keyscale = input.keyscale.trim();
    if (input.timesignature?.trim()) requestOptions.timesignature = input.timesignature.trim();
    const plan = await draftAcemusicPlan(input.style, {
      lyrics: input.lyrics,
      durationS: input.durationS,
      lmSeed: input.lmSeed,
      requestOptions,
    });
    return { plan };
  }

  /**
   * A score read off a recording the user already has — the native engine's
   * own transcriber, so the ABC that comes back is the notation a request's
   * `abc` takes. Nothing is stored: this is a reference score to look at and
   * then compose from, not a transcription kept beside a take (that is
   * `submitScoreTranscription`, which runs audio.cpp and shows the score in the
   * sound's panel).
   */
  async scoreFromAudio(
    soundId: string,
    options: { melodyOnly?: boolean; engine?: string | null } = {},
  ): Promise<{ score: string }> {
    const sound = this.db.getSound(soundId);
    if (sound === null) throw new ModelError("Sound not found.");
    const filename = this.db.getFilename(soundId)!; // getSound just succeeded
    const readScore =
      options.engine === "acemusic"
        ? transcribeAcemusicAudio
        : transcribeAudio;
    const score = await readScore(join(this.config.paths.sounds, filename), {
      melodyOnly: options.melodyOnly ?? false,
    });
    return { score };
  }

  /** Best-effort: an unknown or omitted model id just means the rewrite falls
   *  back to generic guidance, not a failed enhance call. */
  private modelContext(modelId: string): ModelContext | null {
    try {
      // `describe()` rather than the adapter's own `spec`: the two model
      // classes have different spec types, and everything wanted here is on
      // the wire type they share.
      const info = this.models.get(modelId).describe();
      return {
        family: info.family,
        defaultSteps: info.defaults.steps ?? null,
        maxCfg: info.max_cfg ?? null,
      };
    } catch {
      return null;
    }
  }

  submitLlmEngineInstall(version?: string): Job {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.llmEngine);
    if (active !== null) return active;
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("installing", "正在安装提示词助手引擎");
      await this.llm.installEngine(version, (fraction, message) =>
        handle.progress(fraction, message, "installing"),
      );
      return { model: DOWNLOAD_TARGET.llmEngine };
    };
    return this.jobs.submit(
      "download",
      { model: DOWNLOAD_TARGET.llmEngine, version: version ?? null },
      runner,
    );
  }

  submitLlmModelDownload(modelId: string): Job {
    if (!llmModelSpec(modelId)) {
      throw new ModelError(`Unknown prompt-assistant model '${modelId}'.`);
    }
    const jobModel = `llm:${modelId}`;
    const active = this.jobs.findActive("download", jobModel);
    if (active !== null) return active;
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("downloading", `正在下载 ${modelId}`);
      await this.llm.downloadModel(modelId, (fraction, message) =>
        handle.progress(fraction, message, "downloading"),
      );
      return { model: jobModel };
    };
    return this.jobs.submit("download", { model: jobModel }, runner);
  }

  async deleteLlmModel(modelId: string): Promise<void> {
    await this.llm.deleteModel(modelId);
  }

  /** Remove the managed prompt-assistant engine; weights stay on disk. */
  async uninstallLlmEngine(): Promise<boolean> {
    return await this.llm.deleteEngine();
  }

  /* ------------------------------------------------------------ instruments */

  submitInstrumentDownload(id: string): Job {
    const manifest = instrumentManifest(id);
    if (!manifest) throw new ModelError(`Unknown instrument '${id}'.`);
    const jobModel = `instrument:${id}`;
    const active = this.jobs.findActive("download", jobModel);
    if (active !== null) return active;
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("downloading", `Downloading ${manifest.label} samples`);
      await this.instruments.install(id, (fraction, message) =>
        handle.progress(fraction, message, "downloading"),
      );
      return { model: jobModel };
    };
    return this.jobs.submit("download", { model: jobModel }, runner);
  }

  /* ------------------------------------------------------------------ image */

  async imageStatus(): Promise<ImageStatus> {
    return await this.image.status();
  }

  submitImageEngineInstall(version?: string): Job {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.imageEngine);
    if (active !== null) return active;
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("installing", "Installing artwork engine");
      await this.image.installEngine(version, (fraction, message) =>
        handle.progress(fraction, message, "installing"),
      );
      return { model: DOWNLOAD_TARGET.imageEngine };
    };
    return this.jobs.submit(
      "download",
      { model: DOWNLOAD_TARGET.imageEngine, version: version ?? null },
      runner,
    );
  }

  submitImageModelDownload(modelId: string): Job {
    if (!imageModelSpec(modelId)) throw new ModelError(`Unknown artwork model '${modelId}'.`);
    const jobModel = `image:${modelId}`;
    const active = this.jobs.findActive("download", jobModel);
    if (active !== null) return active;
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("downloading", `正在下载 ${modelId}`);
      await this.image.downloadModel(modelId, (fraction, message) =>
        handle.progress(fraction, message, "downloading"),
      );
      return { model: jobModel };
    };
    return this.jobs.submit("download", { model: jobModel }, runner);
  }

  async deleteImageModel(modelId: string): Promise<void> {
    await this.image.deleteModel(modelId);
  }

  /** Remove the managed artwork engine; checkpoints stay on disk. */
  async uninstallImageEngine(): Promise<boolean> {
    return await this.image.deleteEngine();
  }

  /**
   * Draw cover art for one sound and attach it, replacing any it already had.
   *
   * The old file is deleted only after the new one exists: a failed render
   * should leave the sound with the cover it had, not with none.
   */
  async generateSoundArtwork(soundId: string): Promise<Sound> {
    const sound = this.db.getSound(soundId);
    if (sound === null) throw new ModelError(`Sound '${soundId}' not found.`);
    const art = await this.image.generate({
      prompt: coverArtPrompt(sound),
      kind: "cover",
      // Same sound, same picture: the seed is the sound's own, so a redraw
      // after an edit changes the art for a reason rather than at random.
      seed: sound.seed ?? null,
    });
    const previous = this.db.setSoundArtwork(soundId, art.filename);
    if (previous) await this.image.deleteArtwork(previous);
    const updated = this.db.getSound(soundId);
    if (updated === null) throw new ModelError(`Sound '${soundId}' not found.`);
    return updated;
  }

  /**
   * Copy a model's own preset voices into the Voice Lab.
   *
   * A family that ships preset voices (Kokoro's 54, PocketTTS' 26) exposes
   * them only through `--voice-id`, and the library is where saved voices
   * live — so without this the preset list is invisible: you can pick one
   * inside the "New voice" dialog, one at a time, and nothing on the model
   * says they exist. This turns them into rows that can be played, renamed,
   * favourited and picked from every surface, which is what "some default
   * voices" means for a library that starts empty.
   *
   * Idempotent: an already-imported voice id is skipped, so pressing it twice
   * does not leave two rows per voice.
   */
  importBuiltinVoices(modelId: string): { created: Voice[]; skipped: number } {
    const info = this.models.get(modelId).describe();
    if (info.task !== "tts") {
      throw new ModelError(`${info.name} is not a speech model.`);
    }
    if (info.voice_ids.length === 0) {
      throw new ModelError(
        `${info.name} has no built-in voices — it reads from a reference clip instead, ` +
          "so a voice has to be cloned rather than imported.",
      );
    }
    const already = new Set(
      this.db
        .listVoices()
        .filter((v) => v.kind === "builtin" && v.model_id === modelId && v.voice_id)
        .map((v) => v.voice_id as string),
    );
    // A preset saved before this ran (or through the OpenAI `builtin:` path,
    // which has no name to offer) is called after its raw id. Give it the same
    // label as the rest rather than leaving one "af_heart" among fifty
    // "Heart · 美语女".
    for (const voice of this.db.listVoices()) {
      if (voice.kind !== "builtin" || voice.model_id !== modelId || !voice.voice_id) continue;
      if (voice.name !== voice.voice_id) continue;
      const named = builtinVoiceName(voice.voice_id);
      if (named !== voice.name) this.db.updateVoice(voice.id, { name: named });
    }
    const created: Voice[] = [];
    for (const voiceId of info.voice_ids) {
      if (already.has(voiceId)) continue;
      created.push(
        this.createVoice({
          name: builtinVoiceName(voiceId),
          kind: "builtin",
          voice_id: voiceId,
          model_id: modelId,
        }),
      );
    }
    return { created, skipped: info.voice_ids.length - created.length };
  }

  async clearSoundArtwork(soundId: string): Promise<void> {
    const previous = this.db.setSoundArtwork(soundId, null);
    if (previous) await this.image.deleteArtwork(previous);
  }

  /**
   * The square a sound wears when it has no artwork of its own.
   *
   * Generated here rather than in the browser so there is exactly one cover
   * in the system: the same URL works in an `<img>`, in an export and for an
   * MCP caller, and a library of two hundred tracks costs a few megabytes of
   * PNG rather than a model download.
   *
   * Four drawings, one per kind of thing the library holds — a band sweep for
   * music, flowing lines for a spoken read, a burst for a sound effect, a
   * level meter for a story mixdown. `null` only for a sound that names no
   * kind at all (a stem whose parent is gone, an unknown model): those keep
   * the waveform glyph their row has always shown.
   */
  patternCover(soundId: string): Buffer | null {
    const sound = this.db.getSound(soundId);
    if (sound === null) return null;
    const style = this.coverStyle(sound);
    if (style === null) return null;
    // A stem wears its song's cover: split a track and the four pieces stay
    // recognisable as one track.
    const seed = sound.parent_id ?? sound.id;
    const words = [sound.model, sound.prompt, sound.track_name, sound.name, ...(sound.tags ?? [])]
      .filter((part): part is string => Boolean(part))
      .join(" ");
    return patternPng(seed, words, style);
  }

  /**
   * Which drawing this sound gets.
   *
   * The sound's own stated shelf first (an import says what it is), then its
   * model's category, then the one model id that is not a category: "story",
   * which `exportStory` writes for a studio mixdown. This has to agree with
   * `SoundTileArt.patternCoverUrl` in the app, or the browser asks for a
   * square the server will not draw and the row falls back to a glyph.
   */
  private coverStyle(sound: Sound): CoverStyle | null {
    const category = sound.category ?? this.modelCategory(sound.model);
    if (category === "music") return "bands";
    if (category === "voice") return "lines";
    if (category === "sfx") return "spokes";
    if (sound.model === "story") return "pixels";
    // A model that is gone: the sound's own fields are the last word left.
    // Lyrics, a score and a track name are what a music generation carries
    // and nothing else does.
    if (sound.lyrics || sound.score || sound.track_name) return "bands";
    return null;
  }

  async generateVoiceArtwork(voiceId: string): Promise<Voice> {
    const voice = this.db.getVoice(voiceId);
    if (voice === null) throw new ModelError(`Voice '${voiceId}' not found.`);
    const art = await this.image.generate({
      prompt: voiceAvatarPrompt(voice),
      kind: "avatar",
    });
    const previous = this.db.setVoiceArtwork(voiceId, art.filename);
    if (previous) await this.image.deleteArtwork(previous);
    const updated = this.db.getVoice(voiceId);
    if (updated === null) throw new ModelError(`Voice '${voiceId}' not found.`);
    return updated;
  }

  async clearVoiceArtwork(voiceId: string): Promise<void> {
    const previous = this.db.setVoiceArtwork(voiceId, null);
    if (previous) await this.image.deleteArtwork(previous);
  }

  /**
   * Queue cover art for a freshly generated music sound, if the user asked
   * for that.
   *
   * Deliberately fire-and-forget and deliberately *after* the generate job has
   * returned: the image engine wants the same VRAM the audio model is holding,
   * so this must never sit between the user and their audio. A failure is
   * logged and dropped — nobody should see a generation reported as failed
   * because a picture didn't render.
   */
  maybeQueueArtwork(sound: Sound): void {
    if (!this.config.settings.image_auto_artwork) return;
    if (this.config.settings.image_mode === "off") return;
    if (this.modelCategory(sound.model) !== "music") return;
    void this.generateSoundArtwork(sound.id).catch((exc) => {
      log.warning(`artwork for ${sound.id} failed: ${exc instanceof Error ? exc.message : exc}`);
    });
  }

  /** A model's category, or null if it isn't one we know. The catalog first,
   *  then the registry, which is the only place a custom endpoint is known. */
  private modelCategory(modelId: string): string | null {
    const fromCatalog = catalogById().get(modelId)?.category;
    if (fromCatalog) return fromCatalog;
    try {
      return this.models.get(modelId).describe().category;
    } catch {
      return null;
    }
  }

  /**
   * Every audio.cpp model the app offers, with whether the user has it enabled
   * and where its next download would come from.
   *
   * A curated `custom.json` entry replaces the shipped entry for the same
   * model — same id, or the same weights on disk — so this list has one row per
   * model even though the registry can be reached by two registrations. See
   * `shippedTwins()`; the models list, the pickers and this page therefore
   * agree.
   */
  audiocppCatalog(): AudioCppCatalogEntry[] {
    const enabled = new Set(this.config.settings.enabled_audiocpp_models);
    // Weights on the shared disk enable a model everywhere — see
    // `adoptDownloadedModels`. The row has to agree with the list, or the
    // toggle reads "off" beside a model the picker is already offering.
    const onDisk = this.models.downloadedCatalogIds;
    const entry = (
      spec: ReturnType<typeof userModelSpecs>[number],
      alwaysOn: boolean,
      isEnabled: boolean,
    ): AudioCppCatalogEntry => ({
      source: spec.source,
      id: spec.id,
      name: spec.name,
      vendor: spec.vendor,
      description: spec.description,
      use_cases: [...spec.use_cases],
      license: spec.license,
      verified: spec.verified,
      always_on: alwaysOn,
      enabled: isEnabled || onDisk.has(spec.id),
      on_disk: onDisk.has(spec.id),
      category: spec.category,
      download_source: effectiveDownloadSource(spec, this.models.downloadSource),
      mirror: spec.weights_mirror !== null,
      weights_key: weightsKey(spec),
    });
    // The user's own entries are always-on for the same reason they carry no
    // Settings toggle: putting one in custom.json is the decision. They come
    // last, matching `modelSpecs()` and `catalog()`.
    const custom = userModelSpecs();
    const twins = shippedTwins(custom);
    return [
      ...twins.models.map((spec) => entry(spec, true, true)),
      ...twins.extras.map((spec) => entry(spec, false, enabled.has(spec.id))),
      ...custom.map((spec) => entry(spec, true, true)),
    ];
  }

  /**
   * Move any weights still in the pre-0.2 per-model-id layout into audio.cpp's.
   *
   * Runs once at startup and is idempotent. Failures are logged rather than
   * raised: the worst case is one model reading as not-downloaded, which the
   * Download button fixes, and that is much better than refusing to start.
   */
  /**
   * Put every already-downloaded model back in the list, whatever profile
   * ticked it.
   *
   * Weights live under the install root, shared by every profile; the enable
   * list lives in each profile's own settings.json. That split is right for
   * both — nobody wants a second copy of ten gigabytes, and nobody wants one
   * profile's model choices imposed on another — but it left a gap: a model
   * downloaded in profile A read as missing in profile B, with a toggle
   * offering to "enable" something already sitting on the disk.
   *
   * Presence on disk is therefore its own opt-in, applied on top of the
   * profile's list rather than written into it. Nothing is persisted here, so
   * this stays true by construction rather than by remembering to sync a file.
   */
  async adoptDownloadedModels(): Promise<void> {
    try {
      const adopted = await this.models.adoptDownloaded();
      if (adopted.length) {
        log.info(
          `audio.cpp models: ${adopted.length} already downloaded on this machine, ` +
            `enabled for this profile (${adopted.join(", ")})`,
        );
      }
    } catch (exc) {
      log.warning(
        `could not check which models are downloaded: ${exc instanceof Error ? exc.message : exc}`,
      );
    }
  }

  async migrateAudiocppLayout(): Promise<void> {
    try {
      // The whole catalog, not just the enabled models: a user who downloaded
      // an extra and later switched it off still has its weights on disk, and
      // leaving those behind in the old layout would strand them.
      const result = await migrateLayout(this.models.audiocppRoot, catalog());
      if (result.moved.length) {
        log.info(
          `audio.cpp weights: moved ${result.moved.length} package(s) into the shared layout ` +
            `(${result.moved.join(", ")})`,
        );
      }
      for (const f of result.failed) {
        log.warning(`audio.cpp weights: could not move ${f.id} — ${f.error}`);
      }
    } catch (exc) {
      log.warning(`audio.cpp weights: layout migration skipped — ${String(exc)}`);
    }
  }

  /**
   * Which audio.cpp binary is in force, and where its weights live.
   *
   * The information existed only in `soundbox model status audiocpp` before
   * this — so a user whose binary resolved via AUDREAM_AUDIOCPP_BIN or PATH
   * had no way to see in the app which one won, or what backend it picked.
   */
  async audiocppRuntime(): Promise<AudioCppRuntimeStatus> {
    const engine = await audiocppBinary.status();
    return {
      mode: this.config.settings.audiocpp_mode,
      engine,
      installed_versions: await audiocppBinary.installedVersions(),
      models_dir: this.models.audiocppRoot,
      models_dir_default: join(this.config.paths.models, "audiocpp"),
      release_page: audiocppBinary.RELEASES_PAGE,
      install_root: audiocppBinary.managedRoot(),
      engines_root: this.config.paths.engines,
      accelerator: audiocppBinary.acceleratorPrefix(),
      engine_job_id: this.jobs.findActive("download", DOWNLOAD_TARGET.audiocppEngine)?.id ?? null,
    };
  }

  /** The release's asset list, scored for this machine — what the engine page
   *  shows so a user can copy the one download they need. Throws when GitHub
   *  is unreachable, which is where the pasted-link install comes in. */
  audiocppRelease(): Promise<audiocppBinary.ReleaseInfo> {
    return audiocppBinary.describeRelease();
  }

  /** Read-only "is there a newer audio.cpp than the one I am running?" — the
   *  answer the engine page needs before it starts a download. Never throws:
   *  an unreachable GitHub comes back as `error` so the panel can say so. */
  audiocppEngineUpdate(): Promise<audiocppBinary.EngineUpdateStatus> {
    return audiocppBinary.updateStatus();
  }

  /** Which known models a folder outside Audream looks like. Read-only: the
   *  connection is saved by the settings route afterwards. */
  probeLocalModels(dir: string): Promise<LocalProbe> {
    return probeLocalDir(dir);
  }

  /**
   * 重连: re-read a connected folder and say what happened.
   *
   * The shape of the feature is "shows connected, but the workbench cannot
   * find it" — so the useful answer is a sentence pointing at the cause
   * (folder gone, file gone, still fine), not just a boolean.
   */
  async reconnectLocalModel(modelId: string): Promise<{ ok: boolean; detail: string }> {
    const dir = this.models.localLink(modelId);
    if (dir === null) throw new ModelError("这个模型没有连接本地目录。");
    await this.models.forget(modelId);
    const model = this.models.get(modelId);
    const info = await model.status();
    if (info.status === "installed" || info.status === "loaded") {
      return { ok: true, detail: `连接正常：${dir}` };
    }
    return {
      ok: false,
      detail: info.local_error ?? info.error ?? `在 ${dir} 里找不到 ${info.name} 需要的权重文件。`,
    };
  }

  submitAudiocppEngineInstall(version?: string, backend?: string): Job {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.audiocppEngine);
    if (active !== null) return active;
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("installing", "Installing the audio.cpp runtime");
      await audiocppBinary.install(
        version ?? audiocppBinary.DEFAULT_VERSION,
        backend ?? null,
        (fraction, message) => handle.progress(fraction, message, "installing"),
      );
      return { model: DOWNLOAD_TARGET.audiocppEngine };
    };
    return this.jobs.submit(
      "download",
      { model: DOWNLOAD_TARGET.audiocppEngine, version: version ?? null, backend: backend ?? null },
      runner,
    );
  }

  /**
   * Install the runtime from links the user pasted (an accelerator in front of
   * the GitHub release assets). Same job and progress channel as a direct
   * install, so the engine page does not need a second progress path.
   */
  submitAudiocppEngineInstallFromUrls(urls: string[]): Job {
    const active = this.jobs.findActive("download", DOWNLOAD_TARGET.audiocppEngine);
    if (active !== null) return active;
    const runner = async (handle: JobHandle): Promise<Record<string, unknown>> => {
      handle.phase("installing", "Installing the audio.cpp runtime from a pasted link");
      await audiocppBinary.installFromUrls(urls, (fraction, message) =>
        handle.progress(fraction, message, "installing"),
      );
      return { model: DOWNLOAD_TARGET.audiocppEngine };
    };
    return this.jobs.submit(
      "download",
      { model: DOWNLOAD_TARGET.audiocppEngine, urls },
      runner,
    );
  }

  /* ------------------------------------------------------------------- mcp */

  /** Everything the Agents page needs in one call. `tools` comes from the
   *  mounted MCP server (the API layer has it; the service doesn't). */
  mcpStatus(baseUrl: string, tools: McpToolInfo[]): McpStatus {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const totals = this.db.mcpCallTotals(since24h);
    for (const t of tools) t.calls = totals.per_tool[t.name] ?? 0;
    const clients = this.db.mcpClients(this.telemetry.activeSince());
    const running = this.telemetry.running();
    const sessions = new Set(running.map((c) => c.session_id).filter(Boolean));
    return {
      endpoint: `${trimTrailingSlashes(baseUrl)}/mcp`,
      // The absolute path to this install's own bridge, not a name.
      //
      // `npx audream-mcp` cannot work: the package is private and named
      // @audream/server, so nothing resolves from the registry. npm does link
      // the bin, but only into the checkout's own node_modules/.bin, which is
      // not on the PATH an MCP client spawns with — so a bare `audream-mcp`
      // fails too, and fails as "command not found" with nothing to go on.
      // Printing the resolved path means the copy button yields a line that
      // works on the machine reading it.
      //
      // Always the dist build. Under `npm run dev` this file is running from
      // src through tsx, but the bridge a client spawns is plain node, which
      // cannot execute the TypeScript sitting next to it.
      stdio_command: `node ${resolve(import.meta.dirname, "..", "dist", "mcp", "stdio.js")}`,
      server_name: "audream",
      server_version: VERSION,
      tools,
      clients,
      calls_total: totals.calls,
      errors_total: totals.errors,
      sounds_total: this.db.countSoundsBySource().mcp ?? 0,
      calls_24h: totals.calls_24h,
      last_call_at: totals.last_call_at,
      active_sessions: sessions.size,
      otel: this.telemetry.otel.status,
      skills: skillsMod.listSkills(),
      skill_targets: skillsMod.targets(),
    };
  }

  /* ------------------------------------------------------------------ logs */

  /**
   * Last `lines` of the persistent log file, oldest first.
   *
   * Cheap and best-effort: no log file yet (e.g. logging to file disabled, or
   * nothing written) just means an empty list, not an error — this backs an
   * optional debugging endpoint, not a contract.
   */
  tailLog(lines = 200): string[] {
    // The entry point records the file it actually opened; each server instance
    // has its own so a sidecar's lines don't interleave with ours.
    const envPath = envVar("AUDREAM_LOG_FILE");
    const path = envPath ? envPath : join(this.config.paths.root, "audream.log");
    let text: string;
    try {
      text = readFileSync(path, "utf-8");
    } catch {
      return [];
    }
    const all = text.split("\n");
    if (all.length && all[all.length - 1] === "") all.pop();
    return all.slice(-lines);
  }
}

/** The request's extra model options as the adapter's string map, or null. */
function wireRequestOptions(
  extra: Record<string, string | number> | null | undefined,
): Record<string, string> | null {
  if (!extra) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(extra)) {
    if (value === null || value === undefined || value === "") continue;
    out[key] = String(value);
  }
  return Object.keys(out).length ? out : null;
}

/** Match Python's `round(x, 3)` closely enough for a duration in seconds. */
function round3(value: number): number {
  return Math.round(value * 1e3) / 1e3;
}

/** `Path.unlink(missing_ok=True)`: a file already gone is not a failure. */
async function unlinkQuiet(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    /* already gone */
  }
}

/**
 * A model's own built-in voice named directly, without a saved Voice for it:
 * `builtin:<name>` in a `voice_id`, where the name is one of the model's
 * `voice_ids`. Saved voices have UUID ids, so the two cannot collide. The
 * OpenAI-compatible routes use it so a client can ask for a model's voice by
 * name; a sound read this way records no voice, since there is no row to
 * point at.
 */
export const BUILTIN_VOICE_PREFIX = "builtin:";

/**
 * A readable name for a preset voice id, for the rows `importBuiltinVoices`
 * writes.
 *
 * Kokoro's ids carry their own meaning — `af_heart` is an American female
 * (af) voice called Heart, `zm_yunxi` a Mandarin male (zm) one — so the label
 * says which, in the language this library is read in. Anything else keeps its
 * id, title-cased, rather than getting a made-up description.
 */
const PRESET_LANG: Record<string, string> = {
  a: "美语",
  b: "英音",
  e: "西语",
  f: "法语",
  h: "印地语",
  i: "意语",
  j: "日语",
  p: "葡语",
  z: "中文",
};

function builtinVoiceName(voiceId: string): string {
  const title = (text: string): string =>
    text.replace(/[_-]+/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const preset = /^([a-z])([fm])_(.+)$/.exec(voiceId);
  if (preset) {
    const lang = PRESET_LANG[preset[1]!];
    const gender = preset[2] === "f" ? "女" : "男";
    return lang ? `${title(preset[3]!)} · ${lang}${gender}` : title(preset[3]!);
  }
  return title(voiceId);
}


/** The saved Voice a `voice_id` names, or null for none or a `builtin:` one. */
function savedVoiceId(voiceId: string | null | undefined): string | null {
  return voiceId && !voiceId.startsWith(BUILTIN_VOICE_PREFIX) ? voiceId : null;
}

/**
 * Where a designed voice's sample waits between "play it" and "keep it".
 *
 * The cache directory rather than the sounds directory: a preview is not a
 * library sound, and dropping WAVs into `sounds/` would put files next to the
 * library that no row owns.
 */
export function voiceDesignDir(paths: { cache: string }): string {
  return join(paths.cache, "voice-design");
}

/** A preview id is a UUID and becomes a filename; anything else is refused
 *  rather than sanitised. */
const PREVIEW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long a preview stays playable. Long enough to listen twice and fetch a
 *  colleague; short enough that abandoned designs do not accumulate. */
const PREVIEW_TTL_H = 6;

/** The recipe stored beside one designed sample. */
interface VoiceDesignPreview {
  preview_id: string;
  model: string;
  model_name: string;
  /** The instruction sentence handed to `--instruct`. */
  instruct: string;
  /** The words the sample reads — also its transcript when it becomes a
   *  voice, which is what makes a clone from it faithful. */
  text: string;
  summary: string;
  seconds: number;
  seed: number | null;
  created_at: string;
}

/** One item of `AudreamService.speakStream`. */
export type SpeakStreamEvent =
  | { kind: "start"; sampleRate: number; channels: number }
  | { kind: "audio"; pcm: Buffer; frames: number }
  | {
      kind: "done";
      durationS: number;
      ttftMs: number | null;
      modelTtftMs: number | null;
      soundId: string | null;
    };

/** Channels-first float audio → interleaved little-endian 16-bit PCM. */
export function toPcm16(audio: dsp.Audio): Buffer {
  const channels = audio.length;
  const frames = channels ? audio[0]!.length : 0;
  const out = Buffer.allocUnsafe(frames * channels * 2);
  let o = 0;
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channels; c++) {
      const v = Math.max(-1, Math.min(1, audio[c]![f]!));
      out.writeInt16LE(Math.round(v < 0 ? v * 0x8000 : v * 0x7fff), o);
      o += 2;
    }
  }
  return out;
}
