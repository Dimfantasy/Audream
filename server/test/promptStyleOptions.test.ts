/**
 * The key, tempo and metre a prompt states, as request options.
 *
 * ACE-Step reads `keyscale`/`bpm`/`timesignature` as fields, so a prompt that
 * says "A minor, 80 BPM" reaches the sampler as prose unless someone lifts the
 * values out. The composer always did 鈥?which made the app lock the key while
 * every other entry point (HTTP, MCP, an external endpoint) silently did not.
 * These tests pin the wiring on the server side, both spellings of the request
 * (`command()` for the CLI, `genBody()` for the task API), and the precedence:
 * an explicit option always beats what the prompt implies.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AudioCppModel, modelSpecs } from "../src/models/audiocpp.js";

let tmp: string;
const previousBin = process.env.MIRLI_AUDIOCPP_BIN;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "soundbox-style-options-"));
  const fake = join(tmp, "audiocpp_cli");
  await writeFile(fake, "");
  process.env.MIRLI_AUDIOCPP_BIN = fake;
});

afterAll(async () => {
  if (previousBin === undefined) delete process.env.MIRLI_AUDIOCPP_BIN;
  else process.env.MIRLI_AUDIOCPP_BIN = previousBin;
  await rm(tmp, { recursive: true, force: true });
});

function modelFor(id: string): AudioCppModel {
  const spec = modelSpecs().find((s) => s.id === id);
  if (!spec) throw new Error(`no catalog entry ${id}`);
  return new AudioCppModel(spec, tmp);
}

/** The CLI's argv, with only what this test cares about filled in. */
async function argv(
  model: AudioCppModel,
  prompt: string,
  extraOptions: Record<string, string> | null = null,
): Promise<string[]> {
  const fn = (model as unknown as { command: (...a: unknown[]) => Promise<string[]> }).command;
  return await fn.call(
    model,
    "weights.gguf",
    "out.wav",
    prompt,
    30,
    null, // negative prompt
    null, // seed
    null, // steps
    null, // cfg
    null, // lyrics
    null, // track name
    null, // edit
    false, // auto duration
    extraOptions,
    null, // session options
  );
}

/** The task-API body's `options`, which is the same set of knobs. */
async function bodyOptions(
  model: AudioCppModel,
  prompt: string,
  extraOptions: Record<string, string> | null = null,
): Promise<Record<string, string>> {
  const fn = (
    model as unknown as { genBody: (...a: unknown[]) => Record<string, unknown> }
  ).genBody;
  const body = fn.call(model, prompt, 30, { requestOptions: extraOptions });
  return (body["options"] as Record<string, string> | undefined) ?? {};
}

/** Value following a flag, or undefined when the flag is absent. */
const after = (cmd: string[], flag: string) => {
  const i = cmd.indexOf(flag);
  return i === -1 ? undefined : cmd[i + 1];
};

/** Every `--request-option key=value` as a map. */
function optionsOf(cmd: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < cmd.length; i++) {
    if (cmd[i] !== "--request-option") continue;
    const pair = cmd[i + 1] ?? "";
    const eq = pair.indexOf("=");
    if (eq > 0) out[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return out;
}

describe("a prompt that states its key and tempo", () => {
  it("reaches ACE-Step as keyscale, bpm and timesignature", async () => {
    const options = optionsOf(
      await argv(modelFor("audiocpp-ace-step"), "soft piano, sparse, A minor, 80 BPM, 4/4"),
    );
    expect(options["keyscale"]).toBe("A minor");
    expect(options["bpm"]).toBe("80");
    expect(options["timesignature"]).toBe("4/4");
  });

  it("is lifted the same way on the task-API path", async () => {
    const options = await bodyOptions(
      modelFor("audiocpp-ace-step"),
      "soft piano, sparse, A minor, 80 BPM",
    );
    expect(options["keyscale"]).toBe("A minor");
    expect(options["bpm"]).toBe("80");
  });

  it("reads the spellings a person actually writes", async () => {
    const options = optionsOf(
      await argv(modelFor("audiocpp-ace-step"), "Am, 92.5 bpm, 6/8, dusty rhodes"),
    );
    expect(options["keyscale"]).toBe("A minor");
    expect(options["bpm"]).toBe("92.5");
    expect(options["timesignature"]).toBe("6/8");
  });

  it("does not invent anything when the prompt states nothing", async () => {
    const options = optionsOf(
      await argv(modelFor("audiocpp-ace-step"), "soft solo piano, sparse, intimate"),
    );
    expect(options["keyscale"]).toBeUndefined();
    expect(options["bpm"]).toBeUndefined();
    expect(options["timesignature"]).toBeUndefined();
  });

  it("leaves the value alone for a family with no such field", async () => {
    // Stable Audio has steps and guidance only: a key in the prompt is prose
    // there, and sending an option it does not read would be a silent no-op
    // dressed up as a setting.
    const options = optionsOf(
      await argv(modelFor("audiocpp-minimax-music3"), "warm pad, A minor, 80 BPM, 3/4"),
    );
    expect(options["keyscale"]).toBeUndefined();
    expect(options["bpm"]).toBeUndefined();
    expect(options["timesignature"]).toBeUndefined();
  });

  it("gives way to an explicit request option", async () => {
    const cmd = await argv(
      modelFor("audiocpp-ace-step"),
      "soft piano, A minor, 80 BPM",
      { keyscale: "F# major", bpm: "70" },
    );
    const options = optionsOf(cmd);
    expect(options["keyscale"]).toBe("F# major");
    expect(options["bpm"]).toBe("70");
  });

  it("still sends the prompt itself, which is what a family without the fields reads", async () => {
    const cmd = await argv(modelFor("audiocpp-minimax-music3"), "warm pad, A minor, 80 BPM");
    expect(after(cmd, "--text")).toBe("warm pad, A minor, 80 BPM");
  });
});
