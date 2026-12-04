import { describe, expect, it } from "vitest";

import { HF_HOST, HF_MIRROR_HOST, weightsUrl } from "../src/models/hubSource.js";
import {
  alternatePackageUrls,
  NATIVE_PACKAGE_REPO,
  NATIVE_PACKAGE_REPO_MS,
  nativePackageHosts,
} from "../src/models/yue2Native.js";

/**
 * The 7.7 GB native package used to live on huggingface.co only, and the
 * download ignored the download-source setting entirely: a machine on 魔搭
 * (which is what a China-side install picks) went at an origin it cannot
 * reach, and the progress bar sat at 0% until it timed out. Then the mirror
 * host went first for that preference, which worked but was the slow route.
 *
 * Now the same two files also sit on ModelScope, published by this project,
 * so the preference means what it says — and the other two sources stay behind
 * it as retries.
 */
describe("native package hosts", () => {
  it("puts the ModelScope copy first when the source is ModelScope", () => {
    const hosts = nativePackageHosts("modelscope");
    expect(hosts[0]!.source).toBe("modelscope");
    expect(hosts[0]!.repo).toBe(NATIVE_PACKAGE_REPO_MS);
    expect(hosts[0]!.host).toBeNull();
    expect(hosts.slice(1).map((h) => h.host)).toEqual([HF_MIRROR_HOST, HF_HOST]);
  });

  it("tries the origin first otherwise, with the mirror and ModelScope behind it", () => {
    const hf = nativePackageHosts("hf");
    expect(hf.map((h) => h.host)).toEqual([HF_HOST, HF_MIRROR_HOST, null]);
    expect(hf.map((h) => h.repo)).toEqual([
      NATIVE_PACKAGE_REPO,
      NATIVE_PACKAGE_REPO,
      NATIVE_PACKAGE_REPO_MS,
    ]);

    const mirrored = nativePackageHosts("hf-mirror");
    expect(mirrored.map((h) => h.host)).toEqual([HF_MIRROR_HOST, HF_HOST, null]);
  });

  it("keeps a URL for every source, whichever one a file is fetched from", () => {
    for (const host of nativePackageHosts("modelscope")) {
      const url = weightsUrl(host, "YuE2-3B-Q8_0.gguf");
      expect(url.endsWith("YuE2-3B-Q8_0.gguf")).toBe(true);
    }
  });
});

describe("alternatePackageUrls", () => {
  const name = "YuE2-Vae-F32.gguf";

  it("offers every other source, in preference order, never the one that failed", () => {
    const hosts = nativePackageHosts("modelscope");
    const tried = weightsUrl(hosts[0]!, name);
    const alternates = alternatePackageUrls(name, tried, hosts);
    expect(alternates).toEqual([
      `${HF_MIRROR_HOST}/${NATIVE_PACKAGE_REPO}/resolve/main/${name}`,
      `${HF_HOST}/${NATIVE_PACKAGE_REPO}/resolve/main/${name}`,
    ]);
    expect(alternates).not.toContain(tried);
  });

  it("still offers ModelScope when the Hugging Face copy is the one that failed", () => {
    const hosts = nativePackageHosts("hf");
    const tried = weightsUrl(hosts[0]!, name);
    const alternates = alternatePackageUrls(name, tried, hosts);
    expect(alternates.at(-1)).toContain("modelscope.cn");
    expect(alternates.at(-1)).toContain(NATIVE_PACKAGE_REPO_MS);
  });

  it("returns nothing when the tried URL is the only source", () => {
    const hosts = nativePackageHosts("modelscope").slice(0, 1);
    const tried = weightsUrl(hosts[0]!, name);
    expect(alternatePackageUrls(name, tried, hosts)).toEqual([]);
  });
});
