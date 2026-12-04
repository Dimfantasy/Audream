/**
 * The colours a waveform is drawn with, taken from the colour theme.
 *
 * A waveform is the one place in this app that is unambiguously "the sound",
 * so it is where the theme's own colour gets to show: the part already played
 * is the accent, the part still to come is the same hue washed out. Both come
 * from `--accent-ink` / `--accent-soft`, which every colour theme sets (the
 * default white/black theme uses the beak, since it has no hue of its own).
 *
 * The played half is a vertical gradient — the accent at the top easing into
 * the soft tone at the bottom — because a flat block of colour at this density
 * reads as a smudge rather than as sound.
 */

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name);
  return value.trim() || fallback;
}

/** A 2-D context only, never attached to the DOM: it exists to hand wavesurfer
 *  a CanvasGradient, which is one of the colour forms it accepts. */
function gradient(stops: [number, string][], height: number): CanvasGradient | string {
  const fallback = stops[stops.length - 1]?.[1] ?? "#888888";
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return fallback;
  const g = ctx.createLinearGradient(0, 0, 0, Math.max(1, height));
  for (const [at, color] of stops) g.addColorStop(at, color);
  return g;
}

export interface WaveColors {
  wave: string | CanvasGradient;
  progress: string | CanvasGradient;
  cursor: string;
}

export function themeWaveColors(height: number): WaveColors {
  const accent = cssVar("--accent-ink", "#f2a40c");
  const soft = cssVar("--accent-soft", "#f3d29a");
  return {
    wave: soft,
    // Played bars: the theme colour at the top, easing into the soft tone by
    // the baseline, so the shape keeps an edge instead of filling in.
    progress: gradient(
      [
        [0, accent],
        [0.62, accent],
        [1, soft],
      ],
      height,
    ),
    cursor: accent,
  };
}
