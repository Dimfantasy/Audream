/**
 * 音频分离 — the studio's own module for splitting a clip into stems.
 *
 * The clip menu has had "split into stems…" for a while, which is right for
 * one clip and invisible for the thing people actually do: take a song, hear
 * the vocal alone, and put the backing under a re-voiced take. This panel is
 * that gesture in one place — pick the clip, pick what to keep, run — and it
 * lays the stems out exactly as the menu does (see the studio's
 * `separateClip`), so the result is the same arrangement either way.
 */

import { useMemo, useState } from "react";

import { Loader2Icon, ScissorsIcon } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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

/** The clips that can be split: a segment with an audio take behind it. */
export function splittableClips(lines: StorySegment[]): StorySegment[] {
  return lines.filter((line) => Boolean(line.sound_id));
}

export function SplitPanel({
  lines,
  separators,
  busy,
  onSplit,
}: {
  lines: StorySegment[];
  separators: { id: string; name: string }[];
  /** A split is already running — separation is one at a time by design. */
  busy: boolean;
  onSplit: (segment: StorySegment, stems: StemSelection | null, separatorId: string) => void;
}) {
  const clips = useMemo(() => splittableClips(lines), [lines]);
  const [clipId, setClipId] = useState("");
  const [presetId, setPresetId] = useState(SPLIT_PRESETS[0]!.id);
  const [separatorId, setSeparatorId] = useState("");

  const clip = clips.find((c) => c.id === clipId) ?? clips[0] ?? null;
  const separator = separators.find((s) => s.id === separatorId) ?? separators[0] ?? null;
  const preset = SPLIT_PRESETS.find((p) => p.id === presetId) ?? SPLIT_PRESETS[0]!;

  if (clips.length === 0) {
    return (
      <p className="text-muted-foreground px-3 py-4 text-xs leading-relaxed">
        时间线上还没有带音频的片段。先把一条声音拖上轨道，再回来分离。
      </p>
    );
  }

  if (separators.length === 0) {
    return (
      <p className="text-muted-foreground px-3 py-4 text-xs leading-relaxed">
        还没有可用的人声分离模型。去「模型」页下载 HTDemucs。
      </p>
    );
  }

  return (
    <div className="space-y-3 px-3 pb-3">
      <div className="space-y-1.5">
        <Label htmlFor="split-clip">片段</Label>
        <Select value={clip?.id ?? ""} onValueChange={setClipId}>
          <SelectTrigger id="split-clip" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {clips.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.sound?.name ?? c.speaker ?? c.text ?? "片段"}
                <span className="text-muted-foreground"> · {c.start_s.toFixed(1)}s</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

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

      <Button
        className="w-full"
        disabled={busy || !clip || !separator}
        onClick={() => clip && separator && onSplit(clip, preset.stems, separator.id)}
      >
        {busy ? <Loader2Icon className="animate-spin" /> : <ScissorsIcon />}
        {busy ? "正在分离…" : "分离到新轨道"}
      </Button>
      <p className="text-muted-foreground text-[11px] leading-relaxed">
        原片段会被它分出来的轨道替换，可以撤销。「人声 + 伴奏」留两条：人声一条，其余合成一条。
      </p>
    </div>
  );
}
