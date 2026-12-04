import { describe, expect, it } from "vitest";

import { acceleratedUrl, DEFAULT_ACCELERATOR } from "../src/models/releaseInstall.js";

/**
 * The accelerator that ships with the app.
 *
 * A machine that cannot reach github.com still has to install its audio.cpp
 * runtime; the fallback link is built here, so the join has to be exact — one
 * slash, no double slash, and the official URL untouched in the middle.
 */
describe("acceleratedUrl", () => {
  const asset = "https://github.com/0xShug0/audio.cpp/releases/download/v0.9.7/x.zip";

  it("prefixes the official URL with the built-in accelerator by default", () => {
    expect(DEFAULT_ACCELERATOR).toBe("https://gh-proxy.com/");
    expect(acceleratedUrl(asset)).toBe(`https://gh-proxy.com/${asset}`);
  });

  it("adds the missing slash instead of doubling it", () => {
    expect(acceleratedUrl(asset, "https://gh-proxy.com")).toBe(`https://gh-proxy.com/${asset}`);
  });

  it("leaves the URL alone when there is no accelerator", () => {
    expect(acceleratedUrl(asset, "")).toBe(asset);
    expect(acceleratedUrl(asset, "   ")).toBe(asset);
  });
});
