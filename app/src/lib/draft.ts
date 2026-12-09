/**
 * Form drafts that survive leaving the page.
 *
 * A page's own `useState` dies with its route, so typing four lines of lyrics,
 * clicking over to the Library to check something, and coming back found the
 * box empty. This keeps the value in a module-scoped map for the life of the
 * window — a route change is a pause, not a reset.
 *
 * Deliberately *not* localStorage: a draft is what you were in the middle of,
 * and a restart is exactly the moment you would rather start clean. The
 * long-lived choices (model, knobs, layout) belong in `ui-prefs` or
 * `session-store` instead; this is only for text someone is typing.
 */

import { useCallback, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

const drafts = new Map<string, unknown>();

/** Keys that held a draft when their hook first ran, so a page can tell "the
 *  user's own half-typed text" from "nothing typed yet" and not overwrite the
 *  former with a value it has just fetched. */
const restored = new Set<string>();

/** Was there already a draft at mount? False on a first visit to a page, true
 *  while coming back to something half-typed. */
export function hasDraft(key: string): boolean {
  return restored.has(key);
}

/** Forget drafts — everything, or those under a prefix (one page's fields, or
 *  one form once it has been saved). */
export function clearDrafts(prefix?: string): void {
  const forget = (key: string) => {
    drafts.delete(key);
    restored.delete(key);
  };
  if (!prefix) {
    for (const key of [...drafts.keys()]) forget(key);
    return;
  }
  for (const key of [...drafts.keys()]) if (key.startsWith(prefix)) forget(key);
}

/**
 * A value that outlives its page.
 *
 * Drop-in for `useState`, plus a `clear` that forgets the draft and puts the
 * field back to its initial value — call it after a save, so the next visit
 * shows what the server kept rather than an edit that is already stored.
 *
 * `initial` is read once, when no draft exists; changing it later does not
 * reset the field, the same as `useState`.
 */
export function useDraft<T>(
  key: string,
  initial: T,
): [T, Dispatch<SetStateAction<T>>, () => void] {
  const first = useRef(initial);
  const [value, setValue] = useState<T>(() => {
    if (!drafts.has(key)) return first.current;
    restored.add(key);
    return drafts.get(key) as T;
  });

  // Written in the setter, not in an effect: a keystroke lands in the store in
  // the same commit that renders it, so a route change straight afterwards
  // cannot catch a value still waiting to be committed.
  const set = useCallback<Dispatch<SetStateAction<T>>>(
    (next) => {
      setValue((prev) => {
        const written =
          typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        drafts.set(key, written);
        restored.add(key);
        return written;
      });
    },
    [key],
  );

  const clear = useCallback(() => {
    drafts.delete(key);
    restored.delete(key);
    setValue(first.current);
  }, [key]);

  return [value, set, clear];
}
