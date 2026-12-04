/**
 * Which build of a program plugin a machine gets by default.
 *
 * The bug this pins down: the recommender answered "has an NVIDIA card →
 * CUDA 13.1". On a driver that only supports 12.x that build loads no backend,
 * so the default the page showed was the one that could not run — while
 * audio.cpp's own installer, which looks at the driver, picked 12.x.
 */

import { describe, expect, it } from "vitest";

import { PLUGINS, recommendedVariant, variantsOf } from "../src/plugins.js";

const hotstep = PLUGINS.find((p) => p.id === "hotstep")!;
const weightsOnly = PLUGINS.find((p) => p.id === "htdemucs")!;

describe("recommendedVariant", () => {
  it("picks the newest CUDA build the driver can actually load", () => {
    // CUDA 13.x needs a 13.x driver; 12.4 only loads the 12.8 build.
    expect(recommendedVariant(hotstep, "cuda", 12)).toBe("cuda12");
    expect(recommendedVariant(hotstep, "cuda", 13)).toBe("cuda13");
  });

  it("falls back to the oldest CUDA build when the driver cannot be read", () => {
    // Guessing "newest" here is how the wrong default got shown.
    expect(recommendedVariant(hotstep, "cuda", null)).toBe("cuda12");
  });

  it("keeps Vulkan for other GPUs and CPU for none", () => {
    expect(recommendedVariant(hotstep, "vulkan", null)).toBe("vulkan");
    expect(recommendedVariant(hotstep, "cpu", null)).toBe("cpu");
  });

  it("leaves a weights-only plugin on its single build", () => {
    expect(variantsOf(weightsOnly)).toHaveLength(1);
    expect(recommendedVariant(weightsOnly, "cuda", 13)).toBe("default");
  });
});
