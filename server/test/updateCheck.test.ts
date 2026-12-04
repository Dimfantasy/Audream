/**
 * The daily "is there a newer version?" check.
 *
 * What matters here is what it will not do: send anything but the version and
 * the platform, ask when it has been turned off (in Settings or by env), ask
 * twice in a day, or let a failure reach the caller. And the endpoint's half:
 * it counts only well-formed requests and still answers when the counter is
 * down.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handle, resetCache, type Deps } from "../../api/update.js";
import { buildApp } from "../src/app.js";
import { Config } from "../src/config.js";
import { isNewer, MIN_INTERVAL_MS, UpdateChecker } from "../src/updateCheck.js";

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "soundbox-update-"));
  delete process.env.MIRLI_UPDATE_CHECK;
  delete process.env.MIRLI_UPDATE_URL;
});

afterEach(async () => {
  delete process.env.MIRLI_UPDATE_CHECK;
  await rm(dataDir, { recursive: true, force: true });
});

/** The host of a URL, compared whole: a substring match on the text would also
 *  accept "https://redis.example.evil.test". */
function hostOf(url: string): string {
  return new URL(url).host;
}

function answer(version: string | null, url = "https://github.com/Dimfantasy/Audream/releases/tag/v9.9.9") {
  return vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          version,
          url,
          notes: "what changed",
          compare_url: "https://github.com/Dimfantasy/Audream/compare/v0.4.1...v9.9.9",
          downloads: [
            {
              label: "Windows x64",
              url: "https://github.com/Dimfantasy/Audream/releases/download/v9.9.9/Audream_9.9.9_x64-setup.exe",
              sha256: "a".repeat(64),
              size: 1000,
            },
          ],
        }),
        { status: 200 },
      ),
  );
}

/** A config with the check on and a repository named: what a released install
 *  looks like. Every test about what the check *does* starts here. */
function enabled(dir: string): Config {
  const config = new Config(dir);
  config.updateSettings({ update_check: true, update_repo: "Dimfantasy/Audream" });
  return config;
}

describe("isNewer", () => {
  it("compares numerically, not as text", () => {
    expect(isNewer("0.10.0", "0.9.2")).toBe(true);
    expect(isNewer("1.0.0", "0.99.99")).toBe(true);
    expect(isNewer("0.4.1", "0.4.1")).toBe(false);
    expect(isNewer("0.4.0", "0.4.1")).toBe(false);
    expect(isNewer("v0.5.0", "0.4.9")).toBe(true);
  });
});

describe("UpdateChecker", () => {
  it("asks this repository's manifest first thing, through the mirrors", async () => {
    const config = new Config(dataDir);
    expect(config.settings.update_check).toBe(true);
    expect(config.settings.update_repo).toBe("Dimfantasy/Audream");
    const fetchFn = answer("9.9.9");
    const checker = new UpdateChecker(config, { fetch: fetchFn as unknown as typeof fetch });
    const status = await checker.check();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // A mirror carries it, not GitHub itself: on this network GitHub does not
    // answer at all. Which mirror is the accelerator setting's business, so
    // only the shape is asserted here.
    const asked = String(fetchFn.mock.calls[0]![0]);
    expect(asked).toMatch(/^https:\/\/(ghfast\.top|gh-proxy\.com)\//);
    expect(asked).toMatch(/^https:\/\/[^/]+\/https:\/\/github\.com\/Dimfantasy\/Audream\/releases\/latest\/download\/latest\.json$/);
    expect(status).toMatchObject({ enabled: true, disabled_by: null, repo: "Dimfantasy/Audream" });
  });

  it("asks nothing at all when no repository is named", async () => {
    const config = new Config(dataDir);
    config.updateSettings({ update_repo: "" });
    const fetchFn = answer("9.9.9");
    const checker = new UpdateChecker(config, { fetch: fetchFn as unknown as typeof fetch });
    const status = await checker.check();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(status).toMatchObject({ enabled: false, disabled_by: "repo", endpoint: "" });
  });

  it("sends nothing about the install: one GET, accept json, no query", async () => {
    const config = enabled(dataDir);
    const fetchFn = answer("9.9.9");
    const checker = new UpdateChecker(config, {
      fetch: fetchFn as unknown as typeof fetch,
      version: "0.4.1",
    });
    const status = await checker.check();

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(String(url)).search).toBe("");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(Object.keys(init.headers as Record<string, string>).sort()).toEqual(["accept", "user-agent"]);
    expect(status).toMatchObject({ enabled: true, available: true, latest: "9.9.9", error: null });
    expect(status.downloads).toHaveLength(1);
    expect(status.downloads[0]).toMatchObject({ label: "Windows x64", size: 1000 });
  });

  it("makes no request when the setting is off, even for Check now", async () => {
    const config = new Config(dataDir);
    config.updateSettings({ update_check: false });
    const fetchFn = answer("9.9.9");
    const checker = new UpdateChecker(config, { fetch: fetchFn as unknown as typeof fetch });
    const status = await checker.check();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(status).toMatchObject({ enabled: false, disabled_by: "setting", available: false });
  });

  it("makes no request when MIRLI_UPDATE_CHECK=0, whatever the setting says", async () => {
    process.env.MIRLI_UPDATE_CHECK = "0";
    const fetchFn = answer("9.9.9");
    const checker = new UpdateChecker(new Config(dataDir), { fetch: fetchFn as unknown as typeof fetch });
    const status = await checker.check();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(status.disabled_by).toBe("env");
  });

  it("hides an earlier answer once it is turned off", async () => {
    const config = enabled(dataDir);
    const checker = new UpdateChecker(config, {
      fetch: answer("9.9.9") as unknown as typeof fetch,
      version: "0.4.1",
    });
    expect((await checker.check()).available).toBe(true);
    config.updateSettings({ update_check: false });
    expect(checker.status()).toMatchObject({ available: false, url: null });
  });

  it("remembers the last answer across restarts, so a restart is not a second count", async () => {
    const config = enabled(dataDir);
    let t = Date.parse("2026-11-17T10:00:00Z");
    const first = new UpdateChecker(config, {
      fetch: answer("9.9.9") as unknown as typeof fetch,
      now: () => t,
    });
    await first.check();

    // A new process, an hour later: it loads the saved time and the saved answer.
    t += 60 * 60 * 1000;
    const second = new UpdateChecker(config, { now: () => t });
    expect(second.status()).toMatchObject({ latest: "9.9.9", checked_at: "2026-11-17T10:00:00.000Z" });
    expect(MIN_INTERVAL_MS).toBeLessThan(24 * 60 * 60 * 1000);
  });

  it("swallows a failure and keeps the last answer", async () => {
    const checker = new UpdateChecker(enabled(dataDir), {
      fetch: vi.fn(async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    });
    const status = await checker.check();
    expect(status).toMatchObject({ available: false, latest: null });
    expect(status.error).toContain("offline");
  });

  it("drops a release page that is not https", async () => {
    const checker = new UpdateChecker(enabled(dataDir), {
      fetch: answer("9.9.9", "http://evil.example/download") as unknown as typeof fetch,
    });
    expect((await checker.check()).url).toBeNull();
  });

  it("counts a double click once", async () => {
    const fetchFn = answer("9.9.9");
    const checker = new UpdateChecker(enabled(dataDir), { fetch: fetchFn as unknown as typeof fetch });
    await Promise.all([checker.check(), checker.check()]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("the settings and routes", () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    app = buildApp(new Config(dataDir), { serveUi: false });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
  });

  it("exposes update_check and saves a change to it", async () => {
    const before = (await app.inject({ method: "GET", url: "/api/settings" })).json();
    expect(before.update_check).toBe(true);
    const off = (
      await app.inject({ method: "PATCH", url: "/api/settings", payload: { update_check: false } })
    ).json();
    expect(off.update_check).toBe(false);
    const status = (await app.inject({ method: "GET", url: "/api/update" })).json();
    expect(status).toMatchObject({ enabled: false, disabled_by: "setting" });
    await app.inject({ method: "PATCH", url: "/api/settings", payload: { update_check: true } });
    const on = (await app.inject({ method: "GET", url: "/api/update" })).json();
    expect(on).toMatchObject({ enabled: true, disabled_by: null });
  });

  it("does not phone out in the test run", async () => {
    // service.start() skips the schedule under Vitest; this would hang the
    // suite on a real request if it did not.
    const status = (await app.inject({ method: "GET", url: "/api/update" })).json();
    expect(status.checked_at).toBeNull();
  });
});

describe("the endpoint", () => {
  const NOW = Date.parse("2026-11-17T12:00:00Z");

  function deps(over: Partial<Deps> = {}): { deps: Deps; calls: { url: string; init?: RequestInit }[] } {
    const calls: { url: string; init?: RequestInit }[] = [];
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (hostOf(url) === "github.com") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://github.com/HamSanders/soundbox/releases/tag/v0.5.1" },
        });
      }
      return new Response("[]", { status: 200 });
    }) as typeof fetch;
    return {
      deps: {
        fetch: f,
        now: () => NOW,
        env: { UPSTASH_REDIS_REST_URL: "https://redis.example", UPSTASH_REDIS_REST_TOKEN: "t" },
        ...over,
      },
      calls,
    };
  }

  beforeEach(() => resetCache());

  it("counts one per day, version and platform, and answers with the latest release", async () => {
    const { deps: d, calls } = deps();
    const res = await handle(new Request("https://mirli.app/api/update?v=0.4.1&p=win32-x64"), d);
    expect(await res.json()).toEqual({
      latest: "0.5.1",
      url: "https://github.com/HamSanders/soundbox/releases/tag/v0.5.1",
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const store = calls.find((c) => hostOf(c.url) === "redis.example")!;
    expect(JSON.parse(String(store.init!.body))[0]).toEqual([
      "HINCRBY",
      "installs:2026-11-17",
      "0.4.1|win32-x64",
      1,
    ]);
  });

  it("rejects anything that is not a plain version and a known platform, counting nothing", async () => {
    for (const q of [
      "",
      "?v=0.4.1",
      "?v=0.4.1&p=plan9-mips",
      "?v=latest&p=win32-x64",
      "?v=0.4.1;DROP&p=win32-x64",
      `?v=${"9".repeat(40)}&p=win32-x64`,
    ]) {
      const { deps: d, calls } = deps();
      const res = await handle(new Request(`https://mirli.app/api/update${q}`), d);
      expect(res.status).toBe(400);
      expect(calls).toHaveLength(0);
    }
  });

  it("still answers when no counter is configured or the counter is down", async () => {
    const none = deps({ env: {} });
    expect((await handle(new Request("https://mirli.app/api/update?v=0.4.1&p=darwin-arm64"), none.deps)).status).toBe(200);
    expect(none.calls.some((c) => hostOf(c.url) === "redis.example")).toBe(false);

    resetCache();
    const down = deps();
    const base = down.deps.fetch;
    down.deps.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (hostOf(String(input)) === "redis.example") throw new Error("down");
      return base(input, init);
    }) as typeof fetch;
    const res = await handle(new Request("https://mirli.app/api/update?v=0.4.1&p=darwin-arm64"), down.deps);
    expect(res.status).toBe(200);
    expect((await res.json()).latest).toBe("0.5.1");
  });
});
