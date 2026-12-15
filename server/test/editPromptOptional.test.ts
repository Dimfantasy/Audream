import { describe, expect, it } from "vitest";

import { generateRequestSchema } from "../src/schemas.js";

/**
 * A request may run with no caption when it carries content of its own.
 *
 * Three things count as content: the sound being edited, a score to play, and
 * the lyrics to sing. Measured on a bright, bassless 3.5 s phrase, ACE-Step and
 * YuE2 both render a continuation with an empty caption, and the empty one is
 * the take that stays in the source's key — a written caption re-arranges the
 * piece around itself (A minor pulled to G major, +27 dB of bass that was never
 * there). YuE2 likewise sings a supplied ABC score with no caption (a four-bar
 * D-minor score rendered 20 s that stayed on D/F/A). A request with none of the
 * three still has nothing to go on and keeps the requirement.
 */

const SOURCE = "11111111-2222-3333-4444-555555555555";
const SCORE = "X:1\nM:4/4\nL:1/32\nQ:1/4=101\nK:Dm\nV:Ins\nZ|d'8f'4a'4a'8g'4|";

const parse = (body: Record<string, unknown>) => generateRequestSchema.safeParse(body);

const promptIssue = (body: Record<string, unknown>) =>
  parse(body).error?.issues.find((i) => i.path[0] === "prompt");

describe("a blank prompt", () => {
  it("is allowed when the request names a sound to edit", () => {
    for (const edit of ["extend", "cover", "repaint"] as const) {
      const result = parse({
        model: "audiocpp-ace-step-base",
        prompt: "",
        duration_s: 40,
        edit,
        source_sound_id: SOURCE,
        ...(edit === "repaint"
          ? { edit_options: { repaint_start_s: 1, repaint_end_s: 5 } }
          : {}),
      });
      expect(result.success, `${edit}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
    }
  });

  it("is allowed when the request carries a score", () => {
    const result = parse({ model: "hf-yue2-3b", prompt: "", score: SCORE, duration_s: 20, cot: "full" });
    expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
  });

  it("is allowed when the request carries lyrics", () => {
    const result = parse({
      model: "audiocpp-ace-step-base",
      prompt: "",
      lyrics: "[verse]\nsing this",
      duration_s: 20,
    });
    expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
  });

  it("is allowed when the request carries an arrangement plan", () => {
    const result = parse({
      model: "acemusic-v1-flash",
      prompt: "",
      plan: "bpm: 90\ncaption: a warm piano piece\nduration: 20",
      duration_s: 20,
    });
    expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
  });

  it("reads whitespace as blank in every one of those cases", () => {
    expect(parse({ model: "hf-yue2-3b", prompt: "  ", score: SCORE, duration_s: 20 }).success).toBe(true);
    expect(
      parse({
        model: "audiocpp-ace-step-base",
        prompt: "  ",
        lyrics: "[verse]\nwords",
        duration_s: 20,
      }).success,
    ).toBe(true);
  });

  it("is refused when there is nothing at all to go on", () => {
    const issue = promptIssue({ model: "audiocpp-ace-step-base", prompt: "", duration_s: 20 });
    expect(issue?.message).toMatch(/needs a prompt, an arrangement plan, a score or lyrics/i);
  });

  it("is refused with an empty score and empty lyrics", () => {
    const issue = promptIssue({
      model: "hf-yue2-3b",
      prompt: "  ",
      score: "   ",
      lyrics: "",
      duration_s: 20,
    });
    expect(issue).toBeDefined();
  });

  it("goes through unchanged when it does name a style", () => {
    const result = parse({
      model: "audiocpp-ace-step-base",
      prompt: "warm piano and soft strings",
      duration_s: 40,
      edit: "extend",
      source_sound_id: SOURCE,
    });
    expect(result.success).toBe(true);
    expect(result.data?.prompt).toBe("warm piano and soft strings");
  });
});
