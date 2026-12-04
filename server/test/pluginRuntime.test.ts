/**
 * The one plugin that is a program rather than weights: HOT-Step.
 *
 * What is worth testing here is not the download (that machinery has its own
 * tests) but the part this round added: a build is only "installed" when the
 * archive is unpacked *and* the unpacked build is the one asked for, the
 * caption CLI is taken out of the package into `tools/hotstep-caption`, and
 * deleting it takes both halves away.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PluginStore, type PluginSpec } from "../src/plugins.js";

const isWindows = process.platform === "win32";
const tar = isWindows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

let work: string;
let archive: string;
let sha256: string;
let server: Server;
let url: string;
let modelsRoot: string;
let installRoot: string;

/** A release-shaped zip: a top-level folder, the CLI beside its DLLs, and a
 *  file that must not be copied into tools/hotstep-caption. */
async function buildArchive(): Promise<void> {
  const src = join(work, "release");
  await mkdir(join(src, "HOT-Step-CPP"), { recursive: true });
  await writeFile(join(src, "HOT-Step-CPP", "ace-caption.exe"), "fake cli");
  await writeFile(join(src, "HOT-Step-CPP", "ggml.dll"), "fake dll");
  await writeFile(join(src, "HOT-Step-CPP", "HOT-Step.exe"), "fake app");
  await writeFile(join(src, "HOT-Step-CPP", "README.txt"), "not a dll");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(tar, ["-a", "-cf", join(work, "release.zip"), "HOT-Step-CPP"], {
      cwd: src,
      stdio: "ignore",
    });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))));
  });
  archive = join(work, "release.zip");
  sha256 = createHash("sha256").update(await readFile(archive)).digest("hex");
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "audream-plugin-test-"));
  await buildArchive();
  const body = await readFile(archive);
  server = createServer((_req, res) => {
    // The downloader asks with Range only when resuming; one whole 200 is a
    // valid answer and is what a plain first download gets.
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  url = `http://127.0.0.1:${address.port}/release.zip`;
  modelsRoot = join(work, "models");
  installRoot = join(work, "install");
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(work, { recursive: true, force: true });
});

function hotstep(): PluginSpec {
  const file = {
    url,
    filename: "release.zip",
    size_bytes: statSync(archive).size,
    sha256,
  };
  return {
    id: "hotstep",
    label: "HOT-Step",
    folder: "hotstep",
    files: [file],
    variants: [
      { id: "cpu", label: "CPU", files: [file] },
      { id: "cuda13", label: "CUDA 13.1", files: [file] },
    ],
    runtime: { dir: "tools/hotstep", captionDir: "tools/hotstep-caption", version: "test" },
  };
}

describe.skipIf(!isWindows)("a program plugin", () => {
  it("is not installed until its archive is unpacked, then carries the caption CLI over", async () => {
    const store = new PluginStore(() => modelsRoot, () => installRoot, () => "cpu", () => "", [hotstep()]);

    const before = (await store.status())[0];
    expect(before.installed).toBe(false);
    expect(before.variant).toBe("cpu");

    await store.start("hotstep", "cpu");
    let status = (await store.status())[0];
    for (let i = 0; i < 100 && !status.installed && status.state !== "failed"; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      status = (await store.status())[0];
    }
    expect(status.error).toBeNull();
    expect(status.installed).toBe(true);
    expect(status.variant).toBe("cpu");

    const unpacked = join(installRoot, "tools", "hotstep");
    expect(existsSync(join(unpacked, "HOT-Step-CPP", "HOT-Step.exe"))).toBe(true);
    const marker = JSON.parse(await readFile(join(unpacked, ".installed.json"), "utf-8")) as {
      variant: string;
      version: string;
    };
    expect(marker.variant).toBe("cpu");
    expect(marker.version).toBe("test");

    // The CLI and its DLLs move to where MOSS looks; nothing else does.
    const caption = join(installRoot, "tools", "hotstep-caption");
    expect(existsSync(join(caption, "ace-caption.exe"))).toBe(true);
    expect(existsSync(join(caption, "ggml.dll"))).toBe(true);
    expect(existsSync(join(caption, "README.txt"))).toBe(false);

    // The other build is not installed just because this one is.
    expect(status.variants.find((v) => v.id === "cuda13")?.installed).toBe(false);

    await store.remove("hotstep");
    expect(existsSync(unpacked)).toBe(false);
    expect(existsSync(join(modelsRoot, "hotstep"))).toBe(false);
    // Deleting the program leaves the listener alone: it is not this plugin's
    // to delete, and MOSS needs it either way.
    expect(existsSync(join(caption, "ace-caption.exe"))).toBe(true);
  }, 20_000);

  it("uses an archive that is already there, without going to the network", async () => {
    // A hand-downloaded zip, dropped where the plugin keeps its downloads.
    const dir = join(modelsRoot, "hotstep");
    await mkdir(dir, { recursive: true });
    await copyFile(archive, join(dir, "release.zip"));

    // A URL that cannot answer: if anything were fetched, this would fail.
    const spec = hotstep();
    spec.files[0].url = "http://127.0.0.1:1/release.zip";
    spec.variants = spec.variants!.map((v) => ({ ...v, files: [{ ...v.files[0], url: spec.files[0].url }] }));

    const store = new PluginStore(() => modelsRoot, () => installRoot, () => "cpu", () => "", [spec]);
    await store.start("hotstep", "cpu");
    let status = (await store.status())[0];
    for (let i = 0; i < 50 && !status.installed && status.state !== "failed"; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      status = (await store.status())[0];
    }
    expect(status.error).toBeNull();
    expect(status.installed).toBe(true);
  }, 20_000);

  it("can be retried after a failure instead of claiming it is still downloading", async () => {
    // The bug: a failed run stayed in the store's `running` map, so the Retry
    // button answered "已经在下载了" while nothing was downloading, and the
    // failure stayed on screen forever.
    const dir = join(modelsRoot, "retryable");
    await mkdir(dir, { recursive: true });
    const spec = hotstep();
    spec.folder = "retryable";
    spec.id = "retryable";
    const good = spec.files[0];
    spec.files = [{ ...good, url: "http://127.0.0.1:1/release.zip" }];
    spec.runtime = undefined;
    spec.variants = undefined;

    const store = new PluginStore(() => modelsRoot, () => installRoot, () => "cpu", () => "", [spec]);
    await store.start("retryable");
    let status = (await store.status())[0];
    for (let i = 0; i < 80 && status.state !== "failed"; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      status = (await store.status())[0];
    }
    expect(status.state).toBe("failed");
    expect(status.error).toContain("连不上");

    // Same id, now pointed at the real archive: the retry has to work.
    spec.files = [good];
    await expect(store.start("retryable")).resolves.toBeUndefined();
    status = (await store.status())[0];
    for (let i = 0; i < 100 && !status.installed && status.state !== "failed"; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      status = (await store.status())[0];
    }
    expect(status.error).toBeNull();
    expect(status.installed).toBe(true);
  }, 30_000);

  it("picks the build that suits the machine when asked for none", async () => {
    // Its own folders: the tests above leave a cpu build installed, and an
    // installed build is what "which one is in force" answers first.
    const cudaStore = new PluginStore(
      () => join(work, "models-cuda"),
      () => join(work, "install-cuda"),
      () => "cuda12",
      () => "",
      [hotstep()],
    );
    const status = (await cudaStore.status())[0];
    expect(status.variant).toBe("cuda13");
    expect(status.variants.map((v) => v.id)).toEqual(["cpu", "cuda13"]);
    await expect(cudaStore.start("hotstep", "rocm")).rejects.toThrow(/Unknown build/);
  });
});
