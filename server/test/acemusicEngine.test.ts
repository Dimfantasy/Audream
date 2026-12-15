import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Config, setConfig } from "../src/config.js";
import {
  ACEMUSIC_ENGINE_BUILDS,
  ACEMUSIC_ENGINE_REPO,
  DEFAULT_ACEMUSIC_BUILD,
  ACEMUSIC_CUDA_DRIVER,
  acemusicBuildBinary,
  acemusicBuildById,
  acemusicBuildDir,
  acemusicEngineDir,
  acemusicEngineState,
  chooseAcemusicBuild,
} from "../src/models/acemusicEngine.js";

/**
 * The engine's two builds, their folder layout and the half-installed state.
 * Nothing here talks to GitHub — `withLatest: false` keeps the tests offline.
 */
describe("acemusic engine", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "audream-acemusic-engine-"));
    process.env.AUDREAM_DATA_DIR = dataDir;
    setConfig(new Config());
  });

  afterEach(() => {
    delete process.env.AUDREAM_DATA_DIR;
  });

  it("publishes Vulkan and CUDA builds with distinct assets", () => {
    expect(ACEMUSIC_ENGINE_BUILDS.map((build) => build.id)).toEqual(["vulkan", "cuda13"]);
    expect(new Set(ACEMUSIC_ENGINE_BUILDS.map((build) => build.asset)).size).toBe(2);
    expect(DEFAULT_ACEMUSIC_BUILD).toBe("vulkan");
    expect(acemusicBuildById("nope").id).toBe(DEFAULT_ACEMUSIC_BUILD);
    expect(ACEMUSIC_ENGINE_REPO).toBe("Dimfantasy/acemusic.cpp-windows");
  });

  it("keeps each downloaded build under its own builds/<id> folder", () => {
    expect(acemusicBuildDir("vulkan")).toBe(join(acemusicEngineDir(), "builds", "vulkan"));
    expect(acemusicBuildBinary("cuda13")).toBe(
      join(acemusicBuildDir("cuda13"), "am-server.exe"),
    );
  });

  it("reports an installed build with its marker version", async () => {
    const dir = acemusicBuildDir("vulkan");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "am-server.exe"), "stub", "utf8");
    writeFileSync(
      join(dir, "installed.json"),
      JSON.stringify({ tag: "v1", asset: "x.zip", backend: "vulkan+cpu", installed_at: "" }),
      "utf8",
    );
    const state = await acemusicEngineState({ withLatest: false });
    expect(state.installed).toBe(true);
    const vulkan = state.builds.find((build) => build.id === "vulkan");
    expect(vulkan?.present).toBe(true);
    expect(vulkan?.partial).toBe(false);
    expect(vulkan?.version).toBe("v1");
    expect(state.builds.find((build) => build.id === "cuda13")?.present).toBe(false);
  });

  it("picks the CUDA build only when the driver can load it, falling back to Vulkan", () => {
    mkdirSync(acemusicBuildDir("vulkan"), { recursive: true });
    mkdirSync(acemusicBuildDir("cuda13"), { recursive: true });
    writeFileSync(acemusicBuildBinary("vulkan"), "stub", "utf8");
    writeFileSync(acemusicBuildBinary("cuda13"), "stub", "utf8");

    expect(chooseAcemusicBuild({ driverCuda: ACEMUSIC_CUDA_DRIVER })?.id).toBe("cuda13");
    expect(chooseAcemusicBuild({ driverCuda: 12.4 })?.id).toBe("vulkan");
    expect(chooseAcemusicBuild({ driverCuda: null })?.id).toBe("cuda13");
  });

  it("calls a folder with files but no am-server.exe half done", async () => {
    const dir = acemusicBuildDir("cuda13");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "ggml-cuda.dll"), "stub", "utf8");
    const state = await acemusicEngineState({ withLatest: false });
    const cuda = state.builds.find((build) => build.id === "cuda13");
    expect(cuda?.present).toBe(false);
    expect(cuda?.partial).toBe(true);
    expect(cuda?.version).toBeNull();
  });

  it("reads a marker written with a UTF-8 BOM", async () => {
    const dir = acemusicBuildDir("vulkan");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "am-server.exe"), "stub", "utf8");
    writeFileSync(
      join(dir, "installed.json"),
      "\uFEFF" +
        JSON.stringify({ tag: "v1", asset: "x.zip", backend: "vulkan+cpu", installed_at: "" }),
      "utf8",
    );
    const state = await acemusicEngineState({ withLatest: false });
    expect(state.builds.find((build) => build.id === "vulkan")?.version).toBe("v1");
  });
});
