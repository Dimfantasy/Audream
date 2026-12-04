/**
 * What a sound is called when the caller gave no name.
 *
 * The prompt used to be the name, cut at six *words* — which for Chinese, where
 * there are no spaces, was the entire 60-character sentence, and every row that
 * shows a name wrapped into three lines. Length is the bound now.
 */

import { describe, expect, it } from "vitest";

import { defaultName } from "../src/service.js";

describe("defaultName", () => {
  it("keeps a short prompt as it is", () => {
    expect(defaultName("雨声")).toBe("雨声");
    expect(defaultName("  warm  rain  ")).toBe("Warm rain");
  });

  it("caps a Chinese prompt at the character, since it has no spaces", () => {
    const prompt = "悄悄靠近的脚步声和细微的风声、布料摩擦的声音，还有远处隐约的雷声";
    const name = defaultName(prompt);
    expect(name.endsWith("…")).toBe(true);
    // 12 characters plus the ellipsis, not the whole sentence.
    expect(name.length).toBe(13);
    expect(name.startsWith("悄悄靠近")).toBe(true);
  });

  it("cuts a space-separated prompt at a word boundary", () => {
    expect(defaultName("Calm ambient piano, peaceful and soothing")).toBe("Calm ambient…");
  });

  it("falls back to a name rather than an empty string", () => {
    expect(defaultName("   ")).toBe("Untitled");
  });
});
