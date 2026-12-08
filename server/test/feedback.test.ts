import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { Config } from "../src/config.js";

/** What the form-to-mail service would have received. */
interface Received {
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

/**
 * POST /api/feedback: the one route that leaves this machine on purpose.
 *
 * The app cannot reach the internet itself (the desktop webview only talks to
 * this server), so the report is posted from here to whatever endpoint the
 * settings name. These tests stand a collector where that endpoint would be:
 * what matters is that the payload arrives with the person's words intact, the
 * key from the settings, and nothing at all when no endpoint is configured.
 */
describe("POST /api/feedback", () => {
  let app: FastifyInstance;
  let dataDir: string;
  let collector: Server;
  let port = 0;
  const received: Received[] = [];

  beforeAll(async () => {
    collector = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        received.push({ headers: req.headers, body: JSON.parse(raw || "{}") });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"success":true}');
      });
    });
    await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
    const address = collector.address();
    port = typeof address === "object" && address ? address.port : 0;

    dataDir = await mkdtemp(join(tmpdir(), "audream-feedback-"));
    app = buildApp(new Config(dataDir), { serveUi: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve) => collector.close(() => resolve()));
    await rm(dataDir, { recursive: true, force: true });
  });

  it("refuses when no endpoint is configured, and posts nothing", async () => {
    const before = received.length;
    const res = await app.inject({
      method: "POST",
      url: "/api/feedback",
      payload: { kind: "feedback", text: "点了生成没反应", include_diagnostics: false },
    });
    expect(res.statusCode).toBe(409);
    expect(received.length).toBe(before);
  });

  it("refuses an empty report", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/feedback",
      payload: { kind: "feedback", text: "   ", include_diagnostics: false },
    });
    expect(res.statusCode).toBe(422);
  });

  it("posts the report, key and all, to the configured endpoint", async () => {
    await app.inject({
      method: "PATCH",
      url: "/api/settings",
      payload: { feedback_endpoint: `http://127.0.0.1:${port}/collect`, feedback_key: "k-123" },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/feedback",
      payload: {
        kind: "suggestion",
        text: "希望能批量导出 mp3",
        contact: "me@example.com",
        include_diagnostics: true,
        diagnostics: "version: 0.6.11\n  C:\\Users\\someone\\AppData\\Audream\\audream.log",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    const last = received.at(-1);
    expect(last).toBeDefined();
    const body = last!.body;
    expect(body["access_key"]).toBe("k-123");
    expect(body["kind"]).toBe("suggestion");
    expect(body["subject"]).toContain("建议");
    const message = String(body["message"]);
    expect(message).toContain("希望能批量导出 mp3");
    expect(message).toContain("contact: me@example.com");
    // The account name never leaves, even if the client forgot to mask it.
    expect(message).not.toContain("someone");
    expect(message).toContain("%USERPROFILE%");
  });
});
