import { describe, expect, it } from "vitest";

import { blankVocalVoice } from "../src/models/yue2Native.js";

/**
 * "Instrumental" on yue2.cpp is a score decision, not a lyrics one.
 *
 * The engine always plans a vocal line: with empty lyrics the model writes its
 * own words and sings them, and measured on the engine here an
 * `[instrumental]` lyric marker or an "instrumental, no vocals" style came back
 * with a full vocal melody anyway. The ABC it composes carries two voices —
 * `V: Vocal` (track 0, what gets sung) and `V: Ins` (track 1) — so the app
 * composes first and silences the vocal one before rendering that score.
 */
const SCORE = [
  "X:1",
  "T:",
  "M:4/4",
  "L:1/16",
  "Q:1/4=90",
  'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"',
  'V: Ins clef=treble name="Ins Melody" snm="Inst."',
  "K:C",
  "% intro",
  "V: Vocal",
  'z8"Eb"z8|"Eb"z16|"Eb"z16|"Cm7"z16|',
  "V: Ins",
  "Z|E,2B,E2B,F2B,G3D2E2|E,2B,E2B,F2B,G3D2E2|",
  "% verse",
  "V: Vocal",
  '"Cm7"d2cB3z8z|',
  "V: Ins",
  "Z|",
].join("\n");

/** The music lines of each voice, so a test can say "no note is left". */
function voiceBodies(abc: string): { vocal: string[]; ins: string[] } {
  const vocal: string[] = [];
  const ins: string[] = [];
  let voice: "vocal" | "ins" | null = null;
  for (const line of abc.split("\n")) {
    const text = line.trim();
    const decl = /^V:\s*([^\s]+)/.exec(text);
    if (decl) {
      voice = decl[1]!.toLowerCase().startsWith("v") ? "vocal" : "ins";
      continue;
    }
    if (!voice) continue;
    if (/^%/.test(text) || /^[A-Za-z]+:/.test(text)) continue;
    (voice === "vocal" ? vocal : ins).push(text);
  }
  return { vocal, ins };
}

describe("blankVocalVoice", () => {
  it("leaves no note on the vocal voice", () => {
    const out = blankVocalVoice(SCORE);
    const { vocal } = voiceBodies(out);
    expect(vocal.join(" ")).not.toMatch(/[A-Ga-g]/);
    expect(vocal.join(" ")).toMatch(/^Z\|/);
  });

  it("keeps the bar count, so the length and the alignment do not move", () => {
    const out = blankVocalVoice(SCORE);
    const bars = (text: string, voice: "vocal" | "ins") =>
      voiceBodies(text)[voice].join(" ").split("|").length - 1;
    // Four bars in the intro block, one in the verse, in both versions — the
    // rests replace the notes bar for bar rather than shortening the score.
    expect(bars(SCORE, "vocal")).toBe(5);
    expect(bars(out, "vocal")).toBe(5);
    expect(bars(out, "ins")).toBe(bars(SCORE, "ins"));
  });

  it("leaves the accompaniment, the headers and the voice declarations alone", () => {
    const out = blankVocalVoice(SCORE);
    expect(out).toContain("E,2B,E2B,F2B,G3D2E2");
    expect(out).toContain("K:C");
    expect(out).toContain('V: Ins clef=treble name="Ins Melody" snm="Inst."');
    expect(out).toContain("% intro");
    expect(out).toContain("% verse");
  });

  it("returns a score without a vocal voice unchanged", () => {
    const instrumentalOnly = ["X:1", "K:C", "V: Ins", "Z|E,2B,E2B,F2B|"].join("\n");
    expect(blankVocalVoice(instrumentalOnly)).toBe(instrumentalOnly);
  });

  // The occasional take that still sang: the vocal line began with something
  // that is not a note — a dynamic, a grace note, an inline field — and a
  // stricter test left the whole line in place, notes and all.
  it("blanks a vocal line that opens with a decoration", () => {
    const decorated = [
      "X:1",
      "M:4/4",
      "Q:1/4=90",
      "V: Vocal",
      '!mf!"C"d4c4B4A4|',
      "V: Ins",
      "E,2B,E2B,|",
    ].join("\n");
    const out = blankVocalVoice(decorated);
    const { vocal } = voiceBodies(out);
    expect(vocal.join(" ")).not.toMatch(/[A-Ga-g]/);
    expect(vocal.join("")).toBe("Z|");
  });
});
