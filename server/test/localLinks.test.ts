/**
 * Which folder a user just picked: the copy Audream already has, a copy of it
 * elsewhere, or something else.
 *
 * The "own" and "same" answers are what stop a pointless connection, and the
 * difference between them is what the message says: one is already in use, the
 * other would make two independent copies. Both are decided by file names and
 * sizes — the files are the same download, and hashing gigabytes to say so is
 * not worth a dialog.
 */

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ModelSpec } from "../src/models/audiocpp.js";
import { relationOf } from "../src/models/localLinks.js";

const spec = {
  id: "test-model",
  name: "Test model",
  audiocpp_target_dir: "Test-Model",
  audiocpp_strip_prefix: "Test-Model",
  weights_required: ["a.gguf", "sub/b.gguf"],
} as unknown as ModelSpec;

let root: string;
let ownDir: string;
let sameDir: string;
let differentDir: string;
let partialDir: string;

async function makeFolder(dir: string, aBytes: number, bBytes: number | null): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "a.gguf"), Buffer.alloc(aBytes));
  if (bBytes !== null) {
    await mkdir(join(dir, "sub"), { recursive: true });
    await writeFile(join(dir, "sub", "b.gguf"), Buffer.alloc(bBytes));
  }
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "audream-links-"));
  ownDir = join(root, "audiocpp", "Test-Model");
  sameDir = join(root, "copied", "Test-Model");
  differentDir = join(root, "other-quant", "Test-Model");
  partialDir = join(root, "half", "Test-Model");
  await makeFolder(ownDir, 1024, 2048);
  await makeFolder(sameDir, 1024, 2048);
  await makeFolder(differentDir, 1024, 4096);
  await makeFolder(partialDir, 1024, null);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("relationOf", () => {
  it("calls the models root's own folder 'own'", async () => {
    expect(await relationOf(spec, ownDir, ownDir)).toBe("own");
    // Trailing separator and case do not make it a different folder.
    expect(await relationOf(spec, `${ownDir}${process.platform === "win32" ? "\\\\" : "/"}`, ownDir)).toBe(
      "own",
    );
  });

  it("calls a copied folder with the same files 'same'", async () => {
    expect(await relationOf(spec, sameDir, ownDir)).toBe("same");
  });

  it("keeps a different quantisation or a partial copy as 'other'", async () => {
    expect(await relationOf(spec, differentDir, ownDir)).toBe("other");
    expect(await relationOf(spec, partialDir, ownDir)).toBe("other");
  });

  it("has nothing to compare against when the model was never downloaded", async () => {
    expect(await relationOf(spec, sameDir, null)).toBe("other");
  });
});
