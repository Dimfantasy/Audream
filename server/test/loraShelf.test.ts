/**
 * The LoRA shelf as the engine sees it.
 *
 * Two things here are easy to get wrong and expensive to debug later: the
 * shelf's unit is a *folder* (the engine scans `--adapters` once and names an
 * adapter by its folder), and a publisher who ships the AR and NAR halves as
 * two files would silently mount only the first one. The import test builds
 * exactly that shape and checks that both halves arrive as separate entries.
 */

import { statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Config, mountList, setConfig } from "../src/config.js";
import {
  LORA_CATALOG,
  LORA_LINKS,
  aceLoraSelection,
  importLoras,
  inspectHalf,
  installedLoras,
  loraRequestEntries,
  probeAdapter,
} from "../src/models/lora.js";

let dataDir: string;
let config: Config;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "audream-lora-"));
  config = new Config(dataDir);
  setConfig(config);
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

/** The smallest file whose header says what the engine reads: which keys it has. */
function safetensors(keys: string[]): Buffer {
  const header = JSON.stringify(
    Object.fromEntries(keys.map((key) => [key, { dtype: "F16", shape: [1], data_offsets: [0, 2] }])),
  );
  const head = Buffer.alloc(8);
  head.writeBigUInt64LE(BigInt(Buffer.byteLength(header)));
  return Buffer.concat([head, Buffer.from(header, "utf8"), Buffer.alloc(2)]);
}

const AR_KEYS = [
  "layers.0.self_attn.q_proj.lora_A.weight",
  "layers.0.self_attn.q_proj.lora_B.weight",
];
const NAR_KEYS = [
  "layers.0.nar_self_attn.q_proj.lora_A.weight",
  "layers.0.nar_self_attn.q_proj.lora_B.weight",
];

async function put(path: string, body: Buffer | string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, body);
}

describe("the catalogue", () => {
  it("has one row per id, split between the two engines", () => {
    const ids = LORA_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(LORA_CATALOG.filter((entry) => entry.family === "yue2").length).toBeGreaterThanOrEqual(10);
    // ACE-Step's shelf is real now: one adapter per render, merged as the
    // decoder loads, so its rows are files the loader wants by name.
    const ace = LORA_CATALOG.filter((entry) => entry.family === "ace");
    expect(ace.length).toBeGreaterThanOrEqual(3);
    for (const entry of ace) expect(entry.file.name).toBe("adapter_model.safetensors");
    for (const link of LORA_LINKS) expect(link.url).toMatch(/^https:\/\//);
  });

  it("offers the mirror before the origin, with a size and a hash", () => {
    for (const entry of LORA_CATALOG) {
      expect(entry.file.mirror).toMatch(/^https:\/\/hf-mirror\.com\//);
      expect(entry.file.direct).toMatch(/^https:\/\/huggingface\.co\//);
      expect(entry.file.bytes).toBeGreaterThan(1_000_000);
      expect(entry.file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.note.length).toBeGreaterThan(10);
      if (entry.family === "yue2") {
        // Every YuE2 adapter this build offers is non-commercial.
        expect(entry.commercial).toBe("no");
      }
    }
  });

  it("keeps a split adapter as two rows instead of half of one", () => {
    const ar = LORA_CATALOG.find((entry) => entry.id === "yue2-epic-trailer-ar");
    const nar = LORA_CATALOG.find((entry) => entry.id === "yue2-epic-trailer-nar");
    expect(ar?.half).toBe("ar");
    expect(nar?.half).toBe("nar");
    expect(ar?.file.direct).not.toBe(nar?.file.direct);
  });
});

describe("reading a header", () => {
  it("says which half a file changes", async () => {
    const dir = join(dataDir, "probe");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "ar.safetensors"), safetensors(AR_KEYS));
    await writeFile(join(dir, "nar.safetensors"), safetensors(NAR_KEYS));
    await writeFile(join(dir, "both.safetensors"), safetensors([...AR_KEYS, ...NAR_KEYS]));
    expect(inspectHalf(join(dir, "ar.safetensors"))).toBe("ar");
    expect(inspectHalf(join(dir, "nar.safetensors"))).toBe("nar");
    expect(inspectHalf(join(dir, "both.safetensors"))).toBe("both");
  });

  it("recognises a file the engine cannot merge", async () => {
    // stevensu's instrumental-kto LoRA names its tensors `.lora_a` / `.lora_b`;
    // this engine's key parser only knows the capital forms, so it skips the
    // whole adapter. The shelf has to say so before anyone mounts it.
    const dir = join(dataDir, "probe");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "lower.safetensors"),
      safetensors(["model.layers.0.mlp.down_proj.lora_a", "model.layers.0.mlp.down_proj.lora_b"]),
    );
    expect(probeAdapter(join(dir, "lower.safetensors")).loadable).toBe(false);
    expect(probeAdapter(join(dir, "lower.safetensors")).half).toBe("ar");
    await writeFile(join(dir, "upper.safetensors"), safetensors(AR_KEYS));
    expect(probeAdapter(join(dir, "upper.safetensors")).loadable).toBe(true);
  });
});

describe("what is on disk", () => {
  it("reads YuE2 Studio's own note, so a copied folder keeps its name", async () => {
    const dir = join(dataDir, "lora", "yue2", "yue2-chanson-francaise");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "chnsn.safetensors"), safetensors([...AR_KEYS, ...NAR_KEYS]));
    await writeFile(
      join(dir, "adapter.json"),
      JSON.stringify({
        name: { en: "Chanson Française", zh: "法国香颂" },
        description: { zh: "法国香颂：富有表现力的嗓音。" },
        author: "becausereasons",
        page: "https://huggingface.co/becausereasons/yue2-chnsn-chanson-francaise",
        slots: ["ar", "nar"],
      }),
      "utf8",
    );

    const [lora] = installedLoras("yue2");
    expect(lora?.id).toBe("yue2-chanson-francaise");
    expect(lora?.name).toBe("法国香颂");
    expect(lora?.author).toBe("becausereasons");
    expect(lora?.half).toBe("both");
  });

  it("skips a folder with no weights in it", async () => {
    await mkdir(join(dataDir, "lora", "yue2", "empty"), { recursive: true });
    expect(installedLoras("yue2")).toHaveLength(0);
  });
});

describe("what a render asks for", () => {
  beforeEach(async () => {
    for (const id of ["a", "b", "c", "d", "e"]) {
      const dir = join(dataDir, "lora", "yue2", id);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "model.safetensors"), safetensors(AR_KEYS));
    }
  });

  it("stacks several, each at its own strength", () => {
    expect(
      loraRequestEntries("yue2", [
        { id: "a", scale: 0.5 },
        { id: "b", scale: 1 },
      ]),
    ).toEqual([
      { name: "a", scale: 0.5 },
      { name: "b", scale: 1 },
    ]);
  });

  it("drops a mount at zero, one whose folder is gone, and anything past the cap", () => {
    const entries = loraRequestEntries("yue2", [
      { id: "a", scale: 0 },
      { id: "gone", scale: 1 },
      { id: "b", scale: 9 },
      { id: "c", scale: 1 },
      { id: "d", scale: 1 },
      { id: "e", scale: 1 },
    ]);
    expect(entries.map((entry) => entry.name)).toEqual(["b", "c", "d", "e"]);
    // A strength above the slider's range is clamped, not passed through.
    expect(entries[0]?.scale).toBe(4);
  });

  it("asks for nothing when nothing is mounted", () => {
    expect(loraRequestEntries("yue2", [])).toEqual([]);
    expect(loraRequestEntries("yue2", null)).toEqual([]);
  });
});

describe("what an ACE-Step render asks for", () => {
  it("hands the loader one folder and one strength", async () => {
    await mkdir(join(dataDir, "lora", "ace", "mood"), { recursive: true });
    await writeFile(join(dataDir, "lora", "ace", "mood", "adapter_model.safetensors"), safetensors(AR_KEYS));

    expect(aceLoraSelection([{ id: "mood", scale: 0.6 }])).toEqual({
      path: join(dataDir, "lora", "ace", "mood"),
      scale: 0.6,
    });
    // One adapter per session: the first mount that exists wins.
    expect(aceLoraSelection([{ id: "gone", scale: 1 }, { id: "mood", scale: 1 }])?.path).toBe(
      join(dataDir, "lora", "ace", "mood"),
    );
    expect(aceLoraSelection([{ id: "mood", scale: 0 }])).toBeNull();
    expect(aceLoraSelection([])).toBeNull();
  });
});

describe("importing another studio's folder", () => {
  it("arrives with one entry per file, and says which half each is", async () => {
    const studio = join(dataDir, "studio");
    await mkdir(join(studio, "single"), { recursive: true });
    await writeFile(join(studio, "single", "one.safetensors"), safetensors([...AR_KEYS, ...NAR_KEYS]));
    await writeFile(
      join(studio, "single", "adapter.json"),
      JSON.stringify({ name: { zh: "单人" }, slots: ["ar", "nar"] }),
      "utf8",
    );
    await mkdir(join(studio, "split"), { recursive: true });
    await writeFile(join(studio, "split", "epic-ar.safetensors"), safetensors(AR_KEYS));
    await writeFile(join(studio, "split", "epic-nar.safetensors"), safetensors(NAR_KEYS));
    await writeFile(
      join(studio, "split", "adapter.json"),
      JSON.stringify({ name: { zh: "史诗预告片" }, slots: ["ar", "nar"], author: "monsterovich" }),
      "utf8",
    );

    const result = await importLoras(studio);
    expect(result.imported.sort()).toEqual(["single", "split-ar", "split-nar"]);
    expect(result.skipped).toEqual([]);

    const shelf = installedLoras("yue2");
    const names = Object.fromEntries(shelf.map((lora) => [lora.id, lora.name]));
    expect(names.single).toBe("单人");
    expect(names["split-ar"]).toBe("史诗预告片 · 作曲");
    expect(names["split-nar"]).toBe("史诗预告片 · 音色");
    expect(shelf.find((lora) => lora.id === "split-nar")?.half).toBe("nar");

    // The marker is what makes the name survive a restart, so it must be a
    // file rather than something derived at read time.
    const marker = JSON.parse(
      await readFile(join(dataDir, "lora", "yue2", "split-nar", "lora.json"), "utf8"),
    ) as { name: string; half: string; author: string };
    expect(marker.name).toBe("史诗预告片 · 音色");
    expect(marker.half).toBe("nar");
    expect(marker.author).toBe("monsterovich");
  });

  it("does not copy the same adapter twice", async () => {
    const studio = join(dataDir, "studio");
    await mkdir(join(studio, "one"), { recursive: true });
    await writeFile(join(studio, "one", "one.safetensors"), safetensors(AR_KEYS));

    await importLoras(studio);
    const again = await importLoras(studio);
    expect(again.imported).toEqual([]);
    expect(again.skipped).toEqual(["one"]);
  });

  it("leaves behind a file the engine cannot merge", async () => {
    // Copying it would add a row that can never render; the import says so
    // instead of silently landing 66 MB of dead weight.
    const studio = join(dataDir, "studio");
    await mkdir(join(studio, "kto"), { recursive: true });
    await writeFile(
      join(studio, "kto", "adapter.safetensors"),
      safetensors(["model.layers.0.mlp.down_proj.lora_a", "model.layers.0.mlp.down_proj.lora_b"]),
    );
    await mkdir(join(studio, "good"), { recursive: true });
    await writeFile(join(studio, "good", "good.safetensors"), safetensors(AR_KEYS));

    const result = await importLoras(studio);
    expect(result.imported).toEqual(["good"]);
    expect(result.blocked).toEqual(["kto"]);
    expect(installedLoras("yue2").map((lora) => lora.id)).toEqual(["good"]);
  });

  it("refuses a folder with nothing to import", async () => {
    const empty = join(dataDir, "empty-studio");
    await mkdir(empty, { recursive: true });
    await expect(importLoras(empty)).rejects.toThrow(/没有适配器/);
    await expect(importLoras(join(dataDir, "nope"))).rejects.toThrow(/没有这个文件夹/);
  });
});

describe("importing an ACE-Step folder", () => {
  it("takes a repo layout, a nested epoch folder and a loose file", async () => {
    const from = join(dataDir, "ace-repo");
    await mkdir(join(from, "flat", "lora_ep100"), { recursive: true });
    await writeFile(
      join(from, "flat", "lora_ep100", "adapter_model.safetensors"),
      safetensors(AR_KEYS),
    );
    await writeFile(join(from, "flat", "lora_ep100", "adapter_config.json"), "{}", "utf8");
    await mkdir(join(from, "plain"), { recursive: true });
    await writeFile(join(from, "plain", "weights.safetensors"), safetensors(AR_KEYS));
    await writeFile(join(from, "loose.safetensors"), safetensors(AR_KEYS));

    const result = await importLoras(from, {}, "ace");
    expect(result.imported.sort()).toEqual(["flat", "loose", "plain"]);

    // The loader wants this name inside the folder; the source name does not
    // matter, and the config comes along when the publisher shipped one.
    const flat = join(dataDir, "lora", "ace", "flat");
    expect(statSync(join(flat, "adapter_model.safetensors")).size).toBeGreaterThan(0);
    expect(statSync(join(flat, "adapter_config.json")).size).toBe(2);
    expect(
      statSync(join(dataDir, "lora", "ace", "plain", "adapter_model.safetensors")).size,
    ).toBeGreaterThan(0);

    expect(installedLoras("ace").map((lora) => lora.id).sort()).toEqual(["flat", "loose", "plain"]);
    // Re-importing the same folder copies nothing again.
    const again = await importLoras(from, {}, "ace");
    expect(again.imported).toEqual([]);
    expect(again.skipped.sort()).toEqual(["flat", "loose", "plain"]);
  });

  it("refuses a folder with no adapter in it", async () => {
    const empty = join(dataDir, "ace-empty");
    await mkdir(empty, { recursive: true });
    await expect(importLoras(empty, {}, "ace")).rejects.toThrow(/没有 ACE-Step 适配器/);
  });
});

describe("the mount list as settings store it", () => {
  it("normalises whatever a form sends", () => {
    expect(mountList(null)).toEqual([]);
    expect(
      mountList([
        { id: "a", scale: 0.5 },
        { id: "a", scale: 2 },
        { id: "", scale: 1 },
        { scale: 1 },
        { id: "b", scale: "x" },
        { id: "c", scale: -3 },
      ]),
    ).toEqual([
      { id: "a", scale: 0.5 },
      { id: "b", scale: 1 },
      { id: "c", scale: 0 },
    ]);
    expect(mountList(Array.from({ length: 9 }, (_, i) => ({ id: `l${i}`, scale: 1 })))).toHaveLength(4);
  });

  it("carries a pre-list single selection over", async () => {
    // 0.6.4 and earlier: one id plus one scale.
    await writeFile(
      config.paths.settingsFile,
      JSON.stringify({ lora_yue2: "yue2-chanson-francaise", lora_yue2_scale: 0.7 }),
      "utf8",
    );
    const reloaded = new Config(dataDir);
    expect(reloaded.settings.lora_yue2).toEqual([{ id: "yue2-chanson-francaise", scale: 0.7 }]);
    expect(reloaded.settings.toJSON()).not.toHaveProperty("lora_yue2_scale");
  });
});
