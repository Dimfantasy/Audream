/**
 * "Auto" only means something when there is something to measure. Without
 * lyrics neither estimator has a number, and the two families answered that
 * question badly in opposite ways: ACE-Step, left to plan, returned nine
 * seconds; MiniMax fell back to its 20-second default. A catalogue entry that
 * names an instrumental length is asked for it outright instead.
 */

import { describe, expect, it } from "vitest";

import { autoTargetDuration, countSyllables, estimateSongLength } from "../src/models/autoDuration.js";

const base = { auto: true, fallbackS: 20, maxS: 200 } as const;

describe("autoTargetDuration", () => {
  it("uses the instrumental length when there are no words", () => {
    expect(autoTargetDuration({ ...base, mode: "engine", instrumentalDefaultS: 60, lyrics: "" })).toBe(60);
    expect(autoTargetDuration({ ...base, mode: "estimate", instrumentalDefaultS: 90, lyrics: null })).toBe(90);
  });

  it("treats a blank or tag-only lyric sheet as instrumental", () => {
    expect(autoTargetDuration({ ...base, mode: "estimate", instrumentalDefaultS: 90, lyrics: "   \n " })).toBe(90);
    expect(autoTargetDuration({ ...base, mode: "estimate", instrumentalDefaultS: 90, lyrics: "[Intro]\n[Outro]" })).toBe(90);
  });

  it("lets the words decide when there are words", () => {
    const lyrics =
      "When the morning comes\nI will find the light\nand the quiet room\nfills up with the day\nevery corner warm\nnothing here to hurry";
    const byWords = estimateSongLength({ lyrics, fallbackS: 20, maxS: 200 });
    const resolved = autoTargetDuration({ ...base, mode: "estimate", instrumentalDefaultS: 90, lyrics });
    // The words decided, not the 90-second instrumental default.
    expect(resolved).toBe(byWords);
    expect(resolved).toBeGreaterThan(20);
    expect(resolved).not.toBe(90);
  });

  it("leaves the length to an engine that plans from words", () => {
    expect(autoTargetDuration({ ...base, mode: "engine", instrumentalDefaultS: null, lyrics: "la la la" })).toBeNull();
  });

  it("clamps the instrumental length to what the model can render", () => {
    expect(autoTargetDuration({ ...base, maxS: 45, mode: "engine", instrumentalDefaultS: 60, lyrics: "" })).toBe(45);
  });

  it("does nothing when auto is off, or the family has no auto mode", () => {
    expect(autoTargetDuration({ ...base, auto: false, mode: "estimate", instrumentalDefaultS: 60, lyrics: "" })).toBeNull();
    expect(autoTargetDuration({ ...base, mode: null, instrumentalDefaultS: 60, lyrics: "" })).toBeNull();
  });

  it("keeps the old fallback for a model with no instrumental length", () => {
    expect(autoTargetDuration({ ...base, mode: "estimate", instrumentalDefaultS: null, lyrics: "" })).toBe(20);
  });

  it("counts syllables the way the estimate does", () => {
    expect(countSyllables("morning light")).toBe(3);
    expect(countSyllables("你好")).toBe(2);
    expect(countSyllables("123")).toBe(0);
  });
});
