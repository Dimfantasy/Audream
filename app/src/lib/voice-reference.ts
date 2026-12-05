import type { Model, Voice } from "./api";

/**
 * Families whose loader wants the reference clip's transcript beside the clip.
 *
 * OmniVoice's native clone refuses a reference clip without one ("OmniVoice
 * native voice clone currently requires reference_text when reference audio is
 * provided"), and Fish Audio / BreezeTTS / FireRedTTS3 behave the same or
 * worse. Checked here as well as on the server so the composer can say it
 * before a read is started, instead of surfacing a 500 afterwards.
 */
const NEEDS_TRANSCRIPT = new Set(["fish_audio", "breeze_tts", "fireredtts3", "omnivoice"]);

/**
 * Why this voice cannot be read by this model, or null.
 *
 * The sentence is fixed rather than built from the voice's name and clip
 * numbers: the interface translates text by looking the whole string up, so a
 * sentence assembled at runtime stays in English however good the dictionary
 * is. The voice picker right above already names the voice, and the UI puts a
 * "edit it in the voice library" link beside this line, so the fixed sentence
 * loses nothing a reader needs.
 */
export function voiceReferenceError(
  voice: Voice | null | undefined,
  model: Pick<Model, "family"> | null | undefined,
): string | null {
  const family = model?.family;
  if (!family || !NEEDS_TRANSCRIPT.has(family) || voice?.kind !== "clone") return null;
  const samples = voice.samples ?? [];
  const complete = samples.length > 0 && samples.every((s) => s.reference_text?.trim());
  return complete ? null : "This voice has no reference transcript";
}
