/**
 * Configuration, the data directory layout, and persisted settings.
 *
 * The on-disk shape (`settings.json`,
 * the directory names) is deliberately stable, so a data directory written
 * by an earlier version, including a pre-rename `~/.audream`, is picked up
 * unchanged.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  DEFAULT_PROFILE_ID,
  profileRoot,
  readRegistry,
  writeRegistry,
  type Registry,
} from "./profiles.js";
import { type AudioEndpoint, withEndpointDefaults } from "./endpoints/types.js";
import { enginesRoot, migrateEngines } from "./engines.js";
import { envVar } from "./env.js";
import { isUncPath } from "./pathGuards.js";
import type { DownloadSource } from "./models/hubSource.js";
import { DEFAULT_ACCELERATOR } from "./models/releaseInstall.js";

export const APP_NAME = "audream";
/** From server/package.json, which sits one level above both src/ and dist/,
 *  so the same relative path works under tsx, vitest and the built server. */
export const VERSION: string = (
  createRequire(import.meta.url)("../package.json") as { version: string }
).version;
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 17494;

export type OutputFormat = "wav" | "mp3" | "flac";
export type DeviceChoice = "auto" | "cuda" | "mps" | "cpu";
export type OtelSource = "env" | "settings" | "none";
export type LlmMode = "off" | "managed" | "external";

/**
 * Where artwork comes from, mirroring `LlmMode` because the choice is the
 * same one: nothing, something we install for you, or something you already
 * run. "off" is the default — artwork is a nicety, and a first launch should
 * not download an image model nobody asked for.
 */
export type ImageMode = "off" | "managed" | "external";

/**
 * Which API an external image endpoint speaks. There is no common standard the
 * way `/v1/chat/completions` is for text, so this is not detectable from the
 * base URL alone and has to be declared.
 *
 *   "openai"  — POST /v1/images/generations (OpenAI, LocalAI, most proxies)
 *   "a1111"   — POST /sdapi/v1/txt2img (Automatic1111, Forge, SD.Next)
 */
export type ImageApiKind = "openai" | "a1111";

/**
 * Where the audio.cpp runtime and its weights come from.
 *
 * Deliberately missing the `"off"` that `LlmMode` and `ImageMode` have: the
 * prompt assistant and cover art are niceties, but audio.cpp is the only
 * engine Audream generates audio with, so switching it off would leave the
 * app with nothing to do.
 *
 *   "managed"  — our own install under `<base>/bin/audiocpp`, weights under
 *                `<base>/models/audiocpp`. The default, and the whole of a
 *                normal user's experience: they never learn audio.cpp exists.
 *   "external" — an audio.cpp the user already runs. Points at their binary
 *                and, via `audiocpp_models_dir`, their models folder, so the
 *                two installs share one set of weights instead of each
 *                downloading its own.
 */
export type AudioCppMode = "managed" | "external";

/** One adapter the music composer stacks: a folder id and its strength. */
export interface LoraMountSetting {
  id: string;
  scale: number;
}

export interface SettingsData {
  output_format: OutputFormat;
  normalize_lufs: number | null;
  trim_silence: boolean;
  auto_unload_minutes: number;
  hf_token: string | null;
  /** Optional GitHub token. api.github.com allows 60 anonymous calls an hour
   *  and 5000 with a token; the engine tab is what spends them. */
  github_token: string | null;
  device: DeviceChoice;
  otel_endpoint: string;
  enabled_audiocpp_models: string[];
  audiocpp_mode: AudioCppMode;
  /** Which engine reads a score off a recording. See `ScoreEngine`. */
  score_engine: ScoreEngine;
  /** Which hub model downloads prefer: ModelScope (魔塔), Hugging Face, or
   *  Hugging Face through hf-mirror.com. A model published on one hub only
   *  ignores this — see models/hubSource.ts. */
  weights_source: DownloadSource;
  /** model id -> variant id (Q8, F16, ORIG…). A model with several
   *  quantisations stores which file to run; absent means "the entry's
   *  default", falling back to the largest file on disk. */
  model_variants: Record<string, string>;
  /** model id -> { component -> option id }: per-component precision for a
   *  package model (MiniMax Music 3). Absent means the whole-package precision. */
  model_mixes: Record<string, Record<string, string>>;
  /** Absolute path to the folder audio.cpp packages are installed under, or
   *  null for the managed default (`<base>/models/audiocpp`). Only meaningful
   *  in "external" mode — this is what lets Audream and a standalone
   *  audio.cpp see the same weights. */
  audiocpp_models_dir: string | null;
  /** model id → a folder outside Audream holding that model's weights, for
   *  models the user already has somewhere else (another audio.cpp install,
   *  a hand-made GGUF folder). Audream runs them in place: nothing is
   *  downloaded and nothing is deleted from here. See 设置 → 存储位置. */
  local_model_dirs: Record<string, string>;
  /**
   * The adapters the YuE2 composer stacks, in order.
   *
   * A list rather than one, because the engine stacks any number of them and
   * each carries its own strength: a style LoRA for the arrangement plus a
   * voice or instrument LoRA is the common case, and forcing one at a time
   * would make the two mutually exclusive. Ids are folder names under
   * `<data>/lora/yue2`; a mount whose folder has gone is ignored at render
   * time rather than failing it.
   */
  lora_yue2: LoraMountSetting[];
  /** The same, for ACE-Step. Not wired into a render yet — the shelf keeps the
   *  list so the choice survives instead of being retyped. */
  lora_ace: LoraMountSetting[];
  /**
   * A GitHub accelerator, e.g. `https://gh-proxy.com/` — the form that is
   * prepended to a github.com URL.
   *
   * Engine releases come from github.com, which some networks cannot reach at
   * all (this machine's hosts file points github.com at 127.0.0.1). Defaults to
   * the accelerated form, so a fresh install downloads its runtime without
   * anyone composing a link by hand; the engine page also shows the accelerated
   * link beside each release asset. Set to "" to go direct (or to another
   * proxy's prefix).
   */
  accelerator_prefix: string;
  /** Absolute path to the folder generated audio is written to, or null for
   *  the default (`<profile>/sounds`). Deliberately separate from
   *  `audiocpp_models_dir`: weights are large, replaceable and shared, while
   *  sounds are the user's own work — the two belong on different disks often
   *  enough that one setting cannot serve both. */
  sounds_dir: string | null;
  /** Which YuE2 quant the yue2.cpp engine loads and the picker downloads —
   *  one of `NATIVE_BACKBONES`' ids ("q8_0" by default). The same model at
   *  another precision; a 6 GB card cannot hold the BF16 one. */
  yue2_native_backbone: string;
  llm_mode: LlmMode;
  llm_model: string;
  llm_external_base_url: string;
  llm_external_model: string;
  llm_external_api_key: string | null;
  image_mode: ImageMode;
  image_model: string;
  image_external_kind: ImageApiKind;
  image_external_base_url: string;
  image_external_model: string;
  image_external_api_key: string | null;
  /** Queue artwork automatically when a music generation finishes. Off by
   *  default: the image model competes for the same VRAM as the audio model,
   *  and nobody's first render should get slower for a picture. */
  image_auto_artwork: boolean;
  /** Custom audio endpoints — other people's servers Audream sends requests
   *  to instead of running a model itself. Each is one model in the pickers.
   *  Not settable through PATCH /api/settings: it has its own routes, so a key
   *  can be kept without the client ever holding it. See endpoints/types.ts. */
  audio_endpoints: AudioEndpoint[];
  /**
   * When first-run setup was finished or skipped, as an ISO timestamp, or null
   * for a profile that has never seen it.
   *
   * A timestamp rather than a boolean because the interesting question later is
   * "which build did this person onboard under" — a `false` tells you nothing
   * when the wizard grows a step. Set on both Finish and Skip: the wizard must
   * never reappear on its own, and the dashboard's banner is what carries a
   * skipped setup forward instead. `""` clears it, the same convention
   * `sounds_dir` uses, which is how Settings' "Run setup again" works.
   */
  onboarded_at: string | null;
  /**
   * Ask once a day whether a newer version exists. On by default, and the one
   * request Audream makes on its own: it carries the version and the platform
   * and nothing else (see `updateCheck.ts`). Off means no request at all.
   */
  update_check: boolean;
  /**
   * `owner/name` of the GitHub repository whose releases are this build's
   * update source. Empty means no source: no check and no download, and the
   * settings page says so instead of failing a request every day.
   */
  update_repo: string | null;
  /**
   * Where a submitted report goes: an endpoint that takes one JSON POST and
   * delivers it (Web3Forms, a form-to-mail service, a relay of your own).
   * Empty means submitting is off, and the card can only copy the text.
   */
  feedback_endpoint: string;
  /**
   * The key that endpoint wants, if it wants one — Web3Forms' `access_key`, a
   * relay's shared secret. Sent in the POST body, never in a URL, and empty
   * for an endpoint that does not ask for one.
   */
  feedback_key: string;
  /**
   * How this profile makes sounds. "full": models on this machine, plus any
   * from elsewhere the user added. "simple": only models that run elsewhere;
   * nothing to download, and the settings for running models here are hidden.
   * Chosen at first run, switchable in Settings. See capabilities.ts.
   */
  setup: SetupMode;
  /** In the simple setup, also offer the models already installed here. */
  setup_include_local: boolean;
}

export type SetupMode = "full" | "simple";

/**
 * Which engine reads a score off a recording — the 谱子 icon on a sound.
 *
 * Two engines can, and they are not interchangeable: `audiocpp` runs the
 * SheetSage2 family it already ships weights for and the score is a thing to
 * read (a panel, MIDI, the piano roll); `yue2` runs the composer's own
 * transcriber, whose notation the composer accepts back as a request's score.
 * audio.cpp stays the default: it is the slower but thoroughly exercised path,
 * and a score to look at is what the panel was built for.
 */
export type ScoreEngine = "audiocpp" | "yue2";

const DEFAULT_SETTINGS: SettingsData = {
  output_format: "wav",
  normalize_lufs: -16.0,
  trim_silence: true,
  auto_unload_minutes: 10,
  hf_token: null,
  github_token: null,
  device: "auto",
  otel_endpoint: "",
  enabled_audiocpp_models: [],
  audiocpp_mode: "managed" as AudioCppMode,
  score_engine: "audiocpp" as ScoreEngine,
  weights_source: "modelscope",
  model_variants: {},
  model_mixes: {},
  audiocpp_models_dir: null,
  local_model_dirs: {} ,
  lora_yue2: [],
  lora_ace: [],
  accelerator_prefix: DEFAULT_ACCELERATOR,
  sounds_dir: null,
  yue2_native_backbone: "q8_0",
  llm_mode: "off",
  llm_model: "qwen3-1.7b",
  llm_external_base_url: "",
  llm_external_model: "",
  llm_external_api_key: null,
  image_mode: "off",
  image_model: "sd-turbo",
  image_external_kind: "openai",
  image_external_base_url: "",
  image_external_model: "",
  image_external_api_key: null,
  image_auto_artwork: false,
  audio_endpoints: [],
  onboarded_at: null,
  // This fork publishes its own releases, so the feed is this repository. The
  // daily ask is one request for `latest.json` through the mirrors below; it
  // carries no data about the install, and the setting turns it off. `AUDREAM_
  // UPDATE_URL` still overrides it, `AUDREAM_UPDATE_REPO` still moves it.
  update_check: true,
  update_repo: "Dimfantasy/Audream",
  // The maintainer's 企业微信 group robot. A group webhook is a public
  // identifier by design — anyone who unpacks this build can read it — and the
  // worst it buys is a message in that group; rotating it in 企业微信 is the
  // whole remedy. Empty disables submitting.
  feedback_endpoint:
    "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=d3e26cb0-e5c4-4763-8dd1-42c2a89b7f30",
  feedback_key: "",
  setup: "full",
  setup_include_local: false,
};

/** Every key a client is allowed to set, so an unknown field is ignored rather
 *  than persisted into settings.json where it would linger forever. */
const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof SettingsData)[];

export interface PublicSettings {
  data_dir: string;
  hf_token_set: boolean;
  github_token_set: boolean;
  output_format: OutputFormat;
  normalize_lufs: number | null;
  trim_silence: boolean;
  auto_unload_minutes: number;
  device: DeviceChoice;
  otel_endpoint: string;
  enabled_audiocpp_models: string[];
  audiocpp_mode: AudioCppMode;
  /** Which engine reads a score off a recording. See `ScoreEngine`. */
  score_engine: ScoreEngine;
  /** The hub preference actually in force, and where it points. */
  weights_source: DownloadSource;
  /** model id -> variant id, as the user picked them. */
  model_variants: Record<string, string>;
  /** model id -> { component -> option id }: per-component precision for a
   *  package model (MiniMax Music 3). Absent means the whole-package precision. */
  model_mixes: Record<string, Record<string, string>>;
  /** Always the path actually in force, resolved — never null — so the UI can
   *  show where weights land without repeating the default here. */
  audiocpp_models_dir: string;  /** model id → the outside folder its weights are read from, as saved. Empty
   *  for every model Audream downloaded itself. */
  local_model_dirs: Record<string, string>;
  /** The accelerator prefix in force, or "" when none is set. */
  accelerator_prefix: string;
  /** Always the path actually in force, resolved — never null — so the UI can
   *  show where sounds land without repeating the default here. */
  sounds_dir: string;
  llm_mode: LlmMode;
  llm_model: string;
  llm_external_base_url: string;
  llm_external_model: string;
  llm_external_api_key_set: boolean;
  image_mode: ImageMode;
  image_model: string;
  image_external_kind: ImageApiKind;
  image_external_base_url: string;
  image_external_model: string;
  image_external_api_key_set: boolean;
  image_auto_artwork: boolean;
  onboarded_at: string | null;
  update_check: boolean;
  update_repo: string | null;
  feedback_endpoint: string;
  feedback_key: string;
  setup: SetupMode;
  setup_include_local: boolean;
}

/**
 * How many adapters one render may stack.
 *
 * The engine has no limit of its own, but every mounted adapter is a merge of
 * its tensors into the backbone at load time — four is already seconds of
 * start-up per render, and stacking more styles mostly muddles them.
 */
export const MAX_LORA_MOUNTS = 4;

/** A mount list as the renderer reads it: known ids, sane strengths, no repeat. */
export function mountList(value: unknown): LoraMountSetting[] {
  if (!Array.isArray(value)) return [];
  const out: LoraMountSetting[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const id = (item as { id?: unknown }).id;
    if (typeof id !== "string" || !id.trim()) continue;
    if (out.some((mount) => mount.id === id)) continue;
    const raw = (item as { scale?: unknown }).scale;
    const scale = typeof raw === "number" && Number.isFinite(raw) ? Math.min(4, Math.max(0, raw)) : 1;
    out.push({ id: id.trim(), scale });
    if (out.length >= MAX_LORA_MOUNTS) break;
  }
  return out;
}

export class Settings {
  output_format: OutputFormat = DEFAULT_SETTINGS.output_format;
  normalize_lufs: number | null = DEFAULT_SETTINGS.normalize_lufs;
  trim_silence: boolean = DEFAULT_SETTINGS.trim_silence;
  auto_unload_minutes: number = DEFAULT_SETTINGS.auto_unload_minutes;
  hf_token: string | null = DEFAULT_SETTINGS.hf_token;
  github_token: string | null = DEFAULT_SETTINGS.github_token;
  device: DeviceChoice = DEFAULT_SETTINGS.device;
  otel_endpoint: string = DEFAULT_SETTINGS.otel_endpoint;
  enabled_audiocpp_models: string[] = [];
  audiocpp_mode: AudioCppMode = DEFAULT_SETTINGS.audiocpp_mode;
  score_engine: ScoreEngine = DEFAULT_SETTINGS.score_engine;
  weights_source: DownloadSource = DEFAULT_SETTINGS.weights_source;
  model_variants: Record<string, string> = {};
  model_mixes: Record<string, Record<string, string>> = {};
  audiocpp_models_dir: string | null = DEFAULT_SETTINGS.audiocpp_models_dir;
  local_model_dirs: Record<string, string> = {};
  lora_yue2: LoraMountSetting[] = [];
  lora_ace: LoraMountSetting[] = [];
  accelerator_prefix: string = DEFAULT_SETTINGS.accelerator_prefix;
  sounds_dir: string | null = DEFAULT_SETTINGS.sounds_dir;
  yue2_native_backbone: string = DEFAULT_SETTINGS.yue2_native_backbone;
  llm_mode: LlmMode = DEFAULT_SETTINGS.llm_mode;
  llm_model: string = DEFAULT_SETTINGS.llm_model;
  llm_external_base_url: string = DEFAULT_SETTINGS.llm_external_base_url;
  llm_external_model: string = DEFAULT_SETTINGS.llm_external_model;
  llm_external_api_key: string | null = DEFAULT_SETTINGS.llm_external_api_key;
  image_mode: ImageMode = DEFAULT_SETTINGS.image_mode;
  image_model: string = DEFAULT_SETTINGS.image_model;
  image_external_kind: ImageApiKind = DEFAULT_SETTINGS.image_external_kind;
  image_external_base_url: string = DEFAULT_SETTINGS.image_external_base_url;
  image_external_model: string = DEFAULT_SETTINGS.image_external_model;
  image_external_api_key: string | null = DEFAULT_SETTINGS.image_external_api_key;
  image_auto_artwork: boolean = DEFAULT_SETTINGS.image_auto_artwork;
  audio_endpoints: AudioEndpoint[] = [];
  onboarded_at: string | null = DEFAULT_SETTINGS.onboarded_at;
  update_check: boolean = DEFAULT_SETTINGS.update_check;
  update_repo: string | null = DEFAULT_SETTINGS.update_repo;
  feedback_endpoint: string = DEFAULT_SETTINGS.feedback_endpoint;
  feedback_key: string = DEFAULT_SETTINGS.feedback_key;
  setup: SetupMode = DEFAULT_SETTINGS.setup;
  setup_include_local: boolean = DEFAULT_SETTINGS.setup_include_local;

  constructor(data: Partial<SettingsData> = {}) {
    Object.assign(this, DEFAULT_SETTINGS, {
      // Fresh containers: the DEFAULT_SETTINGS literal is shared, and
      // assigning it would give every Settings instance the same object to
      // write into.
      enabled_audiocpp_models: [],
      audio_endpoints: [],
      model_variants: {},
    });
    for (const key of SETTING_KEYS) {
      const value = data[key];
      if (value !== undefined) (this as Record<string, unknown>)[key] = value;
    }
    // Before the shelf stacked adapters, a YuE2 LoRA was one id and one scale.
    // A stored single selection is carried over as a one-entry list rather than
    // silently dropped — this build replaced the fields, not the feature.
    const legacy = data as Record<string, unknown>;
    if (typeof legacy.lora_yue2 === "string") {
      const id = legacy.lora_yue2.trim();
      const scale = typeof legacy.lora_yue2_scale === "number" ? legacy.lora_yue2_scale : 1;
      this.lora_yue2 = id ? [{ id, scale }] : [];
    }
    this.lora_yue2 = mountList(this.lora_yue2);
    this.lora_ace = mountList(this.lora_ace);
    if (Array.isArray(this.audio_endpoints)) {
      this.audio_endpoints = this.audio_endpoints.map(withEndpointDefaults);
    }
    // A model folder on a network share would make Windows contact that host —
    // and hand it the signed-in user's credentials — the first time anything
    // stats it, and every download after that would write there. These fields
    // only ever name a local folder, so a share is dropped instead of honoured;
    // the managed default takes over. `sounds_dir` already refuses one at the
    // route, this is the same rule for the two weight folders.
    if (this.audiocpp_models_dir && isUncPath(this.audiocpp_models_dir)) {
      this.audiocpp_models_dir = null;
    }
    for (const [id, dir] of Object.entries(this.local_model_dirs ?? {})) {
      if (typeof dir === "string" && isUncPath(dir)) delete this.local_model_dirs[id];
    }
  }

  /**
   * The settings the API is allowed to return.
   *
   * `hf_token` is deliberately absent — only the boolean `hf_token_set` — so a
   * token pasted into the app can never be read back out of it.
   */
  public(paths: Paths): PublicSettings {
    return {
      data_dir: paths.root,
      hf_token_set: Boolean(this.hf_token || process.env.HF_TOKEN),
      github_token_set: Boolean(this.github_token || process.env.GITHUB_TOKEN),
      output_format: this.output_format,
      normalize_lufs: this.normalize_lufs,
      trim_silence: this.trim_silence,
      auto_unload_minutes: this.auto_unload_minutes,
      device: this.device,
      otel_endpoint: this.otel_endpoint,
      enabled_audiocpp_models: [...this.enabled_audiocpp_models],
      audiocpp_mode: this.audiocpp_mode,
      score_engine: this.score_engine,
      weights_source: this.weights_source,
      model_variants: { ...this.model_variants },
      model_mixes: Object.fromEntries(
        Object.entries(this.model_mixes).map(([id, mix]) => [id, { ...mix }]),
      ),
      audiocpp_models_dir: this.effectiveAudiocppModelsDir(paths),
      local_model_dirs: { ...this.local_model_dirs },
      accelerator_prefix: this.accelerator_prefix,
      // `paths.sounds` already has the override folded in — reading it back
      // here rather than re-resolving keeps one answer to "where do sounds go".
      sounds_dir: paths.sounds,
      llm_mode: this.llm_mode,
      llm_model: this.llm_model,
      llm_external_base_url: this.llm_external_base_url,
      llm_external_model: this.llm_external_model,
      llm_external_api_key_set: Boolean(this.llm_external_api_key),
      image_mode: this.image_mode,
      image_model: this.image_model,
      image_external_kind: this.image_external_kind,
      image_external_base_url: this.image_external_base_url,
      image_external_model: this.image_external_model,
      image_external_api_key_set: Boolean(this.image_external_api_key),
      image_auto_artwork: this.image_auto_artwork,
      onboarded_at: this.onboarded_at,
      update_check: this.update_check,
      update_repo: this.update_repo,
      feedback_endpoint: this.feedback_endpoint,
      feedback_key: this.feedback_key,
      setup: this.setup,
      setup_include_local: this.setup_include_local,
    };
  }

  /** The endpoint actually in force, and where it came from. The env var wins
   *  so a deployment can force an endpoint the app UI cannot override. */
  effectiveOtelEndpoint(): [string | null, OtelSource] {
    const env = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    if (env) return [env, "env"];
    if (this.otel_endpoint) return [this.otel_endpoint, "settings"];
    return [null, "none"];
  }

  /**
   * The folder audio.cpp packages live in.
   *
   * The managed default is a subdirectory of `models/` rather than `models/`
   * itself because `models/` also holds the LLM, image and Hugging Face cache
   * trees — handing audio.cpp the parent would put its package manager in
   * charge of all of them.
   *
   * An override only takes effect in "external" mode: a stale path left in
   * settings.json must not send a managed install off to a folder the user
   * has since stopped sharing.
   */
  effectiveAudiocppModelsDir(paths: Paths): string {
    // No mode gate any more: the 本地/外部 switch was removed from the UI as
    // "没什么用" (2026-11-29) — a folder that the user typed in and can see in
    // 存储位置 is the whole answer, and a hidden second switch deciding whether
    // it counts is exactly the kind of setting nobody could reason about.
    if (this.audiocpp_models_dir) {
      return this.audiocpp_models_dir;
    }
    return join(paths.models, "audiocpp");
  }

  effectiveHfToken(): string | null {
    return (
      this.hf_token || process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN || null
    );
  }

  /** The token to send to api.github.com, or null for an anonymous call. */
  effectiveGithubToken(): string | null {
    return this.github_token || process.env.GITHUB_TOKEN || null;
  }

  toJSON(): SettingsData {
    return {
      output_format: this.output_format,
      normalize_lufs: this.normalize_lufs,
      trim_silence: this.trim_silence,
      auto_unload_minutes: this.auto_unload_minutes,
      hf_token: this.hf_token,
      github_token: this.github_token,
      device: this.device,
      otel_endpoint: this.otel_endpoint,
      enabled_audiocpp_models: this.enabled_audiocpp_models,
      audiocpp_mode: this.audiocpp_mode,
      score_engine: this.score_engine,
      weights_source: this.weights_source,
      model_variants: this.model_variants,
      model_mixes: this.model_mixes,
      audiocpp_models_dir: this.audiocpp_models_dir,
      local_model_dirs: this.local_model_dirs,
      lora_yue2: this.lora_yue2.map((mount) => ({ ...mount })),
      lora_ace: this.lora_ace.map((mount) => ({ ...mount })),
      accelerator_prefix: this.accelerator_prefix,
      sounds_dir: this.sounds_dir,
      yue2_native_backbone: this.yue2_native_backbone,
      llm_mode: this.llm_mode,
      llm_model: this.llm_model,
      llm_external_base_url: this.llm_external_base_url,
      llm_external_model: this.llm_external_model,
      llm_external_api_key: this.llm_external_api_key,
      image_mode: this.image_mode,
      image_model: this.image_model,
      image_external_kind: this.image_external_kind,
      image_external_base_url: this.image_external_base_url,
      image_external_model: this.image_external_model,
      image_external_api_key: this.image_external_api_key,
      image_auto_artwork: this.image_auto_artwork,
      audio_endpoints: this.audio_endpoints,
      onboarded_at: this.onboarded_at,
      update_check: this.update_check,
      update_repo: this.update_repo,
      feedback_endpoint: this.feedback_endpoint,
      feedback_key: this.feedback_key,
      setup: this.setup,
      setup_include_local: this.setup_include_local,
    };
  }
}

/**
 * Adopt the database file from before the rename.
 *
 * The library lived in `soundbox.db`; the file is now `audream.db`. Renaming
 * it once — with its `-wal`/`-shm` companions, or SQLite would not find the
 * committed pages — keeps every profile, sound and setting working with no
 * migration step. A `soundbox.db` left beside it later (an old build run
 * again) is ignored rather than merged, because merging two libraries is not
 * something this can guess at.
 */
function adoptLegacyDb(db: string): void {
  const legacy = join(dirname(db), "soundbox.db");
  if (existsSync(db) || !existsSync(legacy)) return;
  for (const suffix of ["", "-wal", "-shm"]) {
    const from = legacy + suffix;
    if (existsSync(from)) renameSync(from, db + suffix);
  }
}

export class Paths {
  /**
   * The install root — `~/.audream` (or a pre-rename `~/.audream`), or `--data-dir`.
   *
   * Shared by every profile, and the home of the things that are expensive to
   * have twice: `models/` (weights, tens of gigabytes) and `bin/` (the
   * audio.cpp and llama.cpp runtimes). See `profiles.ts`.
   */
  readonly base: string;
  /** The active profile's own directory: its library, its settings. Equal to
   *  `base` for the default profile, which is what makes an install that
   *  predates profiles work unchanged. */
  readonly root: string;
  readonly db: string;
  /**
   * Where generated audio is written and read back.
   *
   * `<root>/sounds` unless `sounds_dir` in settings says otherwise. Overridable
   * on its own, separately from `models`, because the two have opposite
   * shapes: weights are bulk that a user may want on a big scratch disk and
   * can always re-download, while sounds are the only irreplaceable thing here
   * and belong wherever their backups already run.
   */
  readonly sounds: string;
  /** `<root>/sounds` regardless of the override — what "reset" means, and what
   *  the settings field shows as its placeholder. */
  readonly defaultSounds: string;
  readonly cache: string;
  /**
   * Imported media that is not audio: today, the reference video a story is
   * being scored to.
   *
   * Its own directory rather than `sounds/` because it is not a sound — it has
   * no peaks, no model, no library entry, and a `.mp4` sitting among the takes
   * would show up in every "all audio" listing that walks that folder.
   */
  readonly media: string;
  /**
   * Where every engine lives — `audiocpp/<version>`, `llama/<build>`,
   * `sd/<build>`, `espeak/`, `yue2-cpp/`, `hotstep/`, `hotstep-caption/`.
   *
   * Next to the program (`<install>/tools`) for a desktop install, so engines
   * travel with the app rather than with the weights, and so the "download it
   * yourself" folder the engine page prints is the folder resolution actually
   * reads. A checkout has no install root and falls back to `<base>/bin`.
   * `migrateEngines()` moves an older layout here on start — see `engines.ts`.
   */
  readonly engines: string;
  readonly models: string;
  /** Generated cover art and voice avatars. Its own directory rather than a
   *  corner of `sounds/`: these are derived, disposable, and a user clearing
   *  artwork should never risk the audio it was made for. */
  readonly artwork: string;
  readonly settingsFile: string;

  constructor(root: string, base: string = root, soundsDir?: string | null) {
    this.base = base;
    this.root = root;
    this.db = join(root, "audream.db");
    adoptLegacyDb(this.db);
    this.defaultSounds = join(root, "sounds");
    // `resolve` rather than the raw string: everything downstream compares and
    // joins against this, and a relative path in settings.json would otherwise
    // mean whatever the server's working directory happened to be that launch.
    this.sounds = soundsDir?.trim() ? resolve(soundsDir.trim()) : this.defaultSounds;
    this.cache = join(root, "cache");
    // Under `base`, not `root` — a profile switch must not orphan the weights
    // or send the next generation off to download them again.
    this.media = join(root, "media");
    this.models = join(base, "models");
    this.engines = enginesRoot(base, desktopInstallRoot());
    this.artwork = join(root, "artwork");
    this.settingsFile = join(root, "settings.json");
  }

  ensure(): void {
    for (const dir of [
      this.base,
      this.root,
      this.sounds,
      this.cache,
      this.models,
      this.media,
      this.artwork,
      this.engines,
    ]) {
      mkdirSync(dir, { recursive: true });
    }
    // One rule for engines, enforced rather than assumed: an older build left
    // them under `<base>/bin`, so they are moved next to the program the first
    // time it starts. Doing it here means every later resolver sees one tree.
    migrateEngines(this.base, desktopInstallRoot());
  }
}

/** The data directory names from before the rename to Audream, newest first. */
export const LEGACY_APP_NAMES = ["mirli", "soundbox"] as const;

/**
 * The folder this desktop install lives in — the one holding `Audream.exe`
 * beside (or a few levels above) the `node` binary running this server.
 *
 * Null when we are not running out of an install: a checkout (`node
 * server/dist/cli.js`), a test run, or a plain `node` from PATH. "Next to the
 * program" would then mean the Node toolchain's own folder, which is nobody's
 * idea of a data directory, and the engine root would point outside the app.
 *
 * The walk upwards exists for launchers that keep their own Node: `scripts\
 * start.ps1` runs `tools\node22\node.exe`, three folders below the install
 * root, and the engine root (`<install>\tools`) has to be found from there too.
 * Bounded to a few levels so a system Node under `C:\Program Files\nodejs`
 * cannot walk up to a stray `Audream.exe` somewhere on C:.
 */
export function desktopInstallRoot(nodePath: string = process.execPath): string | null {
  // The bundled Node lives inside the install (`tools\node22\node.exe`), so the
  // walk below finds `D:\Audream` for a test run too — and then every test that
  // reads a default path lands in the user's real library. Tests set this to
  // pretend they are a checkout; nothing else should.
  if (envVar("AUDREAM_NO_DESKTOP_INSTALL") === "1") return null;
  let dir = dirname(nodePath);
  const exe = process.platform === "win32" ? "Audream.exe" : "Audream";
  for (let level = 0; level < 4; level += 1) {
    if (existsSync(join(dir, exe))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * `AUDREAM_DATA_DIR` (or an older `MIRLI_DATA_DIR` / `SOUNDBOX_DATA_DIR`) if
 * set; else `<install>\data` for a desktop install; else `~/.audream`. An
 * install from before the rename keeps using its `~/.mirli` (or
 * `~/.soundbox`) until a `~/.audream` exists. Nothing is moved: the folder
 * holds the library, every WAV and the models (which a standalone audio.cpp
 * may share).
 */
export function defaultDataDir(home: string = homedir()): string {  const explicit = envVar("AUDREAM_DATA_DIR");
  if (explicit) return explicit;
  // A desktop install keeps everything under the folder the user picked in the
  // installer: choosing D: for the program has to put the library, the sounds
  // and the weights there too, or every path in 设置 → 存储 quietly says C:.
  // Safe with the uninstaller: it removes the files it installed (plus an
  // empty `$INSTDIR`), so `data\` survives a reinstall.
  const install = desktopInstallRoot();
  if (install) return join(install, "data");
  const current = join(home, `.${APP_NAME}`);
  if (existsSync(current)) return current;
  for (const name of LEGACY_APP_NAMES) {
    const legacy = join(home, `.${name}`);
    if (existsSync(legacy)) return legacy;
  }
  return current;
}

/**
 * Give a fresh desktop install the curated model list.
 *
 * The installer ships `patches/models/custom.json` as `app\server\seed\
 * custom.json`: the models we actually recommend (every voice/music/sfx family
 * we run here) plus the hidden entries that suppress the shipped rows they
 * supersede. Copied into `<data>\models\custom.json` on first start, because
 * the server reads that file and nothing else — a fresh machine would
 * otherwise show only the handful in the built-in catalogue.
 *
 * Written once: the marker stops "I deleted those models" from undoing itself
 * on the next launch, and an existing custom.json is never overwritten.
 */
export function seedCustomCatalog(
  modelsDir: string,
  install: string | null = desktopInstallRoot(),
): void {
  const target = join(modelsDir, "custom.json");
  const marker = join(modelsDir, ".custom-seeded");
  if (existsSync(target) || existsSync(marker)) return;
  if (!install) return;
  const seed = join(install, "app", "server", "seed", "custom.json");
  if (!existsSync(seed)) return;
  try {
    copyFileSync(seed, target);
    writeFileSync(marker, `${new Date().toISOString()}\n`, "utf-8");
  } catch (exc) {
    // A read-only install (or a full disk) must not stop the server: without
    // the seed the app still runs, just with the built-in catalogue only.
    console.warn(
      `seed catalog: could not write ${target} — ${exc instanceof Error ? exc.message : String(exc)}`,
    );
  }
}

/**
 * Bring entries an earlier seed wrote up to the current wording.
 *
 * `seedCustomCatalog` writes once, so a machine that has already started keeps
 * the copy it got — including a description that advertised the audio.cpp
 * engine for YuE2 after that path was dropped. Only the exact seeded sentence
 * is touched: anything the user edited is left alone.
 */
export function refreshSeededEntries(modelsDir: string): void {
  const target = join(modelsDir, "custom.json");
  if (!existsSync(target)) return;
  let catalog: { models?: { id?: string; description?: string }[] };
  try {
    catalog = JSON.parse(readFileSync(target, "utf-8")) as typeof catalog;
  } catch {
    return;
  }
  const entry = (catalog.models ?? []).find((m) => m.id === "hf-yue2-3b");
  if (!entry || typeof entry.description !== "string") return;
  // Both the two-engine sentence and the English one that replaced it for a
  // day: either way the text predates "this model runs on yue2.cpp only".
  const stale =
    entry.description.includes("Two engines: yue2.cpp") ||
    entry.description.includes("on the native yue2.cpp engine");
  if (!stale) return;
  entry.description =
    "用风格 + 歌词生成完整歌曲，跑在 yue2.cpp 专用引擎上：先生成一份可读可改的 ABC 乐谱，" +
    "再按乐谱演唱，并把乐谱一起返回。权重来自 Serveurperso/YuE2-GGUF" +
    "（BF16 / Q8_0 / Q6_K / Q5_K_M 主干 + F32 VAE），在模型行里下载。" +
    "CC BY-NC 4.0：非商用；个人创作者可凭 YuE2 自己的豁免把作品变现，公司需向 M·A·P 取得授权。";
  try {
    writeFileSync(target, `${JSON.stringify(catalog, null, 2)}\n`, "utf-8");
  } catch (exc) {
    console.warn(
      `seed catalog: could not refresh ${target} — ${exc instanceof Error ? exc.message : String(exc)}`,
    );
  }
}

/**
 * Curated fields a build owns, merged into the copy a machine already has.
 *
 * `seedCustomCatalog` writes `custom.json` once, so a catalogue added to the
 * installer never reaches an install that has started before — which is how
 * `instrumental_default_s` would have shipped to nobody. The model editor
 * cannot change these two, so taking them from the seed cannot overwrite a
 * user's decision: they are curation, like the description above.
 */
function mergeSeedStructure(modelsDir: string, install: string | null): void {
  if (!install) return;
  const seedPath = join(install, "app", "server", "seed", "custom.json");
  const target = join(modelsDir, "custom.json");
  if (!existsSync(seedPath) || !existsSync(target)) return;

  type Entry = { id?: string; auto_duration?: unknown; instrumental_default_s?: unknown };
  let seed: { models?: Entry[] };
  let catalog: { models?: Entry[] };
  try {
    seed = JSON.parse(readFileSync(seedPath, "utf-8")) as typeof seed;
    catalog = JSON.parse(readFileSync(target, "utf-8")) as typeof catalog;
  } catch {
    return;
  }

  const wanted = new Map((seed.models ?? []).filter((m) => m.id).map((m) => [m.id!, m]));
  let changed = false;
  for (const entry of catalog.models ?? []) {
    const source = entry.id ? wanted.get(entry.id) : undefined;
    if (!source) continue;
    for (const field of ["auto_duration", "instrumental_default_s"] as const) {
      const next = source[field];
      if (next === undefined || next === null) continue;
      if (entry[field] === next) continue;
      entry[field] = next;
      changed = true;
    }
  }
  if (!changed) return;
  try {
    writeFileSync(target, `${JSON.stringify(catalog, null, 2)}\n`, "utf-8");
  } catch (exc) {
    console.warn(
      `seed catalog: could not merge curated fields into ${target} — ${
        exc instanceof Error ? exc.message : String(exc)
      }`,
    );
  }
}

export class Config {
  /**
   * Not `readonly`: switching profile replaces this in place.
   *
   * Everything that needs a directory — the file routes, the LLM and image
   * services, the service's own audio paths — reads `config.paths.x` at call
   * time and holds the `Config`, not the `Paths`. Swapping the field is
   * therefore the whole of a switch for them, where handing out a new `Config`
   * would leave every one of those holders pointing at the old profile.
   */
  paths: Paths;
  settings: Settings;
  /** The install root, fixed for the process — `paths.base` follows it. */
  readonly base: string;
  /** Id of the profile currently in force. See `profiles.ts`. */
  profile: string;

  constructor(dataDir?: string, profileId?: string) {
    this.base = dataDir ?? defaultDataDir();
    const registry = readRegistry(this.base);
    // An explicit `--profile` wins over the persisted active one, and an id
    // that names nothing falls back rather than starting the server against a
    // directory the user cannot see in the list.
    const wanted = profileId ?? registry.active;
    this.profile = registry.profiles.some((p) => p.id === wanted) ? wanted : DEFAULT_PROFILE_ID;
    this.paths = new Paths(profileRoot(this.base, this.profile), this.base);
    this.paths.ensure();
    seedCustomCatalog(this.paths.models);
    refreshSeededEntries(this.paths.models);
    // The seed lives beside the program, not in the data directory.
    mergeSeedStructure(this.paths.models, desktopInstallRoot());
    this.settings = this.loadSettings();
    // Settings live inside `paths`, so the first build cannot know about the
    // `sounds_dir` they carry. Rebuilding once they are loaded is what folds
    // the override in — cheap, and it keeps `Paths` a plain value object.
    this.rebuildPaths();
    // Keep the HF cache inside our own data directory so "uninstalling" is
    // deleting one folder. Only set when unset — an explicit HF_HOME in the
    // environment is the user's choice and outranks ours.
    if (!process.env.HF_HOME) process.env.HF_HOME = this.paths.models;
  }

  /** Re-derive `paths` from the current profile and the current `sounds_dir`,
   *  creating any directory that does not exist yet. */
  private rebuildPaths(): void {
    this.paths = new Paths(
      profileRoot(this.base, this.profile),
      this.base,
      this.settings.sounds_dir,
    );
    this.paths.ensure();
  }

  private loadSettings(): Settings {
    if (!existsSync(this.paths.settingsFile)) {
      const settings = new Settings();
      this.writeSettings(settings);
      return settings;
    }
    try {
      const raw = readFileSync(this.paths.settingsFile, "utf-8");
      return new Settings(JSON.parse(raw) as Partial<SettingsData>);
    } catch {
      // A corrupt settings file must not stop the server from starting. Fall
      // back to defaults in memory without overwriting — the bad file is
      // better evidence for the user than a silently reset one.
      return new Settings();
    }
  }

  private writeSettings(settings: Settings): void {
    // Temp-file-then-rename: a crash mid-write leaves the old settings intact
    // rather than a truncated file that fails to parse on next start.
    const tmp = `${this.paths.settingsFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(settings.toJSON(), null, 2), "utf-8");
    renameSync(tmp, this.paths.settingsFile);
  }

  /**
   * Apply a partial settings patch and persist it.
   *
   * `undefined` and `null` values are skipped rather than written, matching the
   * Python behaviour: PATCH bodies omit fields they don't mean to change, and
   * a serialiser that turns "omitted" into `null` must not clear the token.
   */
  updateSettings(patch: Partial<SettingsData>): Settings {
    for (const key of SETTING_KEYS) {
      const value = patch[key];
      if (value === undefined || value === null) continue;
      // "" is how a client asks for the default back — `updateSettings` drops
      // nulls, so an empty string is the only way to say it. Normalised here
      // rather than stored, so settings.json never holds a blank path.
      if (key === "sounds_dir" && typeof value === "string" && !value.trim()) {
        this.settings.sounds_dir = null;
        continue;
      }
      // Same convention, for the opposite reason: "" is how Settings' "Run
      // setup again" un-onboards a profile, since a null would be dropped
      // before it ever reached here.
      if (key === "onboarded_at" && typeof value === "string" && !value.trim()) {
        this.settings.onboarded_at = null;
        continue;
      }
      // A mount list arrives from a form, so it is normalised here: an unknown
      // shape, a repeated id or a strength outside the slider's range must not
      // reach a render.
      if (key === "lora_yue2" || key === "lora_ace") {
        this.settings[key] = mountList(value);
        continue;
      }
      Object.assign(this.settings, { [key]: value });
    }
    this.writeSettings(this.settings);
    if ("sounds_dir" in patch) this.rebuildPaths();
    return this.settings;
  }

  /* ----------------------------------------------------------- profiles */

  registry(): Registry {
    return readRegistry(this.base);
  }

  /**
   * Point this config at another profile: new directories, its own settings.
   *
   * Only the config half of a switch. The live database, the enabled-model
   * list and the LLM/image engines are the service's to reconcile — see
   * `AudreamService.switchProfile`, which is the method callers should use.
   */
  useProfile(id: string): void {
    const registry = readRegistry(this.base);
    if (!registry.profiles.some((p) => p.id === id)) {
      throw new Error(`no such profile: ${id}`);
    }
    this.profile = id;
    this.paths = new Paths(profileRoot(this.base, id), this.base);
    this.paths.ensure();
    this.settings = this.loadSettings();
    // The new profile has its own settings.json and so its own `sounds_dir`.
    this.rebuildPaths();
    writeRegistry(this.base, { ...registry, active: id });
  }
}

let _config: Config | null = null;

export function setConfig(config: Config): void {
  _config = config;
}

export function getConfig(): Config {
  if (_config === null) _config = new Config();
  return _config;
}
