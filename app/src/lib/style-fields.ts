/**
 * Tempo, key and metre: the three facts a music prompt states in words, and
 * the three a model can also take as fields of its own.
 *
 * They are read out of the prompt rather than kept in their own state. That is
 * deliberate — it is what makes "the panel and the prompt disagree" impossible:
 * a prompt that says "75-85 BPM, C minor" opens with those values filled in,
 * and editing one writes the new value back into the same sentence. A second
 * copy in component state would have to be kept in step with the prompt on
 * every keystroke in either place, and the moment it drifted there would be two
 * tempos on screen and no answer to which one the render used.
 *
 * The request carries the same values where the family accepts them as request
 * options (ACE-Step does — see `wireRequestOptions` in `use-generate-session`).
 * A prompt is a description; `bpm` is a number the sampler can be held to.
 */

export type StyleField = "bpm" | "key" | "meter" | "hz";

export interface StyleFields {
  /** "90", or a range as written: "75-85". Empty when the prompt names none. */
  bpm: string;
  /** A key in the form the panel offers: "C minor". */
  key: string;
  /** "4/4". */
  meter: string;
  /** "80Hz". */
  hz: string;
}

/* ------------------------------------------------------------------ notes */

/** The note as the panel spells it, and how a prompt might write it. */
const NOTES: { name: string; re: string }[] = [
  { name: "C", re: "c" },
  { name: "C#", re: "c(?:#|♯|\\s*sharp)" },
  { name: "Db", re: "d(?:b|♭|\\s*flat)" },
  { name: "D", re: "d" },
  { name: "D#", re: "d(?:#|♯|\\s*sharp)" },
  { name: "Eb", re: "e(?:b|♭|\\s*flat)" },
  { name: "E", re: "e" },
  { name: "F", re: "f" },
  { name: "F#", re: "f(?:#|♯|\\s*sharp)" },
  { name: "Gb", re: "g(?:b|♭|\\s*flat)" },
  { name: "G", re: "g" },
  { name: "G#", re: "g(?:#|♯|\\s*sharp)" },
  { name: "Ab", re: "a(?:b|♭|\\s*flat)" },
  { name: "A", re: "a" },
  { name: "A#", re: "a(?:#|♯|\\s*sharp)" },
  { name: "Bb", re: "b(?:b|♭|\\s*flat)" },
  { name: "B", re: "b" },
];

/** "minor", "min", "m", "小调" — and the same for major. The Chinese words are
 *  escaped because they are regex text, not interface copy: `\u5c0f\u8c03` is
 *  小调 to the engine, and leaves the string Latin so the i18n audit does not
 *  ask for a translation of a regular expression. */
const MINOR = "(?:minor|min|\\u5c0f\\u8c03|m)";
const MAJOR = "(?:major|maj|\\u5927\\u8c03)";

/** What the panel offers: the keys a musician reaches for first, in major /
 *  relative-minor pairs. Not all 34 — a dropdown of every enharmonic spelling
 *  is worse than a short list, and each of these has a Chinese name in the
 *  catalogue, so the list reads in one language. A prompt that names something
 *  else (F# minor) still shows up, spelled as the prompt spells it. */
const KEY_CHOICES = [
  "C major",
  "A minor",
  "G major",
  "E minor",
  "D major",
  "B minor",
  "F major",
  "D minor",
  "Bb major",
  "G minor",
  "Eb major",
  "C minor",
];

/** One key, matched as a whole word so "a minor thing" is not A minor: the
 *  note letter has to be capitalised in the prompt, and the quality word has
 *  to end there. */
function keySource(note: { re: string }, minor: boolean): string {
  const quality = minor ? MINOR : MAJOR;
  return `(?<![A-Za-z0-9])${note.re.replace(/^([a-g])/, (m) => m.toUpperCase())}\\s*${quality}(?![a-z])`;
}

const KEY_SOURCES: { value: string; source: string }[] = NOTES.flatMap((note) => [
  { value: `${note.name} major`, source: keySource(note, false) },
  { value: `${note.name} minor`, source: keySource(note, true) },
]);

/** Any of them — used to find the phrase to replace. */
const KEY_ANY = new RegExp(KEY_SOURCES.map((k) => k.source).join("|"));

/** The longest match wins: "C# minor" must not be read as "C major". */
function readKey(prompt: string): string {
  let best: { value: string; length: number } | null = null;
  for (const key of KEY_SOURCES) {
    const m = new RegExp(key.source).exec(prompt);
    if (!m) continue;
    if (!best || m[0].length > best.length) best = { value: key.value, length: m[0].length };
  }
  return best?.value ?? "";
}

/* ------------------------------------------------------------- the rest */

/** The tempo in a prompt: "90 BPM", "90bpm", "75-85 BPM", "75–85 BPM". */
const BPM_RE = /(\d{2,3})\s*(?:[-–—~]\s*(\d{2,3}))?\s*bpm(?![a-z])/i;

/** A time signature: "4/4", "3 / 4", "6/8". The denominator has to be a real
 *  one, which keeps dates and fractions out of the match. */
const METER_RE = /(?<![\d./])(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])/;

/** "80Hz", "80 Hz", "60hz". */
const HZ_RE = /(\d{2,5})\s*hz(?![a-z])/i;

const METER_DENOMINATORS = new Set([2, 4, 8, 16]);

export function readStyleFields(prompt: string): StyleFields {
  const bpm = BPM_RE.exec(prompt);
  const meter = METER_RE.exec(prompt);
  const hz = HZ_RE.exec(prompt);
  const meterText =
    meter && METER_DENOMINATORS.has(Number(meter[2])) ? `${meter[1]}/${meter[2]}` : "";
  return {
    bpm: bpm ? (bpm[2] ? `${bpm[1]}-${bpm[2]}` : bpm[1]!) : "",
    key: readKey(prompt),
    meter: meterText,
    hz: hz ? `${hz[1]}Hz` : "",
  };
}

/** The prompt as it reads with one of those facts replaced, or taken out.
 *
 *  Replacing keeps the sentence and its neighbours ("opening with a lone
 *  cello" stays where it was); appending is only for a prompt that never
 *  mentioned it, and dropping removes the phrase rather than leaving a
 *  dangling comma. */
export function writeStyleField(prompt: string, field: StyleField, value: string): string {
  const text = prompt.trim();
  const next = value.trim();
  const phrase = next === "" ? "" : phraseFor(field, next);
  const re = patternFor(field);
  if (re.test(text)) return tidy(text.replace(re, phrase));
  if (!phrase) return text;
  if (text.toLowerCase().includes(phrase.toLowerCase())) return text;
  return tidy(text ? `${text}, ${phrase}` : phrase);
}

function phraseFor(field: StyleField, value: string): string {
  if (field === "bpm") return `${value} BPM`;
  if (field === "hz") return /\d$/.test(value) ? `${value} Hz` : value;
  return value;
}

function patternFor(field: StyleField): RegExp {
  if (field === "bpm") return new RegExp(BPM_RE.source, "i");
  if (field === "hz") return new RegExp(HZ_RE.source, "i");
  if (field === "meter") return new RegExp(METER_RE.source);
  return new RegExp(KEY_ANY.source);
}

/** No empty fragments left where a phrase used to be. */
function tidy(text: string): string {
  return text
    .replace(/\s*,\s*,+/g, ",")
    .replace(/^\s*,\s*/, "")
    .replace(/\s*,\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** The keys the select offers, plus whatever the prompt already says — a
 *  prompt in F# minor should show F# minor, not an empty box. */
export function keyOptions(current: string): string[] {
  return current && !KEY_CHOICES.includes(current) ? [current, ...KEY_CHOICES] : [...KEY_CHOICES];
}

/** The metres the select offers. */
export const TIME_SIGNATURES = ["4/4", "3/4", "2/4", "6/8", "5/4", "7/8"] as const;
