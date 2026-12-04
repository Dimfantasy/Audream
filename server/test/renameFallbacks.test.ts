import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { migrateLegacyStorage } from "@/lib/legacy-storage";
import { defaultDataDir } from "../src/config.js";
import { envVar } from "../src/env.js";

/**
 * The renames Soundbox → Mirli → Audream must not strand an existing install:
 * its older `MIRLI_*` / `SOUNDBOX_*` env vars, its `~/.mirli` / `~/.soundbox`
 * and its browser storage all keep working (src/env.ts, config.defaultDataDir,
 * app lib/legacy-storage). Newest spelling always wins.
 */

afterEach(() => vi.unstubAllEnvs());

describe("envVar", () => {
  it("reads the AUDREAM_ name", () => {
    vi.stubEnv("AUDREAM_PORT", "1234");
    expect(envVar("AUDREAM_PORT")).toBe("1234");
  });

  it("falls back through the two earlier names, newest first", () => {
    vi.stubEnv("MIRLI_AUDIOCPP_BIN", "/mirli/audiocpp_cli");
    vi.stubEnv("SOUNDBOX_AUDIOCPP_BIN", "/old/audiocpp_cli");
    expect(envVar("AUDREAM_AUDIOCPP_BIN")).toBe("/mirli/audiocpp_cli");
    vi.stubEnv("MIRLI_AUDIOCPP_BIN", undefined as unknown as string);
    expect(envVar("AUDREAM_AUDIOCPP_BIN")).toBe("/old/audiocpp_cli");
  });

  it("prefers the newest name when several are set", () => {
    vi.stubEnv("SOUNDBOX_LOG_LEVEL", "debug");
    vi.stubEnv("MIRLI_LOG_LEVEL", "error");
    vi.stubEnv("AUDREAM_LOG_LEVEL", "silent");
    expect(envVar("AUDREAM_LOG_LEVEL")).toBe("silent");
  });

  it("is undefined when none is set", () => {
    expect(envVar("AUDREAM_NOT_A_REAL_SETTING")).toBeUndefined();
  });
});

describe("defaultDataDir", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "audream-home-"));
    // An empty value means "cleared": envVar stops at the first defined name,
    // so these must be absent rather than blank for the older names to count.
    for (const name of ["AUDREAM_DATA_DIR", "MIRLI_DATA_DIR", "SOUNDBOX_DATA_DIR"]) {
      delete process.env[name];
    }
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  it("is ~/.audream on a fresh machine", () => {
    expect(defaultDataDir(home)).toBe(join(home, ".audream"));
  });

  it("keeps using ~/.mirli from before the rename", () => {
    mkdirSync(join(home, ".mirli"));
    expect(defaultDataDir(home)).toBe(join(home, ".mirli"));
  });

  it("keeps using ~/.soundbox from before the first rename", () => {
    mkdirSync(join(home, ".soundbox"));
    expect(defaultDataDir(home)).toBe(join(home, ".soundbox"));
  });

  it("prefers the newest directory when several exist", () => {
    mkdirSync(join(home, ".soundbox"));
    mkdirSync(join(home, ".mirli"));
    mkdirSync(join(home, ".audream"));
    expect(defaultDataDir(home)).toBe(join(home, ".audream"));
  });

  it("prefers ~/.mirli over ~/.soundbox", () => {
    mkdirSync(join(home, ".soundbox"));
    mkdirSync(join(home, ".mirli"));
    expect(defaultDataDir(home)).toBe(join(home, ".mirli"));
  });

  it("honours AUDREAM_DATA_DIR, then MIRLI_DATA_DIR, then SOUNDBOX_DATA_DIR", () => {
    mkdirSync(join(home, ".soundbox"));
    vi.stubEnv("SOUNDBOX_DATA_DIR", "/legacy/data");
    expect(defaultDataDir(home)).toBe("/legacy/data");
    vi.stubEnv("MIRLI_DATA_DIR", "/newer/data");
    expect(defaultDataDir(home)).toBe("/newer/data");
    vi.stubEnv("AUDREAM_DATA_DIR", "/current/data");
    expect(defaultDataDir(home)).toBe("/current/data");
  });
});

describe("migrateLegacyStorage", () => {
  /** Just enough of `Storage` for the migration. */
  function fakeStorage(init: Record<string, string>): Storage {
    const m = new Map(Object.entries(init));
    return {
      get length() {
        return m.size;
      },
      key: (i: number) => [...m.keys()][i] ?? null,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
      clear: () => m.clear(),
    };
  }

  it("copies mirli.* keys to audream.* and keeps the originals", () => {
    const s = fakeStorage({ "mirli.ui-prefs": '{"a":1}', "other.key": "x" });
    expect(migrateLegacyStorage(s)).toBe(1);
    expect(s.getItem("audream.ui-prefs")).toBe('{"a":1}');
    expect(s.getItem("mirli.ui-prefs")).toBe('{"a":1}');
    expect(s.getItem("audream.key")).toBeNull();
  });

  it("copies the older soundbox.* keys too", () => {
    const s = fakeStorage({ "soundbox.ui-prefs": '{"old":2}', "other.key": "x" });
    expect(migrateLegacyStorage(s)).toBe(1);
    expect(s.getItem("audream.ui-prefs")).toBe('{"old":2}');
    expect(s.getItem("soundbox.ui-prefs")).toBe('{"old":2}');
  });

  it("lets the newer old name win when both exist", () => {
    const s = fakeStorage({ "soundbox.ui-prefs": "old", "mirli.ui-prefs": "new" });
    expect(migrateLegacyStorage(s)).toBe(1);
    expect(s.getItem("audream.ui-prefs")).toBe("new");
  });

  it("never overwrites an audream.* key that is already set", () => {
    const s = fakeStorage({ "mirli.ui-prefs": "old", "audream.ui-prefs": "new" });
    expect(migrateLegacyStorage(s)).toBe(0);
    expect(s.getItem("audream.ui-prefs")).toBe("new");
  });

  it("carries the live-call keys too", () => {
    const s = fakeStorage({ "mirli-live:call": "abc" });
    expect(migrateLegacyStorage(s)).toBe(1);
    expect(s.getItem("audream-live:call")).toBe("abc");
  });
});
