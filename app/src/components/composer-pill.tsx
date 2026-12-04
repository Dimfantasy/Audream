/**
 * The two primitives the composer's setting row is built from.
 *
 * A pill is a value with a name: it shows what the setting currently is, and
 * opens a popover holding the control that changes it. That split is what keeps
 * the row to one line on a bar and to a two-column grid in the Create panel —
 * see `generate-composer.tsx` for the layout rules that depend on these shapes.
 *
 * Extracted from the composer so the functional cards in `voice-cards.tsx` can
 * be pills too, instead of growing a second, subtly different button style.
 */

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Spreads `...rest` onto a real <button>, which is what lets it be used as
 * `<PopoverTrigger asChild>` — Radix's Slot clones this element and needs its
 * props (aria-expanded, onClick, ref) to land on something focusable.
 */
export function Pill({
  icon: Icon,
  leading,
  label,
  value,
  active,
  showLabel = false,
  ariaLabel,
  className,
  ...rest
}: {
  icon: React.ComponentType<{ className?: string }>;
  /** Rendered in the icon's place when the pill has something more specific
   *  to show than its category glyph — the chosen voice's avatar, where the
   *  generic person icon would say only "this pill is about voices". The icon
   *  stays the fallback, so a pill with nothing picked is unchanged. */
  leading?: React.ReactNode;
  label: string;
  value: string;
  active?: boolean;
  /** Show the label beside the value, not only to a screen reader. For a pill
   *  whose value alone would not say what it belongs to ("None" / "Off"). */
  showLabel?: boolean;
  ariaLabel: string;
} & React.ComponentProps<"button">) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={ariaLabel}
      className={cn(
        "text-muted-foreground hover:text-foreground h-7 shrink-0 rounded-full px-2.5 font-normal",
        active && "text-foreground bg-muted",
        className,
      )}
      {...rest}
    >
      {leading ?? <Icon className="size-3.5 shrink-0" aria-hidden="true" />}
      {showLabel ? (
        <span className="text-muted-foreground/80 shrink-0">{label}:</span>
      ) : (
        <span className="sr-only">{label}:</span>
      )}
      <span className="tabular-nums">{value}</span>
    </Button>
  );
}

/** Popover section heading — a Label without a control to point at. */
export function PopHeading({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-foreground mb-2 text-xs font-semibold tracking-tight">{children}</p>
  );
}
