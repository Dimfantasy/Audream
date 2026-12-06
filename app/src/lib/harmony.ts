/**
 * The chord plan the composer is held to, as the composer screen offers it.
 *
 * The engine's own shape is per-section chord lists plus three strengths, and
 * it only ever constrains chord *symbols* — where a symbol stands, how often it
 * is written and every note stay the planner's. That is what makes this move
 * the arrangement without touching the tune.
 *
 * A listener cannot type `Fm Db Ab Eb`, so the screen offers the same idea the
 * other way round: a named progression (a few degrees of the scale), and the
 * strengths as sliders. The raw chord rows are still there behind "custom" for
 * anyone who wants them.
 */

export interface HarmonyRequest {
  /** Section name (as the plan's `% name` line spells it, lower case) to the
   *  chord symbols it cycles. `"*"` covers sections without a list of their
   *  own. */
  chords?: Record<string, string[]>;
  /** Logits against a chord heard among the recent changes being written
   *  again — the "one progression over the whole song" loop. */
  strength?: number;
  /** Logits for a chord root outside the key the plan is in. */
  outside_bonus?: number;
  /** Logits against a section opening on the previous section's chords. */
  section_strength?: number;
  /** Section names the plan must write, in order. */
  follow?: string[];
}

/** No progression at all: the composer walks its own harmony. */
export const HARMONY_NONE = "none";
/** The id that reveals the raw chord rows. */
export const HARMONY_CUSTOM = "custom";

/**
 * Progressions in plain language.
 *
 * The chords are written in C major, so picking one puts the piece in that key
 * — which is the point: a named progression has to resolve to real symbols, and
 * "in C" is the only thing a listener can be given without a theory lesson. The
 * degrees are shown next to it for anyone who reads them.
 */
export const HARMONY_PRESETS = [
  { id: "warm", label: "温柔抒情", degrees: "1-5-6-4", chords: ["C", "G", "Am", "F"] },
  { id: "folk", label: "叙事民谣", degrees: "6-4-1-5", chords: ["Am", "F", "C", "G"] },
  { id: "bright", label: "明亮流行", degrees: "4-5-3-6", chords: ["F", "G", "Em", "Am"] },
  { id: "moody", label: "忧郁小调", degrees: "6-5-4-3", chords: ["Am", "G", "F", "E"] },
  // The long one: eight bars that turn over twice, so a section made of it has
  // somewhere to go instead of repeating four bars until the section ends.
  {
    id: "canon",
    label: "卡农进行",
    degrees: "1-5-6-3-4-1-4-5",
    chords: ["C", "G", "Am", "Em", "F", "C", "F", "G"],
  },
  // Sixties pop and the jazz turnaround: the two other shapes a listener is
  // most likely to have in their ear without being able to name them.
  { id: "sixties", label: "六十年代", degrees: "1-6-4-5", chords: ["C", "Am", "F", "G"] },
  { id: "turnaround", label: "爵士收尾", degrees: "2-5-1-6", chords: ["Dm", "G", "C", "Am"] },
] as const;

export function presetById(id: string): (typeof HARMONY_PRESETS)[number] | null {
  return HARMONY_PRESETS.find((preset) => preset.id === id) ?? null;
}

/** Which preset a plan's verse chords came from, for reopening a past take. */
export function presetIdFromChords(chords: Record<string, string[]> | null | undefined): string {
  const verse = chords?.["verse"];
  if (!verse?.length) return HARMONY_NONE;
  const match = HARMONY_PRESETS.find(
    (preset) =>
      preset.chords.length === verse.length &&
      preset.chords.every((symbol, index) => symbol === verse[index]),
  );
  return match ? match.id : HARMONY_CUSTOM;
}

/** The section kinds the composer writes after `%`, in the order a plan uses. */
const SECTION_WORDS = ["verse", "chorus", "bridge", "intro", "outro", "interlude"] as const;

function sectionKind(label: string): string | null {
  const words = label.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (words.includes("pre") && words.includes("chorus")) return "pre-chorus";
  return SECTION_WORDS.find((word) => words.includes(word)) ?? null;
}

/**
 * The section order the lyrics ask for, as `follow` wants it.
 *
 * Only the tags matter — `[Verse 1]` and `[verse]` are the same section kind,
 * which is what the composer writes after `%`. Repeats are kept (a song really
 * does go verse, chorus, verse), a run of the same kind is not.
 */
export function sectionOrderFromLyrics(lyrics: string): string[] {
  const order: string[] = [];
  for (const line of lyrics.split(/\r?\n/)) {
    const tag = /^\s*\[([^\]]{1,40})\]\s*$/.exec(line);
    if (!tag) continue;
    const kind = sectionKind(tag[1]!);
    if (kind && order[order.length - 1] !== kind) order.push(kind);
  }
  return order;
}

/** A row's chords, as typed: spaces or commas. */
function splitSymbols(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((symbol) => symbol.trim())
    .filter(Boolean);
}

export interface HarmonySettings {
  preset: string;
  customChords: Record<string, string>;
  chordVariety: number;
  outsideChords: number;
  sectionStrength: number;
  followSections: boolean;
  lyrics: string;
}

/**
 * The plan the request should carry, or null when the screen asks for nothing.
 *
 * A preset fills the verse and the chorus and leaves the intro and the outro to
 * the composer — an intro that opens on the same four bars the chorus ends on
 * is how a piece starts sounding like one loop.
 */
export function buildHarmony(settings: HarmonySettings): HarmonyRequest | null {
  const chords: Record<string, string[]> = {};
  if (settings.preset === HARMONY_CUSTOM) {
    for (const [name, text] of Object.entries(settings.customChords)) {
      const symbols = splitSymbols(text);
      if (symbols.length) chords[name] = symbols;
    }
  } else {
    const preset = presetById(settings.preset);
    if (preset) {
      chords["verse"] = [...preset.chords];
      chords["chorus"] = [...preset.chords];
    }
  }
  const plan: HarmonyRequest = {};
  if (Object.keys(chords).length) plan.chords = chords;
  if (settings.chordVariety > 0) plan.strength = settings.chordVariety;
  if (settings.outsideChords > 0) plan.outside_bonus = settings.outsideChords;
  if (settings.sectionStrength > 0) plan.section_strength = settings.sectionStrength;
  if (settings.followSections) {
    const order = sectionOrderFromLyrics(settings.lyrics);
    plan.follow = order.length ? order : ["intro", "verse", "chorus", "outro"];
  }
  return Object.keys(plan).length ? plan : null;
}
