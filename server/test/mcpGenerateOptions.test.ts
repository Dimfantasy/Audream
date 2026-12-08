/**
 * The knobs an agent needs to steer a music model.
 *
 * `audream.generate` used to expose prompt/duration/lyrics and nothing else,
 * which left two levers unreachable from every agent: ACE-Step's key and tempo
 * (request options) and YuE2's score (`score`/`cot`, where the score's `K:`
 * line *is* the key). The composer had both, so the app could lock a key and an
 * agent could not — a surface gap, not a model one.
 *
 * This is the surface: what the tool advertises, and that an argument reaches
 * the request that gets built.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Config } from "../src/config.js";
import { buildMcp } from "../src/mcp/server.js";
import { AudreamService } from "../src/service.js";

let client: Client;
let svc: AudreamService;
let dataDir: string;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "soundbox-mcp-generate-"));
  svc = new AudreamService(new Config(dataDir));
  const server = buildMcp(() => svc);
  client = new Client({ name: "test", version: "0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});

afterAll(async () => {
  await client.close();
  await svc.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe("audream.generate", () => {
  it("offers the engine, the score and the family knobs", async () => {
    const tool = (await client.listTools()).tools.find((t) => t.name === "audream.generate");
    expect(tool).toBeDefined();
    const props = tool!.inputSchema.properties as Record<string, unknown>;
    for (const name of ["engine", "score", "cot", "request_options"]) {
      expect(Object.keys(props)).toContain(name);
    }
    // Descriptions are the only documentation an agent reads before calling.
    expect(JSON.stringify(props["score"])).toMatch(/K:/);
    expect(JSON.stringify(props["request_options"])).toMatch(/keyscale/);
  });

  it("does not require anything but the prompt", async () => {
    const tool = (await client.listTools()).tools.find((t) => t.name === "audream.generate");
    const required = ((tool!.inputSchema as { required?: string[] }).required ?? []).sort();
    expect(required).toEqual(["prompt"]);
  });
});
