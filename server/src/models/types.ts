/**
 * What `ModelManager` and `service.ts` require of a model, whatever runs it.
 *
 * Only the part the service actually uses, which is smaller than
 * `AudioCppModel` itself:
 *
 *   describe() / status()      what the Models page and pickers show
 *   loaded / load() / unload() readiness, and the residency dance
 *   generate() and friends     the four task methods, one per surface
 *
 * All four task methods are required even though no model does more than one
 * of them. Making them optional would push a `?.` or a cast onto every call
 * site in `service.ts`, to guard against a case that cannot happen: the
 * service has already refused on `info.task` by then. An implementation whose
 * task this isn't throws a sentence saying so, which is a better failure than
 * "generate is not a function" either way.
 *
 * `EditSpec` and `ProgressFn` are imported from the audio.cpp adapter rather
 * than redeclared here. They were defined there first and every caller already
 * names them from there; a type-only import is erased at build time, so this
 * costs no cycle, and one definition means the two adapters cannot drift into
 * subtly different progress contracts.
 */

import type { Audio } from "../audio/dsp.js";
import type { ModelInfo, ModelProvider } from "../schemas.js";
import type { EditSpec, ProgressFn } from "./audiocpp.js";

/** What every task method returns: samples plus the rate they are at. */
export interface RenderedAudio {
  audio: Audio;
  sampleRate: number;
  /** The ABC score the model composed, when its engine reports one (the
   *  native yue2.cpp engine does; audio.cpp's loader does not). */
  score?: string | null;
  /** The arrangement plan the engine composed (acemusic.cpp's plan), when it
   *  reports one. Kept beside a take so its arrangement can be reused. */
  plan?: string | null;
  /** acemusic.cpp's music-code sequence, the arrangement's low-level state.
   *  Kept only when the engine returns it and the take was actually rendered
   *  from it; a re-render from these skips the language model. */
  musicTokens?: string | null;
  /** The language-model seed the engine actually used, when it reports one. */
  lmSeed?: number | null;
  /** The render's semantic stream — the codec codes the song was sung from,
   *  25 a second. Only the native yue2.cpp engine reports one, and it is what
   *  makes the take continuable (`GenerateOptions.continueFrom`) without the
   *  audio ever being tokenised again. */
  tokens?: string | null;
}

export interface GenerateOptions {
  negativePrompt?: string | null;
  seed?: number | null;
  steps?: number | null;
  cfg?: number | null;
  lyrics?: string | null;
  trackName?: string | null;
  edit?: EditSpec | null;
  /** Which engine to run this model on, when the entry offers more than one
   *  (`<data>/models/custom.json` → `native_engine`). Null/absent means the
   *  model's own default: its dedicated engine where one is installed, else
   *  audio.cpp. */
  engine?: string | null;
  /** An ABC score to sing, for an engine that accepts one (yue2.cpp and
   *  acemusic.cpp). Empty means the model writes the score itself. */
  score?: string | null;
  /** A written arrangement plan to follow (acemusic.cpp's plan). Empty lets
   *  the engine write one; a supplied plan is overridden by any explicit
   *  bpm/keyscale/timesignature/duration in the request. */
  plan?: string | null;
  /** Music codes to render exactly, skipping acemusic.cpp's language model.
   *  Needs the plan they were written under. */
  musicTokens?: string | null;
  /** Adapters stacked on the engine for this render, by the name the engine
   *  knows them under (its adapters folder). Only the native YuE2 engine takes
   *  them; audio.cpp's families use `requestOptions` instead. */
  lora?: { name: string; scale: number }[] | null;
  /** ACE-Step's adapter: one folder (a PEFT directory or the file) that the
   *  decoder merges while its weights load, and the strength to merge at. A
   *  session option rather than a request one, so a render that carries it
   *  cannot ride the resident server — the CLI path creates the session. */
  aceLora?: { path: string; scale: number } | null;
  /** How the score stage is asked to work: melody + chords, melody only, or
   *  no score at all. YuE2 reads all three; acemusic.cpp reads "off" as no
   *  score and anything else as "write a score". */
  cot?: "full" | "melody" | "off" | null;
  /** Let the model decide how long the piece is, instead of rendering
   *  `durationS` seconds of it. The native YuE2 engine sings the score it
   *  wrote, whole; an audio.cpp family that plans its own length (`auto_duration`
   *  "engine" in the catalog) is sent no length field at all. A family whose
   *  length must be positive never sees this flag: the service turns it into a
   *  number from the lyrics first (models/autoDuration.ts). */
  autoDuration?: boolean;
  /** Composition temperature (native YuE2's `abc_sampling.temperature`): how
   *  adventurous the planned melody is. */
  abcTemperature?: number | null;
  /**
   * The chord plan the composer is held to (native YuE2's `harmony`).
   *
   * Only chord symbols are constrained: where a symbol stands, how often it is
   * written and every note stay the planner's, which is why this moves the
   * arrangement without touching the tune. Measured here, a four-section plan
   * came back with exactly the requested chords and none of the model's own
   * one-progression loop.
   */
  harmony?: {
    /** Section name (as the plan's `% name` line spells it, lower case) to the
     *  chord symbols it cycles through. `"*"` covers every section that has no
     *  list of its own. */
    chords?: Record<string, string[]> | null;
    /** Logits against a chord the recent bars already used. */
    strength?: number | null;
    /** Logits for a chord root outside the key the plan is in. */
    outsideBonus?: number | null;
    /** Logits against a section opening on the previous section's chords. */
    sectionStrength?: number | null;
    /** Section names the plan must write, in order. */
    follow?: string[] | null;
  } | null;
  /**
   * Sampling of the audio-codes stage (native YuE2's `semantic_sampling`).
   *
   * That stage writes the codec stream the decoder turns into audio, so its
   * repetition penalty is the one that can actually quiet a looping
   * instrumental — the score stage's only breaks the score. The engine fills
   * every field left null from the checkpoint's own preset.
   */
  semanticSampling?: {
    temperature?: number | null;
    topP?: number | null;
    topK?: number | null;
    repetitionPenalty?: number | null;
    /** 1–100: the protocol caps the window here. */
    penaltyWindow?: number | null;
    minTokens?: number | null;
  } | null;
  /** Seed for the composition stage, separate from `seed` (the performance):
   *  the same melody can be sung by a different take. */
  melodySeed?: number | null;
  /**
   * Keep singing from an earlier take's own audio instead of starting from the
   * words: `tokens` is that take's semantic stream, and the section
   * [`startS`, `endS`) of it opens the render, with the model writing on from
   * the end of that section.
   *
   * The render contains the section again — it is the context the model
   * continues from, not a prefix it skips — so a caller that wants only the new
   * material trims `endS` off the front and appends what is left. Native yue2
   * only; audio.cpp has no way to hand a stream back in.
   */
  continueFrom?: { tokens: string; startS: number; endS: number } | null;
  /**
   * acemusic.cpp's native continuation: the source's music codes and its raw
   * f32 latents (`[T, 128]`, 25 frames a second), plus the section
   * `[startS, endS)` that opens the song. The render contains that section
   * again and the language model writes on from its end.
   */
  aceContinueFrom?: {
    tokens: string;
    startS: number;
    endS: number;
    latents: Uint8Array;
  } | null;
  /** Extra per-request model options (`--request-option k=v` on the CLI path,
   *  the request body's `options` on the resident one). The workbench sends
   *  family-specific knobs through here — ACE-Step's `shift`, for one. A
   *  family that does not list a key ignores it. */
  requestOptions?: Record<string, string> | null;
  progress?: ProgressFn;
}

export interface SpeakOptions {
  voiceRefPath?: string | null;
  voiceId?: string | null;
  seed?: number | null;
  steps?: number | null;
  cfg?: number | null;
  loadOptions?: Record<string, string>;
  requestOptions?: Record<string, string>;
  progress?: ProgressFn;
}

/** One item of a streamed read: a chunk of audio, then the end. */
export type StreamChunk =
  | { kind: "audio"; audio: import("../audio/dsp.js").Audio; sampleRate: number }
  | { kind: "done"; ttftMs: number | null };

/** Re-exported: `ModelProvider` lives in `schemas.ts` because `ModelInfo`
 *  carries it and that is the wire type. Named here too, since this is the
 *  module a model implementation already imports. */
export type { ModelProvider } from "../schemas.js";

export interface GenerationModel {
  readonly id: string;
  readonly provider: ModelProvider;
  /** Set when a load or a generation failed, and surfaced as `status: "error"`
   *  with this text. Writable — the manager clears it before a retry. */
  error: string | null;
  /** pip extras / native runtimes this model needs. Empty for both of today's
   *  implementations, and shown by the UI when a runtime is missing. */
  readonly extras: string[];
  readonly autoInstallable: boolean;

  /** Ready to run *right now* — weights resolved, or an API key present.
   *  Neither implementation holds anything in VRAM between calls. */
  readonly loaded: boolean;

  describe(): ModelInfo;
  status(): Promise<ModelInfo>;
  depsInstalled(): Promise<boolean>;
  /** Throw a message the user can act on if this model cannot run yet. */
  requireDeps(): Promise<void>;
  isDownloaded(): Promise<boolean>;
  /** `signal` aborts a transfer in flight — a download is the one lifecycle
   *  step slow enough that cancelling has to reach the socket, not just the
   *  job record. */
  download(progress?: ProgressFn, signal?: AbortSignal): Promise<void>;
  load(progress?: ProgressFn): Promise<void>;
  unload(): void;

  generate(prompt: string, durationS: number, options?: GenerateOptions): Promise<RenderedAudio>;
  speak(text: string, options?: SpeakOptions): Promise<RenderedAudio>;
  /** Design a voice from a written description (`--task vdes --instruct`) and
   *  read `text` in it. Only models whose weights are a design checkpoint
   *  declare `supports.voice_design`; the service checks that flag first, so
   *  an implementation without this method only fails if the flag lies. */
  design?(
    text: string,
    options: {
      instruct: string;
      seed?: number | null;
      steps?: number | null;
      cfg?: number | null;
      requestOptions?: Record<string, string>;
      progress?: ProgressFn;
    },
  ): Promise<RenderedAudio>;
  /** Speak one line as it is generated. Absent on models that can't stream. */
  speakStream?(
    text: string,
    options: SpeakOptions & { signal: AbortSignal },
  ): AsyncGenerator<StreamChunk>;
  convert(
    sourceWavPath: string,
    voiceRefPath: string,
    options?: {
      seed?: number | null;
      /** Per-call request options, overriding the family's own defaults. */
      requestOptions?: Record<string, string>;
      /** Which conversion mode to run: a mode's `--task` from the model's own
       *  `convert_modes`, or null for its single default mode. */
      cliTask?: string | null;
      /** New words for a melody-rewriting model; ignored by the rest. */
      lyrics?: string | null;
      /** The reference clip's transcript, for families that read one. */
      referenceText?: string | null;
      progress?: ProgressFn;
    },
  ): Promise<RenderedAudio>;
  separate(
    sourceWavPath: string,
    options?: { progress?: ProgressFn },
  ): Promise<{ stemName: string; audio: RenderedAudio }[]>;
  /** Speech to text. Only on "asr"-task models. */
  transcribe?(
    wavPath: string,
    options?: { language?: string | null; progress?: ProgressFn },
  ): Promise<{ text: string; language: string | null }>;
}
