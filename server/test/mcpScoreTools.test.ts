/**
 * The two score tools, as an agent sees them.
 *
 * A score is the only lever that pins a YuE2 take's melody and key, and until
 * now it was reachable only through the HTTP API: an agent could pass `score`
 * to a render, but could neither compose one first nor read one off a
 * recording. These tests pin the surface (both tools offered, with the
 * arguments the endpoints take) and one real call that does not need a GPU —
 * a misspelled sound id has to come back as a sentence, not a crash.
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

async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const res = (await client.callTool({ name, arguments: args })) as {
    content: { type: string; text: string }[];
    isError?: boolean;
  };
  return { text: res.content.map((c) => c.text).join(""), isError: Boolean(res.isError) };
}

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "soundbox-mcp-score-"));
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

const props = async (name: string) => {
  const tool = (await client.listTools()).tools.find((t) => t.name === name);
  expect(tool, `${name} is not offered`).toBeDefined();
  return tool!.inputSchema.properties as Record<string, unknown>;
};

describe("audream.draft_score", () => {
  it("takes the style, the words and the composition knobs", async () => {
    const p = await props("audream.draft_score");
    expect(Object.keys(p).sort()).toEqual(["cot", "lyrics", "melody_seed", "style", "temperature"]);
  });
});

describe("audream.transcribe_score", () => {
  it("takes a sound, whether to drop the chords, and which transcriber", async () => {
    const p = await props("audream.transcribe_score");
    expect(Object.keys(p).sort()).toEqual(["engine", "melody_only", "sound_id"]);
    expect(JSON.stringify(p["engine"])).toContain("acemusic");
  });

  it("answers an unknown sound with a sentence rather than a crash", async () => {
    const out = await call("audream.transcribe_score", {
      sound_id: "00000000-0000-0000-0000-000000000000",
    });
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/sound not found/i);
  });
});

describe("audream.generate", () => {
  it("offers the harmony plan that a score's chords hang off", async () => {
    const p = await props("audream.generate");
    expect(Object.keys(p)).toContain("harmony");
    expect(JSON.stringify(p["harmony"])).toMatch(/chords/);
  });

  it("offers the ACE Music arrangement seed and replay handle", async () => {
    const p = await props("audream.generate");
    expect(Object.keys(p)).toContain("melody_seed");
    expect(Object.keys(p)).toContain("replay_sound_id");
    expect(JSON.stringify(p["replay_sound_id"])).toContain("music codes");
  });
});
