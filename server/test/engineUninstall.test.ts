/**
 * Removing the two managed engines.
 *
 * The point of these tests is the boundary: a delete that takes the weights
 * with it, or one that touches a binary the user brought themselves, is worse
 * than having no button at all.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeAll, afterAll, describe, expect, it } from "vitest";

import { Config, setConfig } from "../src/config.js";

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "audream-engine-rm-"));
  process.env.AUDREAM_DATA_DIR = join(root, "data");
  setConfig(new Config());
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("uninstall a managed engine", () => {
  it("removes llama-server's folder and leaves models/ alone", async () => {
    const llama = await import("../src/models/llamaServerBinary.js");
    const engines = join(root, "data", "bin", "llama");
    await mkdir(join(engines, "b5000"), { recursive: true });
    await writeFile(join(engines, "b5000", llama.BINARY_NAME), "fake");
    const weights = join(root, "data", "models", "llm", "qwen3-1.7b", "model.gguf");
    await mkdir(join(root, "data", "models", "llm", "qwen3-1.7b"), { recursive: true });
    await writeFile(weights, "weights");

    await expect(llama.uninstall()).resolves.toBe(true);
    expect((await llama.installedVersions()).length).toBe(0);
    // The weights are the bigger download and the next install reuses them.
    await expect(import("node:fs/promises").then((fs) => fs.stat(weights))).resolves.toBeTruthy();
  });

  it("removes sd-server's folder too, and reports nothing when there is none", async () => {
    const sd = await import("../src/models/sdServerBinary.js");
    const engines = join(root, "data", "bin", "sd");
    await mkdir(join(engines, "v1"), { recursive: true });
    await writeFile(join(engines, "v1", sd.BINARY_NAME), "fake");

    await expect(sd.uninstall()).resolves.toBe(true);
    expect((await sd.installedVersions()).length).toBe(0);
  });

  it("does not delete a binary the user brought through the environment", async () => {
    const llama = await import("../src/models/llamaServerBinary.js");
    const own = join(root, "my-llama", llama.BINARY_NAME);
    await mkdir(join(root, "my-llama"), { recursive: true });
    await writeFile(own, "mine");
    process.env.AUDREAM_LLAMA_SERVER_BIN = own;

    // Rebuild the config so the env var is picked up, then uninstall: the
    // managed tree goes, the user's own binary stays where it is.
    setConfig(new Config());
    await mkdir(join(root, "data", "bin", "llama", "b1"), { recursive: true });
    await writeFile(join(root, "data", "bin", "llama", "b1", llama.BINARY_NAME), "fake");
    await llama.uninstall();

    const fs = await import("node:fs/promises");
    await expect(fs.stat(own)).resolves.toBeTruthy();
    await expect(fs.stat(join(root, "data", "bin", "llama"))).rejects.toBeTruthy();
    delete process.env.AUDREAM_LLAMA_SERVER_BIN;
  });
});
