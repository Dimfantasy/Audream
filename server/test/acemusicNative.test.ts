import { describe, expect, it } from "vitest";

import {
  acemusicSynthRequest,
  acemusicPlanCaption,
  parseAcemusicReplay,
  setAcemusicPlanDuration,
  splitAcemusicMultipart,
  tidyAcemusicPlan,
} from "../src/models/acemusicNative.js";

/**
 * The wire shape acemusic.cpp's `am-server` reads and returns. The real render
 * smoke test needs an engine and weights; these pin the request mapping and
 * the multipart replay parser that a wrong field name would otherwise break
 * only after a multi-minute render.
 */
describe("acemusic.cpp request", () => {
  it("turns the workbench's style fields into the engine's own request", () => {
    const request = acemusicSynthRequest("warm piano and a soft vocal", 120, {
      lyrics: "[verse]\nhello",
      score: "X:1\nK:C\nC D E F |",
      cot: "full",
      plan: "bpm: 88\nkeyscale: C major",
      seed: 11,
      melodySeed: 22,
      steps: 99,
      requestOptions: {
        bpm: "90",
        keyscale: "C major",
        timesignature: "4/4",
        sampler: "euler",
      },
    });

    expect(request).toMatchObject({
      caption: "warm piano and a soft vocal",
      lyrics: "[verse]\nhello",
      abc: true,
      score: "X:1\nK:C\nC D E F |",
      plan: "bpm: 88\nkeyscale: C major",
      duration: 120,
      seed: 11,
      lm_seed: 22,
      steps: 99,
      bpm: 90,
      keyscale: "C major",
      timesignature: "4",
      sampler: "euler",
      streaming: false,
      output_format: "wav24",
      synth_batch_size: 1,
      lm_batch_size: 1,
    });
  });

  it("leaves length to the plan and does not ask for a score when it is off", () => {
    const request = acemusicSynthRequest("a quiet room", 60, {
      cot: "off",
      autoDuration: true,
    });
    expect(request.duration).toBeUndefined();
    expect(request.abc).toBeUndefined();
    expect(request.score).toBeUndefined();
  });

  it("forces a score on when one is supplied and clamps the step count", () => {
    const request = acemusicSynthRequest("a quiet room", 60, {
      cot: "off",
      score: "X:1\nK:C\nC D E F |",
      steps: 500,
      requestOptions: { bpm: "999" },
    });
    expect(request.abc).toBe(true);
    expect(request.score).toBe("X:1\nK:C\nC D E F |");
    expect(request.steps).toBe(100);
    expect(request.bpm).toBeUndefined();
  });

  it("sends saved music codes and skips the language-model score stage", () => {
    const request = acemusicSynthRequest("warm piano and a soft vocal", 60, {
      lyrics: "[verse]\nhello",
      score: "X:1\nK:C\nC D E F |",
      cot: "full",
      plan: "bpm: 88\ncaption: a warm piano piece\nduration: 60",
      musicTokens: "100,200,300",
      seed: 12,
      steps: 8,
      requestOptions: {
        sampler: "euler",
        bpm: "150",
        keyscale: "D major",
        timesignature: "3/4",
      },
    });
    expect(request.music_tokens).toBe("100,200,300");
    expect(request.plan).toBe("bpm: 88\ncaption: a warm piano piece\nduration: 60");
    expect(request.score).toBeUndefined();
    expect(request.abc).toBeUndefined();
    expect(request.seed).toBe(12);
    expect(request.steps).toBe(8);
    expect(request.sampler).toBe("euler");
    // The codes/plan already own tempo, key and metre; a replay must not be
    // steered underneath the saved arrangement.
    expect(request.bpm).toBeUndefined();
    expect(request.keyscale).toBeUndefined();
    expect(request.timesignature).toBeUndefined();
  });

  it("sends a continuation with the source codes, its section and streaming on", () => {
    const request = acemusicSynthRequest("continue it", 42, {
      lyrics: "[verse]\nhello",
      cot: "off",
      score: "X:1\nK:C\nC D E F |",
      autoDuration: false,
      aceContinueFrom: {
        tokens: " 100,200,300 ",
        startS: 0,
        endS: 12,
        latents: new Uint8Array(8),
      },
      seed: 12,
    });
    expect(request).toMatchObject({
      source_tokens: "100,200,300",
      source_start: 0,
      source_end: 12,
      duration: 42,
      streaming: true,
      seed: 12,
    });
    expect(request.music_tokens).toBeUndefined();
    // A continuation writes on from the source codes; it is not sung from a
    // supplied score as a cover.
    expect(request.score).toBeUndefined();
    expect(request.abc).toBeUndefined();
  });

  it("sends tempo, key and metre with saved codes when no plan is supplied", () => {
    const request = acemusicSynthRequest("a new bright synth pop style", 30, {
      lyrics: "[verse]\nnew words",
      cot: "off",
      musicTokens: "100,200,300",
      autoDuration: false,
      requestOptions: { bpm: "120", keyscale: "C major", timesignature: "4/4" },
    });
    expect(request.music_tokens).toBe("100,200,300");
    expect(request.plan).toBeUndefined();
    expect(request.bpm).toBe(120);
    expect(request.keyscale).toBe("C major");
    expect(request.timesignature).toBe("4");
  });

  it("maps the three language-model sampling stages and clamps their bounds", () => {
    const request = acemusicSynthRequest("warm piano and a soft vocal", 60, {
      requestOptions: {
        plan_sampling: JSON.stringify({
          temperature: 0.8,
          top_p: 0.85,
          top_k: 25,
          repetition_penalty: 1.05,
          penalty_window: 64,
        }),
        music_sampling: JSON.stringify({
          temperature: 9,
          top_p: 0.001,
          top_k: 5000,
          repetition_penalty: 3,
          penalty_window: 200,
        }),
      },
    });
    expect(request.plan_sampling).toEqual({
      temperature: 0.8,
      top_p: 0.85,
      top_k: 25,
      repetition_penalty: 1.05,
      penalty_window: 64,
    });
    expect(request.music_sampling).toEqual({
      temperature: 2,
      top_p: 0.01,
      top_k: 1000,
      repetition_penalty: 2,
      penalty_window: 100,
    });
    expect(request.abc_sampling).toBeUndefined();
  });

  it("ignores a malformed sampling recipe instead of failing the request", () => {
    const request = acemusicSynthRequest("a quiet room", 60, {
      requestOptions: {
        plan_sampling: "not json",
        abc_sampling: "[]",
        music_sampling: JSON.stringify({ temperature: "hot" }),
      },
    });
    expect(request.plan_sampling).toBeUndefined();
    expect(request.abc_sampling).toBeUndefined();
    expect(request.music_sampling).toBeUndefined();
  });
});

describe("acemusic.cpp multipart replay", () => {
  const boundary = "acemusic-batch-boundary";
  const replay = {
    plan: "bpm: 88\ncaption: a short piece\nduration: 12\nkeyscale: C major\ntimesignature: 4",
    score: "X:1\nM:4/4\nK:C\nC D E F |",
    music_tokens: "1,2,3",
    lm_seed: 22,
    seed: 11,
  };

  function body() {
    return Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(replay)}\r\n`,
      ),
      Buffer.from(`--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
      Buffer.from([0, 1, 2, 3]),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
  }

  it("splits the replay JSON from the raw latent part", () => {
    const parts = splitAcemusicMultipart(
      body(),
      `multipart/mixed; boundary=${boundary}`,
    );
    expect(parts).toHaveLength(2);
    expect(parts[0]!.type).toContain("application/json");
    expect(parts[1]!.body).toEqual(Buffer.from([0, 1, 2, 3]));
  });

  it("reads the plan and score out of the first JSON part", () => {
    const parsed = parseAcemusicReplay(
      body(),
      `multipart/mixed; boundary=${boundary}`,
    );
    expect(parsed.plan).toBe(replay.plan);
    expect(parsed.score).toBe(replay.score);
    expect(parsed.music_tokens).toBe("1,2,3");
    expect(parsed.seed).toBe(11);
    expect(parsed.lm_seed).toBe(22);
  });

  it("refuses a multipart body without a boundary", () => {
    expect(() => splitAcemusicMultipart(body(), "multipart/mixed")).toThrow(/boundary/);
  });
});

describe("acemusic.cpp plan formatting", () => {
  it("turns a forced tempo back into ordinary decimal spelling", () => {
    expect(
      tidyAcemusicPlan(
        "bpm: 9e+01\ncaption: keep 1e+02 in the caption\nduration: 1.2e+01\nkeyscale: C major",
      ),
    ).toBe(
      "bpm: 90\ncaption: keep 1e+02 in the caption\nduration: 12\nkeyscale: C major",
    );
  });

  it("puts the workbench's requested length into a plan written by the engine", () => {
    expect(
      setAcemusicPlanDuration(
        "bpm: 86\ncaption: keep\n  this folded line\nduration: 1\nkeyscale: C major",
        180,
      ),
    ).toBe("bpm: 86\ncaption: keep\n  this folded line\nduration: 180\nkeyscale: C major");
  });

  it("adds a duration when the plan has none", () => {
    expect(setAcemusicPlanDuration("bpm: 86\ncaption: a short piece", 12.5)).toBe(
      "bpm: 86\ncaption: a short piece\nduration: 12.5",
    );
  });

  it("reads the caption a plan carries, including folded lines", () => {
    expect(
      acemusicPlanCaption(
        "bpm: 91\ncaption: A warm lo-fi track\n  with dusty drums\nduration: 60\nkeyscale: F major",
      ),
    ).toBe("A warm lo-fi track with dusty drums");
  });

  it("does not borrow another field when a plan has no caption", () => {
    expect(acemusicPlanCaption("bpm: 91\nduration: 60\nkeyscale: F major")).toBeNull();
    expect(acemusicPlanCaption(null)).toBeNull();
  });
});
