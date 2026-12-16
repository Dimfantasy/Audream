/**
 * ABC notation → notes the piano roll and the `.mid` writer both understand,
 * plus the small ABC dialect the Pattern editor writes back.
 *
 * The scores this reads are the ones the app itself shows: SheetSage2's
 * transcriptions and the ABC a YuE2 / ACE-Step render composes before singing
 * it. Both are plain ABC with a handful of voices, quoted chord symbols and bar
 * lines — not the full 2.1 language (no macros, no repeats, no grace notes), so
 * this parser handles what those two writers actually emit and skips the rest
 * without pretending otherwise.
 *
 * Time is kept in quarter-note beats while parsing, because that is the unit
 * the Pattern editor edits in (`1/16` of a beat is one grid tick) and the unit
 * `Z` whole-bar rests are measured in through `M:`. Seconds are only computed
 * at the edge, from `Q:` (quarter-note beats per minute).
 *
 * The shared primitives below (`parseMusicLine`, `spellAbcPitch`, the meter and
 * voice-declaration parsers) are exported so `score-patterns.ts` can split the
 * same notation into blocks and write blocks back without a second, subtly
 * different tokenizer.
 */

import type { MidiNote } from "@/lib/midi";

/** Semitones above C. */
const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const LETTER_ORDER = ["C", "D", "E", "F", "G", "A", "B"];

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

/* --------------------------------------------------------------- meter */

/** A time signature, plus the same bar length in quarter-note beats. */
export interface AbcMeter {
  numer: number;
  denom: number;
  /** Quarter-note beats in one bar: `4/4` → 4, `3/4` → 3, `6/8` → 3. */
  beatsPerBar: number;
}

/** The meter an ABC header means when it has no `M:` line. */
export function defaultMeter(): AbcMeter {
  return { numer: 4, denom: 4, beatsPerBar: 4 };
}

/**
 * Read `M:`. Fractions (`3/4`), common time (`C`, 4/4) and cut time (`C|`,
 * 2/2) are the forms the writers emit; anything else keeps the caller's meter.
 * `beatsPerBar` is in quarter notes so a `3/4` bar is 3 beats and a `6/8` bar
 * is 3 beats, which is what note lengths and `Z` rests are measured against.
 */
export function parseMeter(value: string): AbcMeter | null {
  const text = value.trim();
  if (!text) return null;
  if (text === "C") return { numer: 4, denom: 4, beatsPerBar: 4 };
  if (text === "C|") return { numer: 2, denom: 2, beatsPerBar: 4 };
  const match = /^(\d+)\s*\/\s*(\d+)/.exec(text);
  if (!match) return null;
  const numer = Number(match[1]);
  const denom = Number(match[2]);
  if (!numer || !denom) return null;
  return { numer, denom, beatsPerBar: (numer * 4) / denom };
}

/* --------------------------------------------------------------- lengths */

/** `3/4` or `3` — the fractions ABC header fields use. */
export function parseFraction(text: string): number | null {
  const match = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(text);
  if (match) return Number(match[1]) / Number(match[2]);
  const bare = /^\s*(\d+)\s*$/.exec(text);
  return bare ? Number(bare[1]) : null;
}

/** `2`, `/2`, `3/2`, `//` — the length multipliers ABC puts after a pitch. */
export function readLength(text: string, at: number): { factor: number; next: number } {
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

/* --------------------------------------------------------------- pitch */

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

/** Read `^`, `_`, `=` before a pitch as a semitone offset, or null if none. */
function accidentalOffset(marks: string): number | null {
  if (!marks) return null;
  if (marks.includes("^")) return marks.length;
  if (marks.includes("_")) return -marks.length;
  return 0;
}

/**
 * Spell a MIDI number as an ABC pitch for a key: `C`, `c'`, `B,`, `=B`, `_E`.
 *
 * The key signature decides the default accidental, so a Bb in `K:Dm` is just
 * `B`, while a B natural has to cancel the signature with `=B`; a chromatic
 * note picks whichever spelling needs the fewest marks, preferring flats in a
 * flat key and sharps elsewhere. Octaves follow ABC's convention: uppercase
 * for octave 4 and below (with commas), lowercase for octave 5 and above (with
 * apostrophes). The result is always accepted by the parser above.
 */
export function spellAbcPitch(midi: number, key: string): string {
  const value = Math.max(0, Math.min(127, Math.round(midi)));
  const pitchClass = ((value % 12) + 12) % 12;
  const octave = Math.floor(value / 12) - 1;
  const flatKey = (KEYS[key] ?? 0) < 0;

  let best: { accidental: string; letter: string; score: number[] } | null = null;
  for (const letter of LETTER_ORDER) {
    const natural = LETTERS[letter]!;
    let delta = (((pitchClass - natural) % 12) + 12) % 12;
    if (delta > 6) delta -= 12;
    // A letter can only carry a double accidental in ABC (`^^B`, `__E`).
    if (Math.abs(delta) > 2) continue;
    const signature = keyAccidental(key, letter);
    let accidental: string;
    if (delta === signature) accidental = "";
    else if (delta === 0) accidental = "=";
    else accidental = delta > 0 ? "^".repeat(delta) : "_".repeat(-delta);
    // Cost first; then prefer the natural spelling; then the flat/sharp
    // direction the key leans towards; then the earlier letter.
    const direction =
      delta === 0 ? 0 : delta < 0 ? (flatKey ? 0 : 1) : flatKey ? 1 : 0;
    const score = [accidental.length, delta === 0 ? 0 : 1, direction, LETTER_ORDER.indexOf(letter)];
    if (!best || compareScores(score, best.score) < 0) {
      best = { accidental, letter, score };
    }
  }
  // Covers every pitch class: each has at least one natural or single/double
  // accidental spelling.
  const choice = best ?? { accidental: "", letter: "C", score: [] };
  const marks = octave >= 5 ? "'".repeat(octave - 5) : ",".repeat(4 - octave);
  const body = octave >= 5 ? choice.letter.toLowerCase() : choice.letter;
  return `${choice.accidental}${body}${marks}`;
}

function compareScores(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/* --------------------------------------------------------------- fields */

/** Strip an ABC `%` comment, leaving `%` inside quoted chord symbols alone. */
export function stripAbcComment(line: string): string {
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === "%" && !quoted) return line.slice(0, i);
  }
  return line;
}

/** `M:4/4` → `{name: "M", value: "4/4"}`, or null when the line is music. */
export function parseAbcField(line: string): { name: string; value: string } | null {
  const match = /^\s*([A-Za-z]):\s*(.*)$/.exec(stripAbcComment(line));
  if (!match) return null;
  return { name: match[1]!, value: match[2]!.trim() };
}

/** `V: Vocal clef=treble name="Vocal Melody" snm="Vocal"` → id plus names. */
export interface AbcVoiceDeclaration {
  id: string;
  /** `name="..."` when the declaration has one. */
  name: string | null;
  /** `snm="..."` (short name) when the declaration has one. */
  short: string | null;
}

export function parseVoiceDeclaration(value: string): AbcVoiceDeclaration {
  const text = value.trim();
  let id = "";
  let rest = "";
  if (text.startsWith('"')) {
    const close = text.indexOf('"', 1);
    id = close < 0 ? text.slice(1) : text.slice(1, close);
    rest = close < 0 ? "" : text.slice(close + 1);
  } else {
    const match = /^(\S+)([\s\S]*)$/.exec(text);
    id = match?.[1] ?? "";
    rest = match?.[2] ?? "";
  }
  const attrs: Record<string, string> = {};
  const attr = /(\w+)\s*=\s*(?:"([^"]*)"|(\S+))/g;
  let m: RegExpExecArray | null;
  while ((m = attr.exec(rest))) attrs[m[1]!] = m[2] ?? m[3] ?? "";
  return { id: id || "1", name: attrs.name ?? null, short: attrs.snm ?? attrs.short ?? null };
}

/** The key token of `K:Dm` / `K:Am`; the mode word after it is not part of it. */
function parseKey(value: string): string | null {
  const token = value.trim().split(/\s+/)[0];
  return token || null;
}

/** `Q:` in quarter-note beats per minute. `Q:1/8=120` means 60 quarter bpm. */
function parseTempo(value: string, fallback: number): number {
  const beat = /([\d/]+)\s*=\s*(\d+(?:\.\d+)?)/.exec(value);
  if (beat) {
    const perMinute = Number(beat[2]);
    const unit = parseFraction(beat[1]!);
    // `perMinute` counts notes of length `unit` (fraction of a whole note).
    const bpm = unit ? perMinute * unit * 4 : perMinute;
    return Number.isFinite(bpm) && bpm > 0 ? bpm : fallback;
  }
  const cut = /^C\|?\s*=\s*(\d+(?:\.\d+)?)/.exec(value.trim());
  if (cut) return Number(cut[1]);
  const bare = parseFraction(value);
  return bare !== null && Number.isFinite(bare) && bare > 0 ? bare : fallback;
}

/** The header state a music line is read against. */
export interface AbcMusicContext {
  /** `L:` as a fraction of a whole note; `1/8` when the score does not say. */
  unit: number;
  /** `K:` tonic/mode token, e.g. `Dm`, `Bb`. */
  key: string;
  meter: AbcMeter;
  /** Quarter-note beats per minute from `Q:`. */
  bpm: number;
  /** The voice music lines go to until the next `V:` / `[V:]`. */
  voice: string;
}

/** A fresh header context with ABC's defaults (no `M:`/`L:`/`Q:`/`K:`). */
export function newMusicContext(overrides: Partial<AbcMusicContext> = {}): AbcMusicContext {
  return {
    unit: 1 / 8,
    key: "C",
    meter: defaultMeter(),
    bpm: 120,
    voice: "1",
    ...overrides,
  };
}

/** Apply a header or inline field to the context in place. */
export function applyAbcField(name: string, value: string, ctx: AbcMusicContext): void {
  if (name === "L") ctx.unit = parseFraction(value) ?? ctx.unit;
  else if (name === "M") ctx.meter = parseMeter(value) ?? ctx.meter;
  else if (name === "Q") ctx.bpm = parseTempo(value, ctx.bpm);
  else if (name === "K") {
    const key = parseKey(value);
    if (key) ctx.key = key;
  } else if (name === "V") ctx.voice = parseVoiceDeclaration(value).id;
}

/* --------------------------------------------------------------- notes */

/** One sounding note while parsing, in beats from the voice's start. */
export interface AbcNoteEvent {
  note: number;
  velocity: number;
  startBeats: number;
  durationBeats: number;
}

/** A quoted chord symbol (`"Dm"`) and where in the voice it appeared. */
export interface AbcChordMark {
  symbol: string;
  atBeats: number;
}

/** Everything one voice has accumulated so far. */
export interface AbcVoiceState {
  atBeats: number;
  /** Accidentals in force in the bar being read (`^F`, `_B`, `=B`). */
  accidental: Record<string, number>;
  notes: AbcNoteEvent[];
  /** Ties waiting for their continuation, keyed by MIDI pitch. */
  ties: Map<number, AbcNoteEvent>;
  chordMarks: AbcChordMark[];
  velocity: number;
}

export function emptyVoiceState(velocity = 0.8): AbcVoiceState {
  return {
    atBeats: 0,
    accidental: {},
    notes: [],
    ties: new Map(),
    chordMarks: [],
    velocity,
  };
}

/** A tie only continues the same pitch; every other pending tie is broken. */
function pruneTies(ties: Map<number, AbcNoteEvent>, pitches: number[]): void {
  for (const pitch of [...ties.keys()]) {
    if (!pitches.includes(pitch)) ties.delete(pitch);
  }
}

/**
 * Read one line of ABC music into `state`, advancing its beat clock.
 *
 * Handles notes, chords (`[CEG]`), ties (`C4-` and `[CEG]4-`), rests (`z`,
 * `x`), whole-bar rests (`Z`, `Z4` — `M:` bars, not note units), accidentals
 * that reset at bar lines, quoted chord symbols, and inline `[K:]`/`[L:]`/
 * `[M:]`/`[V:]` fields. Unknown characters (decorations, broken rhythm marks,
 * repeat signs) are skipped without aborting the line.
 *
 * `onVoice` lets the caller redirect the rest of the line after an inline
 * `[V:]`; it receives the new voice id and returns the state to continue in.
 */
export function parseMusicLine(
  line: string,
  ctx: AbcMusicContext,
  state: AbcVoiceState,
  onVoice?: (name: string) => AbcVoiceState,
): AbcVoiceState {
  let target = state;
  const text = stripAbcComment(line);
  let i = 0;

  const unitBeats = (): number => ctx.unit * 4;
  const addEvent = (pitches: number[], length: number, tie: boolean): void => {
    pruneTies(target.ties, pitches);
    for (const pitch of pitches) {
      const previous = target.ties.get(pitch);
      let event: AbcNoteEvent;
      if (previous) {
        previous.durationBeats += length;
        event = previous;
      } else {
        event = {
          note: pitch,
          velocity: target.velocity,
          startBeats: target.atBeats,
          durationBeats: length,
        };
        target.notes.push(event);
      }
      if (tie) target.ties.set(pitch, event);
      else target.ties.delete(pitch);
    }
    target.atBeats += length;
  };

  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "|") {
      // A bar line clears the bar's accidentals; ties may cross it.
      target.accidental = {};
      i += 1;
      continue;
    }
    if (ch === '"') {
      const close = text.indexOf('"', i + 1);
      const end = close < 0 ? text.length : close + 1;
      target.chordMarks.push({
        symbol: close < 0 ? text.slice(i + 1) : text.slice(i + 1, close),
        atBeats: target.atBeats,
      });
      i = end;
      continue;
    }
    if (ch === "!" || ch === "+") {
      const close = text.indexOf(ch, i + 1);
      i = close < 0 ? text.length : close + 1;
      continue;
    }
    if (ch === "{" || ch === "}") {
      i += 1;
      continue;
    }
    if (ch === "[") {
      // Inline field, e.g. `[K:F]`, `[M:6/8]`, `[V:Ins]`.
      const inline = /^\[([A-Za-z]):([^\]]*)\]/.exec(text.slice(i));
      if (inline) {
        applyAbcField(inline[1]!, inline[2]!.trim(), ctx);
        if (inline[1] === "V") {
          const next = onVoice?.(ctx.voice);
          if (next) target = next;
        }
        i += inline[0].length;
        continue;
      }
      const close = text.indexOf("]", i + 1);
      if (close < 0) break;
      const inner = text.slice(i + 1, close);
      // Not every bracket is a chord: `[|` is a repeat sign. Only accept an
      // inner span made of pitches, accidentals, octave marks and spaces.
      if (!/^[\^_=A-Ga-g',\s]+$/.test(inner)) {
        i += 1;
        continue;
      }
      const pitches: number[] = [];
      let j = 0;
      while (j < inner.length) {
        const part = /^\s*([\^_=]{0,2})([A-Ga-g])([',]*)/.exec(inner.slice(j));
        if (!part) {
          j += 1;
          continue;
        }
        const explicit = accidentalOffset(part[1]!);
        const letter = part[2]!.toUpperCase();
        if (explicit !== null) target.accidental[letter] = explicit;
        const marks = {
          up: (part[3]!.match(/'/g) ?? []).length,
          down: (part[3]!.match(/,/g) ?? []).length,
        };
        const acc = explicit ?? target.accidental[letter] ?? null;
        pitches.push(pitchNumber(part[2]!, marks, acc, ctx.key));
        j += part[0].length;
      }
      const { factor, next: afterLength } = readLength(text, close + 1);
      let tie = false;
      let next = afterLength;
      if (text[afterLength] === "-") {
        tie = true;
        next = afterLength + 1;
      }
      if (pitches.length > 0) addEvent(pitches, factor * unitBeats(), tie);
      else target.atBeats += factor * unitBeats();
      i = next;
      continue;
    }
    if (ch === "z" || ch === "x" || ch === "Z") {
      const { factor, next } = readLength(text, i + 1);
      // `Z` is a whole-bar rest: its multiplier counts bars from `M:`, not
      // note units. `z` / `x` are ordinary rests in `L:` units.
      const length = ch === "Z" ? factor * ctx.meter.beatsPerBar : factor * unitBeats();
      target.ties.clear();
      target.atBeats += length;
      i = next;
      continue;
    }
    const note = /^([\^_=]{0,2})([A-Ga-g])([',]*)/.exec(text.slice(i));
    if (!note) {
      // Anything else (broken rhythm marks, decorations) is skipped one
      // character at a time rather than aborting the voice.
      i += 1;
      continue;
    }
    const explicit = accidentalOffset(note[1]!);
    const letter = note[2]!.toUpperCase();
    if (explicit !== null) target.accidental[letter] = explicit;
    const marks = {
      up: (note[3]!.match(/'/g) ?? []).length,
      down: (note[3]!.match(/,/g) ?? []).length,
    };
    const pitch = pitchNumber(
      note[2]!,
      marks,
      explicit ?? target.accidental[letter] ?? null,
      ctx.key,
    );
    const afterPitch = i + note[0].length;
    const { factor, next: afterLength } = readLength(text, afterPitch);
    let tie = false;
    let next = afterLength;
    if (text[afterLength] === "-") {
      tie = true;
      next = afterLength + 1;
    }
    addEvent([pitch], factor * unitBeats(), tie);
    i = next;
  }
  return target;
}

/* --------------------------------------------------------------- score */

const round4 = (value: number): number => Math.round(value * 1e4) / 1e4;

/**
 * Read an ABC score.
 *
 * Voices are independent sequences: each starts at 0, as ABC singers do. The
 * flow of a voice is linear — no repeats are expanded, so a `|: :|` score comes
 * back once through, which is the honest thing to draw rather than a guess at
 * how many times it goes round.
 *
 * `M:` decides what `Z` and `Z4` mean (a bar, or four bars); `L:` decides what
 * a bare note is worth; `Q:` is quarter-note beats per minute.
 */
export function abcToScore(abc: string): AbcScore {
  const ctx = newMusicContext();
  const voices = new Map<string, AbcVoiceState>();
  const voiceOrder: string[] = [];
  const stateFor = (name: string): AbcVoiceState => {
    let state = voices.get(name);
    if (!state) {
      // The first voice carries the melody and is played a little louder, which
      // is how the score panel has always coloured the two voices.
      state = emptyVoiceState(voiceOrder.length === 0 ? 0.8 : 0.55);
      voices.set(name, state);
      voiceOrder.push(name);
    }
    return state;
  };

  for (const rawLine of abc.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    // A full-line comment carries no music; the field parser would skip it
    // anyway, but short-circuiting keeps `% foo: bar` out of the fields.
    if (rawLine.trimStart().startsWith("%")) continue;
    const field = parseAbcField(rawLine);
    if (field) {
      if (field.name === "V") {
        const declaration = parseVoiceDeclaration(field.value);
        ctx.voice = declaration.id;
        stateFor(declaration.id);
      } else {
        applyAbcField(field.name, field.value, ctx);
      }
      continue;
    }
    // Inline `[V:]` switches the voice for the rest of this line and for the
    // lines that follow it.
    parseMusicLine(rawLine, ctx, stateFor(ctx.voice), (name) => stateFor(name));
  }

  const beatsPerSecond = ctx.bpm / 60;
  const notes = voiceOrder
    .flatMap((name) => stateFor(name).notes)
    .map((event) => ({
      note: Math.max(0, Math.min(127, Math.round(event.note))),
      velocity: event.velocity,
      start_s: round4(event.startBeats / beatsPerSecond),
      duration_s: round4(event.durationBeats / beatsPerSecond),
    }))
    .sort((a, b) => a.start_s - b.start_s || a.note - b.note);

  return { notes, bpm: ctx.bpm, voices: voiceOrder };
}
