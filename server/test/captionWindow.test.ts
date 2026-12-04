/**
 * The window MOSS-Music is given, off a waveform selection.
 *
 * The dialog sends what was marked, and the job trims the take to it. The
 * arithmetic lives in one function because every case here is a way a real
 * selection arrives: a stale one from before a trim, a selection that runs to
 * the end, one that runs past the listener's cap, and the opening default.
 */

import { describe, expect, it } from "vitest";

import { captionWindow, DEFAULT_LISTEN_S, MAX_LISTEN_S } from "../src/audio/mossCaption.js";

describe("captionWindow", () => {
  it("keeps a window that fits inside the take", () => {
    expect(captionWindow(59.8, 12, 30)).toEqual({ start: 12, end: 30 });
  });

  it("defaults to the opening window when no end was marked", () => {
    expect(captionWindow(120, 0, null)).toEqual({ start: 0, end: DEFAULT_LISTEN_S });
  });

  it("runs the default window from where the selection starts", () => {
    expect(captionWindow(120, 40, null)).toEqual({ start: 40, end: 40 + DEFAULT_LISTEN_S });
  });

  it("cuts a long selection at the listener's cap", () => {
    const w = captionWindow(900, 10, 800);
    expect(w.start).toBe(10);
    expect(w.end - w.start).toBeCloseTo(MAX_LISTEN_S, 3);
  });

  it("clamps a selection that runs past the end of the take", () => {
    const w = captionWindow(30, 20, 999);
    expect(w.start).toBe(20);
    expect(w.end).toBe(30);
  });

  it("pulls a stale start back into the take", () => {
    const w = captionWindow(10, 40, 50);
    expect(w.start).toBeLessThan(10);
    expect(w.end).toBe(10);
    expect(w.end).toBeGreaterThan(w.start);
  });

  it("never produces an empty window, however tiny the take", () => {
    const w = captionWindow(0.1, 0, 0.05);
    expect(w.end).toBeGreaterThan(w.start);
  });
});
