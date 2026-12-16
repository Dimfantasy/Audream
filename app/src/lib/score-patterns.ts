/**
 * The score as patterns, and how edits go back into it.
 *
 * The music workbench's Pattern editor treats one `V:` block of generated ABC
 * as one loop-length pattern. The generated scores (ACE-Step and YuE2) are
 * regular: a header, then `% section` markers, then per voice a `V: Vocal` /
 * `V: Ins` line followed by a few bars of melody. This module reads that shape
 * into voices + patterns for the roll, and writes edited blocks back while
 * leaving every other byte of the score alone.
 *
 * What is deliberately *not* general ABC:
 *  - a pattern is a full-line `V:` block; inline `[V:]` inside a music line is
 *    read for its notes (they stay in the enclosing block's voice) and does not
 *    split the block;
 *  - a pattern's music lines must be contiguous (no blank line or field line
 *    inside a block);
 *  - a block's bars are `M:` bars, so a block that ends mid-bar is rounded to
 *    the nearest bar (and up when a note would fall outside);
 *  - chord symbols are re-emitted at the start of their bar, so a symbol that
 *    appeared mid-bar moves to the bar line when its block is edited;
 *  - the ABC format carries pitches, not velocities, so a re-parsed block gets
 *    the voice's default velocity again (0.8 for the first voice, 0.55 after).
 *
 * Those limits are reported to the caller; nothing here throws while reading.
 * The only errors are thrown by `applyPatternEdits`, as `PatternWriteError`
 * with `code: "overlap" | "invalid"` so the UI can explain what went wrong.
 */

import type { MidiNote } from "@/lib/midi";
import {
  applyAbcField,
  emptyVoiceState,
  newMusicContext,
  parseAbcField,
  parseMusicLine,
  parseVoiceDeclaration,
  spellAbcPitch,
  type AbcMeter,
  type AbcMusicContext,
} from "@/lib/abc";

/** One `V:` block, as the Pattern editor needs it. */
export interface ScorePatternInfo {
  /** Stable id (`p0`, `p1`, …) for the same score: sorted by voice then time. */
  id: string;
  /** The `V:` id, e.g. `Vocal` or `Ins`. */
  voice: string;
  /** Display name from `name="..."`, falling back to `snm` then the id. */
  voiceName: string;
  /** Index into `ScorePatternDoc.voices`. */
  voiceIndex: number;
  /** The `% section` marker this block sits under, or `Section 1`. */
  section: string;
  /** 0-based section ordinal, in score order. */
  sectionIndex: number;
  /** 0-based ordinal of this pattern within its voice (sorted by start). */
  index: number;
  /** 0-based bar where the pattern starts in its voice's timeline. */
  startBar: number;
  /** Bars the block spans; `durationS === bars * barSeconds`. */
  bars: number;
  /** Seconds from the voice's start. */
  startS: number;
  /** `bars` bars in seconds. */
  durationS: number;
  /** Notes in seconds, relative to `startS`. */
  notes: MidiNote[];
  /**
   * Bar-aligned chord symbols: `chords[bar]` is the symbol (or symbols,
   * space-joined for the rare bar with more than one) at that bar, `""` when
   * none. Length equals `bars`.
   */
  chords: string[];
}

/** Voice metadata from the `V:` declarations, in declaration order. */
export interface ScoreVoiceInfo {
  id: string;
  name: string;
  short: string | null;
}

export interface ScorePatternDoc {
  bpm: number;
  /** Normalised meter, e.g. `4/4`. */
  meter: string;
  /** Quarter-note beats per bar. */
  beatsPerBar: number;
  key: string;
  voices: ScoreVoiceInfo[];
  patterns: ScorePatternInfo[];
  totalBars: number;
  durationS: number;
}

/** Why a pattern edit could not be written back. */
export type PatternWriteErrorCode = "overlap" | "invalid";

/**
 * The one error `applyPatternEdits` throws.
 *
 * `overlap`: the notes for one pattern cannot fit a single ABC voice — either
 * two notes start together but end at different times, or one starts while
 * another is still sounding. Chords (same start *and* same end) are fine.
 *
 * `invalid`: a note is malformed (non-finite numbers, non-positive duration,
 * a negative start, or a pitch outside 0–127), or the block cannot be written.
 */
export class PatternWriteError extends Error {
  code: PatternWriteErrorCode;

  constructor(code: PatternWriteErrorCode, message?: string) {
    super(
      message ??
        (code === "overlap"
          ? "Notes overlap in a way one ABC voice cannot hold"
          : "The pattern cannot be written as ABC"),
    );
    this.name = "PatternWriteError";
    this.code = code;
  }
}

/* --------------------------------------------------------------- internals */

/** Grid resolution for edits: one tick is 1/16 of a quarter-note beat. */
const TICKS_PER_BEAT = 16;
/** Ticks in a whole note (4 quarter-note beats). */
const TICKS_PER_WHOLE = 64;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

interface SourceLine {
  text: string;
  eol: string;
}

interface VoiceDeclarationState {
  id: string;
  name: string | null;
  short: string | null;
}

interface RawBlock {
  voiceId: string;
  section: string;
  sectionIndex: number;
  musicLineIndices: number[];
  /** Header values in force when the block started; writeback uses these. */
  unit: number;
  key: string;
  meter: AbcMeter;
}

interface PatternInternal {
  info: ScorePatternInfo;
  voiceIndex: number;
  sourceOrder: number;
  startBeats: number;
  bars: number;
  barBeats: number;
  /** `L:` as a fraction of a whole note, in force when the block started. */
  unit: number;
  key: string;
  bpm: number;
  /** Chord symbols per bar, in source order, for re-emission. */
  chordByBar: string[][];
  musicLineIndices: number[];
}

interface AnalyzedScore {
  lines: SourceLine[];
  doc: ScorePatternDoc;
  patterns: PatternInternal[];
  bpm: number;
}

/** Split text into lines without losing the original line endings. */
function splitLines(text: string): SourceLine[] {
  const parts = text.split(/(\r\n|\n|\r)/);
  const lines: SourceLine[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const content = parts[i] ?? "";
    const eol = parts[i + 1] ?? "";
    if (content === "" && eol === "" && i >= parts.length - 1) break;
    lines.push({ text: content, eol });
  }
  return lines;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y > 0) {
    const next = x % y;
    x = y;
    y = next;
  }
  return x || 1;
}

/** Closest small fraction to a value; ABC units are small fractions. */
function rationalize(value: number, maxDenominator = 1024): { num: number; den: number } {
  let bestNum = Math.round(value);
  let bestDen = 1;
  let bestError = Math.abs(value - bestNum);
  if (bestError <= 1e-9) return { num: bestNum, den: 1 };
  for (let den = 1; den <= maxDenominator; den += 1) {
    const num = Math.round(value * den);
    const error = Math.abs(value - num / den);
    if (error <= 1e-9) return { num, den };
    if (error < bestError) {
      bestNum = num;
      bestDen = den;
      bestError = error;
    }
  }
  return { num: bestNum, den: bestDen };
}

/**
 * Length suffix for an integer number of grid ticks using the score's `L:`
 * unit: `C` (one unit), `C2`, `C/2`, `C3/2`, `C/4` — whatever the fraction is.
 */
function lengthSuffix(ticks: number, unit: number): string {
  // `unit` is a fraction of a whole note; a whole note is 64 ticks.
  const unitFraction = rationalize(unit);
  let num = ticks * unitFraction.den;
  let den = TICKS_PER_WHOLE * unitFraction.num;
  if (num <= 0 || den <= 0) return "";
  const divisor = gcd(num, den);
  num /= divisor;
  den /= divisor;
  if (den === 1) return num === 1 ? "" : String(num);
  if (num === 1) return `/${den}`;
  return `${num}/${den}`;
}

/** `4` → `4 beats`; used in error messages only. */
function beatText(ticks: number): string {
  return String(Math.round((ticks / TICKS_PER_BEAT) * 100) / 100);
}

/**
 * Read the score into its blocks. Language errors in the ABC are tolerated;
 * a score with no `K:` (so no body) yields no patterns.
 */
function analyzeScore(abc: string): AnalyzedScore {
  const lines = splitLines(abc);
  const ctx: AbcMusicContext = newMusicContext();
  const voices: VoiceDeclarationState[] = [];
  const voiceIndexById = new Map<string, number>();

  const registerVoice = (declaration: {
    id: string;
    name: string | null;
    short: string | null;
  }): number => {
    let index = voiceIndexById.get(declaration.id);
    if (index === undefined) {
      index = voices.length;
      voices.push({
        id: declaration.id,
        name: declaration.name || null,
        short: declaration.short || null,
      });
      voiceIndexById.set(declaration.id, index);
      return index;
    }
    const voice = voices[index]!;
    if (declaration.name) voice.name = declaration.name;
    if (declaration.short) voice.short = declaration.short;
    return index;
  };

  let inMusic = false;
  let sectionName = "Section 1";
  let sectionIndex = 0;
  let sawMarker = false;
  let sectionHasBlocks = false;
  let current: RawBlock | null = null;
  const blocks: RawBlock[] = [];

  const closeBlock = (): void => {
    current = null;
  };

  const openBlock = (voiceId: string): RawBlock => {
    const block: RawBlock = {
      voiceId,
      section: sectionName,
      sectionIndex,
      musicLineIndices: [],
      unit: ctx.unit,
      key: ctx.key,
      meter: ctx.meter,
    };
    blocks.push(block);
    current = block;
    return block;
  };

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const raw = lines[lineIndex]!.text;
    if (!raw.trim()) {
      closeBlock();
      continue;
    }
    // A full-line `%` comment: a header note before `K:`, a section marker
    // after it. (An empty `%` line ends the current block but names nothing.)
    if (raw.trimStart().startsWith("%")) {
      closeBlock();
      if (inMusic) {
        const label = raw.trimStart().slice(1).trim();
        if (label) {
          if (!sawMarker && !sectionHasBlocks) sectionIndex = 0;
          else sectionIndex += 1;
          sectionName = label;
          sawMarker = true;
          sectionHasBlocks = false;
        }
      }
      continue;
    }
    const field = parseAbcField(raw);
    if (field) {
      closeBlock();
      if (field.name === "V") {
        const declaration = parseVoiceDeclaration(field.value);
        registerVoice(declaration);
        ctx.voice = declaration.id;
        if (inMusic) openBlock(declaration.id);
      } else {
        applyAbcField(field.name, field.value, ctx);
        if (field.name === "K") inMusic = true;
      }
      continue;
    }
    // Music line.
    if (!inMusic) continue;
    const block = current ?? openBlock(ctx.voice);
    if (block.musicLineIndices.length === 0) sectionHasBlocks = true;
    block.musicLineIndices.push(lineIndex);
  }

  const bpm = ctx.bpm;
  const secondsPerBeat = 60 / bpm;
  const voiceAtBeats: number[] = voices.map(() => 0);
  const patterns: PatternInternal[] = [];
  let sourceOrder = 0;

  for (const block of blocks) {
    if (block.musicLineIndices.length === 0) continue;
    const voiceIndex = voiceIndexById.get(block.voiceId) ?? 0;
    const voice = voices[voiceIndex] ?? { id: block.voiceId, name: null, short: null };
    const blockCtx: AbcMusicContext = {
      unit: block.unit,
      key: block.key,
      meter: block.meter,
      bpm,
      voice: block.voiceId,
    };
    const state = emptyVoiceState(voiceIndex === 0 ? 0.8 : 0.55);
    for (const lineIndex of block.musicLineIndices) {
      parseMusicLine(lines[lineIndex]!.text, blockCtx, state);
    }

    const barBeats = block.meter.beatsPerBar;
    const quantise = (beats: number): number =>
      Math.round(beats * TICKS_PER_BEAT) / TICKS_PER_BEAT;

    const notes: MidiNote[] = [];
    let noteEndBeats = 0;
    for (const event of state.notes) {
      const start = quantise(event.startBeats);
      let end = quantise(event.startBeats + event.durationBeats);
      // A sub-tick note must not vanish; give it one grid tick.
      if (end <= start) end = start + 1 / TICKS_PER_BEAT;
      noteEndBeats = Math.max(noteEndBeats, end);
      notes.push({
        note: clamp(Math.round(event.note), 0, 127),
        velocity: event.velocity,
        // Not rounded in seconds: `(startS + start_s) * bpm / 60` has to land
        // back on the same 1/16-beat tick, and the roll works in seconds.
        start_s: start * secondsPerBeat,
        duration_s: (end - start) * secondsPerBeat,
      });
    }
    notes.sort((a, b) => a.start_s - b.start_s || a.note - b.note);

    // Bars: round the block's own length to the nearest bar, but grow to a
    // whole bar when a note runs past that rounded end.
    const rawEndBeats = state.atBeats;
    let bars = Math.max(1, Math.round(rawEndBeats / barBeats));
    const neededBars = Math.ceil(noteEndBeats / barBeats - 1e-9);
    if (neededBars > bars) bars = neededBars;

    // Chord symbols are reported per bar and re-emitted at the bar's start,
    // so a symbol written mid-bar keeps its bar (and moves to the bar line).
    const chordByBar: string[][] = Array.from({ length: bars }, () => []);
    for (const mark of state.chordMarks) {
      let bar = Math.floor(mark.atBeats / barBeats + 1e-6);
      bar = clamp(bar, 0, bars - 1);
      chordByBar[bar]!.push(mark.symbol);
    }

    const startBeats = voiceAtBeats[voiceIndex] ?? 0;
    const startBar = Math.round(startBeats / barBeats);
    const patternBeats = bars * barBeats;
    voiceAtBeats[voiceIndex] = startBeats + patternBeats;

    const startS = startBeats * secondsPerBeat;
    const durationS = patternBeats * secondsPerBeat;
    sourceOrder += 1;

    patterns.push({
      info: {
        id: "",
        voice: block.voiceId,
        voiceName: voice.name || voice.short || voice.id,
        voiceIndex,
        section: block.section,
        sectionIndex: block.sectionIndex,
        index: 0,
        startBar,
        bars,
        startS,
        durationS,
        notes,
        chords: chordByBar.map((symbols) => symbols.join(" ")),
      },
      voiceIndex,
      sourceOrder,
      startBeats,
      bars,
      barBeats,
      unit: block.unit,
      key: block.key,
      bpm,
      chordByBar,
      musicLineIndices: block.musicLineIndices,
    });
  }

  // Voices first, then time, then source order: stable ids for the same score.
  patterns.sort(
    (a, b) =>
      a.info.voiceIndex - b.info.voiceIndex ||
      a.startBeats - b.startBeats ||
      a.sourceOrder - b.sourceOrder,
  );
  const perVoice: number[] = voices.map(() => 0);
  patterns.forEach((pattern, position) => {
    pattern.info.id = `p${position}`;
    const ordinal = perVoice[pattern.info.voiceIndex] ?? 0;
    pattern.info.index = ordinal;
    perVoice[pattern.info.voiceIndex] = ordinal + 1;
  });

  const publicVoices: ScoreVoiceInfo[] = voices.map((voice) => ({
    id: voice.id,
    name: voice.name || voice.short || voice.id,
    short: voice.short,
  }));
  const totalBars = patterns.reduce(
    (max, pattern) => Math.max(max, pattern.info.startBar + pattern.bars),
    0,
  );
  const doc: ScorePatternDoc = {
    bpm,
    meter: `${ctx.meter.numer}/${ctx.meter.denom}`,
    beatsPerBar: ctx.meter.beatsPerBar,
    key: ctx.key,
    voices: publicVoices,
    patterns: patterns.map((pattern) => pattern.info),
    totalBars,
    durationS: totalBars * ctx.meter.beatsPerBar * secondsPerBeat,
  };

  return { lines, doc, patterns, bpm };
}

/* --------------------------------------------------------------- reading */

/**
 * Read a score as voices + patterns for the Pattern editor.
 *
 * Every non-empty full-line `V:` block after `K:` is one pattern, in the
 * section named by the most recent full-line `% comment` after `K:` (header
 * comments before `K:` are not sections; no marker at all gives `Section 1`).
 * Patterns are sorted by voice (declaration order) then start time, and their
 * ids are `p0…pN` in that order. Notes are quantised to 1/16 of a beat, the
 * same grid the roll edits on; `notes` are relative to `startS`. This never
 * throws on malformed ABC — unreadable parts are simply skipped.
 */
export function parseScorePatterns(abc: string): ScorePatternDoc {
  try {
    return analyzeScore(abc).doc;
  } catch {
    // Reading must not take the editor down: an unparseable score is shown as
    // an empty one, and the score panel remains the place to read it raw.
    return {
      bpm: 120,
      meter: "4/4",
      beatsPerBar: 4,
      key: "C",
      voices: [],
      patterns: [],
      totalBars: 0,
      durationS: 0,
    };
  }
}

/* --------------------------------------------------------------- writing */

/**
 * Serialise one pattern's notes into the music line of a block.
 *
 * Starts and ends snap to 1/16 beat; notes are clipped to the pattern's bars.
 * Simultaneous notes that share a start and end become an ABC chord (`[CEG]`);
 * a note crossing a bar line is split and tied (`C4-|C4`); everything else is
 * rests and notes in the score's `L:` unit, with pitches spelled for the key.
 * Throws `PatternWriteError` when the notes cannot be a single voice or are
 * malformed.
 */
function serializePattern(notes: MidiNote[], pattern: PatternInternal): string {
  const { info, bars, barBeats, unit, key, chordByBar, bpm } = pattern;
  const label = `Pattern ${info.id} (${info.voice}, bar ${info.startBar + 1})`;
  const beatsPerSecond = bpm / 60;
  const barTicks = Math.round(barBeats * TICKS_PER_BEAT);
  if (!(barTicks > 0)) {
    throw new PatternWriteError("invalid", `${label}: the score's meter has no usable bar length`);
  }
  const patternTicks = bars * barTicks;

  interface PlacedNote {
    startTick: number;
    endTick: number;
    pitch: number;
  }
  const placed: PlacedNote[] = [];
  for (let index = 0; index < notes.length; index += 1) {
    const note = notes[index];
    const position = `${label}: note ${index + 1}`;
    if (!note || typeof note !== "object") {
      throw new PatternWriteError("invalid", `${position} is not a note`);
    }
    const pitch = note.note;
    const startS = note.start_s;
    const durationS = note.duration_s;
    if (typeof pitch !== "number" || !Number.isFinite(pitch)) {
      throw new PatternWriteError("invalid", `${position} has no usable pitch`);
    }
    if (typeof startS !== "number" || !Number.isFinite(startS)) {
      throw new PatternWriteError("invalid", `${position} has no usable start time`);
    }
    if (typeof durationS !== "number" || !Number.isFinite(durationS) || durationS <= 0) {
      throw new PatternWriteError("invalid", `${position} has no positive length`);
    }
    if (startS < -1e-9) {
      throw new PatternWriteError("invalid", `${position} starts before the pattern`);
    }
    const roundedPitch = Math.round(pitch);
    if (roundedPitch < 0 || roundedPitch > 127) {
      throw new PatternWriteError("invalid", `${position} is outside the MIDI range (0–127)`);
    }
    const startBeats = Math.max(0, startS * beatsPerSecond);
    const endBeats = Math.max(0, (startS + durationS) * beatsPerSecond);
    let startTick = clamp(Math.round(startBeats * TICKS_PER_BEAT), 0, patternTicks);
    let endTick = clamp(Math.round(endBeats * TICKS_PER_BEAT), 0, patternTicks);
    if (endTick <= startTick) {
      // Entirely past the pattern end: clipped away. A note that does sit
      // inside but is shorter than half a tick still gets one tick.
      if (startTick >= patternTicks) continue;
      endTick = startTick + 1;
    }
    placed.push({ startTick, endTick, pitch: roundedPitch });
  }

  // Group by start. Same start + same end is a chord; same start + different
  // ends cannot be written in one voice.
  interface Event {
    startTick: number;
    endTick: number;
    pitches: number[];
  }
  const byStart = new Map<number, Event>();
  for (const note of placed) {
    const group = byStart.get(note.startTick);
    if (!group) {
      byStart.set(note.startTick, {
        startTick: note.startTick,
        endTick: note.endTick,
        pitches: [note.pitch],
      });
      continue;
    }
    if (group.endTick !== note.endTick) {
      throw new PatternWriteError(
        "overlap",
        `${label}: two notes start at beat ${beatText(note.startTick)} but end at beats ${beatText(group.endTick)} and ${beatText(note.endTick)}. One ABC voice can only hold a chord whose notes share a start and a length.`,
      );
    }
    group.pitches.push(note.pitch);
  }
  const events = [...byStart.values()].sort((a, b) => a.startTick - b.startTick);
  for (const event of events) event.pitches.sort((a, b) => a - b);
  let previousEnd = -1;
  for (const event of events) {
    if (event.startTick < previousEnd) {
      throw new PatternWriteError(
        "overlap",
        `${label}: a note starts at beat ${beatText(event.startTick)} while a previous note is still sounding until beat ${beatText(previousEnd)}. Shorten, move, or align the notes so one ABC voice can hold them (chords must start and end together).`,
      );
    }
    previousEnd = event.endTick;
  }

  const rest = (ticks: number): string => `z${lengthSuffix(ticks, unit)}`;
  const pieces: string[] = [];
  let eventIndex = 0;
  for (let bar = 0; bar < bars; bar += 1) {
    const barStart = bar * barTicks;
    const barEnd = barStart + barTicks;
    let out = "";
    for (const symbol of chordByBar[bar] ?? []) out += `"${symbol}"`;
    let cursor = barStart;
    while (eventIndex < events.length && events[eventIndex]!.endTick <= barStart) {
      eventIndex += 1;
    }
    for (let i = eventIndex; i < events.length; i += 1) {
      const event = events[i]!;
      if (event.startTick >= barEnd) break;
      const segmentStart = Math.max(event.startTick, barStart);
      const segmentEnd = Math.min(event.endTick, barEnd);
      if (segmentEnd <= segmentStart) continue;
      if (segmentStart > cursor) out += rest(segmentStart - cursor);
      const pitches =
        event.pitches.length > 1
          ? `[${event.pitches.map((pitch) => spellAbcPitch(pitch, key)).join("")}]`
          : spellAbcPitch(event.pitches[0]!, key);
      const tie = event.endTick > barEnd ? "-" : "";
      out += `${pitches}${lengthSuffix(segmentEnd - segmentStart, unit)}${tie}`;
      cursor = segmentEnd;
    }
    if (cursor < barEnd) out += rest(barEnd - cursor);
    out += "|";
    pieces.push(out);
  }
  return pieces.join("");
}

/**
 * Write edited pattern notes back into the score.
 *
 * `edits` maps a pattern id to its full note list (relative to the pattern
 * start, in seconds), as the roll holds it. Only the music lines of the edited
 * blocks are replaced; the header, `V:` declaration lines (including each
 * block's `V:` line), section comments, non-edited blocks, comments inside
 * other lines and chord symbols in other blocks stay byte-for-byte. The
 * edited block's own chord symbols are re-emitted at their bar starts.
 *
 * A pattern id that is not in the score is ignored. Unknown/malformed notes
 * throw `PatternWriteError("invalid")`; notes that cannot sit in one ABC voice
 * throw `PatternWriteError("overlap")`. The input score is never mutated, and
 * an `edits` map with no matching pattern returns the input unchanged.
 */
export function applyPatternEdits(abc: string, edits: Record<string, MidiNote[]>): string {
  if (!edits || typeof edits !== "object") return abc;
  const analysis = analyzeScore(abc);
  const replacements = new Map<number, { end: number; text: string }>();
  for (const pattern of analysis.patterns) {
    const edited = edits[pattern.info.id];
    if (edited === undefined) continue;
    if (!Array.isArray(edited)) {
      throw new PatternWriteError("invalid", `Pattern ${pattern.info.id} was given notes that are not a list`);
    }
    const text = serializePattern(edited, { ...pattern, bpm: analysis.bpm });
    const indices = pattern.musicLineIndices;
    if (indices.length === 0) continue;
    const first = indices[0]!;
    const last = indices[indices.length - 1]!;
    // The scan only ever appends contiguous music lines to a block.
    if (indices.some((value, offset) => value !== first + offset)) continue;
    if (replacements.has(first)) continue;
    replacements.set(first, { end: last, text });
  }
  if (replacements.size === 0) return abc;

  let out = "";
  let lineIndex = 0;
  while (lineIndex < analysis.lines.length) {
    const replacement = replacements.get(lineIndex);
    if (replacement) {
      // Keep the ending of the span's last line, so a trailing newline (or
      // its absence at end of file) is preserved.
      out += replacement.text + analysis.lines[replacement.end]!.eol;
      lineIndex = replacement.end + 1;
    } else {
      const line = analysis.lines[lineIndex]!;
      out += line.text + line.eol;
      lineIndex += 1;
    }
  }
  return out;
}
