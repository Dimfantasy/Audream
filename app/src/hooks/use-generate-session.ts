/**
 * The Generate session, as a hook.
 *
 * Everything the Generate page needs to *drive* a session — model defaults,
 * prefill handoff, submit, following the job stream, folding results back
 * into their turn — lives here rather than in the page, because there are now
 * two front panels over the same session: the conversational `/app` view and
 * the hardware-style `/console` view. They render very differently but they
 * must share one store, one job stream and one set of rules (clamp cfg to the
 * model's ceiling, take the new model's own steps/cfg on switch, and so on).
 * Duplicating those rules per page is exactly how they'd drift.
 *
 * Nothing here is visual. The page decides what a turn looks like.
 *
 * Two tasks reach this composer, not one. "gen" is the original: a prompt and
 * a duration go to /api/generate. "tts" is a *one-off read* — the same box,
 * but the words you type are the words that get spoken, and it goes to
 * /api/speak as a single-line script. The Voice studio remains the place to
 * build a multi-speaker dialogue, manage the voice library and re-voice a
 * recording; this is the shortcut for "just say this", which otherwise costs a
 * page change and a five-field form. Everything downstream of submit — the job
 * stream, the turn, the rendered sound — is shared, because /api/speak creates
 * and threads a session exactly the way /api/generate does and its job result
 * has the same `{ sounds: [id] }` shape.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";
import { sanitizeOmniInstruct } from "@/lib/omnivoice";
import { buildHarmony, presetIdFromChords, type HarmonyRequest } from "@/lib/harmony";
import { buildSemanticSampling } from "@/lib/semantic-sampling";
import { voiceReferenceError } from "@/lib/voice-reference";

import { useJobStreams } from "@/hooks/use-job-stream";
import { ApiError,
  api,
  errorMessage,
  isDesignOnlyModel,
  type Model,
  type GenerateRequest,
  type Sound,
  type SpeakRequest,
  type Voice,
} from "@/lib/api";
import { usePrefillStore } from "@/lib/generate-store";
import { separators } from "@/lib/separators";
import {
  editAfterModelSwitch,
  editSettings,
  modelSupportsEdit,
  styleEditSettings,
  type EditEntryKind,
} from "@/lib/edit-entry";
import { composerBlocker } from "@/lib/composer-blocker";
import { isNotReady, notReadyReason } from "@/lib/model-ready";
import {
  clampDuration,
  nextTurnId,
  preferredModel,
  defaultEngine,
  replaySettingsIntact,
  resolveEngineId,
  useSessionStore,
  type ComposerSettings,
  type Turn,
  type TurnInsert,
} from "@/lib/session-store";
import {
  useCancelJob,
  useEnhance,
  useEnhanceLyrics,
  useLlmStatus,
  useModels,
  useGenerate,
  useProjects,
  useSetSessionProject,
  useSpeak,
  useVoices,
} from "@/lib/queries";
import { readStyleFields } from "@/lib/style-fields";

/**
 * How long a run should take, from this model's own recent runs.
 *
 * Where a hosted tool puts a credit price, this goes: the thing a local run
 * actually costs you is time. Measured or nothing — a model with no history
 * shows no readout rather than a guess.
 */
export function estimateDurationS(model: Model | undefined, variations: number): number | null {
  if (!model?.avg_duration_s) return null;
  return model.avg_duration_s * variations;
}

/**
 * The composer's chord plan as the API takes it, or null when nothing is set.
 *
 * Kept separate from the screen's own shape (a named progression, three
 * strengths, a section-order switch) because that is a presentation choice: the
 * request carries the engine's fields, not the labels the screen happens to
 * use. See `lib/harmony.ts` for the mapping itself — an untouched form sends no
 * `harmony` at all, so the composer behaves exactly as it did before.
 */
export function harmonyFromSettings(settings: ComposerSettings): HarmonyRequest | null {
  return buildHarmony({
    preset: settings.harmonyPreset,
    customChords: settings.harmonyChords,
    chordVariety: settings.chordVariety,
    outsideChords: settings.outsideChords,
    sectionStrength: settings.sectionStrength,
    followSections: settings.followSections,
    lyrics: settings.lyrics,
  });
}

/**
 * The family knobs this request should carry, filtered to what the model
 * actually accepts.
 *
 * `params` is audio.cpp's own list for the family. The composer's functional
 * cards write keys that are real options but are not always listed as knobs —
 * BreezeTTS 2 and FireRedTTS3 have no `params` row upstream at all, while their
 * `instruct` works — so their keys are allowed by the capability that puts the
 * card on screen. Anything else is dropped rather than sent: audio.cpp ignores
 * unknown keys silently, which reads to the user as "this control does
 * nothing".
 */
export function wireRequestOptions(
  settings: ComposerSettings,
  model: Model | undefined,
): Record<string, string> | null {
  const offered = new Set((model?.params ?? []).map((p) => p.name));
  if (model?.supports.style_control) offered.add("instruct");
  if (model?.supports.dialect_control) {
    offered.add("dialect");
    offered.add("template_name");
  }
  if (model?.supports.emotion_control) {
    for (const key of [
      "emotion_text",
      "use_emotion_text",
      "emotion_alpha",
      "use_random_emotion",
      // The 情绪 card's vector controls (IndexTTS2's eight weights).
      "emotion_vector",
      // Our own switch, not an audio.cpp option: "take the emotion from the
      // line itself". Expanded below into the two real keys.
      "emotion_auto",
    ]) {
      offered.add(key);
    }
  }
  if (model?.family === "ming3_tts") {
    // Ming 3.0 conditions through one exclusive template at a time; its 情绪
    // and 基础 cards write these, and `template_name` is what selects the one
    // the engine reads (dialect already added it above for the 方言 card).
    for (const key of ["template_name", "emotion", "speed", "pitch", "volume"]) {
      offered.add(key);
    }
  }
  if ((model?.builtin_voice_groups?.length ?? 0) > 0) {
    // Ming 3.0 Audio Tiny: emotion lives in the voice id, and the card writes
    // it as a request option — the engine reads `voice_id` from there.
    offered.add("voice_id");
  }
  if (model?.supports.sampler_control) {
    // The 采样器 card (Stable Audio 3): `sampler_mode` is not in the family's
    // `params` list, so the capability is what lets it through.
    offered.add("sampler_mode");
  }
  if (model?.family === "acemusic") {
    // The same three facts other families take as request options, plus the
    // engine's two flow samplers. The workbench's style-elements row already
    // reads tempo/key/metre out of the prompt; this lets acemusic.cpp hold the
    // sampler to the same values.
    offered.add("bpm");
    offered.add("keyscale");
    offered.add("timesignature");
    offered.add("sampler");
    offered.add("plan_sampling");
    offered.add("abc_sampling");
    offered.add("music_sampling");
  }
  /** The vector and the written emotion are two answers to one question; when
   *  the vector is set it is the one the reader chose, so the text-side keys
   *  stay out of the request even while their values are still stored (the
   *  演绎 box keeps its text for when the mode is switched back). */
  const vectorEmotion = Boolean(settings.requestOptions?.emotion_vector);
  /** Same idea for the template families: `emotion`, `basic` and `dialect`
   *  replace the free-text conditioning, so `instruct` is stored but not sent
   *  while one of them is selected. */
  const template = settings.requestOptions?.template_name;
  const freeTextTemplate =
    template === undefined ||
    ["tts", "multilingual", "freeform", "voice_design"].includes(template);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(settings.requestOptions ?? {})) {
    if (!offered.has(key)) continue;
    if (vectorEmotion &&
      (key === "emotion_text" || key === "use_emotion_text" || key === "emotion_auto")) {
      continue;
    }
    if (!freeTextTemplate && key === "instruct") continue;
    if (key === "emotion_auto") {
      // The script is the emotion prompt. Doing it here rather than when the
      // switch flips means editing the line keeps the emotion in step with it,
      // and nothing has to keep a copy of the script in the options map.
      if (value === "true" && settings.prompt.trim()) {
        out.use_emotion_text = "true";
        out.emotion_text = settings.prompt.trim();
      }
      continue;
    }
    out[key] = value;
  }
  // Tempo, key and metre are written in the prompt (the composer's 风格元素 row
  // reads them back out of it and writes edits in), and the families that take
  // them as fields get the same values here, so the sampler is held to the
  // number the caption only describes. An explicit request option wins: a
  // caller that set `bpm` itself meant it. A range ("75-85 BPM") is left to the
  // prompt — there is no single number to send.
  const score = readStyleFields(settings.prompt);
  if (offered.has("bpm") && out.bpm === undefined && /^\d{2,3}$/.test(score.bpm)) {
    out.bpm = score.bpm;
  }
  if (offered.has("keyscale") && out.keyscale === undefined && score.key) {
    out.keyscale = score.key;
  }
  if (offered.has("timesignature") && out.timesignature === undefined && score.meter) {
    out.timesignature = score.meter;
  }
  if (model?.family === "omnivoice" && out.instruct !== undefined) {
    // OmniVoice reads instruct as words from a closed list, not as prose: a
    // sentence written for another family reached the engine as three unknown
    // items and the read failed with a 500. Keep what it knows, drop the rest —
    // the card shows the dropped words as ignored, so this is not silent.
    const clean = sanitizeOmniInstruct(out.instruct);
    if (clean) out.instruct = clean;
    else delete out.instruct;
  }
  return Object.keys(out).length ? out : null;
}

/** Turn a settings object into the exact request the API will receive. Pure,
 *  so a page can preview it (the console prints it on its "patch" readout). */
export function buildRequest(
  settings: ComposerSettings,
  model: Model | undefined,
  sessionId: string | null,
  projectId: string | null,
  /** The separator the composer's stem chips describe, when it split this
   *  take. Named so the served stems are the ones the chips offered. */
  separatorId: string | null = null,
): GenerateRequest {
  // The engine that will actually run this request. A model with one dedicated
  // engine still sends its id when the user left the picker to the default, so
  // the fields below can be offered only to the engine that reads them.
  const engineId = resolveEngineId(model, settings.engine);
  return {
    model: settings.modelId,
    prompt: settings.prompt.trim(),
    negative_prompt:
      model?.supports.negative_prompt && settings.negativePrompt.trim()
        ? settings.negativePrompt.trim()
        : null,
    lyrics:
      model?.supports.lyrics && settings.lyrics.trim() ? settings.lyrics.trim() : null,
    track_name:
      model?.supports.lyrics && settings.trackName.trim()
        ? settings.trackName.trim()
        : null,
    // Only a model that offers a choice sends one; a single-engine model gets
    // null and the server runs audio.cpp exactly as before.
    engine: engineId,
    // Score and mode belong to the engine that reads them. A model without an
    // engine choice (or one whose score stage means nothing) drops them.
    score:
      (engineId === "yue2cpp" || engineId === "acemusic") &&
      settings.cot !== "off" &&
      settings.score.trim()
        ? settings.score.trim()
        : null,
    cot: engineId ? settings.cot : null,
    // ACE Music's arrangement plan. The engine writes one when this is empty;
    // a supplied plan is followed unless the explicit tempo/key/metre above it
    // override a field.
    plan: engineId === "acemusic" && settings.plan.trim() ? settings.plan.trim() : null,
    // Set only while the workbench is replaying an ACE arrangement from its
    // saved music codes. The server checks the content still matches before
    // using those codes, and otherwise runs the full language model.
    replay_sound_id:
      engineId === "acemusic" ? (settings.replaySourceId ?? null) : null,
    duration_s: settings.duration,
    // Left to the model only where it can actually decide: the native engine
    // renders the whole score it composed, ACE-Step's planner picks its own
    // length, and MiniMax's budget is estimated from the lyrics server-side.
    // An edit still needs a target.
    auto_duration:
      settings.autoDuration && model?.auto_duration && !(settings.edit && settings.sourceSound)
        ? true
        : null,
    abc_temperature: engineId === "yue2cpp" ? settings.melodyFreedom : null,
    melody_seed: engineId && settings.melodySeedLocked ? settings.melodySeed : null,
    // The chord plan, only on the engine that plans a score. An untouched form
    // sends null, which leaves the composer exactly as it was.
    harmony: engineId === "yue2cpp" ? harmonyFromSettings(settings) : null,
    // The audio-codes stage's sampling. Only what the screen set is sent; the
    // engine fills the rest from the checkpoint's preset.
    semantic_sampling: engineId === "yue2cpp"
      ? buildSemanticSampling({
          temperature: settings.semanticTemperature,
          topP: settings.semanticTopP,
          topK: settings.semanticTopK,
          repetitionPenalty: settings.semanticRepetition,
          penaltyWindow: settings.semanticWindow,
          minTokens: settings.semanticMinTokens,
        })
      : null,
    seed: settings.seedLocked ? settings.seed : null,
    steps: model?.supports.steps ? settings.steps : null,
    // Clamped here too, not just in the control's onBlur: settings can carry
    // a cfg saved before this model had a ceiling (or from switching models
    // without revisiting the field), and that stale value should never reach
    // the API and bounce as an error the user did nothing on this screen to
    // cause.
    cfg:
      model?.supports.cfg && settings.cfg != null
        ? Math.min(settings.cfg, model.max_cfg ?? Infinity)
        : model?.supports.cfg
          ? settings.cfg
          : null,
    variations: settings.variations,
    tags: settings.tags,
    // Only what the model's family actually advertises (ACE-Step's `shift`,
    // the composer's 演绎/情绪 cards) — audio.cpp ignores unknown keys
    // silently, which would read as "this control does nothing".
    request_options: wireRequestOptions(settings, model),
    // An edit rides along only when the chosen model can actually do it —
    // the server would refuse otherwise, but a request that silently became
    // a plain render would be worse than a refusal.
    ...(settings.edit && settings.sourceSound && model && modelSupportsEdit(model, settings.edit)
      ? {
          source_sound_id: settings.sourceSound.id,
          edit: settings.edit,
          edit_options: settings.editOptions,
        }
      : {}),
    // Only for a plain render: an edit already has a source, and splitting
    // the result of one is a second gesture rather than part of this request.
    // The separator is named rather than left to the server's own default, so
    // the stems the composer offered are the stems this model actually writes.
    ...(settings.stems && !settings.edit
      ? { separate: { ...settings.stems, model: separatorId } }
      : {}),
    // Null on the first turn: the server creates a session titled from the
    // prompt and echoes its id on the job, which the hook picks up.
    session_id: sessionId,
    // Only takes effect when session_id is absent (a brand-new session) —
    // an existing session's project changes through `changeProject`, not by
    // generating into it again.
    project_id: sessionId ? null : projectId,
  };
}

/**
 * The same, for a one-off read on a "tts" model.
 *
 * The composer has one text box, so the prompt *is* the script — there is no
 * separate field to keep in sync, and no way to end up reading a stale prompt
 * you thought you had replaced. Duration and variations are deliberately
 * absent rather than defaulted: /api/speak takes neither (a read is as long as
 * its words), so sending them would be inventing parameters.
 */
export function buildSpeakRequest(
  settings: ComposerSettings,
  model: Model | undefined,
  voiceId: string | null,
  sessionId: string | null,
  projectId: string | null,
): SpeakRequest {
  return {
    model: settings.modelId,
    // null voice_id means "the model's own default voice", which is what the
    // picker's "Model default" entry selects.
    lines: [{ text: settings.prompt.trim(), voice_id: voiceId }],
    seed: settings.seedLocked ? settings.seed : null,
    steps: model?.supports.steps ? settings.steps : null,
    // Clamped for the same reason generate clamps it — see buildRequest.
    cfg:
      model?.supports.cfg && settings.cfg != null
        ? Math.min(settings.cfg, model.max_cfg ?? Infinity)
        : null,
    tags: settings.tags,
    // How the read is performed — the family's own options, exactly as on a
    // generate request. A read used to drop these, which left the composer's
    // delivery controls with nowhere to go.
    request_options: wireRequestOptions(settings, model),
    session_id: sessionId,
    project_id: sessionId ? null : projectId,
  };
}

/**
 * A read, described as a GenerateRequest so it can be a Turn.
 *
 * Turns are the page's rendering unit and carry the request they came from.
 * Rather than widen that union for one task, a read is projected onto the
 * shape the turn already knows how to draw: the script sits where the prompt
 * does (which is literally where the user typed it), and `duration_s` is 0 —
 * "not applicable" — because the length isn't known until the audio exists.
 * Callers rendering a summary must therefore treat a non-positive duration as
 * absent rather than printing "0.0s".
 */
function speakTurnRequest(req: SpeakRequest): GenerateRequest {
  return {
    model: req.model,
    prompt: req.lines[0]?.text ?? "",
    negative_prompt: null,
    lyrics: null,
    track_name: null,
    duration_s: 0,
    seed: req.seed ?? null,
    steps: req.steps ?? null,
    cfg: req.cfg ?? null,
    variations: 1,
    tags: req.tags ?? [],
  };
}

/** Adds `suggested` tags the enhance assistant returned to `existing`,
 *  case-insensitively deduped — the same list the Tags pill edits, never the
 *  prompt text (see `EnhanceResponse.tags` in lib/api.ts). */
export function mergeTags(existing: string[], suggested: string[]): string[] {
  const seen = new Set(existing.map((t) => t.toLowerCase()));
  const merged = [...existing];
  for (const raw of suggested) {
    const tag = raw.trim();
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    merged.push(tag);
  }
  return merged;
}

/** Every voice some installed text-to-speech model can read, for the surfaces
 *  that pick a voice *first* and take the model from it. A voice whose model is
 *  gone (uninstalled, renamed) is left out: picking it could only produce a
 *  request naming a model the backend does not have. A singing voice is left
 *  out too — its clip is meant for a voice-conversion model and it carries no
 *  text-to-speech model at all, so offering it here would only fail at read
 *  time. */
export function ttsVoices(voices: Voice[], models: Model[] | undefined): Voice[] {
  const tts = new Set((models ?? []).filter((m) => m.task === "tts").map((m) => m.id));
  return voices.filter(
    (v) =>
      v.purpose !== "singing" &&
      ((v.model_id && tts.has(v.model_id)) || (v.kind === "clone" && !v.model_id)),
  );
}

export interface GenerateSessionOptions {
  /** Cmd/Ctrl+Enter generates from anywhere on the page. True for the pages
   *  where the composer *is* the page; the studio turns it off, because there
   *  the same keys belong to the script and the chat. */
  hotkey?: boolean;
}

/** The first submission of a thread that has no session yet, while it finds
 *  out which session the server opened for it. Module-level because every
 *  page's composer drives the same thread. */
let openingSession: Promise<string | null> | null = null;

/** Dispatched on `window` by anything that wants the mounted composer to
 *  submit — the command palette's Generate row. Ignored when no composer is
 *  mounted with its hotkey on, same as Ctrl+Enter would be. */
export const GENERATE_EVENT = "audream:generate";

export function useGenerateSession({ hotkey = true }: GenerateSessionOptions = {}) {
  const qc = useQueryClient();
  const { data: allModels, isLoading: modelsLoading } = useModels();
  // "gen" and "tts" belong in this composer, because both are driven by text
  // the user types into it and nothing else. "sep" and "vc" are not: both need
  // an *existing sound* as their input, which this composer has no way to
  // choose, so they stay on the surfaces that can supply one (a sound's "Split
  // into stems" action, and the Voice studio's convert tab). Allow-list rather
  // than deny-list, so a task added later can't silently fall through to a
  // composer that can't drive it. A voice-design checkpoint is a tts model by
  // task but has no voice to read in, so it sits outside the allow-list too.
  const models = useMemo(
    () =>
      allModels?.filter(
        (e) =>
          (e.task === "gen" || e.task === "tts") && !isDesignOnlyModel(e) && !e.download_only,
      ),
    [allModels],
  );

  // The separator "split this into tracks" would run. Resolved from the same
  // list the chips are built from, so what the composer offers and what the
  // request names cannot disagree.
  const separatorId = useMemo(() => separators(allModels)[0]?.id ?? null, [allModels]);

  const sessionId = useSessionStore((s) => s.sessionId);
  const setSessionId = useSessionStore((s) => s.setSessionId);
  const projectId = useSessionStore((s) => s.projectId);
  const setProjectIdStore = useSessionStore((s) => s.setProjectId);
  const settings = useSessionStore((s) => s.settings);
  const turns = useSessionStore((s) => s.turns);
  const jobId = useSessionStore((s) => s.jobId);
  const patch = useSessionStore((s) => s.patchSettings);
  const setSettings = useSessionStore((s) => s.setSettings);
  const setJobId = useSessionStore((s) => s.setJobId);
  const addTurn = useSessionStore((s) => s.addTurn);
  const patchTurn = useSessionStore((s) => s.patchTurn);
  const patchTurnByJob = useSessionStore((s) => s.patchTurnByJob);

  const model = useMemo(
    () => models?.find((e) => e.id === settings.modelId),
    [models, settings.modelId],
  );

  const modelNames = useMemo(
    () => new Map((models ?? []).map((e) => [e.id, e.name])),
    [models],
  );

  const isTts = model?.task === "tts";

  /* A read has no variations — /api/speak renders one take — so the estimate
     must not multiply by a count left over from a generate model. */
  const variations = isTts ? 1 : settings.variations;

  /* ---------------------------------------------------------------- voices */

  const { data: allVoices } = useVoices();
  /* Every tts voice, not just the current model's: the composer offers the
     model and the voice as two independent answers (a cloned voice reads on
     any speech model), so narrowing this list to the selected model would
     hide every clone that could have read the line. */
  const voices = useMemo(
    () => (isTts ? ttsVoices(allVoices ?? [], models) : []),
    [allVoices, models, isTts],
  );
  const [voiceId, setVoiceId] = useState<string | null>(null);

  /** Picking a voice moves the model only when it has to.
   *
   *  A clone is a reference clip, portable across every family that takes
   *  `--voice-ref` — so choosing one must leave the model alone, or the act
   *  of picking "克拉拉" under Qwen3-TTS would silently snap the read back to
   *  IndexTTS. A *built-in* voice is only an id inside one family's weights;
   *  it cannot be read by any other, so there the model has to follow. */
  const selectVoice = useCallback(
    (id: string | null) => {
      setVoiceId(id);
      const voice = (allVoices ?? []).find((v) => v.id === id);
      const builtinModel =
        voice?.kind === "builtin" ? (voice.model_id ?? null) : null;
      if (builtinModel !== null && builtinModel !== settings.modelId) {
        patch({ modelId: builtinModel });
      }
    },
    [allVoices, patch, settings.modelId],
  );
  /* Derived rather than reset in an effect: switching models (or deleting the
     voice from the library) can strip the selection out from under us, and
     falling back to the model's default voice on read is more honest than
     posting an id the backend will reject — which is exactly what a built-in
     voice left selected after a model switch would do. */
  const effectiveVoiceId = useMemo(() => {
    const voice = voices.find((v) => v.id === voiceId);
    if (!voice) return null;
    if (voice.kind === "builtin" && voice.model_id && voice.model_id !== settings.modelId) {
      return null;
    }
    return voice.id;
  }, [voices, voiceId, settings.modelId]);

  const estimateS = useMemo(
    () => estimateDurationS(model, variations),
    [model, variations],
  );
  const estimateNote = model?.avg_duration_s
    ? `Measured from this model's recent runs${variations > 1 ? `, times ${variations} variations` : ""}.`
    : null;

  const generate = useGenerate();
  const speak = useSpeak();
  const cancel = useCancelJob();

  // Every pending turn gets its own live SSE subscription, not just the
  // most-recently-submitted one — otherwise submitting a second turn tears
  // down the first's EventSource (useJobStream is keyed on a single id) and
  // its progress bar freezes wherever it last was. `turns` is already the
  // source of truth for which jobs are in flight; nothing else needs to be.
  const pendingJobIds = useMemo(
    () => turns.filter((t) => t.status === "pending" && t.jobId).map((t) => t.jobId as string),
    [turns],
  );
  const { jobs, errors: jobErrors } = useJobStreams(pendingJobIds);
  const job = jobId ? (jobs[jobId] ?? null) : null;
  const streamError = jobId ? (jobErrors[jobId] ?? null) : null;
  const { data: projects } = useProjects();
  const setSessionProject = useSetSessionProject();

  /**
   * Pick a project the same way the model is picked. Before the session
   * exists (nothing generated yet) it's just intent, held in the store; once
   * a session exists, changing it is a real PATCH so everything already in
   * the thread inherits it too.
   */
  const changeProject = useCallback(
    (id: string | null) => {
      if (sessionId) {
        setSessionProject.mutate(
          { id: sessionId, projectId: id },
          { onSuccess: () => setProjectIdStore(id) },
        );
      } else {
        setProjectIdStore(id);
      }
    },
    [sessionId, setSessionProject, setProjectIdStore],
  );

  // "Running" is the last-submitted turn still being pending, not the job
  // stream's word for it: a finished turn leaves `pendingJobIds`, which
  // drops its job from `jobs` and used to make `!job` read as "still
  // starting" forever — a Cancel square that never went away, and now a
  // button stuck on "Queued" with a strip that never stopped pulsing.
  const running = useMemo(() => {
    if (!jobId) return false;
    const turn = turns.find((t) => t.jobId === jobId);
    if (turn) return turn.status === "pending";
    return Boolean(job && (job.status === "queued" || job.status === "running"));
  }, [jobId, turns, job]);

  // The server refuses an extend that wouldn't add anything, and a model
  // that can't run the edit at all — fail here, with the reason, instead.
  const composerError = useMemo(
    () =>
      composerBlocker({
        prompt: settings.prompt,
        modelId: settings.modelId,
        model,
        modelsLoading,
        edit: settings.edit,
        duration: settings.duration,
        sourceDurationS: settings.sourceSound?.duration_s ?? null,
        score: settings.score,
        plan: settings.plan,
        lyrics: settings.lyrics,
        cot: settings.cot,
        engine: settings.engine,
      }),
    [
      settings.prompt,
      settings.modelId,
      settings.edit,
      settings.duration,
      settings.sourceSound,
      settings.score,
      settings.plan,
      settings.lyrics,
      settings.cot,
      settings.engine,
      model,
      modelsLoading,
    ],
  );

  const referenceError = voiceReferenceError(
    voices.find((v) => v.id === effectiveVoiceId), model,
  );
  const blocker = composerError ?? (referenceError ? {
    sentence: referenceError,
    link: { to: "/voice/lab", label: "Edit transcript in Voice Lab" },
  } : null);

  /* Pick a sensible default model once the list arrives.
   *
   * Once, deliberately. An empty `modelId` is also how a workbench with nothing
   * runnable says "no model here" (`useModelForKind` clears it when the selected
   * model belongs to another kind), and re-picking on every empty state made
   * those two effects undo each other forever: clear → re-pick → clear. That
   * loop is a render loop, and a render loop with no error boundary is a black
   * window — which is exactly what a fresh install showed, where the app lands
   * on Speech and no speech model is installed yet. */
  const pickedFor = useRef(-1);
  useEffect(() => {
    if (!models?.length || settings.modelId) return;
    // One pick per version of the model list: enough to land on something when
    // the app opens or a download finishes, and never a second one while the
    // list stands still (see above).
    if (pickedFor.current === models.length) return;
    pickedFor.current = models.length;
    const preferred = preferredModel(models)!;
    patch({
      modelId: preferred.id,
      duration: clampDuration(preferred.defaults.duration_s, preferred),
      steps: preferred.defaults.steps ?? null,
      cfg: preferred.defaults.cfg ?? null,
      engine: defaultEngine(preferred),
    });
  }, [models, settings.modelId, patch]);

  /* Per-workbench text-box drafts.
   *
   * The three create pages share one composer store, so a single `prompt` made
   * a script typed for a read show up as the music prompt. Each page keeps its
   * own draft instead: on entering a workbench its text is restored, and on
   * leaving it the text is filed under the page it came from. Only the create
   * pages have a kind — the studio, console and library leave this alone. */
  const { pathname } = useLocation();
  const kind = /^\/create\/(speech|music|sfx)/.exec(pathname)?.[1] ?? null;
  useEffect(() => {
    if (!kind) return;
    const st = useSessionStore.getState().settings;
    if (st.promptKind === kind) return;
    const drafts = st.promptDrafts ?? {};
    // First run after this existed: whatever is in the box has no workbench of
    // its own yet, so adopt it for this one instead of wiping it.
    if (st.promptKind == null) {
      patch({ promptDrafts: { ...drafts, [kind]: st.prompt }, promptKind: kind });
      return;
    }
    // File what the box currently holds under the page it belonged to, then
    // show this page's own draft.
    const saved = { ...drafts, [st.promptKind]: st.prompt };
    patch({ promptDrafts: saved, promptKind: kind, prompt: saved[kind] ?? "" });
  }, [kind, patch]);
  useEffect(() => {
    if (!kind) return;
    const st = useSessionStore.getState().settings;
    if (st.promptKind !== kind) return;
    const drafts = st.promptDrafts ?? {};
    if (drafts[kind] === st.prompt) return;
    patch({ promptDrafts: { ...drafts, [kind]: st.prompt } });
  }, [settings.prompt, kind, patch]);

  /* Apply defaults + duration clamp whenever the model changes. */
  const prevModelId = useRef("");
  useEffect(() => {
    if (!model || model.id === prevModelId.current) return;
    const previousModel = models?.find((m) => m.id === prevModelId.current);
    const first = prevModelId.current === "";
    prevModelId.current = model.id;
    if (first) return; // initial selection already applied its defaults
    // Moving between Speech / Music / SFX is not a model change inside one
    // workbench: `useModelForKind` sets that kind's engine and defaults, while
    // the Music plan/score/lyrics and the primed replay must survive the trip.
    // The same holds for any model change while another workbench is open:
    // its reset would delete the Music composition the replay is tied to.
    const s = useSessionStore.getState().settings;
    const otherWorkbench =
      kind !== null && kind !== "music" && s.replaySourceId !== null;
    if (
      (previousModel !== undefined && previousModel.category !== model.category) ||
      otherWorkbench
    ) {
      return;
    }
    patch({
      duration: clampDuration(s.duration || model.defaults.duration_s, model),
      // Always take the new model's own tuned defaults here, never the
      // previous model's value. steps and cfg are not portable settings the
      // way duration roughly is — they're tuned per model, and a value that
      // was fine for one model can be badly out of its regime for another.
      // This was a real bug: switching from Stable Audio Open 1.0 (100 steps)
      // to Stable Audio 3 SFX (an 8-step distilled model) kept steps=100,
      // which is far outside what the distilled model was trained for and
      // rendered broadband noise instead of the requested sound — every
      // generation done this way came out broken, with no error to explain
      // why, because 100 is a perfectly valid step count for *some* model.
      steps: model.supports.steps ? (model.defaults.steps ?? null) : null,
      cfg: model.supports.cfg ? (model.defaults.cfg ?? null) : null,
      // Same reasoning extends to everything else that isn't the prompt: a
      // seed locked for one model reproduces nothing meaningful on another,
      // and a negative prompt or tags carried over describe the old take,
      // not the new one. The prompt is the only thing worth reusing across
      // models — everything else resets, even params the new model also
      // happens to support.
      negativePrompt: "",
      // A different engine is a different rendering path, so the choice goes
      // back to this model's own default, and a score typed for the old model
      // does not follow the new one.
      engine: defaultEngine(model),
      score: "",
      plan: "",
      cot: "full",
      // An edit in progress is the exception: its words belong to the
      // source sound, not to the model, so switching models to one that
      // can still run the edit keeps them. The merged style action is one
      // entry with two implementations, so moving between ACE-Step and ACE
      // Music converts cover <-> restyle instead of dropping the edit.
      // A model that can't run any form of it loses the edit, and with it
      // the words, as for any switch.
      ...(() => {
        const nextEdit = editAfterModelSwitch(s.edit, model);
        if (nextEdit === null) {
          return { lyrics: "", trackName: "", edit: null, sourceSound: null, editOptions: {} };
        }
        return nextEdit === s.edit
          ? {}
          : {
              edit: nextEdit,
              editOptions: nextEdit === "cover" ? { cover_strength: 1 } : {},
              // A restyle renders from the music codes; there is no score
              // stage to offer, so match what `editSettings` would open with.
              ...(nextEdit === "restyle" ? { cot: "off" as const } : {}),
            };
      })(),
      seed: null,
      seedLocked: false,
      melodySeed: null,
      melodySeedLocked: false,
      tags: [],
    });
  }, [model, models, kind, patch]);

  /* "Reuse prompt" handoff from the Library and the sidebar's Recent list. */
  const prefill = usePrefillStore((s) => s.prefill);
  const setPrefill = usePrefillStore((s) => s.setPrefill);
  useEffect(() => {
    if (!prefill) return;
    prevModelId.current = prefill.model; // don't re-clamp over the prefill
    setSettings({
      modelId: prefill.model,
      prompt: prefill.prompt,
      negativePrompt: prefill.negative_prompt,
      lyrics: prefill.lyrics,
      trackName: prefill.track_name,
      engine: prefill.engine ?? null,
      score: prefill.score ?? "",
      plan: prefill.plan ?? "",
      cot: prefill.cot ?? "full",
      autoDuration: false,
      melodyFreedom: null,
      melodySeed: prefill.melody_seed ?? null,
      melodySeedLocked: prefill.melody_seed != null,
      // A reused prompt carries the words and the knobs that shaped the take;
      // "regenerate" may also bring its plan and score, but never its chord
      // plan — that is a decision about this render.
      harmonyChords: {},
      harmonyPreset: "none",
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
      duration: prefill.duration_s,
      seed: prefill.seed,
      seedLocked: prefill.seed !== null,
      steps: prefill.steps,
      cfg: prefill.cfg,
      variations: 1,
      tags: prefill.tags,
      edit: null,
      sourceSound: null,
      replaySourceId: prefill.replay_sound_id ?? null,
      replaySourceName: prefill.replay_source_name ?? null,
      replaySourceDurationS: prefill.replay_sound_id ? prefill.duration_s : null,
      editOptions: {},
      requestOptions: prefill.sampler ? { sampler: prefill.sampler } : {},
      // Reusing a prompt means the words, not the plumbing: a split is a
      // decision about this render, made on this screen.
      stems: null,
    });
    setPrefill(null);
  }, [prefill, setPrefill, setSettings]);

  /* ------------------------------------------------------------- submitting */

  /**
   * Submit, optionally changing the request in the same breath.
   *
   * The overrides exist because `patch(...)` followed by `submit()` does not
   * work and looks like it should: `submit` closes over the settings from
   * this render, so the store update has not reached it yet and the *old*
   * prompt is what gets generated. Anything driving the composer from code —
   * the assistant's "Generate", the studio's `generate_clip` — hits that,
   * and the failure is silent and confusing (you get the previous sound).
   *
   * So the settings are read fresh from the store here rather than from the
   * closure, merged with whatever the caller is changing, and written back
   * before the request is built. The composer then shows exactly what ran,
   * which is the other half of the bargain: a generation nobody can see the
   * inputs of is not reproducible.
   */
  const submitWith = useCallback(
    (overrides?: Partial<ComposerSettings>, options?: { insert?: TurnInsert }) => {
      const current = useSessionStore.getState().settings;
      const merged = overrides ? { ...current, ...overrides } : current;
      // Overrides (studio/assistant) bypass `patchSettings`; apply the same
      // replay guard here so a changed prompt/plan/score/model cannot leave
      // the banner promising an LM-free replay the server will ignore.
      const settings = replaySettingsIntact(current, merged)
        ? merged
        : {
            ...merged,
            replaySourceId: null,
            replaySourceName: null,
            replaySourceDurationS: null,
          };
      // No longer gated on `running`: several turns can be in flight at
      // once, each tracking its own job and its own SSE stream (see
      // `pendingJobIds` above) — the old single-`jobId` gate here is what
      // used to silently swallow a second Generate click while the first
      // was still going.
      // The model the *merged* settings name, which is not necessarily the
      // one this render was looking at. Resolved before the gate below,
      // because whether the lyrics or the score count as content depends on
      // what this model can do with them.
      const model = models?.find((m) => m.id === settings.modelId);
      // An edit, a score or a lyric sheet is content of its own, so a request
      // carrying one may go out with an empty prompt; a generation with none
      // of them may not. Same rule as `composerBlocker`, which is what the
      // button and the hotkey read — including that the content has to be
      // usable by *this* model (lyrics only for a family that sings, a score
      // only for the engine that reads one).
      const engineId = resolveEngineId(model, settings.engine);
      const aceOnly = engineId === "acemusic";
      const readsScore = engineId === "yue2cpp" || engineId === "acemusic";
      // A score is only content while the score stage is on: "No score" hides
      // the box and `buildRequest` leaves it out of the request.
      const scoreContent =
        readsScore && settings.cot !== "off" ? settings.score : "";
      const aceContent = Boolean(settings.plan.trim() || scoreContent.trim());
      const hasContent =
        Boolean(settings.edit) ||
        (aceOnly
          ? aceContent
          : (model?.supports.lyrics === true && settings.lyrics.trim() !== "") ||
            (readsScore && scoreContent.trim() !== ""));
      if (!settings.modelId || (!settings.prompt.trim() && !hasContent)) return;
      if (overrides) {
        prevModelId.current = settings.modelId; // no re-clamp over a deliberate choice
        setSettings(settings);
      }
      const isTts = model?.task === "tts";
      const referenceError = voiceReferenceError(
        voices.find((v) => v.id === effectiveVoiceId), model,
      );
      if (isTts && referenceError) {
        toast.error(referenceError);
        return;
      }

      const speakReq = isTts
        ? buildSpeakRequest(settings, model, effectiveVoiceId, sessionId, projectId)
        : null;
      const req = speakReq
        ? speakTurnRequest(speakReq)
        : buildRequest(settings, model, sessionId, projectId, separatorId);

      // The same gate the Generate button uses, applied here because the
      // button is not the only way in: Ctrl/Cmd+Enter, the assistant and the
      // studio all land on this function, and none of them can be disabled.
      // Without it a model still downloading spends a job to say so. The turn is recorded as failed rather than dropped, so
      // the reason shows up where the sound would have been instead of the
      // shortcut appearing to do nothing.
      const turnId = nextTurnId();
      if (model && isNotReady(model)) {
        addTurn({
          id: turnId,
          request: req,
          jobId: null,
          status: "error",
          sounds: [],
          error: notReadyReason(model),
          insert: options?.insert,
        });
        return;
      }

      addTurn({
        id: turnId,
        request: req,
        jobId: null,
        status: "pending",
        sounds: [],
        error: null,
        insert: options?.insert,
      });
      // Two endpoints, one job: from here on the read is followed, folded into
      // its turn and rendered by exactly the code a generation goes through.
      // `mutateAsync` rather than per-call callbacks, which react-query only
      // keeps for the latest call — two quick submissions left the first turn
      // without a job id, "pending" forever.
      const send = (sid: string | null) =>
        isTts
          ? speak.mutateAsync(buildSpeakRequest(settings, model, effectiveVoiceId, sid, projectId))
          : generate.mutateAsync(buildRequest(settings, model, sid, projectId, separatorId));
      // A thread with no session yet gets one from its first submission. A
      // second submission before the first has come back would get a second
      // session — two entries in Recent for one thread — so it waits to learn
      // the first one's instead.
      const knownSession = useSessionStore.getState().sessionId;
      let started: Promise<{ job_id: string }>;
      if (knownSession) {
        started = send(knownSession);
      } else if (openingSession) {
        started = openingSession.then(send);
      } else {
        started = send(null);
        openingSession = started
          .then((ref) => api.getJob(ref.job_id))
          .then((job) => {
            const sid = (job.request as { session_id?: string | null } | undefined)?.session_id ?? null;
            if (sid) {
              setSessionId(sid);
              void qc.invalidateQueries({ queryKey: ["sessions"] });
            }
            return sid;
          })
          .catch(() => null)
          .finally(() => {
            openingSession = null;
          });
      }
      started.then(
        (ref) => {
          setJobId(ref.job_id);
          patchTurn(turnId, { jobId: ref.job_id });
        },
        (err: Error) =>
          patchTurn(turnId, {
            status: "error",
            error: err.message,
            failure: err instanceof ApiError ? err.failure : null,
          }),
      );
    },
    [
      models,
      effectiveVoiceId,
      voices,
      generate,
      speak,
      addTurn,
      patchTurn,
      setJobId,
      setSessionId,
      setSettings,
      qc,
      sessionId,
      projectId,
    ],
  );

  const submit = useCallback(() => submitWith(), [submitWith]);

  /* Cmd/Ctrl+Enter generates from anywhere on this screen — unless something
     closer to the keypress already handled it. */
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    if (!hotkey) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        submitRef.current();
      }
    };
    // The command palette's "Generate" row. A window event rather than a
    // second copy of this hook in the palette, which would register a second
    // Ctrl+Enter listener and submit every prompt twice.
    const onEvent = () => submitRef.current();
    window.addEventListener("keydown", onKey);
    window.addEventListener(GENERATE_EVENT, onEvent);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(GENERATE_EVENT, onEvent);
    };
  }, [hotkey]);

  /* Learn which session this thread belongs to. The server resolves (or
     creates) it at submit time and echoes it on the job's request, so the
     first turn is what teaches the composer its session id. */
  useEffect(() => {
    if (sessionId || !job) return;
    const echoed = (job.request as { session_id?: string | null } | undefined)?.session_id;
    if (echoed) {
      setSessionId(echoed);
      void qc.invalidateQueries({ queryKey: ["sessions"] });
    }
  }, [job, sessionId, setSessionId, qc]);

  /* Fold terminal job states back into their turn — every turn still
     pending, not just the most-recently-submitted one, since several can be
     in flight together now. */
  useEffect(() => {
    for (const [jid, j] of Object.entries(jobs)) {
      if (j.status === "error" || j.status === "cancelled") {
        patchTurnByJob(jid, {
          status: j.status === "error" ? "error" : "cancelled",
          error: j.error ?? null,
          failure: j.failure ?? null,
        });
      }
    }
  }, [jobs, patchTurnByJob]);

  /* Collect the finished sounds into whichever turns asked for them. Guarded
     against turns already folded to "done" so a later tick on some other
     still-running job doesn't re-fetch and re-patch one that's already
     settled. */
  useEffect(() => {
    let cancelledFetch = false;
    let sawDone = false;
    for (const [jid, j] of Object.entries(jobs)) {
      if (j.status !== "done" || !j.result?.sounds?.length) continue;
      const turn = useSessionStore.getState().turns.find((t) => t.jobId === jid);
      if (!turn || turn.status === "done") continue;
      sawDone = true;
      const ids = j.result.sounds;
      void Promise.all(ids.map((id) => api.getSound(id))).then((sounds) => {
        if (cancelledFetch) return;
        patchTurnByJob(jid, { status: "done", sounds });
      });
    }
    if (sawDone) {
      void qc.invalidateQueries({ queryKey: ["sounds"] });
      void qc.invalidateQueries({ queryKey: ["tags"] });
      void qc.invalidateQueries({ queryKey: ["models"] });
    }
    return () => {
      cancelledFetch = true;
    };
  }, [jobs, qc, patchTurnByJob]);

  /** Load a past turn's request back into the controls. */
  const reuseTurn = useCallback(
    (turn: Turn, preserveComposition = false) => {
      const r = turn.request;
      prevModelId.current = r.model;
      setSettings({
        modelId: r.model,
        prompt: r.prompt,
        negativePrompt: r.negative_prompt ?? "",
        lyrics: r.lyrics ?? "",
        trackName: r.track_name ?? "",
        engine: r.engine ?? null,
        // A reused turn replays its words and settings, not its score: the
        // score box is where the *next* composition is decided. Retry is the
        // exception: it asks for the same request again, so plan/score/replay
        // travel with it.
        score: preserveComposition ? (r.score ?? "") : "",
        plan: preserveComposition ? (r.plan ?? "") : "",
        cot: r.cot ?? "full",
        autoDuration: Boolean(r.auto_duration),
        melodyFreedom: r.abc_temperature ?? null,
        melodySeed: r.melody_seed ?? null,
        melodySeedLocked: r.melody_seed != null,
        harmonyChords: Object.fromEntries(
          Object.entries(r.harmony?.chords ?? {}).map(([name, list]) => [name, list.join(" ")]),
        ),
        harmonyPreset: presetIdFromChords(r.harmony?.chords),
        chordVariety: r.harmony?.strength ?? 0,
        outsideChords: r.harmony?.outside_bonus ?? 0,
        sectionStrength: r.harmony?.section_strength ?? 0,
        followSections: Boolean(r.harmony?.follow?.length),
        semanticTemperature: r.semantic_sampling?.temperature ?? null,
        semanticTopP: r.semantic_sampling?.top_p ?? null,
        semanticTopK: r.semantic_sampling?.top_k ?? null,
        semanticRepetition: r.semantic_sampling?.repetition_penalty ?? null,
        semanticWindow: r.semantic_sampling?.penalty_window ?? null,
        semanticMinTokens: r.semantic_sampling?.min_tokens ?? null,
        duration: r.duration_s,
        seed: r.seed ?? null,
        seedLocked: r.seed !== null && r.seed !== undefined,
        steps: r.steps ?? null,
        cfg: r.cfg ?? null,
        variations: r.variations ?? 1,
        tags: r.tags ?? [],
      edit: null,
      sourceSound: null,
      replaySourceId: preserveComposition ? (r.replay_sound_id ?? null) : null,
      replaySourceName: null,
      replaySourceDurationS:
        preserveComposition && r.replay_sound_id ? r.duration_s : null,
      editOptions: {},
      // A reused turn replays its words and settings; family knobs are not
      // part of the recorded request, so they start from the defaults again.
      requestOptions: preserveComposition
        ? Object.fromEntries(
            Object.entries(r.request_options ?? {}).map(([key, value]) => [key, String(value)]),
          )
        : {},
      stems: r.separate ?? null,
      });
      document.getElementById("prompt")?.focus();
    },
    [setSettings],
  );

  const removeTurn = useSessionStore((s) => s.removeTurn);

  /** Run a failed turn again, unchanged: its request goes back into the
   *  controls and straight out, and the failed turn makes way for the new
   *  one so the thread does not show the same prompt twice. */
  const retryTurn = useCallback(
    (turn: Turn) => {
      // An edit (extend, cover, repaint) needs its source sound, which the
      // turn does not carry; resubmitting would quietly become a plain
      // generation of the same prompt. Callers hide Retry for those.
      if (turn.request.edit) return;
      reuseTurn(turn, true);
      removeTurn(turn.id);
      submitWith();
    },
    [reuseTurn, removeTurn, submitWith],
  );

  /**
   * Replace every control at once (a preset recall) without the model-switch
   * effect stomping the recalled steps/cfg with the model's defaults a tick
   * later. Same trick prefill and reuseTurn use.
   */
  const applySettings = useCallback(
    (s: ComposerSettings) => {
      prevModelId.current = s.modelId;
      setSettings(s);
    },
    [setSettings],
  );

  /**
   * Put the composer into "extend this" / "restyle this" mode on a library
   * sound. The source's own prompt and words are the starting point — an
   * extension should carry on in the same vein, and a restyle keeps the
   * lyrics by definition — and the model jumps to one that can run the edit
   * if the current one can't. The merged "style" entry lets the selected
   * model decide between ACE-Step's audio cover and ACE Music's codes render.
   */
  const startEdit = useCallback(
    (kind: EditEntryKind, sound: Sound) => {
      const current = useSessionStore.getState().settings;
      // Which model, what length and which defaults an edit starts from is
      // `editSettings`'s call, shared with the other entry points (the
      // sound's own page) so the two cannot disagree.
      const started =
        kind === "style"
          ? styleEditSettings(sound, current, models ?? [])
          : editSettings(kind, sound, current, models ?? []);
      if (!started) return;
      const { settings: next } = started;
      prevModelId.current = next.modelId;
      setSettings(next);
      document.getElementById("prompt")?.focus();
    },
    [models, setSettings],
  );

  const clearEdit = useCallback(
    () => patch({ edit: null, sourceSound: null, editOptions: {} }),
    [patch],
  );

  const cancelCurrent = useCallback(() => {
    if (jobId) cancel.mutate(jobId);
  }, [jobId, cancel]);

  const cancelTurn = useCallback(
    (turn: Turn) => {
      if (turn.jobId) cancel.mutate(turn.jobId);
    },
    [cancel],
  );

  /* ------------------------------------------------------------- enhance */
  // Lives here rather than in the composer so /console gets it too — same
  // reasoning as everything else in this hook.

  const { data: llmStatus } = useLlmStatus();
  const enhanceMutation = useEnhance();
  const [enhanceVariations, setEnhanceVariations] = useState<string[]>([]);
  /** Tags suggested alongside whichever variations are currently showing —
   *  applied together with the prompt once one is picked, since they came
   *  from the same call. Never merged into the prompt text itself; see
   *  `EnhanceResponse.tags` in lib/api.ts for why the two stay separate. */
  const [pendingTags, setPendingTags] = useState<string[]>([]);
  const [enhanceError, setEnhanceError] = useState<string | null>(null);
  const [previousPrompt, setPreviousPrompt] = useState<string | null>(null);

  const enhance = useCallback(
    (n = 1) => {
      if (!settings.prompt.trim() || isTts) return;
      setEnhanceError(null);
      enhanceMutation.mutate(
        {
          prompt: settings.prompt,
          n,
          category: model?.category === "music" ? "music" : "sfx",
          lyrics: Boolean(model?.supports.lyrics && settings.lyrics.trim()),
          // Grounds the rewrite in this model's own documented prompting
          // conventions server-side (see llm/enhance.ts's FAMILY_GUIDANCE),
          // rather than generic advice.
          model: model?.id,
        },
        {
          onSuccess: (res) => {
            if (n === 1 && res.variations[0]) {
              setPreviousPrompt(settings.prompt);
              patch({ prompt: res.variations[0], tags: mergeTags(settings.tags, res.tags) });
            } else if (res.variations.length) {
              setEnhanceVariations(res.variations);
              setPendingTags(res.tags);
            }
          },
          onError: (err) => setEnhanceError(errorMessage(err)),
        },
      );
    },
    [settings.prompt, settings.lyrics, settings.tags, model, isTts, patch, enhanceMutation],
  );

  const applyVariation = useCallback(
    (text: string) => {
      setPreviousPrompt(settings.prompt);
      patch({ prompt: text, tags: mergeTags(settings.tags, pendingTags) });
      setEnhanceVariations([]);
      setPendingTags([]);
    },
    [settings.prompt, settings.tags, pendingTags, patch],
  );

  const clearVariations = useCallback(() => {
    setEnhanceVariations([]);
    setPendingTags([]);
  }, []);

  const undoEnhance = useCallback(() => {
    if (previousPrompt === null) return;
    patch({ prompt: previousPrompt });
    setPreviousPrompt(null);
  }, [previousPrompt, patch]);

  /* --------------------------------------------------------------- lyrics */
  // Writing the actual song — structure tags, syllable-balanced lines — is a
  // different skill from enhancing the one-line caption above, so it's a
  // separate call: see llm/enhance.ts's buildLyricsMessages. Whatever's
  // already in the Lyrics box is the theme/draft; the caption goes along as
  // `style` so instrumental/vocal tags stay consistent with it.

  const enhanceLyricsMutation = useEnhanceLyrics();
  const [lyricsError, setLyricsError] = useState<string | null>(null);

  const writeLyrics = useCallback(() => {
    const theme = settings.lyrics.trim() || settings.prompt.trim();
    if (!theme) return;
    setLyricsError(null);
    enhanceLyricsMutation.mutate(
      { theme, style: settings.prompt.trim() || undefined },
      {
        onSuccess: (res) => {
          if (res.lyrics) patch({ lyrics: res.lyrics });
        },
        onError: (err) => setLyricsError(errorMessage(err)),
      },
    );
  }, [settings.lyrics, settings.prompt, patch, enhanceLyricsMutation]);

  return {
    models,
    modelsLoading,
    model,
    modelNames,
    /** True when the composer is driving a one-off read rather than a
     *  generation — the page and composer adapt their wording and hide the
     *  controls /api/speak has no equivalent for. */
    isTts,
    voices,
    voiceId: effectiveVoiceId,
    setVoiceId: selectVoice,
    settings,
    patch,
    applySettings,
    sessionId,
    turns,
    job,
    jobId,
    /** Every pending turn's own live job, keyed by job id — what a list view
     *  with several turns in flight (the Library composer) should render
     *  from, instead of `job`/`jobId` which only ever track the last one
     *  submitted. */
    jobs,
    running,
    streamError,
    estimateS,
    estimateNote,
    projects,
    projectId,
    changeProject,
    /** The one reason a submit would not go through, or null. The composer
     *  renders it as a sentence with a link; `canSubmit` is its boolean. */
    blocker,
    canSubmit: blocker === null,
    submit,
    /** Submit with explicit changes applied first — see `submitWith`. Use
     *  this instead of patch-then-submit from any code path. */
    submitWith,
    cancelCurrent,
    startEdit,
    clearEdit,
    cancelTurn,
    reuseTurn,
    retryTurn,
    /** Drop a failed turn once it has been read. */
    dismissTurn: removeTurn,
    /** Whether the composer should show the enhance affordance at all. */
    llmEnabled: (llmStatus?.mode ?? "off") !== "off",
    enhance,
    enhancing: enhanceMutation.isPending,
    enhanceError,
    enhanceVariations,
    applyVariation,
    clearVariations,
    canUndoEnhance: previousPrompt !== null,
    undoEnhance,
    writeLyrics,
    writingLyrics: enhanceLyricsMutation.isPending,
    lyricsError,
  };
}
