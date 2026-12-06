import { describe, expect, it } from "vitest";

import { detachScript } from "../src/updateInstall.js";

const KEYS = {
  root: "D:\\Audream",
  relaunch: "D:\\Audream\\Audream.exe",
  versions: "D:\\Audream\\data\\versions",
  task: "AudreamUpdate-1750000000000",
};

const withSetup = (setup: string) => detachScript({ ...KEYS, setup });

describe("detachScript", () => {
  it("runs an installer it was given directly, unpacking only a zip", () => {
    const script = withSetup("D:\\Audream\\data\\updates\\0.6.8\\Audream_0.6.8_x64-setup.exe");
    expect(script).toContain("$setup = 'D:\\Audream\\data\\updates\\0.6.8\\Audream_0.6.8_x64-setup.exe'");
    // The unzip is guarded, so an exe goes straight to Start-Process.
    expect(script).toContain("if ($setup -like '*.zip')");
    expect(script).toContain("Start-Process -FilePath $setup -ArgumentList '/S'");
  });

  it("unpacks a zip asset and runs the installer inside it", () => {
    const script = withSetup("D:\\Audream\\data\\updates\\0.6.8\\Audream_0.6.8_x64-setup.zip");
    expect(script).toContain("Expand-Archive -LiteralPath $setup");
    expect(script).toContain("Get-ChildItem -LiteralPath $unpacked -Filter '*.exe' -Recurse");
    // The setup it finally runs is the unpacked one, not the zip.
    expect(script).toContain("Start-Process -FilePath $setup -ArgumentList '/S'");
  });

  it("unpacks before the uninstaller touches the install", () => {
    const script = withSetup("D:\\Audream\\data\\updates\\0.6.8\\Audream_0.6.8_x64-setup.zip");
    const unpack = script.indexOf("Expand-Archive");
    const uninstall = script.indexOf("uninstall.exe");
    expect(unpack).toBeGreaterThan(-1);
    expect(uninstall).toBeGreaterThan(unpack);
  });

  it("starts the app again when the zip cannot be read, instead of leaving it closed", () => {
    const script = withSetup("D:\\Audream\\data\\updates\\0.6.8\\Audream_0.6.8_x64-setup.zip");
    // The failure branch relaunches, drops the scheduled task and exits.
    const failure = script.slice(script.indexOf("if (-not $setup)"));
    expect(failure).toContain("Start-Process -FilePath 'D:\\Audream\\Audream.exe'");
    expect(failure).toContain("schtasks.exe /Delete");
    expect(failure).toContain("exit 1");
  });

  it("keeps the install directory out of the command as an NSIS switch", () => {
    const script = withSetup("D:\\Audream\\data\\updates\\0.6.8\\Audream_0.6.8_x64-setup.zip");
    expect(script).toContain("'/D=D:\\Audream'");
  });
});
