import { describe, expect, it } from "vitest";

import { variationSeed } from "../src/service.js";

/**
 * The seed each take of a multi-take request renders with.
 *
 * A locked seed used to apply to the first take only, so asking for three
 * takes gave three seeds nobody could reproduce. It walks up from the locked
 * value instead: still different takes, and each one can be requested again by
 * typing the seed the library shows.
 */
describe("variationSeed", () => {
  it("walks up from an explicit seed", () => {
    expect([0, 1, 2, 3].map((i) => variationSeed(42, i))).toEqual([42, 43, 44, 45]);
  });

  it("wraps instead of leaving the seed range", () => {
    const max = 2 ** 31 - 1;
    expect(variationSeed(max - 1, 0)).toBe(max - 1);
    expect(variationSeed(max - 1, 2)).toBe(0);
  });

  it("draws a seed when none was given", () => {
    for (const index of [0, 1, 2]) {
      const seed = variationSeed(null, index);
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThan(2 ** 31);
    }
  });

  it("treats undefined like no seed", () => {
    const seed = variationSeed(undefined, 1);
    expect(seed).toBeGreaterThanOrEqual(0);
    expect(seed).toBeLessThan(2 ** 31);
  });
});
