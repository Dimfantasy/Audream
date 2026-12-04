/**
 * One rule for where engines live.
 *
 * The app used to resolve binaries from two roots — `<data>/bin/<engine>` for
 * builds it downloaded, `<install>/tools/<engine>` for the ones the installer
 * or a plugin brought — which is how a machine ended up with two audio.cpp
 * versions in two folders while the engine page named only one of them.
 *
 * These cases pin the rule down: the root is `<install>/tools` (or `<base>/bin`
 * when there is no install), and a folder left by the old layout is moved into
 * it without overwriting what is already there.
 */

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { enginesRoot, migrateEngines } from "../src/engines.js";

let root: string;
let base: string;
let install: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "audream-engines-"));
  base = join(root, "data");
  install = join(root, "app");
  await mkdir(base, { recursive: true });
  await mkdir(install, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A fake engine install: `<dir>/audiocpp_cli.exe` and a marker file. */
async function fakeEngine(dir: string, marker = "x"): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "audiocpp_cli.exe"), marker);
}

describe("the engine root", () => {
  it("is the tools folder of a desktop install", () => {
    expect(enginesRoot(base, install)).toBe(join(install, "tools"));
  });

  it("falls back to the data directory outside a desktop install", () => {
    expect(enginesRoot(base, null)).toBe(join(base, "bin"));
  });
});

describe("migrating an older layout", () => {
  it("moves a downloaded engine into the install's tools folder", async () => {
    await fakeEngine(join(base, "bin", "audiocpp", "v0.9.6"));

    migrateEngines(base, install);

    expect(existsSync(join(install, "tools", "audiocpp", "v0.9.6", "audiocpp_cli.exe"))).toBe(true);
    expect(existsSync(join(base, "bin", "audiocpp"))).toBe(false);
  });

  it("moves a hand-installed audio.cpp into the same audiocpp folder", async () => {
    await fakeEngine(join(install, "tools", "audio.cpp", "v0.9.6"));

    migrateEngines(base, install);

    expect(existsSync(join(install, "tools", "audiocpp", "v0.9.6", "audiocpp_cli.exe"))).toBe(true);
    expect(existsSync(join(install, "tools", "audio.cpp", "v0.9.6"))).toBe(false);
  });

  it("moves the side files (espeak, yue2.cpp, ace-caption) too", async () => {
    await mkdir(join(base, "bin", "espeak", "espeak-ng-data"), { recursive: true });
    await writeFile(join(base, "bin", "espeak", "espeak-ng-data", "phontab"), "x");
    await mkdir(join(base, "bin", "yue2-cpp"), { recursive: true });
    await writeFile(join(base, "bin", "yue2-cpp", "yue-server.exe"), "x");
    await mkdir(join(base, "bin", "hotstep-caption"), { recursive: true });
    await writeFile(join(base, "bin", "hotstep-caption", "ace-caption.exe"), "x");

    migrateEngines(base, install);

    expect(existsSync(join(install, "tools", "espeak", "espeak-ng-data", "phontab"))).toBe(true);
    expect(existsSync(join(install, "tools", "yue2-cpp", "yue-server.exe"))).toBe(true);
    expect(existsSync(join(install, "tools", "hotstep-caption", "ace-caption.exe"))).toBe(true);
  });

  it("keeps the canonical copy when both exist", async () => {
    await fakeEngine(join(base, "bin", "audiocpp", "v0.9.6"), "old");
    await fakeEngine(join(install, "tools", "audiocpp", "v0.9.6"), "new");

    migrateEngines(base, install);

    const kept = join(install, "tools", "audiocpp", "v0.9.6", "audiocpp_cli.exe");
    expect(existsSync(kept)).toBe(true);
    expect((await readFile(kept, "utf-8")).trim()).toBe("new");
  });

  it("does nothing when there is no install root", async () => {
    await fakeEngine(join(base, "bin", "audiocpp", "v0.9.6"));

    migrateEngines(base, null);

    expect(existsSync(join(base, "bin", "audiocpp", "v0.9.6", "audiocpp_cli.exe"))).toBe(true);
  });

  it("is idempotent", async () => {
    await fakeEngine(join(base, "bin", "audiocpp", "v0.9.6"));

    migrateEngines(base, install);
    migrateEngines(base, install);

    expect(existsSync(join(install, "tools", "audiocpp", "v0.9.6", "audiocpp_cli.exe"))).toBe(true);
  });
});
