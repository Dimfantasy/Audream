/**
 * "Retry" has to replay the attempt that failed, not an approximation of it.
 *
 * Every download kind keeps what it needs in `job.request`; the retry dispatch
 * reads it back. When it did not, a pasted-link engine install was retried
 * against GitHub, a native package retried against the default hub instead of
 * the links, and an engine install retried with whatever version was current
 * that day.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Config } from "../src/config.js";
import { AudreamService } from "../src/service.js";
import type { Job } from "../src/schemas.js";

let svc: AudreamService;
let dataDir: string;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "audream-retry-"));
  svc = new AudreamService(new Config(dataDir));
});

afterAll(async () => {
  await svc.close();
  await rm(dataDir, { recursive: true, force: true });
});

/** A download that fails at once, so the row is exactly what the page offers
 *  a Retry button for — without touching the network. */
async function failedDownload(request: Record<string, unknown>): Promise<Job> {
  const job = svc.jobs.submit("download", request, async () => {
    throw new Error("boom");
  });
  for (let i = 0; i < 200; i += 1) {
    const current = svc.jobs.get(job.id);
    if (current?.status === "error") return current;
    await sleep(10);
  }
  throw new Error("the download never failed");
}

describe("retrying a failed download", () => {
  it("replays the engine version and backend it was started with", async () => {
    const seen: [string | undefined, string | undefined][] = [];
    const original = svc.submitAudiocppEngineInstall.bind(svc);
    svc.submitAudiocppEngineInstall = ((version?: string, backend?: string) => {
      seen.push([version, backend]);
      return { id: "stub" } as Job;
    }) as typeof svc.submitAudiocppEngineInstall;
    try {
      const job = await failedDownload({
        model: "audiocpp-engine",
        version: "v0.9.7",
        backend: "cuda",
      });
      await svc.retryDownload(job.id);
      expect(seen).toEqual([["v0.9.7", "cuda"]]);
      // The failed row is replaced, not added to.
      expect(svc.jobs.get(job.id)).toBeNull();
    } finally {
      svc.submitAudiocppEngineInstall = original;
    }
  });

  it("retries a pasted-link engine install as a pasted-link install", async () => {
    const urls = ["https://ghproxy.example/https://github.com/x/y.zip"];
    const seen: string[][] = [];
    const original = svc.submitAudiocppEngineInstallFromUrls.bind(svc);
    svc.submitAudiocppEngineInstallFromUrls = ((pasted: string[]) => {
      seen.push(pasted);
      return { id: "stub" } as Job;
    }) as typeof svc.submitAudiocppEngineInstallFromUrls;
    try {
      const job = await failedDownload({ model: "audiocpp-engine", urls });
      await svc.retryDownload(job.id);
      expect(seen).toEqual([urls]);
    } finally {
      svc.submitAudiocppEngineInstallFromUrls = original;
    }
  });

  it("keeps the pasted links and the backbone of the YuE2 package", async () => {
    const seen: [string[] | null, string | null][] = [];
    const original = svc.submitNativePackageDownload.bind(svc);
    svc.submitNativePackageDownload = ((urls?: string[] | null, backbone?: string | null) => {
      seen.push([urls ?? null, backbone ?? null]);
      return { id: "stub" } as Job;
    }) as typeof svc.submitNativePackageDownload;
    try {
      const urls = ["https://huggingface.co/x/YuE2-3B-Q8_0.gguf"];
      const job = await failedDownload({ model: "yue2-native", urls, backbone: "q8_0" });
      await svc.retryDownload(job.id);
      expect(seen).toEqual([[urls, "q8_0"]]);
    } finally {
      svc.submitNativePackageDownload = original;
    }
  });

  it("keeps the build a model download was started with", async () => {
    const seen: [string, string | undefined][] = [];
    const original = svc.submitDownload.bind(svc);
    svc.submitDownload = ((modelId: string, variant?: string) => {
      seen.push([modelId, variant]);
      return { id: "stub" } as Job;
    }) as typeof svc.submitDownload;
    try {
      const job = await failedDownload({ model: "some-model", variant: "q8_0" });
      await svc.retryDownload(job.id);
      expect(seen).toEqual([["some-model", "q8_0"]]);
    } finally {
      svc.submitDownload = original;
    }
  });

  it("refuses a transfer that is still running", async () => {
    const job = svc.jobs.submit("download", { model: "still-going" }, async (handle) => {
      for (let i = 0; i < 100; i += 1) {
        handle.checkCancelled();
        await sleep(10);
      }
      return {};
    });
    await sleep(30);
    await expect(svc.retryDownload(job.id)).rejects.toThrow(/还在进行中/);
    await svc.cancelJob(job.id);
  });
});

describe("cancelling a download from anywhere", () => {
  it("stops it like the queue's own Cancel button does", async () => {
    const job = svc.jobs.submit("download", { model: "slow" }, async (handle) => {
      for (let i = 0; i < 500; i += 1) {
        handle.checkCancelled();
        await sleep(10);
      }
      return {};
    });
    await sleep(30);
    const stopped = await svc.cancelJob(job.id);
    expect(stopped?.status).toBe("cancelled");
    // A cancel is not a pause: nothing about it says "come back to this".
    expect(stopped?.paused ?? false).toBe(false);
  });
});
