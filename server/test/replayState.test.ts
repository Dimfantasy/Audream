import { describe, expect, it } from "vitest";

import { Database } from "../src/db.js";
import { aceReplayMatches } from "../src/service.js";
import type { Sound } from "../src/schemas.js";

const base: Sound = {
  id: "ace-1",
  created_at: "2026-12-15T00:00:00.000Z",
  model: "acemusic-v1-flash",
  prompt: "warm piano",
  plan: "bpm: 90\ncaption: warm piano\nduration: 12",
  duration_s: 12,
  sample_rate: 48000,
  channels: 2,
  file: "/files/ace-1.wav",
  peaks: [],
  favorite: false,
  tags: [],
  name: "ace-1",
  size_bytes: 1024,
  source: "app",
};

describe("acemusic replay state", () => {
  it("stores the codes and render choices beside the take", () => {
    const db = new Database(":memory:");
    db.insertSound(base, "ace-1.wav", {
      musicTokens: "100,200,300",
      lmSeed: 42,
      sampler: "euler",
    });
    expect(db.getSoundMusicTokens("ace-1")).toBe("100,200,300");
    const got = db.getSound("ace-1")!;
    expect(got.melody_seed).toBe(42);
    expect(got.sampler).toBe("euler");
    expect(got.replayable).toBe(true);
    db.close();
  });

  it("marks a take without codes as not replayable", () => {
    const db = new Database(":memory:");
    db.insertSound(base, "ace-1.wav");
    expect(db.getSoundMusicTokens("ace-1")).toBeNull();
    expect(db.getSound("ace-1")!.replayable).toBe(false);
    db.close();
  });
});

describe("acemusic replay guard", () => {
  const source: Sound = {
    ...base,
    prompt: "warm piano",
    lyrics: "[verse]\nhello",
    plan: "bpm: 90\ncaption: warm piano\nduration: 12",
    score: "X:1\nK:C\nC D E F |",
    engine: "acemusic",
    melody_seed: 42,
    duration_s: 12,
  };
  const request = {
    source,
    tokens: "100,200,300",
    model: "acemusic-v1-flash",
    engine: "acemusic",
    prompt: source.prompt,
    lyrics: source.lyrics,
    plan: source.plan,
    score: source.score,
    melodySeed: 42,
    durationS: 12,
  };

  it("accepts the take when every arrangement field still matches", () => {
    expect(aceReplayMatches(request)).toBe(true);
  });

  it("rejects a different length, prompt, plan, score or arrangement seed", () => {
    expect(aceReplayMatches({ ...request, durationS: 20 })).toBe(false);
    expect(aceReplayMatches({ ...request, prompt: "warm piano, faster" })).toBe(false);
    expect(aceReplayMatches({ ...request, plan: "bpm: 120\ncaption: warm piano" })).toBe(false);
    expect(aceReplayMatches({ ...request, score: "" })).toBe(false);
    expect(aceReplayMatches({ ...request, melodySeed: 43 })).toBe(false);
  });

  it("rejects missing codes, another model/engine or a missing source", () => {
    expect(aceReplayMatches({ ...request, tokens: "" })).toBe(false);
    expect(aceReplayMatches({ ...request, model: "other" })).toBe(false);
    expect(aceReplayMatches({ ...request, engine: "audiocpp" })).toBe(false);
    expect(aceReplayMatches({ ...request, source: null })).toBe(false);
  });
});
