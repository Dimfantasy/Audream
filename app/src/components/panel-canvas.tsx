/**
 * The studio's panels as windows on a canvas, rather than a column layout.
 *
 * The columns decide for you: the chat on the left, the timeline in the
 * middle, the shelves on the right, each a share of the width. That is a good
 * start and a poor fit for some work — a mixer you want beside the timeline
 * rather than under it, a library as tall as the window, the piano roll big
 * while the script is small. Here every panel is a card you put where you
 * want it and make the size you want it.
 *
 * Positions snap to a grid so cards line up without effort; hold Alt while
 * dragging to place one freely. Drag a card's header past the edge of the
 * window and it becomes a window of its own (see `lib/popout.ts`).
 *
 * The canvas itself moves: press on empty space and drag to pan it, and hold
 * Ctrl (or Cmd) while scrolling to zoom around the pointer — the trackpad
 * pinch arrives as the same event. Plain scrolling pans, Shift+scroll pans
 * sideways. The view is written straight to the element's transform rather
 * than through React state, so moving the canvas never re-renders the timeline
 * inside it.
 *
 * The arrangement is remembered per builder in this browser, like the device
 * chains: it is how you like to work, not part of the story.
 *
 * Bodies follow the stack's rule: a card that moves is the same mounted panel
 * in a new place, so dragging the timeline does not stop playback.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ExternalLinkIcon, GripVerticalIcon, XIcon } from "@/lib/icons";

import type { Artifact } from "@/components/artifact-stack";
import { Button } from "@/components/ui/button";
import { useCanvasView } from "@/lib/canvas-view";
import { NOT_A_GRIP, isOutsideWindow, type PopOutAt } from "@/lib/popout";
import { cn } from "@/lib/utils";

/** The grid every edge snaps to, in pixels. Also the gap tidying leaves. */
const GRID = 16;
const MIN_W = GRID * 15;
const MIN_H = GRID * 8;
/** Zoom bounds: below the floor the panels stop being readable, above the
 *  ceiling a card fills the window on its own. */
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2;
/** Room left around the arrangement inside the canvas, and the smallest a
 *  canvas is ever drawn. Together they say how big the surface is: the canvas
 *  is the arrangement plus this margin, never an endless field of dots — see
 *  `boardOf` and the pan clamp below. */
const BOARD_PAD = GRID * 4;
const MIN_BOARD_W = GRID * 75;
const MIN_BOARD_H = GRID * 50;
/** The canvas is this many windows across and down at the least: room to
 *  arrange in, and something to pan over even at 100%. */
const BOARD_GROW = 1.5;
/** Before the first measure, treat the window as this big (a 1200x800 UI). */
const MIN_VIEW_W = 1200;
const MIN_VIEW_H = 800;
/** How much of the canvas stays on screen however far it is dragged: enough
 *  to see it is there and to grab it back. */
const MIN_VISIBLE = 120;

export interface CanvasRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where a panel sits when the canvas lays itself out: the column it has in
 *  the column layout, so the first canvas you see is the studio you know. */
export type CanvasColumn = 0 | 1 | 2;

interface Layout {
  rects: Record<string, CanvasRect>;
  /** Back to front. */
  order: string[];
}

interface View {
  zoom: number;
  x: number;
  y: number;
}

const snap = (n: number, free: boolean): number => (free ? Math.round(n) : Math.round(n / GRID) * GRID);
const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

/**
 * The canvas itself: the rectangle the panels live on.
 *
 * Bigger than the arrangement and bigger than the window, so there is always
 * somewhere to put the next panel and always somewhere to pan to — that is
 * what makes it a canvas rather than a box drawn round the cards. Its size is
 * the arrangement plus a margin, at least 1.5 windows; the arrangement sits in
 * the middle of it. Move a panel outward and the surface grows to hold it.
 *
 * Everything outside this rectangle is *not* canvas: the viewport stops at its
 * edges (see the pan clamp), so the blank space you can reach is canvas and
 * the blank beyond it is not something to get lost in.
 */
function boardOf(rects: Record<string, CanvasRect>, view: { w: number; h: number }): CanvasRect {
  const list = Object.values(rects);
  const vw = Math.max(view.w, MIN_VIEW_W);
  const vh = Math.max(view.h, MIN_VIEW_H);
  const of = (x0: number, y0: number, x1: number, y1: number): CanvasRect => {
    const w = Math.max(MIN_BOARD_W, vw * BOARD_GROW, Math.ceil((x1 - x0 + BOARD_PAD * 2) / GRID) * GRID);
    const h = Math.max(MIN_BOARD_H, vh * BOARD_GROW, Math.ceil((y1 - y0 + BOARD_PAD * 2) / GRID) * GRID);
    // Centred on the arrangement: the margin around the panels is the same on
    // every side, which is what keeps "pan a little and you are off the edge"
    // from ever being the way the canvas behaves.
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    return {
      x: Math.round((cx - w / 2) / GRID) * GRID,
      y: Math.round((cy - h / 2) / GRID) * GRID,
      w: Math.round(w / GRID) * GRID,
      h: Math.round(h / GRID) * GRID,
    };
  };
  if (list.length === 0) return of(0, 0, MIN_BOARD_W, MIN_BOARD_H);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of list) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return of(minX, minY, maxX, maxY);
}

function storageKey(key: string): string {
  return `audream.studio-canvas.${key}`;
}

function loadLayout(key: string): Layout {
  try {
    const raw = localStorage.getItem(storageKey(key));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Layout>;
      return { rects: parsed.rects ?? {}, order: parsed.order ?? [] };
    }
  } catch {
    /* unreadable or blocked: start from a tidy canvas */
  }
  return { rects: {}, order: [] };
}

function loadView(key: string): View {
  try {
    const raw = localStorage.getItem(`${storageKey(key)}.view`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<View>;
      const zoom = clamp(Number(parsed.zoom) || 1, MIN_ZOOM, MAX_ZOOM);
      return { zoom, x: Number(parsed.x) || 0, y: Number(parsed.y) || 0 };
    }
  } catch {
    /* a blocked or corrupt view starts at 100% */
  }
  return { zoom: 1, x: 0, y: 0 };
}

function saveView(key: string, view: View): void {
  try {
    localStorage.setItem(`${storageKey(key)}.view`, JSON.stringify(view));
  } catch {
    /* the view lasts the session */
  }
}

/**
 * The column layout, as rectangles: a quarter, a half, a quarter, each column
 * shared top to bottom by the panels' weights. What "Tidy" puts back.
 */
function tileLayout(
  artifacts: Artifact[],
  columnOf: (id: string) => CanvasColumn,
  width: number,
  height: number,
): Record<string, CanvasRect> {
  // Only the columns that have something in them: with no chat the left
  // quarter goes to the middle, as it does in the column layout.
  const used = ([0, 1, 2] as const).filter((c) => artifacts.some((a) => columnOf(a.id) === c));
  const gaps = GRID * (used.length + 1);
  const usable = Math.max(width, MIN_W * used.length + gaps);
  const quarter = snap(Math.max(MIN_W, (usable - gaps) / 4), false);
  const sides = used.filter((c) => c !== 1).length;
  const ws: number[] = [quarter, snap(usable - gaps - quarter * sides, false), quarter];
  if (!used.includes(1)) {
    // No middle: the sides share the width.
    ws[0] = ws[2] = snap((usable - gaps) / Math.max(1, sides), false);
  }
  const xs: number[] = [];
  let x = GRID;
  for (const c of used) {
    xs[c] = x;
    x += ws[c] + GRID;
  }
  const rects: Record<string, CanvasRect> = {};
  for (const column of used) {
    const items = artifacts.filter((a) => columnOf(a.id) === column);
    if (items.length === 0) continue;
    const free = Math.max(height - GRID * (items.length + 1), items.length * MIN_H);
    const total = items.reduce((sum, a) => sum + (a.defaultWeight ?? 1), 0);
    let y = GRID;
    for (const a of items) {
      const share = (free * (a.defaultWeight ?? 1)) / total;
      const h = snap(Math.max(share, a.minOpenPx ?? 0, MIN_H), false);
      rects[a.id] = { x: xs[column], y, w: ws[column], h };
      y += h + GRID;
    }
  }
  return rects;
}

export function PanelCanvas({
  artifacts,
  layoutKey,
  columnOf,
  onPopOut,
  tidyRequest,
  className,
}: {
  artifacts: Artifact[];
  /** Which remembered arrangement this is — one per builder. */
  layoutKey: string;
  columnOf: (id: string) => CanvasColumn;
  /** A card dragged out of the window, or its pop-out button pressed. */
  onPopOut?: (id: string, at: PopOutAt) => void;
  /** Bumped to ask for the column layout back. A counter, like the
   *  timeline's record request: two in a row must both be heard. */
  tidyRequest?: number;
  className?: string;
}) {
  const [layout, setLayout] = useState<Layout>(() => loadLayout(layoutKey));
  const viewport = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  /** The live view, applied to the element directly. React state would
   *  re-render every card on every pointer move of a pan. */
  const view = useRef<View>(loadView(layoutKey));
  const [panning, setPanning] = useState(false);
  /** How many cards have been placed without a home, so each new one lands a
   *  step down and right of the last instead of exactly on top of it. */
  const cascade = useRef(0);

  /** The canvas the panels sit on; see `boardOf`. Refs as well as values
   *  because the wheel handler is bound once and must not clamp against a
   *  surface from the first render. */
  const [viewportSize, setViewportSize] = useState({ w: MIN_VIEW_W, h: MIN_VIEW_H });
  const board = boardOf(layout.rects, viewportSize);
  const boardRef = useRef(board);
  boardRef.current = board;
  /** The scale, for the readout only: the view itself stays out of React so
   *  that moving the canvas never re-renders the timeline inside it. */
  const zoomRef = useRef(view.current.zoom);
  const publishZoom = useCanvasView((s) => s.publish);
  const registerView = useCanvasView((s) => s.register);

  /** Writes the view where the browser can see it. */
  const applyView = (): void => {
    const v = view.current;
    if (v.zoom !== zoomRef.current) {
      zoomRef.current = v.zoom;
      publishZoom(Math.round(v.zoom * 100));
    }
    if (inner.current) {
      inner.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;
    }
  };

  /**
   * Keep the canvas within reach, and no more than that.
   *
   * A pan is always allowed — the surface moves with the pointer, which is
   * the whole point of grabbing it — but the canvas can never be dragged
   * away: some of it always stays on screen. That is the "range limit" here,
   * and it is a limit of the canvas' own rectangle rather than a wall in a
   * field of dots, so where you can go is something you can see.
   */
  const clampView = (): void => {
    const el = viewport.current;
    if (!el) return;
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    if (vw === 0 || vh === 0) return;
    const b = boardRef.current;
    const v = view.current;
    const fitAxis = (view: number, start: number, length: number, viewport: number): number => {
      const begin = start * v.zoom;
      const size = length * v.zoom;
      const least = Math.min(MIN_VISIBLE, size);
      return clamp(view, least - (begin + size), viewport - least - begin);
    };
    view.current = {
      zoom: v.zoom,
      x: fitAxis(v.x, b.x, b.w, vw),
      y: fitAxis(v.y, b.y, b.h, vh),
    };
  };

  /** Put the middle of the canvas in the middle of the window, at the current
   *  scale. The canvas is centred on the arrangement, so this is also "show
   *  the panels where they were put". */
  const centerBoard = (): void => {
    const el = viewport.current;
    if (!el) return;
    const b = boardRef.current;
    const v = view.current;
    view.current = {
      zoom: v.zoom,
      x: (el.clientWidth - b.w * v.zoom) / 2 - b.x * v.zoom,
      y: (el.clientHeight - b.h * v.zoom) / 2 - b.y * v.zoom,
    };
  };

  // The remembered view, before the browser shows the canvas at 100% and then
  // jumps. A different builder is a different view. A canvas nobody has moved
  // yet starts centred: the panels are in the middle of the canvas, and the
  // middle of the canvas is what the window shows.
  useLayoutEffect(() => {
    view.current = loadView(layoutKey);
    let saved = false;
    try {
      saved = localStorage.getItem(`${storageKey(layoutKey)}.view`) !== null;
    } catch {
      /* storage blocked: treat as unsaved */
    }
    if (!saved) centerBoard();
    clampView();
    applyView();
    publishZoom(Math.round(view.current.zoom * 100));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per canvas
  }, [layoutKey]);

  // The window changed size: the canvas is sized from it, and a view that was
  // flush with the old viewport may now be showing the void beside the canvas.
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const measure = (): void => {
      setViewportSize({ w: el.clientWidth, h: el.clientHeight });
      clampView();
      applyView();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the element is stable
  }, []);

  // The arrangement changed the canvas' size (a card moved, closed, opened):
  // re-clamp so the surface stays flush rather than drifting out of reach.
  useLayoutEffect(() => {
    clampView();
    applyView();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the board is derived from the layout
  }, [layout]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey(layoutKey), JSON.stringify(layout));
    } catch {
      /* the arrangement lasts the session */
    }
  }, [layoutKey, layout]);

  /** Persist the view after the gesture rather than every frame. */
  const saveViewSoon = useRef<number | null>(null);
  const rememberView = (): void => {
    if (saveViewSoon.current !== null) window.clearTimeout(saveViewSoon.current);
    saveViewSoon.current = window.setTimeout(() => saveView(layoutKey, view.current), 250);
  };

  /** Zoom so the whole canvas is in the window — "see all of it", and the way
   *  back from a canvas you have zoomed into. Never enlarges past 100%: a
   *  canvas smaller than the window is already all visible. */
  const fitView = (): void => {
    const el = viewport.current;
    if (!el) return;
    const b = boardRef.current;
    const zoom = clamp(Math.min(el.clientWidth / b.w, el.clientHeight / b.h) * 0.98, MIN_ZOOM, 1);
    view.current = { zoom, x: view.current.x, y: view.current.y };
    centerBoard();
    clampView();
    applyView();
    saveView(layoutKey, view.current);
  };

  /** Zoom a step around the middle of the window — what the header's + and -
   *  do, where a pointer-anchored zoom has no pointer to anchor to. */
  const zoomBy = (factor: number): void => {
    const el = viewport.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    zoomAt(box.left + box.width / 2, box.top + box.height / 2, factor);
  };

  // The header draws the scale and the three commands, so they are published
  // there: through a ref, because the header's buttons outlive any one render.
  const canvasApi = useRef({ zoomIn: () => {}, zoomOut: () => {}, fit: () => {} });
  canvasApi.current = {
    zoomIn: () => zoomBy(1.25),
    zoomOut: () => zoomBy(1 / 1.25),
    fit: fitView,
  };
  useEffect(() => {
    registerView({
      zoomIn: () => canvasApi.current.zoomIn(),
      zoomOut: () => canvasApi.current.zoomOut(),
      fit: () => canvasApi.current.fit(),
    });
    return () => registerView(null);
  }, [registerView]);

  const tile = (only?: Artifact[]): Record<string, CanvasRect> => {
    const el = viewport.current;
    return tileLayout(only ?? artifacts, columnOf, el?.clientWidth ?? 1200, el?.clientHeight ?? 800);
  };

  // Give every card that has never been placed somewhere to be. An empty
  // canvas is laid out like the columns; a panel opened onto an arranged
  // canvas appears where you are looking, on top.
  const homeless = artifacts.filter((a) => !(a.id in layout.rects));
  useLayoutEffect(() => {
    if (homeless.length === 0) return;
    // "Placed" means a card on screen already has a spot, not that some panel
    // once did: positions of closed panels are kept for when they come back,
    // and should not stop an otherwise empty canvas tiling.
    const placed = artifacts.some((a) => a.id in layout.rects);
    const el = viewport.current;
    const fresh: Record<string, CanvasRect> = placed
      ? Object.fromEntries(
          homeless.map((a) => {
            const step = (cascade.current++ % 8) * GRID * 2;
            const w = snap(Math.min(GRID * 36, (el?.clientWidth ?? 800) - GRID * 4), false);
            const h = snap(Math.max(GRID * 22, a.minOpenPx ?? 0), false);
            // Where the window is looking, in canvas coordinates.
            const left = -view.current.x / view.current.zoom;
            const top = -view.current.y / view.current.zoom;
            return [
              a.id,
              {
                x: snap(left + GRID * 3 + step, false),
                y: snap(top + GRID * 3 + step, false),
                w: Math.max(MIN_W, w),
                h,
              },
            ];
          }),
        )
      : tile();
    setLayout((prev) => ({
      rects: { ...fresh, ...prev.rects },
      order: [...prev.order.filter((id) => !(id in fresh)), ...Object.keys(fresh)],
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to the set of unplaced cards only
  }, [homeless.map((a) => a.id).join(",")]);

  const lastTidy = useRef(tidyRequest ?? 0);
  useEffect(() => {
    if (tidyRequest === undefined || tidyRequest === lastTidy.current) return;
    lastTidy.current = tidyRequest;
    setLayout((prev) => ({ ...prev, rects: { ...prev.rects, ...tile() } }));
    // The tiled arrangement is a different canvas; show all of it.
    window.setTimeout(fitView, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- an event, not a dependency
  }, [tidyRequest]);

  /* -------------------------------------------------------------- the view */

  /** Zoom so the point under the pointer stays under the pointer. */
  const zoomAt = (clientX: number, clientY: number, factor: number): void => {
    const el = viewport.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const px = clientX - box.left;
    const py = clientY - box.top;
    const v = view.current;
    const zoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    if (zoom === v.zoom) return;
    view.current = {
      zoom,
      x: px - ((px - v.x) * zoom) / v.zoom,
      y: py - ((py - v.y) * zoom) / v.zoom,
    };
    clampView();
    applyView();
    rememberView();
  };

  // Wheel has to be non-passive: Ctrl+wheel is the browser's own page zoom,
  // and a canvas has to keep that gesture for itself.
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const onWheel = (event: WheelEvent): void => {
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
      const overCard = (event.target as Element).closest("section") !== null;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * unit * 0.0015));
        return;
      }
      // A wheel over a card belongs to the card: its own list or timeline
      // scrolls. Only empty canvas moves the view.
      if (overCard) return;
      event.preventDefault();
      const v = view.current;
      if (event.shiftKey) view.current = { ...v, x: v.x - event.deltaY * unit };
      else view.current = { ...v, x: v.x - event.deltaX * unit, y: v.y - event.deltaY * unit };
      clampView();
      applyView();
      rememberView();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the element is stable
  }, []);

  const pan = useRef<{ pointerId: number; startX: number; startY: number; fromX: number; fromY: number } | null>(
    null,
  );

  const panDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    // Left button on empty canvas, or the middle button anywhere: with the
    // panels covering the window there may be no empty canvas to grab, and a
    // canvas you cannot move because every pixel is a panel is the thing that
    // reads as "stuck". Middle-drag is the gesture every DAW pans with.
    const middle = event.button === 1;
    if (event.button !== 0 && !middle) return;
    const el = viewport.current;
    if (!el) return;
    // Only a press that actually landed on the canvas. A menu or popover a
    // panel opens is portaled to <body> by Radix, but React still bubbles its
    // events through the tree this canvas is in — so an item in the Library
    // pane's Project menu arrived here as a canvas press, got the pointer
    // captured, and never saw its own click: the menu stayed open and picking
    // a project appeared to do nothing.
    if (!el.contains(event.target as Node)) return;
    // Cards, and the handles around them, handle their own left press; empty
    // space pans. (`section` alone would miss the resize handles, which are
    // siblings of the frame on purpose.)
    if (!middle && (event.target as Element).closest("[data-canvas-card]") !== null) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    pan.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, fromX: view.current.x, fromY: view.current.y };
    setPanning(true);
  };

  const panMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const p = pan.current;
    if (p === null || p.pointerId !== event.pointerId) return;
    view.current = { ...view.current, x: p.fromX + (event.clientX - p.startX), y: p.fromY + (event.clientY - p.startY) };
    clampView();
    applyView();
  };

  const panUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    const p = pan.current;
    if (p === null || p.pointerId !== event.pointerId) return;
    pan.current = null;
    setPanning(false);
    rememberView();
  };

  const raise = (id: string): void =>
    setLayout((prev) =>
      prev.order[prev.order.length - 1] === id
        ? prev
        : { ...prev, order: [...prev.order.filter((o) => o !== id), id] },
    );

  const setRect = (id: string, rect: CanvasRect): void =>
    setLayout((prev) => ({ ...prev, rects: { ...prev.rects, [id]: rect } }));

  /* ---------------------------------------------------------------- moving */

  const gesture = useRef<{
    id: string;
    pointerId: number;
    kind: "move" | "resize";
    startX: number;
    startY: number;
    start: CanvasRect;
    edges: { right: boolean; bottom: boolean };
  } | null>(null);
  /** The card being dragged is past the window's edge: letting go pops it out. */
  const [outside, setOutside] = useState<string | null>(null);

  const begin = (
    event: React.PointerEvent<HTMLElement>,
    id: string,
    kind: "move" | "resize",
    edges = { right: true, bottom: true },
  ): void => {
    if (event.button !== 0) return;
    if (kind === "move" && (event.target as Element).closest(NOT_A_GRIP)) return;
    const start = layout.rects[id];
    if (!start) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    raise(id);
    gesture.current = {
      id,
      pointerId: event.pointerId,
      kind,
      startX: event.clientX,
      startY: event.clientY,
      start,
      edges,
    };
  };

  const track = (event: React.PointerEvent<HTMLElement>): void => {
    const g = gesture.current;
    if (g === null || g.pointerId !== event.pointerId) return;
    const zoom = view.current.zoom;
    const dx = (event.clientX - g.startX) / zoom;
    const dy = (event.clientY - g.startY) / zoom;
    const free = event.altKey;
    const minH = Math.max(MIN_H, artifacts.find((a) => a.id === g.id)?.minOpenPx ?? 0);
    if (g.kind === "move") {
      const leaving = Boolean(onPopOut) && isOutsideWindow(event);
      setOutside(leaving ? g.id : null);
      // Past the edge the card stays where it last was, inside the window,
      // saying what letting go will do — rather than sliding off the canvas
      // where you cannot see it.
      if (leaving) return;
      // No wall at the top-left: the canvas grows to hold whatever corner a
      // card is carried to (see `boardOf`), so a panel can always be put
      // above or to the left of the others.
      setRect(g.id, {
        ...g.start,
        x: snap(g.start.x + dx, free),
        y: snap(g.start.y + dy, free),
      });
    } else {
      setRect(g.id, {
        ...g.start,
        w: g.edges.right ? Math.max(MIN_W, snap(g.start.w + dx, free)) : g.start.w,
        h: g.edges.bottom ? Math.max(minH, snap(g.start.h + dy, free)) : g.start.h,
      });
    }
  };

  const end = (event: React.PointerEvent<HTMLElement>): void => {
    const g = gesture.current;
    if (g === null || g.pointerId !== event.pointerId) return;
    gesture.current = null;
    setOutside(null);
    if (g.kind === "move" && onPopOut && event.type === "pointerup" && isOutsideWindow(event)) {
      // The card goes back where it was picked up from, so putting the
      // window back returns it to its place rather than to the edge it was
      // dragged across.
      setRect(g.id, g.start);
      onPopOut(g.id, {
        left: event.screenX - (g.startX - cardLeft(g.id)),
        top: event.screenY - (g.startY - cardTop(g.id)),
        width: g.start.w * view.current.zoom,
        height: g.start.h * view.current.zoom,
      });
    }
  };

  /** Where a card's top-left corner was on screen when the drag started, in
   *  client pixels, so the window opens with the same grip under the pointer. */
  const cards = useRef(new Map<string, HTMLElement>());
  const origin = useRef(new Map<string, { left: number; top: number }>());
  const cardLeft = (id: string): number => origin.current.get(id)?.left ?? 0;
  const cardTop = (id: string): number => origin.current.get(id)?.top ?? 0;
  const remember = (id: string): void => {
    const rect = cards.current.get(id)?.getBoundingClientRect();
    if (rect) origin.current.set(id, { left: rect.left, top: rect.top });
  };

  /** Arrow keys on a focused header move the card a grid step; with Shift
   *  they resize it. The canvas is not a pointer-only surface. */
  const onHeaderKey = (event: React.KeyboardEvent<HTMLElement>, id: string): void => {
    if ((event.target as Element).closest(NOT_A_GRIP)) return;
    const dx = event.key === "ArrowLeft" ? -GRID : event.key === "ArrowRight" ? GRID : 0;
    const dy = event.key === "ArrowUp" ? -GRID : event.key === "ArrowDown" ? GRID : 0;
    if (dx === 0 && dy === 0) return;
    const rect = layout.rects[id];
    if (!rect) return;
    event.preventDefault();
    raise(id);
    const minH = Math.max(MIN_H, artifacts.find((a) => a.id === id)?.minOpenPx ?? 0);
    setRect(
      id,
      event.shiftKey
        ? { ...rect, w: Math.max(MIN_W, rect.w + dx), h: Math.max(minH, rect.h + dy) }
        : { ...rect, x: rect.x + dx, y: rect.y + dy },
    );
  };

  const visible = artifacts.filter((a) => a.id in layout.rects);
  const z = (id: string): number => Math.max(0, layout.order.indexOf(id)) + 1;

  return (
    <div
      ref={viewport}
      className={cn(
        "border-border/60 relative min-h-0 flex-1 touch-none overflow-hidden rounded-xl border",
        panning ? "cursor-grabbing" : "cursor-grab",
        className,
      )}
      onPointerDown={panDown}
      onPointerMove={panMove}
      onPointerUp={panUp}
      onPointerCancel={panUp}
      onDoubleClick={(event) => {
        if ((event.target as Element).closest("section") !== null) return;
        fitView();
      }}
    >
      {/* Everything card-shaped lives here, in canvas coordinates: one
          transform moves and scales the whole arrangement. */}
      <div ref={inner} className="absolute top-0 left-0" style={{ transformOrigin: "0 0" }}>
        {/* The canvas itself. Its edges are the limit of everything: the view
            clamps to them, so outside this rectangle there is nothing to see
            and nothing to drag into. */}
        <div
          aria-hidden="true"
          className="bg-card/30 border-border pointer-events-none absolute rounded-xl border shadow-2xl"
          style={{
            left: board.x,
            top: board.y,
            width: board.w,
            height: board.h,
            backgroundImage: "radial-gradient(var(--border) 1px, transparent 1px)",
            backgroundSize: `${GRID}px ${GRID}px`,
          }}
        />
        {visible.map((artifact) => {
          const rect = layout.rects[artifact.id];
          const front = layout.order[layout.order.length - 1] === artifact.id;
          return (
            // The frame and its resize handles are siblings inside an unclipped
            // box: inside the card's own `overflow-hidden` the rounded corner
            // clipped the corner handle out of reach.
            <div
              key={artifact.id}
              ref={(node) => {
                if (node) cards.current.set(artifact.id, node);
                else cards.current.delete(artifact.id);
              }}
              className="absolute"
              data-canvas-card
              style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: z(artifact.id) }}
              onPointerDownCapture={() => raise(artifact.id)}
            >
              <section
                aria-label={artifact.label}
                className={cn(
                  "border-border bg-card flex h-full flex-col overflow-hidden rounded-xl border transition-shadow",
                  front ? "shadow-lg" : "shadow-sm",
                  outside === artifact.id && "ring-primary opacity-70 ring-2",
                )}
              >
                <div
                  // The header is the grip. Focusable so the arrow keys can move
                  // the card; its own buttons are excluded by `NOT_A_GRIP`.
                  tabIndex={0}
                  aria-roledescription="movable panel header"
                  aria-label={`${artifact.label}. Arrow keys move it, Shift and arrow keys resize it.`}
                  className="focus-visible:ring-ring/60 flex shrink-0 cursor-grab touch-none items-center gap-2 px-2 py-1.5 outline-none select-none focus-visible:ring-2 focus-visible:ring-inset active:cursor-grabbing"
                  onPointerDown={(e) => {
                    remember(artifact.id);
                    begin(e, artifact.id, "move");
                  }}
                  onPointerMove={track}
                  onPointerUp={end}
                  onPointerCancel={end}
                  onKeyDown={(e) => onHeaderKey(e, artifact.id)}
                >
                  <GripVerticalIcon className="text-muted-foreground/60 size-3.5 shrink-0" aria-hidden="true" />
                  {artifact.icon && (
                    <artifact.icon className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <div className={cn("min-w-0", artifact.trailing ? "shrink-0" : "flex-1")}>
                    {outside === artifact.id ? (
                      <span className="text-primary text-xs font-medium">Release to open in a new window</span>
                    ) : (
                      artifact.title
                    )}
                  </div>
                  {artifact.trailing != null && (
                    <div className="flex min-w-0 flex-1 cursor-auto overflow-x-auto" data-no-grip>
                      {artifact.trailing}
                    </div>
                  )}
                  {onPopOut && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Open ${artifact.label} in a new window`}
                      title="Open in a new window"
                      onClick={(e) => {
                        const card = e.currentTarget.closest("section")?.getBoundingClientRect();
                        onPopOut(artifact.id, {
                          left: card ? window.screenX + card.left : undefined,
                          top: card ? window.screenY + card.top : undefined,
                          width: rect.w * view.current.zoom,
                          height: rect.h * view.current.zoom,
                        });
                      }}
                    >
                      <ExternalLinkIcon />
                    </Button>
                  )}
                  {artifact.onClose && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Close ${artifact.label}`}
                      onClick={artifact.onClose}
                    >
                      <XIcon />
                    </Button>
                  )}
                </div>
                <div className="border-border/60 flex min-h-0 flex-1 flex-col border-t">{artifact.body}</div>
              </section>

              {/* Resize from the right edge, the bottom edge, or the corner. */}
              <div
                aria-hidden="true"
                className="absolute top-3 -right-1 bottom-3 w-2 cursor-ew-resize touch-none"
                onPointerDown={(e) => begin(e, artifact.id, "resize", { right: true, bottom: false })}
                onPointerMove={track}
                onPointerUp={end}
                onPointerCancel={end}
              />
              <div
                aria-hidden="true"
                className="absolute right-3 -bottom-1 left-3 h-2 cursor-ns-resize touch-none"
                onPointerDown={(e) => begin(e, artifact.id, "resize", { right: false, bottom: true })}
                onPointerMove={track}
                onPointerUp={end}
                onPointerCancel={end}
              />
              <div
                aria-hidden="true"
                className="hover:bg-primary/40 absolute -right-1 -bottom-1 size-4 cursor-nwse-resize touch-none rounded-full"
                onPointerDown={(e) => begin(e, artifact.id, "resize")}
                onPointerMove={track}
                onPointerUp={end}
                onPointerCancel={end}
              />
            </div>
          );
        })}
      </div>

    </div>
  );
}
