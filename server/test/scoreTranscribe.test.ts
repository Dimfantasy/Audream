/**
 * Where the score model is looked for, and what happens when it is not there.
 *
 * The transcription itself needs a 2.5 GB model and a GPU, so the route is
 * exercised by hand; what is worth pinning down here is the path the service
 * expects (it has to be the plugin store's folder, or a downloaded model is
 * never found) and the refusal, which must name the download rather than fail
 * somewhere inside a child process.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  TRANSCRIBER_FILE,
  TRANSCRIBER_FOLDER,
  transcriberPath,
} from "../src/audio/scoreTranscribe.js";
import { buildApp } from "../src/app.js";
import { Config } from "../src/config.js";

describe("transcriberPath", () => {
  it("is the plugin store's own folder, so a downloaded model is the one used", () => {
    const models = join("D:", "audream", "data", "models");
    expect(TRANSCRIBER_FOLDER).toBe("audiocpp/SheetSage2-GGUF");
    expect(TRANSCRIBER_FILE).toBe("sheetsage2-orig.gguf");
    expect(transcriberPath(models)).toBe(
      join(models, "audiocpp", "SheetSage2-GGUF", "sheetsage2-orig.gguf"),
    );
  });
});

describe("submitting a transcription", () => {
  let app: ReturnType<typeof buildApp>;
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "audream-score-route-"));
    app = buildApp(new Config(dataDir), { serveUi: false });
    app.ready();
  });

  afterEach(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("names the missing download instead of failing inside the engine", () => {
    const sound = app.audream.importSound([new Float32Array(1600)], 16000, {
      name: "Hum",
      source: "recording",
      category: "music",
    });
    expect(() => app.audream.submitScoreTranscription(sound.id)).toThrow(/not installed/);
  });

  it("404s through the route for a sound that does not exist", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/sounds/nope/score",
      headers: { "x-audream": "1" },
    });
    expect(res.statusCode).toBe(404);
  });
});
