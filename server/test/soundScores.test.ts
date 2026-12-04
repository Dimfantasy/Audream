/**
 * Section scores: what a transcription keeps, and what it refuses.
 *
 * The model itself is stubbed — a 2.5 GB SheetSage2 weights file and a GPU are
 * not things a unit test should need — but everything around it is real: the
 * range stored with the score, the three-slot cap, the delete, and the detail
 * read that hands them to the panel. That is where the bugs would be.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transcriber = vi.hoisted(() => ({ path: "" }));

vi.mock("../src/audio/scoreTranscribe.js", () => ({
  TRANSCRIBER_FOLDER: "audiocpp/SheetSage2-GGUF",
  TRANSCRIBER_FILE: "sheetsage2-orig.gguf",
  transcriberPath: () => transcriber.path,
  transcribeScore: async () => "X:1\nT:\nM:4/4\nL:1/4\nK:C\nC D E F|",
}));

import { buildApp } from "../src/app.js";
import { Config } from "../src/config.js";
import type { Job, Sound } from "../src/schemas.js";

describe("section scores", () => {
  let app: ReturnType<typeof buildApp>;
  let dataDir: string;
  let sound: Sound;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "audream-scores-"));
    app = buildApp(new Config(dataDir), { serveUi: false });
    await app.ready();
    // The service only refuses when the weights are absent, so give it a file.
    transcriber.path = join(dataDir, "sheetsage2-orig.gguf");
    await writeFile(transcriber.path, "not really a model");
    const samples = new Float32Array(48000).fill(0.1);
    sound = app.audream.importSound([samples], 48000, {
      name: "Take",
      source: "recording",
      category: "music",
    });
  });

  afterEach(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  /** Start a read and wait for its job to settle. */
  async function read(range?: { start_s: number; end_s: number }) {
    const res = await app.inject({
      method: "POST",
      url: `/api/sounds/${sound.id}/score`,
      headers: { "x-audream": "1" },
      payload: range ?? {},
    });
    return res;
  }

  async function jobOf(id: string): Promise<Job> {
    for (let i = 0; i < 100; i++) {
      const res = await app.inject({ method: "GET", url: `/api/jobs/${id}` });
      const job = res.json<Job>();
      if (job.status === "done" || job.status === "error" || job.status === "cancelled") return job;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("job did not settle");
  }

  async function detail(): Promise<Sound> {
    const res = await app.inject({ method: "GET", url: `/api/sounds/${sound.id}` });
    return res.json<Sound>();
  }

  it("keeps a read with the stretch it came from, and shows it in the detail read", async () => {
    const started = await read({ start_s: 0.25, end_s: 0.75 });
    expect(started.statusCode).toBe(202);
    const job = await jobOf(started.json<{ job_id: string }>().job_id);
    expect(job.status).toBe("done");

    const after = await detail();
    expect(after.scores).toHaveLength(1);
    expect(after.scores![0]!.start_s).toBe(0.25);
    expect(after.scores![0]!.end_s).toBe(0.75);
    expect(after.scores![0]!.abc).toContain("K:C");
    // The take's own score is not one of these and is left alone.
    expect(after.score ?? null).toBeNull();
  });

  it("keeps three and refuses the fourth before anything is transcribed", async () => {
    for (let i = 0; i < 3; i++) {
      const res = await read({ start_s: i * 0.3, end_s: i * 0.3 + 0.25 });
      expect(res.statusCode).toBe(202);
      const job = await jobOf(res.json<{ job_id: string }>().job_id);
      expect(job.status).toBe("done");
    }
    const fourth = await read({ start_s: 0.9, end_s: 0.99 });
    expect(fourth.statusCode).toBeGreaterThanOrEqual(400);
    expect(fourth.body).toMatch(/at most three section scores/);
    expect((await detail()).scores).toHaveLength(3);
  });

  it("reads the whole clip when no range is given", async () => {
    const res = await read();
    expect(res.statusCode).toBe(202);
    await jobOf(res.json<{ job_id: string }>().job_id);
    const after = await detail();
    expect(after.scores).toHaveLength(1);
    expect(after.scores![0]!.start_s).toBe(0);
    expect(after.scores![0]!.end_s).toBeCloseTo(1, 1);
  });

  it("deletes one section score and leaves the others", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const res = await read({ start_s: i * 0.3, end_s: i * 0.3 + 0.2 });
      const job = await jobOf(res.json<{ job_id: string }>().job_id);
      ids.push((job.result as { score_id: string }).score_id);
    }
    const del = await app.inject({
      method: "DELETE",
      url: `/api/sounds/${sound.id}/scores/${ids[0]}`,
      headers: { "x-audream": "1" },
    });
    expect(del.statusCode).toBe(204);
    const after = await detail();
    expect(after.scores).toHaveLength(1);
    expect(after.scores![0]!.id).toBe(ids[1]);
  });

  it("404s on a score that is not this take's", async () => {
    const res = await app.inject({
      method: "DELETE",
      url: `/api/sounds/${sound.id}/scores/nope`,
      headers: { "x-audream": "1" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("refuses a range that does not end after it starts", async () => {
    const res = await read({ start_s: 0.5, end_s: 0.2 });
    expect(res.statusCode).toBe(422);
    const half = await read({ start_s: 0.5 });
    expect(half.statusCode).toBe(422);
  });
});
