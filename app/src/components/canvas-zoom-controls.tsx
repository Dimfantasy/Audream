/**
 * The canvas' scale, and the three ways to change it, in the studio's header.
 *
 * They live up here rather than floating over the canvas: on a canvas the
 * panels cover the window, so a control in the corner of it is a control on
 * top of somebody's panel — one that eats a click meant for the panel under
 * it. The header is the one strip that belongs to the page rather than to any
 * card, and the zoom is a property of the page's view anyway.
 *
 * The wheel, Ctrl+wheel and double-click still do the same work; this is the
 * part you can see, and the part that says what "100%" means here.
 */

import { MaximizeIcon, MinusIcon, PlusIcon } from "@/lib/icons";

import { Button } from "@/components/ui/button";
import { useCanvasView } from "@/lib/canvas-view";

export function CanvasZoomControls() {
  const zoom = useCanvasView((s) => s.zoom);
  const actions = useCanvasView((s) => s.actions);
  if (actions === null) return null;

  return (
    <div className="flex items-center gap-0.5">
      <Button variant="ghost" size="icon-sm" aria-label="Zoom out" title="Zoom out" onClick={actions.zoomOut}>
        <MinusIcon />
      </Button>
      <span
        className="text-muted-foreground w-9 text-center text-[11px] tabular-nums"
        data-canvas-zoom
      >
        {zoom}%
      </span>
      <Button variant="ghost" size="icon-sm" aria-label="Zoom in" title="Zoom in" onClick={actions.zoomIn}>
        <PlusIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Fit the canvas to the window"
        title="Fit the canvas to the window"
        onClick={actions.fit}
      >
        <MaximizeIcon />
      </Button>
    </div>
  );
}
