import { describe, expect, it } from "vitest";

import {
  REST_STEM_NAME,
  selectStems,
  selectionSatisfied,
  stemKey,
  stemsForFamily,
} from "../src/stems.js";

/**
 * Choosing stems out of a split (`src/stems.ts`).
 *
 * The matching is the part worth pinning down: a stem is named by whatever
 * the loader family writes to disk, a user picks from a checkbox list, and
 * the two only ever meet through these rules.
 */

const FULL = [
  { stemName: "vocals" },
  { stemName: "drums" },
  { stemName: "bass" },
  { stemName: "other" },
];

describe("stemKey", () => {
  it("ignores case, spacing and punctuation", () => {
    expect(stemKey("Vocals")).toBe(stemKey("vocals"));
    expect(stemKey("no_vocals")).toBe(stemKey("No Vocals"));
  });
});

describe("selectStems", () => {
  it("keeps everything when nothing was chosen", () => {
    for (const selection of [null, undefined, { keep: [], rest: "discard" as const }]) {
      const { kept, rest } = selectStems(FULL, selection);
      expect(kept).toHaveLength(4);
      expect(rest).toHaveLength(0);
    }
  });

  it("keeps the named stems, in the order they were asked for", () => {
    const { kept, rest } = selectStems(FULL, { keep: ["drums", "Vocals"], rest: "discard" });
    expect(kept.map((s) => s.stemName)).toEqual(["drums", "vocals"]);
    expect(rest.map((s) => s.stemName)).toEqual(["bass", "other"]);
  });

  it("reports names no stem answered to", () => {
    const { kept, missing } = selectStems(FULL, { keep: ["vocals", "kazoo"], rest: "discard" });
    expect(kept.map((s) => s.stemName)).toEqual(["vocals"]);
    expect(missing).toEqual(["kazoo"]);
  });

  it("does not call a repeated name missing", () => {
    const { kept, missing } = selectStems(FULL, { keep: ["vocals", "vocals"], rest: "discard" });
    expect(kept).toHaveLength(1);
    expect(missing).toEqual([]);
  });
});

describe("selectionSatisfied", () => {
  const available = ["vocals", "drums", "bass", "other"];

  it("is satisfied by anything when nothing was chosen", () => {
    expect(selectionSatisfied([], null)).toBe(true);
  });

  it("needs every named stem to be there already", () => {
    expect(selectionSatisfied(available, { keep: ["vocals"], rest: "discard" })).toBe(true);
    expect(selectionSatisfied(["drums"], { keep: ["vocals"], rest: "discard" })).toBe(false);
  });

  it("needs a previous merge before it can reuse one", () => {
    expect(selectionSatisfied(available, { keep: ["vocals"], rest: "merge" })).toBe(false);
    expect(
      selectionSatisfied([...available, REST_STEM_NAME], { keep: ["vocals"], rest: "merge" }),
    ).toBe(true);
  });
});

/**
 * What each loader family writes, which is what the picker offers before a
 * run. Wrong here is wrong twice: the 6-stem model had guitar and piano
 * dropped because the picker only knew four names, and the 2-stem RoFormers
 * could not be described at all.
 */
describe("stemsForFamily", () => {
  it("knows the four-stem HTDemucs", () => {
    expect(stemsForFamily("htdemucs")).toEqual(["vocals", "drums", "bass", "other"]);
  });

  it("knows the six-stem sibling, guitar and piano included", () => {
    expect(stemsForFamily("htdemucs_6stems")).toEqual([
      "vocals",
      "drums",
      "bass",
      "guitar",
      "piano",
      "other",
    ]);
  });

  it("knows both RoFormers are two-stem", () => {
    expect(stemsForFamily("bs_roformer")).toEqual(["vocals", "instrumental"]);
    expect(stemsForFamily("mel_band_roformer")).toEqual(["vocals", "instrumental"]);
  });

  it("is case-insensitive, because the family comes from a manifest", () => {
    expect(stemsForFamily("HTDemucs_6Stems")).toEqual(stemsForFamily("htdemucs_6stems"));
  });

  it("falls back to the four for a family it has not seen", () => {
    expect(stemsForFamily("some_new_separator")).toEqual(["vocals", "drums", "bass", "other"]);
    expect(stemsForFamily(null)).toEqual(["vocals", "drums", "bass", "other"]);
  });
});
