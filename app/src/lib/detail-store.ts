/**
 * The sound whose details are open in the right-hand panel, app-wide.
 *
 * A store rather than route state because the panel sits beside whatever page
 * is showing and keeps that page, its scroll and its filters, underneath.
 * `/sounds/:id` remains the full page.
 *
 * It stays open across navigation on purpose: the panel is something the user
 * opened, and going back (or to another page) is navigation, not "close this
 * panel" — you often want to keep a take's details on screen while you look
 * at something else. It closes when it is closed: the ×, Escape, or a model /
 * voice panel taking its place.
 */

import { create } from "zustand";
import type { Sound } from "@/lib/api";

interface DetailState {
  sound: Sound | null;
  open: (sound: Sound) => void;
  /**
   * Move an open panel onto another take — and do nothing when it is closed.
   *
   * A row click means "play this one"; while the panel is open it also means
   * "and I am looking at this one now". Opening a panel nobody asked for is
   * the other half of that gesture and belongs to the name, not the row.
   */
  follow: (sound: Sound) => void;
  close: () => void;
}

export const useDetailStore = create<DetailState>((set) => ({
  sound: null,
  open: (sound) => set({ sound }),
  follow: (sound) => set((state) => (state.sound ? { sound } : state)),
  close: () => set({ sound: null }),
}));
