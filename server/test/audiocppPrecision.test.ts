/**
 * Precisions that are a whole package, not one file.
 *
 * MiniMax Music 3 is the first family whose loader takes a *directory* and
 * looks for fixed component names inside it, so two precisions cannot share a
 * folder: the second one would land under a name the binary never opens. These
 * pin the layout that makes them coexist 鈥?one folder each, `-model` pointed at
 * the chosen one 鈥?and the rule that a stale pick never leaves the model
 * unusable.
 */

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AudioCppModel, catalogById } from "../src/models/audiocpp.js";
import type { ModelSpec } from "../src/models/audiocpp.js";
import { parseMix } from "../src/models/mix.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "audream-precision-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const CANON = [
  "config.json",
  "config/language_model.json",
  "tokenizer/tokenizer.json",
  "language_model_q4_0.gguf",
  "transformer_q4_0.gguf",
  "rvq_depth_decoder_q8_0.gguf",
  "condition_encoder.gguf",
  "vocoder.gguf",
];

function files(list: [string, string][]): { src: string; dst: string }[] {
  return list.map(([src, dst]) => ({ src, dst }));
}

const Q4 = files(CANON.map((name) => [name, name]));
const Q8 = files([
  ["config.json", "config.json"],
  ["config/language_model.json", "config/language_model.json"],
  ["tokenizer/tokenizer.json", "tokenizer/tokenizer.json"],
  ["language_model_q8_0.gguf", "language_model_q4_0.gguf"],
  ["transformer_q8_0.gguf", "transformer_q4_0.gguf"],
  ["rvq_depth_decoder_q8_0.gguf", "rvq_depth_decoder_q8_0.gguf"],
  ["condition_encoder.gguf", "condition_encoder.gguf"],
  ["vocoder.gguf", "vocoder.gguf"],
]);

/** A package entry shaped like the real one, with two precisions. */
function spec(): ModelSpec {
  const base = [...catalogById().values()].find((s) => s.weights_layout === "directory");
  if (!base) throw new Error("no directory-layout entry to borrow");
  return {
    ...base,
    id: "test-precision",
    name: "Test Precision",
    family: "minimax_music3",
    audiocpp_package_id: null,
    audiocpp_target_dir: "TestPkg",
    audiocpp_strip_prefix: null,
    weights_layout: "directory",
    weights_glob: [],
    weights_required: [...CANON],
    variants: [
      { id: "q4_0", label: "Q4_0", glob: "", dir: "", size_bytes: 100, files: Q4 },
      { id: "q8_0", label: "Q8_0", glob: "", dir: "q8_0", size_bytes: 200, files: Q8 },
    ],
  };
}

function model(): AudioCppModel {
  return new AudioCppModel(spec(), join(root, "unused"), null, root);
}

/** The same package with a per-part precision, shaped like MiniMax's. */
function mixSpec(): ModelSpec {
  const mix = parseMix({
    dir: "mix",
    quants_dir: "mix/quants",
    components: [
      {
        key: "lm",
        base: "language_model_q4_0.gguf",
        options: [
          { id: "q4_0", label: "Q4_0", file: "language_model_q4_0.gguf" },
          { id: "q8_0", label: "Q8_0", file: "language_model_q8_0.gguf" },
        ],
      },
      {
        key: "cond",
        base: "condition_encoder.gguf",
        options: [{ id: "f32", label: "F32", file: "condition_encoder.gguf" }],
      },
    ],
  });
  if (!mix) throw new Error("mix spec did not parse");
  return { ...spec(), mix };
}

async function materialize(dir: string, names: string[]): Promise<void> {
  for (const name of names) {
    const path = join(dir, ...name.split("/"));
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, "x");
  }
}

describe("package precisions", () => {
  it("reports each precision separately and runs the one at the root", async () => {
    const m = model();
    await materialize(m.weightsDir(), CANON.map((n) => n));
    const info = await m.status();
    expect(["installed", "needs_runtime"]).toContain(info.status);
    expect(await m.weightsFile()).toBe(m.weightsDir());
    expect(info.variants?.map((v) => [v.id, v.on_disk, v.selected, v.in_use])).toEqual([
      ["q4_0", true, false, true],
      ["q8_0", false, false, false],
    ]);
  });

  it("hands the runtime the folder of the picked precision", async () => {
    const m = model();
    await materialize(m.weightsDir(), CANON);
    const q8Dir = join(m.weightsDir(), "q8_0");
    await materialize(q8Dir, CANON);
    m.selectedVariant = "q8_0";
    expect(await m.weightsFile()).toBe(q8Dir);
    const info = await m.status();
    expect(["installed", "needs_runtime"]).toContain(info.status);
    expect(info.variants?.find((v) => v.id === "q8_0")).toMatchObject({
      on_disk: true,
      selected: true,
      in_use: true,
    });
  });

  it("falls back to an installed precision when the pick is not downloaded", async () => {
    const m = model();
    await materialize(m.weightsDir(), CANON);
    m.selectedVariant = "q8_0";
    // Never downloaded: the model still runs, on what is there.
    expect(await m.weightsFile()).toBe(m.weightsDir());
    const info = await m.status();
    expect(["installed", "needs_runtime"]).toContain(info.status);
    expect(info.variants?.find((v) => v.id === "q8_0")?.in_use).toBe(false);
    expect(info.variants?.find((v) => v.id === "q4_0")?.in_use).toBe(true);
  });

  it("ignores a half-downloaded precision folder", async () => {
    const m = model();
    await materialize(m.weightsDir(), CANON);
    const q8Dir = join(m.weightsDir(), "q8_0");
    await materialize(q8Dir, CANON.slice(0, 3));
    m.selectedVariant = "q8_0";
    expect(await m.weightsFile()).toBe(m.weightsDir());
    expect((await m.status()).variants?.find((v) => v.id === "q8_0")?.on_disk).toBe(false);
  });

  it("runs a downloaded precision when the default one is not on disk", async () => {
    const m = model();
    const q8Dir = join(m.weightsDir(), "q8_0");
    await materialize(q8Dir, CANON);
    expect(await m.weightsFile()).toBe(q8Dir);
    const info = await m.status();
    expect(["installed", "needs_runtime"]).toContain(info.status);
    expect(info.variants?.find((v) => v.id === "q8_0")).toMatchObject({
      on_disk: true,
      in_use: true,
    });
    expect(info.variants?.find((v) => v.id === "q4_0")?.on_disk).toBe(false);
  });

  it("deletes one precision without touching the other", async () => {
    const m = model();
    await materialize(m.weightsDir(), CANON);
    const q8Dir = join(m.weightsDir(), "q8_0");
    await materialize(q8Dir, CANON);
    expect(await m.removeWeightFiles("q8_0")).toBe(true);
    expect(existsSync(q8Dir)).toBe(false);
    expect(existsSync(join(m.weightsDir(), "language_model_q4_0.gguf"))).toBe(true);
  });

  it("sees a paused precision download in its own folder", async () => {
    const m = model();
    await materialize(m.weightsDir(), CANON);
    const part = join(m.weightsDir(), "q8_0", "language_model_q4_0.gguf.part");
    await mkdir(join(part, ".."), { recursive: true });
    await writeFile(part, "x");
    expect(await m.hasPartialFor("q8_0")).toBe(true);
    expect(await m.hasPartialFor("q4_0")).toBe(false);
    expect(await m.removePartial("q8_0")).toBeGreaterThan(0);
    expect(existsSync(part)).toBe(false);
  });

  it("takes the per-part files and the assembled mix when everything goes", async () => {
    // The mix holds a hard link of every part, and a part downloaded on its own
    // sits at the package root under a name no precision folder lists. Deleting
    // only the precision folders therefore freed nothing: the bytes survived
    // through `mix\` (measured in this project: 38 GB left after "delete all").
    const m = new AudioCppModel(mixSpec(), join(root, "unused"), null, root);
    const dir = m.weightsDir();
    await materialize(dir, CANON);
    await materialize(dir, ["language_model_q8_0.gguf"]);
    await materialize(join(dir, "mix"), [
      "language_model_q4_0.gguf",
      "condition_encoder.gguf",
      "config.json",
    ]);

    expect(await m.removeWeightFiles(null)).toBe(true);
    expect(existsSync(join(dir, "mix"))).toBe(false);
    expect(existsSync(join(dir, "language_model_q8_0.gguf"))).toBe(false);
    expect(existsSync(join(dir, "language_model_q4_0.gguf"))).toBe(false);
    // The folder itself may stay; nothing that holds bytes may.
    expect(existsSync(join(dir, "transformer_q4_0.gguf"))).toBe(false);
  });

  it("keeps the other precision's files when only one is deleted", async () => {
    const m = new AudioCppModel(mixSpec(), join(root, "unused"), null, root);
    const dir = m.weightsDir();
    await materialize(dir, ["language_model_q8_0.gguf"]);
    await materialize(join(dir, "mix"), ["language_model_q4_0.gguf"]);

    await m.removeWeightFiles("q8_0");
    // A per-variant delete must not sweep the parts the mix may still need.
    expect(existsSync(join(dir, "language_model_q8_0.gguf"))).toBe(true);
    expect(existsSync(join(dir, "mix"))).toBe(true);
  });
});

