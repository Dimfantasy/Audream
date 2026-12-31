/**
 * Starting an audio-to-audio edit from anywhere in the app.
 *
 * The composer is where an edit is configured and submitted, but the gesture
 * starts on whatever is showing the take — a library row, the studio, the
 * sound's own page. Keeping the "which model, what length, what defaults"
 * decision in one function is what stops those entry points from drifting
 * (the last time they did, the detail page and the library disagreed about
 * whether an edit was even possible).
 */

import type { EditKind, Model, Sound } from "@/lib/api";
import { clampExtendTotal, preferredModel, type ComposerSettings } from "@/lib/session-store";

/** Whether a music model can run this edit. `restyle` is the one edit that is
 *  an engine feature rather than a `supports` flag: ACE Music renders from
 *  music codes on every model that offers that engine. */
export function modelSupportsEdit(model: Model, kind: EditKind): boolean {
  if (model.category !== "music") return false;
  if (kind === "restyle") {
    return model.engines?.some((engine) => engine.id === "acemusic") === true;
  }
  return Boolean(model.supports[kind]);
}

/** What a library entry can ask the composer to start: a concrete edit, or
 *  the merged "restyle" action whose implementation follows the model. */
export type EditEntryKind = EditKind | "style";

/** The two implementations of the one user-facing style action. ACE-Step
 *  re-sings the take from its audio; ACE Music renders it again from its
 *  music codes. The surfaces offer one "Restyle in a new style" entry and
 *  pick whichever implementation this model runs. */
export type StyleEditKind = "cover" | "restyle";

export function styleKindForModel(model: Model): StyleEditKind | null {
  if (model.category !== "music") return null;
  if (modelSupportsEdit(model, "restyle")) return "restyle";
  if (modelSupportsEdit(model, "cover")) return "cover";
  return null;
}

export function isStyleEdit(kind: EditKind | null | undefined): kind is StyleEditKind {
  return kind === "cover" || kind === "restyle";
}

/** The edit a model switch should leave in the composer. Keep an edit the
 *  new model can still run; convert between the two style implementations
 *  (cover <-> restyle) because they are one entry in the UI; otherwise drop
 *  it. */
export function editAfterModelSwitch(
  current: EditKind | null | undefined,
  model: Model | null | undefined,
): EditKind | null {
  if (!current || !model) return null;
  if (modelSupportsEdit(model, current)) return current;
  if (isStyleEdit(current)) return styleKindForModel(model);
  return null;
}

/**
 * The composer settings an edit starts from, and the model to run it on.
 *
 * An extension is a *continuation* of the take, so its own model comes first:
 * yue2.cpp can only go on singing from the stream it sung the take from, and
 * any other model would write a different song past the same seam. When the
 * take's own model cannot do it — no stream to continue from, or it has no
 * extend at all — the picker falls back to whatever else can, which is how an
 * audio.cpp take (or an old one without a stream) still gets extended.
 *
 * A cover is a deliberate re-performance on different weights, so the model
 * already selected keeps winning there; the take's own model is only the next
 * choice. `chosen` never silently swaps to a model that cannot run the edit —
 * the composer says so instead, because an edit that ran on different weights
 * than the picker named would be a worse surprise.
 */
export function editSettings(
  kind: EditKind,
  sound: Sound,
  current: ComposerSettings,
  models: Model[],
): { settings: ComposerSettings; modelId: string | null } {
  /**
   * A native-only model (yue2.cpp) cannot continue a take it has no stream
   * for — there is nothing to go on singing from, and the render would fail
   * on submit. Leaving it out of the candidates here is what keeps an old take
   * pointed at a model that can repaint past its end instead.
   */
  const carries = (m: Model) => kind !== "extend" || !m.native_only || sound.stream === true;
  const able = (m: Model) => modelSupportsEdit(m, kind) && carries(m);
  const selected = models.find((m) => m.id === current.modelId) ?? null;
  const own = models.find((m) => m.id === sound.model) ?? null;
  // Own model first for an extension (same engine, same song); the current
  // selection first for everything else.
  const preferred = kind === "extend" ? [own, selected] : [selected, own];
  const chosen =
    preferred.find((m): m is Model => m !== null && able(m)) ??
    preferredModel(models.filter(able)) ??
    selected;
  const duration =
    kind === "extend"
      ? clampExtendTotal(sound.duration_s + 30, sound.duration_s)
      : sound.duration_s;
  return {
    modelId: chosen?.id ?? current.modelId,
    settings: {
      ...current,
      modelId: chosen?.id ?? current.modelId,
      // The edit's source words belong to the Music workbench; entering from
      // Speech/SFX must not have the old music draft replace them.
      promptKind: "music",
      prompt: sound.prompt,
      negativePrompt: "",
      lyrics: sound.lyrics ?? "",
      trackName: sound.track_name ?? "",
      duration,
      // An edit has a target length by definition.
      autoDuration: false,
      seed: null,
      seedLocked: false,
      steps: chosen?.supports.steps ? (chosen.defaults.steps ?? null) : null,
      cfg: chosen?.supports.cfg ? (chosen.defaults.cfg ?? null) : null,
      variations: 1,
      tags: sound.tags,
      edit: kind,
      sourceSound: sound,
      // A restyle ignores the old arrangement text: the DiT is conditioned
      // by the new style/lyrics, so clear plan and score rather than letting
      // them look as if they shaped this render.
      ...(kind === "restyle"
        ? { plan: "", score: "", cot: "off" as const, melodySeed: null, melodySeedLocked: false }
        : {}),
      replaySourceId: null,
      replaySourceName: null,
      replaySourceDurationS: null,
      // Only the knobs the target family actually reads; the form adds the
      // rest (ACE's melody preservation) as it is touched.
      editOptions: kind === "cover" ? { cover_strength: 1 } : {},
      requestOptions: {},
    },
  };
}

/**
 * Start the merged "Restyle in a new style" action. The kind follows the
 * chosen model, never the other way: the current model when it can run
 * either implementation, otherwise the take's own model, then the usual
 * preferred one. Returns null when nothing installed can do it.
 */
export function styleEditSettings(
  sound: Sound,
  current: ComposerSettings,
  models: Model[],
): { settings: ComposerSettings; modelId: string | null } | null {
  const selected = models.find((m) => m.id === current.modelId) ?? null;
  const own = models.find((m) => m.id === sound.model) ?? null;
  const able = (m: Model) => styleKindForModel(m) !== null;
  const chosen =
    [selected, own].find((m): m is Model => m !== null && able(m)) ??
    preferredModel(models.filter(able)) ??
    null;
  if (!chosen) return null;
  const kind = styleKindForModel(chosen);
  if (kind === null) return null;
  return editSettings(kind, sound, { ...current, modelId: chosen.id }, models);
}
