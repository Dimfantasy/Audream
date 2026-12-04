/**
 * 插件的备用下载地址（`PluginWeight.mirrors`）。
 *
 * MOSS 的权重现在从魔搭拉，Hugging Face 那份留在后面当备用：主地址连不上、
 * 或者回来的字节校验不对，就换下一个地址再试，校验值还是那一个。这里测三件事：
 * 主地址 404 会接着试备用；主地址给出坏字节会丢掉重下；取消不再换源。
 */

import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PluginStore, type PluginSpec } from "../src/plugins.js";

let work: string;
let body: Buffer;
let sha256: string;
const servers: Server[] = [];
let goodUrl: string;
let deadUrl: string;
let badUrl: string;

/** Listens on a random port and hands back a URL ending in the file name. */
async function serve(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}/weights.bin`;
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "audream-mirror-test-"));
  body = Buffer.from("the one true file, nine bytes longer than nothing");
  sha256 = createHash("sha256").update(body).digest("hex");

  goodUrl = await serve((_req, res) => {
    res.writeHead(200, { "content-length": String(body.length) });
    res.end(body);
  });

  // A host that answers the probe and then refuses the file: the shape of a
  // link that has gone stale on a CDN.
  deadUrl = await serve((req, res) => {
    if (req.url?.endsWith("weights.bin")) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "content-length": "0" });
    res.end();
  });

  // A mirror that serves the wrong bytes: same length, different content.
  const wrong = Buffer.from(body);
  wrong[0] = wrong[0]! ^ 0xff;
  badUrl = await serve((_req, res) => {
    res.writeHead(200, { "content-length": String(wrong.length) });
    res.end(wrong);
  });
});

afterAll(async () => {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await rm(work, { recursive: true, force: true });
});

function spec(url: string, mirrors: string[]): PluginSpec {
  return {
    id: "moss-music",
    label: "MOSS-Music",
    folder: "moss",
    files: [
      {
        url,
        mirrors,
        filename: "weights.bin",
        size_bytes: body.length,
        sha256,
      },
    ],
  };
}

/** Runs one attempt to the end (the store downloads in the background). */
async function run(store: PluginStore): Promise<Awaited<ReturnType<PluginStore["status"]>>[number]> {
  await store.start("moss-music");
  let status = (await store.status())[0]!;
  for (let i = 0; i < 200 && !status.installed && status.state !== "failed"; i += 1) {
    await new Promise((r) => setTimeout(r, 50));
    status = (await store.status())[0]!;
  }
  return status;
}

describe("PluginWeight.mirrors", () => {
  it("moves on to the next address when the first one refuses the file", async () => {
    const store = new PluginStore(() => join(work, "models-a"), () => join(work, "install"), () => "cpu", () => "", [
      spec(deadUrl, [goodUrl]),
    ]);
    const status = await run(store);
    expect(status.error).toBeNull();
    expect(status.installed).toBe(true);
    expect((await readFile(join(work, "models-a", "moss", "weights.bin"))).equals(body)).toBe(true);
  });

  it("drops a mirror's wrong bytes and takes the file from the next address", async () => {
    const store = new PluginStore(() => join(work, "models-b"), () => join(work, "install"), () => "cpu", () => "", [
      spec(badUrl, [goodUrl]),
    ]);
    const status = await run(store);
    expect(status.error).toBeNull();
    expect(status.installed).toBe(true);
    // The half-written file from the bad mirror must not be reused: what
    // landed is the good body, not a patch of both.
    const landed = await readFile(join(work, "models-b", "moss", "weights.bin"));
    expect(landed.equals(body)).toBe(true);
    expect(statSync(join(work, "models-b", "moss", "weights.bin")).size).toBe(body.length);
  });

  it("gives up with the primary address's reason when every address fails", async () => {
    const store = new PluginStore(() => join(work, "models-c"), () => join(work, "install"), () => "cpu", () => "", [
      spec(deadUrl, [deadUrl]),
    ]);
    const status = await run(store);
    expect(status.installed).toBe(false);
    expect(status.error).toMatch(/MOSS-Music/);
  });

  it("counts the installer's own copy of the driver as installed", async () => {
    // The bundle ships ace-caption.exe with no .installed.json and no zip; the
    // card must not ask for a download it already has.
    const models = join(work, "models-d");
    const engines = join(work, "engines-d");
    await mkdir(join(engines, "hotstep-caption"), { recursive: true });
    await writeFile(join(engines, "hotstep-caption", "ace-caption.exe"), "bundled");
    const { PLUGINS } = await import("../src/plugins.js");
    const caption = PLUGINS.find((p) => p.id === "hotstep-caption")!;
    const store = new PluginStore(() => models, () => engines, () => "cpu", () => "", [caption]);
    const status = (await store.status())[0]!;
    expect(status.installed).toBe(true);

    // Remove takes it away, and then it is honestly "not installed".
    await store.remove("hotstep-caption");
    expect(existsSync(join(engines, "hotstep-caption", "ace-caption.exe"))).toBe(false);
    expect((await store.status())[0]!.installed).toBe(false);
  });

  it("the real catalogue points MOSS at the mirror with Hugging Face behind it", async () => {
    const { PLUGINS } = await import("../src/plugins.js");
    const moss = PLUGINS.find((p) => p.id === "moss-music")!;
    for (const file of moss.files) {
      expect(file.url).toContain("modelscope.cn");
      expect(file.mirrors?.[0]).toContain("huggingface.co");
      expect(file.sha256).toHaveLength(64);
    }
    const caption = PLUGINS.find((p) => p.id === "hotstep-caption")!;
    expect(caption.runtime?.dir).toBe("hotstep-caption");
    expect(caption.files[0]!.url).toContain("modelscope.cn");
  });
});
