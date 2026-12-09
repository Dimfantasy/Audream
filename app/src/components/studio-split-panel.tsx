/**
 * 音频分离 — the studio's own module for splitting audio into stems.
 *
 * The clip menu has had "split into stems…" for a while, which is right for
 * one clip and invisible for the thing people actually do: take a song, hear
 * the vocal alone, and put the backing under a re-voiced take. This panel is
 * that gesture in one place — pick the audio, pick what to keep, run — and it
 * lays the stems out exactly as the menu does (see the studio's
 * `separateClip`), so the result is the same arrangement either way.
 *
 * Its material comes from one of two places, and both are gestures rather than
 * a list to search: a clip of this story (split in place), or any sound
 * dragged in from the Library pane beside it (split onto new lanes, the sound
 * left alone). There is deliberately no copy of the library inside this panel
 * — the library is right there, and a second list of it is a second thing to
 * keep in step with what the pane is filtered to.
 */

import { useMemo, useState } from "react";

import { Loader2Icon, ScissorsIcon } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { currentSoundDrag, getSoundDrag, isSoundDrag } from "@/lib/dnd";
import { cn } from "@/lib/utils";
import type { StemSelection, StorySegment } from "@/lib/api";

export interface SplitPreset {
  id: string;
  label: string;
  /** What to keep; `null` keeps every stem the separator produces. */
  stems: StemSelection | null;
}

export const SPLIT_PRESETS: SplitPreset[] = [
  {
    id: "vocal-and-backing",
    label: "人声 + 伴奏",
    stems: { keep: ["vocals"], rest: "merge" },
  },
  { id: "vocal", label: "只人声", stems: { keep: ["vocals"], rest: "discard" } },
  { id: "all", label: "每轨分开", stems: null },
];

/** The clips that can be split: a segment with an audio take behind it.
 *
 *  A stem is left out. It has already been split — of the song, or of a stem of
 *  it — so offering it puts four pieces of an already-taken-apart track at the
 *  top of a panel whose question is "which song", and in a story built from
 *  stems it left nothing to pick but the stems themselves. `stemModels` is the
 *  separator ids, which is how a stem is recognised. */
export function splittableClips(
  lines: StorySegment[],
  stemModels?: ReadonlySet<string>,
): StorySegment[] {
  return lines.filter(
    (line) =>
      Boolean(line.sound_id) && !(line.sound?.model && stemModels?.has(line.sound.model)),
  );
}

/** A sound dragged in from the library. */
export interface SplitSound {
  id: string;
  name: string;
}

/** One entry in the source menu: a clip of this story, or something dragged
 *  in. Encoded in the option's value so one menu can hold both. */
type Source = { kind: "clip"; segment: StorySegment } | { kind: "sound"; sound: SplitSound };

/** What was dragged in, kept across the panel closing and reopening — the same
 *  bargain `studioMemory` makes for the layout: a view detail, for as long as
 *  the tab lives. */
const splitMemo: { dropped: SplitSound | null } = { dropped: null };

function encode(source: Source | null): string {
  if (source === null) return "";
  return source.kind === "clip" ? `clip:${source.segment.id}` : `sound:${source.sound.id}`;
}

export function SplitPanel({
  lines,
  stemModels,
  separators,
  busy,
  onSplit,
  onSplitSound,
}: {
  lines: StorySegment[];
  /** The separator model ids, so the clips list can leave stems out. */
  stemModels?: ReadonlySet<string>;
  separators: { id: string; name: string }[];
  /** A split is already running — separation is one at a time by design. */
  busy: boolean;
  onSplit: (segment: StorySegment, stems: StemSelection | null, separatorId: string) => void;
  /** A library sound: the stems arrive on new lanes and the sound stays. */
  onSplitSound: (soundId: string, stems: StemSelection | null, separatorId: string) => void;
}) {
  const clips = useMemo(() => splittableClips(lines, stemModels), [lines, stemModels]);
  const [chosen, setChosen] = useState("");
  const [dropped, setDropped] = useState<SplitSound | null>(splitMemo.dropped);
  /** A sound is being dragged over the panel. */
  const [over, setOver] = useState(false);
  const [presetId, setPresetId] = useState(SPLIT_PRESETS[0]!.id);
  const [separatorId, setSeparatorId] = useState("");

  const sources: Source[] = [
    // What was dragged in first: it is the thing you just did.
    ...(dropped ? [{ kind: "sound" as const, sound: dropped }] : []),
    ...clips.map((segment) => ({ kind: "clip" as const, segment })),
  ];
  const source = sources.find((s) => encode(s) === chosen) ?? sources[0] ?? null;
  const separator = separators.find((s) => s.id === separatorId) ?? separators[0] ?? null;
  const preset = SPLIT_PRESETS.find((p) => p.id === presetId) ?? SPLIT_PRESETS[0]!;

  if (separators.length === 0) {
    return (
      <p className="text-muted-foreground px-3 py-4 text-xs leading-relaxed">
        还没有可用的人声分离模型。去「模型」页下载 HTDemucs。
      </p>
    );
  }

  const run = (): void => {
    if (source === null || separator === null) return;
    if (source.kind === "clip") onSplit(source.segment, preset.stems, separator.id);
    else onSplitSound(source.sound.id, preset.stems, separator.id);
  };

  return (
    <div
      data-split-panel
      className={cn(
        "space-y-3 rounded-lg px-3 pb-3 transition-shadow",
        over && "ring-primary/70 ring-2 ring-inset",
      )}
      // The library pane is beside this panel, so what you want to split is a
      // drag away. `dragenter` is prevented as well as `dragover`: without it a
      // drop released over a child is refused by the browser before any of
      // this runs, which reads as the panel ignoring the drag.
      onDragEnter={(event) => {
        if (!isSoundDrag(event)) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragOver={(event) => {
        if (!isSoundDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setOver(false);
      }}
      onDrop={(event) => {
        const soundId = getSoundDrag(event);
        setOver(false);
        if (!soundId) return;
        event.preventDefault();
        const drag = currentSoundDrag();
        const sound = { id: soundId, name: drag?.name ?? "拖进来的音频" };
        setDropped(sound);
        splitMemo.dropped = sound;
        setChosen(`sound:${soundId}`);
      }}
    >
      {sources.length > 0 ? (
        <div className="space-y-1.5">
          <Label htmlFor="split-clip">音频</Label>
          <Select value={encode(source)} onValueChange={setChosen}>
            <SelectTrigger id="split-clip" className="w-full">
              <SelectValue placeholder="选一条音频" />
            </SelectTrigger>
            <SelectContent>
              {dropped && (
                <SelectGroup>
                  <SelectLabel>拖进来的音频 · 分到新轨道</SelectLabel>
                  <SelectItem value={`sound:${dropped.id}`}>{dropped.name}</SelectItem>
                </SelectGroup>
              )}
              {clips.length > 0 && (
                <SelectGroup>
                  <SelectLabel>时间线上的音频 · 就地拆开</SelectLabel>
                  {clips.map((c) => (
                    <SelectItem key={c.id} value={`clip:${c.id}`}>
                      {c.sound?.name ?? c.speaker ?? c.text ?? "片段"}
                      {c.start_s > 0 && (
                        <span className="text-muted-foreground"> · {c.start_s.toFixed(1)}s</span>
                      )}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
            </SelectContent>
          </Select>
        </div>
      ) : (
        <div className="border-border text-muted-foreground rounded-lg border border-dashed px-3 py-4 text-xs leading-relaxed">
          把作品库里的一条音频拖到这里（或者拖到时间线上），就能把它拆开。
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="split-preset">保留</Label>
          <Select value={preset.id} onValueChange={setPresetId}>
            <SelectTrigger id="split-preset" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SPLIT_PRESETS.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="split-model">模型</Label>
          <Select value={separator?.id ?? ""} onValueChange={setSeparatorId}>
            <SelectTrigger id="split-model" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {separators.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <Button className="w-full" disabled={busy || source === null || separator === null} onClick={run}>
        {busy ? <Loader2Icon className="animate-spin" /> : <ScissorsIcon />}
        {busy ? "正在分离…" : source?.kind === "sound" ? "分离到新轨道" : "就地拆开这段"}
      </Button>
      <p className="text-muted-foreground text-[11px] leading-relaxed">
        {source?.kind === "sound"
          ? "原曲留在作品库里，分出来的轨落在新轨道上，从播放头开始。也可以直接把作品库里的音频拖到这个面板上。"
          : "原片段会被它分出来的轨道替换，可以撤销。「人声 + 伴奏」留两条：人声一条，其余合成一条。"}
      </p>
    </div>
  );
}
