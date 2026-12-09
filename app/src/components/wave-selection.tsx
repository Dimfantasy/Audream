/**
 * A waveform with a draggable selection — the whole track, and the stretch of
 * it a job will work on.
 *
 * Drawn from peak values (a library sound already carries them, a decoded
 * buffer can be reduced to them) rather than from the samples themselves, so
 * the same component serves a page that has decoded audio and a page that only
 * has a `Sound`. The selection is in seconds and controlled by the caller:
 * every gesture reports a new range and the parent decides what to keep.
 */

import { useEffect, useRef } from "react";

export interface Selection {
  start: number;
  end: number;
}

export function WaveSelection({
  peaks,
  duration,
  selection,
  onChange,
  height = 120,
  empty = "还没有人声轨道",
}: {
  peaks: readonly number[] | Float32Array | null;
  /** Length of the whole track, in seconds — what a drag maps onto. */
  duration: number;
  selection: Selection;
  onChange: (next: Selection) => void;
  height?: number;
  /** What to say when there is nothing to draw. */
  empty?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const anchor = useRef<number | null>(null);

  const total = peaks && peaks.length > 0 ? peaks.length : 0;

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const draw = () => {
      const width = el.clientWidth;
      if (width <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      el.width = Math.round(width * dpr);
      el.height = Math.round(height * dpr);
      const ctx = el.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      if (!peaks || peaks.length === 0) return;
      const mid = height / 2;
      const styles = getComputedStyle(el);
      ctx.fillStyle = styles.getPropertyValue("--muted-foreground").trim() || "#888";
      const step = peaks.length / width;
      for (let x = 0; x < width; x++) {
        const from = Math.floor(x * step);
        const to = Math.max(from + 1, Math.floor((x + 1) * step));
        let peak = 0;
        for (let i = from; i < to && i < peaks.length; i++) {
          const v = Math.abs(peaks[i]!);
          if (v > peak) peak = v;
        }
        const h = Math.max(1, peak * (height - 2));
        ctx.fillRect(x, mid - h / 2, 1, h);
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    return () => observer.disconnect();
  }, [peaks, height]);

  const at = (clientX: number) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return frac * duration;
  };

  return (
    <div
      ref={box}
      className="bg-muted/40 relative touch-none select-none rounded-lg"
      style={{ height }}
      onPointerDown={(e) => {
        if (total === 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const t = at(e.clientX);
        anchor.current = t;
        onChange({ start: t, end: t });
      }}
      onPointerMove={(e) => {
        if (anchor.current === null) return;
        const t = at(e.clientX);
        onChange({ start: Math.min(anchor.current, t), end: Math.max(anchor.current, t) });
      }}
      onPointerUp={() => {
        anchor.current = null;
      }}
      onPointerCancel={() => {
        anchor.current = null;
      }}
      role="presentation"
    >
      <canvas ref={canvas} className="block size-full" style={{ height }} aria-hidden />
      <div
        className="border-signal bg-signal/15 pointer-events-none absolute inset-y-0 border-x"
        style={{
          left: `${(selection.start / Math.max(duration, 0.001)) * 100}%`,
          width: `${((selection.end - selection.start) / Math.max(duration, 0.001)) * 100}%`,
        }}
      />
      {total === 0 && (
        <p className="text-muted-foreground absolute inset-0 flex items-center justify-center text-sm">
          {empty}
        </p>
      )}
    </div>
  );
}
