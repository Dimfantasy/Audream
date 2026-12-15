import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Config, setConfig } from "../src/config.js";
import {
  DEFAULT_YUE2_BUILD,
  YUE2_ENGINE_BUILDS,
  YUE2_ENGINE_REPO,
  buildById,
  chooseBuild,
  chosenBinary,
  yue2BuildBinary,
  yue2BuildDir,
  yue2BundledBinary,
  yue2EngineDir,
  yue2EngineState,
} from "../src/models/yue2Engine.js";

/**
 * Both builds may be installed side by side, and the app picks one when it
 * starts — CUDA 13 when the driver can run it, else Vulkan, else the copy the
 * installer ships. That choice is what these tests pin down: it is the only
 * place a machine's driver decides which binary runs, and getting it wrong
 * means launching a DLL the card cannot load.
 *
 * Nothing here talks to GitHub — `withLatest: false` keeps the tests offline.
 */
function writeBuild(id: string, marker: Record<string, unknown> | null) {
  const dir = yue2BuildDir(id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "yue-server.exe"), "stub", "utf8");
  writeFileSync(join(dir, "runtime.json"), JSON.stringify({ backend: `${id}+cpu` }), "utf8");
  if (marker) writeFileSync(join(dir, "installed.json"), JSON.stringify(marker), "utf8");
}

describe("yue2 engine", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "audream-yue2-engine-"));
    process.env.AUDREAM_DATA_DIR = dataDir;
    setConfig(new Config());
  });

  afterEach(() => {
    delete process.env.AUDREAM_DATA_DIR;
  });

  it("publishes two builds with distinct assets, Vulkan as the default", () => {
    const assets = YUE2_ENGINE_BUILDS.map((build) => build.asset);
    expect(new Set(assets).size).toBe(assets.length);
    expect(YUE2_ENGINE_BUILDS.map((build) => build.id)).toEqual(["vulkan", "cuda13"]);
    expect(DEFAULT_YUE2_BUILD).toBe("vulkan");
  });

  it("falls back to the default build for an unknown or missing id", () => {
    expect(buildById("cuda13").id).toBe("cuda13");
    expect(buildById(null).id).toBe(DEFAULT_YUE2_BUILD);
    expect(buildById("nonsense").id).toBe(DEFAULT_YUE2_BUILD);
  });

  it("keeps each downloaded build in its own folder under the engine root", () => {
    expect(yue2BuildDir("cuda13")).toBe(join(yue2EngineDir(), "builds", "cuda13"));
    expect(yue2BuildBinary("vulkan")).toBe(join(yue2BuildDir("vulkan"), "yue-server.exe"));
    // The bundled copy stays flat at the root, where the installer writes it.
    expect(yue2BundledBinary()).toBe(join(yue2EngineDir(), "yue-server.exe"));
  });

  it("picks nothing when the machine has no engine at all", () => {
    expect(chooseBuild({ driverCuda: 13 })).toBeNull();
    expect(chosenBinary()).toBeNull();
  });

  it("runs the bundled build when that is all there is", () => {
    mkdirSync(yue2EngineDir(), { recursive: true });
    writeFileSync(yue2BundledBinary(), "stub", "utf8");
    const chosen = chooseBuild({ driverCuda: 12 });
    expect(chosen?.id).toBe("vulkan");
    expect(chosen?.bundled).toBe(true);
    expect(chosenBinary()).toBe(yue2BundledBinary());
  });

  it("prefers a downloaded CUDA build when the driver can run it", () => {
    writeBuild("cuda13", { tag: "v1", asset: "x.zip", backend: "cuda13+cpu", installed_at: "" });
    writeBuild("vulkan", { tag: "v1", asset: "y.zip", backend: "vulkan+cpu", installed_at: "" });
    expect(chooseBuild({ driverCuda: 13 })?.id).toBe("cuda13");
    expect(chosenBinary()).toBe(join(yue2BuildDir("cuda13"), "yue-server.exe"));
  });

  it("falls back to Vulkan when the driver is too old for CUDA 13", () => {
    writeBuild("cuda13", null);
    writeBuild("vulkan", null);
    expect(chooseBuild({ driverCuda: 12 })?.id).toBe("vulkan");
    // Not knowing the driver is not a reason to refuse CUDA: `null` means
    // nvidia-smi said nothing, and a machine with no NVIDIA card simply never
    // has the CUDA build installed.
    expect(chooseBuild({ driverCuda: null })?.id).toBe("cuda13");
  });

  it("reports both builds and which one is in use", async () => {
    mkdirSync(yue2EngineDir(), { recursive: true });
    writeFileSync(yue2BundledBinary(), "stub", "utf8");
    writeBuild("cuda13", { tag: "v1", asset: "x.zip", backend: "cuda13+cpu", installed_at: "" });
    const state = await yue2EngineState({ withLatest: false });
    expect(state.installed).toBe(true);
    expect(state.bundled).toBe(true);
    expect(state.builds.map((build) => [build.id, build.present])).toEqual([
      // The bundled copy at the root counts as the Vulkan build being there.
      ["vulkan", true],
      ["cuda13", true],
    ]);
    expect(state.builds.find((build) => build.bundled)?.id).toBe("vulkan");
    expect(state.builds.find((build) => build.active)?.id).toBe(state.active);
  });

  it("names the repository it installs from", () => {
    expect(YUE2_ENGINE_REPO).toBe("Dimfantasy/yue2.cpp-windows");
  });

  it("calls a folder with files but no exe half done, not missing", async () => {
    // An install that stopped halfway leaves a folder that looks installed to
    // anyone who opens it. Saying "not installed" there is what makes people
    // press download twice and see nothing change.
    const dir = yue2BuildDir("cuda13");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "ggml-cuda.dll"), "stub", "utf8");
    writeFileSync(join(dir, "installed.json"), JSON.stringify({ tag: "v1" }), "utf8");
    const state = await yue2EngineState({ withLatest: false });
    const cuda = state.builds.find((build) => build.id === "cuda13");
    expect(cuda?.present).toBe(false);
    expect(cuda?.partial).toBe(true);
    // A tag from an install that did not finish is not a version to compare.
    expect(cuda?.version).toBeNull();
    expect(state.builds.find((build) => build.id === "vulkan")?.partial).toBe(false);
  });

  it("reads a marker written with a UTF-8 BOM", async () => {
    // PowerShell's Get-Content/Set-Content round-trip writes a BOM, which
    // JSON.parse rejects; the build then looked "version unknown" and the
    // row offered 更新 forever, even at the newest tag.
    const dir = yue2BuildDir("cuda13");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "yue-server.exe"), "stub", "utf8");
    writeFileSync(
      join(dir, "installed.json"),
      "\uFEFF" +
        JSON.stringify({ tag: "v3", asset: "x.zip", backend: "cuda13+cpu", installed_at: "" }),
      "utf8",
    );
    const state = await yue2EngineState({ withLatest: false });
    expect(state.builds.find((build) => build.id === "cuda13")?.version).toBe("v3");
  });
});
