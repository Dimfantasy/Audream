/**
 * `GET /files/{name}?sample_rate=` — the download's own rate choice.
 *
 * The old Library export could hand a whole batch out at another rate; the
 * single-sound download now carries that choice instead. What has to hold is
 * the same as before: a take's own rate must come back byte for byte (asking
 * for what you already have cannot change a sample), any other listed rate is a
 * real resample of the same music at the same length, and material already near
 * full scale must not clip from the interpolation overshoot.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { WaveFile } from "wavefile";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { Config } from "../src/config.js";
import { decodeWav } from "../src/audio/dsp.js";

let app: FastifyInstance;
let dataDir: string;
const NAME = "take.wav";

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "audream-delivery-rate-"));
  app = buildApp(new Config(dataDir), { serveUi: false });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

function tone(seconds = 0.25, rate = 48000, amp = 8000): Buffer {
  const wav = new WaveFile();
  const samples = Array.from({ length: Math.round(seconds * rate) }, (_, i) =>
    Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * amp),
  );
  wav.fromScratch(1, rate, "16", samples);
  return Buffer.from(wav.toBuffer());
}

/** A square that never leaves full scale — the worst case for filter ringing. */
function square(seconds = 0.25, rate = 48000): Buffer {
  const wav = new WaveFile();
  const samples = Array.from({ length: Math.round(seconds * rate) }, (_, i) =>
    i % 2 === 0 ? 32767 : -32768,
  );
  wav.fromScratch(1, rate, "16", samples);
  return Buffer.from(wav.toBuffer());
}

async function store(bytes: Buffer): Promise<void> {
  await writeFile(join(app.audream.config.paths.sounds, NAME), bytes);
}

const get = (query = "") =>
  app.inject({ method: "GET", url: `/files/${NAME}${query}` });

describe("GET /files sample_rate", () => {
  it("hands back the stored file untouched for its own rate", async () => {
    const bytes = tone(0.25, 48000);
    await store(bytes);
    const plain = await get();
    const own = await get("?sample_rate=48000&name=Song");
    expect(own.statusCode).toBe(200);
    expect(own.headers["content-type"]).toBe("audio/wav");
    expect(own.rawPayload.equals(plain.rawPayload)).toBe(true);
    // Its own rate is not a delivery choice, so the name gains no suffix.
    expect(own.headers["content-disposition"]).toContain('filename="Song.wav"');
  });

  it("resamples to a listed rate, keeping the length", async () => {
    await store(tone(0.25, 48000));
    const r = await get("?sample_rate=96000");
    expect(r.statusCode).toBe(200);
    const wav = decodeWav(r.rawPayload);
    expect(wav.sampleRate).toBe(96000);
    // Same music, same duration — a wider container, not a longer take.
    expect(wav.audio[0]!.length / wav.sampleRate).toBeCloseTo(0.25, 2);
    expect(Number(r.headers["content-length"])).toBe(r.rawPayload.length);
  });

  it("resamples from a rate that is not one of the offered targets", async () => {
    await store(tone(0.25, 8000));
    const r = await get("?sample_rate=44100");
    expect(r.statusCode).toBe(200);
    expect(decodeWav(r.rawPayload).sampleRate).toBe(44100);
  });

  it("names a widened download after the sound and the rate", async () => {
    await store(tone(0.25, 48000));
    const r = await get("?sample_rate=96000&name=Song");
    expect(r.headers["content-disposition"]).toContain('filename="Song (96 kHz).wav"');
  });

  it("refuses a rate it does not offer", async () => {
    await store(tone(0.25, 48000));
    for (const bad of ["12345", "0", "fast"]) {
      const r = await get(`?sample_rate=${bad}`);
      expect(r.statusCode).toBe(422);
    }
    // An empty value is "no choice made", not a broken one.
    expect((await get("?sample_rate=")).statusCode).toBe(200);
  });

  it("does not clip a take already at full scale", async () => {
    await store(square(0.25, 48000));
    const r = await get("?sample_rate=96000");
    const wav = decodeWav(r.rawPayload);
    let peak = 0;
    for (const v of wav.audio[0]!) peak = Math.max(peak, Math.abs(v));
    // Band-limited interpolation overshoots here (+2.7 dB unguarded); the
    // delivery trims that ringing instead of letting it wrap.
    expect(peak).toBeLessThan(1);
    expect(peak).toBeGreaterThan(0.9);
  });
});
