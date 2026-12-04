import { describe, expect, it } from "vitest";

import { patternPng, type CoverStyle } from "../src/image/pattern.js";

const STYLES: CoverStyle[] = ["bands", "lines", "spokes", "pixels"];
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/**
 * The four built-in squares. They are drawn by hand from `zlib` (no image
 * library), so the cheap checks are: it really is a PNG, the same sound always
 * gets the same square, and two different sounds do not.
 */
describe("pattern covers", () => {
  it("draws a PNG for every style", () => {
    for (const style of STYLES) {
      const png = patternPng(`seed-${style}`, "rain on a tin roof", style, 128);
      expect(png.subarray(0, 4).equals(PNG_MAGIC), style).toBe(true);
      // A 128px square is not a few hundred bytes of header.
      expect(png.length, style).toBeGreaterThan(600);
    }
  });

  it("gives the same sound the same square, and two sounds different ones", () => {
    for (const style of STYLES) {
      const a = patternPng("sound-a", "a spoken line", style, 96);
      const again = patternPng("sound-a", "a spoken line", style, 96);
      const b = patternPng("sound-b", "a spoken line", style, 96);
      expect(a.equals(again), `${style} is stable`).toBe(true);
      expect(a.equals(b), `${style} differs per sound`).toBe(false);
    }
  });

  it("does not confuse two styles for one seed", () => {
    const squares = STYLES.map((style) => patternPng("same-seed", "same words", style, 64));
    const seen = new Set(squares.map((png) => png.toString("base64")));
    expect(seen.size).toBe(STYLES.length);
  });
});
