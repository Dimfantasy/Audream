/**
 * Making a singing voice out of a song.
 *
 * `/voice/new/song` is the music half of Voice creation. A singing voice is
 * the same object a reading voice is — a reference clip — so what this page
 * really does is get a clean vocal out of a mix and cut a stretch of it:
 *
 *   1. pick a song already in the library,
 *   2. run stem separation and keep only `vocals` (the other stems are never
 *      written — see the server's runSeparate),
 *   3. show that whole vocal track, with a selection the user can drag, or
 *      let 自动截取 pick the fullest stretch,
 *   4. upload the selected seconds as a voice with `purpose: "singing"`.
 *
 * The cut happens in the browser (decode → slice → WAV) because the voice
 * endpoints already take an uploaded WAV; the server needs no new slicing
 * route, and what is saved is exactly what was heard in the selection.
 *
 * The reference rules are the reading ones (server/src/audio/reference.ts):
 * 1–60 seconds for the clip. A singing voice usually wants the shorter end —
 * a verse or a chorus, not the whole take.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  Loader2Icon,
  MusicIcon,
  PlayIcon,
  ScissorsIcon,
  SquareIcon,
  UploadIcon,
  WandSparklesIcon,
} from "@/lib/icons";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isReady } from "@/components/voice-shared";
import { useJobStream } from "@/hooks/use-job-stream";
import { AUDIO_ACCEPT, encodeWav, stemOf } from "@/lib/audio-file";
import {
  useModels,
  useSeparateSound,
  useSound,
  useSounds,
  useUploadVoice,
} from "@/lib/queries";
import { cn } from "@/lib/utils";

/** Mirrors of server/src/audio/reference.ts. */
const MIN_CLIP_S = 1;
const MAX_CLIP_S = 60;
/** What 自动截取 aims for. Twelve seconds was one phrase; a verse or a chorus
 *  carries the timbre better, and the reference limit is 60 s per clip, so
 *  thirty is the sweet spot rather than the ceiling. */
const AUTO_WINDOW_S = 30;

/** Decode bytes the browser can already play into samples we can slice. */
async function decodeBlob(blob: Blob): Promise<AudioBuffer> {
  const bytes = await blob.arrayBuffer();
  // One context per decode and closed after: browsers cap how many can exist
  // at once, and this page may decode a few songs in a row.
  const ctx = new AudioContext();
  try {
    return await ctx.decodeAudioData(bytes);
  } finally {
    void ctx.close();
  }
}

/** Decode a served WAV into samples the browser can slice. */
async function decodeFile(url: string): Promise<AudioBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not read the vocal track (${response.status}).`);
  return decodeBlob(await response.blob());
}

/** One maximum per bucket, for the waveform. */
function peaksOf(buffer: AudioBuffer, buckets = 1600): Float32Array {
  const peaks = new Float32Array(buckets);
  const data = buffer.getChannelData(0);
  const step = data.length / buckets;
  for (let i = 0; i < buckets; i++) {
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    let peak = 0;
    for (let j = from; j < to && j < data.length; j++) {
      const v = Math.abs(data[j]!);
      if (v > peak) peak = v;
    }
    peaks[i] = peak;
  }
  return peaks;
}

/** Per-frame loudness, for picking the fullest stretch of a take. */
function loudness(data: Float32Array, sampleRate: number, hopS = 0.25): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate * hopS));
  const frames = Math.floor(data.length / hop);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const from = i * hop;
    const to = Math.min(from + hop, data.length);
    let sum = 0;
    for (let j = from; j < to; j++) sum += data[j]! * data[j]!;
    out[i] = Math.sqrt(sum / Math.max(1, to - from));
  }
  return out;
}

/** The window whose average loudness is highest — a chorus over an intro. */
function bestWindow(buffer: AudioBuffer, seconds: number): { start: number; end: number } {
  const data = buffer.getChannelData(0);
  const perS = 4;
  const levels = loudness(data, buffer.sampleRate, 1 / perS);
  const span = Math.max(1, Math.min(levels.length, Math.round(seconds * perS)));
  let acc = 0;
  let bestStart = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < levels.length; i++) {
    acc += levels[i]!;
    if (i >= span) acc -= levels[i - span]!;
    if (i >= span - 1) {
      const score = acc / span;
      if (score > bestScore) {
        bestScore = score;
        bestStart = i - span + 1;
      }
    }
  }
  const start = Math.min(
    Math.max(0, bestStart / perS),
    Math.max(0, buffer.duration - Math.min(seconds, buffer.duration)),
  );
  return { start, end: Math.min(buffer.duration, start + Math.min(seconds, buffer.duration)) };
}

/* ------------------------------------------------------------------ wave */

/**
 * The whole vocal track, with a draggable selection.
 *
 * Drawn from the decoded samples rather than from the sound's stored peaks so
 * the same buffer the cut is taken from is the one on screen; the peaks here
 * are one maximum per pixel column.
 */
function VocalWave({
  peaks,
  duration,
  selection,
  onChange,
  height = 120,
}: {
  peaks: Float32Array | null;
  /** Length of the whole track, in seconds — what a drag maps onto. */
  duration: number;
  selection: { start: number; end: number };
  onChange: (next: { start: number; end: number }) => void;
  height?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const anchor = useRef<number | null>(null);

  const total = peaks && peaks.length > 0 ? peaks.length : 0;

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const draw = () => {
      const width = el.clientWidth;
      if (width <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      el.width = Math.round(width * dpr);
      el.height = Math.round(height * dpr);
      const ctx = el.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      if (!peaks || peaks.length === 0) return;
      const mid = height / 2;
      const styles = getComputedStyle(el);
      ctx.fillStyle = styles.getPropertyValue("--muted-foreground").trim() || "#888";
      const step = peaks.length / width;
      for (let x = 0; x < width; x++) {
        const from = Math.floor(x * step);
        const to = Math.max(from + 1, Math.floor((x + 1) * step));
        let peak = 0;
        for (let i = from; i < to && i < peaks.length; i++) {
          const v = Math.abs(peaks[i]!);
          if (v > peak) peak = v;
        }
        const h = Math.max(1, peak * (height - 2));
        ctx.fillRect(x, mid - h / 2, 1, h);
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    return () => observer.disconnect();
  }, [peaks, height]);

  const at = (clientX: number) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return frac * duration;
  };

  return (
    <div
      ref={box}
      className="bg-muted/40 relative touch-none select-none rounded-lg"
      style={{ height }}
      onPointerDown={(e) => {
        if (total === 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const t = at(e.clientX);
        anchor.current = t;
        onChange({ start: t, end: t });
      }}
      onPointerMove={(e) => {
        if (anchor.current === null) return;
        const t = at(e.clientX);
        onChange({ start: Math.min(anchor.current, t), end: Math.max(anchor.current, t) });
      }}
      onPointerUp={() => {
        anchor.current = null;
      }}
      onPointerCancel={() => {
        anchor.current = null;
      }}
      role="presentation"
    >
      <canvas ref={canvas} className="block size-full" style={{ height }} aria-hidden />
      <div
        className="border-signal bg-signal/15 pointer-events-none absolute inset-y-0 border-x"
        style={{
          left: `${(selection.start / Math.max(duration, 0.001)) * 100}%`,
          width: `${((selection.end - selection.start) / Math.max(duration, 0.001)) * 100}%`,
        }}
      />
      {total === 0 && (
        <p className="text-muted-foreground absolute inset-0 flex items-center justify-center text-sm">
          还没有人声轨道
        </p>
      )}
    </div>
  );
}

/** What a separation is: long enough that leaving the page must not lose it.
 *  The job keeps running on the server either way, but the page also has to
 *  come back knowing which song, which job, and which vocal track it was
 *  working on — otherwise 回到这一页 looks like nothing ever happened. */
interface Memo {
  songId: string;
  sepModelId: string;
  jobId: string | null;
  vocalsId: string | null;
  /** A vocal file the user imported instead of separating one, by object URL
   *  and display name. Re-created on return from the kept decoded samples. */
  local: { url: string; name: string } | null;
  /** Decoded samples and their peaks, kept so returning re-decodes nothing. */
  buffer: AudioBuffer | null;
  peaks: Float32Array | null;
  selection: { start: number; end: number };
  name: string;
}

/** Module scope, not a store: this page is the only reader, and an app restart
 *  is the one thing it deliberately does not survive (a fresh app has a fresh
 *  library listing, and the vocal stem it wrote is findable in the Library). */
const memo: Memo = {
  songId: "",
  sepModelId: "",
  jobId: null,
  vocalsId: null,
  local: null,
  buffer: null,
  peaks: null,
  selection: { start: 0, end: 0 },
  name: "",
};

/* ------------------------------------------------------------------ page */

export function VoiceSingingCreatePage() {
  const navigate = useNavigate();
  const qc = useQueryClient();

  const models = useModels();
  const sepModels = useMemo(
    () => (models.data ?? []).filter((m) => m.task === "sep" && isReady(m)),
    [models.data],
  );
  const [sepModelId, setSepModelId] = useState(memo.sepModelId);
  useEffect(() => {
    if (!sepModelId && sepModels[0]) setSepModelId(sepModels[0].id);
  }, [sepModels, sepModelId]);

  const songs = useSounds({ limit: 200 });
  const items = songs.data?.items ?? [];
  const [searchParams] = useSearchParams();
  /** A song handed over from the Library's "make a voice from this". */
  const fromId = searchParams.get("from");
  const fromSound = useSound(fromId);
  const [songId, setSongId] = useState(memo.songId);
  const song =
    items.find((s) => s.id === songId) ??
    (fromSound.data?.id === songId ? fromSound.data : null);

  const separate = useSeparateSound();
  const upload = useUploadVoice();

  const [jobId, setJobId] = useState<string | null>(memo.jobId);
  const { job } = useJobStream(jobId);
  const [vocalsId, setVocalsId] = useState<string | null>(memo.vocalsId);
  const vocals = useSound(vocalsId);

  const [buffer, setBuffer] = useState<AudioBuffer | null>(memo.buffer);
  const [peaks, setPeaks] = useState<Float32Array | null>(memo.peaks);
  /** A vocal file the user brought themselves — no separation ran for it. */
  const [local, setLocal] = useState<{ url: string; name: string } | null>(memo.local);
  const [selection, setSelection] = useState(memo.selection);
  const [name, setName] = useState(memo.name);
  const [decoding, setDecoding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [songPlaying, setSongPlaying] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const songAudio = useRef<HTMLAudioElement>(null);
  const vocalInput = useRef<HTMLInputElement>(null);
  // Already decoded when the page is re-entered: the memo still holds it.
  const loadedFor = useRef<string | null>(memo.buffer ? memo.vocalsId : null);

  // Every change is mirrored into the memo, so a route change is a pause
  // rather than a reset.
  useEffect(() => {
    memo.songId = songId;
    memo.sepModelId = sepModelId;
    memo.jobId = jobId;
    memo.vocalsId = vocalsId;
    memo.local = local;
    memo.buffer = buffer;
    memo.peaks = peaks;
    memo.selection = selection;
    memo.name = name;
  }, [songId, sepModelId, jobId, vocalsId, local, buffer, peaks, selection, name]);

  // A finished separation names the vocal sound it wrote.
  useEffect(() => {
    if (job?.status !== "done") return;
    const id = job.result?.sounds?.[0];
    if (!id) return;
    void qc.invalidateQueries({ queryKey: ["sounds"] });
    setVocalsId(id);
  }, [job?.status, job?.result, qc]);

  // Decode the vocal track once it is in the library.
  useEffect(() => {
    const found = vocals.data;
    if (!found || loadedFor.current === found.id) return;
    loadedFor.current = found.id;
    setDecoding(true);
    void decodeFile(found.file)
      .then((decoded) => {
        setBuffer(decoded);
        setPeaks(peaksOf(decoded));
        setSelection(bestWindow(decoded, Math.min(AUTO_WINDOW_S, decoded.duration)));
        setName((n) => n || `${song?.name ?? found.name} · 人声`);
      })
      .catch((err: unknown) => {
        toast.error(err instanceof Error ? err.message : "读取人声轨道失败");
      })
      .finally(() => setDecoding(false));
  }, [vocals.data, song?.name]);

  const duration = buffer?.duration ?? 0;
  const selectedS = Math.max(0, selection.end - selection.start);
  const problems: string[] = [];
  if (buffer && selectedS < MIN_CLIP_S) problems.push(`选区至少 ${MIN_CLIP_S} 秒。`);
  if (selectedS > MAX_CLIP_S) problems.push(`选区最长 ${MAX_CLIP_S} 秒。`);

  const reset = () => {
    setJobId(null);
    setVocalsId(null);
    setBuffer(null);
    setPeaks(null);
    setLocal((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
    loadedFor.current = null;
    audio.current?.pause();
    songAudio.current?.pause();
    setPlaying(false);
    setSongPlaying(false);
    setSelection({ start: 0, end: 0 });
    setName("");
  };

  // Arriving from a take's own menu ("make a voice from this"): that song is
  // the one to work on, and whatever the page was holding gives way to it.
  const seededFrom = useRef<string | null>(null);
  useEffect(() => {
    if (!fromId || seededFrom.current === fromId) return;
    seededFrom.current = fromId;
    reset();
    setSongId(fromId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromId]);

  /** A vocal track the user already has — separated elsewhere, a stem from
   *  another tool, a dry take. Nothing is separated and nothing is written to
   *  the Library: the file stays in the page until a stretch of it is saved as
   *  a voice. */
  const importVocal = async (file: File) => {
    setDecoding(true);
    try {
      const decoded = await decodeBlob(file);
      reset();
      setLocal({ url: URL.createObjectURL(file), name: stemOf(file.name) });
      setBuffer(decoded);
      setPeaks(peaksOf(decoded));
      setSelection(bestWindow(decoded, Math.min(AUTO_WINDOW_S, decoded.duration)));
      setName(`${stemOf(file.name)} · 人声`);
    } catch {
      toast.error("这个文件读不出音频，换一个 WAV 或 MP3 试试。");
    } finally {
      setDecoding(false);
    }
  };

  /** Preview the song itself, so an instrumental is not mistaken for one with
   *  a vocal in it. */
  const toggleSong = () => {
    const el = songAudio.current;
    if (!el) return;
    if (songPlaying) {
      el.pause();
      return;
    }
    audio.current?.pause();
    void el
      .play()
      .then(() => setSongPlaying(true))
      .catch(() => setSongPlaying(false));
  };

  const startSeparate = () => {
    if (!song) return;
    reset();
    separate.mutate(
      {
        modelId: sepModelId,
        sourceSoundId: song.id,
        stems: { keep: ["vocals"], rest: "discard" },
      },
      {
        onSuccess: (ref) => setJobId(ref.job_id),
        onError: () => setJobId(null),
      },
    );
  };

  const preview = () => {
    const el = audio.current;
    if (!el) return;
    if (playing) {
      el.pause();
      return;
    }
    songAudio.current?.pause();
    el.currentTime = selection.start;
    void el
      .play()
      .then(() => setPlaying(true))
      .catch(() => setPlaying(false));
  };

  const save = async () => {
    if (!buffer) return;
    const from = Math.max(0, Math.floor(selection.start * buffer.sampleRate));
    const to = Math.min(buffer.length, Math.floor(selection.end * buffer.sampleRate));
    if (to - from < buffer.sampleRate) {
      toast.error(`选区至少 ${MIN_CLIP_S} 秒。`);
      return;
    }
    setSaving(true);
    // A fresh context only to own the buffer being written; closed right after.
    const ctx = new AudioContext();
    try {
      const slice = ctx.createBuffer(buffer.numberOfChannels, to - from, buffer.sampleRate);
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        slice.copyToChannel(buffer.getChannelData(c).subarray(from, to), c);
      }
      await upload.mutateAsync({
        name: name.trim() || "唱歌音色",
        file: encodeWav(slice),
        purpose: "singing",
      });
      // Saved is done: the next visit should start from a clean page rather
      // than the stretch that is already a voice.
      reset();
      setSongId("");
      navigate("/voice/lab");
    } catch {
      // The mutation toasts its own failure.
    } finally {
      void ctx.close();
      setSaving(false);
    }
  };

  const busy = job?.status === "queued" || job?.status === "running";
  const canSave = Boolean(buffer) && Boolean(name.trim()) && problems.length === 0 && !saving;

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <Link
          to="/voice/new"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm"
        >
          <ArrowLeftIcon className="size-4" />
          创建音色
        </Link>
        <h1 className="font-heading mt-2 text-3xl">从歌曲取人声</h1>
        <p className="text-muted-foreground text-sm">
          给一首歌，先分出人声轨，再截取一段保存成音色。换声模型（Seed-VC、SoulX-Singer
          等）用它把别人的歌唱成这个人的声音。
        </p>
      </div>

      {/* ------------------------------------------------------------ song */}
      <div className="bg-card border-border space-y-3 rounded-xl border p-5">
        <div className="flex items-center gap-2">
          <MusicIcon className="text-muted-foreground size-4" />
          <h2 className="font-display text-lg font-extrabold uppercase tracking-wide">选择歌曲</h2>
        </div>
        {items.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            作品库里还没有声音。{" "}
            <Link to="/library" className="text-foreground underline underline-offset-4">
              去打开作品库
            </Link>
            。
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="sing-song">歌曲</Label>
              <div className="flex gap-2">
                <Select
                  value={songId}
                  onValueChange={(v) => {
                    setSongId(v);
                    reset();
                  }}
                >
                  <SelectTrigger id="sing-song" className="min-w-0 flex-1">
                    <SelectValue placeholder="从作品库里选一首" />
                  </SelectTrigger>
                  <SelectContent>
                    {items.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  disabled={!song}
                  onClick={toggleSong}
                  title="先听一遍，确认这首歌里有人声"
                >
                  {songPlaying ? <SquareIcon /> : <PlayIcon />}
                  {songPlaying ? "停止" : "试听"}
                </Button>
              </div>
              {song && (
                <audio
                  ref={songAudio}
                  src={song.file}
                  preload="none"
                  onEnded={() => setSongPlaying(false)}
                  onPause={() => setSongPlaying(false)}
                  className="hidden"
                />
              )}
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="sing-model">分离模型</Label>
              {sepModels.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  没有已安装的人声分离模型。{" "}
                  <Link to="/models" className="text-foreground underline underline-offset-4">
                    去模型页
                  </Link>{" "}
                  下载 HTDemucs。
                </p>
              ) : (
                <Select value={sepModelId} onValueChange={setSepModelId}>
                  <SelectTrigger id="sing-model" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sepModels.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={!song || !sepModelId || busy || separate.isPending}
            onClick={startSeparate}
          >
            {busy || separate.isPending ? <Loader2Icon className="animate-spin" /> : <ScissorsIcon />}
            {busy ? "正在分离人声…" : song ? "分离人声" : "先选一首歌"}
          </Button>
          <span className="text-muted-foreground text-xs">
            只保留人声轨，伴奏不会写进作品库。
          </span>
        </div>

        {busy && (
          <div className="space-y-1.5">
            <Progress value={Math.round((job?.progress ?? 0) * 100)} />
            <p className="readout text-muted-foreground text-xs">
              {job?.message ?? "正在分离…"}
            </p>
            <p className="text-muted-foreground text-xs">
              分离在后台继续，切到别的页面再回来会接着显示。
            </p>
          </div>
        )}
        {job?.status === "error" && (
          <p className="text-destructive text-xs">
            {job.error ?? "分离失败。"}
          </p>
        )}
      </div>

      {/* ----------------------------------------------------------- vocals */}
      <div className="bg-card border-border space-y-3 rounded-xl border p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-lg font-extrabold uppercase tracking-wide">人声轨</h2>
            <input
              ref={vocalInput}
              type="file"
              accept={AUDIO_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void importVocal(file);
              }}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={decoding}
              onClick={() => vocalInput.current?.click()}
            >
              <UploadIcon />
              导入人声
            </Button>
          </div>
          <span className="readout text-muted-foreground text-xs">
            {duration > 0 ? `${duration.toFixed(1)}s` : "—"}
            {selectedS > 0
              ? ` · 选区 ${selection.start.toFixed(1)}–${selection.end.toFixed(1)}s（${selectedS.toFixed(1)}s）`
              : ""}
          </span>
        </div>

        <VocalWave
          peaks={peaks}
          duration={duration}
          selection={selection}
          onChange={setSelection}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={!buffer}
            onClick={() => buffer && setSelection(bestWindow(buffer, Math.min(AUTO_WINDOW_S, duration)))}
          >
            <WandSparklesIcon />
            自动截取
          </Button>
          <Button variant="outline" disabled={!buffer || selectedS <= 0} onClick={preview}>
            {playing ? <SquareIcon /> : <PlayIcon />}
            {playing ? "停止" : "试听选区"}
          </Button>
          <span className="text-muted-foreground text-xs">
            {`在波形上拖一段，或点「自动截取」取最满的一段（约 ${AUTO_WINDOW_S} 秒）。`}
          </span>
        </div>

        {buffer && (local?.url || vocals.data?.file) && (
          <audio
            ref={audio}
            src={local?.url ?? vocals.data?.file}
            preload="metadata"
            onTimeUpdate={(e) => {
              const el = e.currentTarget;
              if (el.currentTime >= selection.end) {
                el.pause();
                setPlaying(false);
              }
            }}
            onPause={() => setPlaying(false)}
            className="hidden"
          />
        )}

        {decoding && (
          <p className="readout text-muted-foreground flex items-center gap-2 text-xs">
            <Loader2Icon className="size-3.5 animate-spin" />
            正在读取人声轨道…
          </p>
        )}
        {problems.map((p) => (
          <p key={p} className="text-destructive text-xs">
            {p}
          </p>
        ))}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="sing-name">音色名称</Label>
            <Input
              id="sing-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="比如：某首歌的女声"
            />
          </div>
          <div className="flex items-end justify-end gap-2">
            <Button variant="ghost" asChild>
              <Link to="/voice/new">取消</Link>
            </Button>
            <Button disabled={!canSave} onClick={() => void save()}>
              {saving ? "保存中…" : "保存为音色"}
            </Button>
          </div>
        </div>

        <p className={
          cn(
            "text-muted-foreground text-xs",
            !buffer && "opacity-70",
          )
        }>
          保存后是一个「唱歌」音色：它的参考音频就是这段人声，换声面板会把它列在目标音色里。用自己的声音，或已经同意的人的声音。
        </p>
      </div>
    </div>
  );
}
