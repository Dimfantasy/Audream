import { describe, expect, it } from "vitest";

import { concatAudio, frameCount, type Audio } from "../src/audio/dsp.js";
import {
  EXTEND_CONTEXT_S,
  planNativeExtend,
  spliceNativeExtend,
} from "../src/models/yue2Native.js";

/**
 * The arithmetic behind extending a native yue2.cpp take.
 *
 * The render itself needs the engine; what is pinned here is the part that
 * decides how much of the source is fed back, how long the render is asked to
 * be, and where the splice lands — the parts that silently produce a clip of
 * the wrong length, or cut into the new material, when they are wrong.
 *
 * The engine's contract, measured on 2026-12-03 (a 20s song extended to 40s):
 * the render repeats the section it was given — the same codes, so close but
 * not identical samples — before writing on. So the source's own samples stay
 * and only what came after the section is kept.
 */

const RATE = 1000;

function ramp(fromS: number, toS: number, step = 1 / RATE / 100): Audio {
  const frames = Math.round((toS - fromS) * RATE);
  return [Float32Array.from({ length: frames }, (_, i) => (fromS + i / RATE) / 100)];
}

describe("planNativeExtend", () => {
  it("feeds the whole take back when it fits the window", () => {
    const plan = planNativeExtend(20, 40);
    expect(plan.startS).toBe(0);
    expect(plan.endS).toBe(20);
    expect(plan.windowS).toBe(20);
    // Section + the 20s that are actually new.
    expect(plan.renderS).toBe(40);
    expect(plan.sectionS).toBe(20);
  });

  it("feeds only the last window of a long take", () => {
    const plan = planNativeExtend(180, 210);
    expect(plan.startS).toBe(180 - EXTEND_CONTEXT_S);
    expect(plan.endS).toBe(180);
    expect(plan.windowS).toBe(EXTEND_CONTEXT_S);
    expect(plan.renderS).toBe(EXTEND_CONTEXT_S + 30);
  });

  it("snaps the section to the engine's frames", () => {
    // 20.02s is 500.5 frames: the engine rounds, so the trim must follow the
    // frame boundary rather than the requested seconds.
    const plan = planNativeExtend(20.02, 40);
    expect(plan.endS).toBe(20.04);
    expect(plan.sectionFrames).toBe(501);
    expect(plan.sectionS).toBeCloseTo(20.04, 6);
    expect(plan.renderS).toBeCloseTo(20.04 + 19.96, 6);
  });

  it("asks for the section alone when there is nothing to add", () => {
    // The service refuses a target at or below the source; if the plan is ever
    // reached with one, it must render the section and no negative budget.
    expect(planNativeExtend(60, 60).renderS).toBe(EXTEND_CONTEXT_S);
    expect(planNativeExtend(60, 30).renderS).toBe(EXTEND_CONTEXT_S);
  });
});

describe("spliceNativeExtend", () => {
  const plan = planNativeExtend(20, 40);
  const source = ramp(0, 20);
  // What the engine hands back: the section sung again (deliberately different
  // values), then the new material.
  const resung = ramp(0, 20, 1 / RATE / 50);
  const fresh = ramp(20, 40);
  const rendered = concatAudio([resung, fresh], RATE);

  it("keeps the source's own samples and drops the re-sung section", () => {
    const out = spliceNativeExtend({ audio: source, sampleRate: RATE }, { audio: rendered, sampleRate: RATE }, plan, 40);
    expect(frameCount(out.audio) / RATE).toBeCloseTo(40, 2);
    for (let i = 0; i < frameCount(source); i += 331) {
      expect(out.audio[0][i]).toBe(source[0][i]);
    }
  });

  it("appends the material that came after the section", () => {
    const out = spliceNativeExtend({ audio: source, sampleRate: RATE }, { audio: rendered, sampleRate: RATE }, plan, 40);
    const at = (s: number) => Math.round(s * RATE);
    for (let s = 20; s < 39.9; s += 0.517) {
      expect(out.audio[0][at(s)]).toBeCloseTo(rendered[0][at(s)], 6);
    }
  });

  it("trims an overrun back to the target", () => {
    const overrun = concatAudio([resung, ramp(20, 45)], RATE);
    const out = spliceNativeExtend({ audio: source, sampleRate: RATE }, { audio: overrun, sampleRate: RATE }, plan, 40);
    expect(frameCount(out.audio) / RATE).toBeCloseTo(40, 2);
  });

  it("refuses a render that only gave the section back", () => {
    expect(() =>
      spliceNativeExtend({ audio: source, sampleRate: RATE }, { audio: resung, sampleRate: RATE }, plan, 40),
    ).toThrow(/nothing after it/);
  });
});
