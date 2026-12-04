/**
 * Designing a voice out of words.
 *
 * A designed voice is not a new kind of thing in Audream: audio.cpp's `vdes`
 * task renders a passage in a voice described in natural language, and what
 * comes back is a WAV like any other. So the flow is "design a sample, save it
 * as a cloning reference" — the voice it leaves behind is an ordinary clone
 * voice, usable by any family that reads a reference clip, exportable, and
 * convertible. What is unique to this file is the wording: the form's traits
 * become one instruction sentence, and the sentence is composed here so the
 * same answers always produce the same words (and so the UI, the API and the
 * notes on the saved voice cannot drift apart).
 *
 * The instruction is Chinese because that is what this app is written in and
 * what its models are picked for; `description` is free text and may be in any
 * language the checkpoint understands.
 */

import type { VoiceDesignRequest } from "../schemas.js";

/** The passage a designed voice reads. One script for everyone, so two
 *  designs can be compared by ear — and it is long enough (10–15s) to clone
 *  from, with questions, commas and a closing line rather than one flat
 *  sentence. */
export const DESIGN_SCRIPT =
  "你好，很高兴认识你。今天的天气不错，风里带着一点凉意。" +
  "你觉得我的声音怎么样？如果喜欢，就把我保存下来吧。";

const GENDER_WORDS: Record<string, string> = { male: "男声", female: "女声" };
// "暮年" is the word this app uses in the form; a model reads "老年" more
// reliably, so the instruction says what the model knows.
const AGE_WORDS: Record<string, string> = {
  child: "儿童",
  teen: "少年",
  young: "青年",
  adult: "壮年",
  senior: "老年",
};
const PITCH_WORDS: Record<string, string> = {
  low: "音调偏低",
  mid: "音调适中",
  high: "音调偏高",
};
const RATE_WORDS: Record<string, string> = {
  slow: "语速偏慢",
  normal: "语速适中",
  fast: "语速偏快",
};
const TONE_WORDS: Record<string, string> = {
  calm: "语气平静",
  warm: "语气温柔",
  lively: "语气活泼",
  steady: "语气沉稳",
  serious: "语气严肃",
  excited: "语气兴奋",
};

/** The same age, in the words this app's form uses: the instruction says
 *  "老年" because that is what a model reads reliably, while the UI offers
 *  "暮年" because that is the word a person picks. */
const AGE_DISPLAY: Record<string, string> = {
  child: "儿童",
  teen: "少年",
  young: "青年",
  adult: "壮年",
  senior: "暮年",
};

/** Used when every field is left open: a design with no instruction at all
 *  would be a random speaker, which is not a feature. */
const NEUTRAL = "自然、清晰、中性的声音，适合朗读";

/**
 * The one sentence `--instruct` is given.
 *
 * Traits read first, free text last: the checkpoints weigh the last clause
 * heavily, and the part a person wrote is the part they will judge the result
 * against.
 */
export function designInstruction(fields: VoiceDesignRequest): string {
  const traits = [
    GENDER_WORDS[fields.gender] ?? "",
    AGE_WORDS[fields.age] ?? "",
    fields.pitch ? PITCH_WORDS[fields.pitch] ?? "" : "",
    fields.rate ? RATE_WORDS[fields.rate] ?? "" : "",
    fields.tone ? TONE_WORDS[fields.tone] ?? "" : "",
  ].filter(Boolean);
  const description = fields.description.trim();
  if (!traits.length && !description) return `${NEUTRAL}。`;
  const head = traits.length ? `${traits.join("，")}。` : "";
  return description ? `${head}${description}` : head;
}

/** The same traits as a short line, for the voice's notes and the preview
 *  card — what was asked for, recorded next to what came out. */
export function designSummary(fields: VoiceDesignRequest): string {
  const traits = [
    GENDER_WORDS[fields.gender] ?? "",
    AGE_DISPLAY[fields.age] ?? "",
    fields.pitch ? PITCH_WORDS[fields.pitch] ?? "" : "",
    fields.rate ? RATE_WORDS[fields.rate] ?? "" : "",
    fields.tone ? TONE_WORDS[fields.tone] ?? "" : "",
  ].filter(Boolean);
  const description = fields.description.trim();
  return [traits.join(" · "), description].filter(Boolean).join("：");
}
