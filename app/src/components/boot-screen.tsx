/**
 * The first paint, before the shell can draw anything.
 *
 * Two requests gate the window — the access-token check (`access-gate.tsx`)
 * and then `/api/capabilities` (`App.tsx`) — and while either is in flight
 * there is nothing to draw. What used to happen in that gap (and forever, if
 * the backend accepted the socket and then went quiet) was a blank white page
 * with nothing to tell "starting" from "hung", and no way to retry. This is
 * the same wait made visible: the mark comes up on a short delay so a local
 * server (~50 ms) never flashes a splash, and a server that stays quiet for a
 * while says so and offers a retry. The ceiling on those requests lives in
 * `api.ts` (`probeSignal`), so this screen always resolves one way or the
 * other.
 */

import { useEffect, useState } from "react";

import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api";

/** How long "starting" runs before it admits the wait is longer than usual. */
const SLOW_AFTER_MS = 6000;

/** The shell is gated twice (token check, then capabilities), so this card can
 *  mount twice in a row. Only the first one eases in — a second card fading in
 *  from nothing would read as a flicker rather than a start. */
let easedIn = false;

export function BootScreen({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  const [slow, setSlow] = useState(false);
  const failed = error != null;
  const [first] = useState(() => {
    const first = !easedIn;
    easedIn = true;
    return first;
  });

  useEffect(() => {
    if (failed) return;
    const id = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(id);
  }, [failed]);

  return (
    <div
      className={`bg-background text-foreground flex h-dvh flex-col items-center justify-center gap-5 p-6 text-center${first ? " sb-boot-in" : ""}`}
    >
      <BrandMark className="size-16 rounded-2xl" title="Audream" />
      <div className="space-y-1.5">
        <p className="font-display text-sm tracking-[0.18em] uppercase">Audream</p>
        <p className="text-muted-foreground text-xs" role="status">
          {failed
            ? "The local engine is not answering."
            : slow
              ? "The local engine is taking a while to answer…"
              : "Starting the local engine…"}
        </p>
      </div>
      {failed ? (
        <>
          <p className="text-muted-foreground max-w-sm text-xs">{errorMessage(error)}</p>
          <Button size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </>
      ) : (
        <span className="bg-muted relative h-0.5 w-32 overflow-hidden rounded-full" aria-hidden>
          <span className="sb-boot-sweep bg-signal absolute inset-y-0 left-0 w-1/3 rounded-full" />
        </span>
      )}
    </div>
  );
}
