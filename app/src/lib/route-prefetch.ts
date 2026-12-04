/**
 * Warm the pages the sidebar can open.
 *
 * Every page is its own chunk (see `App.tsx`), so the first click on 音乐生成
 * cannot draw until that chunk has arrived. A navigation in react-router 7 is
 * a low-priority update, and one that is waiting for a chunk cannot commit
 * until the chunk lands — which is why that first click is the one that can
 * feel like it did not register at all. Fetching the chunk when the pointer
 * touches the item turns that into a click that lands instantly.
 *
 * Only the three Create pages are listed: they are the ones on the sidebar with
 * a fixed destination, and the ones people switch between while working.
 */

const LOADERS: Record<string, () => Promise<unknown>> = {
  "/create/speech": () => import("@/routes/speech-library"),
  "/create/music": () => import("@/routes/library"),
  "/create/sfx": () => import("@/routes/sfx-library"),
};

/** Started once per route. Without this, hovering an item twice would start a
 *  second fetch that the module cache immediately discards. */
const warmed = new Set<string>();

export function prefetchRoute(to: string): void {
  if (warmed.has(to)) return;
  const load = LOADERS[to];
  if (!load) return;
  warmed.add(to);
  void load().catch(() => {
    // A warm that fails is not an error worth showing: the click will retry
    // the same import, and that failure is the one the router reports.
    warmed.delete(to);
  });
}

/** All three, for the idle warm-up after the shell is up. */
export function prefetchCreateRoutes(): void {
  for (const to of Object.keys(LOADERS)) prefetchRoute(to);
}
