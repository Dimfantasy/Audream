/**
 * Version ordering for the engine update check.
 *
 * The panel's whole job is "do not download when there is nothing newer", so
 * `v0.9.10` versus `v0.9.9` has to come out right — string comparison gets it
 * backwards, and the failure mode is a machine that reinstalls the same build
 * every time someone clicks the button.
 */

import { describe, expect, it } from "vitest";

import { compareVersions } from "../src/models/audiocppBinary.js";

describe("compareVersions", () => {
  it("orders by number, not by string", () => {
    expect(compareVersions("v0.9.10", "v0.9.9")).toBe(1);
    expect(compareVersions("v0.9.9", "v0.9.10")).toBe(-1);
    expect(compareVersions("v0.10.0", "v0.9.99")).toBe(1);
  });

  it("treats the same release as equal, with or without the v", () => {
    expect(compareVersions("v0.9.7", "0.9.7")).toBe(0);
    expect(compareVersions("v0.9.6", "v0.9.6")).toBe(0);
  });

  it("handles a missing patch or a build suffix", () => {
    expect(compareVersions("v0.9", "v0.9.0")).toBe(0);
    expect(compareVersions("v0.9.7", "v0.9.6-hotfix.2")).toBe(1);
  });

  it("does not blow up on a tag that is not numeric", () => {
    expect(compareVersions("nightly", "v0.9.0")).toBe(-1);
    expect(compareVersions("v0.9.0", "nightly")).toBe(1);
  });
});
