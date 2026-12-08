/**
 * The key, tempo and metre a prompt states in words.
 *
 * Two readers, and they have to agree: the composer
 * (`app/src/lib/style-fields.ts`, which also writes edits back into the prompt)
 * and the server, which fills the same values into a local model's request
 * options and into an external endpoint's body template (`{{key}}`, `{{bpm}}`).
 *
 * The server-side copy exists because the composer's parse used to be the only
 * one wired to a local model: a prompt typed in the app locked ACE-Step's key,
 * and the identical prompt sent over HTTP, or by an agent, did not — the engine
 * read "A minor, 80 BPM" as prose and chose its own key. Measured on the same
 * four-bar phrase: text-only landed 79% in F# major's pitch classes, while the
 * same text with `keyscale` set stayed 94% in A minor.
 *
 * Keep the rules in step with the app's file: a prompt should parse the same
 * way wherever it is read, which is why the regexes are the same shape.
 */

/** "80 BPM", "80.5 bpm". A range ("75-85 BPM") does not match, which is what
 *  keeps a number that cannot be sent as one field out of the request. */
export const BPM = /(\d{2,3}(?:\.\d+)?)\s*bpm\b/i;

/**
 * "A minor", "Eb major", "F# min", "Am", "C#m".
 *
 * The note letter must be upper case. Case-insensitive matching turns
 * "a major hit" and "a minimal beat" into keys, and nobody writing a key into
 * a prompt writes it lower case.
 */
export const KEY = /(?<![A-Za-z])([A-G])(#|b|♯|♭)?\s?(major|minor|maj|min|m)(?![a-z])/;

/** "4/4", "3 / 4", "6/8". The denominator has to be a real one, which keeps
 *  dates and fractions out of the match. */
export const METER = /(?<![\d./])(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])/;

const METER_DENOMINATORS = new Set([2, 4, 8, 16]);

/** The tempo the prompt names, if it names one. */
export function bpmFromPrompt(prompt: string): number | null {
  const m = BPM.exec(prompt);
  if (!m) return null;
  const bpm = Number(m[1]);
  return bpm >= 20 && bpm <= 400 ? bpm : null;
}

/** The key the prompt names, normalised to "Eb minor" form, if it names one. */
export function keyFromPrompt(prompt: string): string | null {
  const m = KEY.exec(prompt);
  if (!m) return null;
  const accidental = m[2] === "♯" ? "#" : m[2] === "♭" ? "b" : (m[2] ?? "");
  const quality = m[3]!.startsWith("maj") ? "major" : "minor";
  return `${m[1]}${accidental} ${quality}`;
}

/** The metre the prompt names, as "4/4", if it names one. */
export function meterFromPrompt(prompt: string): string | null {
  const m = METER.exec(prompt);
  if (!m) return null;
  const denominator = Number(m[2]);
  if (!METER_DENOMINATORS.has(denominator)) return null;
  return `${Number(m[1])}/${denominator}`;
}
