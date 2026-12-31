import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Config, setConfig } from "../src/config.js";
import { AudioCppModel, MODELS } from "../src/models/audiocpp.js";
import { HF_HOST, HF_MIRROR_HOST, weightsUrl } from "../src/models/hubSource.js";
import {
  ACEMUSIC_PRECISIONS,
  ACEMUSIC_PRECISION_IDS,
  ACEMUSIC_MODEL_ID,
  ACEMUSIC_REPO_HF,
  ACEMUSIC_REPO_MS,
  acemusicPrecisionById,
  acemusicWeightsDir,
  acemusicWeightsInfo,
  acemusicWeightHosts,
  removeAcemusicWeightPartials,
} from "../src/models/acemusicWeights.js";

describe("ACE Music weight bundles", () => {
  let dataDir: string;
  let config: Config;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "audream-acemusic-weights-"));
    process.env.AUDREAM_DATA_DIR = dataDir;
    config = new Config();
    setConfig(config);
  });

  afterEach(() => {
    delete process.env.AUDREAM_DATA_DIR;
  });

  it("publishes four precision bundles of five files each", () => {
    expect(ACEMUSIC_PRECISION_IDS).toEqual(["bf16", "q8_0", "q6_k", "q5_k_m"]);
    for (const option of ACEMUSIC_PRECISIONS) {
      expect(option.files).toHaveLength(5);
      expect(option.files.map((file) => file.component)).toEqual([
        "lm",
        "dit",
        "decoder",
        "audio-encoder",
        "transcriber",
      ]);
      expect(option.files.find((file) => file.component === "decoder")?.name).toBe(
        "ACE-Music-V1-Flash-decoder-F32.gguf",
      );
      for (const file of option.files) {
        expect(file.sha256.modelscope).toMatch(/^[0-9a-f]{64}$/);
        expect(file.sha256.hf).toMatch(/^[0-9a-f]{64}$/);
      }
    }
  });

  it("sizes each bundle as the published file set", () => {
    const totals = Object.fromEntries(
      ACEMUSIC_PRECISIONS.map((option) => [
        option.id,
        option.files.reduce((sum, file) => sum + file.bytes, 0),
      ]),
    );
    expect(totals).toEqual({
      bf16: 13_292_851_712,
      q8_0: 7_015_530_240,
      q6_k: 5_845_947_872,
      q5_k_m: 5_397_239_264,
    });
  });

  it("pairs the LM and DiT at the chosen precision and the transcriber at F32 only for BF16", () => {
    const bf16 = acemusicPrecisionById("bf16");
    expect(bf16.files.find((file) => file.component === "lm")?.name).toBe(
      "ACE-Music-V1-Flash-lm-BF16.gguf",
    );
    expect(bf16.files.find((file) => file.component === "dit")?.name).toBe(
      "ACE-Music-V1-Flash-dit-BF16.gguf",
    );
    expect(bf16.files.find((file) => file.component === "transcriber")?.name).toBe(
      "SheetSage2-F32.gguf",
    );
    expect(bf16.files.find((file) => file.component === "audio-encoder")?.name).toBe(
      "MERT-v2-FullSong-F32.gguf",
    );

    const q5 = acemusicPrecisionById("q5_k_m");
    expect(q5.files.find((file) => file.component === "lm")?.name).toBe(
      "ACE-Music-V1-Flash-lm-Q5_K_M.gguf",
    );
    expect(q5.files.find((file) => file.component === "dit")?.name).toBe(
      "ACE-Music-V1-Flash-dit-Q5_K_M.gguf",
    );
    expect(q5.files.find((file) => file.component === "transcriber")?.name).toBe(
      "SheetSage2-Q8_0.gguf",
    );
    expect(acemusicPrecisionById("unknown").id).toBe("q8_0");
  });

  it("keeps ModelScope's nested component paths and Hugging Face's flat names", () => {
    const file = acemusicPrecisionById("q8_0").files.find((f) => f.component === "lm")!;
    expect(file.msPath).toBe("lm/ACE-Music-V1-Flash-lm-Q8_0.gguf");
    expect(file.hfPath).toBe("ACE-Music-V1-Flash-lm-Q8_0.gguf");
    const transcriber = acemusicPrecisionById("q8_0").files.find(
      (f) => f.component === "transcriber",
    )!;
    expect(transcriber.msPath).toBe("transcriber/SheetSage2-Q8_0.gguf");
    expect(transcriber.hfPath).toBe("SheetSage2-Q8_0.gguf");
    const mert = acemusicPrecisionById("q8_0").files.find(
      (f) => f.component === "audio-encoder",
    )!;
    expect(mert.msPath).toBe("transcriber/MERT-v2-FullSong-Q8_0.gguf");
    const scope = acemusicWeightHosts("modelscope")[0]!;
    const origin = acemusicWeightHosts("modelscope")[1]!;
    expect(weightsUrl(scope, file.msPath)).toContain("catterda/ACE-Music-V1-Flash-GGUF");
    expect(weightsUrl(origin, file.hfPath)).toBe(
      `${HF_HOST}/Serveurperso/ACE-Music-V1-Flash-GGUF/resolve/main/ACE-Music-V1-Flash-lm-Q8_0.gguf`,
    );
  });

  it("orders the sources by the download preference, keeping the others as retries", () => {
    const scope = acemusicWeightHosts("modelscope");
    expect(scope.map((host) => host.source)).toEqual(["modelscope", "hf", "hf"]);
    expect(scope.map((host) => host.repo)).toEqual([ACEMUSIC_REPO_MS, ACEMUSIC_REPO_HF, ACEMUSIC_REPO_HF]);
    expect(scope.map((host) => host.host)).toEqual([null, HF_HOST, HF_MIRROR_HOST]);

    const hf = acemusicWeightHosts("hf");
    expect(hf.map((host) => host.host)).toEqual([HF_HOST, HF_MIRROR_HOST, null]);
    expect(hf.at(-1)?.repo).toBe(ACEMUSIC_REPO_MS);

    const mirrored = acemusicWeightHosts("hf-mirror");
    expect(mirrored.map((host) => host.host)).toEqual([HF_MIRROR_HOST, HF_HOST, null]);
  });

  it("reports the selected bundle and what is on disk", () => {
    const info = acemusicWeightsInfo();
    expect(info.selected).toBe("q8_0");
    expect(info.installed).toBe(false);
    expect(info.files).toHaveLength(5);
    expect(info.precisions.map((option) => option.id)).toEqual([...ACEMUSIC_PRECISION_IDS]);
    expect(info.dir).toBe(acemusicWeightsDir());

    config.updateSettings({ model_variants: { [ACEMUSIC_MODEL_ID]: "q5_k_m" } });
    const changed = acemusicWeightsInfo();
    expect(changed.selected).toBe("q5_k_m");
    expect(changed.files.map((file) => file.name)).toContain("ACE-Music-V1-Flash-lm-Q5_K_M.gguf");
  });

  it("removes unfinished transfers without touching completed files", async () => {
    const dir = acemusicWeightsDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SheetSage2-Q8_0.gguf.part"), "partial", "utf8");
    writeFileSync(join(dir, "SheetSage2-Q8_0.gguf"), "complete", "utf8");
    await removeAcemusicWeightPartials();
    expect(existsSync(join(dir, "SheetSage2-Q8_0.gguf.part"))).toBe(false);
    expect(existsSync(join(dir, "SheetSage2-Q8_0.gguf"))).toBe(true);
  });

  it("registers as a native music model with four precision chips", async () => {
    const spec = MODELS.find((model) => model.id === ACEMUSIC_MODEL_ID);
    expect(spec?.native_engine).toBe("acemusic");
    // The spec is sorted smallest-to-largest by the catalog reader; the row
    // reorders its own variant states so Q8_0 is the default pick.
    expect(spec?.variants.map((variant) => variant.id)).toEqual([
      "q5_k_m",
      "q6_k",
      "q8_0",
      "bf16",
    ]);
    const model = new AudioCppModel(spec!, join(dataDir, "models"));
    const info = await model.status();
    expect(info.native_only).toBe(true);
    expect(info.download_only).toBeFalsy();
    expect(info.engines?.[0]?.id).toBe("acemusic");
    expect(info.installed_deps).toBe(true);
    expect(info.status).toBe("not_installed");
    expect(info.variants?.map((variant) => variant.id)).toEqual([
      "q8_0",
      "q6_k",
      "q5_k_m",
      "bf16",
    ]);
    expect(info.variants?.every((variant) => variant.on_disk === false)).toBe(true);
  });
});
