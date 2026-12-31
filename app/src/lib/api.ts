/**
 * Audream HTTP API client.
 *
 * Types mirror docs/API.md exactly. Every network call in the app goes through
 * this module, so swapping in the in-memory mock (VITE_MOCK=1) is a one-line
 * change at the bottom of the file.
 */

/* ------------------------------------------------------------------ types */

export type ModelStatus =
  | "not_installed"
  /** Weights are downloaded, but the audio.cpp engine that runs them is not
   *  installed. A different remedy from not_installed: install the engine
   *  (Models page), rather than download anything. */
  | "needs_runtime"
  | "installed"
  | "downloading"
  | "loaded"
  /** Something of the weights is on disk but not enough to run: a download
   *  that stopped, or a package missing a file. Repair downloads the rest. */
  | "incomplete"
  | "error";

/** Where a model runs: weights on this machine ("local"), or a custom
 *  endpoint someone else's server answers ("endpoint"). */
export type ModelProvider = "local" | "endpoint";

/**
 * GET /api/capabilities: what this server lets its user do. The UI shows only
 * what is allowed; the server refuses the rest with 403. On a desktop every
 * flag is true; a sandboxed server (AUDREAM_SANDBOXED=1) turns them all off.
 */
export interface Capabilities {
  sandboxed: boolean;
  /** Settings keys the server ignores on PATCH. */
  settings_locked: string[];
  filesystem: boolean;
  reveal: boolean;
  downloads: boolean;
  local_models: boolean;
  custom_endpoints: boolean;
  updates: boolean;
  gpu_status: boolean;
  agent_connect: boolean;
  skills_install: boolean;
  logs: boolean;
  setup_wizard: boolean;
  /** Which path is in force: models on this computer ("full"), or only
   *  models that run elsewhere ("simple"). See Settings → Setup. */
  setup: SetupMode;
  /** The server can't run models itself, so the setup is always "simple". */
  setup_locked: boolean;
}

export type SetupMode = "full" | "simple";

export type CapabilityKey = Exclude<keyof Capabilities, "sandboxed" | "settings_locked" | "setup" | "setup_locked">;

export const DESKTOP_CAPABILITIES: Capabilities = {
  sandboxed: false,
  settings_locked: [],
  filesystem: true,
  reveal: true,
  downloads: true,
  local_models: true,
  custom_endpoints: true,
  updates: true,
  gpu_status: true,
  agent_connect: true,
  skills_install: true,
  logs: true,
  setup_wizard: true,
  setup: "full",
  setup_locked: false,
};

/** What the UI assumes before the server has said, or when it can't be asked:
 *  nothing that touches the host. Failing closed means a sandboxed server's
 *  controls never flash on while the answer is on its way. */
export const NO_CAPABILITIES: Capabilities = Object.fromEntries(
  Object.entries(DESKTOP_CAPABILITIES).map(([k, v]) => [k, typeof v === "boolean" ? false : v]),
) as unknown as Capabilities;

/** `commercial` drives the licence badge colour on the Models screen. */
export interface LicenseInfo {
  name: string;
  commercial: "yes" | "conditional" | "no";
  url?: string | null;
  note?: string | null;
}

export interface ModelSupports {
  negative_prompt: boolean;
  seed: boolean;
  steps: boolean;
  cfg: boolean;
  /** Lyrics-conditioned vocal generation (ACE-Step). */
  lyrics: boolean;
  /** Text-to-speech input (a spoken-word script rather than a description of
   *  a sound). Declared by TTS/voice-cloning engines. */
  text: boolean;
  /** Needs a reference audio clip to clone a voice from. */
  voice_reference: boolean;
  /** Can design a voice from words — audio.cpp's `vdes` task — instead of
   *  from a clip. Only design checkpoints declare it. */
  voice_design?: boolean;
  /** Can continue an existing sound past its end (ACE-Step). */
  extend: boolean;
  /** Can re-render an existing sound in a new style, keeping its structure
   *  and melody (ACE-Step). */
  cover: boolean;
  /** Can regenerate a time window inside an existing sound — the editor's
   *  Repaint tool, over whatever range is highlighted. */
  repaint: boolean;
  /** Can speak a line as it is generated — `POST /api/speak/stream`. */
  streaming?: boolean;
  /**
   * Takes a written delivery instruction (`instruct`) and applies it — the
   * composer's 演绎 card. Absent/false for a checkpoint that lists the option
   * and ignores it (Qwen3-TTS Base: measured byte-identical output).
   */
  style_control?: boolean;
  /** Has real emotion conditioning (IndexTTS2: `emotion_text` + strength +
   *  random) — the composer's 情绪 card. */
  emotion_control?: boolean;
  /** Dialect conditioning as a two-key pair (Ming 3.0 TTS' `dialect` +
   *  `template_name=dialect`). Drives the 方言 card. */
  dialect_control?: boolean;
  /** A real diffusion-sampler choice (`sampler_mode`, Stable Audio 3:
   *  `pingpong` / `euler`). Drives the 采样器 card. */
  sampler_control?: boolean;
}

/** The audio-to-audio edits a generation model can run on a library sound. */
export type EditKind = "extend" | "cover" | "repaint" | "restyle";

/**
 * A checkpoint built to *design* voices rather than to read a script in one:
 * it answers audio.cpp's `vdes` task and ships no voices of its own, so a
 * read-aloud picker offering it could only offer a default voice that does not
 * exist. The design page is the one surface that should list it.
 */
export function isDesignOnlyModel(model: Pick<Model, "supports">): boolean {
  return model.supports.voice_design === true && !model.supports.voice_reference;
}

export interface EditOptions {
  /** `cover` — 1 follows the source closely, 0 is loose. */
  cover_strength?: number | null;
  /** `cover` — how much of the source *melody* survives (ACE-Step's own
   *  `cover_noise_strength`). 0 is free, 0.1~0.25 keeps the tune. */
  cover_noise_strength?: number | null;
  /**
   * `extend` — how much of the clip's tail to feed back as context when the
   * target runs past what the model can render in one pass.
   *
   * Only consulted for such a target. Longer keeps the continuation coherent;
   * shorter produces more new audio per pass, because the two share one
   * generation's budget. Defaults to half the model's maximum.
   */
  extend_window_s?: number | null;
  repaint_start_s?: number | null;
  repaint_end_s?: number | null;
  repaint_mode?: "balanced" | "conservative" | "aggressive" | null;
  repaint_strength?: number | null;
}

export interface ModelDefaults {
  duration_s: number;
  steps?: number | null;
  cfg?: number | null;
}

/** One component of a package model and the quantisations it can run at. */
export interface ModelMixOptionInfo {
  id: string;
  label: string;
  size_bytes: number | null;
}

export interface ModelMixComponentInfo {
  /** `lm` | `dit` | `depth` — what the save request names. */
  key: string;
  /** "Language model": the component's role, not its file name. */
  label: string;
  /** One sentence on what it decides. */
  hint: string;
  choice: string | null;
  options: ModelMixOptionInfo[];
}

export interface ModelMixInfo {
  dir: string;
  /** Every component has a pick, so the mix runs instead of a whole precision. */
  active: boolean;
  /**
   * Every component has bytes on disk, so the assembled mix can run. This, not
   * a complete whole-package precision, is "downloaded" for a package model.
   */
  ready: boolean;
  components: ModelMixComponentInfo[];
}

/** `GET /api/models/:id/mix`: the same, plus what is actually on disk. */
export interface ModelMixState {
  dir: string;
  active: boolean;
  components: (Omit<ModelMixComponentInfo, "options"> & {
    options: (ModelMixOptionInfo & {
      available: boolean;
      own?: boolean;
      /** Being fetched right now (server-side job, survives a page switch). */
      active?: boolean;
      progress?: number | null;
    })[];
  })[];
}

/** One quantisation of a model's weights — the chips on the model page. */
export interface ModelVariantStatus {
  id: string;
  label: string;
  /** Where the repo publishes it; null when the catalog doesn't say. */
  size_bytes: number | null;
  /** This variant's file is on disk. */
  on_disk: boolean;
  /** The one the user picked to run. It may name a version that is not
   *  downloaded yet — that is a download request, not a broken install. */
  selected: boolean;
  /** The one a render will actually load: the pick when its file is here,
   *  otherwise the largest quant that is. */
  in_use: boolean;
}

export interface Model {
  id: string;
  name: string;
  vendor: string;
  description: string;
  /** What this model is for, as short tags ("clone", "tts", "song") whose
   *  wording the app owns — see `use-case-labels.ts`. Absent from an older
   *  server, and empty for a model whose purpose the catalog doesn't state. */
  use_cases?: string[];
  license: LicenseInfo;
  hf_repo: string;
  gated: boolean;
  /** audio.cpp's loader family ("vibevoice", "chatterbox"). What a model will
   *  listen to is a property of the family, so this is what its parameter list
   *  is keyed by. */
  family: string;
  /** The knobs this family actually accepts, from audio.cpp's own
   *  `model_params.json`. Empty is a real answer: it means the words and the
   *  voice are the only controls this model has. */
  params: ModelParam[];
  /** Which surface drives this model:
   *
   *    "gen" — prompt → audio; the Generate composer.
   *    "sep" — existing audio → stems; a sound's "Split into stems" action.
   *    "tts" — script → speech; the Voice studio.
   *    "vc"  — existing audio re-voiced; the Voice studio's convert action.
   *
   *  Only "gen" appears in the Generate composer's model picker. */
  task: "gen" | "sep" | "tts" | "vc" | "asr";
  /** The conversion modes this model offers, when the choice is musical rather
   *  than technical: `melody` keeps the source's tune, `fit` moves it into the
   *  reference voice's range. Empty or absent means its one mode, and the
   *  convert page shows no control at all. */
  convert_modes?: { id: "melody" | "fit"; task: string }[];
  /** Built-in voice names this model ships (for a "tts" model that has them),
   *  or empty when a reference clip is the only way to pick a voice. */
  voice_ids: string[];
  /** Built-in voices with emotion variants, grouped by character (Ming 3.0
   *  Audio Tiny: `灵信远_高兴` …). The composer offers character + emotion. */
  builtin_voice_groups?: { base: string; emotions: string[] }[];
  /** Built-in voices with a single rendition. */
  builtin_voices?: string[];
  /** The stems a separator produces, in the order to offer them ("vocals",
   *  "drums", …); absent or empty for anything that isn't a separator. The
   *  picker shows these rather than a fixed four, because which stems come
   *  out is a property of the weights, not of the app. */
  stem_names?: string[];
  /** True for a cloning/conversion-only family with no default voice at all
   *  (e.g. Chatterbox) — pickers must not offer a "Model default" choice for
   *  one of these. */
  requires_voice_reference?: boolean;
  /** The reference clip must come with its transcript (YingMusic). */
  reference_text_required?: boolean;
  /** Sings from a score this app builds out of the source's melody, rather
   *  than re-voicing the source's own words (SoulX-Singer): its lyrics are
   *  turned into phonemes before the model sees them. */
  sings_from_score?: boolean;
  /** What kind of model this is, for the Generate composer's category tabs.
   *  "sfx"/"music"/"voice" are prompt-driven generation flavours, "utility"
   *  covers non-generative engines like stem separation. */
  category: "sfx" | "music" | "voice" | "utility";
  max_duration_s: number;
  sample_rate: number;
  channels: number;
  supports: ModelSupports;
  defaults: ModelDefaults;
  vram_estimate_mb: number;
  /** Highest guidance scale that still produces usable audio, or null/absent
   *  for no model-specific ceiling. Distilled few-step models are tuned for
   *  cfg ~1 and collapse into noise well below the API's global limit. */
  max_cfg?: number | null;
  /** Extra runtime packages this model needs beyond the engine. Empty for
   *  every audio.cpp model; kept so a future runtime can state its needs. */
  extras: string[];
  status: ModelStatus;
  /** Where this model runs. Absent from an older server, which only had local
   *  ones — treat a missing value as "local". */
  provider?: ModelProvider;
  /** Each render may cost the user money; never picked by default. Absent
   *  from an older server: treat as false. */
  metered?: boolean;
  /** Has weights to download, load and delete. Absent from an older server:
   *  treat as true for local models. */
  downloadable?: boolean;
  /** Whether the engine that runs this model is installed. False with
   *  weights present is exactly the "needs_runtime" case. */
  installed_deps: boolean;
  /** Set when the weights are a folder the user connected from outside
   *  Audream (设置 → 模型与引擎 → 本地模型): run in place, never downloaded or
   *  deleted from here. */
  local_dir?: string | null;
  /** Why that folder is not usable right now (moved, emptied, drive gone). */
  local_error?: string | null;
  /** Whether Audream can install this model's engine itself. */
  auto_installable?: boolean;
  /** Plain-language explanation shown when auto_installable is false. */
  manual_install_reason?: string | null;
  /** The equivalent shell command, for display and copy-to-clipboard. */
  install_command?: string | null;
  error?: string | null;
  /** Set alongside `error` when the adapter could not report its status. */
  failure?: Failure | null;
  /** Why the last download of this model failed. The server keeps it across
   *  restarts, and sends it only while the model is still not usable; a
   *  download that succeeds, deleting the weights, or dismissing it clears it. */
  download_failure?: DownloadFailure | null;
  /** Id of the in-flight download/install job for this model, from server
   *  job state rather than client memory — lets a row resume watching
   *  progress after a reload or remount (e.g. a tab switch) instead of
   *  showing "Not installed" while a job is quietly still running. */
  active_job_id?: string | null;
  /** Rolling average wall time (seconds) of this model's recent successful
   * generations, or null with no history yet. Lets the UI show a duration
   * estimate before Generate is clicked instead of only discovering it from
   * a stuck-looking queue. */
  avg_duration_s?: number | null;
  /** Quantisations the repo publishes, smallest first — the chips read as the
   *  trade they describe. Absent or empty for a model with one file. */
  variants?: ModelVariantStatus[];
  /** Per-component precision, for a package model whose parts can be mixed
   *  (MiniMax Music 3). Absent everywhere else. Whether each option's bytes are
   *  on disk comes from `getModelMix()`. */
  mix?: ModelMixInfo;
  /** The engines this model can run on, when it has more than one. Absent
   *  means audio.cpp is the only one — see `ModelEngine`. */
  engines?: ModelEngine[];
  /**
   * The weight package a dedicated engine needs, when it keeps its own weights
   * (yue2.cpp's BF16 backbone + F32 VAE). Absent for everything that runs on
   * audio.cpp, whose package the row's download button already fetches.
   */
  native_package?: NativePackage | null;
  /** Runs on its dedicated engine only — no audio.cpp package to download, so
   *  nothing may offer one. */
  native_only?: boolean;
  /** Weights can be downloaded and removed here, but no generation adapter
   *  runs this entry yet; generation pickers leave it out. */
  download_only?: boolean;
  /** The audio.cpp package is on disk even though it is unused (installed
   *  before the entry became native-only): shown only to offer deletion. */
  audio_weights_on_disk?: boolean;
  /**
   * How this model lets the length be decided instead of typed in, or absent
   * when it cannot (see the server's `ModelInfo.auto_duration`).
   *
   *   "engine"   — the model plans its own length from the words and styles.
   *   "estimate" — it needs a target, so the server estimates one from the
   *                lyrics before rendering.
   */
  auto_duration?: "engine" | "estimate" | null;
  /** Seconds "auto" asks for on a piece with no lyrics; absent when the family
   *  plans the length itself (a score engine) or has no auto mode. */
  instrumental_default_s?: number | null;
  /** Our default pick for its task kind — see `ModelInfo.preferred` on the
   *  server. Absent from an older server, and false for a model we don't
   *  recommend as a starting point. */
  preferred?: boolean;
}

/**
 * One way to run a model.
 *
 * Only YuE2 has two today: `yue2cpp` (the model's own engine, which composes
 * an ABC score and hands it back) and `audiocpp` (the generic runtime). The
 * composer shows them under the model picker, defaulting to the model's own
 * engine when it is installed.
 */
export interface ModelEngine {
  /** "audiocpp" or a dedicated engine's id ("yue2cpp"). */
  id: string;
  /** Installed and ready: engine binary and its own weights both present. */
  available: boolean;
  /** Why not, when it is unavailable. */
  reason?: string | null;
  /** The engine the composer picks first for this model. */
  default?: boolean;
}

/**
 * A dedicated engine's own weight package — see `Model.native_package`.
 *
 * `active_job_id` comes from the package's status route (a running download),
 * not from the model list, so it is only set there.
 */
export interface NativePackage {
  installed: boolean;
  bytes_total: number;
  bytes_present: number;
  files: { name: string; bytes: number; present: boolean }[];
  dir: string;
  engine_binary: boolean;
  /** Every quant the hub publishes, and whether this machine has it. */
  backbones?: {
    id: string;
    label: string;
    file: string;
    bytes: number;
    vram: string;
    present: boolean;
  }[];
  /** The quant the engine loads here. */
  selected?: string;
  active_job_id?: string | null;
}

/**
 * One knob a model family will listen to.
 *
 * Mirrors `ModelParam` in server/src/models/params.ts, which reads audio.cpp's
 * own parameter table. Passed back as `request_options` — a plain string map,
 * because `--request-option key=value` is what the binary takes.
 */
export interface ModelParam {
  name: string;
  type: "slider" | "number" | "bool" | "text" | "choice";
  label: string;
  info?: string | null;
  placeholder?: string | null;
  /** Which section of the delivery panel this belongs in. "delivery" is the
   *  one that changes how a line is read; the rest are progressively further
   *  from that question. */
  group: "delivery" | "sampling" | "quality" | "phrasing" | "voice" | "advanced";
  default: string | number | boolean;
  minimum?: number | null;
  maximum?: number | null;
  step?: number | null;
  /** 0 means integer. */
  precision?: number | null;
  choices?: string[];
  /** Another knob that has to be set for this one to do anything — VibeVoice's
   *  `temperature` needs `do_sample=true`. The server fills these in, so this
   *  is here to be explained in the UI, not enforced by it. */
  requires?: { name: string; value: string } | null;
}

/**
 * A saved voice — the unit the Voice studio reuses across generations.
 *
 * Two kinds, which are not interchangeable at generation time: a "clone"
 * carries a reference clip (any model declaring `supports.voice_reference`
 * could read it), while a "builtin" is a name out of one model family's own
 * list and means nothing to any other family.
 *
 * Both name a model in `model_id`, chosen when the voice is made. For a
 * builtin that is a constraint; for a clone it is a decision, and the reason
 * every speech surface can offer one control — pick the voice, and the model
 * comes with it — instead of two that can be put out of step.
 */
export interface Voice {
  id: string;
  name: string;
  kind: "clone" | "builtin";
  created_at: string;
  /** clone: served URL of the reference clip, playable directly. */
  reference_file?: string | null;
  /** builtin: the model's own voice name. */
  voice_id?: string | null;
  /** The model this voice speaks through — a builtin's own family, or the
   *  one a clone was saved against. Null only for clones saved before
   *  voices carried a model. */
  model_id?: string | null;
  /** Free text about the voice — and the description a generated avatar is
   *  drawn from, so it is worth filling in. */
  notes?: string | null;
  /** Served URL of a generated avatar (`/artwork/…png`), or null/absent when
   *  none has been drawn. Optional so a server predating artwork still fits. */
  artwork?: string | null;
  /** What this voice is for: "speech" reads lines, "singing" is a clip for a
   *  voice-conversion model. Absent on an older server, which only had
   *  speech. */
  purpose?: "speech" | "singing";
  /** How it was made, for the badge — see the server's `Voice.origin`. */
  origin?: "clone" | "design" | "import" | "builtin";
  /** How many library sounds were read in this voice — what
   *  `listSounds({ voice_id })` returns. Absent on an older server. */
  read_count?: number;
  /** clone: the clips this voice is made from, oldest first. With one, it is
   *  `reference_file`; with several, `reference_file` is them joined. */
  samples?: VoiceSample[];
}

/** One clip a clone voice is made from. */
export interface VoiceSample {
  id: string;
  reference_text?: string | null;
  /** Served URL, playable directly. */
  file: string;
  /** Null for the clip of a voice saved before voices held several. */
  duration_s: number | null;
  created_at: string;
}

/** A voice as a portable file (`.audream-voice.json`): its fields plus its
 *  clips as base64 WAV. Opaque to the app — it is downloaded and uploaded
 *  whole, never edited. */
export interface VoiceExportFile {
  /** `soundbox-voice` is the pre-rename tag, still accepted on import. */
  format: "audream-voice" | "soundbox-voice";
  version: number;
  voice: { name: string; kind: "clone" | "builtin" };
  [key: string]: unknown;
}

export interface VoiceCreate {
  name: string;
  reference_text?: string | null;
  kind?: "clone" | "builtin";
  voice_id?: string | null;
  model_id?: string | null;
  notes?: string | null;
  /** clone: turn an existing library sound into a voice. */
  source_sound_id?: string | null;
  /** clone: trim silence off the ends, take out DC offset and pull a hot peak
   *  back. Never boosts or re-tones the clip. */
  tidy?: boolean;
  /** "speech" (default) reads lines; "singing" is a clip of someone singing,
   *  for a voice-conversion model. Same file either way. */
  purpose?: "speech" | "singing";
  /** How the voice was made — only the design and import endpoints need to
   *  say; a plain create is a clip the caller supplied. */
  origin?: "clone" | "design" | "import" | "builtin";
}

export interface VoicePatch {
  name?: string;
  notes?: string | null;
  purpose?: "speech" | "singing";
  samples?: { id: string; reference_text?: string | null }[];
}

/**
 * Making a voice out of words.
 *
 * The traits are what a design checkpoint can read; `description` is the part
 * a person writes. The server composes the instruction sentence, so this side
 * never has to know the wording — and a preview and the saved voice can never
 * disagree about what was asked for.
 */
export interface VoiceDesignRequest {
  model_id: string;
  gender?: "male" | "female" | "any";
  age?: "child" | "teen" | "young" | "adult" | "senior" | "any";
  pitch?: "low" | "mid" | "high" | null;
  rate?: "slow" | "normal" | "fast" | null;
  tone?: "calm" | "warm" | "lively" | "steady" | "serious" | "excited" | null;
  description?: string;
  seed?: number | null;
}

/** What a design answers with: the sample it made. The audio itself is at
 *  `designPreviewUrl(preview_id)`; that URL is the voice until it is saved. */
export interface VoiceDesignPreview {
  preview_id: string;
  seconds: number;
  sample_rate: number;
  /** The sentence that was handed to the model, shown back to the user. */
  instruct: string;
  /** The same traits as a short readable line. */
  summary: string;
  model: string;
  model_name: string;
}

/** Where a preview's WAV lives. Same origin, so it can go straight into an
 *  `<audio src>` and be seeked. */
export function designPreviewUrl(previewId: string): string {
  return `/api/voices/design/preview/${encodeURIComponent(previewId)}`;
}

/** One speaker's turn. `voice_id` is a saved Voice's id, or null for the
 *  model's default voice. */
export interface ScriptLine {
  voice_id?: string | null;
  text: string;
  /** Display name only — carried so a dialogue reads back the way it was
   *  written, never sent to the model. */
  speaker?: string | null;
}

export interface SpeakRequest {
  model: string;
  lines: ScriptLine[];
  seed?: number | null;
  steps?: number | null;
  cfg?: number | null;
  /** Silence between turns, in seconds. */
  gap_s?: number;
  /** `--load-option` pairs, e.g. PocketTTS' `language`. */
  load_options?: Record<string, string>;
  /** `--request-option` pairs from the family's own option list — how the read
   *  is performed. The composer's 演绎 / 情绪 cards write here. */
  request_options?: Record<string, string> | null;
  name?: string | null;
  tags?: string[];
  session_id?: string | null;
  project_id?: string | null;
  /** Attribution, exactly as on `GenerateRequest`. */
  origin?: Origin;
}

export interface ConvertRequest {
  model: string;
  source_sound_id: string;
  /** Must be a "clone" voice — conversion needs reference audio to match. */
  voice_id: string;
  seed?: number | null;
  /** Convert only this stretch of the source (seconds). Absent on both ends
   *  means the whole take; a long take is cut into segments this way, because
   *  the engines cap one run at their own duration. */
  source_start_s?: number | null;
  source_end_s?: number | null;
  /** What to do with the source's pitch, for a model that offers both: keep
   *  its melody, or move it into the reference voice's range. */
  pitch_mode?: "melody" | "fit" | null;
  /** New words, for a model that re-sings the melody it was given instead of
   *  re-voicing the words already in it (YingMusic). */
  lyrics?: string | null;
  /** The reference clip's transcript, for families that read one. */
  reference_text?: string | null;
  /** Knobs the model declares, as `--request-option` values. Only what the
   *  caller changed; the family's own defaults stay in its spec. */
  request_options?: Record<string, string> | null;
  session_id?: string | null;
  project_id?: string | null;
  origin?: Origin;
}

/** One row of GET /models/audiocpp/catalog — a model the audio.cpp adapter
 *  could run, whether or not the user has enabled it. */
export interface AudioCppCatalogEntry {
  id: string;
  name: string;
  vendor: string;
  description: string;
  /** What this model is for — see `Model.use_cases`. */
  use_cases?: string[];
  license: LicenseInfo;
  /** Whether this model has actually been generated with and its numbers
   *  confirmed, vs. read off a sibling model or guessed. True for the shipped
   *  always_on models; never true for a `source: "custom"` one, which nobody
   *  here has run. */
  verified: boolean;
  /** True for the models registered unconditionally — `enabled` doesn't
   *  apply to these; they show in the Models list regardless. Includes the
   *  user's own custom.json entries: adding one is the opt-in. */
  always_on: boolean;
  /** Whether this id is currently in Settings.enabled_audiocpp_models (or
   *  always_on, or already downloaded). Toggle with
   *  updateSettings({ enabled_audiocpp_models }). */
  enabled: boolean;
  /** True when this model's weights are already on this machine. Weights are
   *  shared by every profile while the enable list is per-profile, so presence
   *  on disk enables the model everywhere — the toggle has nothing left to do
   *  and the row says so instead. */
  on_disk: boolean;

  /** What kind of model this is, for the Models page's search/filter. */
  category: "sfx" | "music" | "voice" | "utility";
  /** Where the entry came from: the shipped catalog, or the user's own
   *  `<data dir>/models/custom.json`. Optional so a stale server (or the mock)
   *  that predates the field still typechecks. */
  source?: "builtin" | "custom";
  /** The hub a download would use right now, after the user's preference and
   *  this entry's second registration are resolved. Optional for the same
   *  reason `source` is. */
  download_source?: "modelscope" | "hf" | "hf-mirror";
  /** Published on both hubs, so the download-source preference switches it. */
  mirror?: boolean;
  /** Identity of the weights on disk (folder + patterns), shared by any twin
   *  registration of the same model. Not for display. */
  weights_key?: string;
}

/** One row of GET /api/instruments: a sampled instrument for the MIDI dry
 *  render, from VSCO 2 Community Edition (CC0). Opt-in downloads. */
export interface InstrumentInfo {
  id: string;
  label: string;
  family: "strings" | "woodwinds" | "brass";
  library: string;
  license: string;
  size_bytes: number;
  installed: boolean;
}

/** One SFZ region, as the server parsed it. See server/src/instruments/sfz.ts. */
export interface SfzRegion {
  /** Relative to `files_url`, forward slashes. */
  sample: string;
  lokey: number;
  hikey: number;
  pitchKeycenter: number;
  lovel: number;
  hivel: number;
  /** dB. */
  volume: number;
  /** Cents. */
  tune: number;
  ampegAttack: number;
  ampegRelease: number;
}

/** GET /api/instruments/:id — what the browser needs to play an instrument. */
export interface InstrumentRegions {
  id: string;
  files_url: string;
  regions: SfzRegion[];
}

/** One row of GET /api/llm/status's `catalog` — a curated GGUF chat model for
 *  the local prompt assistant, whether or not it's downloaded. */
/** One weight file of a plugin (RVC, HTDemucs): what is on disk vs. expected. */
export interface PluginFileStatus {
  filename: string;
  size_bytes: number;
  bytes: number;
  installed: boolean;
}

/** One build of a plugin (CPU / CUDA / Vulkan): a program package has them,
 *  plain weights do not. */
export interface PluginVariantStatus {
  id: string;
  label: string;
  total_bytes: number;
  bytes: number;
  installed: boolean;
}

/** GET /api/plugins — weights for things that are not generation models, and
 *  the one program package (HOT-Step) that carries the training UI. */
export interface PluginStatus {
  id: string;
  /** 短名，例如「MOSS-Music 听辨权重」 —— 下载队列用它，而不是 id。 */
  label: string;
  folder: string;
  path: string;
  total_bytes: number;
  bytes: number;
  installed: boolean;
  state: "idle" | "downloading" | "installing" | "paused" | "failed";
  received: number;
  error: string | null;
  files: PluginFileStatus[];
  /** Which build is in force: the installed one, else the recommended. */
  variant: string;
  variants: PluginVariantStatus[];
  /** Where a program package was unpacked, relative to the install root. */
  runtime_dir: string | null;
  version: string | null;
  /** True when the download goes through the GitHub accelerator saved on the
   *  engine page (release links only — the model mirrors are not GitHub). */
  accelerated: boolean;
  /** When this transfer started; null when nothing is running. */
  started_at: string | null;
}

/** What is being fetched: the kinds the download queue groups by. */
export type DownloadKind = "model" | "package" | "engine" | "llm" | "instrument" | "image" | "plugin";

/** One row of GET /api/downloads — a model's weights, a plugin's, an engine's
 *  or the native package, all in the same shape so one page can show them. */
export interface DownloadItem {
  /** Job id, or `plugin:<id>`; what `stopDownload` takes. */
  id: string;
  kind: DownloadKind;
  /** Which thing of that kind: model id, plugin id, null for an engine. A panel
   *  matches its own row with this, so the state survives a page switch. */
  subject: string | null;
  title: string;
  detail: string | null;
  status: "queued" | "running" | "paused" | "failed" | "done" | "cancelled";
  /** 0–1. */
  progress: number;
  received_bytes: number | null;
  total_bytes: number | null;
  message: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
  can_pause: boolean;
}

export interface DownloadsSnapshot {
  /** Running or waiting, oldest first. */
  active: DownloadItem[];
  /** Finished or failed recently, newest first. */
  recent: DownloadItem[];
}

export interface LlmModelEntry {  id: string;  name: string;
  vendor: string;
  license: string;
  size_bytes: number;
  description: string;
  recommended: boolean;
  installed: boolean;
}

/** A local LLM server (Ollama, LM Studio, a bare llama-server) found already
 *  running on this machine, so external mode can be set up in one click
 *  instead of steering everyone toward installing the managed engine. */
export interface DetectedLlmEndpoint {
  label: string;
  base_url: string;
  models: string[];
}

export interface LlmStatus {
  mode: "off" | "managed" | "external";
  engine: { installed: boolean; version: string | null; backend: string | null };
  model: LlmModelEntry | null;
  catalog: LlmModelEntry[];
  external: { base_url: string; model: string; api_key_set: boolean };
  /** Whether the managed llama-server process is currently up. Always false
   *  in external mode. */
  running: boolean;
  detected: DetectedLlmEndpoint[];
}

/** One entry of GET /api/image/status's `catalog` — an artwork checkpoint
 *  Audream can install for you, and whether it already is. */
/** One weight file and the sd-server flag it loads under. A turbo checkpoint
 *  is one of these; SD 3.5 is four (`-m`, `--clip_l`, `--clip_g`, `--t5xxl`). */
export interface ImageWeightFile {
  flag: string;
  /** Repo-relative for a catalog model, absolute for one of your own. */
  path: string;
  size_bytes: number;
}

export interface ImageModelEntry {
  id: string;
  name: string;
  vendor: string;
  license: LicenseInfo;
  /** Empty for a model whose files are already on your disk. */
  hf_repo: string;
  files: ImageWeightFile[];
  /** Total still to download — 0 when installed, and 0 for a model you
   *  supplied the files for. */
  size_bytes: number;
  description: string;
  resolution: number;
  steps: number;
  cfg: number;
  extra_args: string[];
  recommended: boolean;
  installed: boolean;
  /** "custom" means it came from your own `custom.json`. */
  source: "builtin" | "custom";
}

/** An image server already listening on this machine. Carries the API shape
 *  as well as the URL, since that is the part the user would otherwise have to
 *  know to fill in. */
export interface DetectedImageEndpoint {
  label: string;
  base_url: string;
  kind: "openai" | "a1111";
  models: string[];
}

export interface ImageStatus {
  mode: "off" | "managed" | "external";
  /** Whether artwork can be produced right now. The UI hides its generate
   *  actions on this single value rather than re-deriving the rule. */
  ready: boolean;
  /** Why not, when `ready` is false — phrased for display. */
  detail: string | null;
  engine: { installed: boolean; version: string | null; backend: string | null };
  model: ImageModelEntry | null;
  catalog: ImageModelEntry[];
  external: { kind: "openai" | "a1111"; base_url: string; model: string; api_key_set: boolean };
  /** Whether the managed sd-server process is currently up. */
  running: boolean;
  auto_artwork: boolean;
  detected: DetectedImageEndpoint[];
}

/** A custom audio endpoint, as the server returns it (the key withheld). Each
 *  one is a model in the pickers, `endpoint:<id>`. */
export interface AudioEndpoint {
  id: string;
  name: string;
  task: "sfx" | "music" | "speech";
  /** May hold `{{voice}}` or `{{language}}`, filled URL-encoded. */
  url: string;
  api_key_set: boolean;
  /** The header the key goes in and what precedes it there:
   *  `Authorization` + `Bearer ` by default. */
  api_key_header: string;
  api_key_prefix: string;
  headers: Record<string, string>;
  /** JSON with `{{variable}}` placeholders. */
  body_template: string;
  /** Dotted path to base64 audio, or a link to it, in a JSON response; "" for
   *  a raw audio body. */
  response_path: string;
  pcm_sample_rate: number;
  max_duration_s: number;
  voices: string[];
  enabled: boolean;
}

/** What PUT /api/endpoints/:id and the test take. `api_key` omitted keeps the
 *  saved key; "" clears it. */
export type AudioEndpointInput = Omit<AudioEndpoint, "id" | "api_key_set"> & {
  api_key?: string | null;
};

export interface EndpointPreset {
  id: string;
  label: string;
  hint: string;
  docs_url: string;
  /** A paid service used with the user's own key, billed by its provider. */
  hosted: boolean;
  pricing_url: string;
  endpoint: Omit<AudioEndpoint, "id" | "name" | "api_key_set" | "enabled">;
}

export interface EndpointList {
  endpoints: AudioEndpoint[];
  presets: EndpointPreset[];
  /** Template variable → what it holds. */
  variables: Record<string, string>;
}

export interface EndpointTestResult {
  duration_s: number;
  sample_rate: number;
  channels: number;
}

export interface EnhanceRequest {
  prompt: string;
  n?: number;
  category?: "sfx" | "music";
  lyrics?: boolean;
  /** The model this will actually generate with — grounds the rewrite in
   *  that model's own documented prompting conventions (e.g. Stable Audio's
   *  tempo/instrumentation emphasis vs ACE-Step's tag-style genre field)
   *  instead of generic advice. Omit for generic guidance only. */
  model?: string;
}

export interface EnhanceResponse {
  variations: string[];
  /** Short suggested keywords for Audream's own Tags field — a separate
   *  thing from `variations`, which stays a natural-phrase prompt. Apply
   *  these to `ComposerSettings.tags`, never into the prompt text. */
  tags: string[];
}

/* ------------------------------------------------------ studio assistant */

/** Re-exported rather than redeclared: the assistant and the studio planner
 *  are handed the very same snapshot. */
export type { StudioContext } from "./studio-command";
import type { DeviceSpec } from "./devices";
import type { StudioContext } from "./studio-command";

/** One turn of the studio assistant's thread. The thread lives in the page
 *  (see `assistant-store.ts`) and is sent whole on every call — the server
 *  keeps no conversation state. */
export interface AssistantTurn {
  role: "user" | "assistant";
  content: string;
}

/** A request the assistant has written, in the composer's own terms. The
 *  server has already checked it: `model` is an installed generation model,
 *  `duration_s` fits it, `lyrics` only ride on a model that sings. */
export interface AssistantProposal {
  model: string;
  prompt: string;
  negative_prompt?: string | null;
  lyrics?: string | null;
  track_name?: string | null;
  duration_s?: number | null;
  tags?: string[];
}

/** POST /api/assistant/chat — see server/src/llm/assistant.ts. */
export interface AssistantChatRequest {
  messages: AssistantTurn[];
  /** What is in the composer right now, so "make it longer" refers to it. */
  draft?: AssistantProposal | null;
  /** The timeline open beside the chat, so questions about the arrangement
   *  ("how many tracks?") are answered rather than deflected. Omitted when
   *  no studio is open. */
  studio?: StudioContext | null;
}

/** A place in the app the guide pointed at. Checked server-side against the
 *  real route table, so it is always somewhere that exists. */
export interface AssistantLink {
  to: string;
  label: string;
}

export interface AssistantChatResponse {
  reply: string;
  /** Where to go next. Empty when the answer does not point anywhere. */
  links: AssistantLink[];
  /** Which documentation the answer was drawn from ("docs/MCP.md › Tools"),
   *  so it can be checked rather than trusted. */
  sources: string[];
}

/** One empty-thread chip: the pill label, and the message tapping it sends. */
export interface AssistantOpener {
  label: string;
  text: string;
}

export interface AssistantOpenersRequest {
  studio?: StudioContext | null;
}

export interface AssistantOpenersResponse {
  openers: AssistantOpener[];
}

/** POST /api/enhance/lyrics — writes a full lyric sheet (structure tags,
 *  syllable-balanced lines) from a theme or rough draft, a different skill
 *  from rewriting the one-line caption. */
export interface EnhanceLyricsRequest {
  theme: string;
  /** The current caption/style prompt, for tag consistency. */
  style?: string;
}

export interface EnhanceLyricsResponse {
  lyrics: string;
}

/** POST /api/music/score — the native engine's composition stage on its own:
 *  it writes the ABC score and stops, so a composition can be read, edited and
 *  auditioned before a render is spent on it. Nothing is saved. */
export interface ScoreDraftRequest {
  style?: string;
  /** What the melody is written for. The engine composes from the words. */
  lyrics: string;
  /** Melody alone, or melody with its chords. */
  cot?: "full" | "melody";
  temperature?: number;
  melody_seed?: number;
  /** Which engine writes the score. Omitted keeps YuE2. */
  engine?: "yue2" | "acemusic";
  /** ACE Music only: target length; omitted lets its plan choose. */
  duration_s?: number;
  bpm?: number;
  keyscale?: string;
  timesignature?: string;
}

export interface ScoreDraftResponse {
  score: string;
}

/** POST /api/music/plan — ACE Music's arrangement plan on its own. */
export interface PlanDraftRequest {
  style: string;
  lyrics?: string;
  duration_s: number;
  bpm?: number | null;
  keyscale?: string | null;
  timesignature?: string | null;
  lm_seed?: number | null;
}

export interface PlanDraftResponse {
  plan: string;
}

/** A score read off a recording — the yue2 engine's own transcriber, so the
 *  ABC it returns can go straight back into a request. */
export interface ScoreFromAudioRequest {
  sound_id: string;
  /** Drop the chord symbols and keep the melody alone. */
  melody_only?: boolean;
  /** Which engine's transcriber reads the recording. Omitted keeps the YuE2
   *  one, which is what older callers always used. */
  engine?: "yue2" | "acemusic";
}

export interface Sound {
  id: string;
  created_at: string;
  model: string;
  prompt: string;
  negative_prompt?: string | null;
  /** Lyrics used for a lyrics-conditioned vocal generation, or null. */
  lyrics?: string | null;
  track_name?: string | null;
  /** The ABC score the model composed, when its engine reports one (the
   *  native yue2.cpp engine). Null for every other engine. */
  score?: string | null;
  /** The arrangement plan the engine wrote (acemusic.cpp's plan), when it
   *  reports one. Null for every other engine. */
  plan?: string | null;
  /** ACE Music's language-model seed, kept so a re-render starts from the
   *  same arrangement seed. */
  melody_seed?: number | null;
  /** ACE Music's flow sampler ("ab3" / "euler"). */
  sampler?: string | null;
  /** This take has saved music codes, so it can be re-rendered without the
   *  language model. */
  replayable?: boolean;
  /** Which engine rendered this ("yue2cpp" / "audiocpp"), for a model that
   *  offers more than one. Null for a single-engine model. */
  engine?: string | null;
  /** Which audio-to-audio edit made this sound from `parent_id`, if any. */
  edit?: EditKind | null;
  edit_options?: EditOptions | null;
  /** The 音频处理 ops that produced this take, in the order they ran. A take
   *  with this set is a new take in the library, and deliberately not listed as
   *  a stem of the one it came from. */
  process?: SoundEditOp[] | null;
  duration_s: number;
  seed?: number | null;
  steps?: number | null;
  cfg?: number | null;
  sample_rate: number;
  channels: number;
  /** Served from `/files/{id}.wav`. */
  file: string;
  /** 256 normalised peaks — feed straight to wavesurfer so it never decodes. */
  peaks: number[];
  favorite: boolean;
  tags: string[];
  name: string;
  size_bytes: number;
  /** The session this was generated in, or null for ungrouped sounds. */
  session_id?: string | null;
  /** The project this sound is filed under *directly* — an explicit
   *  override set from the Library. Null does not mean unfiled: the sound
   *  may still inherit one from its session. Use `effective_project_id` to
   *  display or filter by "what project is this actually in". */
  project_id?: string | null;
  /** `project_id` if set, else the project inherited from its session — unless
   *  this sound was explicitly unfiled, in which case null. Read-only: set
   *  `project_id` to file it (an override), or to `null` to take it out of its
   *  project for good, inheritance included. */
  effective_project_id?: string | null;
  /** Who asked for this. Pre-existing sounds read as `"app"` — the only
   *  source that existed before attribution was recorded. */
  source: SoundSource;
  /** Human-readable client label ("claude-code 2.1.0") for MCP-originated
   *  sounds; null for the app and anonymous API callers. */
  client?: string | null;
  /** The sound this one was derived from via a non-destructive edit (trim,
   *  normalise, reverse, gain, EQ, pitch/time-stretch), or null for an
   *  original generation. */
  parent_id?: string | null;
  /** Served URL of generated cover art (`/artwork/…png`), or null/absent.
   *  Only music tracks get one in the app. */
  artwork?: string | null;
  /** The saved Voice that read this sound, when there was exactly one — a
   *  single-voice read or a voice conversion. Null/absent for multi-voice
   *  dialogues and non-speech sounds. The library tile uses it to show the
   *  voice's avatar where a music track shows its cover. */
  voice_id?: string | null;
  /** Which library shelf this sound belongs on. Generated sounds leave it
   *  null (their model answers that); an imported file names it, because it
   *  has no model to ask. */
  category?: "voice" | "music" | "sfx" | null;
  /** Scores read off parts of this take ("from audio to score" on a range),
   *  oldest first. Only the detail read carries them; at most three. The
   *  take's own score is `score`. */
  scores?: SoundScore[];
  /** This take still carries the stream it was sung from, so the engine that
   *  sang it can continue it. False for anything audio.cpp rendered and for
   *  takes older than the stream being kept — see `editSettings`. */
  stream?: boolean;
}

/** One section score of a take — the stretch it was read from and the ABC. */
export interface SoundScore {
  id: string;
  sound_id: string;
  created_at: string;
  start_s: number;
  end_s: number;
  abc: string;
  engine?: string | null;
}

export type SoundEditOp =
  | "trim"
  | "normalize"
  | "reverse"
  | "gain"
  | "highpass"
  | "lowpass"
  | "pitch"
  | "stretch"
  | "denoise"
  /** 人声自然化: de-ess the sibilance and add a little breath. */
  | "vocal"
  /** 峰值标准化: lift the loudest sample to the ceiling, clip the rest. */
  | "peak";

/** One non-destructive edit — always produces a new derived `Sound` rather
 *  than mutating the source. Only the fields the chosen `op` needs matter. */
export interface SoundEditRequest {
  op: SoundEditOp;
  /** `op: "trim"` — manual in/out points, in seconds. */
  start_s?: number;
  end_s?: number;
  /** `op: "normalize"` — defaults to -16 LUFS server-side if omitted. */
  target_lufs?: number;
  /** `op: "gain"`. */
  gain_db?: number;
  /** `op: "highpass" | "lowpass"`. */
  cutoff_hz?: number;
  /** `op: "pitch"`. */
  semitones?: number;
  /** `op: "stretch"` — >1 shortens (faster), <1 lengthens (slower). */
  rate?: number;
  /** `op: "denoise"` — 0..1; the server defaults to 0.6. */
  strength?: number;
}

/**
 * What 音频处理 renders before anything is kept.
 *
 * `token` names an audio file the server wrote for this audition and will
 * delete when the dialog is done with it — it is not in the library, has no
 * row, and promoting it (`saveProcessedSound`) is what turns it into a take.
 */
export interface SoundProcessPreview {
  token: string;
  /** `/previews/<token>.wav`. */
  file: string;
  duration_s: number;
  peaks: number[];
  /** The ops that actually ran, in the order the server applied them. */
  applied: SoundEditOp[];
}

export interface GenerateRequest {
  model: string;
  prompt: string;
  negative_prompt?: string | null;
  /** Lyrics for a lyrics-conditioned vocal model (ACE-Step). Ignored by
   *  models whose `supports.lyrics` is false. */
  lyrics?: string | null;
  track_name?: string | null;
  /** Which engine to run, for a model that offers a choice (`Model.engines`).
   *  Omitted or null means the model's own default engine. */
  engine?: string | null;
  /** An ABC score to sing — the native YuE2 engine reads it; empty lets the
   *  model compose one. */
  score?: string | null;
  /** An arrangement plan to follow (acemusic.cpp's plan). */
  plan?: string | null;
  /** Score mode for the native YuE2 engine: melody + chords, melody only, or
   *  none. */
  cot?: "full" | "melody" | "off" | null;
  /** Let the model decide the length: the native engine sings the whole score
   *  it composed rather than cutting it to `duration_s`. */
  auto_duration?: boolean | null;
  /** Composition temperature (how adventurous the planned melody is). */
  abc_temperature?: number | null;
  /** Composition seed, separate from `seed` (the performance). */
  melody_seed?: number | null;
  /** The chords the composed score is held to: section name to the symbols it
   *  cycles, `"*"` for every section without a list, plus the strength against
   *  a section copying the previous one's opening. */
  harmony?: {
    chords?: Record<string, string[]> | null;
    strength?: number | null;
    outside_bonus?: number | null;
    section_strength?: number | null;
    follow?: string[] | null;
  } | null;
  /** Sampling of the audio-codes stage; a null field keeps the checkpoint's
   *  own preset. */
  semantic_sampling?: {
    temperature?: number | null;
    top_p?: number | null;
    top_k?: number | null;
    repetition_penalty?: number | null;
    /** 1–100: the protocol caps the window here. */
    penalty_window?: number | null;
    min_tokens?: number | null;
  } | null;
  /** Edit an existing library sound instead of rendering from scratch.
   *  Needs `edit`; the model must declare `supports.<edit>`. The result
   *  comes back as a new sound whose `parent_id` is this one. */
  source_sound_id?: string | null;
  /** Re-render this ACE Music take from its saved music codes; only used when
   *  the fields that shaped them are still the same. */
  replay_sound_id?: string | null;
  /** "extend" continues the source to `duration_s` total; "cover" re-renders
   *  it in the style of `prompt` at the source's length; "repaint" redoes
   *  `edit_options.repaint_start_s..repaint_end_s`. */
  edit?: EditKind | null;
  edit_options?: EditOptions | null;
  duration_s: number;
  seed?: number | null;
  steps?: number | null;
  cfg?: number | null;
  /** Family-specific request options for this render, by audio.cpp's own key
   *  names (ACE-Step's `shift`). A family that does not list a key ignores
   *  it, so the form only sends what `Model.params` advertises. */
  request_options?: Record<string, string | number> | null;
  variations?: number;
  tags?: string[];
  /** Group this generation into an existing session. Omit and the server
   *  starts a new one titled from the prompt; the id comes back on the job's
   *  `request`, which is how the composer learns which session it is in. */
  session_id?: string | null;
  /** File a brand-new session into this project the moment it's created.
   *  Only takes effect when `session_id` is absent — an existing session's
   *  project is changed with `renameSession`'s sibling, `setSessionProject`. */
  project_id?: string | null;
  /** Attribution for the resulting sounds. The app always sends
   *  `{source: "app"}` (see `useGenerate`); omitting it entirely is what an
   *  external API caller does, and reads as `source: "api"` on the server. */
  origin?: Origin;
  /** Split the render before the job reports done, and hand back the stems
   *  instead of the mix. The mix still lands in the library as their parent —
   *  the job's `sources` names it. Omit for a plain render. */
  separate?: (StemSelection & { model?: string | null }) | null;
}

/**
 * Which stems to keep out of a split, and what happens to the rest.
 *
 * `keep` empty means all of them, which is what every caller sent before
 * choosing existed. "discard" throws the others away; "merge" sums them into
 * one `rest` sound — the original minus what was taken out, so the pieces
 * still add back up to the take you started from.
 */
export interface StemSelection {
  keep: string[];
  rest: "discard" | "merge";
}

/** What htdemucs and its siblings produce. A default for a picker that has to
 *  offer something before any separation has actually run — the real names
 *  come from the separator's own output. */
export const COMMON_STEM_NAMES = ["vocals", "drums", "bass", "other"];

export type SoundSource = "app" | "api" | "mcp";

export interface Origin {
  source: SoundSource;
  client_name?: string | null;
  client_version?: string | null;
}

/** One working thread of related generations — the "chat" a Recent entry
 *  opens back into. Sounds can exist without one (API/MCP, or made before
 *  sessions existed), so the Library stays the flat view over everything. */
/**
 * A durable thread: what happened in one studio, in order.
 *
 * Distinct from `Session`, which groups the *sounds* one run of generations
 * produced. This groups the causes — what was asked, what it did, what came
 * of it — and survives the browser it was typed in.
 */
export interface Conversation {
  id: string;
  title: string;
  /** The studio it happened in, or null for a thread held outside one. */
  story_id: string | null;
  created_at: string;
  updated_at: string;
  entry_count: number;
}

/** One turn of cause and effect. All three halves are optional because not
 *  every turn has all three — see server/src/history.ts. */
export interface HistoryEntry {
  id: string;
  conversation_id: string;
  position: number;
  role: "user" | "assistant";
  content: string;
  /** One line per edit, in the words the chat used when it applied them. */
  actions: string[];
  /** Sounds this turn produced, so the entry can play them back. */
  sound_ids: string[];
  /** The job that carried it out — the bridge across to the logs. */
  job_id: string | null;
  created_at: string;
}

/** What a caller appends. `id` and `position` are the server's to assign. */
export interface NewHistoryEntry {
  role: "user" | "assistant";
  content?: string;
  actions?: string[];
  sound_ids?: string[];
  job_id?: string | null;
}

export interface Session {
  id: string;
  title: string;
  created_at: string;
  /** Bumped on every generation; Recent is ordered by this. */
  updated_at: string;
  sound_count: number;
  /** The project this session is nested in, if any. Every sound generated in
   *  it inherits this project automatically, unless moved out directly. */
  project_id?: string | null;
}

/** A folder for sounds you file into it — a game's footstep set, a client's
 *  brief — that outlives any one working session. Unlike a session, deleting
 *  a project only unfiles its sounds; they stay in the library. */
export interface Project {
  id: string;
  name: string;
  created_at: string;
  /** The user's own memo on the project; null when they never wrote one. */
  notes?: string | null;
  sound_count: number;
}

/**
 * Which tool a story belongs to.
 *
 * "script" is the Script Builder — words first: a script beside the timeline,
 * a cast, lines you voice and re-voice. "music" is the Music Builder — a
 * prompt, takes, and clips you arrange. They share the timeline, the library
 * and the chat; what differs is what you start from, which is why this is
 * chosen when the story is created rather than guessed from what landed on
 * the timeline afterwards.
 */
export type StoryBuilder = "script" | "music";

/** Where a story opens, by which builder owns it. The one place that turns a
 *  story into a URL. */
export function studioPath(story: Pick<Story, "id" | "builder">): string {
  return `/studio/${story.builder}/${story.id}`;
}

/**
 * A script that stays: ordered lines you keep coming back to and rearranging.
 *
 * The distinction from a Session is what each one is *for*. A session is a log
 * of what you made in one sitting; a story is a document — its lines have a
 * place in the script and a place in time, survive being regenerated, and get
 * mixed down as a whole.
 */
/**
 * One clip on a story's timeline, reduced to the three numbers it takes to
 * draw the arrangement small — see `StoryShape`.
 *
 * Not a StorySegment on purpose: the shelf asks for up to 200 stories at
 * once, and a lane, a start and a length is the whole picture at thumbnail
 * size. Text, voices and peaks would be bytes spent on pixels nobody can
 * resolve, and the one-letter keys are the same economy.
 */
export interface TimelineClip {
  /** Lane the clip sits in. */
  t: number;
  /** Start, in seconds from the top of the story. */
  s: number;
  /** Length, in seconds, as the timeline would draw it — a line written but
   *  not yet spoken carries the same word-count estimate the studio gives it
   *  rather than a zero. */
  d: number;
}

/**
 * The reference video a story is being built against — one per story, if any.
 *
 * The band covers story seconds `[start_s, start_s + (out_s - in_s)]` and
 * shows source second `in_s + (t - start_s)` at story second `t`. Deliberately
 * not a clip: it is never mixed down, never counted, and never on a lane.
 */
export interface StoryVideo {
  /** Bare filename in the data directory's `media/`. Not a path. */
  filename: string;
  /** What the file was called where it came from. */
  name: string;
  /** The whole file's length; `out_s` may be shorter. */
  duration_s: number;
  width: number;
  height: number;
  start_s: number;
  in_s: number;
  out_s: number;
  /** The contact sheet of sampled frames, or null when none was taken. */
  sprite: string | null;
  sprite_frames: number;
  sprite_w: number;
  sprite_h: number;
  created_at: string;
}

/** Retrim or reposition the band. Every field is optional; the server clamps
 *  each to the file's own length, so a drag past the end lands on the end. */
export interface StoryVideoPatch {
  start_s?: number;
  in_s?: number;
  out_s?: number;
}

export interface Story {
  id: string;
  title: string;
  created_at: string;
  /** Bumped on every edit to the story or any of its lines; the sidebar is
   *  ordered by this. */
  updated_at: string;
  project_id?: string | null;
  /** The story's default delivery — what every line is read with unless it
   *  carries its own. */
  request_options: Record<string, string>;
  segment_count: number;
  /** Which studio this story belongs to, guessed server-side from what its
   *  clips actually are: a spoken line makes it "voice"; otherwise the
   *  category of the models behind its clips. Null for an empty story, or one
   *  whose clips don't say either way — recomputed on every read, not a field
   *  you can set. */
  studio?: "voice" | "music" | "sfx" | null;
  /** Which of the two builders opens this story. Unlike `studio` this is
   *  stored: it is the choice made at the "new sound" door, and a brand-new
   *  story has no clips to guess from. Stories written before the split fall
   *  back to whatever `studio` guessed, server-side. */
  builder: StoryBuilder;
  /** Every clip's placement, for drawing the arrangement as a thumbnail. Only
   *  the list fills this in: a story you have opened has the real timeline
   *  beside it. Capped server-side, so a very long story previews its
   *  opening. */
  timeline?: TimelineClip[];
  /** The video this story is being built against. Only the single-story read
   *  fills it in — the shelf draws arrangements, not films — so `undefined`
   *  here means "not asked", and `null` means "this story has no video". */
  video?: StoryVideo | null;
}

/**
 * One line of a story, and one clip on its timeline.
 *
 * `position` is the reading order and `start_s`/`track_index` are the
 * placement, but the placement is what decides the order: drag a clip later in
 * time and the script re-reads to match, because the order things happen in is
 * the order they are read in. A line with no `sound_id` hasn't been spoken yet
 * — the normal state for anything just typed.
 */
export interface StorySegment {
  id: string;
  story_id: string;
  /** Reading order in the card list. */
  position: number;
  /** Which timeline lane the clip sits in. */
  track_index: number;
  speaker?: string | null;
  voice_id?: string | null;
  text: string;
  language?: string | null;
  sound_id?: string | null;
  /** "pause" is a written beat of silence — no text, no voice, no audio, just
   *  a `duration_s`. It keeps the script reading the way it sounds. */
  kind: "line" | "pause";
  /** How far into the source sound this clip starts. With `duration_s` (how
   *  much of it plays) this trims a clip without touching its audio, so a
   *  shortened clip can always be lengthened again. */
  trim_start_s: number;
  /** Hydrated by the segment list, so the timeline has every clip's peaks
   *  without a request per clip. */
  sound?: Sound | null;
  start_s: number;
  duration_s?: number | null;
  /** Seconds of fade at each end. A hard edge is a click wherever the cut did
   *  not land on a zero crossing, so these are worth having on any clip whose
   *  edges you moved. Overlapping clips also crossfade over the overlap
   *  without either of these being set — see the timeline. */
  fade_in_s: number;
  fade_out_s: number;
  /** This line's own delivery knobs, by the model family's option names.
   *  Empty means it follows the story's default. */
  request_options: Record<string, string>;
  /** The notes a MIDI take was rendered from, so the clip can be reopened in
   *  the piano roll and rendered again. Null (or absent, from an older
   *  server) for every clip that is only audio. */
  midi?: ClipMidi | null;
  /** Left out of both playback and the export mixdown. */
  muted: boolean;
  gain_db: number;
  created_at: string;
  updated_at: string;
}

/**
 * The notes behind a MIDI take, kept on the clip it became — see the server's
 * `clipMidiSchema`.
 *
 * A take places as two clips, the dry synth render and the ACE-Step cover of
 * it, and both carry this. `take_id` is what ties them together: not a
 * segment id, because undo and redo recreate clips under new ids.
 */
export interface ClipMidi {
  /** Seconds from the start of the take. */
  notes: { note: number; velocity: number; start_s: number; duration_s: number }[];
  /** The roll's tempo, for its bar grid. */
  bpm?: number;
  /** The dry synth preset (lib/midi `INSTRUMENTS`). */
  instrument: string;
  /** What the cover asked for; null on a take only placed dry. */
  cover?: { prompt: string; strength: number } | null;
  role: "dry" | "cover";
  take_id: string;
}

/**
 * A lane and the controls that belong to it.
 *
 * Separate from the clips on it because they answer different questions: a
 * clip's `muted` is "leave this line out", a track's is "I am not listening to
 * this part right now". A track with default settings has no row at all.
 */
export interface StoryTrack {
  story_id: string;
  track_index: number;
  /** Null until named; falls back to the lane number. */
  name: string | null;
  muted: boolean;
  /** With any track soloed, only soloed tracks are heard. */
  soloed: boolean;
  gain_db: number;
  /** The insert chain, in order — the device rack. Stored with the track so
   *  an agent's change over MCP reaches the studio; heard on the timeline,
   *  not in the export mixdown. */
  devices: DeviceSpec[];
}

export interface TrackPatch {
  name?: string | null;
  muted?: boolean;
  soloed?: boolean;
  gain_db?: number;
  /** Replaces the whole chain; [] empties it. */
  devices?: DeviceSpec[];
}

export interface SegmentCreate {
  speaker?: string | null;
  voice_id?: string | null;
  text?: string;
  language?: string | null;
  track_index?: number;
  /** Omit to append to the end of the script. */
  position?: number | null;
  /** Omit and the clip lands after everything already on its track, rather
   *  than stacking at 0:00. */
  start_s?: number | null;
  /** Drop an existing library sound onto the timeline instead of writing a
   *  line to be spoken — a score bed, a sound effect, a take from elsewhere. */
  sound_id?: string | null;
  kind?: "line" | "pause";
  /** A pause's length, or how much of `sound_id` plays. Ignored for a spoken
   *  line, whose duration comes from its audio. */
  duration_s?: number | null;
  request_options?: Record<string, string>;
  /** Clip state, so a clip can be put back exactly as it was. */
  trim_start_s?: number;
  fade_in_s?: number;
  fade_out_s?: number;
  gain_db?: number;
  muted?: boolean;
  /** A MIDI take's notes. */
  midi?: ClipMidi | null;
}

export interface SegmentPatch {
  speaker?: string | null;
  voice_id?: string | null;
  text?: string;
  language?: string | null;
  track_index?: number;
  start_s?: number;
  /** Point the clip at different audio, keeping where it sits and how it is
   *  trimmed — what a repaint from the timeline lands as. */
  sound_id?: string | null;
  muted?: boolean;
  gain_db?: number;
  /** For a pause, its length. For a clip, how much of its source plays. */
  duration_s?: number;
  trim_start_s?: number;
  fade_in_s?: number;
  fade_out_s?: number;
  /** `{}` clears the override and puts the line back on the story default. */
  request_options?: Record<string, string>;
  /** New notes for a re-rendered take; null forgets them. */
  midi?: ClipMidi | null;
}

/** Model and tuning for one take. Lives on the request rather than the segment
 *  because regenerating a line through a different model is the point. */
export interface SegmentGenerate {
  model: string;
  seed?: number | null;
  steps?: number | null;
  cfg?: number | null;
  load_options?: Record<string, string>;
  /** Delivery for this take only, overriding what the line and story store.
   *  Omit to read the line the way it is written. */
  request_options?: Record<string, string>;
}

export type JobKind =
  | "generate"
  | "download"
  | "separate"
  | "speak"
  | "convert"
  | "segment"
  | "export"
  /** A model self-test: one short render, timed, nothing saved. */
  | "selftest"
  /** Speech to text for a voice clip's transcript. */
  | "transcribe";
/** What `POST /api/transcribe` answers. */
export interface Transcription {
  text: string;
  /** As the model names it ("English"), or null when it did not say. */
  language: string | null;
  model: string;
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

/** A stable name for a class of failure. Mirrors `server/src/failure.ts`. */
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
  /** The local engine took the request and never answered. */
  | "engine_unresponsive";

export interface FailureFix {
  /** States its effect: "Download it in Models". */
  label: string;
  /** An app route. */
  to: string;
}

/** What went wrong, in the user's terms, with the raw text kept whole. The
 *  server builds it (`buildFailure`) and `FailureCard` renders it. */
export interface Failure {
  topic: FailureTopic | null;
  title: string;
  hint: string | null;
  fixes: FailureFix[];
  terminal: boolean;
  stage: string | null;
  detail: string;
}

/** A failed download as the server remembers it: the failure, and when. */
export interface DownloadFailure extends Failure {
  /** ISO 8601. */
  at: string;
}

export interface Job {
  id: string;
  kind: JobKind;
  status: JobStatus;
  phase: JobPhase;
  progress: number;
  message?: string | null;
  error?: string | null;
  /** Set alongside `error` when the job failed. */
  failure?: Failure | null;
  request?: unknown;
  /** Always carries `sounds`; some jobs add their own keys — a story built
   *  from a sound returns `story_id`, so the caller can go there. */
  result?: { sounds: string[]; story_id?: string; [key: string]: unknown } | null;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  /** 1-indexed position among jobs still waiting; null once running or terminal. */
  queue_position?: number | null;
  /** Rough estimated seconds until this job starts running, derived from
   * recent job durations for the same model. Null with no timing history. */
  eta_s?: number | null;
}

/**
 * A named library. Switching profile points the server at another data
 * directory — its own sounds, stories, voices and settings — while the model
 * weights and runtimes stay shared, so a switch takes a moment rather than a
 * re-download.
 */
export interface Profile {
  /** Slug derived from `name` at creation, and fixed thereafter — it is the
   *  directory name on disk. */
  id: string;
  name: string;
  /** ISO timestamp. Empty for the built-in default profile, which was never
   *  created — it is the data directory itself. */
  created_at: string;
  data_dir: string;
  active: boolean;
}

export interface ProfileList {
  active: string;
  profiles: Profile[];
}

export interface Settings {
  data_dir: string;
  hf_token_set: boolean;
  github_token_set: boolean;
  output_format: "wav" | "mp3" | "flac";
  normalize_lufs: number | null;
  trim_silence: boolean;
  auto_unload_minutes: number;
  /** "auto" autodetects cuda/mps/cpu; an unavailable forced choice falls back. */
  device: "auto" | "cuda" | "mps" | "cpu";
  /** OTLP/HTTP collector base URL for MCP call traces + metrics, or "" when
   *  unset. Ignored while the server's OTEL_EXPORTER_OTLP_ENDPOINT env var is
   *  set — see `McpStatus.otel.source`. */
  otel_endpoint: string;
  /** Ids from AudioCppCatalogEntry the user has opted into. Empty by default
   *  — audio.cpp's always_on models don't need to be in here. */
  enabled_audiocpp_models: string[];
  /** Where the audio engine and its weights come from. No "off": audio.cpp is
   *  the only thing that generates audio here. "managed" is our own install;
   *  "external" is an audio.cpp the user already runs, sharing its weights. */
  audiocpp_mode: "managed" | "external";
  /** Which hub downloads prefer. A model published on one hub only ignores
   *  it — see `AudioCppCatalogEntry.download_source` for the per-entry answer. */
  weights_source: "modelscope" | "hf" | "hf-mirror";
  /** Which engine reads a score off a recording (the score icon on a sound):
   *  audio.cpp's SheetSage2, or yue2's own transcriber whose score can be sung
   *  back. Defaults to audio.cpp. */
  score_engine: "audiocpp" | "yue2";
  /** model id -> chosen quantisation (Q8/F16/…), as picked on the model page. */
  model_variants: Record<string, string>;
  /** The packages folder actually in force, always resolved — never null. */
  audiocpp_models_dir: string;
  /** model id → the outside folder its weights are read from. Empty for every
   *  model Audream downloaded itself. */
  local_model_dirs: Record<string, string>;
  /** GitHub accelerator prefix (e.g. `https://gh-proxy.com/`) the engine page
   *  composes release links with, or "". */
  accelerator_prefix: string;
  /** Where generated audio is written, always resolved — never null. Set
   *  independently of `audiocpp_models_dir`: weights are bulk you can
   *  re-download, sounds are the work you cannot. */
  sounds_dir: string;
  /** Which YuE2 quant the yue2.cpp engine loads ("q8_0" by default). */
  yue2_native_backbone?: string;
  /** "off" by default. "managed" talks to a locally-installed llama-server;
   *  "external" talks to an OpenAI-compatible endpoint the user points at. */
  llm_mode: "off" | "managed" | "external";
  /** Catalog id — see GET /api/llm/status's `catalog`. Only used in "managed" mode. */
  llm_model: string;
  llm_external_base_url: string;
  llm_external_model: string;
  llm_external_api_key_set: boolean;
  /** "off" by default — no artwork anywhere. "managed" runs a locally
   *  installed sd-server; "external" talks to an image endpoint the user
   *  already runs. Mirrors `llm_mode`, deliberately. */
  image_mode: "off" | "managed" | "external";
  /** Catalog id — see GET /api/image/status's `catalog`. "managed" mode only. */
  image_model: string;
  /** Which API the external endpoint speaks. Not detectable from a base URL,
   *  so it is declared rather than guessed. */
  image_external_kind: "openai" | "a1111";
  image_external_base_url: string;
  image_external_model: string;
  image_external_api_key_set: boolean;
  /** Queue cover art automatically after a music generation. Off by default:
   *  the image engine competes for the audio model's VRAM. */
  image_auto_artwork: boolean;
  /** ISO timestamp of when first-run setup was finished or skipped, or null
   *  for a profile that has never been through it. What gates the onboarding
   *  wizard — see `lib/onboarding.ts`. */
  onboarded_at: string | null;
  /** Ask once a day whether a newer version exists. See Settings → Updates. */
  update_check: boolean;
  /** `owner/repo` of the GitHub repository this build updates from; null when
   *  the build has no feed of its own. */
  update_repo?: string | null;
  /** Where a submitted report goes, and the key that endpoint wants. */
  feedback_endpoint?: string;
  feedback_key?: string;
  /** Absent from an older server, which only had the full setup. */
  setup?: SetupMode;
  setup_include_local?: boolean;
}

/** One downloadable installer, as the release manifest lists it. */
export interface UpdateAsset {
  label: string;
  url: string;
  sha256: string | null;
  size: number | null;
}

export type InstallerPhase =
  | "idle"
  | "downloading"
  | "paused"
  | "verifying"
  | "ready"
  | "installing"
  | "failed";

/** Where the installer download has got to. */
export interface InstallerState {
  phase: InstallerPhase;
  version: string | null;
  file: string | null;
  label: string | null;
  done: number;
  total: number;
  bytesPerSecond: number;
  error: string | null;
  /** False on a build that cannot replace itself (a dev run, or not Windows). */
  supported: boolean;
}

/** A full copy of an older version, left by the installer before an update. */
export interface InstalledVersion {
  stamp: string;
  version: string | null;
  created_at: string | null;
  bytes: number;
}

/** An installer still sitting under `data/updates` for a version already on
 *  disk — what 设置 → 常规 → 清除缓存 can reclaim. */
export interface InstallerLeftover {
  version: string;
  bytes: number;
}

/** What that button would remove: the waveform/preview caches, and the
 *  installers of versions this build already has. */
export interface CacheUsage {
  cache_bytes: number;
  cache_files: number;
  installers: InstallerLeftover[];
  installer_bytes: number;
  total_bytes: number;
  /** Folders kept on purpose (a newer version, a transfer still running). */
  kept: string[];
}

export interface CacheClearResult {
  freed_bytes: number;
  files: number;
  kept: string[];
}

/** What the daily update check knows. See Settings → Updates. */
export interface UpdateStatus {
  /** False when the check is off, unconfigured, or AUDREAM_UPDATE_CHECK=0. */
  enabled: boolean;
  disabled_by: "env" | "setting" | "repo" | null;
  current: string;
  latest: string | null;
  /** `latest` is newer than `current` (and the check is on). */
  available: boolean;
  /** The release page for `latest`, always on github.com. */
  url: string | null;
  /** What the release says changed, when the manifest carries it. */
  notes: string | null;
  /** The same notes in Chinese, when the release carries them. */
  notes_zh: string | null;
  notes_url: string | null;
  /** `…/compare/v<old>...v<new>` — the diff an agent reads to migrate a
   *  customised install. */
  compare_url: string | null;
  repo: string | null;
  downloads: UpdateAsset[];
  checked_at: string | null;
  /** Where the request goes, so the page can say so. */
  endpoint: string;
  error: string | null;
  installer: InstallerState;
  /** Where the app is installed, for the migration note. Null off a desktop
   *  install. */
  install_dir: string | null;
  /** The released history this build carries, newest first. Its notes are the
   *  ones written when each release was cut. */
  changelog?: ChangelogEntry[];
}

/** One released version, as the update page lists it. */
export interface ChangelogEntry {
  version: string;
  date: string | null;
  /** One string per change; `**bold**` marks the sentence that names it. */
  notes: string[];
  /** The same changes in Chinese, index for index. Absent on a version the
   *  Chinese changelog does not cover, and the page shows the English then. */
  notes_zh?: string[];
}

/** `hf_token` is write-only — the server never echoes it back. */
export interface SettingsPatch {
  output_format?: "wav" | "mp3" | "flac";
  normalize_lufs?: number | null;
  trim_silence?: boolean;
  auto_unload_minutes?: number;
  hf_token?: string;
  github_token?: string;
  device?: "auto" | "cuda" | "mps" | "cpu";
  otel_endpoint?: string;
  /** Replaces the whole list — send every id that should stay enabled, not
   *  just the one being added or removed. */
  enabled_audiocpp_models?: string[];
  audiocpp_mode?: "managed" | "external";
  /** Which engine reads a score off a recording. See `score_engine` above. */
  score_engine?: "audiocpp" | "yue2";
  /** Which hub downloads prefer: 魔搭, Hugging Face, or hf-mirror.com. */
  weights_source?: "modelscope" | "hf" | "hf-mirror";
  /** Replaces the whole map — model id -> variant id. */
  model_variants?: Record<string, string>;
  /** Empty string restores the managed default. */
  audiocpp_models_dir?: string;
  /** Replaces the whole map — model id → a folder outside Audream its weights
   *  are read from. `{}` disconnects every local model. */
  local_model_dirs?: Record<string, string>;
  /** GitHub accelerator prefix; empty string turns it off. */
  accelerator_prefix?: string;
  /** Where generated audio is written. Empty string restores the default
   *  (`<data dir>/sounds`). Changing it moves the existing library across, so
   *  the server refuses while anything is generating. */
  sounds_dir?: string;
  /** Which YuE2 quant yue2.cpp loads (and the weights row downloads). */
  yue2_native_backbone?: "bf16" | "q8_0" | "q6_k";
  /** The adapters the music composer stacks — folder ids under `data/lora/yue2`
   *  and one strength each. Replaces the whole list. */
  lora_yue2?: LoraMount[];
  /** The same list for ACE-Step. Stored, not mounted yet. */
  lora_ace?: LoraMount[];
  llm_mode?: "off" | "managed" | "external";
  llm_model?: string;
  llm_external_base_url?: string;
  llm_external_model?: string;
  /** Write-only, like `hf_token` — the server never echoes it back. */
  llm_external_api_key?: string;
  image_mode?: "off" | "managed" | "external";
  image_model?: string;
  image_external_kind?: "openai" | "a1111";
  image_external_base_url?: string;
  image_external_model?: string;
  /** Write-only, like `hf_token`. */
  image_external_api_key?: string;
  image_auto_artwork?: boolean;
  /** Mark first-run setup done (an ISO timestamp) or, with "", undo it so the
   *  wizard opens again. */
  onboarded_at?: string;
  update_check?: boolean;
  /** `owner/repo`; an empty string clears it. */
  update_repo?: string;
  /** Where a submitted report goes, and the key that endpoint wants. */
  feedback_endpoint?: string;
  feedback_key?: string;
  setup?: SetupMode;
  setup_include_local?: boolean;
}

/**
 * One directory, as GET /api/fs/dirs answers it — what the folder pickers in
 * Settings walk around in.
 *
 * The server's filesystem, deliberately, not the browser's: the path being
 * chosen is one the server will write to, and a browser file input cannot
 * produce a real one anyway.
 */
export interface DirectoryListing {
  /** The folder actually listed, resolved. May differ from what was asked for
   *  — a path that no longer exists resolves to its nearest living ancestor. */
  path: string;
  /** One level up, or null at a filesystem root. */
  parent: string | null;
  /** The server's path separator, so paths built client-side match its
   *  platform rather than ours. */
  separator: string;
  home: string;
  /** Whether the server can write here. A hint for the UI — the real check
   *  happens when the setting is saved. */
  writable: boolean;
  /** Drive letters on Windows, a single "/" elsewhere. The only way to cross
   *  from one drive to another, since ".." from a drive root stays put. */
  roots: { name: string; path: string }[];
  /** Subdirectories only — no files, ever. Empty for a folder the server can
   *  see but not open. */
  entries: { name: string; path: string }[];
}

/** What a model self-test reports: one short render through the normal
 *  path, timed, nothing saved. */
export interface ModelSelfTest {
  model: string;
  ok: boolean;
  device: string;
  elapsed_s: number;
  rendered_s: number | null;
  error: string | null;
}

export interface HealthStatus {
  status: string;
  version: string;
  device: string;
  gpu_name?: string | null;
  vram_total_mb?: number | null;
  vram_free_mb?: number | null;
  loaded_model: string | null;
  queue_length: number;
}

export interface SoundsPage {
  items: Sound[];
  total: number;
}

/**
 * What `/api/sounds/:id/waveform` answers with.
 *
 * `peaks` is normalised to [0,1] like `Sound.peaks`, only denser (2048 values
 * rather than 256), and `duration_s` is measured from the samples themselves —
 * that is the duration the picture was drawn against, so the two always agree.
 */
export interface SoundWaveform {
  peaks: number[];
  duration_s: number;
}

export interface SoundQuery {
  limit?: number;
  offset?: number;
  q?: string;
  tag?: string;
  favorite?: boolean;
  model?: string;
  /** Match any of these model ids — how a Library category page (SFX, Music,
   *  Text to Speech) narrows to its category without pulling every sound and
   *  filtering client-side, which silently drops matches once the category's
   *  sounds fall past the first page of the unfiltered list. */
  models?: string[];
  /** Only sounds no model made (imports and recordings). ANDs with
   *  `category`, unlike `models`, which widens a shelf. */
  local?: boolean;
  /** Length window in seconds, inclusive. The Library's duration filter sends
   *  one side of it ("under 30 seconds" is `max_duration: 30`). */
  min_duration?: number;
  max_duration?: number;
  session_id?: string;
  project_id?: string;
  /** Sibling group derived from one source (edits, stems) — not a recursive
   *  tree, just the direct children sharing this parent. */
  parent_id?: string;
  /** Sounds read in one saved voice — the Voice Lab's per-voice history. */
  voice_id?: string;
  source?: SoundSource;
  /** A category page's own filter: the sound's stated shelf (imported files)
   *  or its model being one of `models` (generated sounds). `story` is the
   *  studio's shelf: the mixdown is written with the model id "story". */
  category?: "voice" | "music" | "sfx" | "story";
}

export interface SoundPatch {
  name?: string;
  favorite?: boolean;
  tags?: string[];
  /** A new ABC score for the take. Changing it does not touch the audio, and
   *  clears the saved ACE music codes so "same arrangement" cannot ignore the
   *  edit. Only the Pattern editor sends this. */
  score?: string;
  /** Move the sound into a project, or (explicit `null`) out of one — an
   *  override that beats whatever it would otherwise inherit from its
   *  session. Omit entirely to leave filing untouched. */
  project_id?: string | null;
}

export interface TagCount {
  tag: string;
  count: number;
}

/** Tail of the server's rotating log file. Raw lines: parsing lives in the UI
 *  so the wire format stays whatever the server's logger writes. */
/** One report from Settings → Updates: what the person wrote, and whether the
 *  machine details travel with it. */
export interface FeedbackReport {
  kind: "feedback" | "suggestion";
  text: string;
  /** An address or handle to answer to, when the person wants one. */
  contact?: string;
  /** The block the card showed — assembled and masked there. */
  diagnostics?: string;
  include_diagnostics: boolean;
}

export interface LogTail {
  lines: string[];
  /** Days the server keeps before dropping the oldest lines, so the page can
   *  say so instead of the user wondering why yesterday is gone. */
  keepDays?: number;
  /** The log's file name, for "the full log is called …". */
  file?: string;
}

/**
 * Repaint a highlighted window of a sound (POST /api/repaint).
 *
 * Only the window is required: the model, the length of the result and the
 * lyrics are inherited from the source, because a repaint that changed any of
 * those would be a new take rather than a repaint.
 */
export interface RepaintRequest {
  source_sound_id: string;
  start_s: number;
  end_s: number;
  /** What should be there instead. Omit to keep the source's own prompt. */
  prompt?: string | null;
  lyrics?: string | null;
  model?: string | null;
  /** 0 stays close to what was there, 1 is free to replace it. */
  strength?: number | null;
  mode?: "balanced" | "conservative" | "aggressive" | null;
  seed?: number | null;
  variations?: number;
  session_id?: string | null;
  project_id?: string | null;
  origin?: Origin;
}

export interface JobRef {
  job_id: string;
}

/** Unsubscribe function returned by {@link AudreamApi.subscribeJob}. */
export type Unsubscribe = () => void;

/* ------------------------------------------------------------------- mcp */
//
// "Agents" — the app's view of the MCP surface: which clients have connected,
// what they've called, and how it went. Mirrors backend/src/soundbox/schemas.py.

export interface McpToolInfo {
  name: string;
  title?: string | null;
  description: string;
  /** Total calls to this tool since the server started tracking (persisted,
   *  so this survives a restart). */
  calls: number;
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
  /** A call from this client finished (or is running) in the last ~10 min. */
  active: boolean;
}

export type McpCallStatus = "running" | "ok" | "error";

export interface McpCall {
  id: string;
  ts: string;
  tool: string;
  status: McpCallStatus;
  client_name?: string | null;
  client_version?: string | null;
  session_id?: string | null;
  transport: "http" | "stdio";
  args: Record<string, unknown>;
  duration_ms?: number | null;
  error?: string | null;
  job_id?: string | null;
  sound_ids: string[];
  /** OTel trace id (hex), when an exporter is configured. */
  trace_id?: string | null;
}

export interface OtelStatus {
  enabled: boolean;
  /** Whether the `soundbox[otel]` extra is importable on the server. */
  installed: boolean;
  endpoint?: string | null;
  /** Where `endpoint` came from — "env" wins over the settings value. */
  source: "env" | "settings" | "none";
  service_name: string;
  error?: string | null;
}

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  files: string[];
  /** Target id -> absolute install path, for targets it's already on. */
  installed_at: Record<string, string>;
}

export interface SkillTarget {
  id: string;
  label: string;
  path: string;
  /** Whether the parent directory exists on this machine — dims targets
   *  that don't apply (e.g. Cursor not installed). */
  exists: boolean;
}

export interface McpStatus {
  /** The streamable-HTTP URL an agent should be pointed at. */
  endpoint: string;
  stdio_command: string;
  server_name: string;
  server_version: string;
  tools: McpToolInfo[];
  clients: McpClient[];
  calls_total: number;
  errors_total: number;
  /** Sounds in the library whose source is "mcp". */
  sounds_total: number;
  calls_24h: number;
  last_call_at?: string | null;
  active_sessions: number;
  otel: OtelStatus;
  skills: SkillInfo[];
  skill_targets: SkillTarget[];
}

export interface McpCallQuery {
  limit?: number;
  client?: string;
  tool?: string;
  status?: McpCallStatus;
  since?: string;
}

export interface SkillInstallRequest {
  /** A `SkillTarget.id` ("claude", "cursor", "codex"), or "dir" with `path`. */
  target: string;
  path?: string;
  /** Skill names to install; every bundled skill when omitted. */
  skills?: string[];
}

export interface SkillInstallResult {
  target: string;
  dest: string;
  installed: string[];
}

/**
 * Which audio.cpp binary won, and where its weights live.
 *
 * Until this existed the answer was only available from `soundbox model status
 * audiocpp` on the command line, so someone whose binary resolved from
 * AUDREAM_AUDIOCPP_BIN or PATH had no way to see it in the app.
 */
export interface AudioCppRuntimeStatus {
  mode: "managed" | "external";
  engine: {
    installed: boolean;
    version: string | null;
    path: string | null;
    backend: string | null;
    /** Does the installed package actually carry a CUDA backend? Null when
     *  there is no managed install to look inside. */
    cuda_backend?: boolean | null;
    /** "managed" is Audream's own install; "env" and "path" are the user's. */
    source: "managed" | "env" | "path" | null;
  };
  /** Release tags of the managed installs on disk, newest first. */
  installed_versions?: string[];
  models_dir: string;
  /** What a managed install would use, so an override can be labelled as one. */
  models_dir_default: string;
  /** The engine's release page — always this URL, so it is shown (and can be
   *  copied into an accelerator) even when GitHub is unreachable. */
  release_page: string;
  /** `<engine root>/audiocpp`: one folder per version, each holding the
   *  binary. The place a build downloaded by hand goes — and the folder the
   *  server actually resolves the binary from. */
  install_root: string;
  /** The folder every engine lives in (`<安装目录>/tools` on a desktop
   *  install), shown once so "where do engines go" has one answer. */
  engines_root?: string;
  /** The accelerator the app puts in front of github.com URLs — the saved
   *  preference or the built-in one. Never empty. */
  accelerator: string;
  /** The engine install job running right now, if any — so a page that was
   *  left and reopened picks the progress back up instead of offering 安装
   *  while the download it started is still going. */
  engine_job_id?: string | null;
}

/**
 * "Is there a newer audio.cpp than the one I am running?"
 *
 * Read-only: asking this must not start a download. `latest` is null when
 * GitHub could not be reached, and then `error` says why — the panel offers a
 * deliberate reinstall instead of pretending it knows there is an update.
 */
/** One build of the engine, as it sits on disk. */
export interface Yue2EngineBuildState {
  id: string;
  label: string;
  backend: string;
  /** Release tag this build came from; null for the bundled copy. */
  version: string | null;
  dir: string;
  present: boolean;
  /** Files are there but the exe is not: an install that stopped halfway. */
  partial: boolean;
  /** The installer's own copy, not a downloaded one. */
  bundled: boolean;
  /** The build the app would launch right now. */
  active: boolean;
}

/** The yue2.cpp engines on disk, and what the GitHub release publishes. */
export interface Yue2EngineState {
  installed: boolean;
  dir: string;
  /** The installer's own copy is on disk. */
  bundled: boolean;
  /** Which build is in use; null when nothing can run. */
  active: string | null;
  backend: string | null;
  builds: Yue2EngineBuildState[];
  /** null when GitHub could not be read (see `latest_error`). */
  latest: {
    tag: string;
    published_at: string | null;
    builds: { id: string; label: string; asset: string; size: number | null; installed: boolean }[];
    /** This listing came off disk because api.github.com could not be read. */
    from_cache: boolean;
  } | null;
  latest_error: string | null;
  active_job_id: string | null;
}

/** One acemusic.cpp build on disk. */
export interface AcemusicEngineBuildState {
  id: string;
  label: string;
  backend: string;
  version: string | null;
  dir: string;
  present: boolean;
  partial: boolean;
}

/** The acemusic.cpp engines on disk, and what its GitHub release publishes. */
export interface AcemusicEngineState {
  installed: boolean;
  dir: string;
  builds: AcemusicEngineBuildState[];
  latest: {
    tag: string;
    published_at: string | null;
    builds: { id: string; label: string; asset: string; size: number | null; url: string; installed: boolean }[];
    from_cache: boolean;
  } | null;
  latest_error: string | null;
  active_job_id: string | null;
  release_page: string;
}

export interface AudioCppEngineUpdate {
  installed: string | null;
  latest: string | null;
  update_available: boolean;
  error: string | null;
}

/** One adapter a render stacks: the folder id the engine scans, and how hard
 *  it merges (1 = the publisher's own strength). */
export interface LoraMount {
  id: string;
  scale: number;
}

/** One adapter the app can download, from the server's curated list. */
export interface LoraCatalogEntry {
  id: string;
  family: "yue2" | "ace";
  name: string;
  note: string;
  /** Who published it, or null when the server does not know. */
  author: string | null;
  /** style / composition / slider / instrument — what it was trained for. */
  kind: "style" | "composition" | "slider" | "instrument";
  /** `no` means it may not be used for commercial work. */
  commercial: "yes" | "no";
  source: string;
  /** Which half of the backbone it changes, when the publisher says. */
  half: "ar" | "nar" | "both";
  file: { name: string; mirror: string; direct: string; bytes: number; sha256: string | null };
}

/** One adapter on disk: a folder under `data/lora/<family>/<id>`. */
export interface InstalledLora {
  id: string;
  family: "yue2" | "ace";
  name: string;
  note: string;
  author: string | null;
  commercial: "yes" | "no";
  source: string | null;
  half: "ar" | "nar" | "both";
  /** False when the engine's key parser would refuse this file. */
  loadable: boolean;
  bytes: number;
  dir: string;
}

/** The Lora shelf: what is on offer, what is installed, what is mounted. */
export interface LoraState {
  catalog: LoraCatalogEntry[];
  links: { family: "yue2" | "ace"; label: string; url: string; note: string }[];
  installed: { yue2: InstalledLora[]; ace: InstalledLora[] };
  /** The adapters each family's composer currently stacks, in order. */
  mounts: { yue2: LoraMount[]; ace: LoraMount[] };
  /** Where adapters go, per family, so a page can print a path to open. */
  dirs: { yue2: string; ace: string };
  /** Another studio's adapters folder on this machine, if one was found. */
  studio: { dir: string | null; adapters: number };
}

/** Whether the MOSS listener is installed, and the device it will use. */
export interface UnderstandCapability {
  ready: boolean;
  backend: "cuda" | "cpu";
  reason: string | null;
  estimate_seconds: number;
}

/** One asset of the newest audio.cpp release, scored for this machine. */
export interface AudioCppReleaseAsset {  name: string;
  url: string;
  size: number | null;
  /** The package(s) this machine would actually install — the binary, plus the
   *  CUDA runtime that has to sit beside it. */
  recommended: boolean;
}

export interface AudioCppRelease {
  tag: string;
  /** The release page for that tag. */
  page: string;
  assets: AudioCppReleaseAsset[];
}

/** One model a folder outside Audream was recognised as. */
export interface LocalModelCandidate {
  model_id: string;
  name: string;
  /** What to save: the folder picked, the matching subfolder when a whole
   *  models root was picked, or the GGUF file itself when the folder holds
   *  loose weights (another app's models directory). */
  dir: string;
  /** `file` when `dir` is one weights file rather than a package folder. */
  kind: "dir" | "file";
  /** False when the folder name matched but the files the model needs are
   *  missing — connectable, but it would not run until they are there. */
  complete: boolean;
  /** How this folder relates to Audream's own copy: `own` is the folder the
   *  models root already uses, `same` holds the same files elsewhere (same
   *  names and sizes), `other` is anything else. */
  relation: "own" | "same" | "other";
}

export interface LocalProbe {
  dir: string;
  candidates: LocalModelCandidate[];
  /** Why nothing was recognised, when nothing was. */
  note: string | null;
}

export interface AudreamApi {
  getHealth(): Promise<HealthStatus>;
  /** Whether this server wants an access token, and whether we have it. */
  getAuthStatus(): Promise<AuthStatus>;
  /** Trade the access token for a session cookie. */
  signIn(token: string): Promise<void>;
  signOut(): Promise<void>;
  listModels(): Promise<Model[]>;
  listAudioCppCatalog(): Promise<AudioCppCatalogEntry[]>;
  getAudioCppRuntime(): Promise<AudioCppRuntimeStatus>;
  /** Read-only update check: what is running vs what is published. Asks
   *  api.github.com, so it fails softly rather than throwing. */
  getAudioCppEngineUpdate(): Promise<AudioCppEngineUpdate>;
  /** The yue2.cpp engine itself: the build on disk, and what the GitHub
   *  release publishes. The installer ships a Vulkan build, so this is the
   *  update path — and the only way to the CUDA build. */
  /** `refresh` bypasses the server's ten-minute release cache — the retry button. */
  getYue2Engine(refresh?: boolean): Promise<Yue2EngineState>;
  /** Install or update the yue2.cpp engine from its GitHub release. */
  installYue2Engine(body?: { version?: string; backend?: string }): Promise<JobRef>;
  /** The acemusic.cpp engine itself: builds on disk and its GitHub release. */
  getAcemusicEngine(refresh?: boolean): Promise<AcemusicEngineState>;
  installAcemusicEngine(body?: { version?: string; backend?: string }): Promise<JobRef>;
  /** The Lora shelf: the curated adapters, the links to the rest, and what is
   *  on disk (a folder per adapter, under `data/lora/<family>`). */
  getLora(): Promise<LoraState>;
  /** Download one catalogue adapter into its folder. */
  installLora(id: string): Promise<JobRef>;
  /** Copy adapters out of another folder into the shelf. Without `from` the
   *  server uses the YuE2 Studio folder it detected. */
  importStudioLoras(from?: string, family?: "yue2" | "ace"): Promise<JobRef>;
  /** Throw one installed adapter away. */
  removeLora(family: "yue2" | "ace", id: string): Promise<void>;
  /** Install (or update) the audio.cpp runtime from its GitHub releases.
   *  `version` defaults to "latest" server-side. */
  installAudioCppEngine(version?: string): Promise<JobRef>;
  /** What the newest release publishes, scored for this machine. Rejects when
   *  api.github.com is unreachable (which is when the pasted-link route is
   *  used instead). */
  getAudioCppRelease(): Promise<AudioCppRelease>;
  /** Install the runtime from links the user pasted — an accelerator in front
   *  of the GitHub release assets. One tag per call; the binary and its CUDA
   *  runtime go in the same list. */
  installAudioCppEngineFromUrls(urls: string[]): Promise<JobRef>;
  /** Which known models a folder outside Audream looks like. Read-only: the
   *  connection is saved as the `local_model_dirs` setting. */
  probeLocalModels(dir: string): Promise<LocalProbe>;
  /** 重连 a connected folder: re-read it, and say what is wrong when it is. */
  reconnectLocalModel(id: string): Promise<{ ok: boolean; detail: string }>;
  downloadModel(id: string, variant?: string): Promise<JobRef>;
  /** Per-component precision of a package model (MiniMax Music 3), with which
   *  options have bytes on disk. */
  getModelMix(id: string): Promise<ModelMixState>;
  /** Save the whole mix at once; `null` returns to the package precision. */
  setModelMix(id: string, choice: Record<string, string> | null): Promise<Model>;
  /** Fetch part quantisations on their own (no whole precision needed). */
  /** Delete one part's own file; precision folders are untouched. */
  deleteMixComponent(id: string, key: string, option: string): Promise<void>;
  downloadMixComponent(
    id: string,
    files: { key: string; option: string }[],
  ): Promise<JobRef>;
  /** Delete one part's downloaded file; it becomes a download button again. */
  /** The weight package of a dedicated engine (yue2.cpp), with its running
   *  download when there is one. Not a model: it has no loader of its own. */
  getNativePackage(): Promise<NativePackage>;

  deleteNativePackage(): Promise<void>;
  /** `urls` are direct links pasted through the user's own accelerator; the
   *  two file names are checked server-side. */
  downloadNativePackage(urls?: string[], backbone?: string): Promise<JobRef>;
  abortNativePackageDownload(removePartial: boolean): Promise<void>;
  /** Stop a download. `removePartial` false is a pause: the unfinished
   *  transfer is kept and the next download resumes from it. */
  abortModelDownload(id: string, removePartial: boolean): Promise<void>;
  /** One short render, timed, nothing saved. Resolves even when the render
   *  fails: the result says so. */
  selfTestModel(id: string): Promise<ModelSelfTest>;
  loadModel(id: string): Promise<Model>;
  unloadModel(id: string): Promise<Model>;
  deleteModelWeights(id: string, variant?: string): Promise<void>;
  /** Dismiss the remembered failure of a model's last download. */
  clearModelDownloadFailure(id: string): Promise<void>;
  generate(req: GenerateRequest): Promise<JobRef>;
  listJobs(limit?: number): Promise<Job[]>;
  getJob(id: string): Promise<Job>;
  cancelJob(id: string): Promise<Job>;
  subscribeJob(
    id: string,
    onJob: (job: Job) => void,
    onError?: (err: Error) => void,
  ): Unsubscribe;
  listSounds(query?: SoundQuery): Promise<SoundsPage>;
  getSound(id: string): Promise<Sound>;
  /** A take's waveform at drawing resolution, measured once and cached by the
   *  server; see `soundWaveform` there. */
  getSoundWaveform(id: string): Promise<SoundWaveform>;
  updateSound(id: string, patch: SoundPatch): Promise<Sound>;
  deleteSound(id: string): Promise<void>;
  /** Non-destructive: always returns a new derived sound rather than
   *  modifying `id`'s audio in place. */
  editSound(id: string, req: SoundEditRequest): Promise<Sound>;
  /** 音频处理: run several ops in one pass and keep the result as a preview
   *  file. Nothing is added to the library until `saveProcessedSound`. */
  processSound(id: string, ops: SoundEditRequest[]): Promise<SoundProcessPreview>;
  /** Keep a preview as a new take, byte for byte what was auditioned. */
  saveProcessedSound(id: string, token: string): Promise<Sound>;
  /** Delete a preview file (the dialog's 丢弃). */
  discardProcessPreview(token: string): Promise<void>;
  /** Reveal the sound's WAV on disk in the OS file manager. Local-only, like
   *  everything else here. */
  revealSound(id: string): Promise<void>;
  /** Read a score from the recording (SheetSage2 through audio.cpp). Async:
   *  the encoder takes about a minute per ten seconds of audio on this GPU,
   *  and the job's result carries the ABC text. */
  transcribeScore(id: string, range?: { start_s: number; end_s: number } | null): Promise<JobRef>;
  /** Listen to a take with MOSS-Music: `prose` describes style, instrumentation,
   *  mood and production; `lyrics` transcribes the words. Async — the listener
   *  is CPU-bound, and the job's result carries the text. */
  understandSound(
    id: string,
    req: {
      mode: "prose" | "lyrics";
      prompt?: string | null;
      /** The stretch to hear, in seconds. Omitted means the opening 30 s. */
      start_s?: number;
      end_s?: number | null;
    },
  ): Promise<JobRef>;
  /** Is the MOSS listener installed, and will it run on the GPU? Asked when
   *  the dialog opens, because CPU and GPU are ten-times different waits. */
  understandCapability(): Promise<UnderstandCapability>;
  /** Drop one section score of a take (the take's own score is not one). */
  deleteSoundScore(id: string, scoreId: string): Promise<void>;
  /** Split `sourceSoundId` into stems via a "sep"-task model. Async like
   *  `generate` — returns a job to poll/subscribe, not the stems directly,
   *  since separation runs the same audio.cpp subprocess path. */
  separateSound(
    modelId: string,
    sourceSoundId: string,
    stems?: StemSelection | null,
  ): Promise<JobRef>;
  /** Regenerate one window of a sound, keeping the rest of it. Async like
   *  `generate` — it is a model render, so it returns a job. */
  repaintSound(req: RepaintRequest): Promise<JobRef>;
  /** Tag counts, optionally scoped by the same filters a sound list takes — the
   *  Library asks for its own shelf's, so a tag in the menu always has sounds
   *  under it. */
  listTags(query?: SoundQuery): Promise<TagCount[]>;
  /** Send one report to whatever endpoint this build is configured with. The
   *  server posts it; the page never learns the endpoint's key. */
  submitFeedback(report: FeedbackReport): Promise<{ ok: true }>;
  getLogs(lines?: number): Promise<LogTail>;
  listSessions(limit?: number): Promise<Session[]>;

  /** Conversations, newest first. */
  listConversations(limit?: number): Promise<Conversation[]>;
  /** The conversation held in one studio, or null. What the History panel
   *  opens with when a timeline is reopened. */
  conversationForStory(storyId: string): Promise<Conversation | null>;
  createConversation(title?: string | null, storyId?: string | null): Promise<Conversation>;
  conversationEntries(id: string): Promise<HistoryEntry[]>;
  appendHistory(id: string, entries: NewHistoryEntry[]): Promise<HistoryEntry[]>;
  renameConversation(id: string, title: string): Promise<Conversation>;
  deleteConversation(id: string): Promise<void>;
  getSession(id: string): Promise<Session>;
  renameSession(id: string, title: string): Promise<Session>;
  setSessionProject(id: string, projectId: string | null): Promise<Session>;
  deleteSession(id: string): Promise<void>;
  listStories(limit?: number): Promise<Story[]>;
  getStory(id: string): Promise<Story>;
  createStory(
    title?: string | null,
    projectId?: string | null,
    builder?: StoryBuilder,
  ): Promise<Story>;
  renameStory(id: string, title: string): Promise<Story>;
  setStoryProject(id: string, projectId: string | null): Promise<Story>;
  /** Set the story's default delivery. `{}` puts every line that has no
   *  override of its own back on the model's defaults. */
  setStoryOptions(id: string, options: Record<string, string>): Promise<Story>;
  /** `deleteSounds` decides whether the story's generated audio goes with it
   *  or stays in the library unfiled. */
  deleteStory(id: string, deleteSounds?: boolean): Promise<void>;
  /** Attach or replace the story's reference video. The body is the file
   *  itself; the numbers ride in the query because the browser is the only
   *  thing here that can read them off a `<video>`. */
  uploadStoryVideo(
    id: string,
    file: Blob,
    meta: { name: string; durationS: number; width: number; height: number },
  ): Promise<Story>;
  /** Trim, or move where the band starts. Clamped server-side. */
  updateStoryVideo(id: string, patch: StoryVideoPatch): Promise<Story>;
  deleteStoryVideo(id: string): Promise<void>;
  /** The contact sheet the browser drew — one decode, then the band draws
   *  from PNG bytes on every later visit. Base64 because it is the only image
   *  body this server takes, and a second content-type parser for one route
   *  would be a global registration. */
  uploadStoryVideoSprite(
    id: string,
    pngBase64: string,
    meta: { frames: number; width: number; height: number },
  ): Promise<Story>;
  /** Lay the story's mixdown onto the reference video and write an MP4. A job:
   *  muxing a long film is not a request. The file is fetched from
   *  `storyFilmUrl` once it has finished. */
  exportStoryVideo(id: string): Promise<JobRef>;
  /** Where the written film is served from — a download, not a stream. */
  storyFilmUrl(id: string): string;
  /** The open studio's answer to a request an agent sent down its event
   *  stream (see `lib/studio-bridge.ts`, `answerStudioRequest`). */
  studioReply(
    storyId: string,
    requestId: string,
    reply: { ok: boolean; result?: unknown; error?: string | null },
  ): Promise<void>;
  listSegments(storyId: string): Promise<StorySegment[]>;
  createSegment(storyId: string, req?: SegmentCreate): Promise<StorySegment>;
  updateSegment(storyId: string, segmentId: string, patch: SegmentPatch): Promise<StorySegment>;
  deleteSegment(storyId: string, segmentId: string): Promise<void>;
  /** Send the whole new order, not a move-delta — see the server's schema. */
  reorderSegments(storyId: string, segmentIds: string[]): Promise<StorySegment[]>;
  /** Speak one line. Async like `speak`: returns a job, not the audio. */
  generateSegment(storyId: string, segmentId: string, req: SegmentGenerate): Promise<JobRef>;
  /** Cut a generated line in two at `atS` seconds into its own audio. Returns
   *  both halves. Synchronous — it's a trim, not a generation. */
  splitSegment(storyId: string, segmentId: string, atS: number): Promise<StorySegment[]>;
  listTracks(storyId: string): Promise<StoryTrack[]>;
  /** Upsert — a track's first setting is also its row's creation. */
  updateTrack(storyId: string, trackIndex: number, patch: TrackPatch): Promise<StoryTrack>;
  /** Remove a lane and the clips on it. Lanes above slide down. */
  deleteTrack(storyId: string, trackIndex: number): Promise<{ removed_clips: number }>;
  /** Mix the whole timeline down to one sound. Async: returns a job. */
  exportStory(storyId: string): Promise<JobRef>;
  /** Open a library sound in the studio. With `separate`, it is split into
   *  stems first and each lands on its own track. Async: the job's result
   *  carries `story_id`. */
  storyFromSound(
    soundId: string,
    separate?: boolean,
    stems?: StemSelection | null,
    model?: string | null,
  ): Promise<JobRef>;
  listProjects(): Promise<Project[]>;
  createProject(name: string): Promise<Project>;
  /** Rename and/or re-note a project; either field may be omitted. */
  updateProject(
    id: string,
    patch: { name?: string; notes?: string | null },
  ): Promise<Project>;
  deleteProject(id: string): Promise<void>;
  listVoices(): Promise<Voice[]>;
  /** Create a builtin voice, or a clone from an existing library sound. For a
   *  clip from the user's disk use `uploadVoice` instead. */
  createVoice(req: VoiceCreate): Promise<Voice>;
  /** Design a voice from words: no clip. Holds until the sample is rendered. */
  designVoice(req: VoiceDesignRequest): Promise<VoiceDesignPreview>;
  /** Keep a preview as a saved clone voice; its reference clip is the sample. */
  saveDesignedVoice(req: {
    preview_id: string;
    name: string;
    notes?: string | null;
  }): Promise<Voice>;
  /** Copy a model's preset voices into the library: one row per voice the
   *  model ships. Returns what it added, so the caller can report the count. */
  importBuiltinVoices(modelId: string): Promise<{ created: Voice[]; skipped: number }>;
  /** Create a clone voice from a WAV the user picked. The body is the file
   *  itself — see server/src/routes/voices.ts for why this isn't multipart. */
  uploadVoice(
    name: string,
    file: Blob,
    notes?: string | null,
    modelId?: string | null,
    tidy?: boolean,
    referenceText?: string | null,
    /** "singing" files it on the singing shelf; anything else reads as speech. */
    purpose?: "speech" | "singing",
  ): Promise<Voice>;
  /** Add a clip to a clone voice: a WAV from disk or the mic, or a library
   *  sound by id. Returns the voice with its new clip list. */
  addVoiceSample(
    voiceId: string,
    source: { file: Blob } | { sourceSoundId: string },
    tidy?: boolean,
    referenceText?: string | null,
  ): Promise<Voice>;
  /** The words in a clip, from a ready speech-recognition ("asr") model: a
   *  WAV from disk or the mic, or a library sound by id. Throws an ApiError
   *  with status 409 when no transcription model is installed. */
  transcribe(
    source: { file: Blob } | { soundId: string },
    language?: string | null,
  ): Promise<Transcription>;
  /** Remove one clip. The server refuses to remove a voice's last one. */
  deleteVoiceSample(voiceId: string, sampleId: string): Promise<Voice>;
  /** The voice as a portable file, for the app to save to disk. */
  exportVoice(id: string): Promise<VoiceExportFile>;
  /** Recreate a voice from an exported file, under a new id. */
  importVoice(file: unknown): Promise<Voice>;

  /** Take a WAV recorded in the browser into the library, so a take can be
   *  arranged on the timeline and read off disk by the export. */
  uploadSound(
    name: string,
    file: Blob,
    source?: string,
    category?: "voice" | "music" | "sfx",
  ): Promise<Sound>;
  updateVoice(id: string, patch: VoicePatch): Promise<Voice>;
  deleteVoice(id: string): Promise<void>;
  /** Speak a script through a "tts"-task model. One line or many — a
   *  multi-speaker dialogue is several lines with different voices. Async like
   *  `generate`: returns a job, not the audio. */
  speak(req: SpeakRequest): Promise<JobRef>;
  /** Re-voice an existing sound through a "vc"-task model. */
  convert(req: ConvertRequest): Promise<JobRef>;
  /** 合轨：把几条声音从 0 秒叠成一条新声音。`projectId` files the result into
   *  that project — what merging from inside a project should do. */
  mergeSounds(ids: string[], name: string | null, projectId?: string | null): Promise<Sound>;
  /** List the folders inside `path` on the server's disk, for the "Browse…"
   *  pickers. Omit `path` to start at the server user's home directory. */
  browseDirectories(path?: string | null): Promise<DirectoryListing>;
  getSettings(): Promise<Settings>;
  /** What this server lets its user do. See `Capabilities`. */
  getCapabilities(): Promise<Capabilities>;
  updateSettings(patch: SettingsPatch): Promise<Settings>;
  getUpdateStatus(): Promise<UpdateStatus>;
  /** Ask now, whatever the once-a-day throttle says. A no-op when the check is off. */
  checkForUpdate(): Promise<UpdateStatus>;
  /** Start (or resume) fetching the installer. Answers at once; poll
   *  `getUpdateStatus` for progress. */
  downloadUpdate(): Promise<UpdateStatus>;
  /** Stop the download but keep what arrived, so it resumes. */
  pauseUpdateDownload(): Promise<InstallerState>;
  /** Run the verified installer. The app closes while it does; a detached
   *  script installs and reopens the new version. */
  installUpdate(): Promise<{ started: boolean; script: string | null }>;
  /** The full copies of older versions under `data/versions`. */
  listInstalledVersions(): Promise<{ versions: InstalledVersion[]; install_root: boolean }>;
  /** Put one of them back and restart. */
  rollbackUpdate(stamp: string): Promise<{ started: boolean; script: string | null }>;
  /** What 清除缓存 would free, before it frees it. */
  getCacheUsage(): Promise<CacheUsage>;
  /** Delete the caches and the finished installers; answer what went. */
  clearCache(): Promise<CacheClearResult>;
  listProfiles(): Promise<ProfileList>;
  /** Creates without switching — making a library and opening it are separate
   *  decisions. */
  createProfile(name: string): Promise<Profile>;
  renameProfile(id: string, name: string): Promise<Profile>;
  /** Switch the running server to this profile. Throws `ApiError` (400) while
   *  a job is in flight — see the server's `switchProfile`. */
  activateProfile(id: string): Promise<ProfileList>;
  /** `deleteData` also removes the directory. Off by default: it holds audio
   *  that exists nowhere else. */
  deleteProfile(id: string, deleteData?: boolean): Promise<void>;
  /** Rewrite a prompt via the local assistant. Throws `ApiError` (400) with
   *  an actionable message when it's off or unconfigured. */
  enhancePrompt(req: EnhanceRequest): Promise<EnhanceResponse>;
  enhanceLyrics(req: EnhanceLyricsRequest): Promise<EnhanceLyricsResponse>;
  /** Compose a score without rendering the song. Needs the native yue2.cpp
   *  engine; throws `ApiError` (400) with an actionable message when it is
   *  not installed. */
  draftScore(req: ScoreDraftRequest): Promise<ScoreDraftResponse>;
  /** Write ACE Music's arrangement plan without rendering the song. */
  draftPlan(req: PlanDraftRequest): Promise<PlanDraftResponse>;
  /** Read a score off a take, with the same engine that would sing it: the ABC
   *  comes back in the notation a request's score box takes. Needs the yue2
   *  transcriber weights (设置 → 插件 → YuE2 转谱). */
  scoreFromAudio(req: ScoreFromAudioRequest): Promise<ScoreDraftResponse>;
  /** One turn of the studio assistant — the multi-turn chat that explains
   *  the models and writes a prompt with you. Needs the prompt assistant on,
   *  like `enhancePrompt`. */
  assistantChat(req: AssistantChatRequest): Promise<AssistantChatResponse>;
  /** Empty-thread chips from the prompt assistant. Throws when the LLM is
   *  off, same as `assistantChat` — the chat falls back silently. */
  assistantOpeners(req: AssistantOpenersRequest): Promise<AssistantOpenersResponse>;
  getLlmStatus(): Promise<LlmStatus>;
  installLlmEngine(): Promise<JobRef>;
  /** Remove the managed llama-server; model weights stay. */
  uninstallLlmEngine(): Promise<void>;
  downloadLlmModel(id: string): Promise<JobRef>;
  getImageStatus(): Promise<ImageStatus>;
  installImageEngine(): Promise<JobRef>;
  /** Remove the managed sd-server; checkpoints stay. */
  uninstallImageEngine(): Promise<void>;
  listEndpoints(): Promise<EndpointList>;
  saveEndpoint(id: string, input: AudioEndpointInput): Promise<AudioEndpoint>;
  deleteEndpoint(id: string): Promise<void>;
  /** Render one short clip through a configuration; nothing is saved. `id`
   *  names a saved endpoint whose key to use when the form sends none. */
  testEndpoint(input: AudioEndpointInput & { id?: string | null; prompt?: string | null }): Promise<EndpointTestResult>;
  downloadImageModel(id: string): Promise<JobRef>;
  deleteImageModel(id: string): Promise<void>;
  /** 插件权重（歌声转换、分轨）：不是模型，只在这一页用。 */
  listPlugins(): Promise<{ plugins: PluginStatus[] }>;
  /** The download queue: model weights, plugin weights, engines, in one list. */
  getDownloads(): Promise<DownloadsSnapshot>;
  /** `pause` keeps the half-finished file for a resume; `cancel` deletes it.
   *  The id is a job id, or `plugin:<id>` for a plugin transfer. */
  stopDownload(id: string, mode: "pause" | "cancel"): Promise<void>;
  /** Try a failed transfer again: the same request becomes a new job. */
  retryDownload(id: string): Promise<void>;
  /** Forget one finished row. The weights on disk are not touched. */
  forgetDownload(id: string): Promise<void>;
  /** Forget every finished row. */
  clearDownloadHistory(): Promise<{ cleared: number }>;
  /** `variant` names a build (cpu / cuda / vulkan); omitted means the one the
   *  server recommends for this machine. */
  downloadPlugin(id: string, variant?: string | null): Promise<{ ok: boolean }>;
  abortPluginDownload(id: string, removePartial: boolean): Promise<void>;
  /** Remove a plugin's weights. With `variant`, only that precision goes: a
   *  model's q8 and f16 are separate downloads, not one install in two forms. */
  removePlugin(id: string, variant?: string | null): Promise<void>;
  revealPlugin(id: string): Promise<void>;
  /** Draw (or redraw) cover art for a sound; resolves to the updated Sound. */
  generateSoundArtwork(id: string): Promise<Sound>;
  clearSoundArtwork(id: string): Promise<void>;
  generateVoiceArtwork(id: string): Promise<Voice>;
  clearVoiceArtwork(id: string): Promise<void>;
  deleteLlmModel(id: string): Promise<void>;
  listInstruments(): Promise<InstrumentInfo[]>;
  /** Rejects with a 404 when the instrument is not installed. */
  getInstrument(id: string): Promise<InstrumentRegions>;
  downloadInstrument(id: string): Promise<JobRef>;
  deleteInstrument(id: string): Promise<void>;
  /** One sample file's bytes, for decoding in the browser. */
  fetchInstrumentFile(filesUrl: string, sample: string): Promise<ArrayBuffer>;
  getMcpStatus(): Promise<McpStatus>;
  listMcpCalls(query?: McpCallQuery): Promise<McpCall[]>;
  installSkills(req: SkillInstallRequest): Promise<SkillInstallResult>;
}

/** `GET /api/auth/status`. `required` is false when the server has no
 *  access token set, which is the default on a desktop. */
export interface AuthStatus {
  required: boolean;
  signed_in: boolean;
}

/** Fired on `window` when any request comes back 401: the session cookie has
 *  expired, or the token was changed. The sign-in gate listens for it. */
export const AUTH_REQUIRED_EVENT = "audream:auth-required";

/* ------------------------------------------------------------- transport */

export class ApiError extends Error {
  status: number;
  /** The server's classified failure, when the error was a `ModelError`. */
  failure: Failure | null;
  constructor(message: string, status: number, failure: Failure | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.failure = failure;
  }
}

/**
 * How long a *probe* may take before it is treated as a failure.
 *
 * Only requests whose answer gates the whole window pass one (see
 * `probeSignal`): the shell waits for `/api/capabilities` before it draws, so
 * a backend that accepts the connection and then never answers used to hold a
 * blank window forever. Generations, LLM calls and downloads keep no timeout —
 * those are slow on purpose. Ten seconds is still an order of magnitude more
 * than a local server needs even on a cold disk, and short enough that a hung
 * one shows its error before the user gives up on the window.
 */
const PROBE_TIMEOUT_MS = 10_000;

/** A one-shot abort signal for a probe, or undefined where the browser has no
 *  `AbortSignal.timeout` (it still works, just without the ceiling). */
function probeSignal(): AbortSignal | undefined {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(PROBE_TIMEOUT_MS)
    : undefined;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: {
        Accept: "application/json",
        // The server refuses mutating /api requests that a cross-site page
        // could send without a preflight; this header proves we're not one.
        "X-Audream": "1",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });
  } catch (err) {
    // A dead server and a server that accepted the socket and went quiet are
    // the same problem to the reader, but only the second one has a timeout
    // to explain its silence — say which.
    if (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new ApiError(
        "The Audream backend accepted the connection but did not answer in time.",
        0,
      );
    }
    throw new ApiError(
      "Could not reach the Audream backend. Is the server running?",
      0,
    );
  }
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
  }
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    let failure: Failure | null = null;
    try {
      const body = (await res.json()) as {
        detail?: unknown;
        message?: unknown;
        failure?: Failure | null;
      };
      // A validation failure (422) carries an array of zod issues, not a
      // string: joining them here is what keeps the toast from reading
      // "[object Object]" when a prompt is too long or a step count is out of
      // range.
      detail = detailText(body) ?? detail;
      failure = body.failure ?? null;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(detail, res.status, failure);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** `detail` as one readable line, from either a string or FastAPI's issue list. */
function detailText(body: { detail?: unknown; message?: unknown }): string | null {
  const raw = body.detail ?? body.message;
  if (typeof raw === "string" && raw.trim()) return raw;
  if (!Array.isArray(raw)) return null;
  const parts: string[] = [];
  for (const issue of raw) {
    if (!issue || typeof issue !== "object") continue;
    const record = issue as { loc?: unknown; msg?: unknown };
    const where = Array.isArray(record.loc)
      ? record.loc.filter((x) => x !== "body").map(String).join(".")
      : "";
    if (typeof record.msg !== "string" || !record.msg) continue;
    parts.push(where ? `${where}: ${record.msg}` : record.msg);
  }
  return parts.length ? parts.join("; ") : null;
}

function qs(query: object | undefined): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) {
      if (!v.length) continue;
      params.set(k, v.join(","));
      continue;
    }
    params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

/* ------------------------------------------------------------ http impl */

const POLL_INTERVAL_MS = 750;

export const httpApi: AudreamApi = {
  getHealth: () => request<HealthStatus>("/api/health"),
  // The sign-in gate waits on this before it draws anything, so it is a probe
  // like `/api/capabilities` and takes the same ceiling.
  getAuthStatus: () => request<AuthStatus>("/api/auth/status", { signal: probeSignal() }),
  signIn: (token) =>
    request<void>("/api/auth/login", { method: "POST", body: JSON.stringify({ token }) }),
  signOut: () => request<void>("/api/auth/logout", { method: "POST" }),

  listModels: () => request<Model[]>("/api/models"),

  listAudioCppCatalog: () =>
    request<AudioCppCatalogEntry[]>("/api/models/audiocpp/catalog"),

  getAudioCppRuntime: () => request<AudioCppRuntimeStatus>("/api/models/audiocpp/runtime"),

  getAudioCppEngineUpdate: () => request<AudioCppEngineUpdate>("/api/models/audiocpp/engine/update"),
  getYue2Engine: (refresh) =>
    request<Yue2EngineState>(`/api/models/yue2/engine${refresh ? "?refresh=1" : ""}`),
  installYue2Engine: (body) =>
    request<JobRef>("/api/models/yue2/engine/install", {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),

  getAcemusicEngine: (refresh) =>
    request<AcemusicEngineState>(`/api/models/acemusic/engine${refresh ? "?refresh=1" : ""}`),
  installAcemusicEngine: (body) =>
    request<JobRef>("/api/models/acemusic/engine/install", {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),

  getLora: () => request<LoraState>("/api/models/lora"),
  installLora: (id) =>
    request<JobRef>("/api/models/lora/install", {
      method: "POST",
      body: JSON.stringify({ id }),
    }),
  importStudioLoras: (from, family) =>
    request<JobRef>("/api/models/lora/import", {
      method: "POST",
      body: JSON.stringify({ ...(from ? { from } : {}), ...(family ? { family } : {}) }),
    }),
  removeLora: (family, id) =>
    request<void>(`/api/models/lora/${family}/${encodeURIComponent(id)}`, { method: "DELETE" }),

  installAudioCppEngine: (version) =>
    request<JobRef>("/api/models/audiocpp/engine/install", {
      method: "POST",
      body: JSON.stringify(version ? { version } : {}),
    }),

  getAudioCppRelease: () => request<AudioCppRelease>("/api/models/audiocpp/release"),

  installAudioCppEngineFromUrls: (urls) =>
    request<JobRef>("/api/models/audiocpp/engine/install", {
      method: "POST",
      body: JSON.stringify({ urls }),
    }),

  probeLocalModels: (dir) =>
    request<LocalProbe>("/api/models/local-links/probe", {
      method: "POST",
      body: JSON.stringify({ dir }),
    }),

  reconnectLocalModel: (id) =>
    request<{ ok: boolean; detail: string }>(
      `/api/models/local-links/${encodeURIComponent(id)}/reconnect`,
      { method: "POST", body: "{}" },
    ),

  getModelMix: (id) => request<ModelMixState>(`/api/models/${encodeURIComponent(id)}/mix`),

  setModelMix: (id, choice) =>
    request<Model>(`/api/models/${encodeURIComponent(id)}/mix`, {
      method: "PUT",
      body: JSON.stringify({ choice }),
    }),

  downloadMixComponent: (id, files) =>
    request<JobRef>(`/api/models/${encodeURIComponent(id)}/mix/download`, {
      method: "POST",
      body: JSON.stringify({ files }),
    }),

  deleteMixComponent: (id, key, option) =>
    request<void>(
      `/api/models/${encodeURIComponent(id)}/mix?key=${encodeURIComponent(key)}&option=${encodeURIComponent(option)}`,
      { method: "DELETE" },
    ),

  downloadModel: (id, variant) =>
    request<JobRef>(`/api/models/${encodeURIComponent(id)}/download`, {
      method: "POST",
      body: JSON.stringify(variant ? { variant } : {}),
    }),

  abortModelDownload: (id, removePartial) =>
    request<void>(`/api/models/${encodeURIComponent(id)}/download/abort`, {
      method: "POST",
      body: JSON.stringify({ remove_partial: removePartial }),
    }),

  getNativePackage: () => request<NativePackage>("/api/models/yue2/native-package"),

  downloadNativePackage: (urls?, backbone?) =>
    request<JobRef>("/api/models/yue2/native-package/download", {
      method: "POST",
      body: JSON.stringify({
        ...(urls?.length ? { urls } : {}),
        ...(backbone ? { backbone } : {}),
      }),
    }),

  abortNativePackageDownload: (removePartial) =>
    request<void>("/api/models/yue2/native-package/download/abort", {
      method: "POST",
      body: JSON.stringify({ remove_partial: removePartial }),
    }),

  /** Remove the native engine's weights (backbones + VAE); the binary stays. */
  deleteNativePackage: () =>
    request<void>("/api/models/yue2/native-package", { method: "DELETE" }),

  selfTestModel: (id) =>
    request<ModelSelfTest>(`/api/models/${encodeURIComponent(id)}/selftest`, { method: "POST" }),
  loadModel: (id) =>
    request<Model>(`/api/models/${encodeURIComponent(id)}/load`, {
      method: "POST",
    }),

  unloadModel: (id) =>
    request<Model>(`/api/models/${encodeURIComponent(id)}/unload`, {
      method: "POST",
    }),

  deleteModelWeights: (id: string, variant?: string) =>
    request<void>(
      `/api/models/${encodeURIComponent(id)}/weights${variant ? `?variant=${encodeURIComponent(variant)}` : ""}`,
      { method: "DELETE" },
    ),

  clearModelDownloadFailure: (id) =>
    request<void>(`/api/models/${encodeURIComponent(id)}/download-failure`, {
      method: "DELETE",
    }),

  generate: (req) =>
    request<JobRef>("/api/generate", {
      method: "POST",
      body: JSON.stringify(req),
    }),

  listJobs: (limit = 50) => request<Job[]>(`/api/jobs?limit=${limit}`),

  getJob: (id) => request<Job>(`/api/jobs/${encodeURIComponent(id)}`),

  cancelJob: (id) =>
    request<Job>(`/api/jobs/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
    }),

  /**
   * SSE first; on any EventSource error we tear it down and fall back to
   * polling `GET /api/jobs/{id}` every 750ms until the job reaches a terminal
   * status.
   */
  subscribeJob(id, onJob, onError) {
    let closed = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    let source: EventSource | undefined;

    const terminal = (job: Job) =>
      job.status === "done" ||
      job.status === "error" ||
      job.status === "cancelled";

    const stop = () => {
      closed = true;
      source?.close();
      if (poll) clearInterval(poll);
    };

    const startPolling = () => {
      if (closed || poll) return;
      const tick = async () => {
        if (closed) return;
        try {
          const job = await httpApi.getJob(id);
          onJob(job);
          if (terminal(job)) stop();
        } catch (err) {
          onError?.(err as Error);
          stop();
        }
      };
      poll = setInterval(tick, POLL_INTERVAL_MS);
      void tick();
    };

    try {
      source = new EventSource(`/api/jobs/${encodeURIComponent(id)}/events`);
      source.onmessage = (ev: MessageEvent<string>) => {
        try {
          const job = JSON.parse(ev.data) as Job;
          onJob(job);
          if (terminal(job)) stop();
        } catch {
          /* ignore malformed frame */
        }
      };
      source.onerror = () => {
        if (closed) return;
        source?.close();
        source = undefined;
        startPolling();
      };
    } catch {
      startPolling();
    }

    return stop;
  },

  listSounds: (query) =>
    request<SoundsPage>(`/api/sounds${qs(query as Record<string, unknown>)}`),

  getSound: (id) => request<Sound>(`/api/sounds/${encodeURIComponent(id)}`),

  getSoundWaveform: (id) =>
    request<SoundWaveform>(`/api/sounds/${encodeURIComponent(id)}/waveform`),

  updateSound: (id, patch) =>
    request<Sound>(`/api/sounds/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteSound: (id) =>
    request<void>(`/api/sounds/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  editSound: (id, req) =>
    request<Sound>(`/api/sounds/${encodeURIComponent(id)}/edit`, {
      method: "POST",
      body: JSON.stringify(req),
    }),

  processSound: (id, ops) =>
    request<SoundProcessPreview>(`/api/sounds/${encodeURIComponent(id)}/process`, {
      method: "POST",
      body: JSON.stringify({ ops }),
    }),

  saveProcessedSound: (id, token) =>
    request<Sound>(
      `/api/sounds/${encodeURIComponent(id)}/process/${encodeURIComponent(token)}/save`,
      { method: "POST" },
    ),

  discardProcessPreview: async (token) => {
    await request<{ removed: boolean }>(`/api/previews/${encodeURIComponent(token)}`, {
      method: "DELETE",
    });
  },

  /** Reveal the sound's WAV on disk — Explorer, Finder, or the Linux
   *  desktop's default file manager. Only makes sense locally, which is the
   *  only way Audream runs. */
  transcribeScore: (id, range = null) =>
    request<JobRef>(`/api/sounds/${encodeURIComponent(id)}/score`, {
      method: "POST",
      body: JSON.stringify(range ?? {}),
    }),

  deleteSoundScore: (id, scoreId) =>
    request<void>(
      `/api/sounds/${encodeURIComponent(id)}/scores/${encodeURIComponent(scoreId)}`,
      { method: "DELETE" },
    ),

  understandSound: (id, req) =>
    request<JobRef>(`/api/sounds/${encodeURIComponent(id)}/understand`, {
      method: "POST",
      body: JSON.stringify(req),
    }),

  understandCapability: () => request<UnderstandCapability>("/api/sounds/understand/capability"),

  revealSound: (id) =>
    request<void>(`/api/sounds/${encodeURIComponent(id)}/reveal`, { method: "POST" }),

  separateSound: (modelId, sourceSoundId, stems = null) =>
    request<JobRef>("/api/separate", {
      method: "POST",
      body: JSON.stringify({ model: modelId, source_sound_id: sourceSoundId, stems }),
    }),

  repaintSound: (req) =>
    request<JobRef>("/api/repaint", { method: "POST", body: JSON.stringify(req) }),

  listTags: (query) => request<TagCount[]>(`/api/tags${qs(query)}`),

  getLogs: (lines = 200) => request<LogTail>(`/api/logs?lines=${lines}`),

  submitFeedback: (report) =>
    request<{ ok: true }>("/api/feedback", {
      method: "POST",
      body: JSON.stringify(report),
    }),

  listSessions: (limit = 50) => request<Session[]>(`/api/sessions?limit=${limit}`),

  listConversations: (limit = 50) =>
    request<Conversation[]>(`/api/conversations?limit=${limit}`),

  conversationForStory: async (storyId) => {
    const found = await request<Conversation[]>(
      `/api/conversations?story_id=${encodeURIComponent(storyId)}`,
    );
    return found[0] ?? null;
  },

  createConversation: (title = null, storyId = null) =>
    request<Conversation>("/api/conversations", {
      method: "POST",
      body: JSON.stringify({ title, story_id: storyId }),
    }),

  conversationEntries: (id) =>
    request<HistoryEntry[]>(`/api/conversations/${encodeURIComponent(id)}/entries`),

  appendHistory: (id, entries) =>
    request<HistoryEntry[]>(`/api/conversations/${encodeURIComponent(id)}/entries`, {
      method: "POST",
      body: JSON.stringify({ entries }),
    }),

  renameConversation: (id, title) =>
    request<Conversation>(`/api/conversations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),

  deleteConversation: (id) =>
    request<void>(`/api/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }),

  getSession: (id) => request<Session>(`/api/sessions/${encodeURIComponent(id)}`),

  renameSession: (id, title) =>
    request<Session>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),

  setSessionProject: (id, projectId) =>
    request<Session>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ project_id: projectId }),
    }),

  deleteSession: (id) =>
    request<void>(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),

  listStories: (limit = 50) => request<Story[]>(`/api/stories?limit=${limit}`),

  getStory: (id) => request<Story>(`/api/stories/${encodeURIComponent(id)}`),

  createStory: (title, projectId, builder) =>
    request<Story>("/api/stories", {
      method: "POST",
      body: JSON.stringify({
        title: title ?? undefined,
        project_id: projectId ?? undefined,
        builder: builder ?? "script",
      }),
    }),

  renameStory: (id, title) =>
    request<Story>(`/api/stories/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),

  setStoryProject: (id, projectId) =>
    request<Story>(`/api/stories/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ project_id: projectId }),
    }),

  setStoryOptions: (id, options) =>
    request<Story>(`/api/stories/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ request_options: options }),
    }),

  deleteStory: (id, deleteSounds = false) =>
    request<void>(
      `/api/stories/${encodeURIComponent(id)}${deleteSounds ? "?delete_sounds=true" : ""}`,
      { method: "DELETE" },
    ),

  uploadStoryVideo: (id, file, meta) =>
    request<Story>(
      `/api/stories/${encodeURIComponent(id)}/video?${new URLSearchParams({
        name: meta.name,
        duration: String(meta.durationS),
        width: String(meta.width),
        height: String(meta.height),
      }).toString()}`,
      {
        method: "POST",
        body: file,
        // The file's own type when the browser knows one, else the extension's.
        // `request` would otherwise label it JSON and the server's video parser
        // would never see it.
        headers: {
          "Content-Type": file.type || "video/mp4",
          Accept: "application/json",
        },
      },
    ),

  updateStoryVideo: (id, patch) =>
    request<Story>(`/api/stories/${encodeURIComponent(id)}/video`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteStoryVideo: (id) =>
    request<void>(`/api/stories/${encodeURIComponent(id)}/video`, { method: "DELETE" }),

  uploadStoryVideoSprite: (id, pngBase64, meta) =>
    request<Story>(`/api/stories/${encodeURIComponent(id)}/video/sprite`, {
      method: "POST",
      body: JSON.stringify({
        png: pngBase64,
        frames: meta.frames,
        width: meta.width,
        height: meta.height,
      }),
    }),

  exportStoryVideo: (id) =>
    request<JobRef>(`/api/stories/${encodeURIComponent(id)}/video/export`, { method: "POST" }),

  storyFilmUrl: (id) => `/api/stories/${encodeURIComponent(id)}/video/export`,

  studioReply: (storyId, requestId, reply) =>
    request<void>(
      `/api/stories/${encodeURIComponent(storyId)}/studio/replies/${encodeURIComponent(requestId)}`,
      { method: "POST", body: JSON.stringify(reply) },
    ),

  listSegments: (storyId) =>
    request<StorySegment[]>(`/api/stories/${encodeURIComponent(storyId)}/segments`),

  createSegment: (storyId, req = {}) =>
    request<StorySegment>(`/api/stories/${encodeURIComponent(storyId)}/segments`, {
      method: "POST",
      body: JSON.stringify(req),
    }),

  updateSegment: (storyId, segmentId, patch) =>
    request<StorySegment>(
      `/api/stories/${encodeURIComponent(storyId)}/segments/${encodeURIComponent(segmentId)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),

  deleteSegment: (storyId, segmentId) =>
    request<void>(
      `/api/stories/${encodeURIComponent(storyId)}/segments/${encodeURIComponent(segmentId)}`,
      { method: "DELETE" },
    ),

  reorderSegments: (storyId, segmentIds) =>
    request<StorySegment[]>(`/api/stories/${encodeURIComponent(storyId)}/segments/reorder`, {
      method: "PUT",
      body: JSON.stringify({ segment_ids: segmentIds }),
    }),

  generateSegment: (storyId, segmentId, req) =>
    request<JobRef>(
      `/api/stories/${encodeURIComponent(storyId)}/segments/${encodeURIComponent(segmentId)}/generate`,
      { method: "POST", body: JSON.stringify(req) },
    ),

  splitSegment: (storyId, segmentId, atS) =>
    request<StorySegment[]>(
      `/api/stories/${encodeURIComponent(storyId)}/segments/${encodeURIComponent(segmentId)}/split`,
      { method: "POST", body: JSON.stringify({ at_s: atS }) },
    ),

  listTracks: (storyId) =>
    request<StoryTrack[]>(`/api/stories/${encodeURIComponent(storyId)}/tracks`),

  updateTrack: (storyId, trackIndex, patch) =>
    request<StoryTrack>(
      `/api/stories/${encodeURIComponent(storyId)}/tracks/${trackIndex}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),

  deleteTrack: (storyId, trackIndex) =>
    request<{ removed_clips: number }>(
      `/api/stories/${encodeURIComponent(storyId)}/tracks/${trackIndex}`,
      { method: "DELETE" },
    ),

  exportStory: (storyId) =>
    request<JobRef>(`/api/stories/${encodeURIComponent(storyId)}/export`, { method: "POST" }),

  storyFromSound: (soundId, separate = false, stems = null, model = null) =>
    request<JobRef>("/api/stories/from-sound", {
      method: "POST",
      body: JSON.stringify({ sound_id: soundId, separate, stems, model }),
    }),

  listProjects: () => request<Project[]>("/api/projects"),

  createProject: (name) =>
    request<Project>("/api/projects", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),

  updateProject: (id, patch) =>
    request<Project>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteProject: (id) =>
    request<void>(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),

  listVoices: () => request<Voice[]>("/api/voices"),

  createVoice: (req) =>
    request<Voice>("/api/voices", { method: "POST", body: JSON.stringify(req) }),

  designVoice: (req) =>
    request<VoiceDesignPreview>("/api/voices/design/preview", {
      method: "POST",
      body: JSON.stringify(req),
    }),

  saveDesignedVoice: (req) =>
    request<Voice>("/api/voices/design", { method: "POST", body: JSON.stringify(req) }),

  importBuiltinVoices: (modelId) =>
    request<{ created: Voice[]; skipped: number }>("/api/voices/import-builtin", {
      method: "POST",
      body: JSON.stringify({ model_id: modelId }),
    }),

  // The WAV is the whole body, so the name/notes ride as query params and the
  // Content-Type override stops `request` from labelling the bytes as JSON.
  uploadVoice: (name, file, notes, modelId, tidy, referenceText, purpose) =>
    request<Voice>(
      `/api/voices/upload${qs({
        name,
        notes: notes ?? undefined,
        model_id: modelId ?? undefined,
        reference_text: referenceText ?? undefined,
        tidy: tidy ? "true" : undefined,
        purpose: purpose && purpose !== "speech" ? purpose : undefined,
      })}`,
      {
        method: "POST",
        body: file,
        headers: { "Content-Type": "audio/wav" },
      },
    ),

  transcribe: (source, language) =>
    "file" in source
      ? request<Transcription>(`/api/transcribe${qs({ language: language ?? undefined })}`, {
          method: "POST",
          body: source.file,
          headers: { "Content-Type": "audio/wav" },
        })
      : request<Transcription>(
          `/api/transcribe${qs({ sound_id: source.soundId, language: language ?? undefined })}`,
          { method: "POST" },
        ),

  // Same shape as uploadVoice: the WAV is the whole body, so the name rides as
  // a query param and the Content-Type override stops `request` from
  // labelling the bytes as JSON.
  uploadSound: (name, file, source, category) =>
    request<Sound>(`/api/sounds/upload${qs({ name, source, category })}`, {
      method: "POST",
      body: file,
      headers: { "Content-Type": "audio/wav" },
    }),

  updateVoice: (id, patch) =>
    request<Voice>(`/api/voices/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteVoice: (id) =>
    request<void>(`/api/voices/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // One route, two bodies: raw WAV like uploadVoice, or JSON naming a sound.
  addVoiceSample: (voiceId, source, tidy, referenceText) => {
    const path = `/api/voices/${encodeURIComponent(voiceId)}/samples`;
    if ("file" in source) {
      return request<Voice>(`${path}${qs({ tidy: tidy ? "true" : undefined,
        reference_text: referenceText ?? undefined })}`, {
        method: "POST",
        body: source.file,
        headers: { "Content-Type": "audio/wav" },
      });
    }
    return request<Voice>(path, {
      method: "POST",
      body: JSON.stringify({ source_sound_id: source.sourceSoundId, tidy: tidy ?? false,
        reference_text: referenceText }),
    });
  },

  deleteVoiceSample: (voiceId, sampleId) =>
    request<Voice>(
      `/api/voices/${encodeURIComponent(voiceId)}/samples/${encodeURIComponent(sampleId)}`,
      { method: "DELETE" },
    ),

  exportVoice: (id) =>
    request<VoiceExportFile>(`/api/voices/${encodeURIComponent(id)}/export`),

  importVoice: (file) =>
    request<Voice>("/api/voices/import", { method: "POST", body: JSON.stringify(file) }),

  speak: (req) =>
    request<JobRef>("/api/speak", { method: "POST", body: JSON.stringify(req) }),

  convert: (req) =>
    request<JobRef>("/api/convert", { method: "POST", body: JSON.stringify(req) }),
  mergeSounds: (ids, name, projectId) =>
    request<Sound>("/api/sounds/merge", {
      method: "POST",
      body: JSON.stringify({ ids, name, project_id: projectId ?? undefined }),
    }),

  browseDirectories: (path) =>
    request<DirectoryListing>(
      path ? `/api/fs/dirs?path=${encodeURIComponent(path)}` : "/api/fs/dirs",
    ),

  getSettings: () => request<Settings>("/api/settings"),

  // A server from before capabilities existed allows everything.
  getCapabilities: () =>
    request<Capabilities>("/api/capabilities", { signal: probeSignal() }).catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 404) return DESKTOP_CAPABILITIES;
      throw e;
    }),

  updateSettings: (patch) =>
    request<Settings>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  getUpdateStatus: () => request<UpdateStatus>("/api/update"),

  checkForUpdate: () => request<UpdateStatus>("/api/update/check", { method: "POST" }),

  downloadUpdate: () => request<UpdateStatus>("/api/update/download", { method: "POST" }),

  pauseUpdateDownload: () =>
    request<InstallerState>("/api/update/download/pause", { method: "POST" }),

  installUpdate: () =>
    request<{ started: boolean; script: string | null }>("/api/update/install", { method: "POST" }),

  listInstalledVersions: () =>
    request<{ versions: InstalledVersion[]; install_root: boolean }>("/api/update/versions"),

  rollbackUpdate: (stamp) =>
    request<{ started: boolean; script: string | null }>("/api/update/rollback", {
      method: "POST",
      body: JSON.stringify({ stamp }),
    }),

  getCacheUsage: () => request<CacheUsage>("/api/cache"),

  clearCache: () => request<CacheClearResult>("/api/cache/clear", { method: "POST" }),

  listProfiles: () => request<ProfileList>("/api/profiles"),

  createProfile: (name) =>
    request<Profile>("/api/profiles", { method: "POST", body: JSON.stringify({ name }) }),

  renameProfile: (id, name) =>
    request<Profile>(`/api/profiles/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),

  activateProfile: (id) =>
    request<ProfileList>(`/api/profiles/${encodeURIComponent(id)}/activate`, { method: "POST" }),

  deleteProfile: (id, deleteData = false) =>
    request<void>(
      `/api/profiles/${encodeURIComponent(id)}${deleteData ? "?delete_data=1" : ""}`,
      { method: "DELETE" },
    ),

  enhancePrompt: (req) =>
    request<EnhanceResponse>("/api/enhance", { method: "POST", body: JSON.stringify(req) }),

  assistantChat: (req) =>
    request<AssistantChatResponse>("/api/assistant/chat", {
      method: "POST",
      body: JSON.stringify(req),
    }),

  assistantOpeners: (req) =>
    request<AssistantOpenersResponse>("/api/assistant/openers", {
      method: "POST",
      body: JSON.stringify(req),
    }),

  enhanceLyrics: (req) =>
    request<EnhanceLyricsResponse>("/api/enhance/lyrics", {
      method: "POST",
      body: JSON.stringify(req),
    }),

  draftScore: (req) =>
    request<ScoreDraftResponse>("/api/music/score", {
      method: "POST",
      body: JSON.stringify(req),
    }),

  draftPlan: (req) =>
    request<PlanDraftResponse>("/api/music/plan", {
      method: "POST",
      body: JSON.stringify(req),
    }),

  scoreFromAudio: (req) =>
    request<ScoreDraftResponse>("/api/music/score/from-audio", {
      method: "POST",
      body: JSON.stringify(req),
    }),

  getLlmStatus: () => request<LlmStatus>("/api/llm/status"),

  getImageStatus: () => request<ImageStatus>("/api/image/status"),
  installImageEngine: () =>
    request<JobRef>("/api/image/engine/install", { method: "POST" }),
  uninstallImageEngine: () => request<void>("/api/image/engine", { method: "DELETE" }),
  listEndpoints: () => request<EndpointList>("/api/endpoints"),
  saveEndpoint: (id, input) =>
    request<AudioEndpoint>(`/api/endpoints/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  deleteEndpoint: (id) =>
    request<void>(`/api/endpoints/${encodeURIComponent(id)}`, { method: "DELETE" }),
  testEndpoint: (input) =>
    request<EndpointTestResult>("/api/endpoints/test", { method: "POST", body: JSON.stringify(input) }),
  downloadImageModel: (id) =>
    request<JobRef>(`/api/image/models/${encodeURIComponent(id)}/download`, { method: "POST" }),
  listPlugins: () => request<{ plugins: PluginStatus[] }>("/api/plugins"),
  getDownloads: () => request<DownloadsSnapshot>("/api/downloads"),
  stopDownload: (id, mode) =>
    request<void>(`/api/downloads/${encodeURIComponent(id)}/${mode}`, { method: "POST" }),
  retryDownload: (id) =>
    request<void>(`/api/downloads/${encodeURIComponent(id)}/retry`, { method: "POST" }),
  forgetDownload: (id) =>
    request<void>(`/api/downloads/${encodeURIComponent(id)}`, { method: "DELETE" }),
  clearDownloadHistory: () => request<{ cleared: number }>("/api/downloads", { method: "DELETE" }),
  downloadPlugin: (id, variant) =>
    request<{ ok: boolean }>(`/api/plugins/${encodeURIComponent(id)}/download`, {
      method: "POST",
      body: JSON.stringify({ variant: variant ?? null }),
    }),
  abortPluginDownload: (id, removePartial) =>
    request<void>(`/api/plugins/${encodeURIComponent(id)}/download/abort`, {
      method: "POST",
      body: JSON.stringify({ remove_partial: removePartial }),
    }),
  removePlugin: (id, variant) =>
    request<void>(
      `/api/plugins/${encodeURIComponent(id)}${variant ? `?variant=${encodeURIComponent(variant)}` : ""}`,
      { method: "DELETE" },
    ),
  revealPlugin: (id) =>
    request<void>(`/api/plugins/${encodeURIComponent(id)}/reveal`, { method: "POST" }),
  deleteImageModel: (id) =>
    request<void>(`/api/image/models/${encodeURIComponent(id)}`, { method: "DELETE" }),
  generateSoundArtwork: (id) =>
    request<Sound>(`/api/sounds/${encodeURIComponent(id)}/artwork`, { method: "POST" }),
  clearSoundArtwork: (id) =>
    request<void>(`/api/sounds/${encodeURIComponent(id)}/artwork`, { method: "DELETE" }),
  generateVoiceArtwork: (id) =>
    request<Voice>(`/api/voices/${encodeURIComponent(id)}/artwork`, { method: "POST" }),
  clearVoiceArtwork: (id) =>
    request<void>(`/api/voices/${encodeURIComponent(id)}/artwork`, { method: "DELETE" }),

  installLlmEngine: () => request<JobRef>("/api/llm/engine/install", { method: "POST" }),

  uninstallLlmEngine: () => request<void>("/api/llm/engine", { method: "DELETE" }),

  downloadLlmModel: (id) =>
    request<JobRef>(`/api/llm/models/${encodeURIComponent(id)}/download`, { method: "POST" }),

  deleteLlmModel: (id) =>
    request<void>(`/api/llm/models/${encodeURIComponent(id)}`, { method: "DELETE" }),

  listInstruments: () => request<InstrumentInfo[]>("/api/instruments"),

  getInstrument: (id) => request<InstrumentRegions>(`/api/instruments/${encodeURIComponent(id)}`),

  downloadInstrument: (id) =>
    request<JobRef>(`/api/instruments/${encodeURIComponent(id)}/download`, { method: "POST" }),

  deleteInstrument: (id) =>
    request<void>(`/api/instruments/${encodeURIComponent(id)}`, { method: "DELETE" }),

  fetchInstrumentFile: async (filesUrl, sample) => {
    // Per segment: VSCO's file names carry `#` and spaces.
    const url = `${filesUrl}/${sample.split("/").map(encodeURIComponent).join("/")}`;
    const res = await fetch(url);
    if (!res.ok) throw new ApiError(`Could not load the sample ${sample}`, res.status);
    return await res.arrayBuffer();
  },

  getMcpStatus: () => request<McpStatus>("/api/mcp/status"),

  listMcpCalls: (query) => request<McpCall[]>(`/api/mcp/calls${qs(query)}`),

  installSkills: (req) =>
    request<SkillInstallResult>("/api/mcp/skills/install", {
      method: "POST",
      body: JSON.stringify(req),
    }),
};

/* --------------------------------------------------------------- export */

export const IS_MOCK = import.meta.env.VITE_MOCK === "1";

import { mockApi } from "./mock";

export const api: AudreamApi = IS_MOCK ? mockApi : httpApi;

/** Human-readable message for anything thrown by the API layer. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
