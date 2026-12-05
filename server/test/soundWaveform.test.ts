/**
 * The cached detail waveform: measured once, kept, and removed with the take.
 *
 * The point of the cache is that the second open costs nothing, so the test
 * deletes the audio after the first read: an answer that still comes back is
 * an answer that came from the cache, not from the file. Then it checks the
 * cache does not outlive the take.
 */

import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { Config } from "../src/config.js";
import type { Sound } from "../src/schemas.js";

interface Waveform {
  peaks: number[];
  duration_s: number;
}

describe("cached waveform", () => {
  let app: ReturnType<typeof buildApp>;
  let config: Config;
  let dataDir: string;
  let sound: Sound;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "audream-waveform-"));
    config = new Config(dataDir);
    app = buildApp(config, { serveUi: false });
    await app.ready();
    // Half a second of a quiet ramp: enough samples for 2048 buckets to differ.
    const samples = new Float32Array(24000);
    for (let i = 0; i < samples.length; i++) samples[i] = (i / samples.length) * 0.5;
    sound = app.audream.importSound([samples], 48000, { name: "Ramp", source: "recording" });
  });

  afterEach(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const waveform = () => app.inject({ method: "GET", url: `/api/sounds/${sound.id}/waveform` });

  const cachePath = () => join(config.paths.cache, "waveforms", `${sound.id}.json`);

  it("answers with the picture at drawing resolution", async () => {
    const res = await waveform();
    expect(res.statusCode).toBe(200);
    const body = res.json<Waveform>();
    expect(body.peaks).toHaveLength(2048);
    expect(body.duration_s).toBeCloseTo(0.5, 2);
    // Normalised to [0,1], and the ramp really is a ramp: the last bucket is
    // louder than the first.
    expect(Math.max(...body.peaks)).toBeLessThanOrEqual(1);
    expect(body.peaks.at(-1)!).toBeGreaterThan(body.peaks[0]!);
  });

  it("answers from the cache when the audio is no longer there to read", async () => {
    expect((await waveform()).statusCode).toBe(200);
    await rm(join(config.paths.sounds, `${sound.id}.wav`), { force: true });
    const again = await waveform();
    expect(again.statusCode).toBe(200);
    expect(again.json<Waveform>().peaks).toHaveLength(2048);
  });

  it("takes the cache with the take when it is deleted", async () => {
    expect((await waveform()).statusCode).toBe(200);
    await expect(access(cachePath())).resolves.toBeUndefined();
    const del = await app.inject({
      method: "DELETE",
      url: `/api/sounds/${sound.id}`,
      headers: { "x-audream": "1" },
    });
    expect(del.statusCode).toBe(204);
    await expect(access(cachePath())).rejects.toThrow();
  });

  it("is a 404 for a take that does not exist", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sounds/nope/waveform" });
    expect(res.statusCode).toBe(404);
  });
});
