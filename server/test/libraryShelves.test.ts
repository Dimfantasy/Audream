import { describe, expect, it } from "vitest";

import { Database } from "../src/db.js";
import type { Sound } from "../src/schemas.js";

const SR = 44100;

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
});
