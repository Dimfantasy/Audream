import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { Database } from "../src/db.js";
import { catalogById } from "../src/models/audiocpp.js";
import type { Sound } from "../src/schemas.js";

const SR = 44100;

/** A real id from the shipped catalog, by the role a test needs it for —
 *  rather than a literal that a catalog edit would quietly invalidate. */
function modelId(want: { task: string; category?: string }): string {
  const found = [...catalogById().values()].find(
    (spec) => spec.task === want.task && (!want.category || spec.category === want.category),
  );
  if (found === undefined) throw new Error(`no model with task ${want.task}`);
  return found.id;
}
const musicModel = (): string => modelId({ task: "gen", category: "music" });
const sepModel = (): string => modelId({ task: "sep" });
const vcModel = (): string => modelId({ task: "vc" });

/** A stored sound. Only the fields a shelf filter looks at matter here. */
function sound(id: string, over: Partial<Sound> = {}): Sound {
  return {
    id,
    created_at: "2026-12-01T00:00:00.000Z",
    model: "ace-step",
    prompt: "a track",
    duration_s: 10,
    sample_rate: SR,
    channels: 2,
    file: `/files/${id}.wav`,
    peaks: [],
    favorite: false,
    tags: [],
    name: id,
    size_bytes: 1024,
    source: "app",
    category: null,
    ...over,
  };
}

/**
 * The Library's shelves: what `category` means on each one.
 *
 * 故事 is the odd one: it is not a model category at all, it is the studio's
 * mixdown, written with the model id "story" (Service.exportStory). So the
 * filter there reads the model id rather than a model list.
 */
describe("library shelves", () => {
  function seed(): Database {
    const db = new Database(":memory:");
    db.insertSound(sound("track"), "track.wav");
    db.insertSound(sound("story-one", { model: "story", name: "Story one" }), "story-one.wav");
    db.insertSound(sound("story-two", { model: "story", name: "Story two" }), "story-two.wav");
    // An import states its shelf outright — no model to ask.
    db.insertSound(sound("imported", { model: "import", category: "sfx" }), "imported.wav");
    return db;
  }

  it("故事 is the studio's mixdowns and nothing else", () => {
    const db = seed();
    const [items, total] = db.listSounds({ category: "story" });
    expect(total).toBe(2);
    expect(items.map((s) => s.id).sort()).toEqual(["story-one", "story-two"]);
  });

  it("a model shelf still matches through the model list", () => {
    const db = seed();
    const [, total] = db.listSounds({ category: "music", models: ["ace-step"] });
    expect(total).toBe(1);
  });

  it("an imported file stays on the shelf it stated", () => {
    const db = seed();
    const [items, total] = db.listSounds({ category: "sfx", models: [] });
    expect(total).toBe(1);
    expect(items[0]?.id).toBe("imported");
  });

  it("故事 is not reachable by the model-list path alone", () => {
    const db = seed();
    // The page passes an empty model list (no model claims this category);
    // without the dedicated clause this would match only `s.category`, which
    // a mixdown never carries.
    const [, total] = db.listSounds({ category: "story", models: [] });
    expect(total).toBe(2);
  });

  it("a stated shelf beats the category of the model that made it", () => {
    const db = new Database(":memory:");
    const vc = vcModel();
    // A re-voiced song: made by a conversion model, but a music work.
    db.insertSound(sound("revoiced", { model: vc, category: "music" }), "revoiced.wav");
    db.insertSound(sound("read", { model: vc }), "read.wav");

    const [, music] = db.listSounds({ category: "music", models: ["ace-step"] });
    expect(music).toBe(1);
    const [voice, voiceTotal] = db.listSounds({ category: "voice", models: [vc] });
    expect(voiceTotal).toBe(1);
    expect(voice[0]?.id).toBe("read");
  });
});

/**
 * The shelves of sounds that were made *from* another sound.
 *
 * A separator's model is "utility" and a conversion model is "voice", so
 * shelving a stem by its own model put it on no shelf at all, and shelving a
 * re-voiced song by its own model filed it under Speech. Both take the shelf
 * of what they came from instead.
 */
describe("shelves for derived sounds", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("a stem and a take made from it land where the song is, on the next open", () => {
    dir = mkdtempSync(join(tmpdir(), "soundbox-shelves-"));
    const path = join(dir, "audream.db");

    const first = new Database(path);
    first.insertSound(sound("song", { model: musicModel() }), "song.wav");
    first.insertSound(
      sound("stem", { model: sepModel(), parent_id: "song", category: null }),
      "stem.wav",
    );
    // Two hops: the re-voiced take's parent is the stem, not the song.
    first.insertSound(
      sound("revoiced", { model: vcModel(), parent_id: "stem", category: null }),
      "revoiced.wav",
    );
    first.close();

    // Reopening runs the backfill.
    const db = new Database(path);
    try {
      expect(db.getSound("song")?.category).toBeNull();
      expect(db.getSound("stem")?.category).toBe("music");
      expect(db.getSound("revoiced")?.category).toBe("music");

      const [, onMusic] = db.listSounds({ category: "music", models: [musicModel()] });
      expect(onMusic).toBe(3);
      // And the take is no longer on the Speech shelf it used to be on.
      const [, onVoice] = db.listSounds({ category: "voice", models: [vcModel()] });
      expect(onVoice).toBe(0);
    } finally {
      db.close();
    }
  });

  it("a stem whose song is gone still belongs on the Music shelf", () => {
    dir = mkdtempSync(join(tmpdir(), "soundbox-shelves-orphan-"));
    const path = join(dir, "audream.db");

    const first = new Database(path);
    first.insertSound(sound("orphan", { model: sepModel(), category: null }), "orphan.wav");
    first.close();

    const db = new Database(path);
    try {
      expect(db.getSound("orphan")?.category).toBe("music");
    } finally {
      db.close();
    }
  });
});
