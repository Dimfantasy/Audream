/**
 * Where the canvas view (zoom, fit) is published, so the studio's header can
 * show it.
 *
 * The canvas keeps its transform in a ref and writes it straight to the DOM:
 * moving it must not re-render the timeline inside it. That leaves the header,
 * which is not inside the canvas, with nothing to read — so the zoom and the
 * three commands are mirrored here. Only the *zoom* is state (it changes on a
 * pinch, not on every frame); the commands are the canvas' own functions,
 * registered while it is mounted.
 */

import { create } from "zustand";

interface CanvasViewState {
  /** The scale in percent, as the header prints it. */
  zoom: number;
  actions: { zoomIn: () => void; zoomOut: () => void; fit: () => void } | null;
  publish: (zoom: number) => void;
  register: (actions: CanvasViewState["actions"]) => void;
}

export const useCanvasView = create<CanvasViewState>((set) => ({
  zoom: 100,
  actions: null,
  publish: (zoom) => set({ zoom }),
  register: (actions) => set({ actions }),
}));
