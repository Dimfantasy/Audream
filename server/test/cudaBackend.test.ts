/**
 * "This machine has an NVIDIA card" is not the same fact as "the engine on
 * disk can use it".
 *
 * Asking a CPU-only audio.cpp package for the CUDA backend makes the CLI exit
 * before it reads a weight ("CUDA backend requested but it is not registered in
 * this build"), so the runtime has to look at the package, not just the card.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { Config, setConfig } from "../src/config.js";
import { BIN_ENV, BINARY_NAME, cudaBackendOnDisk } from "../src/models/audiocppBinary.js";

let root: string;
let engines: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "audream-cuda-probe-"));
  process.env.AUDREAM_DATA_DIR = join(root, "data");
  setConfig(new Config());
  engines = join(root, "data", "bin", "audiocpp");
});

beforeEach(async () => {
  delete process.env[BIN_ENV];
  await rm(engines, { recursive: true, force: true });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("cudaBackendOnDisk", () => {
  it("is false for a managed package without ggml-cuda.dll", async () => {
    await mkdir(join(engines, "v0.9.7"), { recursive: true });
    await writeFile(join(engines, "v0.9.7", BINARY_NAME), "fake");
    expect(cudaBackendOnDisk()).toBe(false);
  });

  it("is true when the newest managed package ships the CUDA backend", async () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
    await mkdir(join(engines, "v0.9.6"), { recursive: true });
    await writeFile(join(engines, "v0.9.6", BINARY_NAME), "fake");
    await writeFile(join(engines, "v0.9.6", "ggml-cuda.dll"), "fake");
    await settle();
    // Newer directory wins, the same rule `installedVersions()` uses.
    await mkdir(join(engines, "v0.9.7"), { recursive: true });
    await writeFile(join(engines, "v0.9.7", BINARY_NAME), "fake");
    await writeFile(join(engines, "v0.9.7", "ggml-cuda.dll"), "fake");
    expect(cudaBackendOnDisk()).toBe(true);
    // A CUDA build next to a CPU-only newer one does not count: we run newest.
    await settle();
    await mkdir(join(engines, "v0.9.8"), { recursive: true });
    await writeFile(join(engines, "v0.9.8", BINARY_NAME), "fake");
    expect(cudaBackendOnDisk()).toBe(false);
  });

  it("answers null when there is nothing managed to inspect", () => {
    expect(cudaBackendOnDisk()).toBeNull();
  });

  it("looks beside a binary the environment pinned", async () => {
    const own = join(root, "own", BINARY_NAME);
    await mkdir(join(root, "own"), { recursive: true });
    await writeFile(own, "mine");
    process.env[BIN_ENV] = own;
    expect(cudaBackendOnDisk()).toBe(false);
    await writeFile(join(root, "own", "ggml-cuda.dll"), "fake");
    expect(cudaBackendOnDisk()).toBe(true);
  });
});
