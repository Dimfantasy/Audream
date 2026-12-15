/**
 * The Generate conversation.
 *
 * The durable record is the server: every generation belongs to a session
 * (see /api/sessions), and a session can be reopened from the sidebar's
 * Recent list. This store is the *live view* of one of them — the turns on
 * screen, plus whatever is still in flight — and `sessionId` is what ties
 * the two together: it rides on every GenerateRequest so the server groups
 * new sounds into the same thread, and it is what a Recent click sets before
 * pulling that session's sounds down and rebuilding the turns from them.
 *
 * It is a store rather than component state for one reason: bouncing to the
 * Library and back unmounts the page, and losing your thread of refinements to
 * a round trip through another screen would be maddening. An in-flight job
 * survives that too — both the real SSE endpoint and the mock emit the job's
 * current state to a late subscriber, so the stream simply picks back up.
 */

import { create } from "zustand";
import type {
  ClipMidi,
  EditKind,
  Failure,
  EditOptions,
  GenerateRequest,
  Model,
  Sound,
  StemSelection,
} from "./api";

/** Everything the composer edits. Mirrors the fields of a GenerateRequest,
 *  plus the seed-lock toggle, which is a UI concept only. */
export interface ComposerSettings {
  modelId: string;
  prompt: string;
  negativePrompt: string;
  /** Lyrics for a lyrics-conditioned vocal model (ACE-Step). Empty string
   *  means "no lyrics" the same way negativePrompt does. */
  lyrics: string;
  trackName: string;
  /** Which engine to run, for a model that offers a choice (see
   *  `Model.engines`). Null means the model's default engine. */
  engine: string | null;
  /** ABC score to sing, on the native YuE2 engine. Empty lets the model
   *  compose it. */
  score: string;
  /** Arrangement plan to follow (acemusic.cpp). Empty lets the engine write
   *  one. */
  plan: string;
  /** How the score stage works: melody + chords, melody only, or none. */
  cot: "full" | "melody" | "off";
  /** Let the model decide how long the piece is (it sings the score it
   *  wrote) instead of cutting it to `duration`. */
  autoDuration: boolean;
  /** How adventurous the composed melody is — the composition model's
   *  temperature. Null keeps the engine's own default. */
  melodyFreedom: number | null;
  /** Seed for the composition stage. Null is random; locking it keeps the
   *  melody while `seed` changes the singing. */
  melodySeed: number | null;
  /** The melody / arrangement seed's own lock, same behaviour as `seedLocked`. */
  melodySeedLocked: boolean;
  /** The chords the composed score is held to, by section name (the name the
   *  plan's `% name` line uses, lower case; `"*"` for every other section).
   *  A space separated list of symbols; an empty entry leaves that section to
   *  the planner. Only read when `harmonyPreset` is `"custom"`. */
  harmonyChords: Record<string, string>;
  /** A named progression the composer is held to (see `lib/harmony.ts`), the
   *  id `"custom"` for the raw rows, or empty for none. */
  harmonyPreset: string;
  /** How hard the composer is pushed away from re-using a recent chord. 0 is
   *  off. */
  chordVariety: number;
  /** How hard it is pushed towards a root outside the key. 0 is off. */
  outsideChords: number;
  /** How hard the composer is pushed away from opening a section on the
   *  previous section's chords. 0 is off. */
  sectionStrength: number;
  /** Make the plan write the sections the lyrics name, in that order. */
  followSections: boolean;
  /** Sampling of the audio-codes stage. Null keeps the checkpoint's preset. */
  semanticTemperature: number | null;
  semanticTopP: number | null;
  semanticTopK: number | null;
  semanticRepetition: number | null;
  /** The protocol caps this at 100. */
  semanticWindow: number | null;
  semanticMinTokens: number | null;
  duration: number;
  seed: number | null;
  seedLocked: boolean;
  steps: number | null;
  cfg: number | null;
  variations: number;
  tags: string[];
  /** An audio-to-audio edit of an existing library sound, or null for a
   *  plain render. The sound rides along so the form can show what is being
   *  extended/covered without a fetch. Cleared by `reset`. */
  edit: EditKind | null;
  sourceSound: Sound | null;
  /** Set while the form is primed to re-render this ACE Music take from its
   *  saved music codes instead of running its language model. Editing any of
   *  the fields that shaped those codes drops it (see `patchSettings`). */
  replaySourceId: string | null;
  /** The name shown in the workbench banner while replaying an arrangement. */
  replaySourceName: string | null;
  /** The saved take's own length, kept across workbench switches so returning
   *  to Music restores the duration the replay must match. */
  replaySourceDurationS: number | null;
  editOptions: EditOptions;
  /**
   * Family-specific knobs for the next render, by audio.cpp's own request
   * option names (ACE-Step's `shift`, for one). Empty for most models; the
   * form only offers what `model.params` advertises.
   */
  requestOptions: Record<string, string>;
  /**
   * What the text box holds on each workbench, by kind ("speech" / "music" /
   * "sfx"). `prompt` is the one for the page you are looking at; switching
   * pages swaps them, so a script typed for a read does not turn up as a music
   * prompt. Optional so settings saved before this existed still load.
   */
  promptDrafts?: Record<string, string>;
  /** Which kind `prompt` currently belongs to, so a switch knows what to save
   *  before it loads the next one. */
  promptKind?: string | null;
  /**
   * The model each workbench was last on, by kind ("speech" / "music" / "sfx").
   * `modelId` is the one for the page you are looking at; switching pages
   * restores its own choice instead of falling back to the default. Only a
   * model that is itself gone falls back. Optional so settings saved before
   * this existed still load.
   */
  modelByKind?: Record<string, string>;
  /**
   * Split the take before it comes back, and keep only these stems.
   *
   * Null — not an empty selection — is "don't split", because an empty `keep`
   * already means "all of them" everywhere else. Picking stems here is what
   * turns one prompt into a set of tracks: the job does the separation itself
   * and does not report done until the stems exist.
   */
  stems: StemSelection | null;
}

/**
 * Where a turn's result should land on a studio timeline, captured when it
 * was submitted — the playhead and selection move while the job runs.
 *
 * On the turn rather than in the studio, because the studio can unmount (you
 * looked at the Library, or another story) while the job runs, and a second
 * submission must not overwrite the first's target. Whichever studio for
 * `storyId` is mounted when the turn settles places it, once.
 */
export interface TurnInsert {
  storyId: string;
  startS: number;
  trackIndex: number;
  /** Trim the first clip to this, when the caller knows better than the
   *  render does — a cover's length follows its source. */
  durationS?: number;
  /** Set the moment a studio claims the result, so it is placed once. */
  placed?: boolean;
  /** A MIDI take's notes, stamped on the clip the result lands as — the
   *  cover of a dry take carries them too, so either clip can be reopened. */
  midi?: ClipMidi;
  /** Replace the audio of the clip already holding this take's cover (same
   *  `midi.take_id`, role "cover") instead of placing a new one. A re-render
   *  of an edited take; with no such clip left, it places as usual. */
  replaceTake?: boolean;
}

export interface Turn {
  id: string;
  /** Exactly what was asked for, so a turn can be replayed into the composer
   *  without a round trip to the server. */
  request: GenerateRequest;
  jobId: string | null;
  status: "pending" | "done" | "error" | "cancelled";
  sounds: Sound[];
  error: string | null;
  /** The server's classified failure, when the job reported one. */
  failure?: Failure | null;
  insert?: TurnInsert;
}

/**
 * Which model a picker should land on when the user hasn't chosen one.
 *
 * Loaded beats installed beats "the first one". A metered model (one that
 * costs money per render) is only the default when there is nothing else.
 */
export function preferredModel<T extends Model>(models: readonly T[]): T | undefined {
  // A ready model beats one that isn't, and a free one beats a metered one at
  // each step. Only when no free model is ready does a ready metered one win,
  // since landing on a model you'd have to download first renders nothing.
  //
  // Among the ready ones, the entry marked `preferred` in custom.json wins. The
  // catalogue is grouped by family, so "first installed" is not a quality
  // ranking: it made FireRedTTS3 — which emits fragments here — the default the
  // day it was installed, ahead of IndexTTS-2.5.
  const ready = (m: T) => m.status === "loaded" || m.status === "installed";
  const free = models.filter((m) => !m.metered);
  return (
    free.find((m) => ready(m) && m.preferred) ??
    free.find((m) => m.status === "loaded") ??
    free.find((m) => m.status === "installed") ??
    models.find((m) => m.metered && ready(m)) ??
    free[0] ??
    models[0]
  );
}

export function clampDuration(value: number, model: Model | undefined): number {
  const max = model?.max_duration_s ?? 30;
  return Math.min(Math.max(0.5, value), max);
}

/** The engine a model's picker lands on: the one the server marks as the
 *  default, which is the model's own engine when installed and audio.cpp when
 *  it is not. Null for a single-engine model — send nothing, run audio.cpp. */
export function defaultEngine(model: Model | undefined): string | null {
  if (!model?.engines?.length) return null;
  return model.engines.find((e) => e.default)?.id ?? model.engines[0]?.id ?? null;
}

/**
 * The engine the form will show and the request will name.
 *
 * A remembered pick can belong to the previous model (or to the engine that
 * generated a source take). Sending it unchanged made the select show one
 * engine while the API received another, and the server refused. Resolve once
 * here — prefer the remembered/default engine when it is available, else the
 * first available one, else the first one — and use the result for both.
 */
export function resolveEngineId(
  model: Model | undefined,
  preferred: string | null | undefined,
): string | null {
  const engines = model?.engines ?? [];
  if (!engines.length) return null;
  const raw = preferred ?? defaultEngine(model);
  return (
    engines.find((e) => e.id === raw && e.available)?.id ??
    engines.find((e) => e.available)?.id ??
    engines[0]?.id ??
    null
  );
}

/**
 * The longest total an *extend* may ask for, which is not the model's own
 * maximum.
 *
 * A model's `max_duration_s` is how much it can render in one pass. Extending
 * past it is not refused: the server feeds the clip its own tail and runs
 * several passes (see `extendWindowed`), so the ceiling here is the API's, not
 * the model's. Clamping to the model's cap instead would make a clip that is
 * already at it impossible to extend at all — which is exactly the case where
 * you most want to.
 */
export const MAX_EXTEND_TOTAL_S = 300;

export function clampExtendTotal(value: number, sourceDurationS: number): number {
  return Math.min(Math.max(sourceDurationS + 1, value), MAX_EXTEND_TOTAL_S);
}

/** The controls that shaped an ACE arrangement's music codes. Changing any of
 *  them while a replay is primed would leave the saved codes describing a
 *  different song, so `patchSettings` drops the replay instead. Seed, steps,
 *  sampler and quantity are deliberately absent: those are the performance
 *  choices a replay exists to change. */
const REPLAY_BREAKING_SETTINGS = [
  "modelId",
  "engine",
  "prompt",
  "negativePrompt",
  "lyrics",
  "plan",
  "score",
  "cot",
  "autoDuration",
  "melodyFreedom",
  "melodySeed",
  "melodySeedLocked",
  "harmonyChords",
  "harmonyPreset",
  "chordVariety",
  "outsideChords",
  "sectionStrength",
  "followSections",
  "semanticTemperature",
  "semanticTopP",
  "semanticTopK",
  "semanticRepetition",
  "semanticWindow",
  "semanticMinTokens",
  "duration",
  "edit",
  "sourceSound",
  "editOptions",
] as const satisfies readonly (keyof ComposerSettings)[];

/**
 * Whether an edit keeps a primed replay valid.
 *
 * Only the three performance choices (flow seed, steps, sampler) may change;
 * everything that shaped the saved music codes must stay. `draftSwap` exempts
 * the prompt swap that happens when moving between the Speech/Music/SFX
 * workbenches: that is not an edit to the music request.
 */
export function replaySettingsIntact(
  prev: ComposerSettings,
  next: ComposerSettings,
  draftSwap = false,
): boolean {
  if (prev.replaySourceId === null) return true;
  if (next.replaySourceId !== prev.replaySourceId) return false;
  // The replay belongs to the Music workbench. Editing the prompt or picking
  // a model for Speech/SFX must not consume it; the prompt draft swap already
  // keeps the music words aside, and the model switch is marked separately.
  if (next.promptKind != null && next.promptKind !== "music") return true;
  if (
    REPLAY_BREAKING_SETTINGS.some((key) => {
      if (draftSwap && key === "prompt") return false;
      return prev[key] !== next[key];
    })
  ) {
    return false;
  }
  const keys = new Set([
    ...Object.keys(prev.requestOptions),
    ...Object.keys(next.requestOptions),
  ]);
  for (const key of keys) {
    if (key === "sampler") continue;
    if (prev.requestOptions[key] !== next.requestOptions[key]) return false;
  }
  return true;
}

const EMPTY_SETTINGS: ComposerSettings = {
  modelId: "",
  prompt: "",
  negativePrompt: "",
  lyrics: "",
  trackName: "",
  engine: null,
  score: "",
  plan: "",
  cot: "full",
  autoDuration: false,
  melodyFreedom: null,
  melodySeed: null,
  melodySeedLocked: false,
  harmonyChords: {},
  harmonyPreset: "",
  chordVariety: 0,
  outsideChords: 0,
  sectionStrength: 0,
  followSections: false,
  semanticTemperature: null,
  semanticTopP: null,
  semanticTopK: null,
  semanticRepetition: null,
  semanticWindow: null,
  semanticMinTokens: null,
  duration: 5,
  seed: null,
  seedLocked: false,
  steps: null,
  cfg: null,
  variations: 1,
  tags: [],
  edit: null,
  sourceSound: null,
  replaySourceId: null,
  replaySourceName: null,
  replaySourceDurationS: null,
  editOptions: {},
  requestOptions: {},
  stems: null,
};

interface SessionState {
  /** The server-side session these turns belong to. Null until the first
   *  generation comes back with one, or until a Recent entry is opened. */
  sessionId: string | null;
  /** The project the current session is filed in, if any — mirrors the
   *  session's own `project_id`. Set by the composer's project picker
   *  *before* the session exists (a brand-new thread has no id yet, only
   *  the intent), and kept in sync once it does. */
  projectId: string | null;
  settings: ComposerSettings;
  turns: Turn[];
  jobId: string | null;
  setSessionId: (id: string | null) => void;
  setProjectId: (id: string | null) => void;
  /**
   * Open an existing session: replace the on-screen turns with ones rebuilt
   * from its persisted sounds. Sounds are grouped into turns by prompt +
   * settings, oldest first, so a session with three takes of one prompt
   * reads as one turn with three results — the way it was made — rather
   * than three identical prompt bubbles.
   */
  loadSession: (id: string, sounds: Sound[], projectId?: string | null) => void;
  patchSettings: (
    p: Partial<ComposerSettings>,
    options?: { keepReplay?: boolean },
  ) => void;
  setSettings: (s: ComposerSettings) => void;
  setJobId: (id: string | null) => void;
  addTurn: (turn: Turn) => void;
  patchTurn: (id: string, p: Partial<Turn>) => void;
  patchTurnByJob: (jobId: string, p: Partial<Turn>) => void;
  /** Drop one turn: a failed one the user has read and dismissed. */
  removeTurn: (id: string) => void;
  /**
   * Replace the copy of a sound a finished turn is holding, after the server
   * has returned the updated row (rename, favourite, project…) — otherwise a
   * completed card stays a snapshot of the moment its job ended, and the
   * library row next to it disagrees with it.
   */
  replaceSound: (sound: Sound) => void;
  /** Drop a sound from every turn: it has been deleted. */
  dropSound: (id: string) => void;
  /** "New sound": empty conversation, empty prompt, model choice kept. */
  reset: () => void;
}

let turnSeq = 0;
export const nextTurnId = () => `turn-${++turnSeq}`;

/** Rebuild turns from a session's sounds. Exported so it can be unit-tested
 *  without a store. */
export function turnsFromSounds(sounds: Sound[]): Turn[] {
  const ordered = [...sounds].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const turns: Turn[] = [];
  for (const s of ordered) {
    const req: GenerateRequest = {
      model: s.model,
      prompt: s.prompt,
      negative_prompt: s.negative_prompt ?? null,
      lyrics: s.lyrics ?? null,
      track_name: s.track_name ?? null,
      duration_s: s.duration_s,
      seed: s.seed ?? null,
      steps: s.steps ?? null,
      cfg: s.cfg ?? null,
      variations: 1,
      tags: s.tags,
      source_sound_id: s.parent_id ?? null,
      edit: s.edit ?? null,
      edit_options: s.edit_options ?? null,
    };
    // Variations of one submission share everything but the seed and were
    // written within the same job, so "same prompt/model/duration/steps/cfg
    // as the previous turn" is a faithful reconstruction of the grouping.
    const prev = turns[turns.length - 1];
    const sameTurn =
      prev &&
      prev.request.model === req.model &&
      prev.request.prompt === req.prompt &&
      prev.request.duration_s === req.duration_s &&
      (prev.request.steps ?? null) === (req.steps ?? null) &&
      (prev.request.cfg ?? null) === (req.cfg ?? null) &&
      (prev.request.negative_prompt ?? null) === (req.negative_prompt ?? null) &&
      (prev.request.lyrics ?? null) === (req.lyrics ?? null) &&
      (prev.request.edit ?? null) === (req.edit ?? null) &&
      (prev.request.source_sound_id ?? null) === (req.source_sound_id ?? null);
    if (sameTurn) {
      prev.sounds.push(s);
      prev.request.variations = prev.sounds.length;
    } else {
      turns.push({
        id: nextTurnId(),
        request: req,
        jobId: null,
        status: "done",
        sounds: [s],
        error: null,
      });
    }
  }
  return turns;
}

export const useSessionStore = create<SessionState>((set) => ({
  sessionId: null,
  projectId: null,
  settings: EMPTY_SETTINGS,
  turns: [],
  jobId: null,
  setSessionId: (sessionId) => set({ sessionId }),
  setProjectId: (projectId) => set({ projectId }),
  loadSession: (id, sounds, projectId = null) =>
    set((s) => {
      const turns = turnsFromSounds(sounds);
      const last = turns[turns.length - 1];
      return {
        sessionId: id,
        projectId,
        turns,
        jobId: null,
        // Land with the last turn's settings in the composer, so continuing
        // the thread starts from where it left off rather than from defaults.
        settings: last
          ? {
              ...s.settings,
              modelId: last.request.model,
              prompt: "",
              negativePrompt: last.request.negative_prompt ?? "",
              lyrics: last.request.lyrics ?? "",
              trackName: last.request.track_name ?? "",
              engine: last.request.engine ?? null,
              // The score box starts empty: reusing a session's words is
              // meant, reusing its score silently is not.
              score: "",
              plan: "",
              cot: last.request.cot ?? "full",
              duration: last.request.duration_s,
              steps: last.request.steps ?? null,
              cfg: last.request.cfg ?? null,
              tags: last.request.tags ?? [],
              edit: null,
              sourceSound: null,
              replaySourceId: null,
              replaySourceName: null,
              replaySourceDurationS: null,
              melodySeed: null,
              melodySeedLocked: false,
              editOptions: {},
              requestOptions: {},
            }
          : s.settings,
      };
    }),
  patchSettings: (p, options) =>
    set((s) => {
      /**
       * A model switch starts the new family from a clean slate.
       *
       * Every key in `requestOptions` was written by the model being left — a
       * 演绎 preset, a voice, an emotion, a tempo — and the same key can mean
       * something else in the next one, or nothing at all. That is not
       * theoretical: a "语速偏快" preset written for BreezeTTS travelled onto
       * OmniVoice, whose `instruct` is a closed word list, and the read failed
       * with a 500 naming every word. Clearing here means no `patchSettings`
       * caller has to remember, and a caller that means to restore options
       * with the switch passes `requestOptions` in the same patch.
       */
      const switchedModel =
        p.modelId !== undefined && p.modelId !== s.settings.modelId;
      const next: ComposerSettings = {
        ...s.settings,
        ...p,
        ...(switchedModel && p.requestOptions === undefined
          ? { requestOptions: {} }
          : {}),
      };
      // Switching workbench swaps the prompt draft; that is not an edit to
      // the music request and must not drop a primed replay.
      const draftSwap =
        p.promptKind !== undefined && p.promptKind !== s.settings.promptKind;
      const replayKept =
        options?.keepReplay === true
          ? next.replaySourceId === s.settings.replaySourceId
          : replaySettingsIntact(s.settings, next, draftSwap);
      return {
        settings: replayKept
          ? next
          : {
              ...next,
              replaySourceId: null,
              replaySourceName: null,
              replaySourceDurationS: null,
            },
      };
    }),
  setSettings: (settings) => set({ settings }),
  setJobId: (jobId) => set({ jobId }),
  addTurn: (turn) => set((s) => ({ turns: [...s.turns, turn] })),
  patchTurn: (id, p) =>
    set((s) => ({ turns: s.turns.map((t) => (t.id === id ? { ...t, ...p } : t)) })),
  patchTurnByJob: (jobId, p) =>
    set((s) => ({
      turns: s.turns.map((t) => (t.jobId === jobId ? { ...t, ...p } : t)),
    })),
  removeTurn: (id) => set((s) => ({ turns: s.turns.filter((t) => t.id !== id) })),
  replaceSound: (sound) =>
    set((s) => ({
      turns: s.turns.map((t) =>
        t.sounds.some((x) => x.id === sound.id)
          ? { ...t, sounds: t.sounds.map((x) => (x.id === sound.id ? sound : x)) }
          : t,
      ),
    })),
  dropSound: (id) =>
    set((s) => ({
      turns: s.turns.map((t) =>
        t.sounds.some((x) => x.id === id)
          ? { ...t, sounds: t.sounds.filter((x) => x.id !== id) }
          : t,
      ),
      settings:
        s.settings.replaySourceId === id
          ? {
              ...s.settings,
              replaySourceId: null,
              replaySourceName: null,
              replaySourceDurationS: null,
            }
          : s.settings,
    })),
  reset: () =>
    set((s) => ({
      sessionId: null,
      projectId: null,
      turns: [],
      jobId: null,
      settings: {
        ...s.settings,
        prompt: "",
        negativePrompt: "",
        lyrics: "",
        trackName: "",
        score: "",
        plan: "",
        replaySourceId: null,
        replaySourceName: null,
        replaySourceDurationS: null,
        melodySeed: null,
        melodySeedLocked: false,
        tags: [],
        edit: null,
        sourceSound: null,
        editOptions: {},
        requestOptions: {},
      },
    })),
}));
