/**
 * SoulX-Singer SVS: sing given words on a given melody.
 *
 * The runtime takes no MIDI and no bare lyrics — it wants the upstream
 * metadata format, one JSON array of segments whose `phoneme`, `duration`,
 * `note_pitch` and `note_type` arrays line up token for token, with segment
 * times in milliseconds and durations in seconds. What makes that reachable
 * here is the phoneme vocabulary: every Chinese token is `<pinyin><tone>`
 * (`zh_ci3`, `zh_ke4`, `zh_a5`), so a pinyin library is the whole front end.
 *
 * Two inputs come out of what this app already has: the melody is read off a
 * score (SheetSage2, the same transcription the score panel uses), and the
 * words are what the person typed. The reference segment describes the clip
 * that carries the timbre; its own phonemes are not known here, so it reuses
 * the target's tokens over its own length — an approximation, and the reason
 * the panel says the timbre match is unverified.
 */

import { pinyin } from "pinyin-pro";

export interface SingNote {
  /** MIDI note number; 60 is middle C. */
  midi: number;
  /** Where the note starts, in seconds from the top of the melody. */
  startS: number;
  /** How long it lasts, in seconds. */
  durS: number;
}

/** Seconds a score's default note length lasts, from its own `Q:` header. */
function defaultNoteSeconds(abc: string): { unit: number; bpm: number } {
  const tempo = /^Q:\s*(\d+)\s*\/\s*(\d+)\s*=\s*(\d+)/m.exec(abc);
  const unit = /^L:\s*(\d+)\s*\/\s*(\d+)/m.exec(abc);
  const bpm = tempo ? Number(tempo[3]) : 120;
  // `Q:1/4=120` is "120 of the L: unit per minute" in practice for the scores
  // this writes: one whole note lasts 60 / bpm × (Q numerator / denominator).
  const beatWhole = tempo ? Number(tempo[1]) / Number(tempo[2]) : 0.25;
  const unitWhole = unit ? Number(unit[1]) / Number(unit[2]) : 0.125;
  return { unit: (60 / bpm) * (unitWhole / beatWhole), bpm };
}

/** Seconds one bar lasts, from the score's own `M:` and `Q:`. */
function barSeconds(abc: string): number {
  const meter = /^M:\s*(\d+)\s*\/\s*(\d+)/m.exec(abc);
  const { unit, bpm } = defaultNoteSeconds(abc);
  if (!meter) return unit * 8;
  const barWhole = Number(meter[1]) / Number(meter[2]);
  // One whole note lasts as many L: units as fit a bar's worth of tempo.
  const wholeNote = unit * (bpm / 60) * (60 / bpm);
  void wholeNote;
  return barWhole * (60 / bpm) * 4;
}

/** `2`, `/2`, `3/2`, `//`, `>`, `>` halves — the length suffix of a note. */
function lengthFactor(suffix: string): number {
  if (!suffix) return 1;
  let factor = 1;
  const fraction = /^(\d*)\/(\d*)/.exec(suffix);
  const multiply = /^(\d+)/.exec(suffix);
  if (fraction) {
    const num = fraction[1] ? Number(fraction[1]) : 1;
    const den = fraction[2] ? Number(fraction[2]) : 2;
    factor *= num / den;
  } else if (multiply) {
    factor *= Number(multiply[1]);
  }
  // ">" / "<" break a note into a dotted pair; the scores here use neither, and
  // guessing is worse than leaving the note at its written length.
  return factor;
}

/**
 * The melody in an ABC score, as notes with times.
 *
 * Deliberately small: this reads the one voice SheetSage2 writes — pitch
 * letters with accidentals and octave marks, length suffixes, bar lines, rests
 * and ties. Chords are read by their highest note; anything it cannot parse is
 * skipped rather than shifting every note after it.
 */
export function parseAbcNotes(abc: string, voice?: string): SingNote[] {
  const { unit } = defaultNoteSeconds(abc);
  const bar = barSeconds(abc);
  const pitches: Record<string, number> = {
    C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11,
  };
  const notes: SingNote[] = [];
  let time = 0;
  let previous: SingNote | null = null;
  /** Which voice is being read: a score here has Vocal and Ins, and mixing the
   *  two would interleave two melodies into one line. */
  let current: string | null = null;
  let firstVoice: string | null = null;
  for (const raw of abc.split(/\r?\n/)) {
    const switchTo = /^V:\s*(.+)$/.exec(raw.trim());
    if (switchTo) {
      // `V: Vocal clef=treble name="…"` — the name is the first word; the rest
      // of the line is formatting, and it differs between two occurrences of the
      // same voice.
      current = switchTo[1]!.trim().split(/\s+/)[0] ?? null;
      if (firstVoice === null) firstVoice = current;
      continue;
    }
    if (!raw.trim() || /^%/.test(raw) || /^[A-Za-z]:/.test(raw)) continue;
    const wanted = voice ?? firstVoice;
    if (wanted !== null && current !== null && current !== wanted) continue;
    const line = raw.replace(/%.*$/, "").replace(/^\[[A-Za-z]:[^\]]*\]/g, "");
    let i = 0;
    while (i < line.length) {
      const ch = line[i]!;
      if (/[\s|:\]]/.test(ch) || /[0-9]/.test(ch)) {
        i += 1;
        continue;
      }
      // A chord: take the top note, then skip the group.
      if (ch === "[") {
        const close = line.indexOf("]", i);
        const inner = close === -1 ? line.slice(i + 1) : line.slice(i + 1, close);
        const top = inner.split(/\s+/).filter(Boolean).at(-1) ?? "";
        i = close === -1 ? line.length : close + 1;
        // The chord's top note, read the same way a single note is.
        const chord = /^(\^{1,2}|_{1,2}|=)?([A-Ga-g])([,']*)(\d*(?:\/\d*)?)/.exec(top);
        if (chord) {
          const [, accidental = "", letter, octaveMarks = "", lengthText = ""] = chord;
          let midi = 60 + pitches[letter!.toUpperCase()]!;
          if (letter === letter!.toLowerCase()) midi += 12;
          midi += 12 * octaveMarks.split("'").length - 12 * octaveMarks.split(",").length;
          if (accidental.startsWith("^")) midi += accidental.length;
          if (accidental.startsWith("_")) midi -= accidental.length;
          const durS = Math.max(0.02, unit * lengthFactor(lengthText));
          const note = { midi, startS: time, durS };
          notes.push(note);
          time += durS;
          previous = note;
        }
        continue;
      }
      if (ch === "(" || ch === ")" || ch === "{" || ch === "}" || ch === "!" || ch === "+") {
        i += 1;
        continue;
      }
      // A note or a rest, with whatever precedes (accidental) and follows it.
      const match = /^(\^{1,2}|_{1,2}|=)?([A-Ga-gzZxX])([,']*)(\d*(?:\/\d*)?)(-)?/.exec(
        line.slice(i),
      );
      if (!match) {
        i += 1;
        continue;
      }
      i += match[0].length;
      const [, accidental = "", letter, octaveMarks = "", lengthText = "", tie = ""] = match;
      const durS = Math.max(0.02, unit * lengthFactor(lengthText));
      if (/[zZxX]/.test(letter)) {
        // A capital Z is a multi-measure rest: n bars, not n default notes.
        const bars = lengthText ? Number(lengthText.replace(/\D/g, "")) : 1;
        time += /[Z]/.test(letter) ? Math.max(1, bars) * bar : durS;
        previous = null;
        continue;
      }
      let midi = 60 + pitches[letter.toUpperCase()]!;
      if (letter === letter.toLowerCase()) midi += 12;
      midi += 12 * octaveMarks.split("'").length - 12 * octaveMarks.split(",").length;
      if (accidental.startsWith("^")) midi += accidental.length;
      if (accidental.startsWith("_")) midi -= accidental.length;
      // A tie continues the note before it instead of starting a new one.
      if (previous && tie) {
        previous.durS += durS;
        time += durS;
        continue;
      }
      const note = { midi, startS: time, durS };
      notes.push(note);
      time += durS;
      previous = tie ? note : null;
    }
  }
  return notes;
}

/** One `zh_<pinyin><tone>` token per Chinese character; other characters go. */
export function phoneTokens(lyrics: string): string[] {
  const out: string[] = [];
  for (const ch of lyrics) {
    if (!/[\u4e00-\u9fff]/.test(ch)) continue;
    const [syllable] = pinyin(ch, { type: "array", toneType: "num", nonZh: "removed" });
    if (!syllable) continue;
    // The vocabulary spells the neutral tone 5; pinyin-pro writes it 0.
    const token = syllable.replace(/0$/, "5").toLowerCase();
    out.push(`zh_${token}`);
  }
  return out;
}

/**
 * One syllable per note.
 *
 * A lyric with fewer syllables than the melody repeats its last one (a hummed
 * tail is ordinary singing); more syllables than notes splits the widest notes
 * in two, which keeps the words in order without moving the melody.
 */
export function alignSyllables(
  tokens: string[],
  notes: SingNote[],
): { tokens: string[]; notes: SingNote[] } {
  if (!tokens.length || !notes.length) return { tokens: [], notes: [] };
  let toks = [...tokens];
  let ns = notes.map((n) => ({ ...n }));
  while (toks.length < ns.length) toks.push(toks.at(-1)!);
  while (toks.length > ns.length) {
    // Split the longest note, so each extra syllable lands where there is room.
    let widest = 0;
    for (let i = 1; i < ns.length; i += 1) if (ns[i]!.durS > ns[widest]!.durS) widest = i;
    const target = ns[widest]!;
    const half = target.durS / 2;
    const tail = { midi: target.midi, startS: target.startS + half, durS: half };
    target.durS = half;
    ns = [...ns.slice(0, widest + 1), tail, ...ns.slice(widest + 1)];
    // Two notes per syllable now: give the new note the next token by inserting
    // a copy of the syllable being split, so words stay in order.
    toks = [...toks.slice(0, widest + 1), toks[widest]!, ...toks.slice(widest + 1)];
  }
  return { tokens: toks, notes: ns };
}

export interface SingSegmentInput {
  tokens: string[];
  notes: SingNote[];
  /** The written words, for the `text` field. Informational. */
  lyrics: string;
}

/** The upstream segment object, as the runtime reads it. */
function segment(input: SingSegmentInput, startS: number, language = "Chinese"): string {
  const lead = 0.05;
  const tail = 0.05;
  const durations = [lead, ...input.notes.map((n) => n.durS), tail];
  const pitches = [0, ...input.notes.map((n) => n.midi), 0];
  const types = [1, ...input.notes.map(() => 2), 1];
  const tokens = ["<SP>", ...input.tokens, "<SP>"];
  const total = durations.reduce((a, b) => a + b, 0);
  return JSON.stringify(
    {
      index: `vocal_${Math.round(startS * 1000)}_${Math.round((startS + total) * 1000)}`,
      language,
      time: [Math.round(startS * 1000), Math.round((startS + total) * 1000)],
      duration: durations.map((d) => d.toFixed(2)).join(" "),
      text: `<SP> ${input.lyrics} <SP>`,
      phoneme: tokens.join(" "),
      note_pitch: pitches.join(" "),
      note_type: types.join(" "),
    },
    null,
    2,
  );
}

/**
 * Both metadata files.
 *
 * `control=score` means the runtime reads `note_pitch` and does not need an F0
 * contour, so neither file carries one — the contour is the thing the upstream
 * preprocessor spends a pitch tracker on, and leaving it out is what keeps this
 * front end to a pinyin table.
 */
export function buildSingMetadata(input: {
  tokens: string[];
  notes: SingNote[];
  lyrics: string;
  /** Length of the reference clip, in seconds: its segment is stretched to it. */
  referenceSeconds: number;
  /** The words the *reference clip* sings, when the person told us. Without
   *  them the reference segment reuses the target's tokens — an approximation,
   *  since the runtime has no way to hear them for itself. */
  referenceTokens?: string[];
}): { target: string; reference: string } {
  const target = `[${segment(input, 0)}]`;
  const melodySeconds = input.notes.reduce((a, n) => a + n.durS, 0);
  // The runtime refuses a reference whose score outlasts its audio ("shorter
  // than its score"), and a segment also carries 0.1 s of padding, so the
  // stretch aims just inside the clip and never exceeds it.
  const usable = Math.max(0.2, input.referenceSeconds - 0.2);
  const scale = melodySeconds > 0.2 ? Math.min(1, usable / melodySeconds) : 1;
  const stretchedNotes = input.notes.map((n) => ({ ...n, durS: n.durS * scale }));
  const stretched: SingSegmentInput = {
    ...input,
    notes: stretchedNotes,
    tokens: input.referenceTokens?.length
      ? alignSyllables(input.referenceTokens, stretchedNotes).tokens
      : input.tokens,
    lyrics: input.referenceTokens?.length ? input.referenceTokens.join(" ") : input.lyrics,
  };
  const reference = `[${segment(stretched, 0)}]`;
  return { target, reference };
}
