/**
 * Making a voice, as pages rather than a dialog.
 *
 * `/voice/new` is the hub: one card per way Audream can really make a voice.
 * Each card carries a ring gauge for how much audio that way needs. The
 * figures come from the server's reference checks
 * (`server/src/audio/reference.ts`): a clip must be at least
 * `MIN_REFERENCE_S` (1s) and at most `MAX_REFERENCE_S` (60s), a voice holds
 * at most `MAX_SAMPLES` (5) clips and `MAX_COMBINED_S` (90s) in all. They are
 * mirrored below; there is no "best" length in the code, so none is claimed.
 *
 * `/voice/new/clone` is the clone flow: drop zone and recorder on the left,
 * the filling gauge and the clips gathered so far on the right. Clips stay in
 * the browser until Save, which creates the voice from the first and adds the
 * rest — the same two endpoints the old dialog and the clips dialog used.
 * `?from=<soundId>` puts a library sound in as the first clip.
 *
 * `/voice/new/design` makes a voice out of a written description.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  FileJsonIcon,
  LibraryIcon,
  Loader2Icon,
  MicIcon,
  MusicIcon,
  SquareIcon,
  UploadIcon,
  WandSparklesIcon,
  XIcon,
} from "@/lib/icons";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TidySwitch } from "@/components/voice-clips";
import { formatClock, isReady } from "@/components/voice-shared";
import { useJobStream } from "@/hooks/use-job-stream";
import { useRecorder } from "@/hooks/use-recorder";
import { AUDIO_ACCEPT, stemOf, toWav } from "@/lib/audio-file";
import { ApiError, api, designPreviewUrl } from "@/lib/api";
import type { Model, VoiceDesignPreview } from "@/lib/api";
import { clearDrafts, useDraft } from "@/lib/draft";
import { formatBytes } from "@/lib/format";
import {
  qk,
  useAddVoiceSample,
  useCreateVoice,
  useDesignVoice,
  useImportVoice,
  useModelAction,
  useModels,
  useSaveDesignedVoice,
  useSound,
  useUploadVoice,
} from "@/lib/queries";
import { cn } from "@/lib/utils";

/** Mirrors of server/src/audio/reference.ts — limits, not advice. */
const MIN_CLIP_S = 1;
const MAX_CLIP_S = 60;
const MAX_TOTAL_S = 90;
const MAX_CLIPS = 5;

const SYSTEM_INPUT = "__system__";

function useTtsModels(): Model[] {
  const models = useModels();
  return useMemo(
    () => (models.data ?? []).filter((m) => m.task === "tts"),
    [models.data],
  );
}

/* ------------------------------------------------------------------ gauge */

/**
 * The ring: an ink track, an ink arc for what is there, and the one yellow
 * dot at its head. `value` and the marks are seconds against `max`.
 */
function RingGauge({
  value,
  max,
  min,
  size = 128,
  children,
}: {
  value: number;
  max: number;
  min?: number;
  size?: number;
  children?: ReactNode;
}) {
  const r = 44;
  const c = 2 * Math.PI * r;
  const frac = Math.max(0, Math.min(1, value / max));
  const angle = frac * 2 * Math.PI - Math.PI / 2;
  const minAngle = min ? (min / max) * 2 * Math.PI - Math.PI / 2 : null;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 100 100" className="size-full" aria-hidden>
        <circle
          cx="50"
          cy="50"
          r={r}
          fill="none"
          className="stroke-border"
          strokeWidth="2"
        />
        {frac > 0 && (
          <circle
            cx="50"
            cy="50"
            r={r}
            fill="none"
            className="stroke-foreground transition-[stroke-dasharray] duration-300"
            strokeWidth="2"
            strokeDasharray={`${frac * c} ${c}`}
            transform="rotate(-90 50 50)"
          />
        )}
        {minAngle !== null && (
          <line
            x1={50 + (r - 4) * Math.cos(minAngle)}
            y1={50 + (r - 4) * Math.sin(minAngle)}
            x2={50 + (r + 4) * Math.cos(minAngle)}
            y2={50 + (r + 4) * Math.sin(minAngle)}
            className="stroke-muted-foreground"
            strokeWidth="1.5"
          />
        )}
        {frac > 0 && (
          <circle
            cx={50 + r * Math.cos(angle)}
            cy={50 + r * Math.sin(angle)}
            r="3.5"
            className="fill-signal"
          />
        )}
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        {children}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------- hub */

function MethodCard({
  title,
  description,
  gauge,
  marks,
  action,
}: {
  title: string;
  description: string;
  gauge: ReactNode;
  marks: string;
  action: ReactNode;
}) {
  return (
    <div className="bg-card border-border flex flex-col items-center gap-4 rounded-xl border p-5 text-center">
      {gauge}
      <p className="readout text-muted-foreground text-xs">{marks}</p>
      <div className="space-y-1">
        <h2 className="font-display text-xl font-extrabold uppercase tracking-wide">
          {title}
        </h2>
        <p className="text-muted-foreground text-sm">{description}</p>
      </div>
      <div className="mt-auto">{action}</div>
    </div>
  );
}

function BackLink() {
  return (
    <Link
      to="/voice/new"
      className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm"
    >
      <ArrowLeftIcon className="size-4" />
      Voice creation
    </Link>
  );
}

export function VoiceCreatePage() {
  const importer = useImportVoice();
  const importInput = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  const iconCls = "text-foreground size-7";
  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/voice/lab"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm"
        >
          <ArrowLeftIcon className="size-4" />
          Voice Lab
        </Link>
        <h1 className="font-heading mt-2 text-3xl">Voice creation</h1>
        <p className="text-muted-foreground max-w-2xl text-sm">
          Every voice here is made on your machine. Pick how this one starts.
        </p>
      </div>

      <section className="space-y-3">
        <div>
          <h2 className="font-display text-lg font-extrabold uppercase tracking-wide">
            语音人声克隆
          </h2>
          <p className="text-muted-foreground text-sm">
            朗读、配音用的音色：从说话片段里复制一个人的声音。
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <MethodCard
            title="Clone"
            description="Copy a speaker from clips you upload or record — up to five of the same person."
            gauge={
              <RingGauge
                value={MAX_TOTAL_S * 0.35}
                max={MAX_TOTAL_S}
                min={MIN_CLIP_S}
              >
                <MicIcon className={iconCls} />
              </RingGauge>
            }
            marks={`Min ${MIN_CLIP_S} sec · Max ${MAX_TOTAL_S} sec`}
            action={
              <Button asChild>
                <Link to="/voice/new/clone">Create</Link>
              </Button>
            }
          />
          <MethodCard
            title="创造"
            description="不提供音频文件，只按文字描述生成一个音色——性别、年龄、音色、语速、语气都可以指定。"
            gauge={
              <RingGauge value={0} max={1}>
                <WandSparklesIcon className={iconCls} />
              </RingGauge>
            }
            marks="不需要音频"
            action={
              <Button asChild>
                <Link to="/voice/new/design">创建</Link>
              </Button>
            }
          />
          <MethodCard
            title="Import"
            description="Bring in a .audream-voice.json exported from Audream on another machine, or a backup."
            gauge={
              <RingGauge value={0} max={1}>
                <FileJsonIcon className={iconCls} />
              </RingGauge>
            }
            marks="One voice file"
            action={
              <>
                <input
                  ref={importInput}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const picked = e.target.files?.[0];
                    e.target.value = "";
                    if (picked)
                      importer.mutate(picked, {
                        onSuccess: () => navigate("/voice/lab"),
                      });
                  }}
                />
                <Button
                  disabled={importer.isPending}
                  onClick={() => importInput.current?.click()}
                >
                  {importer.isPending ? "Importing…" : "Choose file"}
                </Button>
              </>
            }
          />
        </div>

        <p className="text-muted-foreground text-sm">
          Have a sound in your Library already?{" "}
          <Link
            to="/library/speech"
            className="text-foreground underline underline-offset-4"
          >
            Open it
          </Link>{" "}
          and choose <em>Make a voice from this</em> — it lands in Clone as the
          first clip.
        </p>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="font-display text-lg font-extrabold uppercase tracking-wide">
            音乐人声克隆
          </h2>
          <p className="text-muted-foreground text-sm">
            换声用的音色：给一首歌，先分出人声轨，再截取一段保存。
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <MethodCard
            title="从歌曲取人声"
            description="选一首作品库里的歌，分离出人声轨，在完整波形上自动或手动截取一段，存成音色——换声模型用它把别人的歌唱成这个声音。"
            gauge={
              <RingGauge value={12} max={MAX_CLIP_S} min={MIN_CLIP_S}>
                <MusicIcon className={iconCls} />
              </RingGauge>
            }
            marks={`一段 ${MIN_CLIP_S}–${MAX_CLIP_S} 秒的人声`}
            action={
              <Button asChild>
                <Link to="/voice/new/song">开始</Link>
              </Button>
            }
          />
        </div>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ clone */

interface Clip {
  key: string;
  name: string;
  seconds: number;
  transcript: string;
  /** A transcription request is in flight for this clip. */
  transcribing: boolean;
  /** Auto-transcribe has already had its one go at this clip, so clearing
   *  the field does not bring the words back. */
  autoTried: boolean;
  /** A WAV gathered here, or a library sound by id. */
  source: { wav: Blob; url: string } | { soundId: string; url: string };
}

/** Length of a PCM WAV from its header; null if it isn't one we can read. */
async function wavSeconds(wav: Blob): Promise<number | null> {
  const buf = new DataView(await wav.arrayBuffer());
  if (buf.byteLength < 44) return null;
  const tag = (o: number) =>
    String.fromCharCode(
      buf.getUint8(o),
      buf.getUint8(o + 1),
      buf.getUint8(o + 2),
      buf.getUint8(o + 3),
    );
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let byteRate = 0;
  for (let o = 12; o + 8 <= buf.byteLength;) {
    const id = tag(o);
    const size = buf.getUint32(o + 4, true);
    if (id === "fmt ") byteRate = buf.getUint32(o + 16, true);
    if (id === "data") return byteRate ? size / byteRate : null;
    o += 8 + size + (size % 2);
  }
  return null;
}

let clipSeq = 0;

export function VoiceCloneCreatePage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fromId = searchParams.get("from");
  const fromSound = useSound(fromId);
  const ttsModels = useTtsModels();
  const allModels = useModels();
  const asrReady = (allModels.data ?? []).some(
    (m) => m.task === "asr" && isReady(m),
  );
  const cloneModels = ttsModels.filter(
    (m) => isReady(m) && m.supports.voice_reference,
  );

  const upload = useUploadVoice();
  const create = useCreateVoice();
  const addSample = useAddVoiceSample();
  const recorder = useRecorder();
  const fileInput = useRef<HTMLInputElement>(null);

  const [clips, setClips] = useState<Clip[]>([]);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [modelId, setModelId] = useState("");
  const [tidy, setTidy] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);

  // The library sound goes in first, once.
  const seeded = useRef(false);
  useEffect(() => {
    const s = fromSound.data;
    if (!s || seeded.current) return;
    seeded.current = true;
    setClips((c) => [
      {
        key: `c${++clipSeq}`,
        name: s.name,
        seconds: s.duration_s,
        transcript: "",
        transcribing: false,
        autoTried: false,
        source: { soundId: s.id, url: s.file },
      },
      ...c,
    ]);
    setName((n) => n || s.name);
  }, [fromSound.data]);

  // Object URLs go with the page.
  const clipsRef = useRef(clips);
  clipsRef.current = clips;
  useEffect(
    () => () => {
      for (const c of clipsRef.current)
        if ("wav" in c.source) URL.revokeObjectURL(c.source.url);
    },
    [],
  );

  const patchClip = (key: string, patch: Partial<Clip>) =>
    setClips((all) => all.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  /**
   * Fill a clip's transcript from the recogniser. Automatic runs never
   * overwrite words the user has typed meanwhile and stay quiet on failure;
   * the Transcribe button replaces the field and says what went wrong.
   */
  const transcribeClip = async (clip: Clip, auto: boolean) => {
    patchClip(clip.key, { transcribing: true, autoTried: true });
    try {
      const out = await api.transcribe(
        "wav" in clip.source
          ? { file: clip.source.wav }
          : { soundId: clip.source.soundId },
      );
      setClips((all) =>
        all.map((x) =>
          x.key !== clip.key
            ? x
            : {
                ...x,
                transcribing: false,
                transcript: auto && x.transcript.trim() ? x.transcript : out.text,
              },
        ),
      );
      if (!auto && !out.text.trim()) toast.message("No speech found in that clip.");
    } catch (exc) {
      patchClip(clip.key, { transcribing: false });
      if (!auto) {
        const msg = exc instanceof Error ? exc.message : "Transcription failed.";
        toast.error(
          exc instanceof ApiError && exc.status === 409
            ? "No transcription model is installed. Download Qwen3-ASR from the Models page."
            : msg,
        );
      }
    }
  };

  // Auto-transcribe each clip once, as it arrives, when a model is ready.
  useEffect(() => {
    if (!asrReady) return;
    for (const c of clips) {
      if (!c.autoTried && !c.transcribing && !c.transcript.trim()) {
        void transcribeClip(c, true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips, asrReady]);

  const total = clips.reduce((t, c) => t + c.seconds, 0);
  const full = clips.length >= MAX_CLIPS;

  const addBlob = async (blob: Blob, label: string, filename?: string) => {
    if (clipsRef.current.length >= MAX_CLIPS) {
      toast.error(`A voice holds at most ${MAX_CLIPS} clips.`);
      return;
    }
    setAdding(true);
    try {
      const wav = await toWav(blob, filename);
      const seconds = (await wavSeconds(wav)) ?? 0;
      setClips((c) => [
        ...c,
        {
          key: `c${++clipSeq}`,
          name: label,
          seconds,
          transcript: "",
          transcribing: false,
          autoTried: false,
          source: { wav, url: URL.createObjectURL(wav) },
        },
      ]);
      setName((n) => n || label);
    } catch (exc) {
      toast.error(
        exc instanceof Error ? exc.message : "Could not read that audio.",
      );
    } finally {
      setAdding(false);
    }
  };

  const addFiles = async (files: FileList | File[]) => {
    for (const f of Array.from(files)) await addBlob(f, stemOf(f.name), f.name);
  };

  // A finished take joins the list straight away; the recorder resets for the next.
  useEffect(() => {
    if (recorder.state === "recorded" && recorder.blob) {
      const blob = recorder.blob;
      recorder.reset();
      void addBlob(blob, `Recording ${clipsRef.current.length + 1}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recorder.state, recorder.blob]);

  const removeClip = (key: string) =>
    setClips((c) => {
      const gone = c.find((x) => x.key === key);
      if (gone && "wav" in gone.source) URL.revokeObjectURL(gone.source.url);
      return c.filter((x) => x.key !== key);
    });

  const problems: string[] = [];
  for (const [i, c] of clips.entries()) {
    if (c.seconds && c.seconds < MIN_CLIP_S)
      problems.push(`Clip ${i + 1} is under ${MIN_CLIP_S}s.`);
    if (c.seconds > MAX_CLIP_S)
      problems.push(`Clip ${i + 1} is over ${MAX_CLIP_S}s.`);
  }
  if (total > MAX_TOTAL_S)
    problems.push(`All clips together must stay under ${MAX_TOTAL_S}s.`);

  const canSave =
    clips.length > 0 &&
    name.trim() &&
    modelId &&
    problems.length === 0 &&
    !saving &&
    !adding &&
    !clips.some((c) => c.transcribing);

  const save = async () => {
    const [first, ...rest] = clips;
    if (!first) return;
    setSaving(true);
    let createdId: string | null = null;
    try {
      const text = (c: Clip) => c.transcript.trim() || null;
      const voice =
        "wav" in first.source
          ? await upload.mutateAsync({
              name: name.trim(),
              file: first.source.wav,
              notes: notes.trim() || null,
              modelId,
              referenceText: text(first),
              tidy,
            })
          : await create.mutateAsync({
              name: name.trim(),
              kind: "clone",
              model_id: modelId,
              notes: notes.trim() || null,
              source_sound_id: first.source.soundId,
              reference_text: text(first),
              tidy,
            });
      createdId = voice.id;
      for (const c of rest) {
        await addSample.mutateAsync({
          voiceId: voice.id,
          source:
            "wav" in c.source
              ? { file: c.source.wav }
              : { sourceSoundId: c.source.soundId },
          tidy,
          referenceText: text(c),
        });
      }
      navigate("/voice/lab");
    } catch {
      // Each mutation toasts its own failure. If the voice itself was made,
      // a clip that failed to join is added later from the Lab's Clips
      // dialog — saving again here would make a second voice.
      if (createdId) navigate("/voice/lab");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <BackLink />
        <h1 className="font-heading mt-2 text-3xl">Clone a voice</h1>
        <p className="text-muted-foreground max-w-2xl text-sm">
          Clean, single-speaker speech clones best. Music and room noise end up
          in the clone.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        {/* Left: where audio comes in. */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!full) void addFiles(e.dataTransfer.files);
          }}
          className={cn(
            "flex min-h-72 flex-col items-center justify-center gap-4 rounded-xl border-2 border-dashed p-6 text-center",
            dragging ? "border-foreground bg-muted" : "border-border",
          )}
        >
          <input
            ref={fileInput}
            type="file"
            multiple
            accept={AUDIO_ACCEPT}
            className="hidden"
            onChange={(e) => {
              const files = e.target.files;
              if (files) void addFiles(files);
              e.target.value = "";
            }}
          />
          {recorder.state === "recording" ? (
            <div className="w-full max-w-sm space-y-3">
              <p className="readout flex items-center justify-center gap-2 text-sm">
                <span aria-hidden className="bg-signal size-2 rounded-full" />
                {formatClock(recorder.seconds)}
              </p>
              <span
                className="bg-muted block h-0.5 w-full overflow-hidden"
                role="meter"
                aria-label="Input level"
              >
                <span
                  className="bg-signal block h-full transition-[width] duration-75"
                  style={{ width: `${Math.round(recorder.level * 100)}%` }}
                />
              </span>
              <Button variant="outline" onClick={recorder.stop}>
                <SquareIcon />
                Stop
              </Button>
            </div>
          ) : (
            <>
              <UploadIcon className="text-muted-foreground size-8" />
              <div>
                <p className="font-medium">
                  Upload audio files or record audio
                </p>
                <p className="label-caps text-muted-foreground mt-1">
                  {full
                    ? `${MAX_CLIPS} of ${MAX_CLIPS} clips — remove one to add another`
                    : `Each clip ${MIN_CLIP_S}–${MAX_CLIP_S} sec · up to ${MAX_CLIPS} clips`}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <Button
                  variant="outline"
                  disabled={full || adding}
                  onClick={() => fileInput.current?.click()}
                >
                  <UploadIcon />
                  Upload files
                </Button>
                <Button
                  variant="outline"
                  disabled={full || adding}
                  onClick={() => void recorder.start()}
                >
                  <MicIcon />
                  Record audio
                </Button>
              </div>
            </>
          )}
          {recorder.error && (
            <p className="text-destructive text-xs">{recorder.error}</p>
          )}
          {recorder.devices.length > 0 && (
            <div className="w-full max-w-xs space-y-1 text-left">
              <Label htmlFor="clone-device" className="label-caps">
                Input
              </Label>
              <Select
                value={recorder.deviceId ?? SYSTEM_INPUT}
                onValueChange={(v) =>
                  recorder.setDeviceId(v === SYSTEM_INPUT ? null : v)
                }
                disabled={recorder.state === "recording"}
              >
                <SelectTrigger id="clone-device" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SYSTEM_INPUT}>System default</SelectItem>
                  {recorder.devices.map((d, i) => (
                    <SelectItem key={d.deviceId} value={d.deviceId}>
                      {d.label || `Microphone ${i + 1}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {/* Right: what has been gathered. */}
        <div className="bg-card border-border space-y-4 rounded-xl border p-5">
          <div className="flex items-center gap-4">
            <RingGauge
              value={total}
              max={MAX_TOTAL_S}
              min={MIN_CLIP_S}
              size={112}
            >
              <span className="readout text-sm">
                {formatClock(Math.round(total))}
              </span>
            </RingGauge>
            <div className="space-y-1">
              <p className="readout text-muted-foreground text-xs">
                Min {MIN_CLIP_S} sec · Max {MAX_TOTAL_S} sec
              </p>
              <p className="text-muted-foreground text-sm">
                A few seconds of clear speech is enough to start. More clips of
                the same speaker give the model more to go on, up to{" "}
                {MAX_TOTAL_S} seconds in all.
              </p>
            </div>
          </div>

          {clips.length === 0 ? (
            <p className="text-muted-foreground border-border rounded-lg border border-dashed px-3 py-4 text-center text-sm">
              {fromId && fromSound.isLoading
                ? "Loading the library sound…"
                : "No clips yet."}
            </p>
          ) : (
            <ul className="space-y-3">
              {clips.map((c, i) => (
                <li
                  key={c.key}
                  className="border-border space-y-2 rounded-lg border p-3"
                >
                  <div className="flex items-center gap-2">
                    {"soundId" in c.source && (
                      <LibraryIcon className="text-muted-foreground size-4 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {c.name}
                    </span>
                    <span className="readout text-muted-foreground text-xs">
                      {c.seconds ? `${c.seconds.toFixed(1)}s` : "—"}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 px-2 text-xs"
                      aria-label={`Transcribe clip ${i + 1}`}
                      disabled={c.transcribing}
                      onClick={() => void transcribeClip(c, false)}
                    >
                      {c.transcribing ? (
                        <Loader2Icon className="size-3.5 animate-spin" />
                      ) : (
                        <WandSparklesIcon className="size-3.5" />
                      )}
                      Transcribe
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      aria-label={`Remove clip ${i + 1}`}
                      onClick={() => removeClip(c.key)}
                    >
                      <XIcon />
                    </Button>
                  </div>
                  <audio
                    src={c.source.url}
                    controls
                    preload="metadata"
                    className="h-8 w-full"
                  />
                  <Textarea
                    value={c.transcript}
                    maxLength={20000}
                    rows={2}
                    aria-label={`Transcript for clip ${i + 1}`}
                    aria-busy={c.transcribing}
                    disabled={c.transcribing}
                    placeholder={
                      c.transcribing
                        ? "Transcribing…"
                        : "Transcript — the exact words spoken (optional; Fish Audio needs it)"
                    }
                    onChange={(e) =>
                      setClips((all) =>
                        all.map((x) =>
                          x.key === c.key
                            ? { ...x, transcript: e.target.value }
                            : x,
                        ),
                      )
                    }
                  />
                </li>
              ))}
            </ul>
          )}
          {problems.map((p) => (
            <p key={p} className="text-destructive text-xs">
              {p}
            </p>
          ))}
        </div>
      </div>

      <div className="bg-card border-border grid gap-4 rounded-xl border p-5 md:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="clone-name">Name</Label>
          <Input
            id="clone-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Narrator"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="clone-model">Model</Label>
          {cloneModels.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              None of your installed text-to-speech models can read from a
              reference clip.{" "}
              <Link
                to="/models"
                className="text-foreground underline underline-offset-4"
              >
                Browse models
              </Link>
              .
            </p>
          ) : (
            <Select value={modelId} onValueChange={setModelId}>
              <SelectTrigger id="clone-model" className="w-full">
                <SelectValue placeholder="Pick a model" />
              </SelectTrigger>
              <SelectContent>
                {cloneModels.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        <div className="space-y-1.5 md:col-span-2">
          <Label htmlFor="clone-notes">Notes</Label>
          <Input
            id="clone-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="optional — accent, tone, where it came from"
          />
        </div>
        <div className="md:col-span-2">
          <TidySwitch
            id="clone-tidy"
            checked={tidy}
            onCheckedChange={setTidy}
          />
        </div>
        <p className="text-muted-foreground text-xs md:col-span-2">
          Clone your own voice, or someone who has said yes. Most of these
          models&apos; licences do not ask for consent, so getting it is on you.
        </p>
        <div className="flex justify-end gap-2 md:col-span-2">
          <Button variant="ghost" asChild>
            <Link to="/voice/lab">Cancel</Link>
          </Button>
          <Button disabled={!canSave} onClick={() => void save()}>
            {saving ? "Saving…" : adding ? "Converting…" : "Save voice"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- design */

/**
 * A voice out of words.
 *
 * There is no clip here because there is nothing to copy: a design checkpoint
 * (audio.cpp's `vdes` task) makes a speaker from a description. What Audream
 * keeps is the sample it renders — saved as an ordinary clone voice, so the
 * voice is not tied to the design model afterwards and any family that reads a
 * reference clip can speak it.
 *
 * So the page is two halves: the description on the left, the take you are
 * judging on the right. Nothing is committed until 保存, and every take stays
 * playable while the fields are tweaked — a preview made from settings that no
 * longer match is marked stale rather than silently saved as if it did.
 */

/** The catalog's pick when nothing is installed: the checkpoint built for
 *  this, Apache-2.0, and the one this build has been tested against. */
const RECOMMENDED_DESIGN_MODEL = "ms-qwen3-tts-1-7b-voicedesign";

interface Choice {
  value: string;
  label: string;
}

const GENDER_CHOICES: Choice[] = [
  { value: "any", label: "不限" },
  { value: "female", label: "女" },
  { value: "male", label: "男" },
];

const AGE_CHOICES: Choice[] = [
  { value: "any", label: "不限" },
  { value: "child", label: "儿童" },
  { value: "teen", label: "少年" },
  { value: "young", label: "青年" },
  { value: "adult", label: "壮年" },
  { value: "senior", label: "暮年" },
];

/** `none` is sent as nothing at all: the instruction simply leaves that trait
 *  out and lets the description carry it. */
const PITCH_CHOICES: Choice[] = [
  { value: "none", label: "不限" },
  { value: "low", label: "偏低" },
  { value: "mid", label: "适中" },
  { value: "high", label: "偏高" },
];

const RATE_CHOICES: Choice[] = [
  { value: "none", label: "不限" },
  { value: "slow", label: "偏慢" },
  { value: "normal", label: "适中" },
  { value: "fast", label: "偏快" },
];

const TONE_CHOICES: Choice[] = [
  { value: "none", label: "不限" },
  { value: "warm", label: "温柔" },
  { value: "calm", label: "平静" },
  { value: "lively", label: "活泼" },
  { value: "steady", label: "沉稳" },
  { value: "serious", label: "严肃" },
  { value: "excited", label: "兴奋" },
];

function ChoiceSelect({
  id,
  label,
  value,
  choices,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  choices: Choice[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((c) => (
            <SelectItem key={c.value} value={c.value}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** The models that can design a voice, installed or not — the ones that
 *  cannot are shown greyed so the picker says what exists rather than
 *  pretending only one thing does. */
function useDesignModels(): Model[] {
  const models = useModels();
  return useMemo(
    () => (models.data ?? []).filter((m) => m.supports.voice_design === true),
    [models.data],
  );
}

/** The default variant's size, for a download button that says what it costs. */
function downloadSize(model: Model): number | null {
  const variant = model.variants?.find((v) => v.selected) ?? model.variants?.[0];
  return variant?.size_bytes ?? null;
}

/**
 * "You have no model that can do this, here is the one to get."
 *
 * Opened both when the page finds nothing installed and when the picker is
 * pointed at a design model that is not on disk. It can start the download
 * itself — being sent to another page to press a button is the thing this
 * dialog exists to avoid.
 */
function DesignModelDialog({
  open,
  onOpenChange,
  model,
  mode,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The model to offer: the one that was picked, or the catalog's pick when
   *  nothing is installed. Null only when the catalog has no design model. */
  model: Model | null;
  /** "none": nothing usable is installed. "picked": the picker was pointed at
   *  a design model that is not on disk, while others may be. */
  mode: "none" | "picked";
}) {
  const qc = useQueryClient();
  const action = useModelAction();
  const [jobId, setJobId] = useState<string | null>(null);
  const { job } = useJobStream(jobId);
  const size = model ? downloadSize(model) : null;
  const installing = Boolean(jobId) && (job === null || job.status === "running" || job.status === "queued");

  // The list is what enables the picker, and the row's status only moves when
  // it is refetched — so tell it to look again the moment the job lands.
  useEffect(() => {
    if (job?.status !== "done") return;
    void qc.invalidateQueries({ queryKey: qk.models });
  }, [job?.status, qc]);

  const start = async () => {
    if (!model) return;
    // The same version the size above names: downloading the entry's default
    // while the card says another quantisation is how the model page ends up
    // with a pick that was never fetched.
    const variant = model.variants?.find((v) => v.selected)?.id;
    const started = await action.download.mutateAsync({ id: model.id, variant });
    setJobId(started.job_id);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {mode === "none" ? "还没有能设计音色的模型" : "这个模型还没下载"}
          </DialogTitle>
          <DialogDescription>
            {mode === "none"
              ? "按文字描述生成音色需要一个支持 VoiceDesign 的模型（audio.cpp 的 vdes 任务），这台机器上还没有装。"
              : "下载之后就能按文字描述生成音色。"}
          </DialogDescription>
        </DialogHeader>

        {model ? (
          <div className="border-border space-y-1 rounded-lg border p-3">
            <p className="font-medium">{model.name}</p>
            <p className="text-muted-foreground text-sm">
              {size ? `下载 ${formatBytes(size)}` : "体积未知"}
              {model.license?.commercial === "yes" ? " · 可商用" : ""}
            </p>
            {model.id === RECOMMENDED_DESIGN_MODEL && (
              <p className="text-muted-foreground text-xs">
                推荐这个：它是专门为「文字描述生成音色」训练的版本，中文效果最好，装好后也能当普通朗读模型用。
              </p>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">
            在 设置 → 模型与引擎 里确认 audio.cpp 的模型清单里是否有 VoiceDesign 条目。
          </p>
        )}

        {jobId && (
          <div className="space-y-1.5">
            <Progress value={Math.round((job?.progress ?? 0) * 100)} />
            <p className="readout text-muted-foreground text-xs">
              {job?.status === "done"
                ? "下载完成，可以开始设计音色了。"
                : (job?.message ?? "正在下载…")}
            </p>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" asChild>
            <Link to="/settings/models">打开模型页</Link>
          </Button>
          <Button
            disabled={!model || installing || job?.status === "done" || action.download.isPending}
            onClick={() => void start()}
          >
            {action.download.isPending || installing
              ? "正在下载…"
              : job?.status === "done"
                ? "已下载"
                : size
                  ? `下载（${formatBytes(size)}）`
                  : "下载"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function VoiceDesignCreatePage() {
  const navigate = useNavigate();
  const designModels = useDesignModels();
  const ready = designModels.filter(isReady);
  const recommended =
    designModels.find((m) => m.id === RECOMMENDED_DESIGN_MODEL) ?? designModels[0] ?? null;

  const [modelId, setModelId] = useState("");
  // The two typed fields are drafts: a voice description is three lines of
  // prose, and stepping over to the model list must not empty it. The pickers
  // below are one click each, so they are left to the page.
  const [name, setName] = useDraft("voice.design.name", "");
  const [gender, setGender] = useState("any");
  // Left open by default: a form that guessed "青年" would put that in the
  // instruction while the description says "中年", and the two would fight.
  const [age, setAge] = useState("any");
  const [pitch, setPitch] = useState("none");
  const [rate, setRate] = useState("none");
  const [tone, setTone] = useState("none");
  const [description, setDescription] = useDraft("voice.design.description", "");

  const [preview, setPreview] = useState<VoiceDesignPreview | null>(null);
  /** The form that produced `preview`, serialised: a kept preview whose form
   *  has since changed is shown as out of date instead of being saved as if it
   *  matched. */
  const [madeFrom, setMadeFrom] = useState<string | null>(null);
  const [missing, setMissing] = useState<Model | null>(null);
  const [missingMode, setMissingMode] = useState<"none" | "picked">("none");
  const [dialogOpen, setDialogOpen] = useState(false);

  const design = useDesignVoice();
  const save = useSaveDesignedVoice();

  // Land on an installed model, and say so when there is none.
  useEffect(() => {
    if (!modelId && ready[0]) setModelId(ready[0].id);
  }, [ready, modelId]);
  useEffect(() => {
    if (designModels.length === 0) return;
    if (ready.length === 0) {
      setMissing(recommended);
      setMissingMode("none");
      setDialogOpen(true);
      return;
    }
    // Something became usable (a download finished): the "nothing installed"
    // dialog has said all it can. A dialog about a model the user picked is
    // left alone — they may be looking at it on purpose.
    setDialogOpen((open) => (missingMode === "none" ? false : open));
    // Once is enough per state change: re-opening on every render would fight
    // the close button, and `missingMode` is read, not tracked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [designModels.length, ready.length]);

  const fields = useMemo(
    () =>
      JSON.stringify({
        modelId,
        gender,
        age,
        pitch,
        rate,
        tone,
        description: description.trim(),
      }),
    [modelId, gender, age, pitch, rate, tone, description],
  );
  const stale = preview !== null && madeFrom !== fields;
  const canDesign = Boolean(modelId) && !design.isPending;

  const run = async (seed: number) => {
    const request = {
      model_id: modelId,
      gender: gender as "male" | "female" | "any",
      age: age as "child" | "teen" | "young" | "adult" | "senior" | "any",
      pitch: pitch === "none" ? null : (pitch as "low" | "mid" | "high"),
      rate: rate === "none" ? null : (rate as "slow" | "normal" | "fast"),
      tone:
        tone === "none"
          ? null
          : (tone as "calm" | "warm" | "lively" | "steady" | "serious" | "excited"),
      description: description.trim(),
      seed,
    };
    try {
      const result = await design.mutateAsync(request);
      setPreview(result);
      setMadeFrom(fields);
    } catch {
      // The mutation toasts its own failure.
    }
  };

  const saveVoice = async () => {
    if (!preview) return;
    try {
      await save.mutateAsync({ preview_id: preview.preview_id, name: name.trim() });
      // The description has become a stored voice: a draft of it would only
      // reappear as a form that has already been used.
      clearDrafts("voice.design.");
      navigate("/voice/lab");
    } catch {
      // Toasted by the mutation.
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <BackLink />
        <h1 className="font-heading mt-2 text-3xl">用一个描述创造音色</h1>
        <p className="text-muted-foreground max-w-2xl text-sm">
          不需要音频文件：写清楚声音是什么样，模型照着描述生成一段样本。试听满意再保存，存下来就是普通音色，任何能克隆的模型都能用。
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        {/* Left: what the voice is. */}
        <div className="bg-card border-border space-y-4 rounded-xl border p-5">
          <div className="space-y-1.5">
            <Label htmlFor="design-name">名称</Label>
            <Input
              id="design-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="比如：纪录片旁白"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <ChoiceSelect
              id="design-gender"
              label="性别"
              value={gender}
              choices={GENDER_CHOICES}
              onChange={setGender}
              disabled={design.isPending}
            />
            <ChoiceSelect
              id="design-age"
              label="年龄"
              value={age}
              choices={AGE_CHOICES}
              onChange={setAge}
              disabled={design.isPending}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="design-description">音色描述</Label>
            <Textarea
              id="design-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              maxLength={600}
              disabled={design.isPending}
              placeholder="比如：声音低沉有磁性，略带沙哑，说话不紧不慢，适合纪录片旁白。"
            />
            <p className="text-muted-foreground text-xs">
              这里写得越具体，结果越接近。可以写音色、口音、使用场景，中文或英文都行。
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <ChoiceSelect
              id="design-pitch"
              label="音调"
              value={pitch}
              choices={PITCH_CHOICES}
              onChange={setPitch}
              disabled={design.isPending}
            />
            <ChoiceSelect
              id="design-rate"
              label="语速"
              value={rate}
              choices={RATE_CHOICES}
              onChange={setRate}
              disabled={design.isPending}
            />
            <ChoiceSelect
              id="design-tone"
              label="语气"
              value={tone}
              choices={TONE_CHOICES}
              onChange={setTone}
              disabled={design.isPending}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="design-model">设计模型</Label>
            <Select
              value={modelId}
              onValueChange={(value) => {
                const picked = designModels.find((m) => m.id === value);
                if (picked && !isReady(picked)) {
                  setMissing(picked);
                  setMissingMode("picked");
                  setDialogOpen(true);
                  return;
                }
                setModelId(value);
              }}
              disabled={design.isPending}
            >
              <SelectTrigger id="design-model" className="w-full">
                <SelectValue placeholder="选择模型" />
              </SelectTrigger>
              <SelectContent>
                {designModels.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name}
                    {isReady(m) ? "" : "（未下载）"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-muted-foreground text-xs">
              {ready.length === 0
                ? "这台机器上还没有装能按文字设计音色的模型。"
                : "只有支持 VoiceDesign 的模型才列在这里；它负责生成样本，之后朗读用哪个模型可以再选。"}
            </p>
          </div>
        </div>

        {/* Right: the take being judged. */}
        <div className="bg-card border-border space-y-4 rounded-xl border p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-extrabold uppercase tracking-wide">试听</h2>
            {preview && (
              <span className="readout text-muted-foreground text-xs">
                {preview.seconds.toFixed(1)}s · {preview.model_name}
              </span>
            )}
          </div>

          {preview ? (
            <div className="space-y-2">
              <audio
                key={preview.preview_id}
                src={designPreviewUrl(preview.preview_id)}
                controls
                autoPlay
                preload="metadata"
                className="w-full"
              />
              <p className="text-muted-foreground text-xs">
                送给模型的描述：{preview.instruct}
              </p>
              {stale && (
                <p className="text-destructive text-xs">
                  参数改过了，这段试听还是按旧的描述生成的。重新生成一次再保存。
                </p>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground border-border rounded-lg border border-dashed px-3 py-8 text-center text-sm">
              {design.isPending ? "正在设计…" : "还没有生成。填好描述后点下面的按钮。"}
            </p>
          )}

          {design.isPending && (
            <p className="readout text-muted-foreground flex items-center gap-2 text-xs">
              <Loader2Icon className="size-3.5 animate-spin" />
              正在生成样本，首次会先加载模型，大约半分钟。
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!canDesign}
              onClick={() => void run(Math.floor(Math.random() * 2 ** 31))}
            >
              {design.isPending ? (
                <Loader2Icon className="animate-spin" />
              ) : (
                <WandSparklesIcon />
              )}
              {preview ? "按当前参数重新生成" : "生成试听"}
            </Button>
            <Button
              variant="outline"
              disabled={!canDesign || !preview}
              onClick={() => void run(Math.floor(Math.random() * 2 ** 31))}
            >
              换一个
            </Button>
          </div>

          <p className="text-muted-foreground text-xs">
            「换一个」用同样的描述再抽一次，音色会略有不同；不满意就多抽几次。
          </p>

          <div className="border-border space-y-2 border-t pt-4">
            <Button
              className="w-full"
              disabled={!preview || stale || !name.trim() || save.isPending}
              onClick={() => void saveVoice()}
            >
              {save.isPending ? "保存中…" : "保存音色"}
            </Button>
            <p className="text-muted-foreground text-xs">
              保存后得到一个普通音色（样本就是它的参考音频），任何能克隆音色的模型都能读它。
            </p>
          </div>
        </div>
      </div>

      <DesignModelDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        model={missing}
        mode={missingMode}
      />
    </div>
  );
}
