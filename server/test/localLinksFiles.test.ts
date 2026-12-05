/**
 * Recognising a models folder that is not Audream's own.
 *
 * The case worth a test is the one that produced a blank dialog: another app's
 * models root, where each model is one GGUF directly in the folder under its
 * own name — `breeze-tts-2-bf16.gguf`, not
 * `Breeze-TTS-2-GGUF/breeze-tts-2-q8_0.gguf`. The name says which model it is,
 * the precision says nothing, and connecting it has to hand the engine that
 * exact file.
 *
 * `localLinks.test.ts` covers the folder-vs-folder relation; this is the
 * file-matching half.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AudioCppModel, catalogById } from "../src/models/audiocpp.js";
import { probeLocalDir } from "../src/models/localLinks.js";

describe("connecting a folder of loose GGUFs", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "audream-links-files-"));
    // A bf16 build from another tool, a soundfont that is not a model, and a
    // text file that should be ignored.
    await writeFile(join(dir, "breeze-tts-2-bf16.gguf"), Buffer.alloc(64, 1));
    await writeFile(join(dir, "index-tts2_5-f16.gguf"), Buffer.alloc(64, 2));
    await writeFile(join(dir, "SGM-V2.01.sf2"), Buffer.alloc(64, 3));
    await writeFile(join(dir, "notes.txt"), "not weights");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("recognises a weight file by its name, whatever precision it is", async () => {
    const probe = await probeLocalDir(dir);
    const ids = probe.candidates.map((c) => c.model_id).sort();
    expect(ids).toEqual(["audiocpp-breeze-tts-2", "audiocpp-index-tts2-5"]);
    const breeze = probe.candidates.find((c) => c.model_id === "audiocpp-breeze-tts-2")!;
    expect(breeze.kind).toBe("file");
    expect(breeze.dir).toBe(join(dir, "breeze-tts-2-bf16.gguf"));
    expect(breeze.complete).toBe(true);
    expect(probe.note).toBeNull();
  });

  it("runs that model from the file it was pointed at", async () => {
    const spec = catalogById().get("audiocpp-breeze-tts-2")!;
    const file = join(dir, "breeze-tts-2-bf16.gguf");
    const model = new AudioCppModel(spec, dir, null, dir, null, "modelscope", file);
    expect(await model.weightsFile()).toBe(file);
    expect(await model.isDownloaded()).toBe(true);
  });

  it("still says so when nothing in the folder is a model", async () => {
    const empty = await mkdtemp(join(tmpdir(), "audream-links-empty-"));
    try {
      await writeFile(join(empty, "readme.txt"), "nothing here");
      const probe = await probeLocalDir(empty);
      expect(probe.candidates).toHaveLength(0);
      expect(probe.note).toContain("没认出");
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});
