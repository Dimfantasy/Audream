/**
 * The music workbench's editor dock.
 *
 * The studio historically exposed the timeline, MIDI keyboard, piano roll,
 * sample editor and device rack as separate panels. For someone who did not
 * come from a DAW that is a map with no legend: the piano roll is hidden in a
 * menu, the keyboard in another, and selecting a clip does not say which one
 * is relevant.
 *
 * This dock keeps the tools that act on one clip or one track together, under
 * the timeline, and switches with the selection. The timeline stays the map;
 * the dock is the workbench where the thing you picked is actually edited.
 *
 * The bodies are passed in rather than built here: the studio already owns
 * the shared MIDI/take state and the device handlers, and a second copy would
 * be a second source of truth.
 */

import { useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";

import {
  AudioWaveformIcon,
  ChevronDownIcon,
  LayersIcon,
  PianoIcon,
  ScissorsIcon,
  SlidersHorizontalIcon,
} from "@/lib/icons";
import type { LucideIcon } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type MusicDockTab = "patterns" | "notes" | "audio" | "mix" | "split";
export type NotesView = "roll" | "keys";

export interface MusicDockTabInfo {
  id: MusicDockTab;
  label: string;
  icon: LucideIcon;
  /** Shown as the tab's tooltip. Also the palette's detail line. */
  hint: string;
}

export const MUSIC_DOCK_TABS: MusicDockTabInfo[] = [
  {
    id: "patterns",
    label: "Patterns",
    icon: LayersIcon,
    hint: "Edit the score's voices note by note, one pattern at a time",
  },
  {
    id: "notes",
    label: "Piano & keys",
    icon: PianoIcon,
    hint: "Piano roll and keyboard, editing the same notes",
  },
  {
    id: "audio",
    label: "Audio",
    icon: AudioWaveformIcon,
    hint: "Edit the selected clip: trim, pitch, stretch, repaint",
  },
  {
    id: "mix",
    label: "Mix",
    icon: SlidersHorizontalIcon,
    hint: "Track level, mute, solo and effects",
  },
  {
    id: "split",
    label: "Split stems",
    icon: ScissorsIcon,
    hint: "Separate vocals, drums, bass and other",
  },
];

export interface MusicWorkbenchDockProps {
  tab: MusicDockTab;
  onTab: (tab: MusicDockTab) => void;
  notesView: NotesView;
  onNotesView: (view: NotesView) => void;
  notesRoll: ReactNode;
  notesKeys: ReactNode;
  patterns: ReactNode;
  audio: ReactNode;
  mix: ReactNode;
  split: ReactNode;
  /** The clip or track the tab is acting on, when there is one. */
  context?: string | null;
  onCollapse: () => void;
}

/** The shortest the dock may get: the roll still needs a few rows. */
const MIN_DOCK_HEIGHT = 15 * 16;
/** Room the timeline above keeps when the dock is dragged to its tallest. */
const DOCK_RESERVED_HEIGHT = 12 * 16;

export function MusicWorkbenchDock({
  tab,
  onTab,
  notesView,
  onNotesView,
  notesRoll,
  notesKeys,
  patterns,
  audio,
  mix,
  split,
  context,
  onCollapse,
}: MusicWorkbenchDockProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    maxHeight: number;
  } | null>(null);

  /** Tallest the dock can be while leaving the timeline above some room. */
  const dockMaxHeight = (): number => {
    const parent = sectionRef.current?.parentElement;
    if (!parent) return MIN_DOCK_HEIGHT;
    return Math.max(MIN_DOCK_HEIGHT, parent.clientHeight - DOCK_RESERVED_HEIGHT);
  };
  const dockHeight = (): number =>
    sectionRef.current?.getBoundingClientRect().height ?? MIN_DOCK_HEIGHT;
  const resizeTo = (next: number, max: number): void => {
    setHeight(Math.min(max, Math.max(MIN_DOCK_HEIGHT, Math.round(next))));
  };

  const onResizeDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: dockHeight(),
      maxHeight: dockMaxHeight(),
    };
  };
  const onResizeMove = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    // Up grows the dock, which is also what moving the top edge up means.
    resizeTo(drag.startHeight + drag.startY - event.clientY, drag.maxHeight);
  };
  const onResizeUp = (event: PointerEvent<HTMLDivElement>): void => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
  };
  const onResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 96 : 24;
    const max = dockMaxHeight();
    if (event.key === "ArrowUp") resizeTo(dockHeight() + step, max);
    else if (event.key === "ArrowDown") resizeTo(dockHeight() - step, max);
    else if (event.key === "Home") resizeTo(MIN_DOCK_HEIGHT, max);
    else if (event.key === "End") resizeTo(max, max);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <section
      ref={sectionRef}
      aria-label="Music editor"
      style={{
        height: height ?? undefined,
        // The percentage is the centre column's height; the reserve is the
        // timeline's. Keeping both in one rule also survives a window resize
        // after a drag, when the stored pixel height may no longer fit.
        maxHeight: "calc(100% - 12rem)",
      }}
      className={cn(
        // Stay anchored to the bottom of the centre column. When the timeline
        // is closed the grip is then the top edge of the editor with the free
        // space above it, so dragging up grows the way the edge moves.
        "border-border bg-card mt-auto flex min-h-[15rem] shrink-0 flex-col overflow-hidden rounded-xl border",
        // Patterns carry a rack, a header and a roll; 20rem left the roll a
        // six-row window. The other tabs keep the height the timeline gave
        // them.
        tab === "patterns" ? "h-[22rem] @3xl:h-[24rem]" : "h-[20rem]",
      )}
    >
      <div
        role="separator"
        data-resize="music-editor"
        aria-orientation="horizontal"
        aria-label="Resize the music editor"
        title="Drag to resize the editor · double-click to reset"
        tabIndex={0}
        className="group flex h-3 shrink-0 cursor-row-resize touch-none items-center justify-center select-none"
        onPointerDown={onResizeDown}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeUp}
        onPointerCancel={onResizeUp}
        onKeyDown={onResizeKeyDown}
        onDoubleClick={() => {
          dragRef.current = null;
          setHeight(null);
        }}
      >
        <span
          aria-hidden="true"
          className="bg-border group-hover:bg-primary/60 group-active:bg-primary/80 group-focus-visible:bg-primary/60 h-1 w-12 rounded-full transition-colors"
        />
      </div>
      <header className="border-border/60 flex shrink-0 items-center gap-0.5 border-b px-1.5 py-1">
        <div
          role="tablist"
          aria-label="Music editor sections"
          className="flex min-w-0 items-center gap-0.5 overflow-x-auto"
        >
          {MUSIC_DOCK_TABS.map((item) => (
            <Button
              key={item.id}
              role="tab"
              aria-selected={tab === item.id}
              aria-label={item.label}
              title={item.hint}
              variant="ghost"
              size="sm"
              className={cn(
                "h-7 shrink-0 gap-1.5 rounded-md px-2 text-xs",
                tab === item.id ? "bg-muted text-foreground" : "text-muted-foreground",
              )}
              onClick={() => onTab(item.id)}
            >
              <item.icon aria-hidden="true" />
              {item.label}
            </Button>
          ))}
        </div>
        {context ? (
          <span className="text-muted-foreground ml-auto hidden min-w-0 truncate px-2 text-xs @3xl:block">
            {context}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground ml-auto shrink-0 @3xl:ml-0"
          aria-label="Collapse editor"
          title="Collapse editor"
          onClick={onCollapse}
        >
          <ChevronDownIcon />
        </Button>
      </header>

      {tab === "patterns" && (
        <div className="min-h-0 flex-1 overflow-hidden">{patterns}</div>
      )}
      {tab === "notes" && (
        <div className="border-border/60 flex shrink-0 items-center gap-1 border-b px-2 py-1">
          <Button
            variant={notesView === "roll" ? "secondary" : "ghost"}
            size="sm"
            className="h-6 rounded-md px-2 text-[11px]"
            aria-pressed={notesView === "roll"}
            onClick={() => onNotesView("roll")}
          >
            Piano roll
          </Button>
          <Button
            variant={notesView === "keys" ? "secondary" : "ghost"}
            size="sm"
            className="h-6 rounded-md px-2 text-[11px]"
            aria-pressed={notesView === "keys"}
            onClick={() => onNotesView("keys")}
          >
            Keyboard
          </Button>
          <span className="text-muted-foreground ml-1 hidden truncate text-[11px] @3xl:inline">
            Both views edit the same notes.
          </span>
        </div>
      )}

      <div className={cn("min-h-0 flex-1 overflow-hidden", tab === "patterns" && "hidden")}>
        {tab === "notes" && (
          <div className="flex h-full min-h-0 flex-col overflow-y-auto">
            {notesView === "roll" ? notesRoll : notesKeys}
          </div>
        )}
        {tab === "audio" && <div className="h-full overflow-y-auto">{audio}</div>}
        {tab === "mix" && <div className="h-full min-h-0">{mix}</div>}
        {tab === "split" && <div className="h-full overflow-y-auto">{split}</div>}
      </div>
    </section>
  );
}
