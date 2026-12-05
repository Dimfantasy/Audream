/**
 * OmniVoice's `instruct` vocabulary — the only words its loader accepts.
 *
 * Every other TTS family here reads `instruct` as free prose ("语速偏快，音调
 * 上扬"); OmniVoice does not: it parses the string into items from a closed
 * list and answers a 500 naming each word it did not know. The list is the
 * engine's own (audio.cpp 0.9.7, `unsupported OmniVoice instruct items`), and
 * these groups are exhaustive as far as the binary is concerned: gender, age,
 * pitch, accent, dialect and whisper, with one item allowed per group.
 *
 * Two rules come out of the engine: an English accent and a Chinese dialect
 * cannot be mixed, and two items from the same group conflict. The picker
 * enforces both by construction — one value per group — and `parse` keeps only
 * what the engine would accept, so a value typed elsewhere can never turn into
 * a 500.
 */

export interface InstructOption {
  /** What the reader sees. */
  label: string;
  /** What the engine reads. English for accents (the engine's own strings),
   *  Chinese for dialects, because that is how the loader lists them. */
  value: string;
}

export interface InstructGroup {
  key: "gender" | "age" | "pitch" | "accent" | "dialect" | "style";
  label: string;
  options: InstructOption[];
}

export const OMNIVOICE_INSTRUCT_GROUPS: InstructGroup[] = [
  {
    key: "gender",
    label: "性别",
    options: [
      { label: "男", value: "男" },
      { label: "女", value: "女" },
    ],
  },
  {
    key: "age",
    label: "年龄",
    options: [
      { label: "儿童", value: "儿童" },
      { label: "少年", value: "少年" },
      { label: "青年", value: "青年" },
      { label: "中年", value: "中年" },
      { label: "老年", value: "老年" },
    ],
  },
  {
    key: "pitch",
    label: "音调",
    options: [
      { label: "极低", value: "极低音调" },
      { label: "偏低", value: "低音调" },
      { label: "中等", value: "中音调" },
      { label: "偏高", value: "高音调" },
      { label: "极高", value: "极高音调" },
    ],
  },
  {
    key: "accent",
    label: "口音",
    options: [
      { label: "美音", value: "american accent" },
      { label: "英音", value: "british accent" },
      { label: "澳音", value: "australian accent" },
      { label: "加拿大", value: "canadian accent" },
      { label: "印度", value: "indian accent" },
      { label: "韩国", value: "korean accent" },
      { label: "葡萄牙", value: "portuguese accent" },
      { label: "俄语", value: "russian accent" },
      { label: "日语", value: "japanese accent" },
      { label: "中文口音", value: "chinese accent" },
    ],
  },
  {
    key: "dialect",
    label: "方言",
    options: [
      { label: "河南", value: "河南话" },
      { label: "陕西", value: "陕西话" },
      { label: "四川", value: "四川话" },
      { label: "贵州", value: "贵州话" },
      { label: "云南", value: "云南话" },
      { label: "桂林", value: "桂林话" },
      { label: "济南", value: "济南话" },
      { label: "石家庄", value: "石家庄话" },
      { label: "甘肃", value: "甘肃话" },
      { label: "宁夏", value: "宁夏话" },
      { label: "青岛", value: "青岛话" },
      { label: "东北", value: "东北话" },
    ],
  },
  {
    key: "style",
    label: "语气",
    options: [{ label: "耳语", value: "耳语" }],
  },
];

/** Every value the loader accepts, lower-cased for comparison. */
const BY_VALUE = new Map<string, { group: InstructGroup["key"]; option: InstructOption }>();
for (const group of OMNIVOICE_INSTRUCT_GROUPS) {
  for (const option of group.options) {
    BY_VALUE.set(option.value.toLowerCase(), { group: group.key, option });
  }
}

export type InstructPicks = Partial<Record<InstructGroup["key"], string>>;

/**
 * What a stored `instruct` means for OmniVoice.
 *
 * `picks` is one value per group — the engine's rule, applied by keeping the
 * last rather than failing. `unknown` is everything else, which the card shows
 * as ignored so a sentence written for another family is visible as such
 * instead of silently vanishing.
 */
export function parseOmniInstruct(text: string | null | undefined): {
  picks: InstructPicks;
  unknown: string[];
} {
  const picks: InstructPicks = {};
  const unknown: string[] = [];
  for (const raw of String(text ?? "").split(/[,，]/)) {
    const item = raw.trim();
    if (!item) continue;
    const hit = BY_VALUE.get(item.toLowerCase());
    if (!hit) {
      unknown.push(item);
      continue;
    }
    // Dialect and accent are mutually exclusive in the engine; picking one
    // clears the other rather than sending a pair it refuses.
    if (hit.group === "dialect") delete picks.accent;
    if (hit.group === "accent") delete picks.dialect;
    picks[hit.group] = hit.option.value;
  }
  return { picks, unknown };
}

/** Back to the string the engine parses: one item per group, comma-separated. */
export function formatOmniInstruct(picks: InstructPicks): string {
  return OMNIVOICE_INSTRUCT_GROUPS.map((group) => picks[group.key])
    .filter((value): value is string => Boolean(value))
    .join(", ");
}

/** The same text with everything OmniVoice does not know removed — what the
 *  request sends, so a stale value from another family cannot 500 the read. */
export function sanitizeOmniInstruct(text: string | null | undefined): string {
  return formatOmniInstruct(parseOmniInstruct(text).picks);
}
