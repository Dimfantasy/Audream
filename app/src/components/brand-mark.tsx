/**
 * The Audream mark: the app icon — a mint plate with a cyan ribbon "a" —
 * drawn by `scripts/make-icons.py` from the artwork in `patches/brand`.
 * The same bitmap feeds the favicon, the PWA icons, the taskbar/launcher
 * .ico and this in-app mark, so the logo cannot drift between them.
 * `Wordmark` is the name, set in the display face with the beak dot landing
 * after it.
 */

import { cn } from "@/lib/utils";

export function BrandMark({ className, title }: { className?: string; title?: string }) {
  return (
    <img
      src="/icons/audream-mark-96.png"
      alt={title ?? ""}
      aria-hidden={title ? undefined : true}
      draggable={false}
      className={cn("select-none", className)}
    />
  );
}

/** The name, set in the display face, with the beak dot landing after it. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("font-display inline-flex items-baseline tracking-[0.04em] uppercase", className)}>
      Audream
      <span aria-hidden="true" className="bg-signal ml-[0.08em] size-[0.17em] shrink-0 rounded-full" />
    </span>
  );
}
