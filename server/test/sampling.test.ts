import { describe, expect, it } from "vitest";

import { semanticSamplingForRequest } from "../src/models/yue2Native.js";

/**
 * The audio-codes stage's sampling as it goes to yue2.cpp.
 *
 * The engine merges a partial object over the checkpoint's own preset
 * (`1.0 / 0.95 / 100 / 1.2 / 50 / 200`), so only what the screen actually
 * changed is sent — everything else is left to the engine. The ranges are the
 * protocol's own (`src/sampling.h`): the penalty window is capped at 100 and a
 * larger value is refused outright, which is what this clamps.
 */
describe("semanticSamplingForRequest", () => {
  it("is null when nothing was touched", () => {
    expect(semanticSamplingForRequest(null)).toBeNull();
    expect(semanticSamplingForRequest(undefined)).toBeNull();
    expect(semanticSamplingForRequest({})).toBeNull();
  });

  it("sends only the fields that were set", () => {
    expect(semanticSamplingForRequest({ repetitionPenalty: 1.4 })).toEqual({
      repetition_penalty: 1.4,
    });
    expect(semanticSamplingForRequest({ topK: 40 })).toEqual({ top_k: 40 });
  });

  it("clamps the window to the protocol's 100", () => {
    expect(semanticSamplingForRequest({ penaltyWindow: 300 })).toEqual({ penalty_window: 100 });
    expect(semanticSamplingForRequest({ penaltyWindow: 0 })).toEqual({ penalty_window: 1 });
  });

  it("keeps the other fields inside their bounds", () => {
    expect(semanticSamplingForRequest({ temperature: 9, topP: 0, topK: 0 })).toEqual({
      temperature: 5,
      top_p: 0.01,
      top_k: 1,
    });
    expect(semanticSamplingForRequest({ minTokens: -5 })).toEqual({ min_tokens: 0 });
  });

  it("rounds the integer fields", () => {
    expect(semanticSamplingForRequest({ topK: 42.6, penaltyWindow: 7.4 })).toEqual({
      top_k: 43,
      penalty_window: 7,
    });
  });
});
