/**
 * The Pattern editor's score model: real generated ABC → voices, sections and
 * blocks for the roll, and edited notes → only the edited blocks rewritten.
 *
 * Fixtures are real scores stored by the app:
 *  - ACE_SCORE: `acemusic-v1-flash`, 4/4, Dm, 147 bpm — nine Vocal and nine Ins
 *    blocks of four bars (the last pair is 2 / 1 bars) under `% intro` and
 *    `% interlude`, with quoted chord symbols on the Vocal rests.
 *  - YUE2_SCORE: `hf-yue2-3b`, 3/4, Am, 98 bpm — every Vocal block is
 *    `Z|Z|Z|Z|` (whole-bar rests), and the last Ins block ties `b2-|b6`.
 *  - YUE2_Z4_SCORE: `hf-yue2-3b`, 4/4, Bb, 70 bpm — `Z4|` blocks and a
 *    duplicate empty `V: Ins` line that must not become a pattern.
 * The synthetic scores cover chord ties, fraction lengths, clipping and the
 * error paths.
 */

import { describe, expect, it } from "vitest";

import { abcToScore } from "@/lib/abc";
import type { MidiNote } from "@/lib/midi";
import {
  applyPatternEdits,
  PatternWriteError,
  parseScorePatterns,
} from "@/lib/score-patterns";
import type { ScorePatternDoc } from "@/lib/score-patterns";

const ACE_SCORE = [
  "X:1",
  "T:",
  "M:4/4",
  "L:1/16",
  "Q:1/4=147",
  "V: Vocal clef=treble name=\"Vocal Melody\" snm=\"Vocal\"",
  "V: Ins clef=treble name=\"Ins Melody\" snm=\"Inst.\"",
  "K:Dm",
  "% intro",
  "V: Vocal",
  "\"Dm\"z16|\"Dm\"z16|\"Dm\"z16|\"Dm\"z16|",
  "V: Ins",
  "D,D,D,D,D,2D,D,D,D,D,2D,D,D,D,|D,D,D,D,D,2D,D,D,D,D,2_E,E,E,E,|D,D,D,D,D,2D,D,D,D,D,2D,D,D,D,|D,D,D,D,D,2D,D,B,B,B,B,A,A,A,A,|",
  "V: Vocal",
  "\"Dm\"z16|\"Dm\"z16|\"Dm\"z16|\"Dm\"z16|",
  "V: Ins",
  "D2D2F2D2F2E2G2E2|F2D2F2D2F2E2G2E2|A2d2a2d2a2e2g2e2|f2d2f2d2f2e2g2e2|",
  "V: Vocal",
  "\"Dm\"z16|\"Dm\"z16|\"Bb\"z16|\"Bb\"z16|",
  "V: Ins",
  "d2d2f2d2f2e2g2e2|f2d2f2d2f2e2g2e2|a2d2a2d2a2e2g2e2|f2d2f2d2f2e2g2e2|",
  "V: Vocal",
  "\"Gm\"z16|\"Gm\"z16|\"A\"z16|\"A\"z16|",
  "V: Ins",
  "f2d2f2d2f2e2g2e2|f2d2f2d2f2e2g2e2|a2d2a2d2a2e2g2e2|f2d2f2d2f2e2g2e2|",
  "% interlude",
  "V: Vocal",
  "\"Dm\"z16|\"Dm\"z16|\"Bb\"z16|\"Bb\"z16|",
  "V: Ins",
  "d3d3d3d3d2e2|f3f3f3f3g2e2|d3d3d3d3d2e2|f3f3f3f3g2e2|",
  "V: Vocal",
  "\"Gm\"z16|\"Gm\"z16|\"A\"z16|\"A\"z16|",
  "V: Ins",
  "d3d3d3d3d2e2|f3f3f3f3g2e2|a3a3a3a3a2b2|a3a3a3a3a2b2|",
  "V: Vocal",
  "\"Dm\"z16|\"Dm\"z16|\"Bb\"z16|\"Bb\"z16|",
  "V: Ins",
  "f2d2f2d2f2e2g2e2|f2d2f2d2f2e2g2e2|a2d2a2d2a2e2g2e2|f2d2f2d2f2e2g2e2|",
  "V: Vocal",
  "\"Gm\"z16|\"Gm\"z16|\"A\"z16|\"A\"z16|",
  "V: Ins",
  "f2d2f2d2f2e2g2e2|f2d2f2d2f2e2g2e2|a2d2a2d2a2e2g2e2|f2d2f2d2f2e2g2e2|",
  "V: Vocal",
  "\"Dm\"z16|\"Dm\"z16|",
  "V: Ins",
  "d16|",
].join("\n");

const YUE2_SCORE = [
  "X:1",
  "T:",
  "M:3/4",
  "L:1/16",
  "Q:1/4=98",
  "V: Vocal clef=treble name=\"Vocal Melody\" snm=\"Vocal\"",
  "V: Ins clef=treble name=\"Ins Melody\" snm=\"Inst.\"",
  "K:Am",
  "% intro",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "A2d2c2B2c2e2|d4d2c2c2e2|c4B4c4|B4G8|",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "A2d2c2B2c2e2|d4c4c2d2|e4g4B2g2|d4c8|",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "A2d2c2B2c2e2|d4d4c2d2|c4c4c4|B4G4A2c2|",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "A4c4c2e2|d4d4c2d2|e4g4B2g2|d4c4c2d2|",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "a4f4g2f2|g4f4f2g2|e4d4c2B2|A8A2B2|",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "c4A4d4|B4E4A2B2|A8B2c2|B2A2B2e2g2e2|",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "a4z4c'2f'2|g'4f'4f'2g'2|e'4d'4c'2b2|a8a2b2|",
  "V: Vocal",
  "Z|Z|Z|",
  "V: Ins",
  "c'8d'2c'2|b4z4a2b2-|b6z6|",
].join("\n");

const YUE2_Z4_SCORE = [
  "X:1",
  "T:",
  "M:4/4",
  "L:1/16",
  "Q:1/4=70",
  "V: Vocal clef=treble name=\"Vocal Melody\" snm=\"Vocal\"",
  "V: Ins clef=treble name=\"Ins Melody\" snm=\"Inst.\"",
  "K:Bb",
  "% intro",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "B2F2B2F2B2F2Bcd2|A2F2A2F2A2F2ABc2|B4B4B4Bcd2|G4G4G4z4|",
  "% verse",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "Z4|",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "Z4|",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "Z4|",
  "V: Vocal",
  "Z|",
  "V: Ins",
  "V: Ins",
  "Z|",
].join("\n");

/**
 * A 4-bar Dm score with one Ins block, for the writeback edge cases. It is
 * built rather than copied so each case states its own music line.
 */
function syntheticScore(insMusic: string, meter = "4/4"): string {
  return [
    "X:1",
    "T:",
    `M:${meter}`,
    "L:1/16",
    "Q:1/4=120",
    'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"',
    'V: Ins clef=treble name="Ins Melody" snm="Inst."',
    "K:Dm",
    "% intro",
    "V: Ins",
    insMusic,
  ].join("\n");
}

/** A 2-bar Dm score whose Ins block opens with a chord tie across the bar. */
const CHORD_SCORE = [
  "X:1",
  "T:",
  "M:4/4",
  "L:1/16",
  "Q:1/4=120",
  'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"',
  'V: Ins clef=treble name="Ins Melody" snm="Inst."',
  "K:Dm",
  "% intro",
  "V: Vocal",
  '"Dm"z16|"Dm"z16|',
  "V: Ins",
  '"Dm"z8[CEG]8-|"Bb"[CEG]8[DFA]8|',
].join("\n");

/* ------------------------------------------------------------------ helpers */

/** Seconds back to quarter-note beats, so assertions read like the ABC. */
function beatNotes(notes: MidiNote[], bpm: number): [number, number, number][] {
  const secondsPerBeat = 60 / bpm;
  const round = (value: number): number => Math.round(value * 1e4) / 1e4;
  return notes.map((note) => [
    note.note,
    round(note.start_s / secondsPerBeat),
    round(note.duration_s / secondsPerBeat),
  ]);
}

/** Every pattern's notes moved onto the score's one timeline. */
function absoluteNotes(doc: ScorePatternDoc): MidiNote[] {
  return doc.patterns.flatMap((pattern) =>
    pattern.notes.map((note) => ({ ...note, start_s: note.start_s + pattern.startS })),
  );
}

/** Multiset of pitch / start / length / velocity, at the precision the score panel uses. */
function noteSet(notes: MidiNote[]): string[] {
  const round = (value: number): number => Math.round(value * 1e4) / 1e4;
  return notes
    .map((n) => `${n.note}@${round(n.start_s)}:${round(n.duration_s)}:${n.velocity}`)
    .sort();
}

/** The line indexes where two texts differ (after splitting on \n). */
function changedLines(before: string, after: string): number[] {
  const a = before.split("\n");
  const b = after.split("\n");
  expect(b).toHaveLength(a.length);
  const changed: number[] = [];
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) changed.push(i);
  }
  return changed;
}

/** Pattern lookup by voice + start bar, which is what the UI shows. */
function patternAt(doc: ScorePatternDoc, voice: string, startBar: number) {
  const pattern = doc.patterns.find((p) => p.voice === voice && p.startBar === startBar);
  if (!pattern) throw new Error(`no ${voice} pattern at bar ${startBar}`);
  return pattern;
}

/** Catch a PatternWriteError and hand it back for assertions. */
function caught(fn: () => unknown): PatternWriteError {
  try {
    fn();
  } catch (error) {
    if (error instanceof PatternWriteError) return error;
    throw error;
  }
  throw new Error("expected a PatternWriteError");
}

/* ------------------------------------------------------------------ real ACE */

describe("real ACE-Step score (4/4, Dm, 147 bpm)", () => {
  const doc = parseScorePatterns(ACE_SCORE);
  const barS = 4 * (60 / 147);
  const beat = 60 / 147;

  it("reads the header, voices and timebase", () => {
    expect(doc.bpm).toBe(147);
    expect(doc.meter).toBe("4/4");
    expect(doc.beatsPerBar).toBe(4);
    expect(doc.key).toBe("Dm");
    expect(doc.voices).toEqual([
      { id: "Vocal", name: "Vocal Melody", short: "Vocal" },
      { id: "Ins", name: "Ins Melody", short: "Inst." },
    ]);
    expect(doc.totalBars).toBe(34);
    expect(doc.durationS).toBeCloseTo(34 * barS, 9);
    expect(doc.patterns).toHaveLength(18);
  });

  it("is one block per V: line, sorted by voice then start, ids p0..p17", () => {
    expect(doc.patterns.map((p) => p.voice)).toEqual([
      ...Array<string>(9).fill("Vocal"),
      ...Array<string>(9).fill("Ins"),
    ]);
    expect(doc.patterns.map((p) => p.id)).toEqual(doc.patterns.map((_, i) => `p${i}`));
    // index is the 0-based ordinal within the voice, not the global position.
    expect(doc.patterns.map((p) => p.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(doc.patterns.map((p) => p.voiceIndex)).toEqual([
      ...Array<number>(9).fill(0),
      ...Array<number>(9).fill(1),
    ]);
  });

  it("maps sections, start bars and bars for both voices", () => {
    const vocal = doc.patterns.filter((p) => p.voice === "Vocal");
    const ins = doc.patterns.filter((p) => p.voice === "Ins");
    expect(vocal.map((p) => p.startBar)).toEqual([0, 4, 8, 12, 16, 20, 24, 28, 32]);
    expect(vocal.map((p) => p.bars)).toEqual([4, 4, 4, 4, 4, 4, 4, 4, 2]);
    expect(ins.map((p) => p.startBar)).toEqual([0, 4, 8, 12, 16, 20, 24, 28, 32]);
    expect(ins.map((p) => p.bars)).toEqual([4, 4, 4, 4, 4, 4, 4, 4, 1]);
    expect(vocal.map((p) => p.section)).toEqual([
      "intro", "intro", "intro", "intro",
      "interlude", "interlude", "interlude", "interlude", "interlude",
    ]);
    expect(vocal.map((p) => p.sectionIndex)).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1]);
    expect(ins.map((p) => p.section)).toEqual(vocal.map((p) => p.section));
    expect(ins.map((p) => p.sectionIndex)).toEqual(vocal.map((p) => p.sectionIndex));
    // 16 beats of intro + 16 of interlude; startS = startBar * barS.
    expect(vocal[4]!.startS).toBeCloseTo(16 * barS, 9);
    expect(vocal[8]!.startS).toBeCloseTo(32 * barS, 9);
    expect(vocal[8]!.durationS).toBeCloseTo(2 * barS, 9);
    expect(ins[8]!.startS).toBeCloseTo(32 * barS, 9);
    expect(ins[8]!.durationS).toBeCloseTo(1 * barS, 9);
    expect(vocal[0]!.voiceName).toBe("Vocal Melody");
    expect(ins[0]!.voiceName).toBe("Ins Melody");
  });

  it("keeps quoted chord symbols per bar on the rest-only Vocal blocks", () => {
    const vocal = doc.patterns.filter((p) => p.voice === "Vocal");
    // All Vocal blocks in this score are rests, so the chords are the whole story.
    expect(vocal.every((p) => p.notes.length === 0)).toBe(true);
    expect(vocal[0]!.chords).toEqual(["Dm", "Dm", "Dm", "Dm"]);
    expect(vocal[2]!.chords).toEqual(["Dm", "Dm", "Bb", "Bb"]);
    expect(vocal[3]!.chords).toEqual(["Gm", "Gm", "A", "A"]);
    expect(vocal[4]!.chords).toEqual(["Dm", "Dm", "Bb", "Bb"]);
    expect(vocal[8]!.chords).toEqual(["Dm", "Dm"]);
    // The Ins blocks carry no chord symbols; bar-aligned array is all "".
    expect(patternAt(doc, "Ins", 0).chords).toEqual(["", "", "", ""]);
  });

  it("reads the first Ins block note-for-note on the 1/16 grid", () => {
    const first = patternAt(doc, "Ins", 0);
    expect(first.notes).toHaveLength(57);
    // The block opens D, D, D, D, D,2 ... — D3 on the sixteenth grid.
    expect(beatNotes(first.notes, 147).slice(0, 5)).toEqual([
      [50, 0, 0.25],
      [50, 0.25, 0.25],
      [50, 0.5, 0.25],
      [50, 0.75, 0.25],
      [50, 1, 0.5],
    ]);
    // Bar 2 ends on four _E, (Eb3) even though K:Dm has no flats on E.
    expect(beatNotes(first.notes, 147).slice(24, 28)).toEqual([
      [51, 7, 0.25],
      [51, 7.25, 0.25],
      [51, 7.5, 0.25],
      [51, 7.75, 0.25],
    ]);
    // Bar 4 ends on B, B, A, A: Bb3 (58, from the key) then A3 (57).
    expect(beatNotes(first.notes, 147).slice(-4)).toEqual([
      [57, 15, 0.25],
      [57, 15.25, 0.25],
      [57, 15.5, 0.25],
      [57, 15.75, 0.25],
    ]);
    expect(first.notes[0]!.start_s).toBe(0);
    expect(first.notes[0]!.duration_s).toBeCloseTo(0.25 * beat, 12);
    expect(first.notes[0]!.velocity).toBe(0.55);
  });

  it("reads the one-bar tail block (a whole note in 4/4)", () => {
    const last = patternAt(doc, "Ins", 32);
    expect(last.bars).toBe(1);
    expect(last.notes).toHaveLength(1);
    expect(last.notes[0]!.note).toBe(74); // d = D5
    expect(last.notes[0]!.start_s).toBe(0);
    expect(last.notes[0]!.duration_s).toBeCloseTo(4 * beat, 9);
  });

  it("flattens back to exactly the notes abcToScore reads", () => {
    const flat = absoluteNotes(doc);
    const direct = abcToScore(ACE_SCORE).notes;
    expect(flat).toHaveLength(266);
    expect(direct).toHaveLength(266);
    expect(noteSet(flat)).toEqual(noteSet(direct));
  });
});

/* ------------------------------------------------------------------ real YuE2 */

describe("real YuE2 3/4 score with Z whole-bar rests (Am, 98 bpm)", () => {
  const doc = parseScorePatterns(YUE2_SCORE);
  const barS = 3 * (60 / 98);

  it("counts Z and Z4 by the 3/4 meter", () => {
    expect(doc.bpm).toBe(98);
    expect(doc.meter).toBe("3/4");
    expect(doc.beatsPerBar).toBe(3);
    expect(doc.key).toBe("Am");
    expect(doc.patterns).toHaveLength(16);
    expect(doc.totalBars).toBe(31);
    expect(doc.durationS).toBeCloseTo(31 * barS, 9);

    const vocal = doc.patterns.filter((p) => p.voice === "Vocal");
    const ins = doc.patterns.filter((p) => p.voice === "Ins");
    // Seven four-bar `Z|Z|Z|Z|` blocks and a three-bar `Z|Z|Z|` tail.
    expect(vocal.map((p) => p.bars)).toEqual([4, 4, 4, 4, 4, 4, 4, 3]);
    expect(vocal.map((p) => p.startBar)).toEqual([0, 4, 8, 12, 16, 20, 24, 28]);
    expect(vocal.every((p) => p.notes.length === 0)).toBe(true);
    expect(vocal.every((p) => p.section === "intro" && p.sectionIndex === 0)).toBe(true);
    expect(vocal[0]!.durationS).toBeCloseTo(4 * barS, 9); // 4 bars, not 4 beats
    expect(vocal[7]!.startS).toBeCloseTo(28 * barS, 9);
    expect(vocal[7]!.durationS).toBeCloseTo(3 * barS, 9);
    expect(ins.map((p) => p.bars)).toEqual([4, 4, 4, 4, 4, 4, 4, 3]);
    expect(ins.map((p) => p.startBar)).toEqual([0, 4, 8, 12, 16, 20, 24, 28]);
    expect(ins[0]!.durationS).toBeCloseTo(4 * barS, 9);
  });

  it("reads the first Ins block's notes", () => {
    const first = patternAt(doc, "Ins", 0);
    // A2d2c2B2c2e2| in K:Am: A4 D5 C5 B4 C5 E5, half a beat each.
    expect(beatNotes(first.notes, 98).slice(0, 6)).toEqual([
      [69, 0, 0.5],
      [74, 0.5, 0.5],
      [72, 1, 0.5],
      [71, 1.5, 0.5],
      [72, 2, 0.5],
      [76, 2.5, 0.5],
    ]);
    expect(first.notes).toHaveLength(16);
    expect(first.chords).toEqual(["", "", "", ""]);
  });

  it("keeps the last Ins block's tie across its internal bar line", () => {
    const last = patternAt(doc, "Ins", 28);
    expect(last.bars).toBe(3);
    // c'8d'2c'2|b4z4a2b2-|b6z6| — the b2- ties into b6, so B5 lasts 2 beats.
    expect(beatNotes(last.notes, 98)).toEqual([
      [84, 0, 2],
      [86, 2, 0.5],
      [84, 2.5, 0.5],
      [83, 3, 1],
      [81, 5, 0.5],
      [83, 5.5, 2],
    ]);
  });

  it("flattens back to exactly the notes abcToScore reads", () => {
    const flat = absoluteNotes(doc);
    const direct = abcToScore(YUE2_SCORE).notes;
    expect(flat).toHaveLength(116);
    expect(direct).toHaveLength(116);
    expect(noteSet(flat)).toEqual(noteSet(direct));
  });
});

describe("real YuE2 4/4 score with Z4 blocks and an empty V: line (Bb, 70 bpm)", () => {
  const doc = parseScorePatterns(YUE2_Z4_SCORE);

  it("reads Z4 as four bars and skips the empty duplicate V: Ins", () => {
    expect(doc.bpm).toBe(70);
    expect(doc.meter).toBe("4/4");
    expect(doc.key).toBe("Bb");
    expect(doc.patterns).toHaveLength(10);
    expect(doc.totalBars).toBe(17);
    const vocal = doc.patterns.filter((p) => p.voice === "Vocal");
    const ins = doc.patterns.filter((p) => p.voice === "Ins");
    // Intro (4) + three verse blocks (12) + one-bar tail = 17 bars.
    expect(vocal.map((p) => p.startBar)).toEqual([0, 4, 8, 12, 16]);
    expect(vocal.map((p) => p.bars)).toEqual([4, 4, 4, 4, 1]);
    expect(ins.map((p) => p.startBar)).toEqual([0, 4, 8, 12, 16]);
    expect(ins.map((p) => p.bars)).toEqual([4, 4, 4, 4, 1]);
    expect(vocal.map((p) => p.section)).toEqual(["intro", "verse", "verse", "verse", "verse"]);
    expect(ins.map((p) => p.section)).toEqual(["intro", "verse", "verse", "verse", "verse"]);
    expect(vocal.map((p) => p.sectionIndex)).toEqual([0, 1, 1, 1, 1]);
    // The empty `V: Ins` before the final `V: Ins` did not become a pattern:
    // the tail Ins block still starts at bar 16 and is one bar of Z|.
    expect(patternAt(doc, "Ins", 16).notes).toEqual([]);
    expect(patternAt(doc, "Ins", 16).bars).toBe(1);
    // Intro Ins is the only one with notes.
    expect(patternAt(doc, "Ins", 0).notes).toHaveLength(27);
    expect(ins.slice(1).every((p) => p.notes.length === 0)).toBe(true);
  });

  it("flattens back to exactly the notes abcToScore reads", () => {
    const flat = absoluteNotes(doc);
    const direct = abcToScore(YUE2_Z4_SCORE).notes;
    expect(flat).toHaveLength(27);
    expect(noteSet(flat)).toEqual(noteSet(direct));
  });
});

/* ------------------------------------------------------------------ sections */

describe("sections and voice metadata", () => {
  const abc = [
    "X:1",
    "% generated by a test, not a section",
    "M:4/4",
    "L:1/16",
    "Q:1/4=120",
    'V: Lead snm="Lead Short"',
    "V: Bass",
    "K:C",
    "% verse",
    "V: Lead",
    "C4|D4|E4|F4|",
    "V: Bass",
    "E4|",
  ].join("\n");

  it("takes sections from full-line % markers after K:, never header comments", () => {
    const doc = parseScorePatterns(abc);
    expect(doc.voices).toEqual([
      { id: "Lead", name: "Lead Short", short: "Lead Short" },
      { id: "Bass", name: "Bass", short: null },
    ]);
    expect(doc.patterns.map((p) => [p.voice, p.section, p.sectionIndex])).toEqual([
      ["Lead", "verse", 0],
      ["Bass", "verse", 0],
    ]);
    expect(doc.patterns.every((p) => p.voiceName === (p.voice === "Lead" ? "Lead Short" : "Bass"))).toBe(true);
    // C4 D4 E4 F4 is four beats = one 4/4 bar; E4 is one beat, padded to a bar.
    expect(beatNotes(doc.patterns[0]!.notes, 120)).toEqual([
      [60, 0, 1],
      [62, 1, 1],
      [64, 2, 1],
      [65, 3, 1],
    ]);
    expect(doc.patterns.map((p) => p.bars)).toEqual([1, 1]);
    expect(doc.totalBars).toBe(1);
    expect(doc.durationS).toBeCloseTo(2, 9);
  });

  it("falls back to Section 1 when the score has no marker", () => {
    const doc = parseScorePatterns(abc.replace("% verse\n", ""));
    expect(doc.patterns.map((p) => [p.section, p.sectionIndex])).toEqual([
      ["Section 1", 0],
      ["Section 1", 0],
    ]);
  });

  it("treats an unreadable or empty score as an empty document", () => {
    expect(parseScorePatterns("")).toEqual({
      bpm: 120,
      meter: "4/4",
      beatsPerBar: 4,
      key: "C",
      voices: [],
      patterns: [],
      totalBars: 0,
      durationS: 0,
    });
    expect(parseScorePatterns("X:1\nT:\nK:C\n").patterns).toEqual([]);
  });
});

/* ------------------------------------------------------------------ writeback */

describe("applyPatternEdits", () => {
  const beat = 60 / 147;

  it("rewrites only the edited block's music line", () => {
    const doc = parseScorePatterns(ACE_SCORE);
    const target = patternAt(doc, "Ins", 0);
    const edited = applyPatternEdits(ACE_SCORE, {
      [target.id]: [
        { note: 62, velocity: 0.55, start_s: 0, duration_s: beat },
        { note: 65, velocity: 0.55, start_s: beat, duration_s: beat },
        { note: 66, velocity: 0.55, start_s: 4 * beat, duration_s: 0.5 * beat },
        { note: 69, velocity: 0.55, start_s: 4.5 * beat, duration_s: 0.5 * beat },
      ],
    });
    // Exactly one line changed: the first Ins block's music line (line 12).
    expect(changedLines(ACE_SCORE, edited)).toEqual([12]);
    const before = ACE_SCORE.split("\n");
    const after = edited.split("\n");
    expect(before[12]).toMatch(/^D,D,D,D,D,2/);
    // Bar 1: D4 F4 then two beats' rest. Bar 2: _G2 (Gb4) A2 then three
    // beats' rest. Bars 3 and 4 are full-bar rests. The block keeps 4 bars.
    expect(after[12]).toBe("D4F4z8|_G2A2z12|z16|z16|");
    // Header, V: declarations, section comments, chord-bearing Vocal blocks
    // and every other Ins block are byte-identical.
    expect(after.slice(0, 12)).toEqual(before.slice(0, 12));
    expect(after.slice(13)).toEqual(before.slice(13));
    expect(after[8]).toBe("% intro");
    expect(after[25]).toBe("% interlude");
    expect(after[10]).toBe('"Dm"z16|"Dm"z16|"Dm"z16|"Dm"z16|');
    expect(after[11]).toBe("V: Ins");

    const reparsed = parseScorePatterns(edited);
    expect(reparsed.patterns).toHaveLength(18);
    expect(reparsed.totalBars).toBe(34);
    expect(reparsed.patterns.map((p) => p.id)).toEqual(doc.patterns.map((p) => p.id));
    expect(reparsed.patterns.map((p) => [p.startBar, p.bars, p.section])).toEqual(
      doc.patterns.map((p) => [p.startBar, p.bars, p.section]),
    );
    const changed = patternAt(reparsed, "Ins", 0);
    expect(beatNotes(changed.notes, 147)).toEqual([
      [62, 0, 1],
      [65, 1, 1],
      [66, 4, 0.5],
      [69, 4.5, 0.5],
    ]);
    expect(changed.chords).toEqual(["", "", "", ""]);
    // Every other pattern comes back untouched.
    for (const pattern of doc.patterns) {
      if (pattern.id === target.id) continue;
      expect(patternAt(reparsed, pattern.voice, pattern.startBar).notes).toEqual(pattern.notes);
      expect(patternAt(reparsed, pattern.voice, pattern.startBar).chords).toEqual(pattern.chords);
    }
  });

  it("edits several blocks in one pass and leaves the rest alone", () => {
    const doc = parseScorePatterns(ACE_SCORE);
    const first = patternAt(doc, "Ins", 0);
    const second = patternAt(doc, "Ins", 4);
    const edited = applyPatternEdits(ACE_SCORE, {
      [first.id]: [{ note: 50, velocity: 0.55, start_s: 0, duration_s: 4 * beat }],
      [second.id]: [
        { note: 60, velocity: 0.55, start_s: 0, duration_s: beat },
        { note: 64, velocity: 0.55, start_s: beat, duration_s: beat },
      ],
    });
    // The first Ins block is line 12; the second (start bar 4) is line 16.
    const changed = changedLines(ACE_SCORE, edited);
    expect(changed).toEqual([12, 16]);
    const after = edited.split("\n");
    expect(after[12]).toBe("D,16|z16|z16|z16|");
    expect(after[16]).toBe("C4E4z8|z16|z16|z16|");
    const reparsed = parseScorePatterns(edited);
    expect(reparsed.totalBars).toBe(34);
    expect(beatNotes(patternAt(reparsed, "Ins", 0).notes, 147)).toEqual([[50, 0, 4]]);
    expect(beatNotes(patternAt(reparsed, "Ins", 4).notes, 147)).toEqual([
      [60, 0, 1],
      [64, 1, 1],
    ]);
    for (const pattern of doc.patterns) {
      if (pattern.id === first.id || pattern.id === second.id) continue;
      expect(patternAt(reparsed, pattern.voice, pattern.startBar).notes).toEqual(pattern.notes);
    }
  });

  it("adds a note to a rest-only Vocal block and keeps its chord symbols", () => {
    const doc = parseScorePatterns(ACE_SCORE);
    const vocal0 = patternAt(doc, "Vocal", 0);
    expect(vocal0.notes).toEqual([]);
    const edited = applyPatternEdits(ACE_SCORE, {
      [vocal0.id]: [{ note: 69, velocity: 0.8, start_s: 4 * beat, duration_s: 2 * beat }],
    });
    // Line 10 is the first Vocal block; line 9 is its V: Vocal line.
    expect(changedLines(ACE_SCORE, edited)).toEqual([10]);
    const after = edited.split("\n");
    expect(after[9]).toBe("V: Vocal");
    expect(after[10]).toBe('"Dm"z16|"Dm"A8z8|"Dm"z16|"Dm"z16|');

    const reparsed = parseScorePatterns(edited);
    const pattern = patternAt(reparsed, "Vocal", 0);
    expect(pattern.bars).toBe(4);
    expect(beatNotes(pattern.notes, 147)).toEqual([[69, 4, 2]]);
    expect(pattern.chords).toEqual(["Dm", "Dm", "Dm", "Dm"]);
    expect(reparsed.totalBars).toBe(34);
    expect(reparsed.patterns).toHaveLength(18);
    // The rest of the score, including the other three intro Vocal blocks.
    expect(after.slice(11)).toEqual(ACE_SCORE.split("\n").slice(11));
  });

  it("adds notes inside a Z block in 3/4 and keeps its four bars", () => {
    const doc = parseScorePatterns(YUE2_SCORE);
    const vocal0 = patternAt(doc, "Vocal", 0);
    const beat = 60 / 98;
    const edited = applyPatternEdits(YUE2_SCORE, {
      [vocal0.id]: [
        { note: 69, velocity: 0.8, start_s: 0, duration_s: 3 * beat },
        { note: 71, velocity: 0.8, start_s: 3 * beat, duration_s: 1.5 * beat },
      ],
    });
    // `Z|Z|Z|Z|` becomes an A whole bar, then B for half a bar + rest, then rests.
    expect(changedLines(YUE2_SCORE, edited)).toEqual([10]);
    expect(edited.split("\n")[10]).toBe("A12|B6z6|z12|z12|");
    const pattern = patternAt(parseScorePatterns(edited), "Vocal", 0);
    expect(pattern.bars).toBe(4);
    expect(beatNotes(pattern.notes, 98)).toEqual([
      [69, 0, 3],
      [71, 3, 1.5],
    ]);
    expect(parseScorePatterns(edited).totalBars).toBe(31);
  });

  it("re-emits chord symbols at bar starts and keeps other blocks byte-for-byte", () => {
    const doc = parseScorePatterns(CHORD_SCORE);
    const ins = patternAt(doc, "Ins", 0);
    const edited = applyPatternEdits(CHORD_SCORE, {
      [ins.id]: [
        { note: 60, velocity: 0.55, start_s: 0, duration_s: 3 },
        { note: 64, velocity: 0.55, start_s: 0, duration_s: 3 },
        { note: 67, velocity: 0.55, start_s: 0, duration_s: 3 },
        { note: 70, velocity: 0.55, start_s: 3, duration_s: 0.5 },
        { note: 71, velocity: 0.55, start_s: 3.5, duration_s: 0.5 },
      ],
    });
    // Only the Ins music line (line 12) changes; the Vocal block with its own
    // "Dm" symbols and both V: lines stay as they were.
    expect(changedLines(CHORD_SCORE, edited)).toEqual([12]);
    expect(edited.split("\n")[10]).toBe('"Dm"z16|"Dm"z16|');
    expect(edited.split("\n")[11]).toBe("V: Ins");
    // CEG is a 6-beat chord tied across the bar line, then Bb4 (`B` in K:Dm)
    // and B natural (`=B`) for one beat each.
    expect(edited.split("\n")[12]).toBe('"Dm"[CEG]16-|"Bb"[CEG]8B4=B4|');
    expect(edited.endsWith("|")).toBe(true); // no trailing newline appears

    const reparsed = parseScorePatterns(edited);
    const pattern = patternAt(reparsed, "Ins", 0);
    expect(pattern.bars).toBe(2);
    expect(pattern.chords).toEqual(["Dm", "Bb"]);
    expect(beatNotes(pattern.notes, 120)).toEqual([
      [60, 0, 6],
      [64, 0, 6],
      [67, 0, 6],
      [70, 6, 1],
      [71, 7, 1],
    ]);
    expect(patternAt(reparsed, "Vocal", 0).notes).toEqual([]);
  });

  it("writes note lengths as fractions of the L: unit", () => {
    const abc = syntheticScore("z16|z16|z16|z16|");
    const ins = patternAt(parseScorePatterns(abc), "Ins", 0);
    // At 120 bpm one quarter-note beat is 0.5 s; one 1/16-beat tick is 1/32 s.
    const tick = 0.5 / 16;
    const edited = applyPatternEdits(abc, {
      [ins.id]: [
        { note: 60, velocity: 0.55, start_s: 0, duration_s: 2 * tick }, // 1/2 L unit → C/2
        { note: 62, velocity: 0.55, start_s: 2 * tick, duration_s: 3 * tick }, // 3/4 → D3/4
        { note: 64, velocity: 0.55, start_s: 5 * tick, duration_s: 6 * tick }, // 3/2 → E3/2
        { note: 65, velocity: 0.55, start_s: 11 * tick, duration_s: 5 * tick }, // 5/4 → F5/4
      ],
    });
    const line = edited.split("\n")[10]!;
    expect(line).toBe("C/2D3/4E3/2F5/4z12|z16|z16|z16|");
    const pattern = patternAt(parseScorePatterns(edited), "Ins", 0);
    expect(pattern.bars).toBe(4);
    expect(beatNotes(pattern.notes, 120)).toEqual([
      [60, 0, 0.125],
      [62, 0.125, 0.1875],
      [64, 0.3125, 0.375],
      [65, 0.6875, 0.3125],
    ]);
  });

  it("splits and ties a note across a bar line, and clips at the pattern end", () => {
    const abc = syntheticScore("z16|z16|z16|z16|");
    const ins = patternAt(parseScorePatterns(abc), "Ins", 0);
    const beat = 0.5;
    const edited = applyPatternEdits(abc, {
      [ins.id]: [
        // G4 from beat 3.5 for one beat: crosses the bar line at beat 4.
        { note: 67, velocity: 0.55, start_s: 3.5 * beat, duration_s: 1 * beat },
        // A4 from beat 15 for three beats: clipped to the pattern end (beat 16).
        { note: 69, velocity: 0.55, start_s: 15 * beat, duration_s: 3 * beat },
        // B4 from beat 17: entirely past the 4-bar pattern, so dropped.
        { note: 71, velocity: 0.55, start_s: 17 * beat, duration_s: 1 * beat },
      ],
    });
    expect(edited.split("\n")[10]).toBe("z14G2-|G2z14|z16|z12A4|");
    const pattern = patternAt(parseScorePatterns(edited), "Ins", 0);
    expect(pattern.bars).toBe(4);
    expect(beatNotes(pattern.notes, 120)).toEqual([
      [67, 3.5, 1],
      [69, 15, 1],
    ]);
  });

  it("keeps CRLF line endings, an absent final newline, and ignores unknown ids", () => {
    const doc = parseScorePatterns(ACE_SCORE);
    const target = patternAt(doc, "Ins", 0);
    const crlf = ACE_SCORE.replace(/\n/g, "\r\n");
    const edited = applyPatternEdits(crlf, {
      [target.id]: [{ note: 50, velocity: 0.55, start_s: 0, duration_s: 4 * beat }],
    });
    // Every line ending is still CRLF; no bare LF was introduced.
    expect(edited.replace(/\r\n/g, "")).not.toContain("\n");
    const beforeLines = crlf.split("\r\n");
    const afterLines = edited.split("\r\n");
    expect(afterLines).toHaveLength(beforeLines.length);
    expect(afterLines.map((line, i) => (line === beforeLines[i] ? -1 : i)).filter((i) => i >= 0)).toEqual([12]);
    expect(afterLines[12]).toBe("D,16|z16|z16|z16|");
    expect(parseScorePatterns(edited).totalBars).toBe(34);

    // A score without a final newline stays without one.
    expect(CHORD_SCORE.endsWith("|")).toBe(true);
    const chordIns = patternAt(parseScorePatterns(CHORD_SCORE), "Ins", 0);
    const noNewline = applyPatternEdits(CHORD_SCORE, {
      [chordIns.id]: [{ note: 60, velocity: 0.55, start_s: 0, duration_s: 1 }],
    });
    expect(noNewline.endsWith("|")).toBe(true);
    // With a final newline, the edited last block keeps its newline.
    const withNewline = applyPatternEdits(`${CHORD_SCORE}\n`, {
      [chordIns.id]: [{ note: 60, velocity: 0.55, start_s: 0, duration_s: 1 }],
    });
    expect(withNewline.endsWith("|\n")).toBe(true);

    // No edits, or edits for ids that are not in the score: unchanged bytes.
    expect(applyPatternEdits(ACE_SCORE, {})).toBe(ACE_SCORE);
    expect(applyPatternEdits(ACE_SCORE, { nope: [] })).toBe(ACE_SCORE);
  });
});

/* ------------------------------------------------------------------ chords / ties */

describe("chord ties and pitch spelling", () => {
  it("parses a chord tie across the bar line: every pitch is extended", () => {
    const doc = parseScorePatterns(CHORD_SCORE);
    const ins = patternAt(doc, "Ins", 0);
    expect(ins.bars).toBe(2);
    expect(ins.chords).toEqual(["Dm", "Bb"]);
    // `[CEG]8-|[CEG]8` is one 4-beat chord from beat 2; `[DFA]8` is 2 beats at 6.
    expect(beatNotes(ins.notes, 120)).toEqual([
      [60, 2, 4],
      [64, 2, 4],
      [67, 2, 4],
      [62, 6, 2],
      [65, 6, 2],
      [69, 6, 2],
    ]);
    // abcToScore reads the same six notes from the same source.
    const direct = abcToScore(CHORD_SCORE).notes;
    expect(direct.map((n) => [n.note, n.start_s, n.duration_s])).toEqual(
      ins.notes.map((n) => [n.note, n.start_s, n.duration_s]),
    );
  });

  it("round-trips the chord tie and chord symbols when written back", () => {
    const doc = parseScorePatterns(CHORD_SCORE);
    const ins = patternAt(doc, "Ins", 0);
    // Re-emitting the parsed notes reproduces the chord-tie line verbatim.
    expect(applyPatternEdits(CHORD_SCORE, { [ins.id]: ins.notes })).toBe(CHORD_SCORE);
  });
});

/* ------------------------------------------------------------------ errors */

describe("PatternWriteError from applyPatternEdits", () => {
  const abc = syntheticScore("z16|z16|z16|z16|");
  const doc = parseScorePatterns(abc);
  const ins = patternAt(doc, "Ins", 0);
  const beat = 0.5;

  it("rejects notes that share a start but not a length", () => {
    const error = caught(() =>
      applyPatternEdits(abc, {
        [ins.id]: [
          { note: 60, velocity: 0.55, start_s: 0, duration_s: 1 },
          { note: 64, velocity: 0.55, start_s: 0, duration_s: 2 },
        ],
      }),
    );
    expect(error.code).toBe("overlap");
    expect(error.message).toContain("Pattern p0");
    expect(error.message).toContain("beat 0");
  });

  it("rejects a note that starts inside another", () => {
    const error = caught(() =>
      applyPatternEdits(abc, {
        [ins.id]: [
          { note: 60, velocity: 0.55, start_s: 0, duration_s: 2 },
          { note: 64, velocity: 0.55, start_s: 1, duration_s: 1 },
        ],
      }),
    );
    expect(error.code).toBe("overlap");
  });

  it("allows chords (same start and end) and adjacent notes", () => {
    const edited = applyPatternEdits(abc, {
      [ins.id]: [
        { note: 60, velocity: 0.55, start_s: 0, duration_s: beat },
        { note: 64, velocity: 0.55, start_s: beat, duration_s: beat },
        { note: 67, velocity: 0.55, start_s: beat, duration_s: beat },
      ],
    });
    expect(edited.split("\n")[10]).toBe("C4[EG]4z8|z16|z16|z16|");
    const pattern = patternAt(parseScorePatterns(edited), "Ins", 0);
    expect(beatNotes(pattern.notes, 120)).toEqual([
      [60, 0, 1],
      [64, 1, 1],
      [67, 1, 1],
    ]);
  });

  it("throws invalid for malformed notes, from applyPatternEdits only", () => {
    const cases: Array<[string, MidiNote]> = [
      ["zero length", { note: 60, velocity: 0.55, start_s: 0, duration_s: 0 }],
      ["negative length", { note: 60, velocity: 0.55, start_s: 0, duration_s: -1 }],
      ["NaN start", { note: 60, velocity: 0.55, start_s: Number.NaN, duration_s: 1 }],
      ["infinite length", { note: 60, velocity: 0.55, start_s: 0, duration_s: Number.POSITIVE_INFINITY }],
      ["negative start", { note: 60, velocity: 0.55, start_s: -0.1, duration_s: 1 }],
      ["NaN pitch", { note: Number.NaN, velocity: 0.55, start_s: 0, duration_s: 1 }],
      ["pitch above 127", { note: 200, velocity: 0.55, start_s: 0, duration_s: 1 }],
      ["pitch below 0", { note: -1, velocity: 0.55, start_s: 0, duration_s: 1 }],
    ];
    for (const [label, note] of cases) {
      const error = caught(() => applyPatternEdits(abc, { [ins.id]: [note] }));
      expect(error.code, label).toBe("invalid");
    }
    // Reading never throws, even on scores it cannot fully understand.
    expect(() => parseScorePatterns(abc)).not.toThrow();
    expect(() => parseScorePatterns("not abc at all")).not.toThrow();
    expect(() => parseScorePatterns("V: Broken\n[[[")).not.toThrow();
  });
});

/* ------------------------------------------------------------------ documented limits */

describe("documented block-boundary tie behaviour", () => {
  // A tie that runs from the last note of one V: block into the first note of
  // the next is split at the boundary: each pattern is an independent loop,
  // and a note cannot outlive its pattern. abcToScore, which reads the score
  // straight through, still joins them.
  const abc = [
    "X:1",
    "M:4/4",
    "L:1/16",
    "Q:1/4=120",
    "K:C",
    "% intro",
    "V: Ins",
    "z12C4-|",
    "V: Ins",
    "C4z12|",
  ].join("\n");

  it("splits a tie across blocks in patterns while abcToScore joins it", () => {
    const doc = parseScorePatterns(abc);
    expect(doc.patterns).toHaveLength(2);
    expect(doc.patterns.map((p) => p.startBar)).toEqual([0, 1]);
    // Each block keeps its own note: C at bar 1 beat 4, then C at bar 2 beat 1.
    expect(beatNotes(doc.patterns[0]!.notes, 120)).toEqual([[60, 3, 1]]);
    expect(beatNotes(doc.patterns[1]!.notes, 120)).toEqual([[60, 0, 1]]);
    // The straight read of the ABC joins them into one two-beat note.
    expect(abcToScore(abc).notes.map((n) => [n.note, n.start_s / (60 / 120), n.duration_s / (60 / 120)])).toEqual([
      [60, 3, 2],
    ]);
  });

  it("drops a block's dangling tie when that block is edited", () => {
    const doc = parseScorePatterns(abc);
    const edited = applyPatternEdits(abc, {
      // Re-emit the first block's own note (C at beat 3): the trailing `-` was
      // a cross-block tie, so there is no tie left to write at the block end.
      [doc.patterns[0]!.id]: [{ note: 60, velocity: 0.55, start_s: 3 * 0.5, duration_s: 0.5 }],
    });
    const after = edited.split("\n");
    expect(changedLines(abc, edited)).toEqual([7]);
    expect(after[7]).toBe("z12C4|");
    expect(after[9]).toBe("C4z12|"); // the untouched second block is verbatim
    const reparsed = parseScorePatterns(edited);
    expect(beatNotes(reparsed.patterns[0]!.notes, 120)).toEqual([[60, 3, 1]]);
    expect(beatNotes(reparsed.patterns[1]!.notes, 120)).toEqual([[60, 0, 1]]);
    // With the tie gone, the straight read no longer merges the two notes.
    expect(abcToScore(edited).notes).toHaveLength(2);
  });
});
