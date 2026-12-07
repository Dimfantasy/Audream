/**
 * 设置 → 常规 → 存储 → 清除缓存.
 *
 * The rule these tests pin down: the button removes caches and installers of
 * versions already on disk, and nothing else. An installer for a version newer
 * than this build, a download that has not finished, and the two scripts the
 * updater writes next to them all have to survive — deleting any of those would
 * turn "free up some space" into "lose the update you just downloaded".
 */

import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { Config, VERSION } from "../src/config.js";
import { compareVersions } from "../src/maintenance.js";

let app: FastifyInstance;
let dataDir: string;

const write = { "x-audream": "1" };
const OLD = "0.0.1";
const NEWER = "99.0.0";

async function seed(path: string, bytes: number): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true }).catch(() => {});
  await writeFile(path, "x".repeat(bytes));
}

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "audream-maintenance-"));
  const config = new Config(dataDir);
  const base = config.paths.base;

  await seed(join(config.paths.cache, "waveforms", "abc.json"), 1200);
  await seed(join(config.paths.cache, "voice-design", "xyz.wav"), 800);
  await seed(join(base, "updates", OLD, "Audream_setup.zip"), 4000);
  await seed(join(base, "updates", NEWER, "Audream_setup.zip"), 9000);
  await seed(join(base, "updates", "0.5.0", "Audream_setup.zip.part"), 16);
  await writeFile(join(base, "updates", "apply-update.ps1"), "# script");

  app = buildApp(config, { serveUi: false });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe("clearing the cache", () => {
  it("compares versions by their numbers", () => {
    expect(compareVersions("0.6.9", "0.6.10")).toBe(-1);
    expect(compareVersions("0.6.10", "0.6.9")).toBe(1);
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
  });

  it("counts the caches and only the installers it would remove", async () => {
    const response = await app.inject({ method: "GET", url: "/api/cache" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.cache_bytes).toBe(2000);
    expect(body.cache_files).toBe(2);
    expect(body.installers).toEqual([{ version: OLD, bytes: 4000 }]);
    expect(body.installer_bytes).toBe(4000);
    expect(body.total_bytes).toBe(6000);
    // Newer than this build, and a transfer that has not finished.
    expect(body.kept).toEqual(expect.arrayContaining([NEWER, "0.5.0"]));
  });

  it("removes them and leaves the rest alone", async () => {
    const response = await app.inject({ method: "POST", url: "/api/cache/clear", headers: write });
    expect(response.statusCode).toBe(200);
    expect(response.json().freed_bytes).toBe(6000);

    const base = new Config(dataDir).paths.base;
    expect(await readdir(join(base, "cache"))).toEqual([]);
    const updates = await readdir(join(base, "updates"));
    expect(updates).not.toContain(OLD);
    expect(updates).toEqual(expect.arrayContaining([NEWER, "0.5.0", "apply-update.ps1"]));
    // The installer that stays is still whole — a partial delete would be worse
    // than no delete at all.
    expect(await readdir(join(base, "updates", NEWER))).toEqual(["Audream_setup.zip"]);
  });

  it("answers zero the second time", async () => {
    const response = await app.inject({ method: "GET", url: "/api/cache" });
    expect(response.json().total_bytes).toBe(0);
    expect(response.json().cache_files).toBe(0);
  });

  it("does not treat a version folder as a cache when it belongs to this build", async () => {
    const base = new Config(dataDir).paths.base;
    await seed(join(base, "updates", VERSION, "Audream_setup.zip"), 100);
    const usage = (await app.inject({ method: "GET", url: "/api/cache" })).json();
    expect(usage.installers.map((item: { version: string }) => item.version)).toContain(VERSION);
  });
});
