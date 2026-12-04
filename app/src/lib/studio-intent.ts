/**
 * "Open this panel when the studio arrives."
 *
 * A score can be loaded into the MIDI panel from the library, but the panel
 * only exists inside a studio — so the click both fills `midi-store` and asks
 * the studio it navigates to for that panel. A URL query would say it too,
 * except the studio keeps which panels are open in local state (`closedPanels`);
 * a query string would be a second source of truth that then has to be read,
 * stripped, and ignored on every later render. One field, consumed once by the
 * page that opens, is smaller than either.
 *
 * Not persisted: an intent belongs to the navigation that set it, and a stale
 * one would open a panel the next time a studio was visited for its own sake.
 */

import { create } from "zustand";

interface StudioIntentState {
  /** The panel id the next studio should have open, or null. */
  openPanel: string | null;
  /** Ask the next studio to open this panel. */
  want: (panelId: string) => void;
  /** Read it and clear it, so one navigation is one intent. */
  take: () => string | null;
}

export const useStudioIntent = create<StudioIntentState>((set, get) => ({
  openPanel: null,
  want: (panelId) => set({ openPanel: panelId }),
  take: () => {
    const panel = get().openPanel;
    if (panel !== null) set({ openPanel: null });
    return panel;
  },
}));
