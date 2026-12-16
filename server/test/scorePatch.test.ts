/**
 * Persisting an edited score on an existing take.
 *
 * The Pattern editor changes the ABC on a sound whose audio stays put. The ACE
 * replay codes were written for the old score, so keeping them would let "Same
 * arrangement" re-render the take from codes that no longer match what the score
 * panel shows — the edit would be silently ignored. These tests pin down when
 * the codes go away (only on a real score change) and when they must survive.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { Config } from "../src/config.js";
import { Database } from "../src/db.js";
import { soundPatchSchema, type Sound } from "../src/schemas.js";

const OLD_SCORE = "X:1\nT:Old\nK:C\nC D E F |";
const NEW_SCORE = "X:1\nT:New\nK:C\nG A B c |";
const TOKENS = "100,200,300";

const base: Sound = {
  id: "ace-1",
  created_at: "2026-12-15T00:00:00.000Z",
  model: "acemusic-v1-flash",
  prompt: "warm piano",
  plan: "bpm: 90\ncaption: warm piano\nduration: 12",
  score: OLD_SCORE,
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

/** A replayable ACE take: codes, plan and a score that fits its length. */
function makeSound(id: string, score: string | null = OLD_SCORE): Sound {
  return { ...base, id, name: id, score };
}

describe("Database.updateSound score patches", () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.insertSound(makeSound("ace-1"), "ace-1.wav", {
      musicTokens: TOKENS,
      lmSeed: 42,
      sampler: "euler",
    });
  });

  afterEach(() => db.close());

  it("stores a changed score and clears the replay codes", () => {
    const updated = db.updateSound("ace-1", { score: NEW_SCORE })!;
    expect(updated.score).toBe(NEW_SCORE);
    expect(updated.replayable).toBe(false);
    expect(db.getSoundMusicTokens("ace-1")).toBeNull();
    // Only the score (and its now-stale codes) changed: the rest of the row
    // and the audio's plan are untouched.
    expect(updated.name).toBe("ace-1");
    expect(updated.plan).toBe(base.plan);
    expect(updated.duration_s).toBe(12);
  });

  it("updates other fields alongside a changed score without forgetting them", () => {
    const updated = db.updateSound("ace-1", { name: "Edited", score: NEW_SCORE })!;
    expect(updated.name).toBe("Edited");
    expect(updated.score).toBe(NEW_SCORE);
    expect(db.getSoundMusicTokens("ace-1")).toBeNull();
    expect(updated.replayable).toBe(false);
  });

  it("leaves the score and replay codes alone on a name/favourite/tags/project patch", () => {
    const renamed = db.updateSound("ace-1", { name: "Renamed" })!;
    expect(renamed.name).toBe("Renamed");
    expect(renamed.score).toBe(OLD_SCORE);
    expect(db.getSoundMusicTokens("ace-1")).toBe(TOKENS);
    expect(renamed.replayable).toBe(true);

    const touched = db.updateSound("ace-1", {
      favorite: true,
      tags: ["piano"],
      project_id: null,
    })!;
    expect(touched.favorite).toBe(true);
    expect(touched.tags).toEqual(["piano"]);
    expect(touched.score).toBe(OLD_SCORE);
    expect(db.getSoundMusicTokens("ace-1")).toBe(TOKENS);
    expect(touched.replayable).toBe(true);
  });

  it("does not clear the replay codes when the score is identical", () => {
    const updated = db.updateSound("ace-1", { score: OLD_SCORE })!;
    expect(updated.score).toBe(OLD_SCORE);
    expect(db.getSoundMusicTokens("ace-1")).toBe(TOKENS);
    expect(updated.replayable).toBe(true);

    // Identical score alongside a real field change: the field lands, the codes
    // still stay.
    const both = db.updateSound("ace-1", { name: "Still same", score: OLD_SCORE })!;
    expect(both.name).toBe("Still same");
    expect(db.getSoundMusicTokens("ace-1")).toBe(TOKENS);
  });

  it("treats an empty, whitespace-only or null score as clearing it and its codes", () => {
    for (const [i, cleared] of (["", "   \n\t ", null] as const).entries()) {
      const id = `clear-${i}`;
      db.insertSound(makeSound(id), `${id}.wav`, { musicTokens: TOKENS, lmSeed: 42 });
      expect(db.getSound(id)!.replayable).toBe(true);

      const updated = db.updateSound(id, { score: cleared })!;
      expect(updated.score).toBeNull();
      expect(updated.replayable).toBe(false);
      expect(db.getSoundMusicTokens(id)).toBeNull();
    }
  });

  it("keeps the codes when a no-op null score patch hits a take that had no score", () => {
    db.insertSound(makeSound("no-score", null), "no-score.wav", { musicTokens: TOKENS });
    const updated = db.updateSound("no-score", { score: null })!;
    expect(updated.score).toBeNull();
    expect(db.getSoundMusicTokens("no-score")).toBe(TOKENS);
    // replayable also needs a plan, which this take still has.
    expect(updated.replayable).toBe(true);
  });
});

describe("soundPatchSchema score field", () => {
  it("accepts an edited score, null, or no score at all", () => {
    expect(soundPatchSchema.parse({ score: NEW_SCORE }).score).toBe(NEW_SCORE);
    expect(soundPatchSchema.parse({ score: null }).score).toBeNull();
    expect(soundPatchSchema.parse({ name: "Renamed" }).score).toBeUndefined();
  });

  it("caps a score at 32_000 characters", () => {
    expect(soundPatchSchema.safeParse({ score: "x".repeat(32_000) }).success).toBe(true);
    expect(soundPatchSchema.safeParse({ score: "x".repeat(32_001) }).success).toBe(false);
  });
});

describe("PATCH /api/sounds/:sound_id score handling", () => {
  let app: ReturnType<typeof buildApp>;
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "audream-score-patch-"));
    app = buildApp(new Config(dataDir), { serveUi: false });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  function seed(id: string, score: string | null = OLD_SCORE): void {
    app.audream.db.insertSound(makeSound(id, score), `${id}.wav`, {
      musicTokens: TOKENS,
      lmSeed: 42,
      sampler: "euler",
    });
  }

  async function patch(id: string, body: Record<string, unknown>) {
    return app.inject({
      method: "PATCH",
      url: `/api/sounds/${id}`,
      headers: { "x-audream": "1" },
      payload: body,
    });
  }

  it("forwards the score only when the body carries it", async () => {
    seed("p-1");
    seed("p-2");
    seed("p-3");

    // A rename must not be mistaken for "no score": the score and its codes stay.
    const renamed = await patch("p-2", { name: "Renamed" });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json<Sound>().score).toBe(OLD_SCORE);
    expect(app.audream.db.getSoundMusicTokens("p-2")).toBe(TOKENS);
    expect(app.audream.db.getSound("p-2")!.replayable).toBe(true);

    // Favourite, tags and project_id are the same story.
    const touched = await patch("p-2", {
      favorite: true,
      tags: ["piano"],
      project_id: null,
    });
    expect(touched.statusCode).toBe(200);
    const afterTouch = touched.json<Sound>();
    expect(afterTouch.favorite).toBe(true);
    expect(afterTouch.tags).toEqual(["piano"]);
    expect(afterTouch.score).toBe(OLD_SCORE);
    expect(app.audream.db.getSoundMusicTokens("p-2")).toBe(TOKENS);

    // Patching the same score back changes nothing, so the codes stay.
    const same = await patch("p-3", { score: OLD_SCORE });
    expect(same.statusCode).toBe(200);
    expect(same.json<Sound>().score).toBe(OLD_SCORE);
    expect(app.audream.db.getSoundMusicTokens("p-3")).toBe(TOKENS);

    // A different score is stored, and the old arrangement's codes are dropped.
    const changed = await patch("p-1", { score: NEW_SCORE });
    expect(changed.statusCode).toBe(200);
    expect(changed.json<Sound>().score).toBe(NEW_SCORE);
    expect(app.audream.db.getSoundMusicTokens("p-1")).toBeNull();
    const got = app.audream.db.getSound("p-1")!;
    expect(got.replayable).toBe(false);
    expect(got.plan).toBe(base.plan);
  });

  it("clears the score on an explicit empty value and rejects an over-long one", async () => {
    seed("q-1");

    const tooLong = await patch("q-1", { score: "x".repeat(32_001) });
    expect(tooLong.statusCode).toBe(422);
    expect(app.audream.db.getSoundMusicTokens("q-1")).toBe(TOKENS);

    const cleared = await patch("q-1", { score: "  \n " });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json<Sound>().score).toBeNull();
    expect(app.audream.db.getSoundMusicTokens("q-1")).toBeNull();
    expect(app.audream.db.getSound("q-1")!.replayable).toBe(false);
  });
});
