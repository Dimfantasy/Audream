/**
 * Per-component precision (`models/mix.ts`).
 *
 * The unit of a package model is the part, not the whole-package precision, so
 * "downloaded" means every part has bytes — which is what lets a model fetched
 * one 9 GB component at a time be runnable at all. These cases pin the two
 * halves of that: what counts as available, and which pick a complete choice
 * falls back to when the saved one is not on disk.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  allAvailable,
  cleanChoice,
  fillMissing,
  isComplete,
  parseMix,
  planMix,
  resolveComponent,
  resolvedChoice,
  type MixSpec,
  type MixSources,
} from "../src/models/mix.js";

/** The five parts of MiniMax Music 3: three with choices, two fixed. */
const SPEC: MixSpec = parseMix({
  dir: "mix",
  quants_dir: "mix/quants",
  components: [
    {
      key: "lm",
      label: "Language model",
      base: "language_model_q4_0.gguf",
      options: [
        { id: "q4_0", label: "Q4_0", file: "language_model_q4_0.gguf", size_bytes: 6_006_866_496 },
        { id: "q8_0", label: "Q8_0", file: "language_model_q8_0.gguf", size_bytes: 9_889_350_208 },
        { id: "bf16", label: "BF16", file: "language_model_bf16.gguf", size_bytes: 17_169_013_056 },
      ],
    },
    {
      key: "dit",
      label: "Flow transformer",
      base: "transformer_q4_0.gguf",
      options: [
        { id: "q4_0", label: "Q4_0", file: "transformer_q4_0.gguf", size_bytes: 1_396_392_768 },
        { id: "q8_0", label: "Q8_0", file: "transformer_q8_0.gguf", size_bytes: 2_606_842_688 },
        { id: "bf16", label: "BF16", file: "transformer_bf16.gguf", size_bytes: 9_727_687_200 },
      ],
    },
    {
      key: "depth",
      label: "Rhythm decoder",
      base: "rvq_depth_decoder_q8_0.gguf",
      options: [
        { id: "q8_0", label: "Q8_0", file: "rvq_depth_decoder_q8_0.gguf", size_bytes: 714_028_960 },
        { id: "bf16", label: "BF16", file: "rvq_depth_decoder_bf16.gguf", size_bytes: 1_292_062_336 },
      ],
    },
    {
      key: "cond",
      label: "Condition encoder",
      base: "condition_encoder.gguf",
      options: [{ id: "f32", label: "F32", file: "condition_encoder.gguf", size_bytes: 100_678_368 }],
    },
    {
      key: "vocoder",
      label: "Vocoder",
      base: "vocoder.gguf",
      options: [{ id: "f32", label: "F32", file: "vocoder.gguf", size_bytes: 216_705_376 }],
    },
  ],
})!;

const PACKAGE_ROOT_FILES = [
  "language_model_q8_0.gguf",
  "language_model_bf16.gguf",
  "transformer_q8_0.gguf",
  "transformer_bf16.gguf",
  "rvq_depth_decoder_q8_0.gguf",
  "rvq_depth_decoder_bf16.gguf",
  "condition_encoder.gguf",
  "vocoder.gguf",
];

describe("mix sources", () => {
  let dir: string;

  const sources = (tierDirs = new Map<string, string>()): MixSources => ({
    packageDir: dir,
    quantsDir: join(dir, "mix", "quants"),
    tierDirs,
  });

  const touch = async (name: string, bytes = 4) => {
    const path = join(dir, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, "x".repeat(bytes));
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "audream-mix-"));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("is not available until every part has bytes", async () => {
    await touch("language_model_bf16.gguf");
    await touch("transformer_bf16.gguf");
    // Only three of five parts.
    expect(await allAvailable(SPEC, sources())).toBe(false);
    expect(await resolvedChoice(SPEC, sources(), {})).toBeNull();

    const planned = await planMix(SPEC, sources(), { lm: "bf16", dit: "bf16" });
    expect("missing" in planned).toBe(true);
  });

  it("is available when every part has some precision, with no whole tier complete", async () => {
    for (const name of PACKAGE_ROOT_FILES) await touch(name);

    expect(await allAvailable(SPEC, sources())).toBe(true);

    const choice = await resolvedChoice(SPEC, sources(), {});
    expect(choice).not.toBeNull();
    // Nothing saved: the largest readable option per part, as `inUseVariant`
    // breaks ties.
    expect(choice).toMatchObject({ lm: "bf16", dit: "bf16", depth: "bf16", cond: "f32", vocoder: "f32" });
    expect(isComplete(SPEC, choice!)).toBe(true);
  });

  it("keeps a saved pick that is on disk and falls back when it is not", async () => {
    const kept = await resolvedChoice(SPEC, sources(), { lm: "q8_0", dit: "q8_0", depth: "q8_0" });
    expect(kept).toMatchObject({ lm: "q8_0", dit: "q8_0", depth: "q8_0" });

    // q4_0 was never downloaded: a complete choice still has to come out of it,
    // or the model reads as unusable because of one missing option. The
    // fallback is the largest readable one, the same tie-break the runtime uses.
    const repaired = await resolvedChoice(SPEC, sources(), { lm: "q4_0", dit: "q4_0", depth: "q4_0" });
    expect(repaired).toMatchObject({ lm: "bf16", dit: "bf16", depth: "bf16" });
  });

  it("reads a component from an installed whole precision when it has no file of its own", async () => {
    const bare = await mkdtemp(join(tmpdir(), "audream-mix-bare-"));
    try {
      const tier = join(bare, "q8_0");
      await mkdir(tier, { recursive: true });
      await writeFile(join(tier, "language_model_q4_0.gguf"), "q8-bytes");
      await writeFile(join(tier, "transformer_q4_0.gguf"), "q8-bytes");
      const fromTier: MixSources = {
        packageDir: bare,
        quantsDir: join(bare, "mix", "quants"),
        tierDirs: new Map([["q8_0", tier]]),
      };

      const found = await resolveComponent(fromTier, SPEC.components[0]!, "q8_0");
      expect(found).toBe(join(tier, "language_model_q4_0.gguf"));

      // The tier file is named for the loader, not for the precision: only the
      // installed tier's own id may claim it.
      const wrong = await resolveComponent(fromTier, SPEC.components[0]!, "q4_0");
      expect(wrong).toBeNull();
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
  });

  it("fills only the parts a caller left out, keeping one it named", async () => {
    // A preset writes lm/dit/depth; the two single-option parts have to come
    // from what is on disk, or the saved choice is incomplete and the mix
    // silently falls back to a whole precision.
    const partial = await fillMissing(SPEC, sources(), { lm: "q8_0", dit: "q8_0", depth: "q8_0" });
    expect(partial).toEqual({ lm: "q8_0", dit: "q8_0", depth: "q8_0", cond: "f32", vocoder: "f32" });
    expect(isComplete(SPEC, partial)).toBe(true);

    // Named but not downloaded yet: kept as named, so the row can offer it.
    const requested = await fillMissing(SPEC, sources(), { lm: "q4_0" });
    expect(requested.lm).toBe("q4_0");
    expect(requested.cond).toBe("f32");
  });

  it("drops unknown components and options instead of throwing", () => {
    expect(cleanChoice(SPEC, { lm: "q8_0", dit: "f99", nope: "q8_0" })).toEqual({ lm: "q8_0" });
    expect(isComplete(SPEC, { lm: "q8_0" })).toBe(false);
  });

  it("reports null for an entry without a mix block", () => {
    expect(parseMix(undefined)).toBeNull();
    expect(parseMix({ components: [] })).toBeNull();
  });
});
