/**
 * What the downloads page is allowed to show.
 *
 * The first version listed everything the job queue retained, so a finished
 * transfer and a cancelled one sat there forever, and retrying a failure left
 * the old row next to the new one. These tests pin the two rules down: only a
 * failure earns a row, and one row per thing.
 */

import { describe, expect, it } from "vitest";

import { downloadSnapshot, RECENT_DOWNLOAD_FAILURES } from "../src/downloads.js";
import type { Job } from "../src/schemas.js";
import type { PluginStatus } from "../src/plugins.js";

let clock = 0;

function job(patch: Partial<Job> & { request: Record<string, unknown> }): Job {
  clock += 1;
  return {
    id: `job-${clock}`,
    kind: "download",
    status: "queued",
    phase: "queued",
    progress: 0,
    message: "",
    error: null,
    request: patch.request,
    result: null,
    created_at: new Date(2026, 0, 1, 0, 0, clock).toISOString(),
    started_at: null,
    finished_at: null,
    queue_position: null,
    eta_s: null,
    ...patch,
  } as Job;
}

// Newest first, the way JobManager.list() hands them over.
function newestFirst(jobs: Job[]): Job[] {
  return [...jobs].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

function plugin(patch: Partial<PluginStatus>): PluginStatus {
  return {
    id: "moss",
    label: "MOSS",
    folder: "moss",
    path: "/tmp/moss",
    total_bytes: 100,
    bytes: 0,
    installed: false,
    state: "failed",
    received: 0,
    error: "下载失败",
    files: [],
    variant: "cpu",
    variants: [],
    runtime_dir: null,
    version: null,
    accelerated: false,
    started_at: new Date(2026, 0, 1, 0, 0, 1).toISOString(),
    ...patch,
  } as PluginStatus;
}

const nameOf = (id: string) => `名字:${id}`;

describe("downloadSnapshot", () => {
  it("keeps running and queued transfers, oldest first", () => {
    const older = job({ status: "running", request: { model: "a" } });
    const newer = job({ status: "queued", request: { model: "b" } });
    const snapshot = downloadSnapshot(newestFirst([older, newer]), [], nameOf);
    expect(snapshot.active.map((i) => i.id)).toEqual([older.id, newer.id]);
    expect(snapshot.recent).toEqual([]);
  });

  it("does not list a finished or cancelled transfer", () => {
    const done = job({ status: "done", request: { model: "a" } });
    const cancelled = job({ status: "cancelled", request: { model: "b" } });
    const failed = job({ status: "error", request: { model: "c" }, error: "断了" });
    const snapshot = downloadSnapshot(newestFirst([done, cancelled, failed]), [], nameOf);
    expect(snapshot.active).toEqual([]);
    expect(snapshot.recent.map((i) => i.id)).toEqual([failed.id]);
  });

  it("shows one row per thing, the latest attempt", () => {
    const first = job({ status: "error", request: { model: "drama" }, error: "第一次" });
    const second = job({ status: "error", request: { model: "drama" }, error: "第二次" });
    const snapshot = downloadSnapshot(newestFirst([first, second]), [], nameOf);
    expect(snapshot.recent).toHaveLength(1);
    expect(snapshot.recent[0]!.id).toBe(second.id);
    expect(snapshot.recent[0]!.error).toBe("第二次");
  });

  it("lists a pause as its own thing, not as a failure or a cancel", () => {
    const paused = job({ status: "cancelled", paused: true, request: { model: "drama" } });
    const cancelled = job({ status: "cancelled", request: { model: "other" } });
    const snapshot = downloadSnapshot(newestFirst([paused, cancelled]), [], nameOf);
    expect(snapshot.recent.map((i) => i.id)).toEqual([paused.id]);
    expect(snapshot.recent[0]!.status).toBe("paused");
    expect(snapshot.recent[0]!.message).toContain("继续");
  });

  it("hides a failure that a later attempt already answered", () => {
    const failed = job({ status: "error", request: { model: "drama" }, error: "断了" });
    const succeeded = job({ status: "done", request: { model: "drama" } });
    expect(downloadSnapshot(newestFirst([failed, succeeded]), [], nameOf).recent).toEqual([]);

    // The same while the retry is still running: the queue shows it, and the
    // old failure has been answered.
    const running = job({ status: "running", request: { model: "drama" } });
    const snapshot = downloadSnapshot(newestFirst([failed, running]), [], nameOf);
    expect(snapshot.recent).toEqual([]);
    expect(snapshot.active.map((i) => i.id)).toEqual([running.id]);
  });

  it(`keeps at most ${RECENT_DOWNLOAD_FAILURES} failures`, () => {
    const jobs = Array.from({ length: RECENT_DOWNLOAD_FAILURES + 4 }, (_, i) =>
      job({ status: "error", request: { model: `m${i}` }, error: "断了" }),
    );
    const snapshot = downloadSnapshot(newestFirst(jobs), [], nameOf);
    expect(snapshot.recent).toHaveLength(RECENT_DOWNLOAD_FAILURES);
    // Newest first, so the last one submitted leads.
    expect(snapshot.recent[0]!.id).toBe(jobs.at(-1)!.id);
  });

  it("lists a failed plugin next to a failed model, and a running one in the queue", () => {
    const failed = job({ status: "error", request: { model: "drama" }, error: "断了" });
    const running = plugin({ id: "moss", state: "downloading", error: null });
    const broken = plugin({ id: "hotstep", label: "HOT-Step" });
    const snapshot = downloadSnapshot(newestFirst([failed]), [running, broken], nameOf);
    expect(snapshot.active.map((i) => i.id)).toEqual(["plugin:moss"]);
    expect(snapshot.recent.map((i) => i.id).sort()).toEqual([failed.id, "plugin:hotstep"].sort());
  });

  it("names a model through nameOf and falls back to the id", () => {
    const named = job({ status: "error", request: { model: "ace" }, error: "x" });
    const unknown = job({ status: "error", request: { model: "gone" }, error: "x" });
    const snapshot = downloadSnapshot(newestFirst([named, unknown]), [], (id) =>
      id === "ace" ? "ACE-Step 1.5 Base" : null,
    );
    const titles = snapshot.recent.map((i) => i.title).sort();
    expect(titles).toEqual(["ACE-Step 1.5 Base", "gone"]);
  });

  /**
   * `subject` is what lets the page that offered a download find its own row
   * again after a remount: the prompt-assistant panel used to keep the job id
   * in component state, so leaving the page lost the progress (and the pause
   * button) while the transfer kept running.
   */
  it("says which thing each row is, so a page can find its own transfer", () => {
    const queued = job({ status: "running", request: { model: "llm:qwen3-4b" } });
    const engine = job({ status: "running", request: { model: "llm-engine" } });
    const picture = job({ status: "running", request: { model: "image:sd-turbo" } });
    const model = job({ status: "running", request: { model: "ace-step" } });
    const pluginRow = plugin({ id: "htdemucs", state: "downloading", error: null });

    const items = downloadSnapshot(
      newestFirst([queued, engine, picture, model]),
      [pluginRow],
      nameOf,
    ).active;
    const byKind = Object.fromEntries(items.map((i) => [`${i.kind}:${i.id}`, i.subject]));

    expect(byKind[`llm:${queued.id}`]).toBe("qwen3-4b");
    expect(byKind[`llm:${engine.id}`]).toBeNull();
    expect(byKind[`image:${picture.id}`]).toBe("sd-turbo");
    expect(byKind[`model:${model.id}`]).toBe("ace-step");
    expect(byKind["plugin:plugin:htdemucs"]).toBe("htdemucs");
  });
});
