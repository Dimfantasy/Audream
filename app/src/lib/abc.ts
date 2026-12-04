/**
 * ABC notation → notes the piano roll and the `.mid` writer both understand.
 *
 * The scores this reads are the ones the app itself shows: SheetSage2's
 * transcriptions and the ABC a YuE2 render composes before singing it. Both
 * are plain ABC with a handful of voices, quoted chord symbols and bar lines —
 * not the full 2.1 language (no macros, no repeats, no grace notes), so this
 * parser handles what those two writers actually emit and skips the rest
 * without pretending otherwise.
 *
 * Time is computed from the two header fields that decide it: `L:` (what one
 * bare note is worth, as a fraction of a whole note) and `Q:` (how many beats
 * a minute). Every note ends up in seconds from 0, which is what the roll and
 * `writeMidiFile` both want.
 */

import type { MidiNote } from "@/lib/midi";

/** Semitones above C. */
const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Accidentals a key puts on the staff, in the order they are written. */
const SHARP_ORDER = ["F", "C", "G", "D", "A", "E", "B"];
const FLAT_ORDER = ["B", "E", "A", "D", "G", "C", "F"];

/** Sharps (+) and flats (−) per key, by the tonic name and major/minor mode. */
const KEYS: Record<string, number> = {
  C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, "F#": 6, "C#": 7,
  F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7,
  Am: 0, Em: 1, Bm: 2, "F#m": 3, "C#m": 4, "G#m": 5, "D#m": 6,
  Dm: -1, Gm: -2, Cm: -3, Fm: -4, Bbm: -5, Ebm: -6, Abm: -7,
};

export interface AbcScore {
  notes: MidiNote[];
  /** Beats per minute from `Q:`; 120 when the score does not say. */
  bpm: number;
  /** Voices found, in order. */
  voices: string[];
}

/** Seconds per whole note. */
const wholeSeconds = (bpm: number): number => (60 / bpm) * 4;

function parseFraction(text: string): number | null {
  const match = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(text);
  if (match) return Number(match[1]) / Number(match[2]);
  const bare = /^\s*(\d+)\s*$/.exec(text);
  return bare ? Number(bare[1]) : null;
}

/** `2`, `/2`, `3/2`, `//` — the length multipliers ABC puts after a pitch. */
function readLength(text: string, at: number): { factor: number; next: number } {
  const match = /^(\d+)?(\/+\d*)?/.exec(text.slice(at));
  if (!match) return { factor: 1, next: at };
  const [, whole, fraction] = match;
  if (!whole && !fraction) return { factor: 1, next: at };
  const numerator = whole ? Number(whole) : 1;
  if (!fraction) return { factor: numerator, next: at + match[0].length };
  // `A/` halves, `A//` quarters, `A/2` is the same half, `A3/2` is three
  // halves (a dotted note).
  const slashes = fraction.match(/^\//)![0].length;
  const denom = fraction.slice(slashes);
  const divisor = denom ? Number(denom) : Math.pow(2, slashes);
  return { factor: numerator / divisor, next: at + match[0].length };
}

/** The key's accidental for one letter, or 0. */
function keyAccidental(key: string, letter: string): number {
  const count = KEYS[key] ?? 0;
  if (count > 0) return SHARP_ORDER.slice(0, count).includes(letter) ? 1 : 0;
  if (count < 0) return FLAT_ORDER.slice(0, -count).includes(letter) ? -1 : 0;
  return 0;
}

/** MIDI number for an ABC pitch like `C`, `c`, `A,`, with the key and the
 *  accidental of the moment applied. */
function pitchNumber(
  letter: string,
  marks: { up: number; down: number },
  accidental: number | null,
  key: string,
): number {
  const upper = letter.toUpperCase();
  const semitone = LETTERS[upper]!;
  // Uppercase letters sit around middle C: `C` is 60; lowercase is an octave
  // up; each `,` / `'` moves a further octave down / up.
  const octave = letter === upper ? 4 : 5;
  const base = (octave + 1) * 12 + semitone;
  return base + (accidental ?? keyAccidental(key, letter)) + marks.up * 12 - marks.down * 12;
}

/**
 * Read an ABC score.
 *
 * Voices are independent sequences: each starts at 0, as ABC singers do. The
 * flow of a voice is linear — no repeats are expanded, so a `|: :|` score comes
 * back once through, which is the honest thing to draw rather than a guess at
 * how many times it goes round.
 */
export function abcToScore(abc: string): AbcScore {
  let bpm = 120;
  let unit = 1 / 8; // ABC's default note length when `L:` is absent.
  let key = "C";
  let voice = "1";
  const lines = abc.split(/\r?\n/);
  const bareSecondsFor = (): number => unit * wholeSeconds(bpm);

  interface VoiceState {
    at: number;
    accidental: Record<string, number>;
    notes: MidiNote[];
    order: number;
  }
  const voices = new Map<string, VoiceState>();
  const voiceOrder: string[] = [];
  const stateOf = (name: string): VoiceState => {
    let state = voices.get(name);
    if (!state) {
      state = { at: 0, accidental: {}, notes: [], order: voiceOrder.length };
      voices.set(name, state);
      voiceOrder.push(name);
    }
    return state;
  };

  /** A pending tie: the note whose duration the next same-pitch note extends. */
  const openTies = new Map<string, MidiNote>();

  for (const rawLine of lines) {
    const line = rawLine.replace(/%.*$/, "");
    if (!line.trim()) continue;
    const field = /^\s*([A-Za-z]):\s*(.*)$/.exec(line);
    if (field) {
      const [, name, value] = field;
      if (name === "L") unit = parseFraction(value) ?? unit;
      else if (name === "Q") {
        const beat = /([\d/]+)\s*=\s*(\d+)/.exec(value);
        bpm = beat ? Number(beat[2]) : (parseFraction(value) ?? bpm);
        if (!Number.isFinite(bpm) || bpm <= 0) bpm = 120;
      } else if (name === "K") {
        // `K:Eb` / `K:Am` — the mode word after the tonic is not part of it.
        key = value.trim().split(/\s+/)[0] ?? "C";
      } else if (name === "V") {
        voice = value.trim().split(/\s+/)[0] || "1";
        stateOf(voice);
      }
      continue;
    }

    // Inline fields inside the music, e.g. `[K:F]`, `[M:6/8]`.
    let rest = line;
    rest = rest.replace(/\[([A-Za-z]):([^\]]*)\]/g, (_, name: string, value: string) => {
      if (name === "L") unit = parseFraction(value) ?? unit;
      else if (name === "K") key = value.trim().split(/\s+/)[0] ?? key;
      else if (name === "V") voice = value.trim().split(/\s+/)[0] || voice;
      return "";
    });

    const state = stateOf(voice);
    let i = 0;
    while (i < rest.length) {
      const ch = rest[i]!;
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === "|") {
        // A bar line clears the bar's accidentals.
        state.accidental = {};
        i += 1;
        continue;
      }
      if (ch === '"') {
        const close = rest.indexOf('"', i + 1);
        i = close < 0 ? rest.length : close + 1;
        continue;
      }
      if (ch === "!" || ch === "+") {
        const close = rest.indexOf(ch, i + 1);
        i = close < 0 ? rest.length : close + 1;
        continue;
      }
      if (ch === "{" || ch === "}") {
        i += 1;
        continue;
      }
      if (ch === "[") {
        // A chord: several pitches under one length, which follows the `]`.
        const close = rest.indexOf("]", i + 1);
        if (close < 0) break;
        const inner = rest.slice(i + 1, close);
        let j = 0;
        const accidentals: Record<string, number> = {};
        const pitches: number[] = [];
        while (j < inner.length) {
          const part = /([\^_=]{0,2})([A-Ga-g])([',]*)/.exec(inner.slice(j));
          if (!part) break;
          const marks = {
            up: (part[3]!.match(/'/g) ?? []).length,
            down: (part[3]!.match(/,/g) ?? []).length,
          };
          const acc = part[1]!.includes("^")
            ? part[1]!.length
            : part[1]!.includes("_")
              ? -part[1]!.length
              : part[1]!.includes("=")
                ? 0
                : null;
          if (acc !== null) accidentals[part[2]!.toUpperCase()] = acc;
          pitches.push(
            pitchNumber(part[2]!, marks, acc ?? accidentals[part[2]!.toUpperCase()] ?? null, key),
          );
          j += part[0].length;
        }
        const { factor, next } = readLength(rest, close + 1);
        i = next;
        const length = factor * bareSecondsFor();
        for (const pitch of pitches) {
          state.notes.push({
            note: pitch,
            velocity: state.order === 0 ? 0.8 : 0.55,
            start_s: state.at,
            duration_s: length,
          });
        }
        state.at += length;
        continue;
      }
      if (ch === "z" || ch === "x" || ch === "Z") {
        const { factor, next } = readLength(rest, i + 1);
        state.at += factor * bareSecondsFor();
        i = next;
        continue;
      }
      const note = /^([\^_=]{0,2})([A-Ga-g])([',]*)(\d*)(\/+\d*)?(-)?/.exec(rest.slice(i));
      if (!note) {
        // Anything else (broken rhythm marks, decorations) is skipped one
        // character at a time rather than aborting the voice.
        i += 1;
        continue;
      }
      const marks = {
        up: (note[3]!.match(/'/g) ?? []).length,
        down: (note[3]!.match(/,/g) ?? []).length,
      };
      const explicit = note[1]!.includes("^")
        ? note[1]!.length
        : note[1]!.includes("_")
          ? -note[1]!.length
          : note[1]!.includes("=")
            ? 0
            : null;
      const letter = note[2]!.toUpperCase();
      if (explicit !== null) state.accidental[letter] = explicit;
      const pitch = pitchNumber(
        note[2]!,
        marks,
        explicit ?? state.accidental[letter] ?? null,
        key,
      );
      const digits = note[4] ?? "";
      const fraction = note[5] ?? "";
      const numerator = digits ? Number(digits) : 1;
      const slashes = fraction ? fraction.match(/^\//)![0].length : 0;
      const denom = fraction ? fraction.slice(slashes) : "";
      const factor = fraction
        ? numerator / (denom ? Number(denom) : Math.pow(2, slashes))
        : numerator;
      const tie = note[6] === "-";
      const length = factor * bareSecondsFor();
      const previous = openTies.get(`${state.order}:${pitch}`);
      const noteObj: MidiNote = {
        note: pitch,
        velocity: state.order === 0 ? 0.8 : 0.55,
        start_s: state.at,
        duration_s: length,
      };
      if (previous) {
        // The tie extends the earlier note instead of re-striking it.
        previous.duration_s += length;
        noteObj.duration_s = previous.duration_s;
        openTies.delete(`${state.order}:${pitch}`);
      } else {
        state.notes.push(noteObj);
      }
      if (tie) openTies.set(`${state.order}:${pitch}`, previous ?? noteObj);
      state.at += length;
      i += note[0].length;
    }
  }

  const notes = [...voices.values()]
    .flatMap((state) => state.notes)
    .map((note) => ({
      note: Math.max(0, Math.min(127, Math.round(note.note))),
      velocity: note.velocity,
      start_s: Math.round(note.start_s * 1e4) / 1e4,
      duration_s: Math.round(note.duration_s * 1e4) / 1e4,
    }))
    .sort((a, b) => a.start_s - b.start_s || a.note - b.note);

  return { notes, bpm, voices: [...voices.keys()] };
}
