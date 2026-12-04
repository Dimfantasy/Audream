/**
 * ABC → notes: what the score panel hands the piano roll and the `.mid` file.
 *
 * The fixtures are the shapes the app actually sees: SheetSage2's two-voice
 * transcription with quoted chord symbols, and the plain multi-voice ABC a
 * YuE2 render composes. Everything here runs through the same module the
 * browser imports, so a passing test is a working roll.
 */

import { describe, expect, it } from "vitest";

import { abcToScore } from "@/lib/abc";

const pitches = (abc: string): number[] => abcToScore(abc).notes.map((n) => n.note);

describe("abcToScore", () => {
  it("reads letters, octaves and the tempo the score states", () => {
    const score = abcToScore("X:1\nL:1/16\nQ:1/4=120\nK:C\nC D E F|G A B c|\nA, a c'");
    expect(score.notes.map((n) => n.note)).toEqual([60, 62, 64, 65, 67, 69, 71, 72, 57, 81, 84]);
    expect(score.bpm).toBe(120);
    // One bare note is 1/16 of a whole note; at 120 bpm a whole note is 2 s.
    expect(score.notes[0]!.duration_s).toBeCloseTo(0.125, 4);
  });

  it("applies the key signature, and resets accidentals at the bar line", () => {
    expect(pitches("X:1\nL:1/8\nK:F\nB c")).toEqual([70, 72]);
    expect(pitches("X:1\nL:1/8\nK:G\nF")).toEqual([66]);
    expect(pitches("X:1\nL:1/8\nK:C\n^F _B =B")).toEqual([66, 70, 71]);
    // A sharp in one bar does not carry into the next.
    expect(pitches("X:1\nL:1/8\nK:C\n^F|F")).toEqual([66, 65]);
  });

  it("honours length multipliers and the L: unit", () => {
    const score = abcToScore("X:1\nL:1/8\nQ:1/4=120\nK:C\nC2 C/2 C3/2");
    expect(score.notes.map((n) => Math.round(n.duration_s * 1000))).toEqual([500, 125, 375]);
    expect(score.notes.map((n) => Math.round(n.start_s * 1000))).toEqual([0, 500, 625]);
  });

  it("reads chords, rests and quoted chord symbols", () => {
    const score = abcToScore('X:1\nL:1/8\nQ:1/4=120\nK:C\n"D#"z2 [CEG]2');
    const notes = score.notes;
    expect(notes.map((n) => n.note)).toEqual([60, 64, 67]);
    // The rest is two eighths, so the chord starts at half a second.
    expect(notes[0]!.start_s).toBeCloseTo(0.5, 4);
    expect(notes[1]!.start_s).toBeCloseTo(0.5, 4);
    expect(notes[2]!.start_s).toBeCloseTo(0.5, 4);
    expect(notes[0]!.duration_s).toBeCloseTo(0.5, 4);
  });

  it("joins a tie into one longer note", () => {
    const score = abcToScore("X:1\nL:1/16\nQ:1/4=120\nK:C\nC4-|C4");
    expect(score.notes).toHaveLength(1);
    expect(score.notes[0]!.duration_s).toBeCloseTo(1, 4);
  });

  it("keeps voices on their own timelines", () => {
    const score = abcToScore("X:1\nL:1/8\nQ:1/4=120\nK:C\nV:Vocal\nC2|\nV:Ins\nE2|\nF2|");
    expect(score.voices).toEqual(["Vocal", "Ins"]);
    expect(score.notes.map((n) => n.note)).toEqual([60, 64, 65]);
    // The accompaniment voice starts at 0 as well.
    expect(score.notes.filter((n) => n.note === 64)[0]!.start_s).toBeCloseTo(0, 4);
    expect(score.notes.filter((n) => n.note === 65)[0]!.start_s).toBeCloseTo(0.5, 4);
  });

  it("reads the two-voice SheetSage2 form the app stores", () => {
    const abc = [
      "X:1",
      "T:",
      "M:3/4",
      "L:1/16",
      "Q:1/4=154",
      'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"',
      'V: Ins clef=treble name="Ins Melody" snm="Inst."',
      "K:Eb",
      "% intro",
      "V: Vocal",
      '"D#"z12|"D#"z12|',
      "V: Ins",
      "E4B2E4B2|F2G4F4E2|",
    ].join("\n");
    const score = abcToScore(abc);
    expect(score.bpm).toBe(154);
    expect(score.voices).toEqual(["Vocal", "Ins"]);
    expect(score.notes.length).toBe(8);
    // Eb major: E, A and B are flat.
    expect(score.notes.map((n) => n.note)).toContain(63); // Eb4
    expect(score.notes.map((n) => n.note)).toContain(70); // Bb4
  });
});
