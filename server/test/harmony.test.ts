import { describe, expect, it } from "vitest";

import { harmonyForRequest } from "../src/models/yue2Native.js";

/**
 * The chord plan as it goes to yue2.cpp.
 *
 * The engine rejects the whole request when a symbol does not open on its root
 * ("a symbol starting with its root A-G"), so the mapping drops those here
 * instead of failing a render minutes in, and drops a section left with
 * nothing. Everything else is passed through in the engine's own shape.
 */
describe("harmonyForRequest", () => {
  it("is null when there is nothing to hold the composer to", () => {
    expect(harmonyForRequest(null)).toBeNull();
    expect(harmonyForRequest(undefined)).toBeNull();
    expect(harmonyForRequest({})).toBeNull();
    expect(harmonyForRequest({ chords: null, sectionStrength: null, follow: null })).toBeNull();
  });

  it("trims and lower-cases the section names", () => {
    const out = harmonyForRequest({ chords: { " Verse ": ["Fm", "Db"] } });
    expect(out).toEqual({ chords: { verse: ["Fm", "Db"] } });
  });

  it("keeps the wildcard section", () => {
    expect(harmonyForRequest({ chords: { "*": ["C", "G"] } })).toEqual({ chords: { "*": ["C", "G"] } });
  });

  it("drops symbols the engine would refuse, and a section left with none", () => {
    const out = harmonyForRequest({
      chords: { verse: ["Fm", "N.C.", "…", "Ab"], chorus: ["—"] },
    });
    expect(out).toEqual({ chords: { verse: ["Fm", "Ab"] } });
  });

  it("leaves out a zero section strength, which is the engine's off", () => {
    expect(harmonyForRequest({ chords: { verse: ["C"] }, sectionStrength: 0 })).not.toHaveProperty(
      "section_strength",
    );
    expect(harmonyForRequest({ chords: { verse: ["C"] }, sectionStrength: 4 })).toHaveProperty(
      "section_strength",
      4,
    );
  });

  it("sends a section strength on its own", () => {
    expect(harmonyForRequest({ sectionStrength: 2 })).toEqual({ section_strength: 2 });
  });

  it("carries the two chord strengths, and clamps them to the engine's ceiling", () => {
    expect(harmonyForRequest({ strength: 3, outsideBonus: 1.5 })).toEqual({
      strength: 3,
      outside_bonus: 1.5,
    });
    expect(harmonyForRequest({ strength: 99 })).toEqual({ strength: 64 });
  });

  it("cleans the follow list", () => {
    expect(harmonyForRequest({ follow: [" Intro", "VERSE ", ""] })).toEqual({
      follow: ["intro", "verse"],
    });
  });
});
