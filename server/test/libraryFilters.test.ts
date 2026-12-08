import { describe, expect, it } from "vitest";

import { Database } from "../src/db.js";
import type { Sound } from "../src/schemas.js";

const SR = 44100;

/** A stored sound. Only the fields these filters read matter here. */
function sound(id: string, over: Partial<Sound> = {}): Sound {
  return {
    id,
    created_at: "2026-12-01T00:00:00.000Z",
    model: "ace-step",
    prompt: "a take",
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
 * The Library's two newer filters: a length window and the local shelf.
 *
 * Length is a window with either end optional — the UI's "under 30 seconds"
 * sends only `max_duration`, "over three minutes" only `min_duration`, and a
 * bucket that names both sends both. The local shelf is a model *list* rather
 * than a model name, because an import is stored under its upload source
 * ("import", "recording", "midi").
 */
describe("library length window", () => {
  function seed(): Database {
    const db = new Database(":memory:");
    db.insertSound(sound("clip", { duration_s: 4 }), "clip.wav");
    db.insertSound(sound("minute", { duration_s: 45 }), "minute.wav");
    db.insertSound(sound("long", { duration_s: 120 }), "long.wav");
    db.insertSound(sound("epic", { duration_s: 300 }), "epic.wav");
    db.insertSound(
      sound("imported", { model: "import", duration_s: 20 }),
      "imported.wav",
    );
    return db;
  }

  it("an upper bound alone keeps everything shorter", () => {
    const [items, total] = seed().listSounds({ max_duration: 30 });
    expect(total).toBe(2);
    expect(items.map((s) => s.id).sort()).toEqual(["clip", "imported"]);
  });

  it("a lower bound alone keeps everything longer", () => {
    const [items, total] = seed().listSounds({ min_duration: 180 });
    expect(total).toBe(1);
    expect(items[0]?.id).toBe("epic");
  });

  it("both ends bound a bucket", () => {
    const [items, total] = seed().listSounds({ min_duration: 30, max_duration: 180 });
    expect(total).toBe(2);
    expect(items.map((s) => s.id).sort()).toEqual(["long", "minute"]);
  });

  it("the edges count as inside", () => {
    // 30 is the top of "under 30 seconds" and the bottom of the next bucket:
    // a take of exactly 30s must not fall between the two.
    const db = new Database(":memory:");
    db.insertSound(sound("edge", { duration_s: 30 }), "edge.wav");
    expect(db.listSounds({ max_duration: 30 })[1]).toBe(1);
    expect(db.listSounds({ min_duration: 30 })[1]).toBe(1);
  });

  it("no window is no filter", () => {
    expect(seed().listSounds({})[1]).toBe(5);
  });

  it("the local shelf is the upload sources, not a model", () => {
    const db = seed();
    db.insertSound(sound("recorded", { model: "recording" }), "recorded.wav");
    db.insertSound(sound("hummed", { model: "midi" }), "hummed.wav");
    const [items, total] = db.listSounds({ local: true });
    expect(total).toBe(3);
    expect(items.map((s) => s.id).sort()).toEqual(["hummed", "imported", "recorded"]);
  });

  it("local narrows a category instead of widening it", () => {
    const db = new Database(":memory:");
    db.insertSound(sound("voice-import", { model: "import", category: "voice" }), "voice-import.wav");
    db.insertSound(sound("track-import", { model: "import", category: "music" }), "track-import.wav");
    db.insertSound(sound("made", { model: "ace-step" }), "made.wav");
    const [items, total] = db.listSounds({
      category: "voice",
      models: ["ace-step"],
      local: true,
    });
    expect(total).toBe(1);
    expect(items[0]?.id).toBe("voice-import");
  });
});

/**
 * The tag menu counts inside the shelf it is drawn on. It used to count the
 * whole library, so a shelf could offer "sweep · 11" with none of them under
 * it, and the page emptied the moment the tag was picked.
 */
describe("tag counts follow the scope", () => {
  function seed(): Database {
    const db = new Database(":memory:");
    db.insertSound(
      sound("music-take", { model: "ace-step", category: "music", tags: ["sweep", "promo"] }),
      "music-take.wav",
    );
    db.insertSound(
      sound("voice-take", { model: "tts", category: "voice", tags: ["sweep", "door"] }),
      "voice-take.wav",
    );
    db.insertSound(
      sound("unfiled", { model: "ace-step", tags: ["sweep"] }),
      "unfiled.wav",
    );
    return db;
  }

  it("counts the whole library with no scope", () => {
    const tags = seed().listTags();
    expect(Object.fromEntries(tags.map((t) => [t.tag, t.count]))).toEqual({
      sweep: 3,
      door: 1,
      promo: 1,
    });
  });

  it("counts one shelf only", () => {
    // `unfiled` is an audio.cpp take with no stated category: it is on the
    // music shelf through its model, so it counts there and not on voice.
    const tags = seed().listTags({ category: "music", models: ["ace-step"] });
    expect(Object.fromEntries(tags.map((t) => [t.tag, t.count]))).toEqual({
      sweep: 2,
      promo: 1,
    });
  });

  it("a tag with nothing in the scope is not offered", () => {
    const tags = seed().listTags({ category: "voice", models: ["tts"] });
    expect(tags.map((t) => t.tag).sort()).toEqual(["door", "sweep"]);
    expect(tags.find((t) => t.tag === "promo")).toBeUndefined();
  });
});
