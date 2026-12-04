/**
 * Noise reduction, measured rather than eyeballed: a sine buried in a hiss
 * has to come out with a better signal-to-noise ratio and the same amplitude,
 * and a clip that is only hiss has to come out quieter without vanishing.
 *
 * The numbers are what make this test worth having. Spectral subtraction is
 * easy to write so that it "does something" — the failure modes are a tone that
 * gets eaten and a hiss that survives, and both show up here as a number.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { Config } from "../src/config.js";
import { denoise } from "../src/audio/dsp.js";

/** Deterministic noise: a small LCG, so a rerun measures the same thing. */
function noiseSource(seed = 12345): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000 - 0.5;
  };
}

function sine(n: number, freq: number, rate: number, amp = 0.3): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

function noise(n: number, sigma: number, seed = 12345): Float32Array {
  const next = noiseSource(seed);
  const out = new Float32Array(n);
  // Sum of four uniforms is close enough to gaussian for a hiss.
  for (let i = 0; i < n; i++) out[i] = ((next() + next() + next() + next()) / 2) * sigma;
  return out;
}

function mix(...channels: Float32Array[]): Float32Array {
  const n = channels[0]!.length;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) out[i] += ch[i]!;
  return out;
}

function rms(x: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += x[i]! * x[i]!;
  return Math.sqrt(sum / Math.max(1, x.length));
}

/** Amplitude of a sinusoid at `freq`, by projecting onto sin and cos. */
function toneAmp(x: Float32Array, freq: number, rate: number): number {
  let re = 0;
  let im = 0;
  for (let i = 0; i < x.length; i++) {
    const phase = (2 * Math.PI * freq * i) / rate;
    re += x[i]! * Math.cos(phase);
    im += x[i]! * Math.sin(phase);
  }
  return (2 * Math.sqrt(re * re + im * im)) / Math.max(1, x.length);
}

function snrDb(x: Float32Array, freq: number, rate: number): number {
  const amp = toneAmp(x, freq, rate);
  const tonePower = (amp * amp) / 2;
  const total = rms(x) ** 2;
  const noisePower = Math.max(1e-12, total - tonePower);
  return 10 * Math.log10(tonePower / noisePower);
}

const RATE = 48000;
const FREQ = 1000;

describe("denoise", () => {
  it("lifts a tone out of a hiss, and leaves the tone where it was", () => {
    const clean = sine(RATE * 2, FREQ, RATE, 0.3);
    const dirty = mix(clean, noise(RATE * 2, 0.06));
    const out = denoise([dirty], RATE, 1)[0]!;

    const before = snrDb(dirty, FREQ, RATE);
    const after = snrDb(out, FREQ, RATE);
    expect(after - before).toBeGreaterThan(8);

    const kept = toneAmp(out, FREQ, RATE) / toneAmp(dirty, FREQ, RATE);
    expect(kept).toBeGreaterThan(0.85);
    expect(kept).toBeLessThan(1.15);
    expect(out.length).toBe(dirty.length);
  });

  it("makes a clip that is only hiss quieter, without silencing it", () => {
    const hiss = noise(RATE, 0.05);
    const out = denoise([hiss], RATE, 1)[0]!;
    const dropDb = 20 * Math.log10(rms(hiss) / Math.max(1e-9, rms(out)));
    expect(dropDb).toBeGreaterThan(6);
    expect(rms(out)).toBeGreaterThan(1e-5);
  });

  it("is gentler at a lower strength", () => {
    const hiss = noise(RATE, 0.05, 999);
    const soft = denoise([hiss], RATE, 0.3)[0]!;
    const hard = denoise([hiss], RATE, 1)[0]!;
    expect(rms(soft)).toBeGreaterThan(rms(hard));
  });

  it("treats channels independently: the quiet side gets cleaned, the loud side keeps its tone", () => {
    const tone = sine(RATE, FREQ, RATE, 0.3);
    const hiss = noise(RATE, 0.05);
    const [left, right] = denoise([tone, hiss], RATE, 1) as [Float32Array, Float32Array];
    expect(toneAmp(left, FREQ, RATE)).toBeGreaterThan(0.24);
    expect(rms(right)).toBeLessThan(rms(hiss) / 2);
  });

  it("leaves silence silent and strength 0 a byte-for-byte copy", () => {
    const zeros = new Float32Array(1000);
    expect(rms(denoise([zeros], RATE, 1)[0]!)).toBe(0);

    const dirty = mix(sine(5000, FREQ, RATE), noise(5000, 0.05));
    const same = denoise([dirty], RATE, 0)[0]!;
    expect(Buffer.from(same.buffer, same.byteOffset, same.byteLength).equals(
      Buffer.from(dirty.buffer, dirty.byteOffset, dirty.byteLength),
    )).toBe(true);
  });

  it("works at the other rates the models produce", () => {
    for (const rate of [16000, 24000, 44100]) {
      const dirty = mix(sine(rate, 500, rate, 0.3), noise(rate, 0.04));
      const out = denoise([dirty], rate, 1)[0]!;
      expect(out.length).toBe(rate);
      expect(snrDb(out, 500, rate) - snrDb(dirty, 500, rate)).toBeGreaterThan(4);
    }
  });
});

describe("POST /api/sounds/:id/edit with op denoise", () => {
  let app: FastifyInstance;
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "audream-denoise-"));
    app = buildApp(new Config(dataDir), { serveUi: false });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("creates a derived sound named after the edit, at the same length", async () => {
    const audio = [mix(sine(9600, FREQ, RATE), noise(9600, 0.05))];
    const source = app.audream.importSound(audio, RATE, {
      name: "Room take",
      source: "recording",
      category: "voice",
    });

    const res = await app.inject({
      method: "POST",
      url: `/api/sounds/${source.id}/edit`,
      payload: { op: "denoise", strength: 0.8 },
    });
    expect(res.statusCode).toBe(201);
    const derived = res.json();
    expect(derived.id).not.toBe(source.id);
    expect(derived.name).toBe("Room take (denoised)");
    expect(derived.parent_id).toBe(source.id);
    expect(derived.duration_s).toBeCloseTo(source.duration_s, 2);
    expect(derived.sample_rate).toBe(RATE);
  });

  it("refuses a strength outside 0..1", async () => {
    const source = app.audream.importSound([sine(4800, FREQ, RATE)], RATE, {
      name: "Peak",
      source: "recording",
      category: "voice",
    });
    const res = await app.inject({
      method: "POST",
      url: `/api/sounds/${source.id}/edit`,
      payload: { op: "denoise", strength: 4 },
    });
    expect(res.statusCode).toBe(422);
  });
});
