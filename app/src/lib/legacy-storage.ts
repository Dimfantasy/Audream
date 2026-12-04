/**
 * Carry browser storage over from before the rename to Audream.
 *
 * Every key this app writes is `audream.*` (and `audream-live:*` for the call
 * page); the two earlier names were `mirli.*`/`mirli-live:*` and, before that,
 * `soundbox.*`. This copies each old key to its new name once, when the new one
 * isn't set yet, and leaves the old key alone so a downgrade still works.
 *
 * Imported first in main.tsx: the persisted stores read storage as their
 * modules load, so this has to run before any of them are imported.
 */

/** Newest first: when two old names both exist, the newer one wins. */
const RENAMES: [old: string, next: string][] = [
  ["mirli-live:", "audream-live:"],
  ["mirli.", "audream."],
  ["soundbox.", "audream."],
];

export function migrateLegacyStorage(storage: Storage): number {
  // Collect first, in priority order: setItem while walking key(i) can
  // reorder the keys, and the old names must be tried newest first.
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key) keys.push(key);
  }
  const rank = (key: string) => RENAMES.findIndex(([old]) => key.startsWith(old));
  const legacy = keys.filter((key) => rank(key) >= 0).sort((a, b) => rank(a) - rank(b));

  let copied = 0;
  for (const key of legacy) {
    const [old, next] = RENAMES[rank(key)];
    const renamed = next + key.slice(old.length);
    if (storage.getItem(renamed) !== null) continue;
    const value = storage.getItem(key);
    if (value !== null) {
      storage.setItem(renamed, value);
      copied++;
    }
  }
  return copied;
}

try {
  if (typeof window !== "undefined") migrateLegacyStorage(window.localStorage);
} catch {
  // Storage can be blocked (private windows, some embeds); the app's
  // defaults apply, same as on a fresh install.
}
