/**
 * The GitHub accelerator in front of a plugin's release link.
 *
 * This machine cannot reach github.com at a usable speed, and the accelerator
 * the user saves on the engine page is the one place that knows it. The rules
 * that matter: only GitHub links get wrapped (the model mirrors are not
 * GitHub), and `prefix + url` has to be exactly one link whether or not the
 * prefix was typed with a trailing slash.
 */

import { describe, expect, it } from "vitest";

import { acceleratedUrl } from "../src/plugins.js";

const RELEASE =
  "https://github.com/scragnog/HOT-Step-CPP/releases/download/v1.0.6/HOT-Step-CPP-v1.0.6-win-x64-cpu.zip";

describe("acceleratedUrl", () => {
  it("leaves the link alone when no accelerator is set", () => {
    expect(acceleratedUrl(RELEASE, "")).toBe(RELEASE);
    expect(acceleratedUrl(RELEASE, "   ")).toBe(RELEASE);
  });

  it("puts the accelerator in front of a GitHub release", () => {
    expect(acceleratedUrl(RELEASE, "https://gh-proxy.com/")).toBe(`https://gh-proxy.com/${RELEASE}`);
  });

  it("adds the slash the user forgot", () => {
    expect(acceleratedUrl(RELEASE, "https://gh-proxy.com")).toBe(`https://gh-proxy.com/${RELEASE}`);
  });

  it("does not wrap the model mirrors", () => {
    const ms = "https://modelscope.cn/models/HereIsMark/audio.cpp-gguf/resolve/master/RVC-GGUF/rvc-f16.gguf";
    const hf = "https://huggingface.co/scragnog/MOSS-Music-8B-Instruct-GGUF/resolve/main/moss-lm-q8_0.gguf";
    expect(acceleratedUrl(ms, "https://gh-proxy.com/")).toBe(ms);
    expect(acceleratedUrl(hf, "https://gh-proxy.com/")).toBe(hf);
  });

  it("leaves a link it cannot parse alone rather than making one up", () => {
    expect(acceleratedUrl("not a url", "https://gh-proxy.com/")).toBe("not a url");
  });
});
