/**
 * How long a song should be, worked out from its lyrics.
 *
 * Some music families plan their own length (ACE-Step: a non-positive
 * `duration_sec` "lets the planner choose", and that is its default). Others
 * need a positive budget and have no way to derive one (MiniMax Music 3's
 * `duration_sec` is a positive AR frame budget, minimum 0.1s). For those, the
 * honest version of "auto" is: the words decide, not the user.
 *
 * This is an estimate, so it is built to err long. A render that comes back a
 * few seconds longer than the song ends on its own; a render whose budget ran
 * out ends mid-phrase, and nothing downstream can repair that. The numbers are
 * the usual shape of a pop song: an intro, one phrase per written line with a
 * breath between lines, a short break at each section marker, and an outro.
 *
 * Deliberately not a model call. Asking a language model how long the words
 * take would be a second job on the critical path, cost money for a request
 * that already works offline, and still only produce a guess — one with no
 * reproducible rule behind it, so the same lyrics could give a different
 * length twice.
 */

/** Seconds of a song that are not lyrics: intro and outro. */
const INTRO_S = 4.5;
const OUTRO_S = 5;
/** A sung syllable's share of the timeline, held notes included. ~2.7/s is a
 *  mid-tempo pop delivery; slower songs (the case where running out of budget
 *  hurts most) are covered by the gaps below rather than by a second rate. */
const SUNG_SYLLABLES_PER_SECOND = 2.7;
/** Breath and bar between two written lines. */
const LINE_GAP_S = 1.1;
/** Break at a section marker (`[Chorus]`) after the first one: the turnaround
 *  and fill that usually separate two parts of a song. */
const SECTION_BREAK_S = 2.5;
/** No song worth rendering is shorter than this, whatever the words. */
const MIN_S = 10;

/** `[Verse 1]`, `【副歌】` — structure, not words to sing. */
const SECTION_TAG = /\[[^\]]*\]|【[^】]*】/g;
/** Han, kana and hangul: one character is one syllable. */
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;

export interface LyricLengthInput {
  /** The words as the request carries them. Null/blank for an instrumental. */
  lyrics: string | null | undefined;
  /** The length to use when there are no words to measure — the model's own
   *  default. */
  fallbackS: number;
  /** The model's ceiling. The estimate never exceeds it. */
  maxS: number;
}

/**
 * Syllables in the words, near enough for a length budget.
 *
 * Latin script: one per vowel group, which beats one per word by a lot
 * ("morning" is two, "the" is one). CJK: one per character. Digits and
 * punctuation contribute nothing, which is the right answer for both.
 */
export function countSyllables(text: string): number {
  let syllables = 0;
  for (const word of text.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? []) {
    syllables += Math.max(1, word.match(/[aeiouy]+/g)?.length ?? 1);
  }
  for (const ch of text) if (CJK.test(ch)) syllables += 1;
  return syllables;
}

/**
 * Seconds this lyric sheet is likely to fill, clamped to the model's range.
 *
 * Returns `fallbackS` for words there are none of: an instrumental's length is
 * a production decision, and the model's measured default is the least
 * arbitrary one available.
 */
export function estimateSongLength({ lyrics, fallbackS, maxS }: LyricLengthInput): number {
  const text = (lyrics ?? "").replace(SECTION_TAG, " ").trim();
  const syllables = countSyllables(text);
  if (syllables < 3) return clamp(fallbackS, maxS);

  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const sections = (lyrics ?? "").match(SECTION_TAG)?.length ?? 0;
  const estimate =
    INTRO_S +
    OUTRO_S +
    syllables / SUNG_SYLLABLES_PER_SECOND +
    Math.max(0, lines.length - 1) * LINE_GAP_S +
    Math.max(0, sections - 1) * SECTION_BREAK_S;
  return clamp(estimate, maxS);
}

function clamp(seconds: number, maxS: number): number {
  // The floor is the short of MIN_S and the model's own ceiling: a model that
  // tops out below MIN_S must still be asked for something it can render.
  const floor = Math.min(MIN_S, maxS);
  const ceiling = Math.max(floor, maxS);
  // Half-second steps: a budget readout people can reason about, and one that
  // never looks more precise than the estimate is.
  return Math.min(ceiling, Math.max(floor, Math.round(seconds * 2) / 2));
}

export interface AutoDurationInput {
  /** The caller asked for "auto". */
  auto: boolean;
  /** The family's own way of doing it; null when the caller must state one. */
  mode: "engine" | "estimate" | null;
  /**
   * What a piece with no lyrics should last, from the catalogue — see
   * `ModelSpec.instrumental_default_s`. Absent on families where "auto" already
   * means something for an instrumental (yue2.cpp plans a score, so its length
   * follows the score).
   */
  instrumentalDefaultS?: number | null;
  lyrics?: string | null;
  /** The length to use when nothing else can supply one. */
  fallbackS: number;
  maxS: number;
}

/**
 * The length an "auto" request should ask for, or null to leave the field out
 * and let the engine plan.
 *
 * The rule that matters here is the instrumental one. Without lyrics there is
 * nothing to estimate from, and the two families answered that question badly
 * in opposite ways: ACE-Step, left to plan, returns a nine-second phrase; MiniMax,
 * which must be given a positive frame budget, fell back to its 20-second
 * default. Both read as "the render is broken" rather than "the piece is
 * short", so a model that has an instrumental default is asked for it outright.
 * With lyrics, nothing changes: the words still decide.
 */
export function autoTargetDuration({
  auto,
  mode,
  instrumentalDefaultS,
  lyrics,
  fallbackS,
  maxS,
}: AutoDurationInput): number | null {
  if (!auto || mode === null) return null;
  const instrumental = !(lyrics ?? "").replace(SECTION_TAG, "").trim();
  if (instrumental && typeof instrumentalDefaultS === "number" && instrumentalDefaultS > 0) {
    return clamp(instrumentalDefaultS, maxS);
  }
  if (mode === "estimate") return estimateSongLength({ lyrics, fallbackS, maxS });
  return null;
}
