import { describe, expect, it } from "vitest";

import {
  DEFAULT_BACKBONE_ID,
  NATIVE_BACKBONES,
  backboneById,
  nativePackageFiles,
} from "../src/models/yue2Native.js";

/**
 * The three quants are the same model at different precisions, so a download is
 * always "one backbone + the one VAE" — never two backbones, and never a
 * backbone without the VAE. A 7 GB card cannot hold the BF16 one, which is why
 * the choice exists at all.
 *
 * Q5_K_M is deliberately not offered any more: 320 MB smaller than Q6_K and
 * the worst quality of the set, so there was no card it was the right answer
 * for. A saved setting that still names it has to keep working — it falls back
 * to the recommended quant rather than reporting the engine as missing.
 */
describe("native package quants", () => {
  it("offers three backbones with distinct files", () => {
    const files = NATIVE_BACKBONES.map((b) => b.file);
    expect(new Set(files).size).toBe(files.length);
    expect(NATIVE_BACKBONES.map((b) => b.id)).toEqual(["bf16", "q8_0", "q6_k"]);
  });

  it("resolves an unknown, missing or retired id to the recommended quant", () => {
    // Retired in round 116, still in some saved settings.
    expect(backboneById("q5_k_m").id).toBe(DEFAULT_BACKBONE_ID);
    expect(backboneById(null).id).toBe(DEFAULT_BACKBONE_ID);
    expect(backboneById("nonsense").id).toBe(DEFAULT_BACKBONE_ID);
  });

  it("downloads the chosen backbone plus the VAE, and nothing else", () => {
    const q6 = nativePackageFiles("q6_k").map((f) => f.name);
    expect(q6).toEqual(["YuE2-3B-Q6_K.gguf", "YuE2-Vae-F32.gguf"]);
    const bf16 = nativePackageFiles("bf16").map((f) => f.name);
    expect(bf16).toEqual(["YuE2-3B-BF16.gguf", "YuE2-Vae-F32.gguf"]);
  });

  it("is much cheaper than BF16 at Q6_K, which is the point", () => {
    const bytesOf = (id: string) =>
      nativePackageFiles(id).reduce((sum, file) => sum + file.bytes, 0);
    expect(bytesOf("q6_k")).toBeLessThan(bytesOf("bf16") / 2);
  });
});
