/**
 * Audio → ABC score, through audio.cpp's `sheetsage2` family (task `midi`).
 *
 * Why audio.cpp and not the yue2.cpp engine: yue-server has a `/transcribe`
 * route, but it wants a `SheetSage2-F32.gguf` carrying its own
 * `sheetsage2.config_json`, and the only conversion published
 * (`audio-cpp/SheetSage2-GGUF`, the one whose repo says "uses the audio.cpp
 * SheetSage2 runtime") is that runtime's format. Handing it to yue-server gets
 * `[SheetSage] FATAL: malformed config json` and the engine process exits.
 * audio.cpp reads it as its `sheetsage2` family and writes the score as an ABC
 * artifact, which is exactly what the score panel wants.
 *
 * The weights are a plugin, not a model: SheetSage2 makes no audio, so an entry
 * in the model list would offer it in the composer's picker, where picking it
 * could only fail. 设置 → 插件 carries the download instead.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ModelError } from "../errors.js";
import { backend, runChild, type ProgressFn } from "../models/audiocpp.js";
import { findBinary } from "../models/audiocppBinary.js";

/** Where the plugin store puts the weights, relative to `<models>/`. */
export const TRANSCRIBER_FOLDER = "audiocpp/SheetSage2-GGUF";
export const TRANSCRIBER_FILE = "sheetsage2-orig.gguf";

export function transcriberPath(modelsDir: string): string {
  return join(modelsDir, ...TRANSCRIBER_FOLDER.split("/"), TRANSCRIBER_FILE);
}

/**
 * Run one transcription. `--out` names the ABC artifact; everything else the
 * engine writes (`events`, timing) goes to the temp folder and is dropped.
 */
export async function transcribeScore(
  wavPath: string,
  options: { model: string; progress?: ProgressFn },
): Promise<string> {
  const binary = await findBinary();
  if (binary === null) {
    throw new ModelError("audio.cpp is not installed, so there is no engine to transcribe with.");
  }
  const tmp = await mkdtemp(join(tmpdir(), "audream-score-"));
  try {
    const out = join(tmp, "score.abc");
    const cmd = [
      binary,
      "--task",
      "midi",
      "--family",
      "sheetsage2",
      "--model",
      options.model,
      "--backend",
      backend(),
      "--audio",
      wavPath,
      "--out",
      out,
      "--log",
      "--metrics",
    ];
    options.progress?.(0.05, "Reading the recording");
    const tail = await runChild(cmd, options.progress);
    let abc: string;
    try {
      abc = await readFile(out, "utf8");
    } catch {
      throw new ModelError(`audio.cpp finished but wrote no score.\n\n${tail}`);
    }
    if (!abc.trim()) {
      throw new ModelError("The transcription came back empty — no notes were recognised.");
    }
    return abc;
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
