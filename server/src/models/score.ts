/**
 * Reading a score as time: how long a bar lasts, and cutting a score down to
 * the stretch of music a take actually contains.
 *
 * Kept apart from the engine that writes the score: the same rule is applied
 * when a take is rendered (yue2Native) and when a stored take is read back
 * (db), so an old take whose score outlasts its audio reads as the take it is,
 * without a migration or a rewritten library.
 */

/** How long one bar of a score lasts, from its own `M:` and `Q:` headers. */
export function barSecondsOf(abc: string): number | null {
  const meter = /^M:\s*(\d+)\s*\/\s*(\d+)/m.exec(abc);
  const tempo = /^Q:\s*(\d+)\s*\/\s*(\d+)\s*=\s*(\d+)/m.exec(abc);
  if (!meter || !tempo) return null;
  const barWhole = Number(meter[1]) / Number(meter[2]);
  const beatWhole = Number(tempo[1]) / Number(tempo[2]);
  const bpm = Number(tempo[3]);
  if (!barWhole || !beatWhole || !bpm) return null;
  // A bar is `barWhole` whole notes; one whole note lasts 60 / (bpm × beat).
  return barWhole * (60 / (bpm * beatWhole));
}

/** Whether a line is notes rather than a header, a comment or a field. */
function isMusicLine(text: string): boolean {
  return !/^%/.test(text) && !/^[A-Za-z]+:/.test(text);
}

/** How many bars a `|`-separated piece of an ABC line fills. */
function barsIn(piece: string): number {
  const rest = /^Z(\d*)$/.exec(piece.trim());
  if (rest) return rest[1] ? Number(rest[1]) : 1;
  return 1;
}

/**
 * Cut a score back to the music that was actually rendered.
 *
 * The engine treats a requested `duration` as "sing this much of the score": the
 * composition is whole, the render stops at the length asked for. So a 100 s
 * take could come back with a 130 s score beside it, and the score panel — which
 * reads the score, not the file — claimed a length the audio did not have. The
 * score is meant to describe the take, so the bars past the cut go with it.
 *
 * Whole bars only: a bar boundary is the smallest thing a score can end on, and
 * the last bar of a cut take is the one that was partly sung. Returns the score
 * unchanged when it already fits, or when it states no tempo to measure by.
 */
export function trimScoreToSeconds(abc: string, seconds: number): string {
  const barSeconds = barSecondsOf(abc);
  if (!barSeconds || !Number.isFinite(seconds) || seconds <= 0) return abc;
  // One bar of slack: the render's own fade-out is not a bar of missing music.
  const targetBars = Math.floor(seconds / barSeconds + 1e-6);
  if (targetBars < 1) return abc;

  const out: string[] = [];
  /** Bars emitted so far, per voice — each voice is cut to the same count. */
  const emitted = new Map<string, number>();
  let voice: string | null = null;
  /** The voice being read is already full: its lines are dropped. */
  let closed = false;
  let dropped = false;
  for (const line of abc.split(/\r?\n/)) {
    const text = line.trim();
    const decl = /^V:\s*([^\s]+)/.exec(text);
    if (decl) {
      voice = decl[1]!;
      // A voice that already holds all its bars needs no further declaration.
      // Leaving them behind is what turned a cut score into a column of empty
      // "V: Vocal / V: Ins" pairs for every section past the cut.
      closed = (emitted.get(voice) ?? 0) >= targetBars;
      if (closed) {
        dropped = true;
        continue;
      }
      out.push(line);
      continue;
    }
    if (!voice) {
      out.push(line);
      continue;
    }
    if (closed) {
      if (text !== "") dropped = true;
      continue;
    }
    if (!isMusicLine(text)) {
      out.push(line);
      continue;
    }
    const soFar = emitted.get(voice) ?? 0;
    const pieces = text.split("|");
    // A trailing `|` leaves an empty last piece; it is the line's own bar line,
    // which every kept piece gets back below.
    while (pieces.length > 0 && pieces[pieces.length - 1]!.trim() === "") pieces.pop();
    const kept: string[] = [];
    let bars = soFar;
    for (const piece of pieces) {
      const units = barsIn(piece);
      if (bars + units > targetBars) {
        dropped = true;
        break;
      }
      kept.push(piece);
      bars += units;
    }
    if (bars > soFar) emitted.set(voice, bars);
    if (kept.length > 0) out.push(`${kept.join("|")}|`);
  }
  // A section comment whose music has just been cut away is only a label for
  // nothing — and the cut always lands at the end, so they are the tail.
  while (out.length > 0) {
    const last = out[out.length - 1]!.trim();
    if (last === "" || last.startsWith("%")) out.pop();
    else break;
  }
  return dropped ? out.join("\n") : abc;
}
