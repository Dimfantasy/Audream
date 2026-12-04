import { describe, expect, it } from "vitest";

import { trimScoreToSeconds } from "../src/models/yue2Native.js";

/**
 * A score and the audio beside it have to agree about how long the take is.
 *
 * yue2.cpp composes a whole song and then sings only as much of it as the
 * requested duration asks for, so a 100 s take can carry a 130 s score. The
 * score panel reads the score, so it claimed 2:10 for a 1:41 song. The score is
 * cut back to the bars that were actually sung.
 */
const HEADERS = ["X:1", "T:", "M:4/4", "L:1/32", "Q:1/4=70", "K:D#m"];

/** One bar of whole-note rest, which is how a blanked vocal voice is written. */
const bar = (n = 1) => `${n === 1 ? "Z" : `Z${n}`}|`;

const SCORE = [
  ...HEADERS,
  "% intro",
  "V: Vocal",
  [bar(4), bar()].join(""),
  "V: Ins",
  ["Z|z8g4a4g4e8c4|A8z24|z8d4a4g4e8c4|", "A8z24|"].join(""),
  "% verse",
  "V: Vocal",
  "Z|Z|Z|Z|",
  "V: Ins",
  "Z3|d16-d4A4e4f4|",
].join("\n");

/** Bars each voice has, counted the way the engine writes them. */
function barsPerVoice(abc: string): Record<string, number> {
  const out: Record<string, number> = {};
  let voice = "";
  for (const line of abc.split("\n")) {
    const text = line.trim();
    const decl = /^V:\s*([^\s]+)/.exec(text);
    if (decl) {
      voice = decl[1]!;
      out[voice] ??= 0;
      continue;
    }
    if (!voice || /^%/.test(text) || /^[A-Za-z]+:/.test(text)) continue;
    for (const piece of text.split("|")) {
      const p = piece.trim();
      if (!p) continue;
      const rest = /^Z(\d*)$/.exec(p);
      out[voice] = (out[voice] ?? 0) + (rest?.[1] ? Number(rest[1]) : 1);
    }
  }
  return out;
}

describe("trimScoreToSeconds", () => {
  // 4/4 at 70 bpm is 3.4286 s a bar: 6 bars is ~20.6 s, 5 bars ~17.1 s.
  it("keeps only the bars the render reached", () => {
    const cut = trimScoreToSeconds(SCORE, 20);
    const bars = barsPerVoice(cut);
    expect(bars.Vocal).toBe(5);
    expect(bars.Ins).toBe(5);
  });

  it("cuts every voice to the same bar, so they stay aligned", () => {
    const bars = barsPerVoice(trimScoreToSeconds(SCORE, 13));
    expect(bars.Vocal).toBe(3);
    expect(bars.Ins).toBe(3);
  });

  it("keeps the headers and the voices the remaining music needs", () => {
    const cut = trimScoreToSeconds(SCORE, 20);
    expect(cut).toContain("M:4/4");
    expect(cut).toContain("Q:1/4=70");
    expect(cut).toContain("K:D#m");
    expect(cut).toContain("V: Ins");
    expect(cut.trimEnd().endsWith("|")).toBe(true);
  });

  // What the first attempt looked like: every section past the cut left its
  // "V: Vocal" / "V: Ins" pair behind, so a 2:10 score cut to 1:41 ended in a
  // column of empty declarations.
  it("leaves no empty voice declarations past the cut", () => {
    const cut = trimScoreToSeconds(SCORE, 20);
    const decls = cut.split("\n").filter((line) => /^V:/.test(line.trim()));
    expect(decls).toHaveLength(2);
    expect(cut).not.toMatch(/V: Vocal\s*\n\s*V: Ins\s*$/);
  });

  it("leaves a score that already fits exactly as it was", () => {
    expect(trimScoreToSeconds(SCORE, 600)).toBe(SCORE);
  });

  it("leaves a score it cannot measure alone", () => {
    const noTempo = ["X:1", "M:4/4", "K:C", "V: Ins", "Z|E2B,E2B,|"].join("\n");
    expect(trimScoreToSeconds(noTempo, 1)).toBe(noTempo);
  });

  it("does not drop the score when no bar fits", () => {
    expect(trimScoreToSeconds(SCORE, 0.5)).toBe(SCORE);
  });
});
