/**
 * 音频处理 — one dialog for everything that used to be one button per effect.
 *
 * The detail page used to carry a toolbar of single-purpose buttons (trim,
 * reverse, gain, normalise, noise reduction, EQ, pitch…), and every click wrote
 * a new derived sound: three effects were three new rows in the take's family,
 * which is what "3 个分轨" over a song that was never split actually was. Here
 * the effects are ticked first, run as one pass, and shown as a before/after
 * pair; nothing reaches the library until the result is kept, and a discarded
 * result leaves no trace.
 *
 * The pass itself is the server's (`POST /api/sounds/:id/process`), and it
 * writes what it renders to a preview file rather than to the library —
 * `saveProcessedSound` promotes exactly those bytes, so the take that is saved
 * is the one that was auditioned.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { formatClock } from "@/lib/format";
import {
  AudioWaveformIcon,
  CheckIcon,
  GaugeIcon,
  Loader2Icon,
  MusicIcon,
  PauseIcon,
  PlayIcon,
  ScissorsIcon,
  SparklesIcon,
  Volume2Icon,
  WindIcon,
  ArrowLeftRightIcon,
} from "@/lib/icons";
import { cn } from "@/lib/utils";
import { usePlayerStore } from "@/lib/player-store";
import { api, type Sound, type SoundEditOp, type SoundEditRequest, type SoundProcessPreview } from "@/lib/api";
import { useProcessSound, useSaveProcessedSound } from "@/lib/queries";

/** Everything the dialog offers, in the order it is shown (the server applies
 *  it in its own order — see `PROCESS_ORDER`). */
type OpKey = SoundEditOp;

const OP_ORDER: OpKey[] = [
  "trim",
  "denoise",
  "vocal",
  "highpass",
  "lowpass",
  "gain",
  "normalize",
  "peak",
  "pitch",
  "stretch",
  "reverse",
];

/** A message fit for a toast: media errors are `DOMException`s whose `message`
 *  carries the useful part ("no supported source", the play() refusal). */
function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

export interface SoundProcessDialogProps {
  sound: Sound;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A range marked on the waveform, offered as the trim's default. */
  selection?: { start: number; end: number } | null;
}

export function SoundProcessDialog({ sound, open, onOpenChange, selection }: SoundProcessDialogProps) {
  const process = useProcessSound();
  const keep = useSaveProcessedSound();

  const total = sound.duration_s || 0;
  const [enabled, setEnabled] = useState<Partial<Record<OpKey, boolean>>>({});
  const [trim, setTrim] = useState({ start: 0, end: total });
  const [denoise, setDenoise] = useState(0.4);
  const [vocal, setVocal] = useState(0.5);
  const [highpass, setHighpass] = useState(70);
  const [lowpass, setLowpass] = useState(15000);
  const [gainDb, setGainDb] = useState(0);
  const [targetLufs, setTargetLufs] = useState(-16);
  const [semitones, setSemitones] = useState(0);
  const [rate, setRate] = useState(1);
  const [preview, setPreview] = useState<SoundProcessPreview | null>(null);
  const [side, setSide] = useState<"before" | "after">("before");
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);

  const beforeRef = useRef<HTMLAudioElement | null>(null);
  const afterRef = useRef<HTMLAudioElement | null>(null);

  // Opening the dialog starts on the marked range, when there is one: "process
  // this bit" is what a selection means everywhere else in the editor.
  useEffect(() => {
    if (!open) return;
    const start = selection ? Math.max(0, Math.min(selection.start, total)) : 0;
    const end = selection ? Math.max(start + 0.1, Math.min(selection.end, total)) : total;
    setTrim({ start, end });
    if (selection) setEnabled((on) => ({ ...on, trim: true }));
  }, [open, selection, total]);

  // Opening this is a request to listen to *this*, so whatever else is audible
  // stops first. The dock is the usual one: opening 音频处理 over a playing song
  // otherwise started a second source the moment the preview was played, and
  // two copies of the same take make the comparison meaningless.
  useEffect(() => {
    if (open) {
      usePlayerStore.getState().stop();
      return;
    }
    // Closed: whatever this dialog was playing stops with it.
    beforeRef.current?.pause();
    afterRef.current?.pause();
  }, [open]);

  const reset = useCallback(() => {
    // A discarded preview unmounts its <audio>: a detached element can keep
    // playing in some engines, so silence both sides before letting them go.
    for (const ref of [beforeRef, afterRef]) {
      const el = ref.current;
      if (el && !el.paused) el.pause();
    }
    setPreview(null);
    setSide("before");
    setPos(0);
    setPlaying(false);
  }, []);

  // Closing a dialog that still holds a preview throws it away: the file is
  // only ever the audition it was made for.
  const closeWith = useCallback(
    (next: boolean) => {
      if (!next && preview) void api.discardProcessPreview(preview.token).catch(() => {});
      if (!next) {
        reset();
        setEnabled({});
      }
      onOpenChange(next);
    },
    [preview, reset, onOpenChange],
  );

  const ops = useMemo<SoundEditRequest[]>(() => {
    const out: SoundEditRequest[] = [];
    if (enabled.trim) out.push({ op: "trim", start_s: trim.start, end_s: trim.end });
    if (enabled.reverse) out.push({ op: "reverse" });
    if (enabled.pitch) out.push({ op: "pitch", semitones });
    if (enabled.stretch) out.push({ op: "stretch", rate });
    if (enabled.denoise) out.push({ op: "denoise", strength: denoise });
    if (enabled.vocal) out.push({ op: "vocal", strength: vocal });
    if (enabled.highpass) out.push({ op: "highpass", cutoff_hz: highpass });
    if (enabled.lowpass) out.push({ op: "lowpass", cutoff_hz: lowpass });
    if (enabled.gain) out.push({ op: "gain", gain_db: gainDb });
    if (enabled.normalize) out.push({ op: "normalize", target_lufs: targetLufs });
    if (enabled.peak) out.push({ op: "peak", target_lufs: -1 });
    return out;
  }, [enabled, trim, denoise, vocal, highpass, lowpass, gainDb, targetLufs, semitones, rate]);

  const run = () => {
    if (ops.length === 0) return;
    process.mutate(
      { id: sound.id, ops },
      {
        onSuccess: (result) => {
          setPreview(result);
          setSide("after");
          setPos(0);
        },
      },
    );
  };

  /* ------------------------------------------------------------- audition */

  /** The element for a side, read at call time rather than captured: the
   *  dialog's children mount in a portal, so a handler closed over a render
   *  made before they existed holds `null` forever. */
  const elFor = (which: "before" | "after") => (which === "before" ? beforeRef : afterRef).current;

  /**
   * What the pass did to the timeline, and therefore what 处理前 is.
   *
   * A trimmed pass turns 处理前 into a *window* of the take: playing the whole
   * 3-minute song against a 30-second excerpt is comparing two different
   * pieces of music, which is what this dialog did before. Both sides now run
   * on the same span, so switching sides is switching the same seconds.
   */
  const trimmed = (preview?.applied ?? []).includes("trim");
  const winStart = trimmed ? Math.max(0, Math.min(trim.start, total)) : 0;
  const winEnd = trimmed ? Math.min(total, Math.max(winStart + 0.1, trim.end)) : total;
  const beforeSpan = Math.max(0.1, winEnd - winStart);
  const afterSpan = preview?.duration_s ?? total;
  const spanOf = (which: "before" | "after") => (which === "after" ? afterSpan : beforeSpan);

  /** Where `el` is, counted from the start of its own side's span. 处理前's
   *  media element still holds the whole file, so its window starts at
   *  `winStart` rather than at zero. */
  const virtualAt = (which: "before" | "after", el: HTMLAudioElement) =>
    Math.max(0, el.currentTime - (which === "before" ? winStart : 0));

  /** Seek `el` to `v` seconds into its side's span, clamped to that span. */
  const place = (which: "before" | "after", el: HTMLAudioElement, v: number) => {
    const target = Math.max(0, Math.min(spanOf(which), v));
    try {
      el.currentTime = target + (which === "before" ? winStart : 0);
    } catch {
      /* not seekable yet */
    }
    return target;
  };

  /** Switch sides without moving the playhead: the whole point of a before/after
   *  pair is hearing the same second twice — and with exactly one source, so
   *  the outgoing version is stopped before the incoming one starts. */
  const switchSide = (next: "before" | "after") => {
    if (next === side) return;
    const from = elFor(side);
    const to = elFor(next);
    const at = from ? virtualAt(side, from) : pos;
    const wasPlaying = from ? !from.paused : false;
    const rel = spanOf(side) > 0 ? Math.min(1, at / spanOf(side)) : 0;
    if (from && !from.paused) from.pause();
    let landed = rel * spanOf(next);
    if (to) {
      landed = place(next, to, landed);
      if (wasPlaying) {
        void to.play().catch((err: unknown) => {
          setPlaying(false);
          toast.error("Could not play that version", { description: errorText(err) });
        });
      }
    }
    setSide(next);
    setPos(landed);
  };

  const toggle = () => {
    const el = elFor(side);
    if (!el) return;
    if (el.paused) {
      // 处理前 is a window for a trimmed pass: never start in the part that was
      // cut away, and rewind to the window's start once it has run to the end.
      if (side === "before" && trimmed && (el.currentTime < winStart || el.currentTime >= winEnd - 0.05)) {
        el.currentTime = winStart;
        setPos(0);
      }
      // One source at a time, even if the other side somehow kept playing.
      const other = elFor(side === "before" ? "after" : "before");
      if (other && !other.paused) other.pause();
      void el.play().catch((err: unknown) => {
        setPlaying(false);
        toast.error("Could not play that version", { description: errorText(err) });
      });
    } else {
      el.pause();
    }
  };

  const seek = (v: number) => {
    const el = elFor(side);
    if (!el) return;
    setPos(place(side, el, v));
  };

  // The readout follows whichever element is audible, and so does the play
  // button: reading the element every frame means a pause that came from
  // somewhere else (a side switch, the window's end, the media erroring) can
  // never leave the two out of step.
  useEffect(() => {
    if (!preview) return;
    let raf = 0;
    const tick = () => {
      const el = elFor(side);
      if (el) {
        if (side === "before" && trimmed && !el.paused && el.currentTime >= winEnd - 0.01) {
          // The window ended: stop and rewind so the excerpt can be replayed
          // instead of running on into the audio that was cut away.
          el.pause();
          el.currentTime = winStart;
          setPos(0);
          setPlaying(false);
        } else {
          setPos(virtualAt(side, el));
          setPlaying(!el.paused);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // `elFor` reads the refs, so only these values matter here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview, side, trimmed, winStart, winEnd]);

  const sideSpan = spanOf(side);
  // 处理前's peaks are cut to the same window, or the strip would show the
  // shape of the whole take above a playhead that only covers part of it.
  const beforePeaks = useMemo(() => {
    const all = sound.peaks ?? [];
    if (!trimmed || !all.length || total <= 0) return all;
    const from = Math.floor((winStart / total) * all.length);
    const to = Math.max(from + 1, Math.ceil((winEnd / total) * all.length));
    return all.slice(from, to);
  }, [sound.peaks, trimmed, winStart, winEnd, total]);
  const peaks = side === "after" ? (preview?.peaks ?? []) : beforePeaks;
  const pct = sideSpan > 0 ? Math.min(100, (pos / sideSpan) * 100) : 0;
  const applied = preview?.applied ?? [];

  return (
    <Dialog open={open} onOpenChange={closeWith}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SparklesIcon className="text-(--accent-ink) size-4" aria-hidden="true" />
            音频处理
          </DialogTitle>
          <DialogDescription>
            {preview
              ? "先与原版对比试听，再保存为一个新版本或丢弃。"
              : "勾选要做的处理，一次跑完。不会改动原曲。"}
          </DialogDescription>
        </DialogHeader>

        {!preview ? (
          <>
            <div className="max-h-[58vh] space-y-2 overflow-y-auto pr-1">
              {OP_ORDER.map((key) => (
                <OpRow
                  key={key}
                  op={key}
                  enabled={Boolean(enabled[key])}
                  onToggle={(on) => setEnabled((prev) => ({ ...prev, [key]: on }))}
                >
                  {key === "trim" && (
                    <>
                      <Param label="From" value={formatClock(trim.start)}>
                        <Slider
                          min={0}
                          max={Math.max(1, total)}
                          step={0.1}
                          value={[trim.start]}
                          onValueChange={([v]) =>
                            setTrim((t) => ({ start: Math.min(v, t.end - 0.2), end: t.end }))
                          }
                        />
                      </Param>
                      <Param label="To" value={formatClock(trim.end)}>
                        <Slider
                          min={0}
                          max={Math.max(1, total)}
                          step={0.1}
                          value={[trim.end]}
                          onValueChange={([v]) =>
                            setTrim((t) => ({ end: Math.max(v, t.start + 0.2), start: t.start }))
                          }
                        />
                      </Param>
                    </>
                  )}
                  {key === "denoise" && (
                    <Param label="Strength" value={denoise.toFixed(2)}>
                      <Slider min={0} max={1} step={0.05} value={[denoise]} onValueChange={([v]) => setDenoise(v)} />
                    </Param>
                  )}
                  {key === "vocal" && (
                    <Param label="Strength" value={vocal.toFixed(2)}>
                      <Slider min={0} max={1} step={0.05} value={[vocal]} onValueChange={([v]) => setVocal(v)} />
                    </Param>
                  )}
                  {key === "highpass" && (
                    <Param label="Cut below" value={`${highpass} Hz`}>
                      <Slider
                        min={20}
                        max={2000}
                        step={10}
                        value={[highpass]}
                        onValueChange={([v]) => setHighpass(v)}
                      />
                    </Param>
                  )}
                  {key === "lowpass" && (
                    <Param label="Cut above" value={`${lowpass} Hz`}>
                      <Slider
                        min={1000}
                        max={20000}
                        step={100}
                        value={[lowpass]}
                        onValueChange={([v]) => setLowpass(v)}
                      />
                    </Param>
                  )}
                  {key === "gain" && (
                    <Param label="Gain" value={`${gainDb > 0 ? "+" : ""}${gainDb} dB`}>
                      <Slider min={-24} max={24} step={0.5} value={[gainDb]} onValueChange={([v]) => setGainDb(v)} />
                    </Param>
                  )}
                  {key === "normalize" && (
                    <Param label="Target" value={`${targetLufs} LUFS`}>
                      <Slider
                        min={-40}
                        max={-6}
                        step={1}
                        value={[targetLufs]}
                        onValueChange={([v]) => setTargetLufs(v)}
                      />
                    </Param>
                  )}
                  {key === "pitch" && (
                    <Param label="Pitch shift" value={`${semitones > 0 ? "+" : ""}${semitones} st`}>
                      <Slider
                        min={-12}
                        max={12}
                        step={1}
                        value={[semitones]}
                        onValueChange={([v]) => setSemitones(v)}
                      />
                    </Param>
                  )}
                  {key === "stretch" && (
                    <Param label="Speed" value={`${rate.toFixed(2)}×`}>
                      <Slider min={0.5} max={2} step={0.05} value={[rate]} onValueChange={([v]) => setRate(v)} />
                    </Param>
                  )}
                </OpRow>
              ))}
            </div>

            <DialogFooter className="gap-2">
              <Button variant="ghost" onClick={() => closeWith(false)}>
                取消
              </Button>
              <Button disabled={ops.length === 0 || process.isPending} onClick={run}>
                {process.isPending ? (
                  <>
                    <Loader2Icon className="animate-spin" aria-hidden="true" />
                    处理中…
                  </>
                ) : (
                  <>
                    <SparklesIcon aria-hidden="true" />
                    处理
                  </>
                )}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <p className="text-muted-foreground text-xs">
              已应用：{appliedLabels(applied)}
            </p>

            <div className="bg-muted/40 ring-border/60 rounded-lg p-3 ring-1 ring-inset">
              <div className="flex items-center gap-2">
                <Button size="icon" className="rounded-full" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
                  {playing ? <PauseIcon /> : <PlayIcon className="ml-0.5" />}
                </Button>
                <div className="bg-background ring-border/60 flex min-w-0 flex-1 rounded-md p-0.5 ring-1" role="tablist">
                  {(["before", "after"] as const).map((id) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={side === id}
                      onClick={() => switchSide(id)}
                      className={cn(
                        "flex-1 rounded px-2 py-1 text-xs font-medium transition-colors",
                        side === id
                          ? "bg-background text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {id === "before" ? "处理前" : "处理后"}
                    </button>
                  ))}
                </div>
              </div>

              <Peaks peaks={peaks} pct={pct} className="mt-2" />

              <div className="mt-1 flex items-center gap-2">
                <span className="readout text-muted-foreground w-10 text-right tabular-nums">{formatClock(pos)}</span>
                <Slider
                  aria-label="Position"
                  thumbLabel="Position"
                  className="flex-1"
                  min={0}
                  max={Math.max(0.1, sideSpan)}
                  step={0.05}
                  value={[Math.min(pos, sideSpan)]}
                  onValueChange={([v]) => seek(v)}
                />
                <span className="readout text-muted-foreground w-10 tabular-nums">{formatClock(sideSpan)}</span>
              </div>
              <p className="text-muted-foreground mt-1.5 text-[11px]">
                {trimmed
                  ? "处理前只播放你选中的那一段；切换版本时播放位置不变，同一时间只有一个版本在响。"
                  : "切换版本时播放位置不变，同一时间只有一个版本在响。"}
              </p>
            </div>

            <DialogFooter className="gap-2">
              <Button
                variant="ghost"
                disabled={keep.isPending}
                onClick={() => {
                  void api.discardProcessPreview(preview.token).catch(() => {});
                  reset();
                }}
              >
                丢弃
              </Button>
              <Button
                disabled={keep.isPending}
                onClick={() =>
                  keep.mutate(
                    { id: sound.id, token: preview.token },
                    {
                      onSuccess: (saved) => {
                        toast.success("Saved as a new take", { description: saved.name });
                        reset();
                        onOpenChange(false);
                      },
                    },
                  )
                }
              >
                {keep.isPending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <CheckIcon aria-hidden="true" />}
                保存为新曲目
              </Button>
            </DialogFooter>
          </>
        )}

        {/* Two elements, one audible: switching copies the playhead across, so
            the same second is what you hear on both sides. Play state comes
            from the frame loop above, not from these events — the loop reads
            the element each frame, so a pause the handlers missed cannot leave
            the button saying "playing" over silence. */}
        <audio ref={beforeRef} src={sound.file} preload="auto" className="hidden" />
        {preview && <audio ref={afterRef} src={preview.file} preload="auto" className="hidden" />}
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's one-line record of what it did, in the order it ran. */
function appliedLabels(ops: SoundEditOp[]): string {
  const names: Record<SoundEditOp, string> = {
    trim: "选定时间范围",
    denoise: "降噪",
    vocal: "人声自然化",
    highpass: "高通",
    lowpass: "低通",
    gain: "增益",
    normalize: "响度标准化",
    peak: "峰值标准化",
    pitch: "音高",
    stretch: "变速",
    reverse: "反向",
  };
  return ops.map((op) => names[op]).join(" · ");
}

const OP_META: Record<OpKey, { title: string; hint: string; icon: typeof ScissorsIcon }> = {
  trim: { title: "选定时间范围", hint: "只保留这一段，其余丢掉。", icon: ScissorsIcon },
  denoise: { title: "降噪", hint: "去掉音乐底下持续的嘶嘶声和沙沙声。", icon: WindIcon },
  vocal: { title: "人声自然化", hint: "减轻生成人声的机械平稳感：收齿音，补一点气声。", icon: SparklesIcon },
  highpass: { title: "高通", hint: "切掉低频的隆隆声。", icon: AudioWaveformIcon },
  lowpass: { title: "低通", hint: "切掉高频的嘶声。", icon: AudioWaveformIcon },
  gain: { title: "增益", hint: "整体调 loudness，不改变动态。", icon: Volume2Icon },
  normalize: { title: "响度标准化", hint: "把整首的响度对齐到一个目标（LUFS）。", icon: GaugeIcon },
  peak: { title: "峰值标准化", hint: "把最响的采样提到满刻度，其余按比例放大。", icon: GaugeIcon },
  pitch: { title: "音高", hint: "整体升降调，时长不变。", icon: MusicIcon },
  stretch: { title: "变速", hint: "快了变短、慢了变长，音高不变。", icon: MusicIcon },
  reverse: { title: "反向", hint: "整段倒过来放。", icon: ArrowLeftRightIcon },
};

function OpRow({
  op,
  enabled,
  onToggle,
  children,
}: {
  op: OpKey;
  enabled: boolean;
  onToggle: (on: boolean) => void;
  children?: React.ReactNode;
}) {
  const meta = OP_META[op];
  const Icon = meta.icon;
  return (
    <div
      className={cn(
        "rounded-lg border p-2.5 transition-colors",
        enabled ? "border-(--accent-ink)/40 bg-(--accent-ink)/5" : "border-border/70",
      )}
    >
      <div className="flex items-start gap-2">
        <Icon className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm leading-tight font-medium">{meta.title}</p>
          <p className="text-muted-foreground mt-0.5 text-xs leading-snug">{meta.hint}</p>
        </div>
        <Switch checked={enabled} onCheckedChange={onToggle} aria-label={meta.title} />
      </div>
      {enabled && children ? <div className="mt-2 space-y-2 pl-6">{children}</div> : null}
    </div>
  );
}

function Param({ label, value, children }: { label: string; value: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">{value}</span>
      </div>
      {children}
    </div>
  );
}

/** A strip of the take's own peaks, with the played part filled in. Cheap on
 *  purpose: this is a shape to compare, not a waveform to edit. */
function Peaks({ peaks, pct, className }: { peaks: number[]; pct: number; className?: string }) {
  const bars = useMemo(() => {
    if (!peaks.length) return [] as number[];
    const want = 96;
    const step = peaks.length / want;
    return Array.from({ length: want }, (_, i) => {
      const from = Math.floor(i * step);
      const to = Math.max(from + 1, Math.floor((i + 1) * step));
      let best = 0;
      for (let j = from; j < to && j < peaks.length; j++) best = Math.max(best, peaks[j] ?? 0);
      return best;
    });
  }, [peaks]);
  return (
    <div className={cn("flex h-10 items-center gap-px", className)} aria-hidden="true">
      {bars.map((v, i) => (
        <span
          key={i}
          className={cn(
            "flex-1 rounded-full",
            (i / Math.max(1, bars.length)) * 100 <= pct ? "bg-(--accent-ink)" : "bg-foreground/25",
          )}
          style={{ height: `${Math.max(6, v * 100)}%` }}
        />
      ))}
    </div>
  );
}
