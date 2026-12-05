import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { desktopInstallRoot, seedCustomCatalog } from "../src/config.js";

/**
 * Where a desktop install keeps its data, and the model list it starts with.
 *
 * The user picked a disk in the installer; every path in 设置 → 存储 has to
 * follow it. And a machine that has never run Audream has no
 * `models/custom.json`, so without the seed it lists only the handful of
 * models in the built-in catalogue.
 */

let root: string;
let install: string;
let modelsDir: string;

const SEED = JSON.stringify({ models: [{ id: "seeded-model", name: "Seeded" }] }, null, 2);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "audream-seed-"));
  install = join(root, "Audream");
  modelsDir = join(install, "data", "models");
  await mkdir(join(install, "app", "server", "seed"), { recursive: true });
  await mkdir(modelsDir, { recursive: true });
  await writeFile(join(install, "app", "server", "seed", "custom.json"), SEED, "utf-8");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("desktopInstallRoot", () => {
  it("finds the folder holding the app beside the node that runs us", async () => {
    // The marker is named for the platform: Audream.exe on Windows, Audream
    // everywhere else, which is what a Linux CI runner has to look for.
    const app = process.platform === "win32" ? "Audream.exe" : "Audream";
    const node = join(install, "node.exe");
    await writeFile(node, "", "utf-8");
    await writeFile(join(install, app), "", "utf-8");
    // The suite runs from inside this machine's install, so setup-env.ts turns
    // install detection off globally; this one case is about the walk itself.
    const saved = process.env.AUDREAM_NO_DESKTOP_INSTALL;
    delete process.env.AUDREAM_NO_DESKTOP_INSTALL;
    try {
      expect(desktopInstallRoot(node)).toBe(install);
    } finally {
      process.env.AUDREAM_NO_DESKTOP_INSTALL = saved;
    }
  });

  it("is null for a checkout, where node is the toolchain's own binary", async () => {
    const node = join(root, "tools", "node22", "node.exe");
    await mkdir(join(root, "tools", "node22"), { recursive: true });
    await writeFile(node, "", "utf-8");
    expect(desktopInstallRoot(node)).toBeNull();
  });
});

describe("seedCustomCatalog", () => {
  it("copies the shipped list into <data>/models on first start", async () => {
    seedCustomCatalog(modelsDir, install);
    expect(await readFile(join(modelsDir, "custom.json"), "utf-8")).toBe(SEED);
    expect(existsSync(join(modelsDir, ".custom-seeded"))).toBe(true);
  });

  it("never overwrites a custom.json the user already has", async () => {
    await writeFile(join(modelsDir, "custom.json"), '{"models":[]}', "utf-8");
    seedCustomCatalog(modelsDir, install);
    expect(await readFile(join(modelsDir, "custom.json"), "utf-8")).toBe('{"models":[]}');
    expect(existsSync(join(modelsDir, ".custom-seeded"))).toBe(false);
  });

  it("does not come back after the user deletes it", async () => {
    seedCustomCatalog(modelsDir, install);
    await rm(join(modelsDir, "custom.json"));
    seedCustomCatalog(modelsDir, install);
    expect(existsSync(join(modelsDir, "custom.json"))).toBe(false);
  });

  it("does nothing when this is not a desktop install", async () => {
    seedCustomCatalog(modelsDir, null);
    expect(existsSync(join(modelsDir, "custom.json"))).toBe(false);
  });

  it("survives an install folder that carries no seed", async () => {
    await rm(join(install, "app", "server", "seed", "custom.json"));
    seedCustomCatalog(modelsDir, install);
    expect(existsSync(join(modelsDir, "custom.json"))).toBe(false);
  });
});
