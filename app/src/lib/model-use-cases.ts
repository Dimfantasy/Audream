/** What a model is for, as a line you can read without opening it.
 *
 *  The Models page is a download list, so the question it answers before
 *  anything is downloaded is "which of these do I actually need". The long
 *  `description` answers that only inside the detail panel, and for a catalogue
 *  entry it is mostly provenance. So an entry carries `use_cases` — a handful
 *  of tags ("clone", "tts", "song") — and this module turns those into
 *  interface text.
 *
 *  The tags are data (they come from the model catalogue), the wording is not:
 *  it lives here in English and the runtime DOM layer translates it, so one
 *  entry reads correctly in either interface language, and adding a language
 *  later doesn't touch the catalogue. An unknown tag falls through as itself
 *  rather than vanishing: an entry someone added by hand should still say
 *  something on its row.
 */

import type { Model, ModelSupports } from "./api";

/** Tag → label. Keep labels short — they share a line with the model's name,
 *  and the row already carries vendor, size and download source below. */
export const USE_CASE_LABELS: Record<string, string> = {
  // Voice
  clone: "Voice cloning",
  design: "Voice design",
  tts: "Text to speech",
  preset: "Built-in voices",
  instruct: "Instruction control",
  bilingual: "Chinese and English",
  speaker_tags: "Speaker tags",
  emotion_tags: "Emotion tags",
  // Music
  song: "Song generation",
  cover: "Style cover",
  repaint: "Repaint a section",
  extend: "Extend a track",
  instrumental: "Instrumental",
  soundtrack: "Score and soundtrack",
  score_first: "Writes the score first",
  // Sound effects and utilities
  // Not "Sound effects": that string already means the 音效 category elsewhere
  // in the interface and reads as 音效 there, which is not what a use-case tag
  // wants to say.
  sfx: "Sound effect generation",
  ambience: "Ambience",
  stems: "Stem splitting",
  vc: "Voice conversion",
};

/** The part of a model these tags can be read from. Both `Model` and a
 *  catalogue entry fit; the composer's picker has the former, the Models page
 *  has both. */
export type UseCaseSource = {
  use_cases?: string[];
  task?: Model["task"];
  category?: Model["category"];
  supports?: ModelSupports;
};

/**
 * The tags to show for a model: what its entry states, or — when it states
 * nothing, which is every model added before this field existed and anything a
 * user drops into their own catalogue — the least it can be said to do.
 *
 * The fallback only claims what the request itself proves: a `tts` model that
 * takes a reference clip can clone, one that declares voice design does that
 * instead of cloning, a plain `tts` model reads text, and so on. It never
 * invents a capability ("bilingual", "emotion tags") the entry didn't state.
 */
export function useCaseTags(model: UseCaseSource): string[] {
  const stated = (model.use_cases ?? []).filter((tag) => tag.length > 0);
  if (stated.length > 0) return stated;

  const supports = model.supports;
  if (model.task === "tts") {
    const clone = supports?.voice_reference === true;
    const design = supports?.voice_design === true;
    if (clone && !design) return ["clone", "tts"];
    if (design && !clone) return ["design"];
    return ["tts"];
  }
  if (model.task === "sep") return ["stems"];
  if (model.task === "vc") return ["vc"];
  if (model.category === "music") return ["song"];
  if (model.category === "sfx") return ["sfx"];
  return [];
}

/** Tags → display labels, in one call so the row and the detail panel can't
 *  disagree about how a tag reads. */
export function useCaseLabels(model: UseCaseSource): string[] {
  return useCaseTags(model).map((tag) => USE_CASE_LABELS[tag] ?? tag);
}
