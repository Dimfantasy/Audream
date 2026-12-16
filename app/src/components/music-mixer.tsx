/**
 * The music workbench's mixer.
 *
 * One strip per lane, with the same mute, solo and gain the track head
 * carries, and the selected lane's insert chain underneath. The timeline is
 * still the arrangement; this is where a non-musician can see the few things
 * that change how it sounds without hunting for M/S in a lane header.
 *
 * The effects are the existing per-track devices. They are heard on the
 * timeline; the export still applies volume, mute and solo only, and the note
 * says so rather than letting the mix look more finished than the file is.
 */

import { Button } from "@/components/ui/button";
import { DeviceCards } from "@/components/device-rack";
import type { DeviceSpec, TrackDevices } from "@/lib/devices";
import type { StoryTrack, TrackPatch } from "@/lib/api";
import { laneColor } from "@/lib/lanes";
import { cn } from "@/lib/utils";

export interface MusicMixerProps {
  /** Lanes to draw strips for. The spare lane under the last track is not one. */
  lanes: number[];
  tracks: StoryTrack[];
  devices: TrackDevices;
  lane: number;
  onLane: (lane: number) => void;
  onTrack: (lane: number, patch: TrackPatch) => void;
  onDevices: (lane: number, devices: DeviceSpec[]) => void;
  readOnly?: boolean;
}

function trackName(tracks: StoryTrack[], lane: number): string {
  return tracks.find((track) => track.track_index === lane)?.name ?? `Track ${lane}`;
}

export function MusicMixer({
  lanes,
  tracks,
  devices,
  lane,
  onLane,
  onTrack,
  onDevices,
  readOnly = false,
}: MusicMixerProps) {
  const strips = lanes.length > 0 ? lanes : [lane];
  const activeName = trackName(tracks, lane);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-border/60 flex shrink-0 gap-2 overflow-x-auto border-b p-2">
        {strips.map((index) => {
          const track = tracks.find((item) => item.track_index === index);
          const muted = track?.muted ?? false;
          const soloed = track?.soloed ?? false;
          const gain = track?.gain_db ?? 0;
          const active = index === lane;
          return (
            <div
              key={index}
              role="group"
              aria-label={trackName(tracks, index)}
              className={cn(
                "bg-background flex w-40 shrink-0 cursor-pointer flex-col gap-1.5 rounded-lg border p-2 transition-colors",
                active ? "border-primary/60 bg-primary/5" : "border-border/70 hover:border-border",
              )}
              onClick={() => onLane(index)}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="h-5 w-1 shrink-0 rounded-full"
                  style={{ background: laneColor(index) }}
                  aria-hidden="true"
                />
                <span className="truncate text-xs font-medium">{trackName(tracks, index)}</span>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant={muted ? "secondary" : "ghost"}
                  size="icon-sm"
                  className="size-5 text-[10px] font-semibold"
                  aria-label={muted ? `Unmute track ${index}` : `Mute track ${index}`}
                  aria-pressed={muted}
                  disabled={readOnly}
                  onClick={(event) => {
                    event.stopPropagation();
                    onTrack(index, { muted: !muted });
                  }}
                >
                  M
                </Button>
                <Button
                  variant={soloed ? "secondary" : "ghost"}
                  size="icon-sm"
                  className={cn(
                    "size-5 text-[10px] font-semibold",
                    soloed && "text-primary",
                  )}
                  aria-label={soloed ? `Unsolo track ${index}` : `Solo track ${index}`}
                  aria-pressed={soloed}
                  disabled={readOnly}
                  onClick={(event) => {
                    event.stopPropagation();
                    onTrack(index, { soloed: !soloed });
                  }}
                >
                  S
                </Button>
                <input
                  type="range"
                  min={-30}
                  max={6}
                  step={1}
                  value={gain}
                  aria-label={`Volume for track ${index}`}
                  className="accent-primary h-1 min-w-0 flex-1 cursor-pointer"
                  disabled={readOnly}
                  onChange={(event) => onTrack(index, { gain_db: Number(event.target.value) })}
                />
                <span className="w-9 shrink-0 text-right font-mono text-[10px] tabular-nums">
                  {gain > 0 ? `+${gain}` : gain} dB
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <div className="mb-1.5 flex min-w-0 items-baseline gap-2">
          <span className="text-xs font-medium">Effects</span>
          <span className="text-muted-foreground truncate text-xs">{activeName}</span>
        </div>
        <DeviceCards
          tracks={tracks}
          devices={devices}
          lane={lane}
          onChange={onDevices}
          readOnly={readOnly}
        />
        <p className="text-muted-foreground mt-2 text-[11px] leading-relaxed">
          Effects are heard while you listen. Export applies track volume, mute and solo only.
        </p>
      </div>
    </div>
  );
}
