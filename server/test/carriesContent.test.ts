/**
 * "Nothing to go on" is a per-model answer, not a per-body one.
 *
 * The schema can see that a request carries *some* content — an edit, a lyric
 * sheet, a score — but it cannot see the model that will run it. A lyric sheet
 * sent to Stable Audio, or a score sent to ACE-Step, passes the schema and then
 * reaches the engine with an empty caption: a take comes back, and nothing
 * about it says the request was the wrong shape. `carriesContentFor` is the
 * second half of that rule, applied once the model is known.
 */

import { describe, expect, it } from "vitest";

import { carriesContentFor } from "../src/service.js";

const base = {
  edit: null,
  lyrics: null as string | null,
  score: null as string | null,
  supportsLyrics: false,
  readsScore: false,
};

describe("carriesContentFor", () => {
  it("counts an edit, whatever else is there", () => {
    expect(carriesContentFor({ ...base, edit: "extend" })).toBe(true);
    expect(carriesContentFor({ ...base, edit: "cover", lyrics: "  ", score: "" })).toBe(true);
  });

  it("counts lyrics only for a family that sings them", () => {
    expect(carriesContentFor({ ...base, lyrics: "[verse]\nwords" })).toBe(false);
    expect(carriesContentFor({ ...base, lyrics: "[verse]\nwords", supportsLyrics: true })).toBe(true);
  });

  it("counts a score only for the engine that reads one", () => {
    const score = "X:1\nK:Dm\n";
    expect(carriesContentFor({ ...base, score })).toBe(false);
    expect(carriesContentFor({ ...base, score, readsScore: true })).toBe(true);
  });

  it("counts an arrangement plan only for the engine that reads it", () => {
    expect(carriesContentFor({ ...base, plan: "bpm: 90\ncaption: warm piano" })).toBe(false);
    expect(
      carriesContentFor({ ...base, plan: "bpm: 90\ncaption: warm piano", readsPlan: true }),
    ).toBe(true);
  });

  it("reads whitespace as nothing in either field", () => {
    expect(carriesContentFor({ ...base, lyrics: "   ", supportsLyrics: true })).toBe(false);
    expect(carriesContentFor({ ...base, score: "\n\t ", readsScore: true })).toBe(false);
  });

  it("is false when there is nothing at all", () => {
    expect(carriesContentFor(base)).toBe(false);
  });

  it("does not let one field stand in for the other", () => {
    // Lyrics on a score-only model and a score on a lyrics-only model are both
    // still nothing to go on.
    expect(carriesContentFor({ ...base, lyrics: "words", readsScore: true })).toBe(false);
    expect(carriesContentFor({ ...base, score: "X:1", supportsLyrics: true })).toBe(false);
  });
});
