/**
 * The three things you can do to a row in 设置 → 下载: stop it, retry it, or
 * forget it.
 *
 * `/api/downloads/:download_id/retry` sits one segment away from
 * `/api/downloads/:download_id/:mode`, so the router has to prefer the literal
 * `retry` over the `:mode` parameter. These tests are what says it does — a
 * collision here would answer "未知操作 retry" to the one button that matters.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { Config } from "../src/config.js";

let app: FastifyInstance;
let dataDir: string;

const write = { "x-audream": "1" };

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "soundbox-downloads-route-"));
  app = buildApp(new Config(dataDir), { serveUi: false });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe("the downloads routes", () => {
  it("answers an empty queue on a fresh install", async () => {
    const response = await app.inject({ method: "GET", url: "/api/downloads" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ active: [], recent: [] });
  });

  it("routes /retry to the retry handler, not to the mode handler", async () => {
    const retry = await app.inject({
      method: "POST",
      url: "/api/downloads/nope/retry",
      headers: write,
    });
    expect(retry.statusCode).toBe(400);
    expect(retry.json().detail).toContain("这条下载记录已经不在队列里");

    // The `:mode` route still owns anything that is not a literal action.
    const pause = await app.inject({
      method: "POST",
      url: "/api/downloads/nope/pause",
      headers: write,
    });
    expect(pause.statusCode).toBe(400);
    expect(pause.json().detail).toContain("不在队列里");
  });

  it("refuses an unknown action", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/downloads/nope/explode",
      headers: write,
    });
    expect(response.statusCode).toBe(404);
  });

  it("404s when forgetting a row that is not there", async () => {
    const response = await app.inject({
      method: "DELETE",
      url: "/api/downloads/nope",
      headers: write,
    });
    expect(response.statusCode).toBe(404);
  });

  it("clears an empty history without complaint", async () => {
    const response = await app.inject({
      method: "DELETE",
      url: "/api/downloads",
      headers: write,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ cleared: 0 });
  });
});
