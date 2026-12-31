/**
 * Wire types and their validators.
 *
 * These are the shapes documented in
 * `docs/API.md` and consumed by `app/src/lib/api.ts` — the field names and
 * optionality here are the contract, so keep them in step with both.
 *
 * Zod stands in for Pydantic: the `*Schema` exports validate and coerce request
 * bodies at the route boundary, and the `T` types are what the rest of the
 * server passes around.
 */

import { z } from "zod";

import { DEVICE_KINDS, MAX_DEVICES_PER_TRACK, type DeviceSpec } from "./devices.js";
import type { ModelParam } from "./models/params.js";

export type { ModelParam, ParamGroup, ParamType } from "./models/params.js";

/**
 * Where a model runs, and therefore which affordances make sense for it.
 *
 * The UI branches on this rather than re-deriving it from `hf_repo` being
 * empty or `vram_estimate_mb` being zero: "runs somewhere else" is a fact
 * about the model, not something to infer from two fields that happen to be
 * falsy.
 *
 *   "local"    — weights on this machine, run by audio.cpp.
 *   "endpoint" — a custom endpoint: somebody's server, reached over HTTP.
 */
export type ModelProvider = "local" | "endpoint";

export type ModelStatus =
  | "not_installed"
  | "needs_runtime"
  | "installed"
  | "downloading"
  | "loaded"
  /** Something of the weights is on disk but not enough to run: a download
   *  that stopped, or a package missing a file. Repair downloads the rest. */
  | "incomplete"
  | "error";

/** What `POST /api/models/:id/selftest` reports: one short render through
 *  the normal path, timed, nothing saved. */
export interface ModelSelfTest {
  model: string;
  ok: boolean;
  /** Where it ran, as the health endpoint names it. */
  device: string;
  /** Wall time including any load. */
  elapsed_s: number;
  /** Seconds of audio that came back, or null when it failed. */
  rendered_s: number | null;
  error: string | null;
}

export type JobStatus = "queued" | "running" | "done" | "error" | "cancelled";

export type JobPhase =
  | "queued"
  | "installing"
  | "loading"
  | "downloading"
  | "generating"
  | "encoding"
  | "done";

export type Commercial = "yes" | "no" | "conditional";
export type Source = "app" | "api" | "mcp";
export type SoundEditOp =
  | "trim"
  | "normalize"
  | "reverse"
  | "gain"
  | "highpass"
  | "lowpass"
  | "pitch"
  | "stretch";

export interface LicenseInfo {
  name: string;
  commercial: Commercial;
  url: string;
  note?: string | null;
}

export interface ModelSupports {
  negative_prompt: boolean;
  seed: boolean;
  steps: boolean;
  cfg: boolean;
  /** Lyrics-conditioned vocal generation (audio.cpp's --lyrics flag). Only
   *  ACE-Step currently declares this. */
  lyrics: boolean;
  /** Text-to-speech input (a spoken-word script rather than a description of
   *  a sound). Declared by TTS/voice-cloning families. */
  text: boolean;
  /** Needs a reference audio clip to clone a voice from (audio.cpp voice
   *  cloning/voice-conversion families). */
  voice_reference: boolean;
  /** Can design a voice from a written description instead of a clip — the
   *  family registers audio.cpp's `vdes` task (`--task vdes --instruct`).
   *  Declared by the VoiceDesign fine-tunes (Qwen3-TTS VoiceDesign), not by
   *  every family whose loader knows the task: a cloning-only checkpoint
   *  registers it and still refuses a request with no reference audio. */
  voice_design: boolean;
  /** Can continue an existing library sound past its end, conditioned on it
   *  (audio.cpp's ACE-Step `--task-route complete`). See `GenerateRequest.edit`. */
  extend: boolean;
  /** Can re-render an existing sound in a new style while keeping its
   *  structure and melody (ACE-Step `--task-route cover`). */
  cover: boolean;
  /** Can regenerate a time window inside an existing sound (ACE-Step
   *  `--task-route repaint`). Drives the editor's Repaint tool, `/api/repaint`
   *  and the `repaint` edit on generate. */
  repaint: boolean;
  /** Can speak a line as it is generated (`POST /api/speak/stream`). Read
   *  from the running audio.cpp build's own model specs, so it is true only
   *  where a streaming load will actually work. */
  streaming: boolean;
  /**
   * Accepts a written delivery instruction (`instruct`) and actually applies
   * it — "say this warmly, a little slower".
   *
   * Declared per catalogue entry rather than derived from the family, because
   * it is a property of the checkpoint: Qwen3-TTS' Base weights list the
   * `instruct` option in audio.cpp's spec and ignore it (measured: identical
   * bytes with and without), while the VoiceDesign / CustomVoice checkpoints
   * of the same family honour it. BreezeTTS 2, FireRedTTS3 and OmniVoice
   * declare `style_control` in their own specs.
   */
  style_control: boolean;
  /**
   * Has real emotion conditioning: IndexTTS2's `emotion_text` +
   * `use_emotion_text` + `emotion_alpha` + `use_random_emotion`. Drives the
   * 情绪 card in the voice composer (app/src/components/voice-cards.tsx).
   *
   * Measured on IndexTTS2.5: a written emotion with strength 1 moves the
   * delivery (3.15 s → 3.91 s, median F0 306 → 401 Hz), strength 0.5 lands in
   * between, and strength 0 is byte-identical to no emotion at all.
   */
  emotion_control: boolean;
  /**
   * Has real dialect conditioning: Ming 3.0 TTS' `dialect` option (川渝 /
   * 粤语), which only takes effect together with `template_name=dialect`.
   * Drives the 方言 card in the voice composer.
   *
   * Measured on Ming 3.0 TTS 0.5B (same line, seed 4242): the default template
   * read 你啷个还不来哦 as "你两个还不来哦" to the ASR, and the dialect template
   * came back as 你啷个还不来哦 — a real change in pronunciation, 3.2 → 3.6 s.
   */
  dialect_control: boolean;
  /**
   * A diffusion sampler choice that measurably changes the take
   * (`sampler_mode`, Stable Audio 3: `pingpong` / `euler`). Drives the 采样器
   * card on the sound-effect workbench.
   *
   * Measured on Stable Audio 3 Small SFX (same seed and prompt, 3 s, 8 steps):
   * the default `pingpong` and an explicit `pingpong` came out byte-identical,
   * while `euler` produced a different take (rms 0.0231 → 0.0326) — so the
   * option is real and `pingpong` is the engine's own default.
   */
  sampler_control: boolean;
}

export const DEFAULT_SUPPORTS: ModelSupports = {
  negative_prompt: false,
  seed: true,
  steps: false,
  cfg: false,
  lyrics: false,
  text: false,
  voice_reference: false,
  voice_design: false,
  extend: false,
  cover: false,
  repaint: false,
  streaming: false,
  style_control: false,
  emotion_control: false,
  dialect_control: false,
  sampler_control: false,
};

/** The audio-to-audio edits a `gen` model can run on a library sound. */
export const EDIT_KINDS = ["extend", "cover", "repaint", "restyle"] as const;
export type EditKind = (typeof EDIT_KINDS)[number];

export const editOptionsSchema = z.object({
  /** `cover` only — how closely to follow the source (audio.cpp's
   *  `audio_cover_strength`). 1 = faithful, 0 = loose. */
  cover_strength: z.number().min(0).max(1).nullish(),
  /** `cover` only — how much of the source melody to hold on to
   *  (audio.cpp's `cover_noise_strength`). 0 = free, 0.1~0.25 is the
   *  loader's own recommendation; it is the knob that decides whether the
   *  result still sings the original tune. ACE-Step only. */
  cover_noise_strength: z.number().min(0).max(1).nullish(),
  /**
   * `extend` only — how much of the clip's tail to feed back as context when
   * the target runs past the model's maximum length.
   *
   * Only consulted for a target the model cannot render in one pass. Longer
   * keeps the continuation more coherent; shorter produces more new audio per
   * pass, since the two share one generation's budget. Defaults to half the
   * model's maximum.
   */
  extend_window_s: z.number().min(1).max(300).nullish(),
  /** `repaint` only — the window to regenerate, in source seconds. */
  repaint_start_s: z.number().min(0).nullish(),
  repaint_end_s: z.number().min(0).nullish(),
  repaint_mode: z.enum(["balanced", "conservative", "aggressive"]).nullish(),
  repaint_strength: z.number().min(0).max(1).nullish(),
});
export type EditOptions = z.infer<typeof editOptionsSchema>;

/**
 * One quantisation of a model's weights — Q8, BF16, the original — as the
 * model page's chips show them. The one `weights_glob` names is the entry's
 * default, so a catalog that predates variants behaves exactly as before.
 */
export interface ModelVariantStatus {
  id: string;
  label: string;
  /** The file's size where the catalog knows it, for the chip and the row. */
  size_bytes: number | null;
  /** This variant's file is on disk. */
  on_disk: boolean;
  /** The variant the user picked to run (Settings.model_variants). A pick can
   *  name a version that was never downloaded — that is a download request,
   *  not a broken install, so it is not the same thing as `in_use`. */
  selected: boolean;
  /** The variant the next render will actually load. It equals the pick when
   *  that file is on disk, and otherwise the file `weightsFile()` falls back
   *  to (the largest quant that is there). False everywhere when nothing is
   *  downloaded. */
  in_use: boolean;
}

export interface ModelMixOptionInfo {
  id: string;
  /** "Q4_0", "Q8_0", "BF16" — the chip's own words. */
  label: string;
  size_bytes: number | null;
}

export interface ModelMixComponentInfo {
  /** Stable key the request body uses: `lm`, `dit`, `depth`. */
  key: string;
  /** "Language model" — the component's role, not its file name. */
  label: string;
  /** One sentence on what this component decides, shown under the row. */
  hint: string;
  /** The option currently picked, or null while the mix is off. */
  choice: string | null;
  options: ModelMixOptionInfo[];
}

export interface ModelMixInfo {
  /** Subdirectory of the package the mix is assembled into. */
  dir: string;
  /** Every component has a pick. */
  active: boolean;
  /**
   * Every component has bytes on disk, so the assembled mix can run. This —
   * not a complete whole-package precision — is what "downloaded" means for a
   * package model whose parts are fetched one at a time.
   */
  ready: boolean;
  components: ModelMixComponentInfo[];
}

/** `GET /api/models/:id/mix` — the same, plus what is actually on disk. */
export interface ModelMixState {
  dir: string;
  active: boolean;
  components: (Omit<ModelMixComponentInfo, "options"> & {
    options: (ModelMixOptionInfo & {
      available: boolean;
      /** Its own file under quants, so it can be deleted on its own. */
      own?: boolean;
      /** This option's file is being fetched right now. */
      active?: boolean;
      /** 0–1 during that fetch, from the server's own job. */
      progress?: number | null;
    })[];
  })[];
}

export interface ModelInfo {
  id: string;
  name: string;
  vendor: string;
  description: string;
  /** What this model is for, as short tags ("clone", "tts", "song"). The app
   *  owns the wording and shows them under the model's name on the Models
   *  page; see `ModelSpec.use_cases` in models/audiocpp.ts. Empty for a model
   *  whose purpose the catalog does not state. */
  use_cases: string[];
  license: LicenseInfo;
  hf_repo?: string | null;
  gated: boolean;
  /** audio.cpp's loader family ("vibevoice", "chatterbox"). What a model will
   *  listen to is a property of the family, so this is what selects its
   *  per-model parameter list. */
  family: string;
  /** The knobs this family actually accepts, from audio.cpp's own
   *  `model_params.json` — see models/params.ts. Empty means the words and the
   *  voice are the only controls it has. */
  params: ModelParam[];
  /** Which audio.cpp task drives this model, and therefore which UI it
   *  belongs to:
   *
   *    "gen" — prompt → audio; the Generate composer.
   *    "sep" — existing audio → stems; a sound's "Split into stems" action.
   *    "tts" — script → speech; the Voice studio.
   *    "vc"  — existing audio re-voiced; the Voice studio's convert action.
   *    "asr" — speech → text; fills in a voice clip's transcript.
   *
   *  Only "gen" appears in the Generate composer's model picker. */
  task: "gen" | "sep" | "tts" | "vc" | "asr";
  /** The conversion modes this model offers, when the choice is musical rather
   *  than technical (`melody` keeps the source's tune, `fit` moves it into the
   *  reference voice's range). Empty means its one mode. */
  convert_modes?: { id: "melody" | "fit"; task: string }[];
  /** Built-in voice names this model ships (audio.cpp's `--voice-id`), or
   *  empty when the only way to pick a voice is a reference clip. */
  voice_ids: string[];
  /** Built-in voices that come in emotion variants (`灵信远_高兴` …), grouped
   *  by character. Ming 3.0 Audio Tiny conditions emotion through the voice id,
   *  so the composer offers character + emotion instead of a request option. */
  builtin_voice_groups?: { base: string; emotions: string[] }[];
  /** Built-in voices with a single rendition. */
  builtin_voices?: string[];
  /** The stems a separator produces, in the order to offer them — empty for
   *  anything that isn't a separator. Known before a run because it belongs
   *  to the loader family, not to the audio, and the picker has to say what
   *  "keep the vocals" would leave behind. */
  stem_names?: string[];
  /** True for a cloning/conversion-only family with no default voice at all
   *  (e.g. Chatterbox) — the UI must not offer a "Model default" choice for
   *  one of these, since there is nothing behind it. */
  requires_voice_reference: boolean;
  /** The reference clip must come with its transcript (YingMusic). */
  reference_text_required: boolean;
  /** Sings written lyrics on a melody it is given (SoulX SVS). */
  sings_from_score?: boolean;
  /** What kind of model this is, for the Generate composer's category tabs.
   *  "sfx"/"music"/"voice" are prompt-driven generation flavours, "utility"
   *  covers non-generative engines like stem separation. */
  category: "sfx" | "music" | "voice" | "utility";
  max_duration_s: number;
  sample_rate: number;
  channels: number;
  supports: ModelSupports;
  defaults: Record<string, number>;
  vram_estimate_mb: number;
  max_cfg?: number | null;
  extras: string[];
  status: ModelStatus;
  /** Where this model runs: weights on this machine driven by audio.cpp, or a
   *  custom endpoint. See `ModelProvider`. */
  provider: ModelProvider;
  /**
   * Each render may cost the user money (a paid API used with their key).
   * Never picked by default, by the app or by MCP: only when chosen or named.
   */
  metered: boolean;
  /** Has weights to fetch, load into memory and delete. False for anything
   *  that runs somewhere else. */
  downloadable: boolean;
  installed_deps: boolean;
  /** Set when this model's weights are a folder the user connected from
   *  outside Audream (设置 → 存储位置 → 本地模型). Audream runs them in place:
   *  nothing is downloaded, nothing is deleted. */
  local_dir?: string | null;
  /** Set alongside `local_dir` when that folder no longer holds the files the
   *  model needs — the text the model row shows in place of a download button. */
  local_error?: string | null;
  auto_installable: boolean;
  manual_install_reason?: string | null;
  install_command?: string | null;
  error?: string | null;
  /** Set alongside `error` when the adapter could not report its status. */
  failure?: Failure | null;
  /**
   * Why the last download of this model failed, kept across restarts until a
   * download succeeds, the weights are deleted or it is dismissed. Only set
   * while the model is still not usable (not installed, or incomplete).
   */
  download_failure?: DownloadFailure | null;
  active_job_id?: string | null;
  avg_duration_s?: number | null;
  /** Quantisations this model publishes, for the model page's chips. Absent
   *  (or empty) for a single-file model. */
  variants?: ModelVariantStatus[];
  /**
   * Per-component precision, for a package model whose parts can be mixed
   * (MiniMax Music 3). Absent for everything else, which is every other model.
   *
   * The components and their options come from the catalogue; whether an
   * option's bytes are on disk is only known after a scan, so `GET
   * /api/models/:id/mix` reports that side and this one stays static.
   */
  mix?: ModelMixInfo;
  /**
   * The inference engines this model can run on, when it has more than one.
   *
   * Absent means audio.cpp is the only engine, which is every family but YuE2.
   * A family that ships its own engine (yue2.cpp) lists both here; the
   * composer shows them under the model, defaulting to the model's own engine
   * when it is installed and to audio.cpp when it is not.
   */
  engines?: ModelEngine[];
  /**
   * The separate weight package a dedicated engine needs, for a model whose
   * engine keeps its own weights (yue2.cpp's BF16 backbone + F32 VAE). Absent
   * for every model that runs on audio.cpp, whose package the download button
   * already fetches.
   *
   * The composer shows a download for it when the files are missing: the
   * engine binary can ship with the app, these 7.7 GB cannot.
   */
  native_package?: NativePackageInfo | null;
  /**
   * This entry runs on its dedicated engine *only*: there is no audio.cpp
   * package to download, so the model list must not offer one, and neither the
   * download button nor the engine picker may point at audio.cpp. True for
   * YuE2, whose audio.cpp loader drops the score the model writes — the whole
   * reason the native engine exists.
   */
  native_only?: boolean;
  /**
   * The weights can be downloaded and removed here, but no generation adapter
   * runs this entry yet. Pickers leave it out; the model list still shows it
   * so its precision bundles can be managed like any other model's.
   */
  download_only?: boolean;
  /**
   * The audio.cpp package is on disk even though this entry does not use it
   * (installed before the entry became native-only). Only used to offer the
   * deletion, so the space can be reclaimed.
   */
  audio_weights_on_disk?: boolean;
  /**
   * How "let the model pick the length" works here, or absent when the caller
   * has to state one. See `ModelSpec.auto_duration` in models/audiocpp.ts.
   *
   *   "engine"   — the family plans its own length; the request carries none.
   *   "estimate" — the family needs a positive budget, so the server works one
   *                out from the lyrics (models/autoDuration.ts).
   */
  auto_duration?: "engine" | "estimate" | null;
  /**
   * What "auto" asks for on a piece with no lyrics, in seconds — see
   * `ModelSpec.instrumental_default_s`. Absent when the family plans its own
   * length for an instrumental (yue2.cpp composes the score first).
   */
  instrumental_default_s?: number | null;
  /**
   * Our pick for the default model of its task kind (`"preferred": true` in
   * custom.json). Catalogue order cannot express it: the list is grouped by
   * family, and a model installed later can sit above the one that actually
   * works best — which is how FireRedTTS3 became the default the day it was
   * installed, despite emitting fragments. See `preferredModel` in the app.
   */
  preferred?: boolean;
}

/** One way to run a model — see `ModelInfo.engines`. */
export interface ModelEngine {
  /** "audiocpp" or a dedicated engine's id ("yue2cpp"). */
  id: string;
  /** Ready to run right now: engine binary and its weights both present. */
  available: boolean;
  /** Why it is not available; null when it is. */
  reason?: string | null;
  /** The engine the composer picks first for this model. */
  default?: boolean;
}

/**
 * A dedicated engine's own weight package — see `ModelInfo.native_package`.
 *
 * `bytes_present` is what the progress line can start from; `files` is what
 * the error can name when only half of it is there.
 */
export interface NativePackageInfo {
  installed: boolean;
  bytes_total: number;
  bytes_present: number;
  files: { name: string; bytes: number; present: boolean }[];
  /** Where the files live (or would, before the first download). */
  dir: string;
  /** The engine binary itself is on disk too. */
  engine_binary: boolean;
  /** The job downloading it right now. Without it a row that remounts (a tab
   *  switch, a fresh load) showed "下载" next to a download already running. */
  active_job_id?: string | null;
}

/** POST /api/models/yue2/native-package/download — optional pasted links. */
export const nativePackageDownloadSchema = z.object({
  urls: z.array(z.string().min(1).max(2048)).max(8).nullish(),
  /** Which quant to fetch; the saved choice when omitted. */
  backbone: z.enum(["bf16", "q8_0", "q6_k", "q5_k_m"]).nullish(),
});

/**
 * A saved voice: a name plus the thing that makes a model speak in it.
 *
 * Two kinds, distinguished by `kind`, because they are not interchangeable at
 * generation time — one becomes `--voice-ref`, the other `--voice-id`:
 *
 *   "clone"   — a reference clip on disk the user supplied. Portable across
 *               any family that declares supports.voice_reference.
 *   "builtin" — a name from one family's own voice list (spec.voice_ids), so
 *               it only means anything to that model. `model_id` records which.
 *
 * Saved rather than re-picked per generation because a voice is the unit
 * people reuse: a character keeps their voice across a whole script.
 */
export interface Voice {
  id: string;
  name: string;
  kind: "clone" | "builtin";
  created_at: string;
  /** `clone`: served path to the reference clip. Null for `builtin`. */
  reference_file?: string | null;
  /** `builtin`: audio.cpp's --voice-id value. Null for `clone`. */
  voice_id?: string | null;
  /** The model this voice speaks through. For a `builtin` it is the family
   *  whose voice list the name came from, since the name is meaningless to
   *  any other. For a `clone` it is the family the clip was saved against:
   *  the clip itself would work anywhere, but a voice is what the UI picks,
   *  and the model falls out of it rather than being chosen alongside it.
   *  Null only for clones saved before voices carried a model. */
  model_id?: string | null;
  /** Free-text note — accent, age, character, wherever the clip came from.
   *  Also the description a generated avatar is drawn from. */
  notes?: string | null;
  /** Served URL of a generated avatar (`/artwork/<file>.png`), or null. */
  artwork?: string | null;
  /** What this voice is for. `"speech"` reads lines; `"singing"` is a clip of
   *  someone singing, meant for a voice-conversion model. The stored artifact
   *  is the same either way — a reference clip — so the field only decides
   *  which panel lists it, never whether a model can use it. Older rows read
   *  as `"speech"`. */
  purpose?: "speech" | "singing";
  /** How the user got this voice: a clip they supplied (`clone`), a checkpoint
   *  from a written description (`design`), a `.audream-voice.json` from
   *  another machine (`import`), or one model's preset (`builtin`). Shown as
   *  the second badge; older rows read as `clone`. */
  origin?: "clone" | "design" | "import" | "builtin";
  /** How many library sounds were read in this voice — single-voice reads and
   *  conversions, the same set `GET /api/sounds?voice_id=` returns. */
  read_count?: number;
  /** `clone`: the clips this voice is made from, oldest first. With one,
   *  `reference_file` is that clip; with several, it is all of them joined.
   *  Always empty for `builtin`. */
  samples?: VoiceSample[];
}

/** One clip a clone voice was made from. */
export interface VoiceSample {
  id: string;
  /** Exact speech in this clip; null for older voices or an unknown transcript. */
  reference_text?: string | null;
  /** Served path, `/files/<name>`. */
  file: string;
  /** Null for the clip of a voice saved before voices held several. */
  duration_s: number | null;
  created_at: string;
}

export interface AudioCppCatalogEntry {
  id: string;
  name: string;
  vendor: string;
  description: string;
  /** What this model is for, as short tags — see `ModelInfo.use_cases`. */
  use_cases: string[];
  license: LicenseInfo;
  verified: boolean;
  always_on: boolean;
  enabled: boolean;
  /** True when this model's weights are already on this machine. Weights are
   *  shared by every profile while the enable list is per-profile, so presence
   *  on disk enables the model everywhere — the toggle has nothing left to do
   *  and the row says so instead. */
  on_disk: boolean;
  /** What kind of model this is, for the Models page's search/filter. */
  category: "sfx" | "music" | "voice" | "utility";
  /** "custom" means it came from the user's own `models/custom.json` rather
   *  than the shipped catalog — always on, never verified by us. */
  source: "builtin" | "custom";
  /** The hub a download would use right now, after the user's preference and
   *  this entry's mirror registration are resolved. May differ from the
   *  preference for a model published on one hub only. */
  download_source: "modelscope" | "hf" | "hf-mirror";
  /** Whether this model is published on both hubs, so the preference can pick
   *  between them. False for a single-source model. */
  mirror: boolean;
  /** The package this entry resolves to on disk (folder + patterns), shared
   *  by any twin registration of the same model. Not for display. */
  weights_key: string;
}

export interface HealthStatus {
  status: "ok";
  version: string;
  device: string;
  gpu_name?: string | null;
  vram_total_mb?: number | null;
  vram_free_mb?: number | null;
  loaded_model?: string | null;
  queue_length: number;
}

export interface Origin {
  source: Source;
  client_name?: string | null;
  client_version?: string | null;
  mcp_session_id?: string | null;
}

/** "Claude Code 1.2" for display, or null when the client didn't identify itself. */
export function originLabel(origin: Origin | null | undefined): string | null {
  if (!origin?.client_name) return null;
  return `${origin.client_name} ${origin.client_version ?? ""}`.trim();
}

/** A stable name for a class of failure. See `failure.ts` for the rules. */
export type FailureTopic =
  | "gpu_oom"
  | "host_memory"
  | "paging_file"
  | "backend_mismatch"
  | "runtime_missing"
  | "disk_full"
  | "hf_gated"
  | "hf_unreachable"
  | "download_stalled"
  | "download_truncated"
  | "model_not_installed"
  | "model_file_corrupt"
  | "timeout"
  | "no_audio"
  | "no_source_stream"
  | "queue_full"
  | "voice_transcript_missing"
  | "instruct_rejected"
  | "engine_refused"
  /** The engine on this machine accepted a request and never answered — see
   *  the stage note in `failure.ts`. Distinct from `timeout`, which is a render
   *  that ran and did not finish. */
  | "engine_unresponsive";

/** One way out of a failure: a label that states its effect and an app route. */
export interface FailureFix {
  label: string;
  to: string;
}

/**
 * What went wrong, in the user's terms, with the raw text kept whole.
 * Built by `buildFailure()` in `failure.ts` and rendered by the app's
 * `FailureCard`. `error` on the same record stays the plain message for
 * callers that only want a string.
 */
export interface Failure {
  topic: FailureTopic | null;
  /** What happened, one line. */
  title: string;
  /** Why, what to do, and what is kept. Null when unclassified. */
  hint: string | null;
  /** Up to two. */
  fixes: FailureFix[];
  /** A retry with nothing changed would fail the same way. */
  terminal: boolean;
  /** The job phase or step it failed in, when known. */
  stage: string | null;
  /** Exactly what the runtime or server said. */
  detail: string;
}

/** A failed download as it is remembered: the failure, and when. */
export interface DownloadFailure extends Failure {
  /** ISO 8601. */
  at: string;
}

export interface Job {
  id: string;
  kind: "generate" | "download" | "separate" | "speak" | "convert" | "segment" | "export" | "selftest" | "transcribe" | "design";
  status: JobStatus;
  phase: JobPhase;
  progress: number;
  message: string;
  error?: string | null;
  /** Set alongside `error` when the job failed. */
  failure?: Failure | null;
  request: Record<string, unknown>;
  result?: Record<string, unknown> | null;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  queue_position?: number | null;
  eta_s?: number | null;
  /** A download stopped with "pause" rather than "cancel": the job ends as
   *  `cancelled`, but the `.part` is kept and this says the person meant to
   *  come back to it. Only downloads set it — for a render, pause is cancel. */
  paused?: boolean;
}

export interface Sound {
  id: string;
  created_at: string;
  model: string;
  prompt: string;
  negative_prompt?: string | null;
  lyrics?: string | null;
  track_name?: string | null;
  /** The ABC score the model composed for this render, when its engine
   *  reports one (the native yue2.cpp engine). Null for everything else. */
  score?: string | null;
  /** The arrangement plan the engine wrote (acemusic.cpp's plan), when it
   *  reports one. Null for every other engine. */
  plan?: string | null;
  /** The language-model seed ACE Music actually used. With `music_tokens`,
   *  changing it marks the old arrangement state stale. */
  melody_seed?: number | null;
  /** The flow sampler ACE Music used ("ab3" / "euler"), when it was an ACE
   *  take. */
  sampler?: string | null;
  /** Whether this take carries the music codes needed to re-render the same
   *  arrangement without running the language model. */
  replayable?: boolean;
  /** Which engine rendered this, when the model offers more than one
   *  ("yue2cpp" / "audiocpp"). Null for a single-engine model. */
  engine?: string | null;
  /** Which audio-to-audio edit produced this sound from `parent_id`, or
   *  null for a plain prompt→audio render. */
  edit?: EditKind | null;
  edit_options?: EditOptions | null;
  /** The 音频处理 ops that produced this take, in the order they ran, or null
   *  for a render, a split or a stem. A take with this set is a new take in the
   *  library and deliberately not listed as a stem of its source. */
  process?: ProcessOp[] | null;
  duration_s: number;
  seed?: number | null;
  steps?: number | null;
  cfg?: number | null;
  sample_rate: number;
  channels: number;
  file: string;
  peaks: number[];
  favorite: boolean;
  tags: string[];
  name: string;
  size_bytes: number;
  session_id?: string | null;
  project_id?: string | null;
  effective_project_id?: string | null;
  source: Source;
  client?: string | null;
  parent_id?: string | null;
  /** Served URL of generated cover art (`/artwork/<file>.png`), or null when
   *  none has been made. Only music sounds get one in the app, but nothing
   *  here restricts it — the restriction is a product decision, not a shape. */
  artwork?: string | null;
  /** The saved Voice that read this sound, when there was exactly one — a
   *  single-voice speak or a voice conversion. Null for multi-voice dialogues
   *  (no one avatar is honest) and for everything that isn't speech. Lets a
   *  list show the voice's avatar where a music track would show its cover. */
  voice_id?: string | null;
  /** Which library shelf this sound belongs on. Generated sounds leave it
   *  null (their model answers that); an imported file has no model to ask,
   *  so the importer names the shelf. */
  category?: "voice" | "music" | "sfx" | null;
  /** Scores read from parts of this take ("audio to score" on a range), oldest
   *  first. Only the detail read fills this in — a list row does not carry
   *  them, and there are at most three. The take's own score is `score`. */
  scores?: SoundScore[];
  /**
   * This take still carries the codec stream its engine sung it from, so the
   * same native engine can go on singing from it (see "extend" on
   * `yue2Native.ts`). False for anything audio.cpp rendered — that path has no
   * stream to keep — and for takes older than the stream being written down.
   *
   * Read-only and derived: it answers "can this take be continued at all",
   * which the app needs before it offers a model whose only way to extend is
   * that stream.
   */
  stream?: boolean;
}

/** One score read off a stretch of a take — see the `sound_scores` table. */
export interface SoundScore {
  id: string;
  sound_id: string;
  created_at: string;
  /** The stretch of the take this was read from, in seconds. */
  start_s: number;
  end_s: number;
  /** The score, as ABC — the same text `score` holds for a sung take. */
  abc: string;
  /** Which transcriber wrote it ("sheetsage2"), for a later reader's sake. */
  engine?: string | null;
}

export interface McpCall {
  id: string;
  ts: string;
  tool: string;
  status: "running" | "ok" | "error";
  client_name?: string | null;
  client_version?: string | null;
  session_id?: string | null;
  transport: "http" | "stdio";
  args: Record<string, unknown>;
  duration_ms?: number | null;
  error?: string | null;
  job_id?: string | null;
  sound_ids: string[];
  trace_id?: string | null;
}

export interface McpClient {
  name: string;
  version?: string | null;
  calls: number;
  errors: number;
  sounds: number;
  sessions: number;
  first_seen: string;
  last_seen: string;
  active: boolean;
}

export interface McpToolInfo {
  name: string;
  title?: string | null;
  description: string;
  calls: number;
}

export interface OtelStatus {
  enabled: boolean;
  installed: boolean;
  endpoint?: string | null;
  source: "env" | "settings" | "none";
  service_name: string;
  error?: string | null;
}

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  files: string[];
  installed_at: Record<string, string>;
}

export interface SkillTarget {
  id: string;
  label: string;
  path: string;
  exists: boolean;
}

export interface McpStatus {
  endpoint: string;
  stdio_command: string;
  server_name: string;
  server_version: string;
  tools: McpToolInfo[];
  clients: McpClient[];
  calls_total: number;
  errors_total: number;
  sounds_total: number;
  calls_24h: number;
  last_call_at?: string | null;
  active_sessions: number;
  otel: OtelStatus;
  skills: SkillInfo[];
  skill_targets: SkillTarget[];
}

export interface SkillInstallResult {
  target: string;
  dest: string;
  installed: string[];
}

export interface Session {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  sound_count: number;
  project_id?: string | null;
}

export interface Project {
  id: string;
  name: string;
  created_at: string;
  /** The user's own memo on the project. Null when they never wrote one. */
  notes?: string | null;
  sound_count: number;
}

export interface SoundPage {
  items: Sound[];
  total: number;
}

export interface TagCount {
  tag: string;
  count: number;
}

/* --------------------------------------------------------------- validators */

const originSchema = z.object({
  source: z.enum(["app", "api", "mcp"]).default("api"),
  client_name: z.string().nullish(),
  client_version: z.string().nullish(),
  mcp_session_id: z.string().nullish(),
});

/**
 * Tag hygiene, applied once here so the library never accumulates
 * near-duplicates ("Door", "door ", "door") that fragment filtering.
 * Order is preserved rather than sorted — the caller's first mention wins.
 */
function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Which stems to keep out of a split, and what happens to the rest.
 *
 * Optional everywhere it appears: omitted means the whole set, which is what
 * every caller sent before choosing existed. See `stems.ts` for the matching
 * rules and for why "merge" is a different edit from "discard" rather than a
 * tidier spelling of it.
 */
export const stemSelectionSchema = z.object({
  keep: z.array(z.string().min(1).max(40)).max(16).default([]),
  rest: z.enum(["discard", "merge"]).default("discard"),
});

export type StemSelectionRequest = z.infer<typeof stemSelectionSchema>;

export const generateRequestSchema = z.object({
  model: z.string(),
  /**
   * What to make, in words. Empty is allowed when the request carries content
   * of its own — an edit, a plan, a score, or lyrics; see the `superRefine`
   * below.
   *
   * An edit continues a sound that already exists, so the words are a
   * preference rather than a requirement: audio.cpp renders ACE-Step with an
   * empty caption (checked against 0.9.7: `--text ""` produces audio, not an
   * error), and the native YuE2 engine takes a blank style on a continuation
   * because the source's own semantic stream fixes the melody. Measured on a
   * bright, bassless 3.5 s phrase, the empty caption is also the *closer* one:
   * it stays in the source's key, where a descriptive caption pulled ACE-Step
   * a whole tone away and added 27 dB of bass it never had.
   *
   * A score or a lyric sheet is the same situation from the other end: YuE2
   * sings a supplied ABC score with no caption at all (measured: a four-bar
   * D-minor score rendered 20 s that stayed on D/F/A), so "here is the music,
   * pick your own instruments" is a legitimate request.
   */
  prompt: z.string().max(2000),
  negative_prompt: z.string().nullish(),
  duration_s: z.number().gt(0).max(600).default(5.0),
  seed: z.number().int().min(0).max(2 ** 31 - 1).nullish(),
  steps: z.number().int().min(1).max(500).nullish(),
  cfg: z.number().min(0).max(30).nullish(),
  /** Lyrics for a lyrics-conditioned vocal model (ACE-Step). Ignored by
   *  models that don't declare supports.lyrics. */
  lyrics: z.string().max(4000).nullish(),
  track_name: z.string().max(200).nullish(),
  /** Which engine to run, for a model that offers more than one (see
   *  `ModelInfo.engines`). Unknown values are refused rather than ignored: a
   *  request that silently ran on another engine would render with different
   *  weights than the picker named. */
  engine: z.enum(["audiocpp", "yue2cpp", "acemusic"]).nullish(),
  /** An ABC score to sing, for an engine that accepts one. Empty lets the
   *  model compose it. Capped well above a song's score (the engine's own
   *  planning budget is 4096 tokens). */
  score: z.string().max(32_000).nullish(),
  /** Score mode: melody + chords, melody only, or none. Only the native YuE2
   *  engine reads all three; acemusic.cpp reads "off" as no score and anything
   *  else as "write a score". */
  cot: z.enum(["full", "melody", "off"]).nullish(),
  /** A written arrangement plan to follow (acemusic.cpp's plan). Empty lets
   *  the engine write one; an explicit bpm/keyscale/timesignature/duration
   *  wins over the matching field inside it. */
  plan: z.string().max(16_000).nullish(),
  /** Let the model decide the length instead of rendering `duration_s`.
   *
   *  Two readings, both driven by the model's own catalog entry: a family that
   *  plans its length is sent none, and one whose length must be positive gets
   *  a budget worked out from the lyrics. A model that supports neither
   *  ignores the flag, exactly as before. Edits keep their own target. */
  auto_duration: z.boolean().nullish(),
  /** How adventurous the composed melody is (yue2.cpp's
   *  `abc_sampling.temperature`). Null keeps the engine's own default. */
  abc_temperature: z.number().min(0.1).max(2).nullish(),
  /** Seed for the composition stage, separate from `seed` (the performance):
   *  lock it to keep the melody while a new seed changes the singing. */
  melody_seed: z.number().int().min(0).max(2 ** 31 - 1).nullish(),
  /**
   * The chords the composed score is held to (yue2.cpp's `harmony`).
   *
   * Only chord symbols are steered — every note, and where a symbol stands,
   * stay the planner's. `chords` maps a section name, as the plan's `% name`
   * line spells it, to the symbols that section cycles; `"*"` covers sections
   * with no list of their own. The engine refuses a symbol that does not open
   * on its own root, so the model layer drops those before sending.
   */
  harmony: z
    .object({
      chords: z
        .record(z.string().max(40), z.array(z.string().max(24)).max(64))
        .nullish(),
      /** Logits against a chord the recent bars already used. */
      strength: z.number().min(0).max(64).nullish(),
      /** Logits for a chord root outside the key the plan is in. */
      outside_bonus: z.number().min(0).max(64).nullish(),
      /** Logits against a section copying the previous section's opening. */
      section_strength: z.number().min(0).max(64).nullish(),
      /** Section names the plan must write, in order. */
      follow: z.array(z.string().max(40)).max(64).nullish(),
    })
    .nullish(),
  /**
   * Sampling of the audio-codes stage (yue2.cpp's `semantic_sampling`).
   *
   * Anything left null keeps the checkpoint's own preset
   * (`1.0 / 0.95 / 100 / 1.2 / 50 / 200`). The window is capped at 100 by the
   * protocol itself, so a larger value would be refused by the engine.
   */
  semantic_sampling: z
    .object({
      temperature: z.number().min(0).max(5).nullish(),
      top_p: z.number().min(0.01).max(1).nullish(),
      top_k: z.number().int().min(1).max(1000).nullish(),
      repetition_penalty: z.number().min(0.01).max(4).nullish(),
      penalty_window: z.number().int().min(1).max(100).nullish(),
      min_tokens: z.number().int().min(0).max(4000).nullish(),
    })
    .nullish(),
  /** An existing library sound to edit rather than render from scratch.
   *  Requires `edit`; the model must declare `supports.<edit>`. The result is
   *  stored as a new sound with `parent_id` pointing back here. */
  source_sound_id: z.string().nullish(),
  /** Re-render this earlier ACE Music take from its saved music codes, with
   *  the seed/steps/sampler on this request. Only honoured when the model,
   *  engine, style, lyrics, plan, score and arrangement seed still match. */
  replay_sound_id: z.string().nullish(),
  /** Which audio-to-audio route to run on `source_sound_id`:
   *    "extend"  — continue the source to `duration_s` total seconds
   *    "cover"   — re-render it in the style of `prompt` (length locked to source)
   *    "repaint" — regenerate `edit_options.repaint_start_s..repaint_end_s` */
  edit: z.enum(EDIT_KINDS).nullish(),
  edit_options: editOptionsSchema.nullish(),
  /**
   * Extra per-request model options, by audio.cpp's own key names
   * (`--request-option k=v`): the workbench's family-specific knobs, such as
   * ACE-Step's `shift`. A family that does not list a key ignores it — the
   * binary accepts unknown keys silently — so callers are expected to send
   * only what the model's `params` advertise.
   */
  request_options: z.record(z.string(), z.union([z.string(), z.number()])).nullish(),
  variations: z.number().int().min(1).max(4).default(1),
  tags: z.array(z.string()).default([]).transform(normalizeTags),
  session_id: z.string().nullish(),
  project_id: z.string().nullish(),
  origin: originSchema.nullish(),
  /**
   * Split what this renders, before the job reports done.
   *
   * For "give me the drums from a beat like this": the render is a means to
   * the stems, so the two steps are one request rather than a generation the
   * caller has to notice finishing and then split by hand. The job's `sounds`
   * are the stems that were asked for; the mix they came from stays in the
   * library as their parent, under `sources`.
   */
  separate: stemSelectionSchema
    .extend({ model: z.string().nullish() })
    .nullish(),
}).superRefine((req, ctx) => {
  if (req.edit && !req.source_sound_id) {
    ctx.addIssue({ code: "custom", path: ["source_sound_id"], message: `edit "${req.edit}" needs source_sound_id.` });
  }
  if (req.source_sound_id && !req.edit) {
    ctx.addIssue({ code: "custom", path: ["edit"], message: "source_sound_id needs an edit kind." });
  }
  if (req.edit === "repaint") {
    const o = req.edit_options;
    if (o?.repaint_start_s == null || o?.repaint_end_s == null || o.repaint_end_s <= o.repaint_start_s) {
      ctx.addIssue({ code: "custom", path: ["edit_options"], message: "repaint needs repaint_start_s < repaint_end_s." });
    }
  }
  // A request that carries content of its own may run with no words: an edit
  // continues a sound (see `prompt`), a plan is a rewritten style and
  // arrangement, a score says what to play, and a lyric sheet says what to
  // sing. A generation with none of them still has nothing to go on, so it
  // keeps the old requirement — checked here rather than on the field so the
  // cases can differ.
  if (
    !req.prompt.trim() &&
    !req.edit &&
    !req.plan?.trim() &&
    !req.score?.trim() &&
    !req.lyrics?.trim()
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["prompt"],
      message:
        "A generation needs a prompt, an arrangement plan, a score or lyrics. Only an edit (extend, cover, repaint) can run with none of them.",
    });
  }
});

export type GenerateRequest = z.infer<typeof generateRequestSchema>;

/**
 * Per-request knobs for one model family, by that family's own option names.
 *
 * Values are strings because that is what `--request-option key=value` takes;
 * typing them per family would mean re-declaring audio.cpp's parameter table in
 * Zod, and the table already exists (models/params.ts). Unknown keys are
 * accepted rather than rejected: the binary ignores what it doesn't know, and
 * a model added upstream shouldn't need a schema change here to be driveable.
 */
export const requestOptionsSchema = z.record(z.string().max(60), z.string().max(2000));

/** Split an existing library Sound into stems (vocals/drums/bass/other, or
 *  whatever the loader family produces) via audio.cpp's `--task sep`. No
 *  prompt/duration/seed — those only mean something for `--task gen`. */
export const separateRequestSchema = z.object({
  model: z.string(),
  source_sound_id: z.string(),
  /** Keep only some of what comes out. Omit for all of it. */
  stems: stemSelectionSchema.nullish(),
});

export type SeparateRequest = z.infer<typeof separateRequestSchema>;

/**
 * Repaint a window of an existing library sound.
 *
 * The same route as `generate` with `edit: "repaint"`, offered as its own
 * request because the caller that wants it — the waveform editor, with a
 * range highlighted — knows the window and nothing else. Everything the model
 * needs besides the window (which model, how long the result is, the words
 * that were being sung) is inherited from the source rather than asked for
 * again, since a repaint that changed the track's length or lyrics would not
 * be a repaint.
 */
export const repaintRequestSchema = z.object({
  source_sound_id: z.string(),
  /** The window to regenerate, in source seconds. */
  start_s: z.number().min(0),
  end_s: z.number().min(0),
  /** What should be there instead. Omit to keep the source's own prompt —
   *  "the same thing, another way", which is what a reroll of a bad bar is. */
  prompt: z.string().max(2000).nullish(),
  /** Overrides the source's lyrics for the whole render. Omit to keep them. */
  lyrics: z.string().max(4000).nullish(),
  /** A specific repaint-capable model. Omit to let the server pick: the
   *  source's own model if it can, otherwise a ready one that can. */
  model: z.string().nullish(),
  /** How far the new material may drift from what was there. */
  strength: z.number().min(0).max(1).nullish(),
  mode: z.enum(["balanced", "conservative", "aggressive"]).nullish(),
  seed: z.number().int().min(0).max(2 ** 31 - 1).nullish(),
  variations: z.number().int().min(1).max(4).default(1),
  session_id: z.string().nullish(),
  project_id: z.string().nullish(),
  origin: originSchema.nullish(),
}).superRefine((req, ctx) => {
  if (req.end_s <= req.start_s) {
    ctx.addIssue({ code: "custom", path: ["end_s"], message: "end_s must be greater than start_s." });
  }
});

export type RepaintRequest = z.infer<typeof repaintRequestSchema>;

/**
 * One speaker's turn in a script.
 *
 * A single-voice read is just a one-line script, so there is no separate
 * single-speaker request shape — the studio sends one line, a dialogue sends
 * several. `voice_id` refers to a saved Voice, not to audio.cpp's --voice-id;
 * resolving which of those it becomes is the service's job.
 */
export const scriptLineSchema = z.object({
  /** Saved Voice id, or null for the model's default voice. */
  voice_id: z.string().nullish(),
  text: z.string().min(1).max(20000),
  /** Display name for the speaker in the UI ("Narrator", "Ada"). Carried so a
   *  dialogue reads back the way it was written; not sent to the model. */
  speaker: z.string().max(80).nullish(),
  /** The TTS model this line is read on, when it differs from the request's
   *  — a dialogue between voices made on different families. Null or absent
   *  reads it on the request's `model`. */
  model: z.string().nullish(),
});

export type ScriptLine = z.infer<typeof scriptLineSchema>;

/**
 * Speak a script through a `--task tts` model.
 *
 * Multi-speaker dialogue is `lines.length > 1` with differing voice_ids: each
 * line is synthesised on its own and the results are concatenated, which is
 * what lets one dialogue mix voices from different families. `gap_s` is the
 * silence inserted between turns.
 */
export const speakRequestSchema = z.object({
  model: z.string(),
  lines: z.array(scriptLineSchema).min(1).max(200),
  seed: z.number().int().min(0).max(2 ** 31 - 1).nullish(),
  steps: z.number().int().min(1).max(500).nullish(),
  cfg: z.number().min(0).max(30).nullish(),
  /** Silence between consecutive lines, in seconds. */
  gap_s: z.number().min(0).max(5).default(0.4),
  /** `--load-option key=value` pairs, e.g. PocketTTS' `language`. */
  load_options: z.record(z.string(), z.string()).default({}),
  /** `--request-option key=value` pairs from the model family's own parameter
   *  list — how the read is shaped. See models/params.ts. */
  request_options: requestOptionsSchema.nullish().transform((v) => v ?? {}),
  name: z.string().max(200).nullish(),
  tags: z.array(z.string()).default([]).transform(normalizeTags),
  session_id: z.string().nullish(),
  project_id: z.string().nullish(),
  origin: originSchema.nullish(),
});

export type SpeakRequest = z.infer<typeof speakRequestSchema>;

/**
 * One utterance streamed as it is generated — `POST /api/speak/stream`.
 *
 * The same inputs as a single `/api/speak` line, minus what can't apply to a
 * live read: no multi-line script, no `load_options` (a weights variant is
 * chosen at load time). `format` picks the wire shape; `save` also writes the
 * finished audio to the library.
 */
export const speakStreamRequestSchema = z.object({
  model: z.string(),
  text: z.string().min(1).max(5000),
  voice_id: z.string().nullish(),
  format: z.enum(["sse", "pcm"]).default("sse"),
  seed: z.number().int().min(0).max(2 ** 31 - 1).nullish(),
  steps: z.number().int().min(1).max(500).nullish(),
  cfg: z.number().min(0).max(30).nullish(),
  request_options: requestOptionsSchema.nullish().transform((v) => v ?? {}),
  save: z.boolean().default(false),
  name: z.string().max(200).nullish(),
  tags: z.array(z.string()).default([]).transform(normalizeTags),
  project_id: z.string().nullish(),
});

export type SpeakStreamRequest = z.infer<typeof speakStreamRequestSchema>;

/** Re-voice an existing library sound through a `--task vc` model. */
export const convertRequestSchema = z.object({
  model: z.string(),
  source_sound_id: z.string(),
  /** Saved Voice to convert *to*. Must be a "clone" voice: voice conversion
   *  needs reference audio, and a builtin name gives the model nothing to
   *  match against. */
  voice_id: z.string(),
  seed: z.number().int().min(0).max(2 ** 31 - 1).nullish(),
  /** Convert only this stretch of the source, in seconds. Absent on both ends
   *  means the whole take; a long take is cut into segments this way rather
   *  than converted whole, because the engines cap one run at their own
   *  duration (Seed-VC 60 s). */
  source_start_s: z.number().min(0).nullish(),
  source_end_s: z.number().min(0).nullish(),
  /**
   * What to do with the source's pitch, for a model that offers both.
   *
   * "melody" keeps the source's melody (audio.cpp's `svc` route), "fit" moves
   * it into the reference voice's range (`vc`). Measured on one sung phrase
   * through Seed-VC: "fit" moved it 7.6 semitones, "melody" none at all — so
   * this is a musical choice, not a technical one, and it cannot be made in
   * the catalogue. Absent means the model's own single mode.
   */
  pitch_mode: z.enum(["melody", "fit"]).nullish(),
  /** What a melody-rewriting model should sing: the source is the melody, this
   *  is the new text (audio.cpp's yingmusic_singer_plus). Absent for every
   *  model that only re-voices what the source already says. */
  lyrics: z.string().max(4000).nullish(),
  /** The transcript of the reference clip, for families that read it (YingMusic
   *  uses it to line the reference up with its own text). */
  reference_text: z.string().max(4000).nullish(),
  /** Per-conversion knobs the model declares (audio.cpp `--request-option`):
   *  `num_inference_steps`, `similarity_guidance_scale`, `semitone_shift` and
   *  so on. Only what the caller changed is sent; the family's own defaults
   *  stay in its spec. */
  request_options: z.record(z.string(), z.union([z.string(), z.number()])).nullish(),
  session_id: z.string().nullish(),
  project_id: z.string().nullish(),
  origin: originSchema.nullish(),
});

export type ConvertRequest = z.infer<typeof convertRequestSchema>;

const referenceTextSchema = z.string().max(20000).nullish();

export const voiceCreateSchema = z.object({
  name: z.string().min(1).max(120),
  kind: z.enum(["clone", "builtin"]).default("clone"),
  /** builtin only: audio.cpp's --voice-id value. */
  voice_id: z.string().max(120).nullish(),
  /** The model this voice speaks through — required in the UI for both kinds,
   *  nullish here so a clone saved before the tie still validates. */
  model_id: z.string().nullish(),
  notes: z.string().max(2000).nullish(),
  /** clone only: id of a library sound to use as the reference clip, as an
   *  alternative to uploading one. Lets a generated read become a voice. */
  source_sound_id: z.string().nullish(),
  reference_text: referenceTextSchema,
  /** See `Voice.purpose`. Defaults to a reading voice, which is what every
   *  caller that predates the field meant. */
  purpose: z.enum(["speech", "singing"]).default("speech"),
  /** See `Voice.origin`. The endpoints that make a voice for a reason (the
   *  design preview, an import) set it themselves; a plain create is a clip
   *  the caller supplied. */
  origin: z.enum(["clone", "design", "import", "builtin"]).default("clone"),
  /** clone only: clean the clip up before saving — DC offset out, silence cut
   *  off both ends, an over-full-scale peak pulled back. Never boosts or
   *  re-tones it. Off by default so an API caller gets their bytes verbatim. */
  tidy: z.boolean().default(false),
});

export type VoiceCreate = z.input<typeof voiceCreateSchema>;

/** The knobs a designed voice is built from. `any` means "leave it to the
 *  description" rather than "a random one": the instruction omits that trait
 *  and the model infers it from what is written. */
export const VOICE_DESIGN_GENDERS = ["male", "female", "any"] as const;
export const VOICE_DESIGN_AGES = ["child", "teen", "young", "adult", "senior", "any"] as const;
export const VOICE_DESIGN_PITCHES = ["low", "mid", "high"] as const;
export const VOICE_DESIGN_RATES = ["slow", "normal", "fast"] as const;
export const VOICE_DESIGN_TONES = ["calm", "warm", "lively", "steady", "serious", "excited"] as const;

/**
 * Make a voice out of words: no clip, no recording.
 *
 * The fields are the traits audio.cpp's `vdes` task lets a design checkpoint
 * read (`--instruct`); the server composes them into one instruction, so the
 * same form always produces the same sentence and the wording lives in one
 * place. `description` is free text appended last — it is the part a person
 * actually writes.
 */
export const voiceDesignRequestSchema = z.object({
  model_id: z.string().min(1),
  gender: z.enum(VOICE_DESIGN_GENDERS).default("any"),
  age: z.enum(VOICE_DESIGN_AGES).default("any"),
  pitch: z.enum(VOICE_DESIGN_PITCHES).nullish(),
  rate: z.enum(VOICE_DESIGN_RATES).nullish(),
  tone: z.enum(VOICE_DESIGN_TONES).nullish(),
  /** Free text: the timbre, the character, an accent, a use. */
  description: z.string().trim().max(600).default(""),
  /** Words the designed voice reads in the sample. Omitted uses the built-in
   *  script (server/src/audio/voiceDesign.ts), which is what keeps two designs
   *  comparable. */
  text: z.string().trim().min(1).max(600).nullish(),
  seed: z.number().int().min(0).max(2 ** 32 - 1).nullish(),
  steps: z.number().int().min(1).max(200).nullish(),
  cfg: z.number().min(0).max(10).nullish(),
});

export type VoiceDesignRequest = z.infer<typeof voiceDesignRequestSchema>;

/**
 * Saving a design: the preview already holds the audio and everything that
 * made it, so the only new thing is the name. Nothing else is taken from the
 * client — a description sent back would have to be trusted to match the
 * sample it did not hear.
 */
export const voiceDesignSaveSchema = z.object({
  preview_id: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  notes: z.string().max(2000).nullish(),
});

export type VoiceDesignSave = z.infer<typeof voiceDesignSaveSchema>;

/** Copy a model's preset voices into the library — one row per `voice_ids`
 *  entry, skipping any already there. */
export const voiceImportBuiltinSchema = z.object({
  model_id: z.string().min(1),
});

export type VoiceImportBuiltin = z.infer<typeof voiceImportBuiltinSchema>;

/** Add a clip to an existing clone voice from a library sound. (An upload
 *  from disk is a raw WAV body on the same route instead.) */
export const voiceSampleCreateSchema = z.object({
  source_sound_id: z.string(),
  reference_text: referenceTextSchema,
  tidy: z.boolean().default(false),
});

/**
 * A voice as a file you can carry to another machine: `.audream-voice.json`.
 *
 * JSON with the clips inlined as base64 WAV rather than a zip, because the
 * server has no zip dependency and a voice is at most a few megabytes of
 * clips. The joined reference is not carried — it is rebuilt from the clips
 * on import — and nor is the avatar, which is redrawn from the notes.
 */
export const voiceExportSchema = z.object({
  // The pre-rename spelling still imports: a file exported from an older build
  // is the same JSON with a different tag.
  format: z.union([z.literal("audream-voice"), z.literal("soundbox-voice")]),
  version: z.literal(1),
  exported_at: z.string().nullish(),
  voice: z.object({
    name: z.string().min(1).max(120),
    kind: z.enum(["clone", "builtin"]),
    voice_id: z.string().max(120).nullish(),
    model_id: z.string().nullish(),
    notes: z.string().max(2000).nullish(),
    /** A singing voice survives the round trip; a file exported before this
     *  field reads as a reading voice. */
    purpose: z.enum(["speech", "singing"]).nullish(),
  }),
  samples: z
    .array(z.object({
      wav_base64: z.string().min(1),
      duration_s: z.number().nullish(),
      reference_text: referenceTextSchema,
    }))
    .max(5)
    .default([]),
});

export type VoiceExport = z.infer<typeof voiceExportSchema>;

export const voicePatchSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  notes: z.string().max(2000).nullish(),
  /** Move a voice between the reading and singing shelves without touching
   *  its clips. */
  purpose: z.enum(["speech", "singing"]).optional(),
  /** Update transcripts by sample id, without changing the audio or its order. */
  samples: z.array(z.object({ id: z.string(), reference_text: referenceTextSchema }))
    .max(5).optional(),
});

export type VoicePatch = z.infer<typeof voicePatchSchema>;

export const soundPatchSchema = z.object({
  name: z.string().nullish(),
  favorite: z.boolean().nullish(),
  tags: z.array(z.string()).nullish(),
  project_id: z.string().nullish(),
  /** An edited ABC score for this take. Same cap as `generateRequestSchema.score`:
   *  well above any real song. `null` (or whitespace-only) clears the score. */
  score: z.string().max(32_000).nullish(),
});

export type SoundPatch = z.infer<typeof soundPatchSchema>;

export const sessionPatchSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  project_id: z.string().nullish(),
});

export type SessionPatch = z.infer<typeof sessionPatchSchema>;

export const projectPatchSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  /** An empty string clears the note (the database stores null for both). */
  notes: z.string().max(2000).nullish(),
});

/* ---------------------------------------------------------------- profiles */

/** Create and rename take the same body: a display name. The id is derived
 *  from it once, at creation, and never changes — see `profiles.ts`. */
export const profileNameSchema = z.object({ name: z.string().min(1).max(60) });

/* ----------------------------------------------------------------- stories */

/**
 * Which of the two builders a story belongs to.
 *
 * "script" is the Script Builder — words first, a cast, a script beside the
 * timeline. "music" is the Music Builder — a prompt, takes, and clips you
 * arrange. Chosen when the story is created rather than guessed afterwards
 * (see `Story.studio` for the guess, which is still what the shelf's filters
 * read), because the choice decides which tool opens and an empty story has
 * nothing to guess from.
 */
export const storyBuilderSchema = z.enum(["script", "music"]);
export type StoryBuilder = z.infer<typeof storyBuilderSchema>;

export const storyPatchSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  project_id: z.string().nullish(),
  /** The story's default delivery, applied to every line without its own. */
  request_options: requestOptionsSchema.optional(),
  /** Only meaningful on create; a story does not change tools afterwards. */
  builder: storyBuilderSchema.optional(),
});

export type StoryPatch = z.infer<typeof storyPatchSchema>;

/**
 * A new line in a story.
 *
 * Everything is optional because the useful gesture is "give me an empty line
 * to type into" — a segment with no text, no voice and no audio is a valid
 * state that exists for as long as it takes to write it. `position` omitted
 * means append.
 */
/** The most notes one clip keeps. A dense four-minute piano part is a few
 *  thousand; past this a "take" is a file someone should import elsewhere. */
export const MAX_CLIP_NOTES = 10000;

/**
 * The notes a MIDI take was rendered from, kept on the clip it became.
 *
 * Without this a placed take is only its WAV, and fixing one wrong note means
 * playing the whole phrase again. With it the clip can be reopened in the
 * piano roll, edited, and rendered again into the same place.
 *
 * Both clips a take produces carry it: the dry render (`role: "dry"`) and the
 * ACE-Step cover of it (`role: "cover"`). They share a `take_id`, which is how
 * one finds the other. Not a segment id, because undo and redo recreate clips
 * under new ids and a link by id would point at a clip that no longer exists.
 */
export const clipMidiSchema = z.object({
  /** Seconds from the start of the take, the same shape the roll edits. */
  notes: z
    .array(
      z.object({
        note: z.number().int().min(0).max(127),
        velocity: z.number().min(0).max(1),
        start_s: z.number().min(0).max(3600),
        duration_s: z.number().gt(0).max(600),
      }),
    )
    .min(1)
    .max(MAX_CLIP_NOTES),
  /** The roll's tempo, for its bar grid. The notes are in seconds either way. */
  bpm: z.number().min(20).max(240).optional(),
  /** The dry synth preset the take was rendered with (lib/midi INSTRUMENTS). */
  instrument: z.string().min(1).max(64),
  /** What the cover asked for. Null on a take only ever placed dry. */
  cover: z
    .object({
      prompt: z.string().max(2000),
      strength: z.number().min(0).max(1),
    })
    .nullish(),
  role: z.enum(["dry", "cover"]).default("dry"),
  /** Shared by the dry clip and its cover. */
  take_id: z.string().min(1).max(64),
});

export type ClipMidi = z.infer<typeof clipMidiSchema>;

export const segmentCreateSchema = z.object({
  speaker: z.string().max(80).nullish(),
  voice_id: z.string().nullish(),
  text: z.string().max(20000).default(""),
  language: z.string().max(20).nullish(),
  track_index: z.number().int().min(-16).max(16).default(0),
  position: z.number().int().min(0).nullish(),
  start_s: z.number().min(0).nullish(),
  /** Drop an existing library sound straight onto the timeline instead of
   *  writing a line to be spoken. Not everything in a story is speech — a
   *  score bed, a door slam, a take recorded elsewhere — and re-generating
   *  something you already have would be absurd. */
  sound_id: z.string().nullish(),
  /** "pause" is a beat of silence rather than something spoken; its length is
   *  `duration_s` and it has no text, voice or audio. */
  kind: z.enum(["line", "pause"]).default("line"),
  /** A pause's length, or — with `sound_id` — how much of the sound plays.
   *  Omitted with a sound, the clip plays all of it. */
  duration_s: z.number().min(0).max(600).nullish(),
  /** How this line should be read. Omit to follow the story's default. */
  request_options: requestOptionsSchema.optional(),
  /** Clip state, the same fields a patch takes, so putting a clip back (an
   *  undone delete, a duplicate) is one call rather than a create and a fix. */
  trim_start_s: z.number().min(0).optional(),
  fade_in_s: z.number().min(0).max(60).optional(),
  fade_out_s: z.number().min(0).max(60).optional(),
  gain_db: z.number().min(-40).max(24).optional(),
  muted: z.boolean().optional(),
  /** The notes this clip was rendered from, for a MIDI take. */
  midi: clipMidiSchema.nullish(),
});

export type SegmentCreate = z.infer<typeof segmentCreateSchema>;

/** Every field a segment can be edited into, script side and timeline side
 *  alike — the card list patches text/voice, the timeline patches
 *  start_s/track_index/gain, and both go through the same endpoint. */
export const segmentPatchSchema = z.object({
  speaker: z.string().max(80).nullish(),
  voice_id: z.string().nullish(),
  text: z.string().max(20000).optional(),
  language: z.string().max(20).nullish(),
  track_index: z.number().int().min(-16).max(16).optional(),
  start_s: z.number().min(0).optional(),
  /** Point the clip at different audio, keeping where it sits and how it is
   *  trimmed. This is what a repaint lands as: the same clip in the same
   *  place, playing the take that came back. */
  sound_id: z.string().nullish(),
  muted: z.boolean().optional(),
  gain_db: z.number().min(-40).max(24).optional(),
  /** For a pause, its length. For a clip, how much of its source audio plays
   *  — shortening a clip is a smaller duration, not a new sound. */
  duration_s: z.number().min(0).max(600).optional(),
  /** How far into the source sound the clip starts. */
  trim_start_s: z.number().min(0).optional(),
  /** Seconds of fade at each end. Capped well below any clip's length; the
   *  mixdown clamps to what the clip actually has. */
  fade_in_s: z.number().min(0).max(60).optional(),
  fade_out_s: z.number().min(0).max(60).optional(),
  /** How this line should be read. An empty object clears the override and
   *  puts the line back on the story's default. */
  request_options: requestOptionsSchema.optional(),
  /** Replace the clip's notes — a re-rendered take — or null to forget them,
   *  which leaves an ordinary audio clip. */
  midi: clipMidiSchema.nullish(),
});

export type SegmentPatch = z.infer<typeof segmentPatchSchema>;

/** Reorder sends the whole new order rather than a move-this-there delta: the
 *  card list and the timeline can both reorder, and a delta applied against a
 *  list the client no longer agrees with silently scrambles the script. */
export const segmentReorderSchema = z.object({
  segment_ids: z.array(z.string()).min(1).max(500),
});

/** Speak one segment. The model and tuning live on the request rather than on
 *  the segment because they are a property of *this* take, not of the line —
 *  regenerating a line through a different model is the normal way to use
 *  this, and stamping the old choice onto the row would fight that. */
export const segmentGenerateSchema = z.object({
  model: z.string(),
  seed: z.number().int().min(0).max(2 ** 31 - 1).nullish(),
  steps: z.number().int().min(1).max(500).nullish(),
  cfg: z.number().min(0).max(30).nullish(),
  load_options: z.record(z.string(), z.string()).default({}),
  /**
   * Delivery knobs for this take, overriding both the line's stored options and
   * the story's defaults.
   *
   * Present so a caller can audition a setting without committing it to the
   * script. Omit it and the read uses what the line and story already say,
   * which is what makes re-reading a story reproduce the delivery you set.
   */
  request_options: requestOptionsSchema.optional(),
});

export type SegmentGenerate = z.infer<typeof segmentGenerateSchema>;

/** Open a library sound in the studio, optionally splitting it into stems
 *  first so each part lands on its own track. */
/**
 * A lane and the controls that belong to it.
 *
 * Separate from the clips on it because they answer different questions: a
 * clip's `muted` is "leave this line out", a track's is "I am not listening to
 * this part right now". Collapsing them would mean unmuting a track forgot
 * which of its clips you had silenced.
 */
export interface StoryTrack {
  story_id: string;
  track_index: number;
  /** Null until named; the UI falls back to the lane number. */
  name: string | null;
  muted: boolean;
  /** With any track soloed, only soloed tracks are heard. */
  soloed: boolean;
  gain_db: number;
  /** The track's insert chain, in order. Heard in the studio's timeline
   *  playback; the export mixdown is still dry. See ./devices.ts. */
  devices: DeviceSpec[];
}

/** One device as a client may send it. Loose on purpose — ids and knobs may
 *  be left out — because `normalizeChain` fills and clamps every chain before
 *  it is stored; rejecting a 1.2 mix outright would be stricter than the
 *  rack's own dials, which land at the end. */
export const deviceInputSchema = z.object({
  id: z.string().max(64).optional(),
  kind: z.enum(DEVICE_KINDS),
  bypassed: z.boolean().optional(),
  params: z.record(z.string(), z.number()).optional(),
});

export const trackPatchSchema = z.object({
  name: z.string().max(80).nullish(),
  muted: z.boolean().optional(),
  soloed: z.boolean().optional(),
  gain_db: z.number().min(-40).max(24).optional(),
  /** Replaces the whole chain; [] empties it. */
  devices: z.array(deviceInputSchema).max(MAX_DEVICES_PER_TRACK).optional(),
});

export type TrackPatch = z.infer<typeof trackPatchSchema>;

export const storyFromSoundSchema = z.object({
  sound_id: z.string(),
  separate: z.boolean().default(false),
  /** A "sep"-task model. Omit to use a ready one. */
  model: z.string().nullish(),
  /** Which stems get a lane. Omit for all of them. */
  stems: stemSelectionSchema.nullish(),
});

export const segmentSplitSchema = z.object({
  /** Where to cut, in seconds from the clip's left edge as it plays on the
   *  timeline — `trim_start_s` into its source, not the source's start. */
  at_s: z.number().gt(0),
});

/**
 * One clip on a story's timeline, reduced to the three numbers it takes to
 * draw the arrangement small.
 *
 * The shelf renders a thumbnail of every story's timeline, and it asks for up
 * to 200 stories at once — so this is deliberately not a StorySegment. No
 * text, no voice, no peaks: a lane, a start and a length is the whole picture
 * at thumbnail size, and anything else would be bytes spent on pixels nobody
 * can resolve. The keys are one letter for the same reason.
 */
export interface TimelineClip {
  /** Lane the clip sits in. */
  t: number;
  /** Start, in seconds from the top of the story. */
  s: number;
  /** Length, in seconds — as the timeline would draw it, which for a line
   *  that has been written but not yet spoken is an estimate from its word
   *  count rather than zero. */
  d: number;
}

/**
 * The reference video a story is being built against.
 *
 * One per story, and deliberately not a clip: a clip is something the story
 * *is* (it gets mixed down, exported and counted), while the video is
 * something the story is measured against. It has no audio in the mix, no
 * lane, and no part in the export.
 *
 * `start_s`/`in_s`/`out_s` are the whole trim model, and they are three
 * numbers rather than two because the video can start part-way down the
 * timeline: the band covers story seconds `[start_s, start_s + (out_s-in_s)]`
 * and shows source seconds `in_s + (t - start_s)` at story second `t`.
 */
export interface StoryVideo {
  /** Bare filename inside the data directory's `media/`. */
  filename: string;
  /** What the file was called where it came from, for the panel to show. */
  name: string;
  /** The whole file's length, seconds. `out_s` may be shorter. */
  duration_s: number;
  width: number;
  height: number;
  /** Where the band starts on the timeline, in story seconds. */
  start_s: number;
  /** Source in-point: the first second of the file that plays. */
  in_s: number;
  /** Source out-point; `(out_s - in_s)` seconds play. */
  out_s: number;
  /** The contact-sheet PNG of sampled frames, or null when none was taken —
   *  the band then draws plain. */
  sprite: string | null;
  sprite_frames: number;
  sprite_w: number;
  sprite_h: number;
  created_at: string;
}

/** Retrim, reposition or move the video's in/out. Every field is optional and
 *  each is clamped to the file's own length server-side, so a drag that runs
 *  past the end of the source lands on the end rather than failing. */
export const storyVideoPatchSchema = z.object({
  start_s: z.number().min(0).optional(),
  in_s: z.number().min(0).optional(),
  out_s: z.number().min(0).optional(),
});

export type StoryVideoPatch = z.infer<typeof storyVideoPatchSchema>;

/**
 * The contact sheet the browser drew from the video: a wide PNG of equally
 * sized frames, base64 in a JSON envelope.
 *
 * JSON rather than a raw image body because the sprite is the only image this
 * server accepts that way, and a content-type parser for `image/png` would be
 * a global registration for one route's benefit.
 */
export const storyVideoSpriteSchema = z.object({
  png: z.string().min(1),
  frames: z.number().int().min(0).max(400),
  width: z.number().int().min(0).max(4096),
  height: z.number().int().min(0).max(4096),
});

/**
 * A story: an ordered, multi-track script that persists and gets arranged.
 *
 * Where a Session is a flat run of independent generations ("what did I make
 * in this thread"), a story is a document — its lines carry a place in the
 * script *and* a place in time, are regenerated individually without losing
 * either, and outlive any single job.
 */
export interface Story {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  project_id?: string | null;
  /** The story's default delivery — the model-family knobs every line is read
   *  with unless it carries its own. */
  request_options: Record<string, string>;
  segment_count: number;
  /** The video this story is being built against, if any. Only the single-story
   *  read fills it in: the shelf draws arrangements, not films. */
  video?: StoryVideo | null;
  /** Which studio this story belongs to, guessed from what it actually
   *  contains: a spoken line (voice_id or text) makes it "voice"; otherwise
   *  the category of the models behind its clips decides "music" or "sfx".
   *  Null for an empty story, or one whose clips don't say either way. Not
   *  stored — a story is free-form audio arranging, not a form with a type
   *  field — so this is recomputed from its segments on every read. */
  studio?: "voice" | "music" | "sfx" | null;
  /** Which builder opens this story — the Script Builder or the Music
   *  Builder. Unlike `studio` this *is* stored: it is the choice made at the
   *  "new sound" door, and an empty story has no clips to guess from. Stories
   *  written before the split have no stored value, so they fall back to
   *  whatever `studio` guesses. */
  builder: StoryBuilder;
  /** Every clip's placement, for drawing the arrangement as a thumbnail.
   *  Only the list route fills this in — a story you have actually opened has
   *  the real timeline, and an agent reading over MCP has no use for a
   *  picture. Capped, so a very long story previews its opening. */
  timeline?: TimelineClip[];
}

/**
 * One line of a story, and one clip on its timeline.
 *
 * `position` (reading order in the card list) and `start_s`/`track_index`
 * (placement on the timeline) are deliberately independent: dragging a clip
 * later in time re-numbers `position` to match, since the order things happen
 * in is the order they are read in. `sound_id` is null until the line has been
 * spoken, which is the normal state for anything just typed.
 */
export interface StorySegment {
  id: string;
  story_id: string;
  position: number;
  track_index: number;
  speaker?: string | null;
  voice_id?: string | null;
  text: string;
  language?: string | null;
  sound_id?: string | null;
  kind: "line" | "pause";
  /** Offset into the source sound. With `duration_s` this trims the clip
   *  without touching the audio, so it can be lengthened again. */
  trim_start_s: number;
  /** Hydrated by the segment list so the timeline has every clip's peaks in
   *  one round trip instead of one request per visible clip. */
  sound?: Sound | null;
  start_s: number;
  duration_s?: number | null;
  /** Seconds of fade at each end of the clip. */
  fade_in_s: number;
  fade_out_s: number;
  /** This line's own delivery knobs, empty when it follows the story's. */
  request_options: Record<string, string>;
  /** The notes a MIDI take was rendered from, so the clip can be edited and
   *  rendered again. Null for every other clip, and for anything stored
   *  before clips kept notes. */
  midi: ClipMidi | null;
  muted: boolean;
  gain_db: number;
  created_at: string;
  updated_at: string;
}

export const soundEditRequestSchema = z.object({
  op: z.enum([
    "trim",
    "normalize",
    "reverse",
    "gain",
    "highpass",
    "lowpass",
    "pitch",
    "stretch",
    "denoise",
    "vocal",
    "peak",
  ]),
  start_s: z.number().min(0).nullish(),
  end_s: z.number().gt(0).nullish(),
  target_lufs: z.number().min(-40).max(0).nullish(),
  gain_db: z.number().min(-40).max(24).nullish(),
  cutoff_hz: z.number().gt(0).max(20000).nullish(),
  semitones: z.number().min(-24).max(24).nullish(),
  rate: z.number().gt(0.25).max(4.0).nullish(),
  /** `op: "denoise"` — 0..1, defaults to 0.6 server-side. */
  strength: z.number().min(0).max(1).nullish(),
});

export type SoundEditRequest = z.infer<typeof soundEditRequestSchema>;

/** One op a take was run through, as kept on the take. The id alone is enough:
 *  the library names it from the same table the dialog uses. */
export type ProcessOp = SoundEditRequest["op"];

/**
 * `POST /api/sounds/:id/process` — the 音频处理 dialog's one request.
 *
 * A chain rather than a single op, because the dialog lets several be ticked at
 * once and the take should come back once, not once per tick. `ops` are applied
 * in the order the server sorts them (see `PROCESS_ORDER`), not in the order
 * they arrive: a trim has to happen before a time-stretch, and a de-esser has
 * to see the voice before the loudness pass measures it.
 *
 * No `save` flag here: this route only ever renders a *preview*, and
 * `POST /api/sounds/:id/process/:token/save` promotes the file it wrote. That
 * way what the dialog auditions is exactly what lands in the library, byte for
 * byte, and a discarded preview costs nothing.
 */
export const soundProcessSchema = z.object({
  ops: z.array(soundEditRequestSchema).min(1).max(12),
});


/**
 * `POST /api/sounds/:id/understand` — listen to a take with MOSS-Music.
 *
 * `prose` describes style, instrumentation, mood and production; `lyrics`
 * transcribes the words. `prompt` overrides the CLI's own instruction, which is
 * how the answer is asked for in Chinese. `start_s`/`end_s` say which stretch
 * of the take to hear — the caller picks it off the waveform, and a window the
 * listener can actually get through beats "the first thirty seconds" guessed
 * for it. Both omitted means the opening 30 s, so the request still works
 * without a selection.
 */
export const understandRequestSchema = z.object({
  mode: z.enum(["prose", "lyrics"]).default("prose"),
  prompt: z.string().max(4000).nullish(),
  start_s: z.number().min(0).max(36_000).default(0),
  end_s: z.number().gt(0).max(36_000).nullish(),
});

export type UnderstandRequest = z.infer<typeof understandRequestSchema>;

/** POST /api/models/:id/download — which quantisation to fetch. Omitted means
 *  the entry's default variant. */
export const modelDownloadRequestSchema = z.object({
  variant: z.string().trim().min(1).max(64).nullish(),
});

/** POST /api/models/:id/download/abort — stop the transfer. `remove_partial`
 *  false keeps the `.part` so the next download resumes (pause); true deletes
 *  it (cancel). */
export const modelDownloadAbortSchema = z.object({
  remove_partial: z.boolean().nullish(),
});

/** One adapter a render stacks: the folder id the engine scans, and how hard
 *  it merges. 1 is the publisher's own strength; the upper bound is the
 *  slider's, not the engine's. */
const loraMountSchema = z.object({
  id: z.string().trim().min(1).max(120),
  scale: z.number().min(0).max(4),
});

/** One report from the app: what the person wrote, and whether the machine
 *  details travel with it. See `routes/feedback.ts`. */
export const feedbackRequestSchema = z.object({
  kind: z.enum(["feedback", "suggestion"]).default("feedback"),
  text: z.string().trim().min(1, "Write what happened first").max(4000),
  /** An address to answer to, when the person wants one. */
  contact: z.string().trim().max(200).nullish(),
  /** The block the card showed, already assembled and redacted there — this
   *  server masks it again before it leaves. */
  diagnostics: z.string().max(20_000).nullish(),
  include_diagnostics: z.boolean().default(true),
});
export type FeedbackRequest = z.infer<typeof feedbackRequestSchema>;

export const settingsPatchSchema = z.object({  output_format: z.enum(["wav", "mp3", "flac"]).nullish(),
  normalize_lufs: z.number().nullish(),
  trim_silence: z.boolean().nullish(),
  auto_unload_minutes: z.number().int().min(0).max(600).nullish(),
  hf_token: z.string().nullish(),
  github_token: z.string().nullish(),
  device: z.enum(["auto", "cuda", "mps", "cpu"]).nullish(),
  otel_endpoint: z.string().nullish(),
  enabled_audiocpp_models: z.array(z.string()).nullish(),
  audiocpp_mode: z.enum(["managed", "external"]).nullish(),
  /** Which engine reads a score off a recording. See `ScoreEngine`. */
  score_engine: z.enum(["audiocpp", "yue2"]).nullish(),
  weights_source: z.enum(["modelscope", "hf", "hf-mirror"]).nullish(),
  /** model id -> variant id. Replaces the whole map, like
   *  `enabled_audiocpp_models` — send every choice that should stay. */
  model_variants: z.record(z.string(), z.string()).nullish(),
  // Empty string restores the managed default, matching audio.cpp's own
  // `POST /v1/ui/models-root` convention. `updateSettings` drops nulls, so an
  // explicit null could not clear it.
  audiocpp_models_dir: z.string().nullish(),
  /**
   * model id → a folder outside Audream that already holds this model's
   * weights (设置 → 存储位置 → 本地模型). Replaces the whole map, like
   * `model_variants`: send every connection that should stay.
   */
  local_model_dirs: z.record(z.string(), z.string()).nullish(),
  /** The adapters the composer stacks on YuE2 / ACE-Step: folder ids under
   *  `<data>/lora/<family>` and the strength of each. Replaces the whole list,
   *  so send every mount that should stay; `[]` unmounts them all. */
  lora_yue2: z.array(loraMountSchema).max(4).nullish(),
  lora_ace: z.array(loraMountSchema).max(4).nullish(),
  /** A GitHub accelerator prefix the engine page composes links with, e.g.
   *  `https://gh-proxy.com/`. Empty string clears it. */
  accelerator_prefix: z.string().max(200).nullish(),
  // Same "" convention: where generated audio is written, independent of where
  // weights live. See `Paths.sounds`.
  sounds_dir: z.string().nullish(),
  /** Which YuE2 quant yue2.cpp loads (and the picker downloads). */
  yue2_native_backbone: z.enum(["bf16", "q8_0", "q6_k", "q5_k_m"]).nullish(),
  llm_mode: z.enum(["off", "managed", "external"]).nullish(),
  llm_model: z.string().nullish(),
  llm_external_base_url: z.string().nullish(),
  llm_external_model: z.string().nullish(),
  llm_external_api_key: z.string().nullish(),
  image_mode: z.enum(["off", "managed", "external"]).nullish(),
  image_model: z.string().nullish(),
  image_external_kind: z.enum(["openai", "a1111"]).nullish(),
  image_external_base_url: z.string().nullish(),
  image_external_model: z.string().nullish(),
  image_external_api_key: z.string().nullish(),
  image_auto_artwork: z.boolean().nullish(),
  update_check: z.boolean().nullish(),
  /** `owner/name`; "" clears it. Shape-checked here so a bad paste cannot
   *  become a request to somebody else's repository. */
  update_repo: z
    .string()
    .max(200)
    .nullish()
    .refine((v) => v == null || v === "" || /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(v.trim()), {
      message: "update_repo must look like owner/repo",
    }),
  setup: z.enum(["full", "simple"]).nullish(),
  setup_include_local: z.boolean().nullish(),
  /** Where a submitted report goes (one JSON POST), and the key that endpoint
   *  wants. "" clears either. */
  feedback_endpoint: z
    .string()
    .max(500)
    .nullish()
    .refine((v) => v == null || v.trim() === "" || /^https?:\/\//i.test(v.trim()), {
      message: "feedback_endpoint must start with http:// or https://",
    }),
  feedback_key: z.string().max(500).nullish(),
  // ISO timestamp when first-run setup was finished or skipped. "" clears it,
  // the `sounds_dir` convention — see `Config.updateSettings`.
  onboarded_at: z.string().nullish(),
});

/**
 * PUT /api/endpoints/:id — create or replace one custom audio endpoint.
 *
 * `api_key` follows the `hf_token` convention: omitted (or null) keeps the
 * stored key, so the form never needs to hold it; "" clears it.
 */
export const audioEndpointInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  task: z.enum(["sfx", "music", "speech"]),
  url: z
    .string()
    .trim()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "The URL must start with http:// or https://."),
  api_key: z.string().nullish(),
  /** A header name: letters, digits and hyphens (an HTTP token, minus the
   *  punctuation nobody uses in one). */
  api_key_header: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,64}$/, "The key header must be a header name, like Authorization or xi-api-key.")
    .default("Authorization"),
  /** Not trimmed: the space in "Bearer " is part of it. */
  api_key_prefix: z.string().max(32).default("Bearer "),
  headers: z.record(z.string(), z.string()).default({}),
  body_template: z.string().min(2).max(20_000),
  response_path: z.string().trim().max(200).default(""),
  pcm_sample_rate: z.number().int().min(8000).max(192_000).default(24_000),
  max_duration_s: z.number().gt(0).max(600).default(30),
  voices: z.array(z.string().trim().min(1).max(100)).max(200).default([]),
  enabled: z.boolean().default(true),
});
export type AudioEndpointInput = z.infer<typeof audioEndpointInputSchema>;

/** Endpoint ids become model ids (`endpoint:<id>`) and URL segments. */
export const ENDPOINT_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** POST /api/endpoints/test — try a configuration before (or after) saving
 *  it. `id` names a saved endpoint whose key to use when none is given. */
export const audioEndpointTestSchema = audioEndpointInputSchema.extend({
  id: z.string().nullish(),
  prompt: z.string().max(2000).nullish(),
});

/** POST /api/enhance. `n` caps at 5 — a rewrite-prompt list past that stops
 *  being scannable and just costs more tokens. */
export const enhanceRequestSchema = z.object({
  prompt: z.string().min(1).max(2000),
  n: z.number().int().min(1).max(5).default(1),
  category: z.enum(["sfx", "music"]).nullish(),
  lyrics: z.boolean().nullish(),
  /** The model this will actually generate with. Optional — omit it and the
   *  rewrite falls back to generic guidance instead of the model's own
   *  documented prompting conventions. */
  model: z.string().nullish(),
});

/**
 * POST /api/music/plan — have ACE Music write its arrangement plan without
 * rendering the song it describes. The style and lyrics are what the model
 * reads; the tempo/key/metre are hard constraints when the workbench's style
 * element row set them. The engine writes the plan with `music: false`
 * (plan only, no codes or audio) and the request carries `duration_s`.
 */
export const planDraftRequestSchema = z.object({
  style: z.string().min(1).max(4000),
  lyrics: z.string().max(20000).optional().default(""),
  duration_s: z.number().min(1).max(600),
  bpm: z.number().min(0.08).max(300).nullish(),
  keyscale: z.string().max(40).nullish(),
  timesignature: z.string().max(10).nullish(),
  lm_seed: z.number().int().min(0).max(2 ** 31 - 1).nullish(),
});

/**
 * POST /api/music/score — have the native engine *write* a score, without
 * rendering the song. The words are what it composes from, so `lyrics` is the
 * only required field; `cot` picks melody alone or melody with chords.
 */
export const scoreDraftRequestSchema = z.object({
  style: z.string().max(4000).optional().default(""),
  /** What the melody is written for. Empty is an instrumental: the composer
   *  still writes a vocal line, and the server silences it before returning the
   *  score — the same route an instrumental render takes. */
  lyrics: z.string().max(20000).optional().default(""),
  cot: z.enum(["full", "melody"]).optional().default("full"),
  temperature: z.number().min(0.1).max(2).nullish(),
  melody_seed: z.number().int().nullish(),
  /** Which engine writes the score. Omitted keeps YuE2, the one the panel
   *  used before ACE Music could write a score on its own. */
  engine: z.enum(["yue2", "acemusic"]).optional(),
  /** ACE Music only: target length in seconds; omitted lets its plan choose
   *  the length from the lyrics. */
  duration_s: z.number().gt(0).max(600).nullish(),
  bpm: z.number().min(0.08).max(300).nullish(),
  keyscale: z.string().max(40).nullish(),
  timesignature: z.string().max(10).nullish(),
});

/** POST /api/music/score/from-audio — the yue2 transcriber reading one take,
 *  for a score to feed back into a request. `melody_only` drops the chords. */
export const scoreFromAudioRequestSchema = z.object({
  sound_id: z.string().min(1),
  melody_only: z.boolean().optional(),
  /** Which engine's transcriber reads the recording. Omitted keeps the YuE2
   *  one, which is what the panel used before ACE Music could generate. */
  engine: z.enum(["yue2", "acemusic"]).optional(),
});

/** POST /api/enhance/lyrics — writing the actual song, not the one-line
 *  caption. See `llm/enhance.ts`'s `buildLyricsMessages`. */
export const enhanceLyricsRequestSchema = z.object({
  theme: z.string().min(1).max(2000),
  /** The current caption/style prompt, for tag consistency. */
  style: z.string().max(2000).nullish(),
});
/** POST /api/conversations */
export const conversationCreateSchema = z.object({
  title: z.string().min(1).max(200).nullish(),
  story_id: z.string().nullish(),
});

export const conversationPatchSchema = z.object({
  title: z.string().min(1).max(200),
});

/** POST /api/conversations/:id/entries — see `history.ts` for why one entry
 *  carries words, effects and results together. */
export const conversationAppendSchema = z.object({
  entries: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(8000).optional(),
        actions: z.array(z.string().max(400)).max(100).optional(),
        sound_ids: z.array(z.string()).max(50).optional(),
        job_id: z.string().nullish(),
      }),
    )
    .min(1)
    .max(50),
});

export type EnhanceRequest = z.infer<typeof enhanceRequestSchema>;

/** The timeline snapshot both assistant chat and opener chips take. */
export const assistantStudioSchema = z.object({
  tracks: z
    .array(
      z.object({
        track_index: z.number().int(),
        name: z.string().nullable().default(null),
        muted: z.boolean().default(false),
        soloed: z.boolean().default(false),
      }),
    )
    .max(200)
    .default([]),
  clips: z
    .array(
      z.object({
        id: z.string(),
        track_index: z.number().int(),
        start_s: z.number(),
        duration_s: z.number(),
        label: z.string().default(""),
      }),
    )
    .max(500)
    .default([]),
  playhead_s: z.number().default(0),
  selected_ids: z.array(z.string()).max(500).default([]),
});

/** POST /api/assistant/chat — the multi-turn studio assistant, see
 *  `llm/assistant.ts`. The thread travels in the request: it lives in the
 *  page, and the server keeps no conversation state. */
export const assistantChatRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(8000),
      }),
    )
    .min(1)
    .max(60),
  /** The timeline open beside the chat, when there is one — same snapshot
   *  the studio planner gets, so the assistant can answer questions about
   *  the arrangement instead of pleading missing context. */
  studio: assistantStudioSchema.nullish(),
  draft: z
    .object({
      model: z.string().max(200),
      prompt: z.string().max(4000),
      negative_prompt: z.string().max(2000).nullish(),
      lyrics: z.string().max(8000).nullish(),
      track_name: z.string().max(200).nullish(),
      duration_s: z.number().positive().nullish(),
      tags: z.array(z.string().max(64)).max(20).optional(),
    })
    .nullish(),
});
export type AssistantChatRequest = z.infer<typeof assistantChatRequestSchema>;

/** POST /api/assistant/openers — empty-thread chips. */
export const assistantOpenersRequestSchema = z.object({
  studio: assistantStudioSchema.nullish(),
});
export type AssistantOpenersRequest = z.infer<typeof assistantOpenersRequestSchema>;

export const skillInstallRequestSchema = z.object({
  target: z.string().default("claude"),
  path: z.string().nullish(),
  skills: z.array(z.string()).nullish(),
});

/**
 * A studio instruction and everything it might refer to.
 *
 * Loose on purpose about what a clip or track *is*: the request only has to
 * carry enough for the model to resolve a reference, and `validateActions`
 * checks every id that comes back against this same list before anything is
 * applied. Tightening it here would only move the same check earlier.
 */
/** The live studio as a planner sees it: what the command bar sends, and
 *  what an open studio answers `soundbox.studio_context` with. */
export const studioContextSchema = z.object({
  tracks: z
    .array(
      z.object({
        track_index: z.number().int(),
        name: z.string().nullable().default(null),
        muted: z.boolean().default(false),
        soloed: z.boolean().default(false),
        /** Device kinds on the lane's rack, in chain order, so "take the
         *  reverb off the vocal" has something to refer to. */
        devices: z.array(z.string()).max(32).optional(),
      }),
    )
    .max(200),
  clips: z
    .array(
      z.object({
        id: z.string(),
        track_index: z.number().int(),
        start_s: z.number(),
        duration_s: z.number(),
        label: z.string().default(""),
      }),
    )
    .max(500),
  playhead_s: z.number().default(0),
  selected_ids: z.array(z.string()).max(500).default([]),
  /** Saved voices a written line may be cast to. The planner may only name
   *  one of these; see `llm/studio.ts`. */
  voices: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.enum(["clone", "builtin"]),
        notes: z.string().nullish(),
      }),
    )
    .max(200)
    .default([]),
});

export const studioCommandRequestSchema = z.object({
  instruction: z.string().min(1).max(2000),
  context: studioContextSchema,
});

/** An open studio's answer to a request sent down its event stream. */
export const studioReplySchema = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.string().max(2000).nullish(),
});

/**
 * 设置 → 存储位置 → 本地模型: probe a folder before connecting it.
 *
 * Only a path — no model id. Recognising which model a folder is belongs to
 * the server (`models/localLinks.ts`), so the dialog cannot disagree with what
 * would actually get connected.
 */
export const localLinkProbeSchema = z.object({
  dir: z.string().trim().min(1).max(1024),
});
