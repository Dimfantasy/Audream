/**
 * A waveform drawn straight from a sound's precomputed peaks.
 *
 * wavesurfer draws its own wave, but only after it has fetched the whole audio
 * file — a 3-minute take is 50–100 MB, so the panel sat blank for as long as
 * that download took, and stayed blank when the fetch was aborted. This canvas
 * paints on the first frame from `peaks`, which the API already carries, and
 * the wavesurfer wave takes over (or doesn't) behind it.
 *
 * Geometry matches the wavesurfer renderers this sits under: 2px bars, 1px
 * gaps, 1px radius, drawn from the centre line.
 */

import { useEffect, useRef } from "react";
import { useTheme } from "next-themes";

import { useUiPrefs } from "@/lib/ui-prefs";
import { themeWaveColors } from "@/lib/wave-colors";
import { cn } from "@/lib/utils";

const BAR = 2;
const GAP = 1;

export function PeakWave({
  peaks,
  height,
  /** 0..1 — how much of the wave is in the played colour. */
  progress = 0,
  className,
}: {
  peaks: readonly number[] | null | undefined;
  height: number;
  progress?: number;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { resolvedTheme } = useTheme();
  const palette = useUiPrefs((s) => s.palette);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;

    const draw = () => {
      const width = canvas.clientWidth;
      if (width <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const colors = themeWaveColors(height);
      const source = peaks ?? [];
      if (source.length === 0) return;

      // The same bucket count wavesurfer would land on, so the swap is invisible.
      const bars = Math.max(1, Math.floor((width + GAP) / (BAR + GAP)));
      const step = source.length / bars;
      const cut = progress * width;
      const mid = height / 2;

      for (let i = 0; i < bars; i++) {
        // Each bucket keeps its loudest sample: peaks are absolute values, so a
        // one-bar transient must not vanish into an average.
        let peak = 0;
        const from = Math.floor(i * step);
        const to = Math.max(from + 1, Math.floor((i + 1) * step));
        for (let j = from; j < to && j < source.length; j++) {
          const v = Math.abs(source[j] ?? 0);
          if (v > peak) peak = v;
        }
        const h = Math.max(1, peak * (height - 2));
        const x = i * (BAR + GAP);
        ctx.fillStyle = x + BAR / 2 <= cut ? colors.progress : colors.wave;
        ctx.beginPath();
        ctx.roundRect(x, mid - h / 2, BAR, h, 1);
        ctx.fill();
      }
    };

    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [peaks, height, progress, resolvedTheme, palette]);

  return (
    <canvas
      ref={ref}
      className={cn("block w-full", className)}
      style={{ height }}
      aria-hidden="true"
    />
  );
}
