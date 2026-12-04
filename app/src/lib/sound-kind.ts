/**
 * Which shelf a clip is on, and therefore which tools can say anything about
 * it.
 *
 * A voice take and a footstep have no melody to read and nothing a music
 * listener can describe, so the "from audio to score" and "understand the
 * audio" tools are nonsense there — they used to be offered on every take,
 * which is how a speech clip ended up with a score nobody could play.
 *
 * The answer has to match how the rest of the app already decides: the
 * sound's own stated shelf (what an imported file says it is), else its
 * model's category, else the one model id that is a shelf of its own
 * (`story`, the studio's mixdown), else the fields only a music render
 * carries. `sound-card.tsx` picks its cover the same way, and the server's
 * `Service.coverStyle` after it — three copies of one rule is one too many,
 * so this is the copy the UI uses.
 */

import type { Model, Sound } from "@/lib/api";

export type SoundKind = "music" | "voice" | "sfx" | "story";

/** The shelf this sound is on, or null when nothing in it says. */
export function soundKind(sound: Sound, models?: Model[]): SoundKind | null {
  if (sound.category) return sound.category;
  // A model that is gone is absent from the list rather than listed as null.
  const fromModel = models?.find((m) => m.id === sound.model)?.category ?? null;
  if (fromModel === "music" || fromModel === "voice" || fromModel === "sfx") return fromModel;
  if (sound.model === "story") return "story";
  // Lyrics, a score and a track name are what a music generation carries and
  // nothing else does — the last word when the model list cannot help.
  if (sound.score || sound.lyrics || sound.track_name) return "music";
  return null;
}

/**
 * Is there music in this clip — something a score or a music listener can say
 * anything useful about?
 *
 * True for music and for the studio's mixdowns; false for voice takes and
 * sound effects, and false for a clip nothing can classify (offering a tool
 * that produces unplayable rubbish is worse than offering none).
 */
export function isMusicSound(sound: Sound, models?: Model[]): boolean {
  const kind = soundKind(sound, models);
  return kind === "music" || kind === "story";
}
