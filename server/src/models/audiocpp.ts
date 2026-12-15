/**
 * One adapter for every model `audio.cpp` can run.
 *
 * `audio.cpp` (https://github.com/0xShug0/audio.cpp) is a ggml-based C++
 * runtime that implements 50+ audio model families behind one CLI, with CUDA,
 * Metal, Vulkan and CPU backends. Inference needs no Python (and no Node)
 * runtime of its own, so the whole per-model cost collapses to one entry in
 * the catalog: a family name, a weights repo, and the metadata the UI card
 * shows.
 *
 * The trade is that we drive a subprocess rather than hold a model in VRAM, so
 * `load()` only resolves and validates paths — the weights land in VRAM inside
 * the child process for the duration of one generate and are released when it
 * exits. See docs/AUDIOCPP.md.
 *
 * Set up:
 *
 *     AUDREAM_AUDIOCPP_BIN=C:\tools\audio.cpp\audiocpp_cli.exe
 *     AUDREAM_AUDIOCPP_BACKEND=cuda     # optional; default auto-detects
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import { applyFades, decodeWav, frameCount, readWav, type Audio } from "../audio/dsp.js";
import { getLogger } from "../logging.js";
import { stemsForFamily } from "../stems.js";
import {
  speechBody,
  type StreamSpeechEvent,
  type StreamTaskEvent,
  type TaskResult,
} from "./audiocppRuntime.js";
import { defaultDataDir, getConfig } from "../config.js";
import {
  allAvailable,
  buildMixDir,
  cleanChoice,
  fillMissing,
  isComplete,
  parseMix,
  planMix,
  resolveComponent,
  resolvedChoice,
  type MixChoice,
  type MixSources,
  type MixSpec,
} from "./mix.js";
import {
  assertDiskSpace,
  DownloadError,
  downloadToFile,
  MODEL_HEADROOM_BYTES,
  retryLine,
  TransferRate,
} from "../download.js";
import { CancelledJob, ModelError, StreamUnsupported } from "../errors.js";
import {
  DEFAULT_SUPPORTS,
  type EditKind,
  type EditOptions,
  type ModelInfo,
  type ModelSupports,
  type LicenseInfo,
} from "../schemas.js";
import { BIN_ENV, cudaBackendOnDisk, detectBackend, findBinary } from "./audiocppBinary.js";
import { knownStreamingFamilies, refreshStreamingFamilies } from "./audiocppModes.js";
import { paramsFor } from "./params.js";
import {
  HF_HOST,
  listRepoWeights,
  repoPageUrl,
  resolveWeightsLocation,
  weightsUrl,
  type DownloadSource,
  type WeightsLocation,
  type WeightsMirror,
  type WeightsSource,
} from "./hubSource.js";
import type { SpeakOptions, StreamChunk } from "./types.js";
import { envVar } from "../env.js";
import { bpmFromPrompt, keyFromPrompt, meterFromPrompt } from "../styleFields.js";
import { generateNative, nativeEngineState, nativePackageInfo } from "./yue2Native.js";
import {
  acemusicNativeState,
  generateAcemusicNative,
  stopAcemusicEngineAndWait,
} from "./acemusicNative.js";
import {
  acemusicWeightsInfo,
  downloadAcemusicWeights,
  hasAcemusicWeightPartial,
  removeAcemusicPrecision,
  removeAcemusicWeightPartials,
  removeAcemusicWeights,
} from "./acemusicWeights.js";

const log = getLogger("audream.audiocpp");

/** Binary discovery lives in `audiocppBinary.ts` — one module owns "where is
 *  the binary", whether the answer is a managed install or the user's own —
 *  but callers have always reached for it here, next to the model that runs
 *  it. Re-export rather than move every call site. */
export { BIN_ENV, findBinary };

/** Marker extra, not a package extra — audio.cpp is a native binary, so there
 *  is nothing for a package manager to install. */
export const EXTRA = "audio-cpp";

export const BACKEND_ENV = "AUDREAM_AUDIOCPP_BACKEND";

/** How long one generate may run before we assume the child is wedged. */
export const GENERATE_TIMEOUT_S = 1800.0;

/** The job a progress callback belongs to, so a running child can be killed
 *  when the job is cancelled. Same contract the Python side exposed by hanging
 *  a `.handle` attribute off the progress callable. */
export interface JobHandle {
  readonly cancelled: boolean;
  /** True when the cancel was a pause, so a transfer keeps its `.part`. */
  readonly paused?: boolean;
}

export type ProgressFn = ((fraction: number, message: string) => void) & {
  handle?: JobHandle;
};

/**
 * One quantisation of the same model — Q8, BF16, the original weights.
 *
 * The repos publish several and the trade is the usual one: smaller and
 * faster against better. A model entry may list them; the one to run comes
 * from Settings.model_variants, and an entry with no pick falls back to
 * `weights_glob` then to the largest file on disk — never to chip order, which
 * is smallest-to-largest purely so the list reads as the trade it describes.
 */
export interface ModelVariant {
  id: string;
  /** What the chip says: "Q8", "F16", "ORIG". */
  label: string;
  /** Repo-relative pattern for this quant (one file). Empty for a variant that
   *  names its files one by one instead — see `files`. */
  glob: string;
  /**
   * A whole-package precision, for families whose loader takes a *directory*
   * and looks for fixed component filenames inside it (MiniMax Music 3).
   *
   * Those names are compiled into the binary (`language_model_q4_0.gguf`,
   * `transformer_q4_0.gguf`, `rvq_depth_decoder_q8_0.gguf`) and neither
   * `--session-option` nor a different file name can redirect them — measured
   * against 0.9.7: a missing `language_model_q4_0.gguf` is a hard error even
   * when `language_model_q8_0.gguf` sits beside it. So a precision is a whole
   * set of files that must land under those canonical names, and the only way
   * two of them can coexist is one directory per precision (`dir`).
   */
  files: { src: string; dst: string }[];
  /** Subdirectory under the weights dir holding this variant's package. Empty
   *  means the entry's own root (the directory-layout default). */
  dir: string;
  /** The file's size where published, for the chip's tooltip and the row. */
  size_bytes: number | null;
}

/**
 * Everything that differs between two audio.cpp-backed models.
 *
 * Adding a model means adding one of these. If that stops being true — if a
 * model needs a flag no other model needs — prefer a subclass over growing
 * this into a bag of optionals.
 */
/** What a conversion does with the source's pitch: keep its melody, or move it
 *  to fit the reference voice's range. See `ModelSpec.convert_modes`. */
export type ConvertMode = "melody" | "fit";

export interface ModelSpec {
  id: string;
  name: string;
  vendor: string;
  description: string;
  /**
   * What this model is for, as a short list of tags (`"clone"`, `"tts"`,
   * `"song"`, …) rather than prose.
   *
   * The Models page is a download list, so the deciding question is "which of
   * these do I need"; the description answers it only after you open the
   * detail panel. Tags can be shown under the name and scanned, and the app
   * owns the wording (see app/src/lib/model-use-cases.ts), so the same entry
   * reads in both interface languages. Empty is a real answer — a model whose
   * family tells us nothing gets no line rather than a guess.
   */
  use_cases: string[];
  /** audio.cpp's --family value, which selects the loader. */
  family: string;
  /**
   * The package id audio.cpp's own `model_specs/*.json` gives these weights,
   * e.g. "stable_audio_3_small_sfx_q8_0".
   *
   * This is what lets the runtime's package manager install and account for a
   * model instead of Audream re-deriving the download from `hf_repo` +
   * `weights_glob` — the two describe the same package, but only this one is
   * a name audio.cpp answers to. Null for a bring-your-own entry, which by
   * definition names no upstream package.
   */
  audiocpp_package_id: string | null;
  /**
   * The folder name audio.cpp installs this package into, relative to the
   * models root — e.g. "Stable-Audio-3-Small-SFX-GGUF", or the two-segment
   * "PocketTTS-GGUF/english".
   *
   * Audream used to nest weights under its own model id instead
   * (`<root>/audiocpp-stable-audio-3-sfx/…`), one level deeper than audio.cpp
   * looks. That extra level was the whole reason the two installs could not
   * see each other's downloads. Following upstream's layout is what makes a
   * shared models root actually shared — and it de-duplicates the packages
   * several catalog entries have in common (ACE-Step turbo, base and XL are
   * all one `ACE-Step1.5-GGUF`).
   */
  audiocpp_target_dir: string | null;
  /**
   * Repo prefix audio.cpp strips on the way in, so a repo path
   * `Chatterbox-GGUF/chatterbox-q8_0.gguf` lands as `chatterbox-q8_0.gguf`
   * inside the target directory. Null when the package's files are already
   * bare at the repo root (minimax_music3's dedicated repo).
   */
  audiocpp_strip_prefix: string | null;
  /** What kind of model this is, for the Generate composer's category tabs. */
  category: "sfx" | "music" | "voice" | "utility";
  /** Repo holding the GGUF weights. Empty for a bring-your-own model that
   *  points at `weights_path` instead — nothing to download. */
  hf_repo: string;
  /** Where `hf_repo` lives: Hugging Face unless an entry says ModelScope. */
  weights_source: WeightsSource;
  /**
   * The other hub's copy of the same weights, when the model is published on
   * both. Resolution picks between them by the user's download-source
   * preference; a model with no mirror keeps its own source whatever that
   * preference says. See hubSource.ts.
   */
  weights_mirror: WeightsMirror | null;
  /**
   * Pin an HF entry to hf-mirror.com whatever the preference says — for a
   * model published on Hugging Face only, on a machine where huggingface.co
   * cannot be reached. See hubSource.ts.
   */
  weights_host: "hf-mirror" | null;
  /**
   * An absolute path to weights already on this machine, for a model the user
   * added themselves (see `<data dir>/models/custom.json`, docs/AUDIOCPP.md).
   *
   * When set it *is* the answer `weightsFile()` gives, so `hf_repo` /
   * `weights_glob` are unused and nothing is ever downloaded or deleted for
   * this model: the file belongs to the user, not to Audream's data dir. A
   * file for `weights_layout: "file"`, a directory for `"directory"`.
   */
  weights_path: string | null;
  /** Which file(s) in that repo this model needs. Keeps a multi-model GGUF
   *  repo from pulling every quantisation of every family. A list matches the
   *  union of its patterns, for models assembled from several files. */
  weights_glob: string[];
  /** The quantisations this model publishes, default first. Empty for an
   *  entry that names one file — `weights_glob` is then the whole answer. */
  variants: ModelVariant[];
  /**
   * Per-component precision, for a package model whose parts can be mixed
   * (MiniMax Music 3). Null everywhere else.
   */
  mix: MixSpec | null;
  /**
   * Whether `--model` wants a single GGUF or the directory holding a whole
   * package.
   *
   * "file" is the norm: one GGUF is the model, and `weightsFile()` picks the
   * largest match. "directory" is for families that load a *package* — several
   * required components plus JSON config — and resolve the parts themselves
   * from a directory root. Confirmed live against 0.6.1 for minimax_music3:
   * passing it a directory makes it look for `tokenizer/tokenizer.json`,
   * `tokenizer/tokenizer_config.json` and `config/language_model.json`
   * relative to that root, and passing it a lone .gguf is simply wrong — the
   * largest-match rule would hand it one of five components and drop the rest.
   */
  weights_layout: "file" | "directory";
  /**
   * Repo-relative paths that must all be present before a "directory" model
   * counts as downloaded. Unused when `weights_layout` is "file", where the
   * existence of a matching GGUF is the whole check.
   *
   * These are the binary's own preflight checks, discovered by running
   * `--inspect` against a directory and following what it asked for next — not
   * guessed from the repo listing.
   */
  weights_required: string[];
  /**
   * Repo-relative subdirectory that is the package's real root, for a
   * "directory" model whose files live under a prefix inside a shared repo.
   * The binary's package spec for minimax_h3 lists its files under
   * `MiniMax-H3-Q4-GGUF/` with a `strip_prefix` of the same — audio.cpp's own
   * downloader strips it, ours preserves repo paths, so `--model` has to point
   * at the subdirectory rather than the download root. Null for packages whose
   * repo root is the package root (minimax_music3's dedicated repo).
   */
  weights_root: string | null;
  license: LicenseInfo;
  max_duration_s: number;
  sample_rate: number;
  channels: number;
  vram_estimate_mb: number;
  /** Extra `--request-option key=value` pairs to pass verbatim, for anything a
   *  family needs that has no dedicated flag. The common generation parameters
   *  do have real flags (see `command()`), so this is normally empty — it is
   *  the escape hatch, not the mechanism. */
  request_options: Record<string, string>;
  /**
   * How to write a good prompt *for this model specifically*, in the second
   * person, appended to the prompt-assistant's system message when someone
   * enhances a prompt targeting it (see `llm/enhance.ts`).
   *
   * Lives in the catalog JSON rather than a table in code for the same reason
   * everything else here does: a model's prompting conventions are data about
   * that model, published in its own model card, and adding a model should
   * stay a JSON edit. Omit it and the loader family's generic guidance
   * applies instead — an unspecified guide is not a broken one.
   */
  prompt_guide?: string | null;
  defaults: Record<string, number>;
  supports: ModelSupports;
  max_cfg: number | null;
  gated: boolean;
  /** Which audio.cpp `--task` this family is driven through, and therefore
   *  which Model method and flag set applies:
   *
   *    "gen" — prompt → audio (`--text` as a *description*), generate()
   *    "sep" — existing audio → stems (`--audio`), separate()
   *    "tts" — script → speech (`--text` as *words to say*, plus a voice
   *            via `--voice-ref` clip or `--voice-id` built-in), speak()
   *    "vc"  — existing audio + target voice → audio in that voice
   *            (`--audio` + `--voice-ref`), convert()
   *    "asr" — existing speech → its words (`--audio`, `--text-out`),
   *            transcribe()
   *
   *  The gen/tts split matters beyond the flag name: a gen model reads --text
   *  as "what the sound is like" and needs a duration, while a tts model reads
   *  it as "the words", and its length falls out of the script. */
  task: "gen" | "sep" | "tts" | "vc" | "asr";
  /**
   * The literal `--task` value to send the binary, when it differs from
   * `task` above. `task` picks the Model *method* (speak() vs convert()) and
   * flag set; `cli_task` is what the family actually calls that mode in
   * `--list-loaders`. They agree for most `tts`/`vc` families, but not all —
   * confirmed live: Chatterbox's loader only registers `clon` and `vc`, no
   * `tts` at all, so a `--task tts` call is rejected outright with "Chatterbox
   * supports VoiceCloning and VoiceConversion" before it ever looks at
   * `--voice-ref`. Defaults to `task` when unset. */
  cli_task: string;
  /**
   * The other `--task` values a conversion model can be driven through, when
   * the choice is a *musical* one rather than a technical one.
   *
   * Seed-VC is the case that made this necessary: driven as `vc` it converts
   * speech and re-pitches the take to sit in the reference voice's range, and
   * driven as `svc` it keeps the source's melody. On the same sung phrase the
   * first moved the melody 7.6 semitones and the second moved it none — so
   * "which task" is a question the page has to ask, not one this file can
   * answer. Empty means the family has exactly one mode, `cli_task`.
   */
  convert_modes: { id: ConvertMode; task: string }[];
  /** Built-in voice names this family ships (audio.cpp's `--voice-id`), for
   *  families that have them. Empty means the only way to pick a voice is a
   *  reference clip. */
  voice_ids: string[];
  /**
   * Built-in voices that come in emotion variants, grouped for the voice card.
   *
   * Ming 3.0 Audio Tiny exposes emotion as part of the voice id (`灵信远_高兴`
   * and six siblings), not as a request option — so the picker has to offer
   * "character + emotion" rather than a separate emotion control. Empty for
   * every family that does it the other way.
   */
  builtin_voice_groups: { base: string; emotions: string[] }[];
  /** Built-in voices with no emotion variant, offered alongside the groups. */
  builtin_voices: string[];
  /**
   * Whether this family is cloning/conversion-only and has no default voice
   * to fall back to — a `speak()` call with neither `voiceRefPath` nor
   * `voiceId` isn't legal for it, unlike a family with a baked-in default
   * (e.g. VibeVoice). Confirmed against the real binary for Chatterbox: it
   * rejects the request with "Chatterbox supports VoiceCloning and
   * VoiceConversion" rather than falling back to any default, so this is data
   * worth catching before the subprocess runs, not just a nicety. */
  requires_voice_reference: boolean;
  /**
   * A stub that exists only to shadow a built-in entry, never to be listed.
   *
   * Deleting a curated entry is not enough to stop offering the model: the
   * shipped catalog keeps its own row for the same weights, and those rows are
   * listed unconditionally — so removing `ms-ace-step-turbo` made the built-in
   * Turbo entry appear in its place, offering a download this machine cannot
   * complete (it defaults to Hugging Face). A hidden entry still takes part in
   * shadowing, by id and by weights key, and is then dropped from the list.
   */
  hidden: boolean;
  /**
   * Whether this family requires its prompt to be speaker-tagged, i.e. every
   * line prefixed `Speaker N:`.
   *
   * VibeVoice is dialogue-native and *rejects* a bare line outright —
   * "VibeVoice prompt has no valid Speaker N: lines", confirmed against the
   * real binary — so this isn't a nicety, it's the difference between working
   * and failing. Data rather than a special case in speak(), because it's a
   * per-family fact like every other field here. */
  speaker_tagged_prompt: boolean;
  /**
   * Whether this family rejects a generation that carries no `--lyrics` at all.
   *
   * Distinct from `supports.lyrics`, which says lyrics are *accepted*:
   * minimax_music3 accepts them and also refuses to run without them, so a
   * prompt-only render needs an explicit instrumental marker supplied for the
   * user. Only meaningful when `supports.lyrics` is true.
   */
  lyrics_required: boolean;
  /**
   * Families that refuse a request with no `reference_text` (YingMusic: the
   * reference clip has to come with the words it sings, or the loader cannot
   * line it up). Only meaningful when `supports.lyrics` is true, and only on
   * conversion entries — the composer has no reference clip to describe.
   */
  reference_text_required: boolean;
  /** True for a family that sings written words on a melody it is given (SoulX
   *  SVS): the page asks for lyrics and reads the melody off the source sound's
   *  score, instead of re-voicing what the source already sings. */
  sings_from_score: boolean;
  /**
   * The family's own request-option name for the target length, for a `gen`
   * family that does not accept the generic `duration_seconds` field.
   *
   * audio.cpp 0.9.x rejects any request option a family does not declare
   * ("unknown MiDashengLM-Gen request option: duration_seconds"), and only
   * some families map the generic field onto their own `duration_sec`. Null
   * (the default) sends the generic field, which every verified family takes.
   * Likewise a `gen` family with `supports.steps` / `supports.cfg` false is
   * sent no step count / guidance scale at all, rather than one it rejects.
   */
  duration_option: string | null;
  /**
   * The family's own request-option name for the step count / guidance scale,
   * for a `gen` family that does not read the generic top-level fields.
   *
   * Moss SoundEffect is the case this exists for: it declares `num_steps` and
   * would silently ignore `num_inference_steps`, which reads to the user as a
   * slider that does nothing. Null (the default) keeps the generic field.
   */
  steps_option: string | null;
  cfg_option: string | null;
  /**
   * How "let the model decide the length" works for this family, if at all.
   *
   * "engine" means the family itself accepts a length of "unset" and plans one:
   * ACE-Step's `duration_sec` is documented as "non-positive lets the planner
   * choose", and its default is exactly that, so the field is simply left out.
   *
   * "estimate" means the family needs a positive budget and has no way to work
   * one out — MiniMax Music 3's `duration_sec` is a positive AR frame budget
   * with no auto mode. There the server estimates the song's length from the
   * lyrics before rendering (see models/autoDuration.ts), which is the closest
   * honest reading of "auto": the user stops choosing, the words do the
   * choosing.
   *
   * Null (the default) means the length is the caller's to state, and the
   * composer offers no Auto control.
   */
  auto_duration: "engine" | "estimate" | null;
  /**
   * What "auto" should ask for on a piece with **no lyrics**, from the
   * catalogue. Null means there is no such number: either the family already
   * plans a length for an instrumental (yue2.cpp composes a score first, so
   * the score decides) or "auto" only exists for songs.
   *
   * Needed because "no words" is exactly the case where neither estimator has
   * anything to go on: ACE-Step left to plan returns a nine-second phrase, and
   * MiniMax fell back to its 20-second default. Both look like a broken render.
   */
  instrumental_default_s: number | null;
  /** Our pick for the default model of its task kind. See
   *  `ModelInfo.preferred`. Curation order can't carry this: the list is
   *  grouped by family, so a newly installed model can outrank the one that
   *  actually works. */
  preferred: boolean;
  /**
   * The family's own request-option name for the *prompt* itself, for a `gen`
   * family that reads it from a named option rather than the positional
   * `--text` (YuE2 wants `style`, and refuses a request without one: "Yue2
   * requires non-empty style", confirmed live). Null sends the prompt only as
   * `--text`, which is what every other verified `gen` family takes.
   */
  prompt_option: string | null;
  /**
   * A dedicated engine this family can also run on, beside audio.cpp.
   *
   * "yue2" means the `yue2.cpp` native engine (`yue-server`) — the same
   * backbone, but the pipeline hands back the ABC score it composed, and takes
   * one to sing. audio.cpp runs these weights too, and remains the fallback
   * when the native engine or its own weights are not installed. Null for
   * every other family: audio.cpp is their whole answer.
   *
   * Set from `custom.json`; the engine's paths come from the environment (see
   * models/yue2Native.ts), so a data file never carries this machine's layout.
   */
  native_engine: "yue2" | "acemusic" | null;
  /** Runs on that engine only — no audio.cpp package for this entry. True
   *  whenever `native_engine` is set: the audio.cpp loader drops the score the
   *  model writes, which is the whole reason the native engine exists, so an
   *  entry that has the native engine does not also offer the degraded one. */
  native_only: boolean;
  /**
   * audio.cpp `--task-route` names for the audio-to-audio edits this family
   * offers, keyed by the `EditKind` the API exposes. A family with no entry
   * for a kind must also not declare `supports.<kind>` — `command()` refuses
   * rather than silently rendering text2music.
   *
   * Confirmed live against ACE-Step (0.6.x): `cover` re-renders the clip in a
   * new style at the source's length; `repaint` regenerates a
   * `--repaint-start/--repaint-end` window. "extend" is *also* the repaint
   * route — a window that starts at the source's end and runs to
   * `--duration-seconds` returns the source bit-for-bit followed by the new
   * material (checked sample-by-sample). The docs' `complete` route does
   * not do that: it renders a fresh clip merely conditioned on the source,
   * with none of the source in it, so it is not what "extend" means here.
   */
  edit_routes: Partial<Record<EditKind, string>>;
  /** Whether someone has actually run this model end-to-end through this
   *  adapter and confirmed the flags take effect. False means the family
   *  exists in audio.cpp's --list-loaders output and a GGUF was found at
   *  weights_glob when the entry was written, but sample_rate, max_duration_s,
   *  defaults and request_options are still guesses. Gates whether the model
   *  appears without the user opting in — see CATALOG_EXTRA. */
  verified: boolean;
  /** "builtin" is the shipped catalog JSON; "custom" is the user's own
   *  `custom.json`. Custom entries are always shown (the user added them on
   *  purpose) but never claim to be verified — nobody here has run them. */
  source: "builtin" | "custom";
}

interface RawEntry {
  id: string;
  name: string;
  vendor: string;
  description: string;
  /** Tags for what this model is for — see `ModelSpec.use_cases`. */
  use_cases?: string[];
  family: string;
  audiocpp_package_id?: string;
  audiocpp_target_dir?: string;
  audiocpp_strip_prefix?: string;
  category: "sfx" | "music" | "voice" | "utility";
  hf_repo?: string;
  weights_source?: "hf" | "modelscope";
  /** "hf-mirror" fetches this entry through hf-mirror.com regardless of the
   *  download-source preference (HF-only models on a blocked network). */
  weights_host?: "hf-mirror";
  weights_mirror?: { source?: string; repo?: string; glob?: string | string[] } | null;
  variants?: {
    id?: string;
    label?: string;
    glob?: string;
    size_bytes?: number;
    /** Package precision: its own directory + the canonical names it must land
     *  under. See `ModelVariant.files`. */
    dir?: string;
    files?: { src?: string; dst?: string }[];
  }[];
  weights_glob?: string | string[];
  weights_path?: string;
  weights_layout?: "file" | "directory";
  weights_required?: string[];
  weights_root?: string;
  license?: string | LicenseInfo;
  max_duration_s: number;
  sample_rate: number;
  channels: number;
  vram_estimate_mb: number;
  request_options?: Record<string, string>;
  defaults?: Record<string, number>;
  supports?: Partial<ModelSupports>;
  max_cfg?: number | null;
  gated?: boolean;
  task?: "gen" | "sep" | "tts" | "vc" | "asr";
  cli_task?: string;
  convert_modes?: { id?: string; task?: string }[];
  voice_ids?: string[];
  builtin_voice_groups?: { base: string; emotions: string[] }[];
  builtin_voices?: string[];
  requires_voice_reference?: boolean;
  /** Shadow a built-in entry without listing this one. See `ModelSpec.hidden`. */
  hidden?: boolean;
  lyrics_required?: boolean;
  reference_text_required?: boolean;
  sings_from_score?: boolean;
  duration_option?: string;
  /** Per-family step / guidance option names — see `ModelSpec.steps_option`. */
  steps_option?: string;
  cfg_option?: string;
  /** "engine" or "estimate" — see `ModelSpec.auto_duration`. */
  auto_duration?: "engine" | "estimate";
  /** Seconds to ask for when an auto request has no lyrics — see
   *  `ModelSpec.instrumental_default_s`. */
  instrumental_default_s?: number;
  prompt_option?: string;
  native_engine?: "yue2" | "acemusic";
  edit_routes?: Partial<Record<EditKind, string>>;
  speaker_tagged_prompt?: boolean;
  verified?: boolean;
  /** Our default pick for its task kind — see `ModelSpec.preferred`. */
  preferred?: boolean;
}

interface RawCatalog {
  licenses?: Record<string, LicenseInfo>;
  models?: RawEntry[];
  catalog_extra?: RawEntry[];
}

/**
 * The catalog file, whether we're running from `src/` under tsx or from
 * `dist/` after a build. `tsc` copies no JSON into the output tree, so the
 * built server reads the file back out of `src/` rather than us having to add
 * a copy step to the build.
 */
function catalogPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const local = join(here, "audiocpp_models_catalog.json");
  if (existsSync(local)) return local;
  return join(here, "..", "..", "src", "models", "audiocpp_models_catalog.json");
}

/**
 * Read MODELS / CATALOG_EXTRA from the JSON catalog.
 *
 * The catalog is data, not code, specifically so adding a model or fixing a
 * measured default is a JSON edit reviewable without touching this module. A
 * license field is either a string key into `licenses`, or an inline object
 * for a one-off (see the ACE-Step / HeartMuLa entries).
 */
function loadCatalog(path: string = catalogPath()): [ModelSpec[], ModelSpec[]] {
  const raw = JSON.parse(readFileSync(path, "utf-8")) as RawCatalog;
  const spec = specReader(raw, "builtin");
  return [(raw.models ?? []).map(spec), (raw.catalog_extra ?? []).map(spec)];
}

/** The licence a user entry gets when it names none. Their own weights on
 *  their own disk: we have no basis to claim terms, and saying so is more
 *  honest than defaulting to permissive. */
const UNKNOWN_LICENSE: LicenseInfo = {
  name: "Unspecified",
  commercial: "no",
  url: "",
  note: "Added locally with no licence declared — check the weights' own terms before using output commercially.",
};

/**
 * The entry's second hub registration, normalised.
 *
 * Anything that would not resolve is dropped rather than raised: a mirror is
 * an optimisation (it lets the hub preference apply to a model published in
 * two places), and a malformed one must not cost the user the model itself.
 * "Same source as the primary" and "same repo" are the two shapes that could
 * only ever be typos.
 */
function readWeightsMirror(
  raw: RawEntry["weights_mirror"],
  hfRepo: string,
  primary: WeightsSource,
): WeightsMirror | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw.source === "hf" ? "hf" : raw.source === "modelscope" ? "modelscope" : null;
  const repo = typeof raw.repo === "string" ? raw.repo.trim() : "";
  if (!source || !repo || !hfRepo || source === primary || repo === hfRepo) return null;
  const glob =
    raw.glob === undefined
      ? null
      : Array.isArray(raw.glob)
        ? [...raw.glob]
        : [raw.glob];
  return { source, repo, glob };
}

/** The entry's conversion modes, normalised: an unknown id or a missing task
 *  is dropped rather than offered as a switch that sends nothing. More than
 *  one mode is what makes the page ask which one it is. */
function readConvertModes(raw: RawEntry["convert_modes"]): { id: ConvertMode; task: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { id: ConvertMode; task: string }[] = [];
  const seen = new Set<string>();
  for (const mode of raw) {
    if (!mode || typeof mode !== "object") continue;
    const id = mode.id === "melody" || mode.id === "fit" ? mode.id : null;
    const task = typeof mode.task === "string" ? mode.task.trim() : "";
    if (id === null || !task || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, task });
  }
  return out;
}

/** The entry's quantisation list, normalised: id + pattern are required, and
 *  a repeated id or pattern is dropped rather than allowed to shadow.
 *
 *  Returned smallest first, because the chips read as the trade they are —
 *  "smaller and faster" on the left, "bigger and better" on the right. The
 *  order is display only: which file to run comes from Settings.model_variants
 *  or `weights_glob`, never from a chip's position. A variant whose size the
 *  catalog does not state sorts to the end rather than to a guess. */
function readVariants(raw: RawEntry["variants"]): ModelVariant[] {
  if (!Array.isArray(raw)) return [];
  const out: ModelVariant[] = [];
  const seen = new Set<string>();
  const seenGlobs = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const glob = typeof entry.glob === "string" ? entry.glob.trim() : "";
    // A package precision names its files instead of a pattern; one that names
    // neither cannot be fetched, so it is dropped rather than shown as a chip
    // that downloads nothing.
    const files: { src: string; dst: string }[] = Array.isArray(entry.files)
      ? entry.files
          .filter((f) => f && typeof f.src === "string" && f.src.trim())
          .map((f) => ({
            src: f.src!.trim(),
            dst:
              typeof f.dst === "string" && f.dst.trim() ? f.dst.trim() : (f.src as string).trim(),
          }))
      : [];
    if (!id || (!glob && files.length === 0) || seen.has(id)) continue;
    // Two ids pointing at one file would be two chips that download the same
    // bytes and both claim to be the installed version, so the pattern is
    // deduped as well as the id.
    const key = glob || files.map((f) => f.src).join(",");
    if (seenGlobs.has(key)) continue;
    seen.add(id);
    seenGlobs.add(key);
    out.push({
      id,
      label:
        typeof entry.label === "string" && entry.label.trim()
          ? entry.label.trim()
          : id.toUpperCase(),
      glob,
      files,
      dir: typeof entry.dir === "string" ? entry.dir.trim().replace(/^\/+|\/+$/g, "") : "",
      size_bytes:
        typeof entry.size_bytes === "number" && entry.size_bytes > 0 ? entry.size_bytes : null,
    });
  }
  const size = (variant: ModelVariant) => variant.size_bytes ?? Number.MAX_SAFE_INTEGER;
  return out.sort((a, b) => size(a) - size(b));
}

/** The entry's use-case tags, normalised: trimmed, deduped, empties dropped.
 *
 *  A tag is a key ("clone", "tts", "song") whose wording lives in the app, so
 *  nothing here is user-visible text — a misspelt tag shows as itself, which
 *  is why duplicates and blanks are dropped rather than passed through. Six is
 *  the cap: a row that has to scroll is not a scannable tag line. */
function readUseCases(raw: RawEntry["use_cases"]): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const tag = value.trim();
    if (!tag || out.includes(tag)) continue;
    out.push(tag);
    if (out.length === 6) break;
  }
  return out;
}

/** Builds the RawEntry -> ModelSpec reader for one catalog file, closing over
 *  that file's `licenses` table so a user catalog can define its own keys. */function specReader(raw: RawCatalog, source: "builtin" | "custom") {
  const licenses = raw.licenses ?? {};

  const license = (value: string | LicenseInfo | undefined): LicenseInfo => {
    if (value === undefined) return UNKNOWN_LICENSE;
    if (typeof value === "string") {
      const found = licenses[value];
      if (!found) throw new Error(`audiocpp catalog: unknown license key '${value}'`);
      return found;
    }
    return value;
  };

  return (entry: RawEntry): ModelSpec => ({
    id: entry.id,
    name: entry.name,
    vendor: entry.vendor,
    description: entry.description,
    use_cases: readUseCases(entry.use_cases),
    family: entry.family,
    audiocpp_package_id: entry.audiocpp_package_id ?? null,
    audiocpp_target_dir: entry.audiocpp_target_dir ?? null,
    audiocpp_strip_prefix: entry.audiocpp_strip_prefix ?? null,
    category: entry.category,
    hf_repo: entry.hf_repo ?? "",
    weights_source: entry.weights_source === "modelscope" ? "modelscope" : "hf",
    weights_host: entry.weights_host === "hf-mirror" ? "hf-mirror" : null,
    weights_mirror: readWeightsMirror(
      entry.weights_mirror,
      entry.hf_repo ?? "",
      entry.weights_source === "modelscope" ? "modelscope" : "hf",
    ),
    weights_path: entry.weights_path ?? null,
    weights_glob:
      entry.weights_glob === undefined
        ? []
        : Array.isArray(entry.weights_glob)
          ? [...entry.weights_glob]
          : [entry.weights_glob],
    variants: readVariants(entry.variants),
    mix: parseMix((entry as { mix?: unknown }).mix),
    weights_layout: entry.weights_layout ?? "file",
    weights_required: [...(entry.weights_required ?? [])],
    weights_root: entry.weights_root ?? null,
    license: license(entry.license),
    max_duration_s: entry.max_duration_s,
    sample_rate: entry.sample_rate,
    channels: entry.channels,
    vram_estimate_mb: entry.vram_estimate_mb,
    request_options: { ...(entry.request_options ?? {}) },
    defaults: { ...(entry.defaults ?? {}) },
    supports: { ...DEFAULT_SUPPORTS, ...(entry.supports ?? {}) },
    max_cfg: entry.max_cfg ?? null,
    gated: entry.gated ?? false,
    task: entry.task ?? "gen",
    cli_task: entry.cli_task ?? entry.task ?? "gen",
    convert_modes: readConvertModes(entry.convert_modes),
    voice_ids: [...(entry.voice_ids ?? [])],
    builtin_voice_groups: (entry.builtin_voice_groups ?? []).map((g) => ({
      base: g.base,
      emotions: [...g.emotions],
    })),
    builtin_voices: [...(entry.builtin_voices ?? [])],
    requires_voice_reference: entry.requires_voice_reference ?? false,
    hidden: entry.hidden ?? false,
    lyrics_required: entry.lyrics_required ?? false,
    reference_text_required: entry.reference_text_required ?? false,
    sings_from_score: entry.sings_from_score ?? false,
    duration_option: entry.duration_option ?? null,
    steps_option: entry.steps_option ?? null,
    cfg_option: entry.cfg_option ?? null,
    // A family with its own engine plans its length there, so "auto" is a
    // property of the family rather than of the catalog entry: fall back for
    // an entry written before the field existed, and the toggle keeps working.
    auto_duration:
      entry.auto_duration === "engine" || entry.auto_duration === "estimate"
        ? entry.auto_duration
        : entry.native_engine === "yue2" || entry.native_engine === "acemusic"
          ? "engine"
          : null,
    // Only meaningful for a family that offers "auto" at all; a number on an
    // entry without one is ignored rather than becoming a hidden default.
    instrumental_default_s:
      typeof entry.instrumental_default_s === "number" && entry.instrumental_default_s > 0
        ? entry.instrumental_default_s
        : null,
    prompt_option: entry.prompt_option ?? null,
    native_engine: entry.native_engine ?? null,
    native_only: (entry.native_engine ?? null) !== null,
    edit_routes: entry.edit_routes ?? {},
    speaker_tagged_prompt: entry.speaker_tagged_prompt ?? false,
    // A user cannot mark their own entry verified: "verified" means someone
    // ran it end-to-end through this adapter and confirmed the numbers, which
    // is a claim about this project, not about the file on their disk.
    verified: source === "builtin" ? (entry.verified ?? false) : false,
    // Ours, so only a curated entry can claim it — see `ModelSpec.preferred`.
    preferred: entry.preferred ?? false,
    source,
  });
}

/**
 * MODELS: verified, shown unconditionally — everything here has been run
 * end-to-end (weights download, load, generate, decode) and its numbers
 * confirmed against real output, not just audio.cpp's docs.
 * CATALOG_EXTRA: cataloged but unverified, hidden until a user opts a specific
 * id in via Settings.enabled_audiocpp_models.
 */
export const [MODELS, CATALOG_EXTRA] = loadCatalog();

/* ------------------------------------------------------- the user's catalog */

/**
 * `<data dir>/models/custom.json` — bring your own model.
 *
 * Same shape as the shipped catalog (a `models` array, optionally its own
 * `licenses` table), because the shipped catalog is already data rather than
 * code: adding a model is a JSON edit, and there is no reason that edit has to
 * land in this repo. An entry may point at `weights_path` for weights already
 * on disk, or give `hf_repo`/`weights_glob` to have them pulled like any
 * other. See docs/AUDIOCPP.md.
 */
export function userCatalogPath(): string {
  let root: string;
  try {
    root = getConfig().paths.models;
  } catch {
    // Config not constructed yet (tests, CLI before startup) — same fallback
    // audiocppBinary.installRoot() uses.
    root = join(defaultDataDir(), "models");
  }
  return join(root, "custom.json");
}

let userCache: { key: string; specs: ModelSpec[] } | null = null;

/**
 * The user's own entries, re-read when the file changes.
 *
 * Cached on path + mtime + size rather than loaded once at import: this file
 * is edited by hand while the server is running, and making someone restart to
 * see their own model is exactly the friction the escape hatch exists to
 * remove. `modelSpecs()` is called on startup and on settings changes, not per
 * generation, so one `stat` is not a cost worth optimising away.
 *
 * A malformed file yields an empty list and a warning, never a throw. Refusing
 * to start over a stray comma in an optional file would be a worse failure
 * than the models quietly not appearing — the same call the corrupt-settings
 * path makes in config.ts.
 */
export function userModelSpecs(): ModelSpec[] {
  const path = userCatalogPath();
  let key: string;
  try {
    const st = statSync(path);
    key = `${path}:${st.mtimeMs}:${st.size}`;
  } catch {
    userCache = null;
    return [];
  }
  if (userCache?.key === key) return userCache.specs;

  let specs: ModelSpec[] = [];
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as RawCatalog;
    const spec = specReader(raw, "custom");
    const builtinIds = new Set([...MODELS, ...CATALOG_EXTRA].map((m) => m.id));
    const seen = new Set<string>();
    for (const entry of raw.models ?? []) {
      const problem = validateUserEntry(entry, seen);
      if (problem) {
        console.warn(`custom.json: skipping '${entry?.id ?? "(no id)"}' — ${problem}`);
        continue;
      }
      seen.add(entry.id);
      // Shadowing a shipped entry is allowed on purpose: pointing an id at
      // your own quantisation of the same model is a reason to be here. It is
      // surprising enough to say out loud, though.
      if (builtinIds.has(entry.id)) {
        console.warn(`custom.json: '${entry.id}' overrides the built-in model of the same id.`);
      }
      specs.push(spec(entry));
    }
  } catch (exc) {
    console.warn(`custom.json: ignored — ${exc instanceof Error ? exc.message : String(exc)}`);
    specs = [];
  }
  userCache = { key, specs };
  return specs;
}

/** Why one user entry can't be used, or null if it can. Only the fields with
 *  no sane default are checked — everything else falls back in `specReader`,
 *  and a wrong-but-present number is the user's to fix, not ours to police. */
function validateUserEntry(entry: RawEntry | undefined, seen: ReadonlySet<string>): string | null {
  if (!entry || typeof entry !== "object") return "not an object";
  for (const field of ["id", "name", "family"] as const) {
    if (typeof entry[field] !== "string" || !entry[field].trim()) return `missing '${field}'`;
  }
  if (seen.has(entry.id)) return "duplicate id within custom.json";
  // A model that runs on its own native engine (YuE2 on yue2.cpp) has no
  // audio.cpp weights at all — its GGUF pair comes from the native package
  // downloader, so neither `weights_path` nor `hf_repo` applies. Without this,
  // the seeded catalogue entry is dropped on a fresh install and the model
  // simply vanishes from the list.
  const nativeOnly = entry.native_engine !== undefined && entry.native_engine !== null;
  if (!nativeOnly && !entry.weights_path && !entry.hf_repo) {
    return "needs either 'weights_path' (weights already on disk) or 'hf_repo' + 'weights_glob'";
  }
  if (entry.weights_path && !isAbsolute(entry.weights_path)) {
    return "'weights_path' must be an absolute path";
  }
  if (!nativeOnly && !entry.weights_path && !entry.weights_glob) {
    return "'hf_repo' given without 'weights_glob'";
  }
  return null;
}

/**
 * What this entry's weights *are*, independent of which hub they come from.
 *
 * Two entries with the same key download the same file into the same folder:
 * the shipped catalog's `audiocpp-ace-step` and a curated `ms-ace-step-turbo`
 * are one model with two registrations, and listing both is how the Models
 * page grew twin rows that share a file on disk. The key is the folder plus
 * the patterns, sorted so declaration order cannot split a pair.
 */
export function weightsKey(spec: ModelSpec): string {
  if (spec.weights_path) return `path:${spec.weights_path}`;
  const dir = spec.audiocpp_target_dir ?? spec.id;
  return `pkg:${dir}|${[...spec.weights_glob].sort().join(",")}`;
}

/**
 * The shipped entries a custom entry replaces outright: same id, or the same
 * weights on disk under a different id.
 *
 * One model, one row. The custom entry wins because `patches/models/custom.json`
 * is the curated list — its name, its second hub registration, and the
 * download-source behaviour belong to it. A shipped entry whose weights are
 * the same file is, by definition, the same download.
 */
function shippedShadowed(user: readonly ModelSpec[]): {
  ids: Set<string>;
  keys: Set<string>;
} {
  return {
    ids: new Set(user.map((s) => s.id)),
    keys: new Set(user.map(weightsKey)),
  };
}

/** Built-ins plus the user's own, the latter winning on id collision. */
export function catalog(): ModelSpec[] {
  const user = userModelSpecs();
  const shadowed = shippedShadowed(user);
  return [
    ...MODELS.filter((s) => !shadowed.ids.has(s.id) && !shadowed.keys.has(weightsKey(s))),
    ...CATALOG_EXTRA.filter((s) => !shadowed.ids.has(s.id) && !shadowed.keys.has(weightsKey(s))),
    ...user,
  ];
}

export function catalogById(): Map<string, ModelSpec> {
  return new Map(catalog().map((spec) => [spec.id, spec]));
}

/**
 * Specs for MODELS plus any CATALOG_EXTRA id the user enabled.
 *
 * An id in `enabledExtraIds` that no longer matches a catalog entry (a stale
 * settings.json after a catalog edit) is silently dropped rather than raised —
 * the alternative is Audream refusing to start over one leftover setting,
 * which is a worse failure than the model quietly not appearing.
 */
export function modelSpecs(enabledExtraIds: ReadonlySet<string> = new Set()): ModelSpec[] {
  const user = userModelSpecs();
  const shadowed = shippedShadowed(user);
  return [
    ...MODELS.filter((s) => !shadowed.ids.has(s.id) && !shadowed.keys.has(weightsKey(s))),
    ...CATALOG_EXTRA.filter(
      (s) =>
        enabledExtraIds.has(s.id) && !shadowed.ids.has(s.id) && !shadowed.keys.has(weightsKey(s)),
    ),
    // No opt-in gate for the user's own entries: writing them into custom.json
    // *is* the opt-in, and a second toggle in Settings would only be a way to
    // wonder why your model isn't listed. A `hidden` entry is the exception:
    // it did its shadowing above and is not a model to offer.
    ...user.filter((s) => !s.hidden),
  ];
}

/** The shipped entries a curated catalog entry already covers, by weights.
 *  `audiocppCatalog()` uses this so its list, the registry and the picker all
 *  agree on "one row per model". */
export function shippedTwins(user: readonly ModelSpec[]): {
  models: ModelSpec[];
  extras: ModelSpec[];
} {
  const shadowed = shippedShadowed(user);
  const visible = (s: ModelSpec) =>
    !shadowed.ids.has(s.id) && !shadowed.keys.has(weightsKey(s));
  return { models: MODELS.filter(visible), extras: CATALOG_EXTRA.filter(visible) };
}

/* --------------------------------------------------------------- the binary */

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Which ggml backend to ask for. An explicit override wins; otherwise
 * best-effort detection (see audiocppBinary.detectBackend, which documents the
 * deviation from the Python's torch-based probe). Never fails: a wrong guess
 * costs speed, an exception costs the generation.
 */
export function backend(): string {
  const override = (envVar(BACKEND_ENV) ?? "").trim();
  if (override) return override;
  const detected = detectBackend();
  if (detected !== "cuda") return detected;
  // An NVIDIA card is not a CUDA engine: the package on disk may be the
  // CPU-only build, and asking it for CUDA makes the CLI exit before it reads
  // a single weight. Run what is installed; the engine page offers the CUDA
  // build for the machines that have one.
  return cudaBackendOnDisk() === false ? "cpu" : "cuda";
}

/* -------------------------------------------------------------- progress */

// audio.cpp reports sampler progress on stderr. The format is not a stable
// contract, so treat a miss as "no progress detail" rather than an error — the
// bracketing progress() calls in generate() still move the bar.
const STEP_RE = /\b(\d+)\s*\/\s*(\d+)\b/;
const PCT_RE = /\b(\d{1,3})(?:\.\d+)?\s*%/;

export function parseProgress(line: string): number | null {
  const step = STEP_RE.exec(line);
  if (step) {
    const done = Number(step[1]);
    const total = Number(step[2]);
    if (total > 0) return Math.min(1.0, done / total);
  }
  const pct = PCT_RE.exec(line);
  if (pct) return Math.min(1.0, Number(pct[1]) / 100.0);
  return null;
}

/* ------------------------------------------------------------------ globs */

/**
 * `Path.rglob(pattern)` semantics: the pattern matches a trailing run of path
 * components, so a multi-segment glob like `Foo-GGUF/bar-q8_0.gguf` matches at
 * any depth under the root.
 */
function rglobRegex(pattern: string): RegExp {
  const body = pattern
    .split("/")
    .map((segment) =>
      segment === "**"
        ? "\u0000DOUBLE\u0000"
        : segment.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"),
    )
    .join("/")
    .replace(/\u0000DOUBLE\u0000\//g, "(?:.*/)?")
    .replace(/\u0000DOUBLE\u0000/g, ".*");
  return new RegExp(`(?:^|.*/)${body}$`);
}

/** A predicate matching any of `patterns`, for specs that list several. */
function rglobMatcher(patterns: string[]): (rel: string) => boolean {
  const res = patterns.map(rglobRegex);
  return (rel) => res.some((re) => re.test(rel));
}

/** An audio-to-audio edit for `generate()`: which route, on which clip. */
export interface EditSpec {
  kind: EditKind;
  sourceAudioPath: string;
  /** Length of the clip at `sourceAudioPath`, which is where an "extend"
   *  repaint window starts. */
  sourceDurationS: number;
  options: EditOptions;
}

/** What a `lyrics_required` family is given when the user wants no vocal. The
 *  binary only checks that --lyrics is present, so this is a readable marker
 *  rather than a magic value the loader parses. */
const INSTRUMENTAL_LYRICS = "[instrumental]";

/** audio.cpp's own line matcher, copied from the binary: `^Speaker\s+(\d+)\s*:` */
const SPEAKER_TAG_RE = /^Speaker\s+\d+\s*:/;

/**
 * Prefix every non-empty line with `Speaker 1:`, for families that demand it.
 *
 * Lines that already carry a tag are left alone, so a user who writes the
 * dialogue format by hand — which is how VibeVoice's own docs describe it —
 * doesn't end up with `Speaker 1: Speaker 2: ...`.
 */
function tagSpeaker(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return "";
      // Deliberately the binary's own regex, verbatim: a looser test here
      // passes `speaker1: hi` through untagged and audio.cpp rejects the whole
      // prompt with "no valid Speaker N: lines". Anything it would not accept
      // gets tagged.
      return SPEAKER_TAG_RE.test(trimmed) ? trimmed : `Speaker 1: ${trimmed}`;
    })
    .filter(Boolean)
    .join("\n");
}

async function walkFiles(root: string, prefix = ""): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await walkFiles(join(root, entry.name), rel)));
    else out.push(rel);
  }
  return out;
}

/* ---------------------------------------------------------------- model */

/**
 * Drives one `audio.cpp` model family through the audiocpp_cli binary.
 *
 * Deviation from the Python, which synthesised one `AudioCppModel` subclass
 * per catalog entry via `type()` so each model could be a class the registry
 * held. Nothing in the Node port needs a class per model — the spec is the
 * only thing that varies — so this is one class composed over a ModelSpec, and
 * the manager holds instances rather than constructors.
 */
interface GenerateOptions {
  negativePrompt?: string | null;
  seed?: number | null;
  steps?: number | null;
  cfg?: number | null;
  lyrics?: string | null;
  trackName?: string | null;
  /** Run an audio-to-audio route on an existing clip instead of a plain
   *  render. The clip must already be at `spec.sample_rate`. */
  edit?: EditSpec | null;
  /** Which engine to run on, for a family that offers its own beside
   *  audio.cpp (`native_engine`). Null/absent keeps audio.cpp. */
  engine?: string | null;
  /** ABC score to sing, for the native yue2 engine. */
  score?: string | null;
  /** Score mode for the native yue2 engine. */
  cot?: "full" | "melody" | "off" | null;
  /** Let the model decide the length: the native yue2 engine sings the score
   *  it wrote whole, and an audio.cpp family whose length field is optional
   *  (`ModelSpec.auto_duration === "engine"`) is sent none. */
  autoDuration?: boolean;
  /** Composition temperature for the native yue2 engine. */
  abcTemperature?: number | null;
  /** Composition seed for the native yue2 engine. */
  melodySeed?: number | null;
  /** Extra per-request model options (`--request-option k=v` on the CLI path,
   *  the request body's `options` on the resident one): the workbench's
   *  family-specific knobs, e.g. ACE-Step's `shift`. */
  requestOptions?: Record<string, string> | null;
  /** ACE-Step's adapter — a PEFT directory, merged while the session's weights
   *  load, plus the strength to merge at. Takes the CLI path because a session
   *  option cannot be changed on a running session. */
  aceLora?: { path: string; scale: number } | null;
  progress?: ProgressFn;
}

/** A base64 WAV from the task API, decoded the same way a file would be. */
function decodeAudio(b64: string): { audio: Audio; sampleRate: number } {
  return decodeWav(Buffer.from(b64, "base64"));
}

/**
 * Share of samples pinned at audio.cpp's ±1 clamp, before any normalising.
 *
 * Measured on Stable Audio 3 SFX: clean renders sit at 0–0.4%, a deliberately
 * distorted "huge explosion" prompt at 1.5%, a broken render at 5–80%.
 */
export function railFraction(audio: Audio): number {
  let hits = 0;
  let total = 0;
  for (const ch of audio) {
    for (let i = 0; i < ch.length; i++) if (Math.abs(ch[i]) >= 0.999) hits++;
    total += ch.length;
  }
  return total ? hits / total : 0;
}

/** Above this, a render is the clamped noise `retrySaturated` exists for. */
export const SATURATED_RAIL_FRACTION = 0.02;
/** 0.1s steps; the longest clean gap measured was 0.5s (0.5s → 1.0s). */
const SATURATION_RETRIES = 8;

/** Cut a longer re-render back to the asked-for length, fading the new end. */
function cutTo(audio: Audio, sampleRate: number, durationS: number): Audio {
  const frames = Math.min(frameCount(audio), Math.round(durationS * sampleRate));
  if (frames >= frameCount(audio)) return audio;
  const cut = audio.map((ch) => ch.slice(0, frames));
  return applyFades(cut, sampleRate, 0, Math.min(0.02, durationS / 4));
}

/**
 * The slice of audio.cpp's package manager this model needs.
 *
 * Declared structurally rather than imported so `audiocpp.ts` stays free of
 * the child-process machinery in `audiocppRuntime.ts` — and so a test can hand
 * in a stub without a server anywhere near it.
 */
export interface PackageInstaller {
  /** Install `packageId`; false means this build has no package manager. */
  installPackage(
    packageId: string,
    modelsRoot: string,
    backend: string | null,
    progress?: ProgressFn,
    signal?: AbortSignal,
  ): Promise<boolean>;
  deletePackage(packageId: string, modelsRoot: string, backend: string | null): Promise<boolean>;

  /* The inference half. Optional so a stub that only cares about downloads —
   * or a future host that cannot run models — still satisfies the type, and so
   * every call site has to think about the fallback. */

  /** Make weights resident. False means no management on this build. */
  loadModel?(
    req: {
      id: string;
      path: string;
      family: string;
      task: string;
      mode?: string;
      loadOptions?: Record<string, string>;
    },
    modelsRoot: string,
    backend: string | null,
  ): Promise<boolean>;
  unloadModel?(id: string, modelsRoot: string, backend: string | null): Promise<void>;
  /** Run one request against a resident model; null means unavailable. */
  runTask?(
    body: Record<string, unknown>,
    modelsRoot: string,
    backend: string | null,
    progress?: { handle?: { cancelled: boolean } },
  ): Promise<TaskResult | null>;
  /** Stream one request through a resident streaming entry; null means
   *  unavailable. See `AudioCppRuntime.streamTask`. */
  streamTask?(
    body: Record<string, unknown>,
    modelsRoot: string,
    backend: string | null,
    signal: AbortSignal,
  ): Promise<AsyncGenerator<StreamTaskEvent> | null>;
  /** Stream one TTS line over `/v1/audio/speech`: raw PCM, no format. */
  streamSpeech?(
    body: Record<string, unknown>,
    modelsRoot: string,
    backend: string | null,
    signal: AbortSignal,
  ): Promise<AsyncGenerator<StreamSpeechEvent> | null>;
  /** Whether `id` is loaded in the server process running now. False once
   *  the process it was loaded into has exited or been replaced. */
  isResident?(id: string): boolean;
}

/**
 * Request options a family needs for a streaming run. VoxCPM2 refuses to
 * stream with `retry_badcase` on ("retrying a completed bad case is an
 * offline-only behaviour", upstream), and its default is on.
 */
const STREAM_REQUEST_OPTIONS: Record<string, Record<string, string>> = {
  voxcpm2: { retry_badcase: "false" },
};

export class AudioCppModel {
  readonly spec: ModelSpec;
  readonly modelsDir: string;
  /** Root that audio.cpp packages are installed under — `<models>/audiocpp`
   *  for a managed install, or the user's own audio.cpp models folder when
   *  they've pointed us at one. See `Settings.effectiveAudiocppModelsDir`. */
  readonly audiocppRoot: string;
  /** A folder outside Audream that holds this model's weights, or null. See
   *  the constructor's last parameter. */
  readonly localDir: string | null;
  /**
   * audio.cpp's own package manager, when one is wired up.
   *
   * Injected rather than reached for globally so that constructing a model for
   * metadata — the CLI, the error path in `ModelManager.listInfo`, the tests —
   * can never accidentally spawn a server. Null means "use the built-in
   * downloader", which is exactly the pre-delegation behaviour.
   */
  readonly installer: PackageInstaller | null;
  hfToken: string | null;
  /**
   * Which hub a download prefers right now, from Settings — see
   * `resolveWeightsLocation()`. Mutable like `hfToken`: changing it in Settings
   * applies to the models already instantiated, without a restart.
   */
  downloadSource: DownloadSource;
  /**
   * Which quantisation to run, when the entry publishes several (from
   * Settings.model_variants). Null means "the entry's default", and a
   * weights file that is not on disk falls back to the largest match — so a
   * stale choice can never leave the model unusable.
   */
  selectedVariant: string | null = null;

  /**
   * Per-component precision, from Settings.model_mixes. Empty means "use the
   * whole-package precision like any other entry"; complete means the model
   * runs `<package>/mix`, assembled by `buildMix()`.
   */
  private mixChoice: MixChoice = {};

  /** Weights on this machine, driven by a local binary — see `ModelProvider`. */
  readonly provider = "local" as const;

  /** The resolved GGUF path once loaded. */
  private model: string | null = null;
  /** The id this model is registered under in the runtime, when it is actually
   *  resident. Null means inference goes through a one-shot CLI call. */
  private residentId: string | null = null;
  /** The `<id>::stream` entry, when a streaming copy is resident. */
  private streamResidentId: string | null = null;
  /** The rate and layout this model's speech comes out at, learned from the
   *  first WAV it returns. `/v1/audio/speech` streams raw PCM with no header,
   *  so without this the stream can't say what it's sending. The catalogue's
   *  `sample_rate` isn't trusted for it: VoxCPM2 is listed at 44.1 kHz and
   *  speaks at 48. */
  private speechFormat: { sampleRate: number; channels: number } | null = null;
  error: string | null = null;

  readonly extras = [EXTRA];
  /** There is nothing for a package manager to install — the dependency is a
   *  prebuilt audiocpp_cli binary the user fetches themselves. */
  readonly autoInstallable = false;
  readonly manualInstallReason =
    "This model runs on audio.cpp, a native binary rather than a Python " +
    "package — there is nothing for pip to install. Run " +
    "`soundbox model install audiocpp`, or download a prebuilt " +
    "audiocpp_cli from the audio.cpp releases page and set " +
    "AUDREAM_AUDIOCPP_BIN to it.";

  constructor(
    spec: ModelSpec,
    modelsDir: string,
    hfToken: string | null = null,
    audiocppRoot?: string,
    installer: PackageInstaller | null = null,
    downloadSource: DownloadSource = "modelscope",
    /**
     * Where this model's weights live when the user connected a folder from
     * outside Audream (设置 → 存储位置 → 本地模型). It overrides the path the
     * packages root would give, and nothing is ever downloaded or deleted for
     * such a model — the files are not ours.
     */
    localDir: string | null = null,
  ) {
    this.spec = spec;
    this.modelsDir = modelsDir;
    this.installer = installer;
    // Defaulted rather than required so the callers that only want metadata —
    // `describe()` on the error path, the CLI, the tests — keep working
    // without threading settings through.
    this.audiocppRoot = audiocppRoot ?? join(modelsDir, "audiocpp");
    this.localDir = localDir ? localDir : null;
    this.hfToken = hfToken;
    this.downloadSource = downloadSource;
  }

  get id(): string {
    return this.spec.id;
  }

  get loaded(): boolean {
    return this.model !== null;
  }

  /* --------------------------------------------------------- variants */

  /** The variant the user picked, or null (default / largest installed). */
  private selected(): ModelVariant | null {
    if (!this.selectedVariant) return null;
    return this.spec.variants.find((v) => v.id === this.selectedVariant) ?? null;
  }

  /**
   * Which variant `weightsFile()` will actually hand the runtime.
   *
   * The pick can name a version that is not downloaded (chosen as something to
   * fetch, never fetched). `weightsFile()` does not care and falls back to the
   * largest file that *is* there, so the page has to answer the same question
   * the render will — otherwise a working model reads as "missing the selected
   * version" while every generation succeeds with another quant.
   */
  private inUseVariant(
    states: { id: string; size_bytes: number | null; on_disk: boolean }[],
  ): string | null {
    const picked = this.selected();
    if (picked && states.some((s) => s.id === picked.id && s.on_disk)) return picked.id;
    // A package precision is not "the largest one on disk": the loader runs
    // whatever folder `--model` points at, the root one unless a pick says
    // otherwise. Reporting Q8 as in use because it is the biggest download is
    // exactly the mismatch this has to avoid.
    const packages = this.spec.variants.filter((v) => v.files.length > 0);
    if (packages.length > 0) {
      const rootVariant = packages.find((v) => this.variantDirPath(v) === this.weightsDir());
      if (rootVariant && states.some((s) => s.id === rootVariant.id && s.on_disk)) {
        return rootVariant.id;
      }
    }
    const onDisk = states.filter((s) => s.on_disk);
    if (onDisk.length === 0) return null;
    // Same tie-break as `weightsFile()`: biggest file wins.
    return onDisk.reduce((best, s) => ((s.size_bytes ?? -1) > (best.size_bytes ?? -1) ? s : best))
      .id;
  }

  /** Every pattern any variant could put on disk, for readiness scans. */
  private allGlobs(): string[] {
    if (!this.spec.variants.length) return this.spec.weights_glob;
    const fromVariants = this.spec.variants.flatMap((v) => (v.glob ? [v.glob] : v.files.map((f) => f.src)));
    return [...new Set([...fromVariants, ...this.spec.weights_glob])];
  }

  /** Where a package precision's files live: its own subdirectory, or the
   *  entry root. Null for a one-file variant, which has no package of its own. */
  private variantDirPath(variant: ModelVariant): string | null {
    if (variant.files.length === 0) return null;
    const root = this.weightsDir();
    const rel = variant.dir ? this.onDisk(variant.dir) : "";
    return rel ? join(root, ...rel.split("/")) : root;
  }

  /** Whether a directory-layout package has every file the loader preflights. */
  private packageReady(dir: string): boolean {
    return this.spec.weights_required.every((rel) => {
      const disk = this.onDisk(rel);
      return disk !== "" && existsSync(join(dir, ...disk.split("/")));
    });
  }

  /**
   * Per-component precision for a package model (MiniMax Music 3).
   *
   * The user picks one quantisation per component; this assembles
   * `<package>/mix` out of hard links and hands that directory to the loader,
   * which is the only way to express a mix when the canonical filenames are
   * compiled into the binary. Nothing is copied, so switching is instant and
   * the picked quantisations stay the single copy on disk.
   */
  mixDirPath(): string | null {
    if (!this.spec.mix) return null;
    return join(this.weightsDir(), ...this.spec.mix.dir.split("/"));
  }

  /**
   * Fetch one component's quantisation on its own, into
   * `<package>/mix/quants`, so a mix never has to download a whole precision
   * for one part.
   */
  async downloadComponent(
    key: string,
    optionId: string,
    progress?: ProgressFn,
    _signal?: AbortSignal,
  ): Promise<void> {
    const spec = this.spec.mix;
    if (!spec) throw new ModelError(`${this.spec.name} has no per-component precision.`);
    const component = spec.components.find((c) => c.key === key);
    const option = component?.options.find((o) => o.id === optionId);
    if (!component || !option) {
      throw new ModelError(`${this.spec.name} has no ${key} option '${optionId}'.`);
    }
    const variant: ModelVariant = {
      id: `mix-${key}`,
      label: `${component.label} ${option.label}`,
      glob: "",
      // Straight into the package root, under the part's real name: one place
      // for every file, however it arrived.
      dir: "",
      files: [{ src: option.src, dst: option.file }],
      size_bytes: option.size_bytes,
    };
    progress?.(0.02, `Fetching ${option.file}`);
    await this.fetchWeights(progress, [option.src], variant);
    progress?.(1.0, "Download complete");
  }

  /** Delete one component's own downloaded file (the `mix/quants` copy). */
  async deleteComponentFile(key: string, optionId: string): Promise<boolean> {
    const spec = this.spec.mix;
    if (!spec) return false;
    const component = spec.components.find((c) => c.key === key);
    const option = component?.options.find((o) => o.id === optionId);
    if (!component || !option) return false;
    // Its own file in mix/quants, or the copy inside a precision folder (which
    // is the same bytes under the canonical name). Either way one file goes;
    // a precision that loses a part simply stops being complete.
    const places = [
      join(this.weightsDir(), ...option.file.split("/")),
      join(this.weightsDir(), ...spec.quants_dir.split("/"), ...option.file.split("/")),
      ...[...this.mixTierDirs().values()].map((dir) => join(dir, ...component.base.split("/"))),
    ];
    // The assembled mix holds a hard link of this file under the loader's
    // canonical name. Deleting only the original would free nothing — the
    // bytes are still reachable through `mix` — so that link goes too, and the
    // next build re-links whatever precision is left (or refuses).
    const mixDir = this.mixDirPath();
    for (const file of places) {
      try {
        await rm(file, { force: true });
        if (mixDir) {
          await rm(join(mixDir, ...component.base.split("/")), { force: true }).catch(() => {});
        }
        return true;
      } catch {
        // Try the next place this part can live.
      }
    }
    return false;
  }


  /** Set the mix from a request body; unknown components/options are dropped. */
  setMixChoice(choice: unknown): void {
    this.mixChoice = this.spec.mix ? cleanChoice(this.spec.mix, choice) : {};
  }

  mixChoiceOf(): MixChoice {
    return { ...this.mixChoice };
  }

  /**
   * Fill the components a caller left out with what is on disk, so a partial
   * pick (a preset that has no entry for a single-option part) still leaves the
   * mix on. Components the caller did name are kept as named.
   */
  async completeMixChoice(choice: MixChoice): Promise<MixChoice> {
    const spec = this.spec.mix;
    if (!spec) return choice;
    return fillMissing(spec, this.mixSources(spec), choice);
  }

  /** Every whole-package precision that is complete, by variant id. */
  private mixTierDirs(): Map<string, string> {
    const out = new Map<string, string>();
    for (const variant of this.spec.variants) {
      if (variant.files.length === 0) continue;
      const dir = this.variantDirPath(variant);
      if (dir && this.packageReady(dir)) out.set(variant.id, dir);
    }
    return out;
  }

  /** Where every one of a mix's options could put its bytes. */
  private mixSources(spec: MixSpec): MixSources {
    return {
      packageDir: this.weightsDir(),
      quantsDir: join(this.weightsDir(), ...spec.quants_dir.split("/")),
      tierDirs: this.mixTierDirs(),
    };
  }

  /**
   * Every component has at least one precision on disk, so some combination of
   * the five loads. This is this model's "downloaded": the parts are the unit —
   * a per-part install never finishes a whole-package precision, and judging it
   * by one made a fully downloaded model read as not installed.
   */
  async mixAvailable(): Promise<boolean> {
    const spec = this.spec.mix;
    if (!spec) return false;
    return allAvailable(spec, this.mixSources(spec));
  }

  /** Where a mix's non-component files (configs, tokenizer, fixed parts) come from. */
  private mixBaseDir(): string | null {
    const tiers = this.mixTierDirs();
    const picked = this.selected();
    if (picked) {
      const dir = this.variantDirPath(picked);
      if (dir && tiers.get(picked.id) === dir) return dir;
    }
    const root = this.weightsDir();
    if (this.packageReady(root)) return root;
    return tiers.values().next().value ?? null;
  }

  /** What the model page's mix dialog needs: every option and whether it is on disk. */
  async mixState(): Promise<{
    dir: string;
    active: boolean;
    components: {
      key: string;
      label: string;
      hint: string;
      choice: string | null;
      options: {
        id: string;
        label: string;
        size_bytes: number | null;
        available: boolean;
        active?: boolean;
        progress?: number | null;
        own?: boolean;
      }[];
    }[];
  } | null> {
    const spec = this.spec.mix;
    if (!spec) return null;
    const sources = this.mixSources(spec);
    const components = [];
    for (const component of spec.components) {
      const options = [];
      for (const option of component.options) {
        const resolved = await resolveComponent(sources, component, option.id);
        options.push({
          id: option.id,
          label: option.label,
          size_bytes: option.size_bytes,
          available: resolved !== null,
          // A file of its own — in the package root or a leftover quants
          // folder — as opposed to bytes borrowed from an installed precision.
          // Only the former can be deleted from the part's row.
          own:
            resolved !== null &&
            ![...sources.tierDirs.values()].some((dir) =>
              resolved.toLowerCase().startsWith(dir.toLowerCase()),
            ),
        });
      }
      components.push({
        key: component.key,
        label: component.label,
        hint: component.hint,
        choice: this.mixChoice[component.key] ?? null,
        options,
      });
    }
    return { dir: spec.dir, active: isComplete(spec, this.mixChoice), components };
  }

  /**
   * The directory to hand the loader for a mix: `<package>/mix`, assembled out
   * of hard links when it is not already complete. Null only when some
   * component has no bytes at all.
   *
   * `baseDir` supplies the files that are not per-component (configs,
   * tokenizer, the fixed parts). A per-part install never has a whole-package
   * precision finished — that is the normal case for this model — so an already
   * assembled `mix` is its own template: its configs are exactly what the
   * loader preflights, and re-linking the components on top of it is all that
   * is left to do. Requiring a complete precision here was what made a fully
   * downloaded model read as "not installed".
   */
  private async buildMix(): Promise<string | null> {
    const spec = this.spec.mix;
    const dir = this.mixDirPath();
    if (!spec || !dir) return null;
    const sources = this.mixSources(spec);
    const choice = await resolvedChoice(spec, sources, this.mixChoice);
    if (!choice) return null;
    const assembled = this.packageReady(dir);
    const baseDir = this.mixBaseDir() ?? (assembled ? dir : null);
    if (!baseDir) return null;
    const planned = await planMix(spec, sources, choice);
    if ("missing" in planned) return assembled ? dir : null;
    try {
      await buildMixDir({
        mixDir: dir,
        plan: planned.plan,
        baseDir,
        required: this.spec.weights_required,
      });
      return dir;
    } catch (exc) {
      log.error(`mix assembly failed for ${this.spec.id}: ${exc instanceof Error ? exc.message : String(exc)}`);
      return assembled ? dir : null;
    }
  }

  /** The on-disk patterns to match for one variant, or for every variant. */
  private variantGlobs(variantId: string | null): string[] {
    if (variantId !== null) {
      const variant = this.spec.variants.find((v) => v.id === variantId);
      if (!variant) return [];
      if (variant.files.length > 0) {
        const dir = this.variantDirPath(variant)!;
        const root = this.weightsDir();
        const prefix = dir === root ? "" : `${dir.slice(root.length + 1).replace(/\\/g, "/")}/`;
        return variant.files.map((f) => `${prefix}${this.onDisk(f.dst)}`);
      }
      return [this.onDisk(variant.glob)];
    }
    return this.allGlobs().map((glob) => this.onDisk(glob));
  }

  /** Which variants' files are on disk, for the model page's chips. */
  async variantStates(): Promise<
    { id: string; label: string; size_bytes: number | null; on_disk: boolean }[]
  > {
    if (this.spec.native_engine === "acemusic") {
      // Q8_0 is the recommended bundle and the row's default pick when none
      // is saved; the spec itself sorts variants smallest-to-largest.
      const displayOrder = ["q8_0", "q6_k", "q5_k_m", "bf16"];
      return acemusicWeightsInfo()
        .precisions.slice()
        .sort((a, b) => displayOrder.indexOf(a.id) - displayOrder.indexOf(b.id))
        .map((precision) => ({
          id: precision.id,
          label: precision.label,
          size_bytes: precision.bytes,
          on_disk: precision.installed,
        }));
    }
    if (!this.spec.variants.length) return [];
    const needsWalk = this.spec.variants.some((v) => v.files.length === 0);
    const files = needsWalk ? await walkFiles(this.weightsDir()) : [];
    return this.spec.variants.map((variant) => {
      if (variant.files.length > 0) {
        return {
          id: variant.id,
          label: variant.label,
          size_bytes: variant.size_bytes,
          on_disk: this.packageReady(this.variantDirPath(variant)!),
        };
      }
      const match = rglobMatcher([this.onDisk(variant.glob)]);
      return {
        id: variant.id,
        label: variant.label,
        size_bytes: variant.size_bytes,
        on_disk: files.some((rel) => match(rel)),
      };
    });
  }

  /**
   * Delete this model's weight files — every variant, or only the one named —
   * without touching the rest of a package folder another entry may share
   * (ACE-Step's turbo, base and XL all live under `ACE-Step1.5-GGUF`).
   */
  async removeWeightFiles(variantId: string | null = null): Promise<boolean> {
    if (this.spec.native_engine === "acemusic") {
      // The engine runs as its own child process and keeps every GGUF open.
      // Stopping it here is what lets Windows unlink the files; the next
      // render starts it again.
      await stopAcemusicEngineAndWait();
      if (variantId === null) {
        const removed = await removeAcemusicWeights();
        return removed.files.length > 0;
      }
      return removeAcemusicPrecision(variantId);
    }
    const root = this.weightsDir();
    const packages = this.spec.variants.filter((v) => v.files.length > 0);
    // A package precision is a set of files that all share the canonical names
    // its loader preflights, so it is deleted as a set — its own folder whole,
    // or, for the one that lives at the package root, exactly the files it
    // names. Deleting "the files matching a pattern" would either miss a
    // folder or take a sibling precision with it.
    if (packages.length > 0) {
      const chosen = variantId === null ? packages : packages.filter((v) => v.id === variantId);
      let removed = false;
      for (const variant of chosen) {
        const dir = this.variantDirPath(variant)!;
        if (dir !== root) {
          if (!existsSync(dir)) continue;
          await rm(dir, { recursive: true, force: true }).catch(() => {});
          removed = true;
          continue;
        }
        const targets = new Set(variant.files.map((f) => this.onDisk(f.dst)));
        for (const rel of await walkFiles(root)) {
          if (rel.endsWith(".part") || rel.endsWith(".part.meta")) continue;
          if (!targets.has(rel)) continue;
          await rm(join(root, ...rel.split("/")), { force: true }).catch(() => {});
          removed = true;
        }
      }
      // "Delete all" also has to take the parts downloaded on their own and the
      // assembled `mix` folder. Both sit at the package root under names no
      // precision folder lists, and `mix` holds a hard link of every part — so
      // deleting just the precision folders freed nothing at all (measured on
      // this machine: 38 GB still on disk after the dialog said it was gone).
      // A single-variant delete leaves them alone: they are shared by the mix.
      if (variantId === null && this.spec.mix) {
        const mix = this.spec.mix;
        const mixDir = this.mixDirPath();
        if (mixDir && existsSync(mixDir)) {
          await rm(mixDir, { recursive: true, force: true }).catch(() => {});
          removed = true;
        }
        for (const component of mix.components) {
          for (const option of component.options) {
            for (const stem of [
              join(root, ...option.file.split("/")),
              join(root, ...mix.quants_dir.split("/"), ...option.file.split("/")),
            ]) {
              for (const suffix of ["", ".part", ".part.meta"]) {
                if (!existsSync(`${stem}${suffix}`)) continue;
                await rm(`${stem}${suffix}`, { force: true }).catch(() => {});
                removed = true;
              }
            }
          }
        }
      }
      return removed;
    }
    const match = rglobMatcher(this.variantGlobs(variantId));
    let removed = false;
    for (const rel of await walkFiles(root)) {
      if (rel.endsWith(".part") || rel.endsWith(".part.meta")) continue;
      if (!match(rel)) continue;
      await rm(join(root, ...rel.split("/")), { force: true }).catch(() => {});
      removed = true;
    }
    return removed;
  }

  /**
   * Delete unfinished transfers of this model — all variants, or only the one
   * named.
   *
   * New download calls resume from a `.part`; the UI's "cancel" means the
   * user does not want that, so this is what turns a stopped transfer into
   * nothing on disk. Pause deliberately does not call it.
   */
  async removePartial(variantId: string | null = null): Promise<number> {
    if (this.spec.native_engine === "acemusic") {
      await removeAcemusicWeightPartials(variantId);
      return 0;
    }
    const root = this.weightsDir();
    let removed = 0;
    const packages = this.spec.variants.some((v) => v.files.length > 0);
    if (packages) {
      // A package precision's transfers live in its own folder, one `.part`
      // per file it names. Matching the names anywhere under the root would
      // take a sibling precision's transfer with it.
      const parts = [...this.packageParts(variantId)];
      // A per-part download (the mix dialog) lands at the package root under
      // the part's real name, which no precision folder names — so cancelling
      // one used to leave a `.part` the next download then resumed from, and
      // "cancel" looked exactly like "pause".
      const mix = this.spec.mix;
      if (mix) {
        for (const component of mix.components) {
          for (const option of component.options) {
            for (const stem of [
              join(root, ...option.file.split("/")),
              join(root, ...mix.quants_dir.split("/"), ...option.file.split("/")),
            ]) {
              for (const suffix of [".part", ".part.meta"]) {
                if (existsSync(`${stem}${suffix}`)) parts.push(`${stem}${suffix}`);
              }
            }
          }
        }
      }
      for (const part of parts) {
        await rm(part, { force: true }).catch(() => {});
        removed += 1;
      }
      return removed;
    }
    const match = rglobMatcher(this.variantGlobs(variantId));
    for (const rel of await walkFiles(root)) {
      if (!rel.endsWith(".part") && !rel.endsWith(".part.meta")) continue;
      if (!match(rel.replace(/\.part(?:\.meta)?$/, ""))) continue;
      await rm(join(root, ...rel.split("/")), { force: true }).catch(() => {});
      removed += 1;
    }
    return removed;
  }

  /**
   * Whether one variant has an unfinished transfer (a `.part`) on disk — a
   * pause the user means to resume, as opposed to a version that was only ever
   * chosen and never fetched.
   */
  async hasPartialFor(variantId: string): Promise<boolean> {
    if (this.spec.native_engine === "acemusic") {
      return hasAcemusicWeightPartial(variantId);
    }
    if (this.spec.weights_path || this.localDir) return false;
    const variant = this.spec.variants.find((v) => v.id === variantId);
    if (!variant) return false;
    if (variant.files.length > 0) return this.packageParts(variantId).length > 0;
    const root = this.weightsDir();
    if (!existsSync(root)) return false;
    const match = rglobMatcher(this.variantGlobs(variantId).map((glob) => `${glob}.part`));
    for (const rel of await walkFiles(root)) {
      if (rel.endsWith(".part") && match(rel)) return true;
    }
    return false;
  }

  /** Every `.part` a package precision could own, one per file it names. */
  private packageParts(variantId: string | null): string[] {
    const out: string[] = [];
    for (const variant of this.spec.variants) {
      if (variant.files.length === 0) continue;
      if (variantId !== null && variant.id !== variantId) continue;
      const dir = this.variantDirPath(variant);
      if (dir === null) continue;
      for (const file of variant.files) {
        const path = `${join(dir, ...this.onDisk(file.dst).split("/"))}.part`;
        if (existsSync(path)) out.push(path);
        if (existsSync(`${path}.meta`)) out.push(`${path}.meta`);
      }
    }
    return out;
  }

  /* --------------------------------------------------------- metadata */

  describe(): ModelInfo {
    const s = this.spec;
    return {
      id: s.id,
      name: s.name,
      vendor: s.vendor,
      description: s.description,
      use_cases: [...s.use_cases],
      license: s.license,
      hf_repo: s.hf_repo,
      gated: s.gated,
      family: s.family,
      params: paramsFor(s.family),
      task: s.task,
      convert_modes: s.convert_modes.map((mode) => ({ ...mode })),
      voice_ids: [...s.voice_ids],
      builtin_voice_groups: s.builtin_voice_groups.map((g) => ({
        base: g.base,
        emotions: [...g.emotions],
      })),
      builtin_voices: [...s.builtin_voices],
      stem_names: s.task === "sep" ? stemsForFamily(s.family) : [],
      requires_voice_reference: s.requires_voice_reference,
      reference_text_required: s.reference_text_required,
      sings_from_score: s.sings_from_score,
      category: s.category,
      max_duration_s: s.max_duration_s,
      sample_rate: s.sample_rate,
      channels: s.channels,
      supports: {
        ...s.supports,
        streaming: s.task === "tts" && knownStreamingFamilies().has(s.family),
      },
      defaults: { ...s.defaults },
      max_cfg: s.max_cfg,
      vram_estimate_mb: s.vram_estimate_mb,
      extras: [EXTRA],
      provider: "local",
      metered: false,
      downloadable: true,
      status: "not_installed",
      installed_deps: false,
      auto_installable: this.autoInstallable,
      manual_install_reason: this.manualInstallReason,
      variants: this.spec.variants.length
        ? this.spec.variants.map((variant) => ({
            id: variant.id,
            label: variant.label,
            size_bytes: variant.size_bytes,
            on_disk: false,
            selected: variant.id === this.selectedVariant,
            // Nothing has been scanned here; `status()` settles this.
            in_use: false,
          }))
        : undefined,
      engines: this.engineChoices(),
      mix: s.mix
        ? {
            dir: s.mix.dir,
            active: isComplete(s.mix, this.mixChoice),
            // Settled by `status()`: whether the parts are on disk needs a scan.
            ready: false,
            components: s.mix.components.map((component) => ({
              key: component.key,
              label: component.label,
              hint: component.hint,
              choice: this.mixChoice[component.key] ?? null,
              options: component.options.map((option) => ({
                id: option.id,
                label: option.label,
                size_bytes: option.size_bytes,
              })),
            })),
          }
        : undefined,
      native_only: this.spec.native_only,
      // ACE Music is no longer a download-only row: the adapter below runs it.
      native_package: this.spec.native_engine === "yue2" ? nativePackageInfo() : undefined,
      auto_duration: this.spec.auto_duration,
      instrumental_default_s: this.spec.instrumental_default_s,
      preferred: this.spec.preferred,
    };
  }

  /**
   * The engines this entry offers, engine order = picker order.
   *
   * Only a family with a dedicated engine gets a list; everything else leaves
   * it undefined and the composer shows no engine control. The dedicated
   * engine leads, and is the default when it is installed — "use the model's
   * own engine unless it is not there" is the rule the native path exists for.
   *
   * `weightsDownloaded` is the audio.cpp package's state, which `describe()`
   * cannot know: since the native engine carries its own weights, audio.cpp
   * may have nothing here at all, and offering it as ready is how picking
   * "audio.cpp" turned into a "no weights" failure on submit.
   */
  private engineChoices(weightsDownloaded?: boolean): ModelInfo["engines"] {
    if (this.spec.native_engine === "acemusic") {
      const native = acemusicNativeState();
      return [
        {
          id: "acemusic",
          available: native.available,
          reason: native.reason,
          default: true,
        },
      ];
    }
    if (this.spec.native_engine !== "yue2") return undefined;
    const native = nativeEngineState();
    const audioReady = weightsDownloaded !== false;
    // A native-only entry has no audio.cpp package, so there is nothing to
    // offer: one engine, and the picker says whether it can run.
    if (this.spec.native_only) {
      return [
        {
          id: "yue2cpp",
          available: native.available,
          reason: native.reason,
          default: true,
        },
      ];
    }
    return [
      {
        id: "yue2cpp",
        available: native.available,
        reason: native.reason,
        default: native.available,
      },
      {
        id: "audiocpp",
        available: audioReady,
        reason: audioReady ? null : "audio.cpp 使用的权重包还没下载",
        default: !native.available,
      },
    ];
  }

  async depsInstalled(): Promise<boolean> {
    // ACE Music's weights are fetched by this adapter itself; there is no
    // audio.cpp binary involved in owning or removing them.
    if (this.spec.native_engine === "acemusic") return true;
    return (await findBinary()) !== null;
  }

  async requireDeps(): Promise<void> {
    if (this.spec.native_engine === "acemusic") return;
    if ((await findBinary()) !== null) return;
    throw new ModelError(
      `${this.spec.name} runs on the audio.cpp binary, which isn't on ` +
        `this machine yet.\n\n` +
        `Download a prebuilt audiocpp_cli from ` +
        `https://github.com/0xShug0/audio.cpp/releases (Windows CUDA/CPU packages, ` +
        `or \`brew install audio-cpp\` on macOS), then point Audream at it:\n` +
        `    ${BIN_ENV}=/path/to/audiocpp_cli` +
        (process.platform === "win32" ? ".exe" : ""),
    );
  }

  /**
   * The status the UI card shows: error beats loaded beats installed, and
   * "weights on disk but no runtime" is called out separately from
   * "not installed" because the remedies are unrelated — installing the
   * runtime is not downloading a model.
   */
  async status(): Promise<ModelInfo> {
    await refreshStreamingFamilies();
    const info = this.describe();
    info.installed_deps = await this.depsInstalled();
    const downloaded = await this.isDownloaded();
    /**
     * The dedicated engine carries its own weights, so this entry is usable
     * with no audio.cpp package on disk at all. Reporting "not installed" for
     * that machine was what made the score engine look pointless: you could
     * install 7.2 GB of yue2.cpp weights and the composer still refused to
     * submit. "Installed" here means "this model can run", which is the
     * question the composer and the row are both asking.
     */
    const nativeReady =
      this.spec.native_engine === "yue2" && nativeEngineState().available === true;
    // ACE Music can run once both the engine binary and a complete precision
    // bundle are on disk. A weights package with no engine is not usable yet,
    // and the engine picker says why.
    const aceReady =
      this.spec.native_engine === "acemusic" && acemusicNativeState().available === true;
    // Weights are on disk but the dedicated engine binary is not: distinct
    // from "nothing downloaded", because the remedy is the Engine models tab,
    // not another multi-gigabyte weight download.
    const aceNeedsEngine =
      this.spec.native_engine === "acemusic" && downloaded && !aceReady;
    /**
     * A package model's unit is the part, not the precision: all five parts
     * having bytes is "downloaded" even when no whole-package precision is
     * complete, which is the normal state after downloading parts one by one.
     */
    const mixReady = this.spec.mix ? await this.mixAvailable() : false;
    if (info.mix) info.mix.ready = mixReady;
    if (this.spec.native_engine === "yue2") info.engines = this.engineChoices(downloaded);
    // A native-only entry does not run on audio.cpp at all, so this package's
    // presence is not "installed" — it is leftovers from before, kept only so
    // the user can delete them and get the space back.
    const usesAudioWeights = downloaded && !this.spec.native_only;
    info.native_only = this.spec.native_only;
    info.audio_weights_on_disk =
      downloaded && this.spec.native_only && this.spec.native_engine !== "acemusic";
    if (this.localDir && !this.spec.native_only) {
      // A connected outside folder: report where it is, and say plainly when
      // it stopped being usable (moved, unmounted, emptied) instead of showing
      // the download button — nothing can be downloaded for it.
      info.local_dir = this.localDir;
      if (!downloaded) {
        info.local_error =
          `这个模型连接的是外面的位置（${this.localDir}），现在在那里找不到需要的权重文件。` +
          `去 设置 → 存储位置 → 本地模型 点「重连」查一下：目录可能被移动、改名，或者那块盘没挂上。`;
      }
    }
    if (this.error) {
      info.status = "error";
      info.error = this.error;
    } else if (this.loaded) {
      info.status = "loaded";
    } else if (nativeReady) {
      // The native engine has both its binary and its weights: this model can
      // run, whatever the audio.cpp package looks like.
      info.status = "installed";
    } else if (aceReady) {
      info.status = "installed";
    } else if (aceNeedsEngine) {
      info.status = "needs_runtime";
      info.extras = ["acemusic.cpp"];
      info.auto_installable = false;
      info.manual_install_reason =
        "ACE Music's weights are installed, but acemusic.cpp is not. " +
        "Install it in Settings → Models & Engines → Engine models, then come back.";
    } else if (usesAudioWeights && info.installed_deps) {
      info.status = "installed";
    } else if (mixReady && info.installed_deps) {
      // Every part is here and the runtime is too: it runs the assembled mix.
      info.status = "installed";
    } else if (usesAudioWeights) {
      info.status = "needs_runtime";
    } else if (mixReady) {
      info.status = "needs_runtime";
    } else if (!this.spec.native_only && (await this.hasPartialWeights())) {
      info.status = "incomplete";
    } else {
      info.status = "not_installed";
    }
    if (info.variants?.length) {
      const states = await this.variantStates();
      const inUse = this.inUseVariant(states);
      info.variants = states.map((state) => ({
        ...state,
        selected: state.id === this.selectedVariant,
        in_use: state.id === inUse,
      }));
    }
    return info;
  }

  /**
   * Whether this entry's own weights are partly on disk while `weightsFile()`
   * still finds nothing to run. Only this entry's files count: several
   * catalog entries can share one package folder (ACE-Step Turbo and Base
   * both live in ACE-Step1.5-GGUF), so "the folder is not empty" would mark
   * Base incomplete the moment Turbo is installed.
   *
   * - A directory package with some, but not all, of its required files.
   * - A file package with a leftover `.part` of a file matching its glob,
   *   which a transfer that was killed rather than failed leaves behind.
   */
  private async hasPartialWeights(): Promise<boolean> {
    if (this.spec.weights_path) return false;
    const root = this.weightsDir();
    if (!existsSync(root)) return false;
    if (this.spec.weights_layout === "directory") {
      const required = this.spec.weights_required
        .map((rel) => this.onDisk(rel))
        .filter((rel): rel is string => Boolean(rel));
      const present = required.filter((rel) => existsSync(join(root, ...rel.split("/"))));
      return present.length > 0 && present.length < required.length;
    }
    const match = rglobMatcher(this.allGlobs().map((g) => this.onDisk(g)));
    for (const rel of await walkFiles(root)) {
      if (rel.endsWith(".part") && match(rel.slice(0, -".part".length))) return true;
    }
    return false;
  }

  /* ---------------------------------------------------------- weights */

  /**
   * The package's folder on disk.
   *
   * audio.cpp's own layout — `<root>/<target_directory>` — so that a models
   * root shared with a standalone audio.cpp is genuinely shared. Falls back to
   * the model id for a bring-your-own entry, which names no upstream package
   * and therefore has a folder to itself.
   */
  weightsDir(): string {
    // A connected outside folder wins outright: it is where the user's files
    // actually are, and the packages root has nothing to do with them.
    if (this.localDir) return this.localDir;
    const target = this.spec.audiocpp_target_dir;
    return target ? join(this.audiocppRoot, ...target.split("/")) : join(this.audiocppRoot, this.spec.id);
  }

  /**
   * A repo-relative path as it lands inside `weightsDir()`.
   *
   * audio.cpp drops the package's `strip_prefix` on install, so the prefix
   * that appears in `weights_glob` (which is written against the repo) is not
   * part of the on-disk path. Without this the globs would look for
   * `Chatterbox-GGUF/Chatterbox-GGUF/…`.
   */
  private onDisk(repoPath: string): string {
    const prefix = this.spec.audiocpp_strip_prefix;
    if (!prefix) return repoPath;
    if (repoPath === prefix) return "";
    return repoPath.startsWith(`${prefix}/`) ? repoPath.slice(prefix.length + 1) : repoPath;
  }

  /**
   * What this model should hand to --model, if it's on disk.
   *
   * For a "file" model that's the largest matching GGUF: a repo ships several
   * quantisations of one model, and we take quality first, since VRAM is what
   * this path already saves.
   *
   * For a "directory" model it's the weights directory itself, and "largest
   * match" would be actively wrong — the matches are *different components*
   * (encoder, transformer, vocoder…), not sizes of one thing, so picking one
   * silently drops the rest. Readiness is `weights_required` being present
   * instead, which is the binary's own preflight list.
   */
  async weightsFile(): Promise<string | null> {
    // A bring-your-own model's weights are wherever the user put them, and
    // "is it there" is the whole readiness check — no glob, no largest-match:
    // they named one exact path.
    if (this.spec.weights_path) {
      const path = this.spec.weights_path;
      const kind = this.spec.weights_layout === "directory" ? "isDirectory" : "isFile";
      try {
        return (await stat(path))[kind]() ? path : null;
      } catch {
        return null;
      }
    }
    // A connected outside *file* — one GGUF the user already had, from another
    // app's models folder — is the whole answer: there is no folder to walk and
    // no name to match, because the user pointed at the bytes.
    if (this.localDir) {
      try {
        if ((await stat(this.localDir)).isFile()) return this.localDir;
      } catch {
        // Gone: fall through, so the walk below reports "not downloaded".
      }
    }
    const root = this.weightsDir();
    if (this.spec.weights_layout === "directory") {
      // A package precision lives in its own folder, complete on its own: the
      // loader looks for fixed component names inside whatever `--model` it is
      // handed, so the choice of precision *is* the choice of directory.
      //
      // A per-component mix outranks the precision: `mix` is itself a directory
      // with the canonical names, assembled from whichever quantisation each
      // part has on disk, so the loader needs no special case for it. This is
      // also the answer when no whole precision is complete: the parts are the
      // unit, and all five having bytes is what "downloaded" means here.
      if (this.spec.mix) {
        const mixed = await this.buildMix();
        if (mixed !== null) return mixed;
      }
      const picked = this.selected();
      const pickedDir = picked ? this.variantDirPath(picked) : null;
      if (pickedDir !== null && pickedDir !== root && this.packageReady(pickedDir)) {
        return pickedDir;
      }
      if (this.spec.variants.some((v) => v.files.length > 0)) {
        // The default precision lives at the package root. If it is gone — the
        // user deleted it, or never downloaded it because they started with
        // another one — a complete precision elsewhere is still a runnable
        // model, and hiding it would read as "nothing is installed" with 13 GB
        // sitting on the disk.
        if (!this.packageReady(root)) {
          const ready = this.spec.variants
            .filter(
              (v) => v.files.length > 0 && this.variantDirPath(v) !== root && this.packageReady(this.variantDirPath(v)!),
            )
            .sort((a, b) => (b.size_bytes ?? 0) - (a.size_bytes ?? 0));
          return ready.length > 0 ? this.variantDirPath(ready[0]!) : null;
        }
      } else {
        for (const rel of this.spec.weights_required) {
          const disk = this.onDisk(rel);
          if (disk && !existsSync(join(root, ...disk.split("/")))) return null;
        }
      }
      // `weights_root` pointed at the subdirectory the prefix created back
      // when we preserved repo paths. Stripping the prefix *is* that step now,
      // so the package root and the weights directory are the same folder —
      // except for a bring-your-own entry, which has no prefix to strip.
      return this.spec.audiocpp_target_dir === null && this.spec.weights_root
        ? join(root, ...this.spec.weights_root.split("/"))
        : root;
    }
    const files = await walkFiles(root);
    // A picked variant wins over "largest": the point of choosing Q8 is to
    // run Q8, not to have F16 found beside it and loaded instead.
    const selected = this.selected();
    if (selected?.glob) {
      const want = rglobMatcher([this.onDisk(selected.glob)]);
      const hit = files.find((rel) => want(rel));
      if (hit) return join(root, ...hit.split("/"));
    }
    const matches: { path: string; size: number }[] = [];
    const match = rglobMatcher(this.allGlobs().map((g) => this.onDisk(g)));
    for (const rel of files) {
      if (!match(rel)) continue;
      const path = join(root, ...rel.split("/"));
      matches.push({ path, size: (await stat(path)).size });
    }
    matches.sort((a, b) => b.size - a.size);
    return matches.length ? matches[0]!.path : null;
  }

  async isDownloaded(): Promise<boolean> {
    if (this.spec.native_engine === "acemusic") {
      return acemusicWeightsInfo().precisions.some((precision) => precision.installed);
    }
    return (await this.weightsFile()) !== null;
  }

  async download(progress?: ProgressFn, signal?: AbortSignal, variantId?: string | null): Promise<void> {
    if (this.spec.native_engine === "acemusic") {
      if (
        variantId !== undefined &&
        variantId !== null &&
        !this.spec.variants.some((variant) => variant.id === variantId)
      ) {
        throw new ModelError(
          `${this.spec.name} has no precision '${variantId}'. Known: ` +
            this.spec.variants.map((variant) => variant.id).join(", "),
        );
      }
      await downloadAcemusicWeights({
        preference: this.downloadSource,
        precision: variantId ?? this.selectedVariant ?? null,
        progress,
        signal,
      });
      return;
    }
    // A native-only entry has no audio.cpp package to fetch: its weights are
    // the dedicated engine's own, installed from the model row.
    if (this.spec.native_only) {
      throw new ModelError(
        `${this.spec.name} 只跑 yue2.cpp，没有 audio.cpp 的权重包。` +
          `权重在音乐模型列表里那一行的「yue2.cpp 权重 · 下载」里下（可选精度）。`,
      );
    }
    // A connected outside folder is not ours to fill: the user either has the
    // files there or doesn't. Saying which is more use than a download that
    // cannot happen.
    if (this.localDir) {
      throw new ModelError(
        `这个模型连接的是外面的位置（${this.localDir}），不用下载。` +
          `如果目录里的文件不对，去 设置 → 存储位置 → 本地模型 点「重连」，` +
          `或者「断开」之后改成 Audream 自己下载。`,
      );
    }
    // Nothing to fetch for a local model — either the path the user gave is
    // there or it isn't, and saying which is more use than a download that
    // can't happen. Deliberately not a silent success: the UI's Download
    // button ends up here, and it has to mean something.
    if (this.spec.weights_path) {
      if ((await this.weightsFile()) === null) {
        const kind = this.spec.weights_layout === "directory" ? "directory" : "file";
        throw new ModelError(
          `${this.spec.name} points at local weights that aren't there: ` +
            `${this.spec.weights_path} is not a ${kind}. Fix 'weights_path' for ` +
            `'${this.spec.id}' in ${userCatalogPath()}.`,
        );
      }
      progress?.(1.0, "Using local weights");
      return;
    }

    // Which quantisation. `undefined` means "the selected one, else the
    // entry's default"; an explicit id is what the UI's chip sent.
    const variant =
      variantId === undefined
        ? this.selected()
        : this.spec.variants.find((v) => v.id === variantId) ?? null;
    if (variantId !== undefined && variantId !== null && this.spec.variants.length && !variant) {
      throw new ModelError(
        `${this.spec.name} has no variant '${variantId}'. Known: ` +
          this.spec.variants.map((v) => v.id).join(", "),
      );
    }
    const globs = variant
      ? variant.files.length > 0
        ? variant.files.map((f) => f.src)
        : [variant.glob]
      : this.spec.weights_glob;

    // Where this download will come from, after the hub preference and the
    // entry's mirror registration are resolved. Everything below — the
    // package-manager shortcut, the URLs, the messages — follows this.
    const location = this.weightsLocation();

    // Preferred path: let audio.cpp install its own package. It already knows
    // this package from `model_specs`, it writes the manifest that makes the
    // result recognisable to any other audio.cpp, and it is the reason a
    // shared models root stays consistent between the two installs. Returns
    // false when this build has no package manager, which is not an error —
    // just a cue to fetch the files ourselves, below.
    //
    // Only for the plain Hugging Face case, and only for the default file: the
    // runtime's installer fetches the package's own quantisation from Hugging
    // Face, so it can neither honour a ModelScope repo or hf-mirror host nor
    // fetch an F16/ORIG variant the user picked.
    const pkg = this.spec.audiocpp_package_id;
    const plainHf =
      location.source === "hf" &&
      location.host === HF_HOST &&
      location.repo === this.spec.hf_repo &&
      location.source === this.spec.weights_source;
    if (this.installer && pkg && plainHf && !variant) {
      progress?.(0.02, `Asking audio.cpp for ${pkg}`);
      const handled = await this.installer.installPackage(
        pkg,
        this.audiocppRoot,
        backend(),
        progress,
        signal,
      );
      if (handled) {
        progress?.(1.0, "Download complete");
        return;
      }
    }

    progress?.(
      0.02,
      `Fetching ${variant ? `${variant.label} ` : ""}${globs.join(", ")} from ${location.repo}`,
    );
    try {
      await this.fetchWeights(progress, globs, variant);
    } catch (exc) {
      if (exc instanceof ModelError || exc instanceof CancelledJob) throw exc;
      // A failure this side of the HTTP status (a stall, a cut-off transfer, no
      // room on the disk) already says what happened. `explainHfError` reads
      // status codes out of the text, and a byte count can contain "404".
      if (exc instanceof DownloadError && exc.status === null) throw new ModelError(exc.message);
      throw new ModelError(explainHfError(exc, this.spec, location));
    }

    // Readiness for *this variant*: the fallback in `weightsFile()` would
    // otherwise find a different quant already installed and call it done.
    const packageDir = variant ? this.variantDirPath(variant) : null;
    let found: boolean;
    if (packageDir !== null) {
      found = this.packageReady(packageDir);
    } else {
      const match = variant
        ? rglobMatcher([this.onDisk(variant.glob)])
        : rglobMatcher(this.allGlobs().map((g) => this.onDisk(g)));
      found = (await walkFiles(this.weightsDir())).some((rel) => match(rel));
    }
    if (!found) {
      if (this.spec.weights_layout === "directory") {
        const root = packageDir ?? this.weightsDir();
        const missing = this.spec.weights_required.filter(
          (rel) => !existsSync(join(root, ...this.onDisk(rel).split("/"))),
        );
        throw new ModelError(
          `${this.spec.name}'s download is incomplete — ${location.repo} did not ` +
            `supply: ${missing.join(", ")}. This model loads a package rather than a ` +
            `single GGUF; check ${repoPageUrl(location)} for the current layout.`,
        );
      }
      throw new ModelError(
        `${location.repo} has no file matching '${globs.join(", ")}'. ` +
          `The GGUF conversion for ${this.spec.name} may not be published yet — check ` +
          `${repoPageUrl(location)} for the current filenames.`,
      );
    }
    progress?.(1.0, "Download complete");
  }

  /**
   * The hub this model downloads from, given the current preference.
   *
   * Also the answer `audiocppCatalog()` shows per row, so the UI's source badge
   * and the bytes that arrive come from one function.
   */
  weightsLocation(): WeightsLocation {
    return resolveWeightsLocation(this.spec, this.downloadSource);
  }

  /**
   * Pull just the files matching `weights_glob`.
   *
   * The GGUF repos are shared across every family audio.cpp supports; without
   * the pattern filter we'd pull tens of GB to run one model.
   */
  private async fetchWeights(
    progress?: ProgressFn,
    globs?: string[],
    variant?: ModelVariant | null,
  ): Promise<void> {
    const location = this.weightsLocation();
    const repoFiles = await listRepoWeights(location, this.hfToken);
    // The caller's patterns are the variant (= selected or picked) file; a
    // mirror's own override, when it has one, wins over the entry's default.
    const match = rglobMatcher(globs ?? location.glob ?? this.spec.weights_glob);

    // A package precision lands in its own folder, under the canonical names
    // its loader preflights — the repo publishes `language_model_q8_0.gguf`,
    // the binary only ever opens `language_model_q4_0.gguf`.
    const root = this.weightsDir();
    const variantDir = variant ? this.variantDirPath(variant) : null;
    const destRoot = variantDir ?? root;
    const renameOf = (src: string): string => {
      const hit = variant?.files.find((f) => f.src === src);
      return hit ? hit.dst : this.onDisk(src);
    };
    if (destRoot !== root) await mkdir(destRoot, { recursive: true }).catch(() => {});
    const listed: { path: string; dest: string; size: number; sha256: string | null }[] = [];
    for (const file of repoFiles) {
      if (match(file.path)) {
        listed.push({
          path: file.path,
          // Strip the package prefix on the way in, exactly as audio.cpp's own
          // installer does, so a package fetched by this fallback path is
          // indistinguishable on disk from one the runtime installed.
          dest: join(destRoot, ...renameOf(file.path).split("/")),
          size: file.size,
          // An LFS object id is the SHA-256 of the file's contents.
          sha256: file.sha256,
        });
      }
    }
    if (listed.length === 0) return; // download() reports the empty-match case

    // A repair fetches what is missing. A file already in place at the listed
    // size got there by the rename that follows a completed, checked transfer.
    const wanted: typeof listed = [];
    for (const file of listed) {
      const onDisk = await stat(file.dest).then((s) => s.size, () => -1);
      if (!(file.size > 0 && onDisk === file.size)) wanted.push(file);
    }
    if (wanted.length === 0) return;

    // One check for the whole package before the first byte, so a model of
    // five files does not fill the disk on the fourth.
    const partial = await Promise.all(
      wanted.map((f) => stat(`${f.dest}.part`).then((s) => Math.min(s.size, f.size), () => 0)),
    );
    const totalBytes = wanted.reduce((sum, f) => sum + f.size, 0);
    const sized = wanted.every((f) => f.size > 0);
    await assertDiskSpace({
      path: destRoot,
      neededBytes: totalBytes,
      alreadyBytes: partial.reduce((sum, n) => sum + n, 0),
      headroomBytes: MODEL_HEADROOM_BYTES,
    });

    const rate = new TransferRate();
    let before = 0;
    for (const [index, { path, dest, size, sha256 }] of wanted.entries()) {
      const url = weightsUrl(location, path);
      // Held inside 5%-95% so the bar never claims completion before the
      // file is finalised on disk.
      let fraction = 0.05 + (0.9 * index) / wanted.length;
      // Streamed to `<dest>.part` and renamed into place — a multi-gigabyte
      // GGUF never sits in memory, and `weightsFile()` never finds half of
      // one. The size the repo listing gave is the size it has to be, and the
      // LFS digest is what it has to hash to. A `.part` from an interrupted
      // attempt is continued rather than fetched again (see download.ts).
      await downloadToFile(url, dest, {
        headers: this.hfToken ? { Authorization: `Bearer ${this.hfToken}` } : {},
        expectedBytes: size,
        expectedSha256: sha256,
        // Zero here: the package as a whole was checked with headroom above,
        // and a per-file margin would refuse the last small file of a package
        // that fits.
        headroomBytes: 0,
        onProgress: (done, total) => {
          if (!progress || !total) return;
          // Weighted by bytes when every size is known, so a 4 GB transformer
          // and a 2 MB config do not each move the bar the same distance.
          fraction =
            0.05 +
            0.9 *
              (sized
                ? Math.min(1, (before + done) / totalBytes)
                : (index + Math.min(1, done / total)) / wanted.length);
          const line = sized ? rate.line(before + done, totalBytes) : rate.line(done, total);
          progress(fraction, `Downloading — ${line}`);
        },
        // Reported through the same callback, which is also what notices a
        // cancelled job while the download is waiting to try again.
        onRetry: (notice) => progress?.(fraction, retryLine(notice)),
        // A job paused from the model page keeps its `.part`; cancelling does
        // not. `handle.paused` is the distinction the jobs layer records.
        keepPartialOnAbort: () => Boolean(progress?.handle?.paused),
      });
      before += size;
    }
  }

  /* -------------------------------------------------------- lifecycle */

  /**
   * Resolve the weights and, where the runtime can, make them resident.
   *
   * This used to be bookkeeping — it resolved a path and called that "loaded",
   * because every generation was its own process. Now it really can put a
   * model in VRAM, which is what stops the next generation paying ~8.5s of
   * startup and load. When the runtime has no management endpoints, the old
   * meaning still applies and inference falls back to the CLI.
   */
  async load(progress?: ProgressFn): Promise<void> {
    if (this.loaded) return;
    await this.requireDeps();
    const weights = await this.weightsFile();
    if (weights === null) {
      throw new ModelError(`${this.spec.name}'s weights are not downloaded yet.`);
    }
    progress?.(0.3, "Checking audio.cpp");

    if (this.installer?.loadModel) {
      progress?.(0.5, `Loading ${this.spec.name}`);
      await this.makeResident(weights);
    }

    this.model = weights;
    progress?.(1.0, "Ready");
  }

  /** Load `weights` into the runtime; leaves `residentId` null if it can't. */
  private async makeResident(weights: string): Promise<void> {
    this.residentId = null;
    if (!this.installer?.loadModel) return;
    try {
      const resident = await this.installer.loadModel(
        {
          id: this.spec.id,
          path: weights,
          family: this.spec.family,
          task: this.cliTask,
        },
        this.audiocppRoot,
        backend(),
      );
      if (resident) this.residentId = this.spec.id;
    } catch (exc) {
      // A model that will not load into the server is not necessarily a
      // model that will not run: the CLI path allocates differently and may
      // still manage it. Fall back rather than fail the load outright.
      process.stderr.write(
        `${this.spec.id}: audio.cpp could not hold it resident, using the CLI — ${String(exc)}
`,
      );
    }
  }

  async unload(): Promise<void> {
    const resident = this.residentId;
    const streamResident = this.streamResidentId;
    this.residentId = null;
    this.streamResidentId = null;
    this.model = null;
    if (resident && this.installer?.unloadModel) {
      await this.installer.unloadModel(resident, this.audiocppRoot, backend());
    }
    if (streamResident && this.installer?.unloadModel) {
      await this.installer.unloadModel(streamResident, this.audiocppRoot, backend());
    }
  }

  /** audio.cpp's task name for this model — the gen path hardcodes "gen". */
  private get cliTask(): string {
    return this.spec.task === "gen" ? "gen" : (this.spec.cli_task ?? this.spec.task);
  }

  /**
   * Run one request against the resident model, or null to use the CLI.
   *
   * The body mirrors the CLI flags with dashes turned to underscores, which is
   * what the task API accepts; unknown keys are ignored by the runtime, so a
   * field a family does not use costs nothing.
   */
  private async serverRun(
    body: Record<string, unknown>,
    progress?: ProgressFn,
  ): Promise<TaskResult | null> {
    if (!this.residentId || !this.installer?.runTask || this.model === null) return null;
    const installer = this.installer;
    const runTask = installer.runTask!.bind(installer);

    // The server process this model was loaded into can be gone by now —
    // cancelled, idle-stopped, or replaced because the models folder changed —
    // and a fresh one knows nothing of it. Load again rather than send a
    // request that can only come back "unknown model id".
    if (installer.isResident && !installer.isResident(this.residentId)) {
      progress?.(0.02, `Reloading ${this.spec.name}`);
      await this.makeResident(this.model);
      if (!this.residentId) return null;
    }

    const run = () =>
      runTask(
        { ...body, model: this.residentId, family: this.spec.family },
        this.audiocppRoot,
        backend(),
        progress,
      );

    progress?.(0.05, `Running ${this.spec.name}`);
    let result: TaskResult | null;
    try {
      result = await run();
    } catch (exc) {
      // One retry, only for a model the runtime has lost: the process died
      // under the request (a settings change restarted it), or a server we did
      // not start fresh answers that it never heard of this id. A cancel kills
      // the process too, but that is the user's answer, not a fault.
      if (exc instanceof CancelledJob) throw exc;
      const lost =
        /unknown model id/i.test(String(exc)) ||
        (installer.isResident !== undefined && !installer.isResident(this.residentId));
      if (!lost) throw exc;
      process.stderr.write(`${this.spec.id}: audio.cpp lost the model, reloading — ${String(exc)}
`);
      await this.makeResident(this.model);
      if (!this.residentId) return null;
      result = await run();
    }
    if (result === null) return null;
    progress?.(0.97, "Decoding");
    return result;
  }

  /* --------------------------------------------------------- inference */

  /**
   * The key, tempo and metre a prompt states, as request options.
   *
   * audio.cpp's loaders take these as separate fields (`keyscale`, `bpm`,
   * `timesignature`), so a prompt that says "A minor, 80 BPM" otherwise reaches
   * the sampler as prose and nothing else. Measured on ACE-Step with the same
   * four-bar phrase: with the key only in the text, 79% of the take's pitch
   * energy sat in F# major's classes; with `keyscale` set, 94% stayed in A
   * minor. The composer has parsed this out of the prompt since it was written
   * — which is exactly why the app locked the key and every other entry point
   * (HTTP, MCP, an external endpoint) did not, until this moved here too.
   *
   * Only for a family that advertises the field: MiniMax and Stable Audio have
   * no key or tempo input at all, and sending one buys nothing. A value the
   * caller passed explicitly always wins — see the merge in `command()`.
   */
  private promptStyleOptions(prompt: string): Record<string, string> {
    const offered = new Set(paramsFor(this.spec.family).map((p) => p.name));
    const out: Record<string, string> = {};
    if (offered.has("keyscale")) {
      const key = keyFromPrompt(prompt);
      if (key) out["keyscale"] = key;
    }
    if (offered.has("bpm")) {
      const bpm = bpmFromPrompt(prompt);
      if (bpm !== null) out["bpm"] = String(bpm);
    }
    if (offered.has("timesignature")) {
      const meter = meterFromPrompt(prompt);
      if (meter) out["timesignature"] = meter;
    }
    return out;
  }

  /**
   * `command()`'s argument list as a task-API body.
   *
   * Kept deliberately parallel to `command()` below, flag for flag, because
   * the two have to mean the same thing: whichever path a request takes, the
   * audio must come out the same. Read them side by side when changing either.
   */
  private genBody(
    prompt: string,
    durationS: number,
    options: {
      negativePrompt?: string | null;
      seed?: number | null;
      steps?: number | null;
      cfg?: number | null;
      lyrics?: string | null;
      trackName?: string | null;
      edit?: EditSpec | null;
      /** Leave the length out and let the family plan one. */
      autoDuration?: boolean;
      /** Extra request options from the caller (the workbench's own knobs,
       *  e.g. ACE-Step's `shift`). Merged over the entry's own. */
      requestOptions?: Record<string, string> | null;
    },
  ): Record<string, unknown> {
    const s = this.spec;
    const edit = options.edit ?? null;
    const route = edit ? s.edit_routes[edit.kind] : null;
    if (edit && !route) throw new ModelError(`${s.name} cannot ${edit.kind} an existing sound.`);

    const requestOptions: Record<string, string> = {};
    for (const [key, value] of Object.entries(s.request_options)) {
      if (key !== "negative_prompt") requestOptions[key] = value;
    }
    const negKey = s.request_options["negative_prompt"];
    if (options.negativePrompt && negKey) requestOptions[negKey] = options.negativePrompt;
    // Same second spelling as `command()`: a family that reads its prompt from
    // a named option (YuE2's `style`) gets it whichever path the request takes.
    if (s.prompt_option) requestOptions[s.prompt_option] = prompt;
    // What the prompt itself states, for a family that takes it as fields — see
    // `promptStyleOptions`. Below the caller's own knobs, so an explicit value
    // still wins.
    for (const [key, value] of Object.entries(this.promptStyleOptions(prompt))) {
      if (requestOptions[key] === undefined) requestOptions[key] = value;
    }
    // Caller's knobs last, so an explicit value beats the entry's default.
    for (const [key, value] of Object.entries(options.requestOptions ?? {})) {
      if (value === null || value === undefined || value === "") continue;
      requestOptions[key] = String(value);
    }

    const body: Record<string, unknown> = { task: "gen", text: prompt };
    if (s.supports.steps !== false) {
      const stepCount = Math.trunc(options.steps || s.defaults["steps"]!);
      // A family that names its own step option would ignore the generic
      // field (Moss SoundEffect reads `num_steps`), so send it where it reads.
      if (s.steps_option) requestOptions[s.steps_option] = String(stepCount);
      else body["num_inference_steps"] = stepCount;
    }
    if (s.supports.cfg !== false) {
      const guidance = options.cfg ?? s.defaults["cfg"]!;
      if (s.cfg_option) requestOptions[s.cfg_option] = String(guidance);
      else body["guidance_scale"] = guidance;
    }
    // A cover keeps the source's length, so a target duration would mislead —
    // but the length still has to be *sent*, or the render comes back shorter
    // than the source (see the long note in `command()`).
    //
    // With auto length on a family that plans it, no field is sent at all:
    // ACE-Step's `duration_sec` documents "non-positive lets the planner
    // choose" and defaults to -1, so an absent field is exactly that request.
    const plansItsOwn = Boolean(options.autoDuration) && s.auto_duration === "engine" && !edit;
    if (!plansItsOwn) {
      const coverDurationS = edit?.kind === "cover" ? edit.sourceDurationS : null;
      const length = Math.min(coverDurationS ?? durationS, s.max_duration_s);
      if (s.duration_option) requestOptions[s.duration_option] = length.toFixed(3);
      else body["duration_seconds"] = length;
    }
    if (options.seed !== null && options.seed !== undefined) body["seed"] = options.seed;

    if (edit && route) {
      body["task_route"] = route;
      body["audio"] = edit.sourceAudioPath;
      const o = edit.options;
      if (edit.kind === "cover" && o.cover_strength != null) {
        requestOptions["audio_cover_strength"] = o.cover_strength.toFixed(3);
      }
      // ACE's second cover knob: how much of the source *melody* survives.
      // Without it the route reverts to the loader's own default (free).
      if (edit.kind === "cover" && o.cover_noise_strength != null) {
        requestOptions["cover_noise_strength"] = o.cover_noise_strength.toFixed(3);
      }
      if (edit.kind === "repaint") {
        body["repaint_start"] = o.repaint_start_s ?? 0;
        body["repaint_end"] = o.repaint_end_s ?? 0;
        if (o.repaint_mode) body["repaint_mode"] = o.repaint_mode;
        if (o.repaint_strength != null) body["repaint_strength"] = o.repaint_strength;
      }
      if (edit.kind === "extend") {
        body["repaint_start"] = edit.sourceDurationS;
        body["repaint_end"] = Math.min(durationS, s.max_duration_s);
      }
    }
    if (s.supports.lyrics) {
      const words = options.lyrics || (s.lyrics_required ? INSTRUMENTAL_LYRICS : null);
      if (words) {
        body["lyrics"] = words;
        if (options.trackName) body["track_name"] = options.trackName;
      }
    }
    // `options` is the key audio.cpp reads (app/cli/request.cpp); `request_options`
    // was silently ignored, so every per-family knob was dropped on this path.
    if (Object.keys(requestOptions).length) body["options"] = requestOptions;
    return body;
  }

  private async command(
    weights: string,
    out: string,
    prompt: string,
    durationS: number,
    negativePrompt: string | null,
    seed: number | null,
    steps: number | null,
    cfg: number | null,
    lyrics: string | null,
    trackName: string | null,
    edit: EditSpec | null,
    /** Leave the length field out and let the family plan one — see
     *  `ModelSpec.auto_duration`. Ignored for edits, which carry their own. */
    autoDuration = false,
    /** Extra per-request options from the caller, e.g. ACE-Step's `shift`. */
    extraOptions: Record<string, string> | null = null,
    /** `--session-option k=v` pairs, which apply to the session the process
     *  creates: an adapter merged at weight load belongs here, because there is
     *  no session to speak of until the weights are in. */
    sessionOptions: Record<string, string> | null = null,
  ): Promise<string[]> {
    const binary = await findBinary();
    if (binary === null) throw new ModelError("audiocpp_cli disappeared mid-generation.");
    const s = this.spec;
    const route = edit ? s.edit_routes[edit.kind] : null;
    if (edit && !route) {
      throw new ModelError(`${s.name} cannot ${edit.kind} an existing sound.`);
    }
    // A cover does *not* keep the source's length on its own.
    //
    // This used to suppress `--duration-seconds` for a cover, on the belief
    // that audio.cpp locked the route to the source. Measured against
    // ACE-Step 1.5 turbo (audio.cpp 0.6.1) it does not: with the flag absent
    // the output is arbitrarily shorter than the source, and by a ratio that
    // is not even constant — 3.6s in gave 2.35s back, 7.7s gave 3.93s, 13.1s
    // gave 5.34s. Passing the source's own duration gives 7.68s for a 7.70s
    // source, which is the whole fix.
    //
    // It matters most to whatever lines a cover up against its source — the
    // studio stacks the two on adjacent lanes — but it was always wrong: a
    // cover that silently returns half the clip is not a cover of it.
    //
    // The length comes from the source rather than from `durationS`, because
    // a cover's length is not a thing the caller gets to choose: it is the
    // clip being covered. Callers that already send the source's duration
    // (the composer's own `startEdit`) are unaffected; one that sends
    // something else no longer silently gets a differently-sized render.
    const coverDurationS = edit?.kind === "cover" ? edit.sourceDurationS : null;
    const cmd = [
      binary,
      "--task", "gen",
      "--family", s.family,
      "--model", weights,
      "--backend", backend(),
      "--text", prompt,
      "--out", out,
      // Without --log the binary is silent until it finishes, so the UI would
      // show a frozen bar for the whole render.
      "--log",
      // Wall time / audio duration / RTF, which is exactly the number this
      // path has to justify itself on. Cheap, so always on.
      "--metrics",
    ];
    if (s.supports.steps !== false) {
      const stepCount = Math.trunc(steps || s.defaults["steps"]!);
      if (s.steps_option) cmd.push("--request-option", `${s.steps_option}=${stepCount}`);
      else cmd.push("--num-inference-steps", String(stepCount));
    }
    if (s.supports.cfg !== false) {
      const guidance = cfg ?? s.defaults["cfg"]!;
      if (s.cfg_option) cmd.push("--request-option", `${s.cfg_option}=${guidance.toFixed(3)}`);
      else cmd.push("--guidance-scale", guidance.toFixed(3));
    }
    const length = Math.min(coverDurationS ?? durationS, s.max_duration_s).toFixed(3);
    const plansItsOwn = autoDuration && !edit && s.auto_duration === "engine";
    if (!plansItsOwn) {
      if (s.duration_option) cmd.push("--request-option", `${s.duration_option}=${length}`);
      else cmd.push("--duration-seconds", length);
    }
    if (seed !== null && seed !== undefined) cmd.push("--seed", String(seed));
    if (edit && route) {
      // Same flag as separate(): `--audio` is the source clip for edit routes,
      // `--source-audio` is something else (path-based voice/style refs).
      cmd.push("--task-route", route, "--audio", edit.sourceAudioPath);
      const o = edit.options;
      if (edit.kind === "cover" && o.cover_strength != null) {
        cmd.push("--request-option", `audio_cover_strength=${o.cover_strength.toFixed(3)}`);
      }
      // How much of the source melody survives a cover (ACE's own knob).
      if (edit.kind === "cover" && o.cover_noise_strength != null) {
        cmd.push("--request-option", `cover_noise_strength=${o.cover_noise_strength.toFixed(3)}`);
      }
      if (edit.kind === "repaint") {
        cmd.push(
          "--repaint-start", String(o.repaint_start_s ?? 0),
          "--repaint-end", String(o.repaint_end_s ?? 0),
        );
        if (o.repaint_mode) cmd.push("--repaint-mode", o.repaint_mode);
        if (o.repaint_strength != null) cmd.push("--repaint-strength", o.repaint_strength.toFixed(3));
      }
      if (edit.kind === "extend") {
        // Repaint everything past the source's end, up to the requested
        // total length (see `edit_routes`). The start is the source's own
        // length so nothing of it is touched.
        const end = Math.min(durationS, s.max_duration_s);
        cmd.push(
          "--repaint-start", edit.sourceDurationS.toFixed(3),
          "--repaint-end", end.toFixed(3),
        );
      }
    }
    // Lyrics-conditioned vocal generation. Families that ignore the field
    // entirely must not be handed it, so gate on the spec rather than trusting
    // the caller not to pass it.
    //
    // `lyrics_required` families reject a request with no --lyrics at all
    // ("MiniMax Music 3 requires lyrics", confirmed live), which would make a
    // plain prompt-only render impossible. The flag merely has to be present —
    // both "[instrumental]" and a bare space satisfy it — so an absent lyric
    // becomes an explicit instrumental marker rather than an error the user
    // can do nothing about from a prompt box.
    if (s.supports.lyrics) {
      const words = lyrics || (s.lyrics_required ? INSTRUMENTAL_LYRICS : null);
      if (words) {
        cmd.push("--lyrics", words);
        if (trackName) cmd.push("--track-name", trackName);
      }
    }
    // No --negative-prompt flag exists; families that support one take it as a
    // request option. Left out of the catalog until confirmed per family, since
    // a silently-ignored key reads as "negative prompt does nothing".
    const negKey = s.request_options["negative_prompt"];
    const merged: Record<string, string> = {};
    for (const [key, value] of Object.entries(s.request_options)) {
      if (key !== "negative_prompt") merged[key] = value;
    }
    if (negativePrompt && negKey) merged[negKey] = negativePrompt;
    // A family that takes the prompt as a named option instead of the
    // positional text (YuE2's `style`): same string, second spelling.
    if (s.prompt_option) merged[s.prompt_option] = prompt;
    // What the prompt states as data — key, tempo, metre — for a family that
    // reads them as fields. Same merge as `genBody()`, and below the caller's
    // own knobs so an explicit value still wins.
    for (const [key, value] of Object.entries(this.promptStyleOptions(prompt))) {
      if (merged[key] === undefined) merged[key] = value;
    }
    // The caller's own knobs last, so an explicit value beats the default.
    for (const [key, value] of Object.entries(extraOptions ?? {})) {
      if (value === null || value === undefined || value === "") continue;
      merged[key] = String(value);
    }
    for (const [key, value] of Object.entries(merged)) {
      cmd.push("--request-option", `${key}=${value}`);
    }
    for (const [key, value] of Object.entries(sessionOptions ?? {})) {
      cmd.push("--session-option", `${key}=${value}`);
    }
    return cmd;
  }

  async generate(
    prompt: string,
    durationS: number,
    options: GenerateOptions = {},
  ): Promise<{
    audio: Audio;
    sampleRate: number;
    score?: string | null;
    plan?: string | null;
    musicTokens?: string | null;
    lmSeed?: number | null;
    tokens?: string | null;
  }> {
    if (this.spec.task !== "gen") {
      const method = { sep: "separate()", tts: "speak()", vc: "convert()", asr: "transcribe()" }[this.spec.task];
      throw new ModelError(
        `${this.spec.name} is a --task ${this.spec.task} model; use ${method}, not generate().`,
      );
    }
    // The native engine owns its own process and weights; loading audio.cpp's
    // copy of the same model first would be VRAM spent for nothing.
    if (options.engine === "yue2cpp" && this.spec.native_engine === "yue2") {
      const rendered = await generateNative(prompt, durationS, options);
      return {
        audio: rendered.audio,
        sampleRate: rendered.sampleRate,
        score: rendered.score,
        tokens: rendered.tokens,
      };
    }
    if (options.engine === "acemusic" && this.spec.native_engine === "acemusic") {
      const rendered = await generateAcemusicNative(prompt, durationS, options);
      return {
        audio: rendered.audio,
        sampleRate: rendered.sampleRate,
        score: rendered.score,
        plan: rendered.plan,
        musicTokens: rendered.musicTokens,
        lmSeed: rendered.lmSeed,
      };
    }
    if (!this.loaded) await this.load();

    const first = await this.renderOnce(prompt, durationS, options);
    // Only plain Stable Audio renders: an edit's length is pinned to its
    // source, and no other family has shown this failure.
    if (this.spec.family !== "stable_audio" || options.edit) return first;
    return await this.retrySaturated(first, prompt, durationS, options);
  }

  /**
   * Re-render a Stable Audio clip that came back as a square wave.
   *
   * audio.cpp's stable_audio (0.6.1, CPU and CUDA alike) blows up at some
   * requested durations: the decoder output lands far outside [-1, 1], the
   * runtime clamps it, and what is left is rail-to-rail noise with a crest
   * factor under 1 dB. It depends on the duration and not the seed — every
   * seed at 0.8s fails, every seed at 1.0s is fine — and is scattered rather
   * than a floor (3.7s and 4.7s fail too), so no length table can avoid it.
   * Changing `duration_padding_seconds` does not help, which puts it in the
   * seconds conditioning rather than the latent size.
   *
   * A nudged duration does render cleanly, so this retries in 0.1s steps
   * upwards and cuts the result back to what was asked for. Upwards so the
   * clip still fills the requested length; cut with a short fade so the
   * shortened tail does not click.
   */
  private async retrySaturated(
    first: { audio: Audio; sampleRate: number },
    prompt: string,
    durationS: number,
    options: GenerateOptions,
  ): Promise<{ audio: Audio; sampleRate: number }> {
    let best = first;
    let bestRail = railFraction(first.audio);
    for (let step = 1; bestRail > SATURATED_RAIL_FRACTION && step <= SATURATION_RETRIES; step++) {
      const nudged = Math.round((durationS + step * 0.1) * 1000) / 1000;
      if (nudged > this.spec.max_duration_s) break;
      options.progress?.(0.5, `Re-rendering (output clipped at ${durationS}s)`);
      const take = await this.renderOnce(prompt, nudged, options);
      const rail = railFraction(take.audio);
      log.warning(
        `${this.spec.id}: ${durationS}s render clipped (${(railFraction(first.audio) * 100).toFixed(1)}% ` +
          `at the rail); retried at ${nudged}s: ${(rail * 100).toFixed(1)}%`,
      );
      if (rail < bestRail) {
        best = { audio: cutTo(take.audio, take.sampleRate, durationS), sampleRate: take.sampleRate };
        bestRail = rail;
      }
    }
    if (bestRail > SATURATED_RAIL_FRACTION) {
      throw new ModelError(
        `${this.spec.name} produced clipped noise at ${durationS}s and at every nearby length ` +
          `tried. Try a slightly different duration.`,
      );
    }
    return best;
  }

  /**
   * The session options one ACE-Step render needs, or null.
   *
   * `ace_step.lora` takes a PEFT directory or a single file; `lora_scale`
   * multiplies the adapter's own metadata alpha, and zero disables it. A zero
   * therefore sends nothing at all: the merge pass it would save is the whole
   * point of not mounting one.
   */
  private aceSessionOptions(options: GenerateOptions): Record<string, string> | null {
    if (this.spec.family !== "ace_step") return null;
    const lora = options.aceLora;
    if (!lora?.path || !(lora.scale > 0)) return null;
    return {
      "ace_step.lora": lora.path,
      "ace_step.lora_scale": lora.scale.toFixed(2),
    };
  }

  private async renderOnce(
    prompt: string,
    durationS: number,
    options: GenerateOptions,
  ): Promise<{ audio: Audio; sampleRate: number }> {
    const weights = this.model!;
    const { progress } = options;

    // An adapter is merged into the weights as the session is created, so a
    // render that carries one cannot go through the resident server: that
    // session was created before the adapter was chosen, and the task API has
    // no way to reload it. The CLI path builds a fresh session every time,
    // which is exactly what `--session-option` needs; the cost is the model
    // load this request would otherwise have skipped.
    const sessionOptions = this.aceSessionOptions(options);
    const served = sessionOptions
      ? null
      : await this.serverRun(this.genBody(prompt, durationS, options), progress);
    if (served?.audio) return decodeAudio(served.audio);

    const tmp = await mkdtemp(join(tmpdir(), "audream-audiocpp-"));
    try {
      const out = join(tmp, "out.wav");
      const cmd = await this.command(
        weights,
        out,
        prompt,
        durationS,
        options.negativePrompt ?? null,
        options.seed ?? null,
        options.steps ?? null,
        options.cfg ?? null,
        options.lyrics ?? null,
        options.trackName ?? null,
        options.edit ?? null,
        Boolean(options.autoDuration),
        options.requestOptions ?? null,
        sessionOptions,
      );
      progress?.(0.05, "Starting audio.cpp");
      const tail = await runChild(cmd, progress);

      if (!(await isFile(out))) {
        throw new ModelError(`audio.cpp finished but wrote no audio.\n\n${tail}`);
      }
      progress?.(0.97, "Decoding");
      return await readWav(out);
    } finally {
      // Windows: a cancelled or killed audiocpp_cli can still hold out.wav open
      // for a moment after exiting, and a strict delete then raises from the
      // cleanup path — replacing the CancelledJob (or the real ggml error) the
      // caller needs to see with a confusing filesystem error. A stray temp
      // file is the strictly better failure, hence `force`.
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Speak a script via `--task tts`.
   *
   * The shape differs from generate() in more than the task name. `--text` is
   * the words to say rather than a description of a sound, so there is no
   * duration to request — the length falls out of the script. The voice comes
   * from either a reference clip (`--voice-ref`, cloning) or one of the
   * family's built-in voices (`--voice-id`); passing neither is legal and
   * gives the family's default voice.
   *
   * `steps`/`cfg` are still forwarded when the family declares them, since the
   * diffusion-based TTS families (VibeVoice, IndexTTS2) do use them.
   */
  /** The `/v1/tasks/run` body for one TTS line — shared by `speak` and
   *  `speakStream` so a streamed read honours the same voice and options. */
  private ttsBody(text: string, options: SpeakOptions): Record<string, unknown> {
    const s = this.spec;
    const body: Record<string, unknown> = {
      task: this.cliTask,
      // Dialogue-native families reject an untagged line outright.
      text: s.speaker_tagged_prompt ? tagSpeaker(text) : text,
    };
    if (options.voiceRefPath) body["voice_ref"] = options.voiceRefPath;
    else if (options.voiceId) body["voice_id"] = options.voiceId;
    if (options.seed !== null && options.seed !== undefined) body["seed"] = options.seed;
    if (s.supports.steps && options.steps) {
      body["num_inference_steps"] = Math.trunc(options.steps);
    }
    if (s.supports.cfg && options.cfg !== null && options.cfg !== undefined) {
      body["guidance_scale"] = options.cfg;
    }
    const requestOptions: Record<string, string> = {};
    for (const [key, value] of Object.entries(s.request_options)) {
      // `negative_prompt` in an entry is a *mapping* to the option name the
      // family reads, not a value: spreading it would send the literal word
      // "negative_prompt". The TTS path has no negative prompt to map, so the
      // key is skipped here (generate() maps it in genBody).
      if (key !== "negative_prompt") requestOptions[key] = value;
    }
    Object.assign(requestOptions, options.requestOptions ?? {});
    // A family whose voice *is* a built-in id (Ming 3.0 Audio Tiny's emotion
    // voices, written by the 内置音色 card) spells it as a request option, but
    // audio.cpp reads `voice_id` at the top level — measured: through the
    // options map every voice produced the default render. Promote it when the
    // voice picker did not already choose one.
    if (!body["voice_ref"] && !body["voice_id"] && requestOptions["voice_id"]) {
      body["voice_id"] = requestOptions["voice_id"];
      delete requestOptions["voice_id"];
    }
    // `options` is the key audio.cpp reads (app/cli/request.cpp); `request_options`
    // was silently ignored, so every per-family knob was dropped on this path.
    if (Object.keys(requestOptions).length) body["options"] = requestOptions;
    return body;
  }

  /**
   * Speak one line, yielding audio as audio.cpp produces it.
   *
   * audio.cpp fixes a model entry's run mode at load time, so streaming uses a
   * second resident entry (`<id>::stream`, `mode: "streaming"`) alongside the
   * offline one. That costs the weights twice in memory while both are held;
   * `unload()` drops both. A family with no streaming session fails that load,
   * which is reported as "can't stream" rather than faked by chunking a
   * finished render — the latency is the whole point.
   */
  async *speakStream(
    text: string,
    options: SpeakOptions & { signal: AbortSignal },
  ): AsyncGenerator<StreamChunk> {
    if (this.spec.task !== "tts") {
      throw new ModelError(`${this.spec.name} is not a text-to-speech model.`);
    }
    if (this.spec.requires_voice_reference && !options.voiceRefPath && !options.voiceId) {
      throw new ModelError(`${this.spec.name} is a cloning-only voice — pick a voice to stream with.`);
    }
    if (this.spec.family === "fish_audio" && options.voiceRefPath &&
        !options.requestOptions?.reference_text?.trim()) {
      throw new ModelError(
        "Fish Audio needs a Reference Transcript for the reference audio. " +
        "Open Voice Lab → Edit voice and enter the exact words spoken in each clip.",
      );
    }
    if (Object.keys(options.loadOptions ?? {}).length) {
      throw new StreamUnsupported(
        `Streaming can't use load options (they pick a weights variant at load time).`,
      );
    }
    const installer = this.installer;
    if (!installer?.loadModel || !installer.streamTask) {
      throw new StreamUnsupported(
        `This audio.cpp build has no model server, so it can't stream. Use /api/speak instead.`,
      );
    }
    if (!this.loaded) await this.load();
    const weights = this.model!;
    const streamId = `${this.spec.id}::stream`;
    if (this.streamResidentId === null || (installer.isResident && !installer.isResident(streamId))) {
      try {
        const ok = await installer.loadModel(
          { id: streamId, path: weights, family: this.spec.family, task: this.cliTask, mode: "streaming" },
          this.audiocppRoot,
          backend(),
        );
        if (!ok) throw new Error("no model server");
      } catch (exc) {
        this.streamResidentId = null;
        throw new StreamUnsupported(
          `${this.spec.name} can't stream on this build of audio.cpp (${String(exc instanceof Error ? exc.message : exc)}).`,
        );
      }
      this.streamResidentId = streamId;
    }

    // Some families need a request option set for a streaming run that an
    // offline read must not have; the caller's own value still wins.
    const streamOptions = {
      ...(STREAM_REQUEST_OPTIONS[this.spec.family] ?? {}),
      ...(options.requestOptions ?? {}),
    };
    const body = {
      ...this.ttsBody(text, { ...options, requestOptions: streamOptions }),
      model: streamId,
      family: this.spec.family,
    };

    // The live route, once we know what format it speaks in.
    const format = this.speechFormat;
    if (format && installer.streamSpeech) {
      const pcm = await installer.streamSpeech(
        speechBody(body),
        this.audiocppRoot,
        backend(),
        options.signal,
      );
      if (pcm !== null) {
        for await (const event of pcm) {
          if (event.kind === "done") {
            yield { kind: "done", ttftMs: event.ttftMs };
            continue;
          }
          const audio = fromPcm16(event.pcm, format.channels);
          if (frameCount(audio) === 0) continue;
          yield { kind: "audio", audio, sampleRate: format.sampleRate };
        }
        return;
      }
    }

    // First stream for this model: the task route, whose WAVs carry the
    // format. It may hold every chunk to the end (it does on current builds),
    // but a first stream is paying for two model loads anyway.
    const events = await installer.streamTask(body, this.audiocppRoot, backend(), options.signal);
    if (events === null) {
      throw new StreamUnsupported(`audio.cpp's model server isn't available, so it can't stream.`);
    }
    for await (const event of events) {
      if (event.kind === "done") {
        yield { kind: "done", ttftMs: event.ttftMs };
        continue;
      }
      if (!event.audio) continue;
      const { audio, sampleRate } = decodeAudio(event.audio);
      if (frameCount(audio) === 0) continue;
      this.speechFormat = { sampleRate, channels: audio.length };
      yield { kind: "audio", audio, sampleRate };
    }
  }

  async speak(
    text: string,
    options: {
      voiceRefPath?: string | null;
      voiceId?: string | null;
      seed?: number | null;
      steps?: number | null;
      cfg?: number | null;
      loadOptions?: Record<string, string>;
      /**
       * Per-request knobs from this family's own parameter list — Chatterbox's
       * `exaggeration`, IndexTTS2's `emotion_text`, a sampler `temperature`.
       *
       * Separate from `loadOptions` because they belong to this read rather
       * than to the loaded weights, and passed as `--request-option` because
       * that is the only form audio.cpp honours: `--temperature` handed to a
       * family that lists `temperature` does nothing at all. That trap is why
       * this parameter exists. See models/params.ts.
       */
      requestOptions?: Record<string, string>;
      progress?: ProgressFn;
    } = {},
  ): Promise<Awaited<ReturnType<typeof readWav>>> {
    if (this.spec.task !== "tts") {
      throw new ModelError(
        `${this.spec.name} is a --task ${this.spec.task} model; speak() needs a --task tts model.`,
      );
    }
    if (this.spec.requires_voice_reference && !options.voiceRefPath && !options.voiceId) {
      throw new ModelError(
        `${this.spec.name} is a cloning-only voice — it has no default voice to fall back ` +
          `to. Attach a reference audio clip (or pick a voice id, if it has one) before generating.`,
      );
    }
    if (this.spec.family === "fish_audio" && options.voiceRefPath &&
        !options.requestOptions?.reference_text?.trim()) {
      throw new ModelError(
        "Fish Audio needs a Reference Transcript for the reference audio. " +
        "Open Voice Lab → Edit voice and enter the exact words spoken in each clip.",
      );
    }
    if (!this.loaded) await this.load();
    const weights = this.model!;
    const { progress } = options;
    const s = this.spec;

    // `load_options` pick a weights *variant* (PocketTTS' `language=spanish`),
    // which a resident model has already committed to. Rather than silently
    // speak Spanish in English, hand a request that asks for a different
    // variant back to the CLI, which loads exactly what it was told to.
    const wantsVariant = Object.keys(options.loadOptions ?? {}).length > 0;
    if (!wantsVariant) {
      const body = this.ttsBody(text, options);

      const served = await this.serverRun(body, progress);
      if (served?.audio) {
        const decoded = decodeAudio(served.audio);
        this.speechFormat = { sampleRate: decoded.sampleRate, channels: decoded.audio.length };
        return decoded;
      }
    }

    const binary = await findBinary();
    if (binary === null) throw new ModelError("audiocpp_cli disappeared mid-generation.");

    const tmp = await mkdtemp(join(tmpdir(), "audream-audiocpp-tts-"));
    try {
      const out = join(tmp, "out.wav");
      const cmd = [
        binary,
        "--task", s.cli_task,
        "--family", s.family,
        "--model", weights,
        "--backend", backend(),
        // Dialogue-native families reject an untagged line outright, so the
        // tag is added here rather than pushed onto every caller. One call is
        // always one speaker's turn (see the service's per-line loop), hence
        // a constant "Speaker 1" rather than a running index.
        "--text", s.speaker_tagged_prompt ? tagSpeaker(text) : text,
        "--out", out,
        "--log",
        "--metrics",
      ];
      // A reference clip wins over a built-in name: if the caller went to the
      // trouble of supplying audio to clone, honouring a --voice-id instead
      // would silently ignore it.
      if (options.voiceRefPath) cmd.push("--voice-ref", options.voiceRefPath);
      else if (options.voiceId) cmd.push("--voice-id", options.voiceId);
      if (options.seed !== null && options.seed !== undefined) {
        cmd.push("--seed", String(options.seed));
      }
      if (s.supports.steps && options.steps) {
        cmd.push("--num-inference-steps", String(Math.trunc(options.steps)));
      }
      if (s.supports.cfg && options.cfg !== null && options.cfg !== undefined) {
        cmd.push("--guidance-scale", options.cfg.toFixed(3));
      }
      // e.g. PocketTTS' `language=spanish`, which selects a weights variant at
      // load time rather than per request.
      for (const [key, value] of Object.entries(options.loadOptions ?? {})) {
        cmd.push("--load-option", `${key}=${value}`);
      }
      // The caller's choices win over the catalog's defaults for a shared key:
      // a per-line `exaggeration` is a deliberate answer to a question the
      // catalog only had a default for.
      for (const [key, value] of Object.entries({
        ...s.request_options,
        ...(options.requestOptions ?? {}),
      })) {
        cmd.push("--request-option", `${key}=${value}`);
      }

      progress?.(0.05, "Starting audio.cpp");
      const tail = await runChild(cmd, progress);
      if (!(await isFile(out))) {
        throw new ModelError(`audio.cpp finished but wrote no audio.\n\n${tail}`);
      }
      progress?.(0.97, "Decoding");
      return await readWav(out);
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Design a voice from a written instruction: `--task vdes --instruct`.
   *
   * This is the one task that is not a read of a script in a known voice but
   * the making of a voice: `--text` is still the words to say, while
   * `--instruct` describes the speaker. The result is ordinary audio, which is
   * what lets a designed voice be saved as a cloning reference and used by any
   * family that reads one.
   *
   * Always a fresh CLI run, never the resident server: that process holds the
   * weights loaded as `--task tts`, and one model entry cannot be resident
   * twice under two tasks without paying for the weights twice — for a job
   * that runs once per voice, the process start is the cheaper trade.
   */
  async design(
    text: string,
    options: {
      instruct: string;
      seed?: number | null;
      steps?: number | null;
      cfg?: number | null;
      requestOptions?: Record<string, string>;
      progress?: ProgressFn;
    },
  ): Promise<Awaited<ReturnType<typeof readWav>>> {
    if (!this.spec.supports.voice_design) {
      throw new ModelError(
        `${this.spec.name} can't design a voice from a description — it reads a reference clip.`,
      );
    }
    if (!this.loaded) await this.load();
    const weights = this.model!;
    const { progress } = options;
    const s = this.spec;

    const binary = await findBinary();
    if (binary === null) throw new ModelError("audiocpp_cli disappeared mid-design.");

    const tmp = await mkdtemp(join(tmpdir(), "audream-audiocpp-vdes-"));
    try {
      const out = join(tmp, "out.wav");
      const cmd = [
        binary,
        // `vdes`, not `s.cli_task`: the entry is a tts model to every other
        // surface, and this is the one call that asks its loader for design.
        "--task", "vdes",
        "--family", s.family,
        "--model", weights,
        "--backend", backend(),
        "--text", text,
        "--instruct", options.instruct,
        "--out", out,
        "--log",
        "--metrics",
      ];
      if (options.seed !== null && options.seed !== undefined) {
        cmd.push("--seed", String(options.seed));
      }
      if (s.supports.steps && options.steps) {
        cmd.push("--num-inference-steps", String(Math.trunc(options.steps)));
      }
      if (s.supports.cfg && options.cfg !== null && options.cfg !== undefined) {
        cmd.push("--guidance-scale", options.cfg.toFixed(3));
      }
      for (const [key, value] of Object.entries({
        ...s.request_options,
        ...(options.requestOptions ?? {}),
      })) {
        cmd.push("--request-option", `${key}=${value}`);
      }

      progress?.(0.05, "Starting audio.cpp");
      const tail = await runChild(cmd, progress);
      if (!(await isFile(out))) {
        throw new ModelError(`audio.cpp finished but wrote no audio.\n\n${tail}`);
      }
      progress?.(0.97, "Decoding");
      return await readWav(out);
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Re-voice an existing clip via `--task vc`.
   *
   * Both inputs are audio: `--audio` is the performance to keep (timing,
   * prosody, words) and `--voice-ref` is the voice to say it in. No text is
   * involved at all, which is what separates this from speak().
   */
  async convert(
    sourceWavPath: string,
    voiceRefPath: string,
    options: {
      seed?: number | null;
      requestOptions?: Record<string, string>;
      /** Which conversion mode this run is: a mode's `--task`, or the entry's
       *  own `cli_task` when the caller did not pick one. */
      cliTask?: string | null;
      /** New words, for a family that re-sings a melody it was given rather
       *  than re-voicing the words already in it (yingmusic_singer_plus).
       *  Null for the rest, which is what keeps `--text` off their command. */
      lyrics?: string | null;
      /** The reference clip's transcript, for families that read one. */
      referenceText?: string | null;
      progress?: ProgressFn;
    } = {},
  ): Promise<Awaited<ReturnType<typeof readWav>>> {
    if (this.spec.task !== "vc") {
      throw new ModelError(
        `${this.spec.name} is a --task ${this.spec.task} model; convert() needs a --task vc model.`,
      );
    }
    if (!this.loaded) await this.load();
    const weights = this.model!;
    const { progress } = options;
    // A mode the entry does not declare is refused rather than sent: the
    // runtime would accept any task string and quietly run something else.
    const cliTask = options.cliTask ?? this.cliTask;
    if (
      options.cliTask &&
      options.cliTask !== this.spec.cli_task &&
      !this.spec.convert_modes.some((mode) => mode.task === options.cliTask)
    ) {
      throw new ModelError(
        `${this.spec.name} has no conversion mode '${options.cliTask}'. Known: ` +
          `${this.spec.convert_modes.map((m) => m.task).join(", ") || this.spec.cli_task}.`,
      );
    }
    // The call's own knobs win over the entry's: a page that exposed a slider
    // must not be silently overridden by a value written into the catalogue.
    const requestOptions: Record<string, string> = {
      ...this.spec.request_options,
      ...(options.requestOptions ?? {}),
    };

    {
      const body: Record<string, unknown> = {
        task: cliTask,
        audio: sourceWavPath,
        voice_ref: voiceRefPath,
      };
      if (options.seed !== null && options.seed !== undefined) body["seed"] = options.seed;
      if (options.lyrics) body["text"] = options.lyrics;
      if (options.referenceText) body["reference_text"] = options.referenceText;
      if (Object.keys(requestOptions).length) {
        body["options"] = { ...requestOptions };
      }
      // A resident session fixes the task when the model is loaded (see
      // `makeResident`), and the request's `task` is not a way to change it —
      // measured: `melody` and `fit` came back byte-identical through the
      // server for the same seed, while the CLI honoured `--task`. So a mode
      // that is not the one the session was built for goes through the CLI,
      // which takes the task per process.
      const served =
        cliTask === this.cliTask ? await this.serverRun(body, progress) : null;
      if (served?.audio) return decodeAudio(served.audio);
    }

    const binary = await findBinary();
    if (binary === null) throw new ModelError("audiocpp_cli disappeared mid-conversion.");

    const tmp = await mkdtemp(join(tmpdir(), "audream-audiocpp-vc-"));
    try {
      const out = join(tmp, "out.wav");
      const cmd = [
        binary,
        "--task", cliTask,
        "--family", this.spec.family,
        "--model", weights,
        "--backend", backend(),
        "--audio", sourceWavPath,
        "--voice-ref", voiceRefPath,
        "--out", out,
        "--log",
        "--metrics",
      ];
      if (options.seed !== null && options.seed !== undefined) {
        cmd.push("--seed", String(options.seed));
      }
      // A melody rewrite sings these words instead of the ones in the source;
      // the transcript lets the family line the reference clip up with it.
      if (options.lyrics) cmd.push("--text", options.lyrics);
      if (options.referenceText) cmd.push("--reference-text", options.referenceText);
      for (const [key, value] of Object.entries(requestOptions)) {
        cmd.push("--request-option", `${key}=${value}`);
      }

      progress?.(0.05, "Starting audio.cpp");
      const tail = await runChild(cmd, progress);
      if (!(await isFile(out))) {
        throw new ModelError(`audio.cpp finished but wrote no audio.\n\n${tail}`);
      }
      progress?.(0.97, "Decoding");
      return await readWav(out);
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Sing `lyrics` on a melody the caller already read into metadata.
   *
   * SVS is a different package from SVC and takes a different request: the
   * runtime wants the upstream metadata JSON for both the reference clip and
   * the target, not audio plus a reference. The caller builds those files (see
   * `audio/sing.ts`); this only runs the family.
   */
  async sing(
    voiceRefPath: string,
    metadata: { targetPath: string; referencePath: string },
    options: {
      seed?: number | null;
      requestOptions?: Record<string, string>;
      progress?: ProgressFn;
    } = {},
  ): Promise<Awaited<ReturnType<typeof readWav>>> {
    if (!this.loaded) await this.load();
    const weights = this.model!;
    const binary = await findBinary();
    if (binary === null) throw new ModelError("audiocpp_cli disappeared mid-render.");
    const tmp = await mkdtemp(join(tmpdir(), "audream-audiocpp-svs-"));
    try {
      const out = join(tmp, "out.wav");
      const cmd = [
        binary,
        "--task", "gen",
        "--family", this.spec.family,
        "--model", weights,
        "--backend", backend(),
        "--voice-ref", voiceRefPath,
        "--request-option", `reference_metadata_file=${metadata.referencePath}`,
        "--request-option", `target_metadata_file=${metadata.targetPath}`,
        "--request-option", "control=score",
        "--out", out,
        "--log",
        "--metrics",
      ];
      if (options.seed !== null && options.seed !== undefined) {
        cmd.push("--seed", String(options.seed));
      }
      for (const [key, value] of Object.entries(options.requestOptions ?? {})) {
        cmd.push("--request-option", `${key}=${value}`);
      }
      options.progress?.(0.35, "Singing");
      const tail = await runChild(cmd, options.progress);
      if (!(await isFile(out))) {
        throw new ModelError(`audio.cpp finished but wrote no audio.\n\n${tail}`);
      }
      return await readWav(out);
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Split an existing audio file into stems via `--task sep`.
   *
   * Unlike generate(), the source is a file already on disk (an existing
   * library Sound), not a text prompt, and the binary writes one WAV per stem
   * into --out-dir rather than a single --out file. Stem naming is whatever
   * the loader family emits (e.g. htdemucs' vocals/drums/bass/other) — read
   * back whatever landed in the directory rather than assuming a fixed set,
   * since that hasn't been confirmed against a real run yet (see
   * docs/AUDIOCPP.md).
   */
  async separate(
    sourceWavPath: string,
    options: { progress?: ProgressFn } = {},
  ): Promise<{ stemName: string; audio: Awaited<ReturnType<typeof readWav>> }[]> {
    if (this.spec.task !== "sep") {
      const method = { gen: "generate()", tts: "speak()", vc: "convert()", asr: "transcribe()" }[this.spec.task];
      throw new ModelError(
        `${this.spec.name} is a --task ${this.spec.task} model; use ${method}, not separate().`,
      );
    }
    if (!this.loaded) await this.load();
    const weights = this.model!;
    const { progress } = options;

    {
      // Separation is the one task with several outputs. The runtime answers
      // with `named_audio_outputs`, one entry per stem, named by whatever the
      // loader produced — the same openness the directory listing below has,
      // so neither path assumes vocals/drums/bass/other.
      const served = await this.serverRun({ task: "sep", audio: sourceWavPath }, progress);
      const outputs = served?.named_audio_outputs;
      if (outputs?.length) {
        return outputs.map((out: { id?: string; audio: string }, i: number) => ({
          stemName: out.id || `stem_${i + 1}`,
          audio: decodeAudio(out.audio),
        }));
      }
      if (served) {
        throw new ModelError(`${this.spec.name} ran but produced no stems.`);
      }
    }

    const binary = await findBinary();
    if (binary === null) throw new ModelError("audiocpp_cli disappeared mid-separation.");

    const tmp = await mkdtemp(join(tmpdir(), "audream-audiocpp-sep-"));
    try {
      const outDir = join(tmp, "stems");
      await mkdir(outDir, { recursive: true });
      const cmd = [
        binary,
        "--task", "sep",
        "--family", this.spec.family,
        "--model", weights,
        "--backend", backend(),
        // Confirmed against a real htdemucs run: --source-audio is for
        // path-based *reference* inputs (voice conversion, style transfer);
        // plain sep's actual input is --audio. --source-audio produced "sep
        // requires an audio contract" instead of a real error.
        "--audio", sourceWavPath,
        "--out-dir", outDir,
        "--log",
        "--metrics",
      ];
      progress?.(0.05, "Starting audio.cpp");
      const tail = await runChild(cmd, progress);

      const files = (await readdir(outDir)).filter((f) => f.toLowerCase().endsWith(".wav")).sort();
      if (!files.length) {
        throw new ModelError(`audio.cpp finished but wrote no stems.\n\n${tail}`);
      }
      progress?.(0.97, "Decoding stems");
      const stems: { stemName: string; audio: Awaited<ReturnType<typeof readWav>> }[] = [];
      for (const file of files) {
        // "vocals.wav" -> "vocals"; whatever base name the loader chose.
        const stemName = file.replace(/\.wav$/i, "");
        stems.push({ stemName, audio: await readWav(join(outDir, file)) });
      }
      return stems;
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Speech to text: the words in a clip, and the language they are in.
   *
   * Resident first, like separate(); the CLI writes the transcript with
   * `--text-out` and the per-segment detail (where the detected language
   * lives) with `--segments-out`.
   */
  async transcribe(
    wavPath: string,
    options: { language?: string | null; progress?: ProgressFn } = {},
  ): Promise<Transcript> {
    if (this.spec.task !== "asr") {
      const method = { gen: "generate()", sep: "separate()", tts: "speak()", vc: "convert()" }[this.spec.task];
      throw new ModelError(
        `${this.spec.name} is a --task ${this.spec.task} model; use ${method}, not transcribe().`,
      );
    }
    if (!this.loaded) await this.load();
    const weights = this.model!;
    const { progress } = options;
    // The hint ends up on the audiocpp_cli command line, so what goes there is
    // a constant from ASR_LANGUAGES, never the caller's own string.
    const language = asrLanguage(options.language);

    const body: Record<string, unknown> = { task: "asr", audio: wavPath };
    if (language) body["language"] = language;
    const served = await this.serverRun(body, progress);
    if (served && typeof served.text === "string") {
      return transcriptFrom(served.text, served.language ?? null, served.segments ?? null);
    }

    const binary = await findBinary();
    if (binary === null) throw new ModelError("audiocpp_cli disappeared mid-transcription.");
    const tmp = await mkdtemp(join(tmpdir(), "audream-audiocpp-asr-"));
    try {
      const textOut = join(tmp, "transcript.txt");
      const segOut = join(tmp, "segments.json");
      const cmd = [
        binary,
        "--task", "asr",
        "--family", this.spec.family,
        "--model", weights,
        "--backend", backend(),
        "--audio", wavPath,
        "--text-out", textOut,
        "--segments-out", segOut,
        "--log",
      ];
      if (language) cmd.push("--language", language);
      progress?.(0.05, "Starting audio.cpp");
      const tail = await runChild(cmd, progress);
      let text: string;
      try {
        text = await readFile(textOut, "utf8");
      } catch {
        throw new ModelError(`audio.cpp finished but wrote no transcript.

${tail}`);
      }
      let segments: unknown = null;
      try {
        segments = JSON.parse(await readFile(segOut, "utf8"));
      } catch {
        // Optional detail; the text is the answer.
      }
      return transcriptFrom(text, null, segments);
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Ask the binary what this model's loader actually accepts.
   *
   * A development aid, not part of the model contract: `request_options` is
   * hand-written, and this is how you check it against reality without reading
   * audio.cpp's source.
   */
  async inspectOptions(): Promise<string> {
    await this.requireDeps();
    const weights = await this.weightsFile();
    if (weights === null) throw new ModelError("Download the weights first.");
    const binary = (await findBinary())!;
    return await runChild(
      [binary, "--inspect", "--family", this.spec.family, "--model", weights],
      undefined,
      120,
    );
  }
}

/** How often the CLI watchdog checks for cancellation and the deadline. */
const CHILD_WATCHDOG_MS = 500;
/** How long a killed child gets to exit before it is killed harder. */
const CHILD_KILL_GRACE_MS = 5_000;
/** The most of an unterminated line kept while waiting for its newline. A
 *  child that never prints one would otherwise grow the buffer forever. */
const CHILD_LINE_CAP = 64 * 1024;

/**
 * Run the child, forwarding progress and honouring cancellation.
 *
 * Cancellation matters more here than in an in-process model: an orphaned
 * audiocpp_cli keeps a GPU busy with nobody waiting on it, and the next queued
 * job then contends for VRAM the manager believes is free.
 *
 * Cancellation and the deadline are checked on a timer, not only when the
 * child prints something: a child that has gone silent — stuck loading, or
 * redrawing one progress line with bare `\r` — is exactly the one that needs
 * killing, and it is the one that never gives a line-driven check a turn.
 *
 * Exported for tests.
 */
export function runChild(
  cmd: string[],
  progress?: ProgressFn,
  timeoutS: number = GENERATE_TIMEOUT_S,
): Promise<string> {
  const handle = progress?.handle;
  const deadline = Date.now() + timeoutS * 1000;
  const recent: string[] = [];

  return new Promise<string>((resolve, reject) => {
    const child = spawn(cmd[0]!, cmd.slice(1), {
      windowsHide: true, // keeps a console window from flashing up per generation
      stdio: ["ignore", "pipe", "pipe"],
    });

    let failure: Error | null = null;
    let buffer = "";
    let exited = false;
    let hardKill: NodeJS.Timeout | null = null;

    const fail = (exc: Error): void => {
      if (failure) return;
      failure = exc;
      child.kill();
      // A child that ignores the polite signal still has to go: the GPU it
      // holds is the reason cancellation exists.
      hardKill = setTimeout(() => {
        if (!exited) child.kill("SIGKILL");
      }, CHILD_KILL_GRACE_MS);
      hardKill.unref();
    };

    const watchdog = setInterval(() => {
      if (handle?.cancelled) fail(new CancelledJob());
      else if (Date.now() >= deadline) {
        fail(new ModelError(`audio.cpp did not finish within ${timeoutS.toFixed(0)}s.`));
      }
    }, CHILD_WATCHDOG_MS);
    const stopTimers = (): void => {
      exited = true;
      clearInterval(watchdog);
      if (hardKill) clearTimeout(hardKill);
    };

    const onLine = (raw: string): void => {
      const line = raw.replace(/\s+$/, "");
      if (line) {
        recent.push(line);
        if (recent.length > 40) recent.splice(0, recent.length - 40);
      }
      if (handle?.cancelled) return fail(new CancelledJob());
      if (Date.now() >= deadline) {
        return fail(
          new ModelError(`audio.cpp did not finish within ${timeoutS.toFixed(0)}s.`),
        );
      }
      const frac = parseProgress(line);
      if (progress && frac !== null) {
        // Held inside the 5%-95% band the bracketing calls use, so the bar
        // never claims completion before the WAV is read.
        progress(0.05 + 0.9 * frac, "Sampling");
      }
    };

    // stderr is merged into stdout: audio.cpp writes progress to stderr and
    // metrics to stdout, and the error tail wants both interleaved.
    const feed = (chunk: Buffer): void => {
      buffer += chunk.toString("utf-8");
      // A bare \r ends a line too: progress bars redraw in place with it, and
      // splitting only on \n would hold a whole run of them as one "line".
      const lines = buffer.split(/\r\n|\r|\n/);
      buffer = lines.pop() ?? "";
      if (buffer.length > CHILD_LINE_CAP) buffer = buffer.slice(-CHILD_LINE_CAP);
      for (const line of lines) onLine(line);
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", feed);

    child.on("error", (exc) => {
      stopTimers();
      reject(new ModelError(`Could not run audio.cpp: ${exc}`));
    });

    child.on("close", (code) => {
      stopTimers();
      if (buffer) onLine(buffer);
      const tail = recent.slice(-20).join("\n");
      if (failure) return reject(failure);
      if (code !== 0) {
        // The one CLI failure with a fixable cause worth naming up front: the
        // engine package on disk has no backend for what we asked for. Telling
        // the user "exited with 1" and a DLL line leaves them with nothing to
        // do; the run never even reached the model.
        if (/backend requested but it is not registered/i.test(tail)) {
          const asked = /([A-Za-z0-9]+) backend requested/.exec(tail)?.[1] ?? "CUDA";
          return reject(
            new ModelError(
              `这台机器上的 audio.cpp 引擎没有 ${asked} 后端，所以一启动就退出了——不是模型坏了，也没有生成任何音频。\n\n` +
                `设置 → 模型与引擎 → 引擎模型 里重新装一次引擎（会按显卡自动挑 CUDA 包）；` +
                `想先用 CPU 跑一次，就在 desktop.env 里设 AUDREAM_AUDIOCPP_BACKEND=cpu（慢很多）。\n\n` +
                `${tail}`,
            ),
          );
        }
        return reject(new ModelError(`audio.cpp exited with code ${code}.\n\n${tail}`));
      }
      resolve(tail);
    });
  });
}

/**
 * Turn a hub's failures into something a user can act on. Trimmed version of
 * base.py's `_explain_hf_error`: only the cases this path can actually hit,
 * since audio.cpp weights are plain GGUF pulls.
 *
 * The location matters: on ModelScope the gated-HF advice is the wrong advice,
 * and "could not reach huggingface.co" would name the wrong host.
 */
function explainHfError(exc: unknown, spec: ModelSpec, location: WeightsLocation): string {
  const text = String(exc);
  const lowered = text.toLowerCase();
  const page = repoPageUrl(location);
  const host = location.source === "modelscope" ? "modelscope.cn" : (location.host ?? HF_HOST);
  if (
    text.includes("401") ||
    text.includes("403") ||
    lowered.includes("gated") ||
    lowered.includes("awaiting a review")
  ) {
    return (
      `${spec.name} 是受限（gated）模型：先在 ${page} 用你的账号接受许可，` +
      `再到设置里填 Hugging Face 访问令牌，然后重试。` +
      `\n\n(${text})`
    );
  }
  if (text.includes("404")) {
    return `${host} 上找不到 ${location.repo}，它可能改名或下架了。\n\n(${text})`;
  }
  if (
    lowered.includes("proxy") ||
    lowered.includes("connection") ||
    lowered.includes("econnrefused") ||
    lowered.includes("enotfound") ||
    lowered.includes("timed out") ||
    lowered.includes("fetch failed")
  ) {
    // Chinese in the source on purpose: this string is built here, with the
    // host interpolated, so it can never be a catalogue entry the runtime
    // translates. Half-translated text ("Check your network, 或 …") is what
    // the previous version produced on screen.
    return (
      `连不上 ${host}。检查网络，或在「设置 → 模型与引擎」里换一个下载源。` +
      `\n\n(${text})`
    );
  }
  return `下载失败：${text}`;
}

/** Interleaved s16le PCM -> channels-first float audio. */
export function fromPcm16(pcm: Buffer, channels: number): Audio {
  const frames = Math.floor(pcm.length / 2 / channels);
  const out: Audio = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channels; c++) {
      out[c]![f] = pcm.readInt16LE((f * channels + c) * 2) / 0x8000;
    }
  }
  return out;
}

/** What transcribe() answers: the words, and the language if the model said. */
export interface Transcript {
  text: string;
  language: string | null;
}

/**
 * Normalise a transcript. Qwen3-ASR prefixes its raw output with
 * `language English<asr_text>`; strip that and keep the language. A language
 * can also come from the runtime's own field or from the segments JSON.
 *
 * Exported for tests.
 */
export function transcriptFrom(raw: string, language: string | null, segments: unknown): Transcript {
  let text = raw.trim();
  let lang = language && language.trim() ? language.trim() : null;
  const tagged = /^language\s+([^<\n]+?)\s*<asr_text>/i.exec(text);
  if (tagged) {
    lang = lang ?? tagged[1]!.trim();
    text = text.slice(tagged[0].length).trim();
  }
  if (lang === null && segments && typeof segments === "object") {
    const found = findLanguage(segments);
    if (found) lang = found;
  }
  if (lang && /^none$/i.test(lang)) lang = null;
  return { text, language: lang };
}

function findLanguage(value: unknown, depth = 0): string | null {
  if (depth > 4 || value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const v of value) {
      const f = findLanguage(v, depth + 1);
      if (f) return f;
    }
    return null;
  }
  const rec = value as Record<string, unknown>;
  for (const key of ["language", "lang", "detected_language"]) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  for (const v of Object.values(rec)) {
    const f = findLanguage(v, depth + 1);
    if (f) return f;
  }
  return null;
}

/**
 * Language hints a transcription may carry, keyed by what a caller may send
 * (an ISO 639-1 code or the English name, any case) and valued by the code
 * passed to audio.cpp. The codes are Qwen3-ASR's own list, from audio.cpp's
 * `model_specs/qwen3_asr.json`. A lookup table rather than a pattern so the
 * argv only ever holds one of these literals.
 */
const ASR_LANGUAGES: Readonly<Record<string, string>> = Object.freeze({
  zh: "zh", chinese: "zh", en: "en", english: "en", yue: "yue", cantonese: "yue",
  ar: "ar", arabic: "ar", de: "de", german: "de", fr: "fr", french: "fr",
  es: "es", spanish: "es", pt: "pt", portuguese: "pt", id: "id", indonesian: "id",
  it: "it", italian: "it", ko: "ko", korean: "ko", ru: "ru", russian: "ru",
  th: "th", thai: "th", vi: "vi", vietnamese: "vi", ja: "ja", japanese: "ja",
  tr: "tr", turkish: "tr", hi: "hi", hindi: "hi", ms: "ms", malay: "ms",
  nl: "nl", dutch: "nl", sv: "sv", swedish: "sv", da: "da", danish: "da",
  fi: "fi", finnish: "fi", pl: "pl", polish: "pl", cs: "cs", czech: "cs",
  fil: "fil", filipino: "fil", fa: "fa", persian: "fa", el: "el", greek: "el",
  hu: "hu", hungarian: "hu", mk: "mk", macedonian: "mk", ro: "ro", romanian: "ro",
});

/** The audio.cpp language code for a caller's hint, or null for none.
 *  Throws for a hint that is not on the list. Exported for tests. */
export function asrLanguage(hint: string | null | undefined): string | null {
  const key = hint?.trim().toLowerCase() ?? "";
  if (key === "") return null;
  if (!Object.prototype.hasOwnProperty.call(ASR_LANGUAGES, key)) {
    throw new ModelError(`"${hint}" is not a supported transcription language.`);
  }
  return ASR_LANGUAGES[key]!;
}
