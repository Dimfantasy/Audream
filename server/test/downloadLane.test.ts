/**
 * Downloads run on their own lane.
 *
 * Before this every job — a render and a 3 GB transfer alike — went through one
 * worker, so a download waited behind a ten-minute generation and looked
 * stalled, and two downloads took turns for no reason at all. These tests pin
 * the lane down: two transfers overlap, a third waits, and the generation
 * worker is not blocked by any of it.
 */

import { describe, expect, it } from "vitest";

import { JobManager, type JobHandle } from "../src/jobs.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(manager: JobManager, id: string, done = true): Promise<string> {
  for (let i = 0; i < 200; i += 1) {
    const job = manager.get(id);
    if (job === null) return "gone";
    const terminal = ["done", "error", "cancelled"].includes(job.status);
    if (terminal === done) return job.status;
    await sleep(20);
  }
  return "timeout";
}

describe("the download lane", () => {
  it("runs two downloads at once and holds a third", async () => {
    const manager = new JobManager();
    manager.start();
    const running: string[] = [];
    const runner = async (handle: JobHandle) => {
      running.push(handle.job.id);
      await sleep(200);
      return { ok: true };
    };
    const a = manager.submit("download", { model: "a" }, runner);
    const b = manager.submit("download", { model: "b" }, runner);
    const c = manager.submit("download", { model: "c" }, runner);

    await sleep(80);
    // Two slots: a and b are in flight, c is still queued.
    expect(manager.get(a.id)?.status).toBe("running");
    expect(manager.get(b.id)?.status).toBe("running");
    expect(manager.get(c.id)?.status).toBe("queued");

    expect(await waitFor(manager, a.id)).toBe("done");
    expect(await waitFor(manager, b.id)).toBe("done");
    expect(await waitFor(manager, c.id)).toBe("done");
    manager.stop();
  }, 15_000);

  it("starts a download while a generation is running", async () => {
    const manager = new JobManager();
    manager.start();
    const generation = manager.submit(
      "generate",
      { model: "slow" },
      async () => {
        await sleep(400);
        return { ok: true };
      },
    );
    await sleep(30);
    expect(manager.get(generation.id)?.status).toBe("running");

    const download = manager.submit("download", { model: "weights" }, async () => {
      await sleep(20);
      return { ok: true };
    });
    // Not "queued behind the render": the transfer has its own slot.
    expect(await waitFor(manager, download.id)).toBe("done");
    expect(manager.get(generation.id)?.status).toBe("running");
    expect(await waitFor(manager, generation.id)).toBe("done");
    manager.stop();
  }, 15_000);

  it("forgets a finished job but refuses one that is still running", async () => {
    const manager = new JobManager();
    manager.start();
    const quick = manager.submit("download", { model: "done" }, async () => ({ ok: true }));
    expect(await waitFor(manager, quick.id)).toBe("done");

    const slow = manager.submit("download", { model: "slow" }, async () => {
      await sleep(300);
      return { ok: true };
    });
    await sleep(20);
    expect(manager.get(slow.id)?.status).toBe("running");

    // A queued or running job still belongs to the queue.
    expect(manager.forget(slow.id)).toBe(false);
    expect(manager.get(slow.id)).not.toBeNull();

    // A terminal one leaves the history entirely, so the downloads page stops
    // listing it.
    expect(manager.forget(quick.id)).toBe(true);
    expect(manager.get(quick.id)).toBeNull();
    expect(manager.list().some((j) => j.id === quick.id)).toBe(false);
    expect(manager.forget(quick.id)).toBe(false);

    expect(await waitFor(manager, slow.id)).toBe("done");
    manager.stop();
  }, 15_000);

  it("marks a pause as a pause, and a cancel as nothing of the sort", async () => {
    const manager = new JobManager();
    manager.start();
    const runner = async (handle: JobHandle) => {
      for (let i = 0; i < 500; i += 1) {
        handle.checkCancelled();
        await sleep(10);
      }
      return { ok: true };
    };
    const paused = manager.submit("download", { model: "paused" }, runner);
    const cancelled = manager.submit("download", { model: "cancelled" }, runner);
    await sleep(40);

    manager.pause(paused.id);
    manager.cancel(cancelled.id);
    expect(await waitFor(manager, paused.id)).toBe("cancelled");
    expect(await waitFor(manager, cancelled.id)).toBe("cancelled");

    // The downloads page reads this back out of history to say "continues from
    // here" — the handle that knew is long gone by then.
    expect(manager.get(paused.id)?.paused).toBe(true);
    expect(manager.get(cancelled.id)?.paused ?? false).toBe(false);

    // For a render, a pause is a cancel: there is nothing to resume.
    const render = manager.submit("generate", { model: "x" }, runner);
    await sleep(40);
    manager.pause(render.id);
    expect(await waitFor(manager, render.id)).toBe("cancelled");
    expect(manager.get(render.id)?.paused ?? false).toBe(false);
    manager.stop();
  }, 15_000);
});
