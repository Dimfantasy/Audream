/**
 * 歌词 → 音素：SVS 前端的第一半（另一半是 `parseAbcNotes` 读旋律）。
 *
 * 判据来自模型自己的 `phone_set.json`：中文每条是 `zh_<拼音><声调>`，英文每条
 * 是 `en_<ARPAbet><重音>`。所以这里检查的是「一个字一个音节」「一个英文词拆成
 * 它的几个音」「混写时两种都在、顺序不乱」，以及词典查不到的词要被报出来而不是
 * 悄悄丢掉——唱错词比拒绝更糟。
 */

import { describe, expect, it } from "vitest";

import { buildSingMetadata, singTokens } from "../src/audio/sing.js";

const tokens = async (lyrics: string) => (await singTokens(lyrics)).tokens;

describe("singTokens", () => {
  it("gives every Chinese character one pinyin syllable, neutral tone as 5", async () => {
    expect(await tokens("此刻记忆中的点滴")).toEqual([
      "zh_ci3",
      "zh_ke4",
      "zh_ji4",
      "zh_yi4",
      "zh_zhong1",
      "zh_de5",
      "zh_dian3",
      "zh_di1",
    ]);
    expect((await singTokens("此刻")).language).toBe("Chinese");
  });

  it("spells English words in ARPAbet with the stress the dictionary gives", async () => {
    expect(await tokens("hello world")).toEqual([
      "en_HH",
      "en_AH0",
      "en_L",
      "en_OW1",
      "en_W",
      "en_ER1",
      "en_L",
      "en_D",
    ]);
    expect((await singTokens("hello")).language).toBe("English");
  });

  it("keeps punctuation, | and line breaks out of the phonemes", async () => {
    expect(await tokens("Hello, world!")).toEqual(await tokens("hello world"));
    expect(await tokens("love | you")).toEqual(await tokens("love you"));
  });

  it("reads a contraction as the dictionary writes it", async () => {
    expect(await tokens("don't")).toEqual(["en_D", "en_OW1", "en_N", "en_T"]);
  });

  it("mixes the two languages in the order they are written", async () => {
    const mixed = await singTokens("把 love 唱给你听");
    expect(mixed.tokens.slice(0, 4)).toEqual(["zh_ba3", "en_L", "en_AH1", "en_V"]);
    expect(mixed.tokens.slice(4)).toEqual(["zh_chang4", "zh_gei3", "zh_ni3", "zh_ting1"]);
    // 五个汉字、三个音素：提示取多的那一边，音素本身已经说清语言了。
    expect(mixed.language).toBe("Chinese");
  });

  it("says which words it cannot pronounce instead of dropping them", async () => {
    const sung = await singTokens("soulx");
    expect(sung.tokens).toEqual([]);
    expect(sung.unknown).toEqual(["soulx"]);
    // 一个查不到的词不影响同一句里的其它词。
    const partial = await singTokens("love soulx you");
    expect(partial.unknown).toEqual(["soulx"]);
    expect(partial.tokens).toEqual(await tokens("love you"));
  });

  it("adds an ending the dictionary does not list", async () => {
    // The bases are entries, the inflections are not: `podcasts`, `podcasted`
    // and `reverber` all come out of the base plus the ending's own sounds.
    const podcast = ["en_P", "en_AO1", "en_D", "en_K", "en_AE2", "en_S", "en_T"];
    // A plural after a voiceless /t/ is /s/ …
    expect(await tokens("podcasts")).toEqual([...podcast, "en_S"]);
    // … and a past tense after /t/ is a syllable of its own.
    expect(await tokens("podcasted")).toEqual([...podcast, "en_IH0", "en_D"]);
    expect(await tokens("reverber")).toEqual([
      "en_R",
      "en_IY0",
      "en_V",
      "en_ER1",
      "en_B",
      "en_ER0",
    ]);
  });

  it("reads a number as the words for its digits", async () => {
    expect(await tokens("2024")).toEqual([
      ...(await tokens("two")),
      ...(await tokens("zero")),
      ...(await tokens("two")),
      ...(await tokens("four")),
    ]);
  });
});

describe("buildSingMetadata", () => {
  const notes = [60, 62].map((midi, i) => ({ midi, startS: i * 0.5, durS: 0.5 }));

  it("writes the language hint and one phoneme per note", () => {
    const sung = buildSingMetadata({
      tokens: ["en_HH", "en_OW1"],
      notes,
      lyrics: "hello world",
      referenceSeconds: 3,
      language: "English",
    });
    const target = JSON.parse(sung.target) as Array<Record<string, unknown>>;
    expect(target).toHaveLength(1);
    expect(target[0]!.language).toBe("English");
    expect(target[0]!.phoneme).toBe("<SP> en_HH en_OW1 <SP>");
    expect(target[0]!.note_pitch).toBe("0 60 62 0");
    const reference = JSON.parse(sung.reference) as Array<Record<string, unknown>>;
    expect(reference[0]!.language).toBe("English");
  });

  it("gives the reference segment its own language when its words are known", () => {
    const sung = buildSingMetadata({
      tokens: ["en_HH", "en_OW1"],
      notes,
      lyrics: "hello world",
      referenceSeconds: 3,
      referenceTokens: ["zh_ni3", "zh_hao3"],
      language: "English",
      referenceLanguage: "Chinese",
    });
    const reference = JSON.parse(sung.reference) as Array<Record<string, unknown>>;
    expect(reference[0]!.language).toBe("Chinese");
    expect(reference[0]!.phoneme).toBe("<SP> zh_ni3 zh_hao3 <SP>");
  });
});
