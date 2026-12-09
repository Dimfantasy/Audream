/**
 * 转换音色：把一段已有的声音换成另一个音色来说 / 来唱。
 *
 * Three layers, top to bottom, because the page answers three questions in
 * order — *what am I converting*, *with what*, *what came out*:
 *
 *   1. source on the left, target voice on the right,
 *   2. the model it runs on, its knobs, and the progress of one run,
 *   3. every result of this visit, kept side by side so several target voices
 *      can be compared on the same source.
 *
 * The work is a server job, so the page keeps its state in a module-scoped
 * memo (the same trick the singing page uses): leaving to listen to something
 * and coming back does not throw the source, the voice or the results away.
 *
 * The model list is every conversion engine on this machine that takes a
 * reference clip, which is the shape this page is built around: pick a source,
 * pick a voice, run.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  Loader2Icon,
  PlayIcon,
  SquareIcon,
  WandSparklesIcon,
} from "@/lib/icons";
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
import { SoundCard } from "@/components/sound-card";
import { WaveSelection, type Selection } from "@/components/wave-selection";
import { isReady } from "@/components/voice-shared";
import { useJobStream } from "@/hooks/use-job-stream";
import { useConvertVoice, useModels, useSound, useSounds, useVoices } from "@/lib/queries";
import type { ModelParam } from "@/lib/api";

/** One finished conversion: the library sound it wrote. The stretch it came
 *  from is in that sound's own name, so there is nothing to keep beside it —
 *  the row is a library row, and every take in it is an ordinary sound. */
interface Converted {
  id: string;
}

interface Memo {
  sourceId: string;
  voiceId: string;
  modelId: string;
  /** The run in flight, so coming back mid-conversion re-attaches to it and
   *  still collects the sound it writes. */
  jobId: string | null;
  /** Knobs already turned, so a route change does not quietly fall back to the
   *  engine's defaults halfway through a comparison. */
  options: Record<string, string>;
  /** The stretch of the source being worked on, in seconds. */
  range: Selection;
  /** Keep the melody or fit the target voice's range, for a model that offers
   *  both. Remembered like the rest: re-running after looking something up
   *  should not silently transpose the take. */
  pitchMode: ConvertMode;
  /** What a melody-rewriting model should sing, and the reference clip's own
   *  words. Empty for every model that only re-voices. */
  lyrics: string;
  referenceText: string;
  /** Results of this visit, newest first, each with the stretch it came from. */
  results: Converted[];
}

/** One conversion mode: what the engine is told to do with the source's pitch. */
type ConvertMode = "melody" | "fit";

const memo: Memo = {
  sourceId: "",
  voiceId: "",
  modelId: "",
  jobId: null,
  options: {},
  range: { start: 0, end: 0 },
  pitchMode: "melody",
  lyrics: "",
  referenceText: "",
  results: [],
};

/** One knob the model declares, as an input. Empty means "whatever the family
 *  defaults to" — nothing is sent for a field the user never touched. */
function ParamField({
  param,
  value,
  onChange,
  disabled,
}: {
  param: ModelParam;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = `convert-param-${param.name}`;
  const placeholder = `默认 ${String(param.default)}`;
  const hint = param.info ? (
    <p className="text-muted-foreground text-[11px] leading-tight">{param.info}</p>
  ) : null;
  /** The engine's own key, kept beside the Chinese name: it is what a caller
   *  typing `request_options` has to send. Skipped by the i18n layer, which
   *  would otherwise translate it to the name we are already showing. */
  const key = (
    <p className="readout text-muted-foreground/70 text-[10px]" data-i18n-skip>
      {param.name}
    </p>
  );

  if (param.type === "bool") {
    return (
      <div className="space-y-0.5">
        <label htmlFor={id} className="flex items-center gap-2 text-sm">
          <input
            id={id}
            type="checkbox"
            checked={value === "true"}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? "true" : "")}
            className="accent-signal size-4"
          />
          {param.label}
        </label>
        {key}
        {hint}
      </div>
    );
  }

  if (param.type === "choice") {
    // An empty string among the choices means "whatever the task decides";
    // that is what the explicit 默认 entry already says.
    const choices = (param.choices ?? []).filter((c) => c !== "");
    return (
      <div className="space-y-1.5">
        <Label htmlFor={id}>{param.label}</Label>
        <Select
          value={value || "__default__"}
          onValueChange={(v) => onChange(v === "__default__" ? "" : v)}
          disabled={disabled}
        >
          <SelectTrigger id={id} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__default__">
              {String(param.default) === "" ? "默认" : `默认（${String(param.default)}）`}
            </SelectItem>
            {choices.map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {key}
        {hint}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{param.label}</Label>
      <Input
        id={id}
        type={param.type === "text" ? "text" : "number"}
        inputMode={param.type === "text" ? undefined : "decimal"}
        min={param.type === "text" ? undefined : (param.minimum ?? undefined)}
        max={param.type === "text" ? undefined : (param.maximum ?? undefined)}
        step={param.type === "text" ? undefined : (param.step ?? undefined)}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      {key}
      {hint}
    </div>
  );
}

/** One finished conversion, as a library row: one take per line, with the
 *  project it is filed under, its download and the menu that renames, opens or
 *  deletes it. The row is the same component the Library uses, so a result is
 *  not a second kind of object that only this page understands — the stretch it
 *  came from is already in its name, and everything else a take can be asked
 *  to do works here too. */
function ResultRow({
  result,
  modelNames,
  onDeleted,
}: {
  result: Converted;
  /** Model id → display name, the same map the Library rows are given. */
  modelNames: Map<string, string>;
  onDeleted: (id: string) => void;
}) {
  const { data: sound } = useSound(result.id);
  if (!sound) {
    return (
      <li className="text-muted-foreground border-border rounded-lg border border-dashed px-3 py-3 text-xs">
        读取结果…
      </li>
    );
  }
  return (
    <li>
      <SoundCard
        track
        sound={sound}
        modelName={modelNames.get(sound.model)}
        // The prompt on a converted take is the source's, inherited at
        // conversion time — not something this page asked for, so copying it
        // is a button about someone else's sentence. Deleting, on the other
        // hand, is what a list of results is constantly used for, so it sits
        // in the row rather than behind the menu.
        showCopyPrompt={false}
        inlineDelete
        onDeleted={onDeleted}
      />
    </li>
  );
}

/* ------------------------------------------------------------------ page */

export function VoiceConvertPage() {
  const qc = useQueryClient();
  const [searchParams] = useSearchParams();
  const fromSource = searchParams.get("source");
  const fromVoice = searchParams.get("voice");

  const models = useModels();
  const sounds = useSounds({ limit: 200 });
  const voices = useVoices();
  const convert = useConvertVoice();

  /** Conversion engines that can actually be driven by a chosen voice, and are
   *  on this machine. */
  const vcModels = useMemo(
    () => (models.data ?? []).filter((m) => m.task === "vc" && isReady(m)),
    [models.data],
  );
  /** For the result rows: the model a take ran on, by display name. */
  const modelNames = useMemo(
    () => new Map((models.data ?? []).map((m) => [m.id, m.name])),
    [models.data],
  );

  const [sourceId, setSourceId] = useState(fromSource ?? memo.sourceId);
  const [voiceId, setVoiceId] = useState(fromVoice ?? memo.voiceId);
  const [modelId, setModelId] = useState(memo.modelId);
  const [options, setOptions] = useState<Record<string, string>>(memo.options);
  const [range, setRange] = useState<Selection>(memo.range);
  const [pitchMode, setPitchMode] = useState<ConvertMode>(memo.pitchMode);
  const [lyrics, setLyrics] = useState(memo.lyrics);
  const [referenceText, setReferenceText] = useState(memo.referenceText);
  const [results, setResults] = useState<Converted[]>(memo.results);
  const [jobId, setJobId] = useState<string | null>(memo.jobId);
  const { job } = useJobStream(jobId);
  const handled = useRef<Set<string>>(new Set());

  const source = useSound(sourceId || null);
  const voice = voices.data?.find((v) => v.id === voiceId) ?? null;
  const model = vcModels.find((m) => m.id === modelId) ?? null;

  /** The pitch choice, when the selected model has more than one mode. The
   *  remembered mode may belong to another model, so it is only used when this
   *  one declares it — falling back to the first, which is the melody-keeping
   *  one for every model that offers both. */
  const pitchModes = model?.convert_modes ?? [];
  const showPitch = pitchModes.length > 1;
  /** A model that rewrites the words (YingMusic) sings what is typed below
   *  instead of what the source says. */
  const needsLyrics = Boolean(model?.supports.lyrics) && !showPitch;
  /** YingMusic refuses a request without the reference clip's own words. */
  const needsReferenceText = needsLyrics && Boolean(model?.reference_text_required);
  const pitch: ConvertMode = pitchModes.some((m) => m.id === pitchMode)
    ? pitchMode
    : (pitchModes[0]?.id ?? "melody");

  // A source arrives (chosen, or handed over by a take's menu): work on the
  // whole of it until the user drags something narrower.
  const sourceRef = useRef<string | null>(null);
  useEffect(() => {
    const found = source.data;
    if (!found || sourceRef.current === found.id) return;
    sourceRef.current = found.id;
    setRange({ start: 0, end: found.duration_s });
  }, [source.data]);

  /** Clone voices, singing ones first — a singing voice is what a singing
   *  source wants, and the shelf already says which is which. */
  const targets = useMemo(
    () =>
      [...(voices.data ?? [])]
        .filter((v) => v.kind === "clone")
        .sort(
          (a, b) =>
            Number(b.purpose === "singing") - Number(a.purpose === "singing"),
        ),
    [voices.data],
  );

  // A model that arrived selected but is no longer offered falls back to one
  // that is; without this the page would show a name nothing can run.
  useEffect(() => {
    if (modelId && vcModels.every((m) => m.id !== modelId)) setModelId(vcModels[0]?.id ?? "");
    else if (!modelId && vcModels[0]) setModelId(vcModels[0].id);
  }, [vcModels, modelId]);

  useEffect(() => {
    memo.sourceId = sourceId;
    memo.voiceId = voiceId;
    memo.modelId = modelId;
    memo.jobId = jobId;
    memo.options = options;
    memo.range = range;
    memo.pitchMode = pitchMode;
    memo.lyrics = lyrics;
    memo.referenceText = referenceText;
    memo.results = results;
    // `lyrics` and `referenceText` were written here but left out of this list,
    // so the two boxes emptied themselves on every route change: the memo kept
    // the previous render's text (usually "") and the page came back to it.
  }, [
    sourceId,
    voiceId,
    modelId,
    jobId,
    options,
    range,
    pitchMode,
    lyrics,
    referenceText,
    results,
  ]);

  // A finished conversion writes a new library sound.
  useEffect(() => {
    if (job?.status !== "done") return;
    const id = job.result?.sounds?.[0];
    if (!id || handled.current.has(job.id)) return;
    handled.current.add(job.id);
    setResults((prev) => [{ id }, ...prev.filter((x) => x.id !== id)]);
    void qc.invalidateQueries({ queryKey: ["sounds"] });
    setJobId(null);
  }, [job, qc]);

  const referencePlaying = useRef<HTMLAudioElement>(null);
  const [playingRef, setPlayingRef] = useState(false);
  const toggleReference = () => {
    const el = referencePlaying.current;
    if (!el) return;
    if (playingRef) {
      el.pause();
      return;
    }
    void el
      .play()
      .then(() => setPlayingRef(true))
      .catch(() => setPlayingRef(false));
  };

  // Source preview: the engine gets a stretch, so it is worth being able to
  // hear what is in it — but this is a plain element, not the shared player,
  // because it plays a file that is not the thing being edited.
  const sourceAudio = useRef<HTMLAudioElement>(null);
  const [playingSource, setPlayingSource] = useState(false);
  const toggleSource = () => {
    const el = sourceAudio.current;
    if (!el) return;
    if (playingSource) {
      el.pause();
      return;
    }
    el.currentTime = range.start;
    void el
      .play()
      .then(() => setPlayingSource(true))
      .catch(() => setPlayingSource(false));
  };

  const span = Math.max(0, range.end - range.start);
  const overLimit = Boolean(model) && span > (model?.max_duration_s ?? Infinity);
  const tooShort = span > 0 && span < 0.5;

  const canRun =
    Boolean(sourceId) &&
    Boolean(voiceId) &&
    Boolean(modelId) &&
    (!needsLyrics || lyrics.trim().length > 0) &&
    (!needsReferenceText || referenceText.trim().length > 0) &&
    span >= 0.5 &&
    !overLimit &&
    job?.status !== "running" &&
    !convert.isPending;

  const start = async () => {
    if (!canRun) return;
    const cleaned = Object.fromEntries(
      Object.entries(options).filter(([, v]) => v !== ""),
    );
    // The whole take is sent as "no range" rather than 0..duration, so the
    // server path that does no slicing stays the one a full conversion uses.
    const whole =
      !source.data ||
      (range.start <= 0.01 && range.end >= source.data.duration_s - 0.01);
    try {
      const started = await convert.mutateAsync({
        model: modelId,
        source_sound_id: sourceId,
        voice_id: voiceId,
        source_start_s: whole ? null : range.start,
        source_end_s: whole ? null : range.end,
        pitch_mode: showPitch ? pitch : null,
        lyrics: needsLyrics ? lyrics.trim() : null,
        reference_text: needsLyrics ? referenceText.trim() || null : null,
        request_options: Object.keys(cleaned).length ? cleaned : null,
      });
      setJobId(started.job_id);
    } catch {
      // The mutation toasts its own failure.
    }
  };

  const busy = job?.status === "queued" || job?.status === "running";

  return (
    <div className="space-y-5">
      <div>
        <Link
          to="/voice/lab"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm"
        >
          <ArrowLeftIcon className="size-4" />
          音色库
        </Link>
        <h1 className="font-heading mt-2 text-3xl">转换音色</h1>
        <p className="text-muted-foreground max-w-2xl text-sm">
          把一段已有的声音换成另一个音色来说、来唱。结果会作为新作品进作品库，不覆盖原音频。
        </p>
      </div>

      {/* ------------------------------------------------- 1. source + voice */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="bg-card border-border space-y-3 rounded-xl border p-5">
          <h2 className="font-display text-lg font-extrabold uppercase tracking-wide">源音频</h2>
          <div className="space-y-1.5">
            <Label htmlFor="convert-source">作品</Label>
            <Select value={sourceId} onValueChange={setSourceId}>
              <SelectTrigger id="convert-source" className="w-full">
                <SelectValue placeholder="从作品库里选一条" />
              </SelectTrigger>
              <SelectContent>
                {(sounds.data?.items ?? []).map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {source.data ? (
            <div className="space-y-2">
              <div className="readout text-muted-foreground flex items-center justify-between text-xs">
                <span className="truncate">{source.data.model}</span>
                <span>
                  {source.data.duration_s.toFixed(1)}s
                  {span > 0 && span < source.data.duration_s - 0.05
                    ? ` · 选区 ${range.start.toFixed(1)}–${range.end.toFixed(1)}s（${span.toFixed(1)}s）`
                    : ""}
                </span>
              </div>
              <WaveSelection
                peaks={source.data.peaks ?? null}
                duration={source.data.duration_s}
                selection={range}
                onChange={setRange}
                empty="这条作品没有波形数据"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  onClick={toggleSource}
                >
                  {playingSource ? <SquareIcon className="size-3" /> : <PlayIcon className="size-3" />}
                  {playingSource ? "停止" : "试听"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  onClick={() => setRange({ start: 0, end: source.data?.duration_s ?? 0 })}
                >
                  全选
                </Button>
                <span className="text-muted-foreground text-[11px]">
                  在波形上拖出要换的那一段；只有这一段会被送去换声。
                </span>
              </div>
              <audio
                ref={sourceAudio}
                src={source.data.file}
                preload="none"
                onPause={() => setPlayingSource(false)}
                onEnded={() => setPlayingSource(false)}
                className="hidden"
              />
            </div>
          ) : (
            <p className="text-muted-foreground border-border rounded-lg border border-dashed px-3 py-6 text-center text-sm">
              选一条要换声的作品。
            </p>
          )}
        </div>

        <div className="bg-card border-border space-y-3 rounded-xl border p-5">
          <h2 className="font-display text-lg font-extrabold uppercase tracking-wide">目标音色</h2>
          <div className="space-y-1.5">
            <Label htmlFor="convert-voice">音色</Label>
            <Select value={voiceId} onValueChange={setVoiceId}>
              <SelectTrigger id="convert-voice" className="w-full">
                <SelectValue placeholder="选一个克隆音色" />
              </SelectTrigger>
              <SelectContent>
                {targets.map((v) => (
                  <SelectItem key={v.id} value={v.id}>
                    {v.purpose === "singing" ? "唱歌 · " : "语音 · "}
                    {v.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {voice ? (
            <div className="space-y-2">
              <div className="readout text-muted-foreground flex items-center gap-2 text-xs">
                <span>
                  {voice.purpose === "singing" ? "唱歌" : "语音"} · {voice.samples?.length ?? 0}{" "}
                  段参考
                </span>
                {voice.reference_file && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1 px-2 text-xs"
                    onClick={toggleReference}
                  >
                    {playingRef ? <SquareIcon className="size-3" /> : <PlayIcon className="size-3" />}
                    {playingRef ? "停止" : "试听参考"}
                  </Button>
                )}
              </div>
              {voice.reference_file && (
                <audio
                  ref={referencePlaying}
                  src={voice.reference_file}
                  preload="none"
                  onPause={() => setPlayingRef(false)}
                  onEnded={() => setPlayingRef(false)}
                  className="hidden"
                />
              )}
            </div>
          ) : (
            <p className="text-muted-foreground border-border rounded-lg border border-dashed px-3 py-6 text-center text-sm">
              选一个音色。换声需要它自带参考片段，所以只有克隆音色能选。
            </p>
          )}
        </div>
      </div>

      {/* --------------------------------------- 2. model, knobs, progress */}
      <div className="bg-card border-border space-y-3 rounded-xl border p-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="convert-model">模型</Label>
            {vcModels.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                没有可用的换声模型。{" "}
                <Link to="/models" className="text-foreground underline underline-offset-4">
                  去模型页
                </Link>{" "}
                下载 Seed-VC。
              </p>
            ) : (
              <Select value={modelId} onValueChange={setModelId}>
                <SelectTrigger id="convert-model" className="w-full">
                  <SelectValue placeholder="选一个模型" />
                </SelectTrigger>
                <SelectContent>
                  {vcModels.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>上限</Label>
            <p className="readout text-muted-foreground text-xs">
              {model ? `单次最长 ${model.max_duration_s} 秒 · ${model.sample_rate} Hz` : "—"}
            </p>
          </div>
        </div>

        {/* A model that rewrites the words sings what is typed here instead of
            what the source says — the source is still the melody and the voice
            is still the reference, so nothing else on the page moves. */}
        {needsLyrics && (
          <div className="space-y-2">
            <div className="space-y-1">
              <Label htmlFor="convert-lyrics">新歌词</Label>
              <textarea
                id="convert-lyrics"
                value={lyrics}
                onChange={(e) => setLyrics(e.target.value)}
                rows={4}
                disabled={busy}
                placeholder="此刻记忆中的点滴啊|能否再次被珍藏"
                className="border-input bg-background focus-visible:ring-ring w-full resize-y rounded-md border px-3 py-2 text-sm leading-relaxed focus-visible:ring-1 focus-visible:outline-none disabled:opacity-60"
              />
              <p className="text-muted-foreground text-[11px] leading-relaxed">
                旋律不动，换的是唱的词。用 <code className="font-mono">|</code>{" "}
                分隔每一句；出来的只有人声，伴奏要另外分轨再混回去。
              </p>
              {/* Which languages these words may be in. Said here rather than in
                  the model's description because it is the box being typed in:
                  the words are turned into phonemes before they are sung. */}
              <p className="text-muted-foreground text-[11px] leading-relaxed">
                歌词可以写中文，也可以写英文，一句里混着写也行。
              </p>
              {model?.sings_from_score && (
                <p className="text-muted-foreground text-[11px] leading-relaxed">
                  粤语暂不支持。
                </p>
              )}
            </div>
            {/* Named for what it is: the words in the *target* voice's own
                reference clip. Both lyric models take it — YingMusic refuses to
                run without it, and SVS uses it to describe the reference segment
                (without it, that segment reuses the words it is meant to sing). */}
            <div className="space-y-1">
              <Label
                htmlFor="convert-ref-text"
                className="text-muted-foreground text-xs font-normal"
              >
                目标音色的原词{needsReferenceText ? "（必填）" : ""}
              </Label>
              <Input
                id="convert-ref-text"
                value={referenceText}
                onChange={(e) => setReferenceText(e.target.value)}
                disabled={busy}
                placeholder={
                  needsReferenceText
                    ? "目标音色的参考片段里唱的原词，缺了它模型会拒绝运行"
                    : "目标音色的参考片段里唱的原词"
                }
                className="text-sm"
              />
            </div>
          </div>
        )}

        {/* The pitch question, for the models that make it a choice: "keep the
            melody" is what a song wants (a sung phrase converted through
            Seed-VC's speech route was moved 7.6 semitones), "fit the range" is
            what a spoken take wants when the target voice sits elsewhere. A
            model with one mode shows nothing here. */}
        {showPitch && (
          <div className="space-y-1.5">
            <Label>音高</Label>
            <div className="flex flex-wrap gap-1.5">
              {pitchModes.map((mode) => (
                <Button
                  key={mode.id}
                  type="button"
                  size="sm"
                  variant={mode.id === pitch ? "secondary" : "ghost"}
                  aria-pressed={mode.id === pitch}
                  onClick={() => setPitchMode(mode.id)}
                  disabled={busy}
                >
                  {mode.id === "melody" ? "保持旋律" : "贴合音域"}
                </Button>
              ))}
            </div>
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              {pitch === "melody"
                ? "原样的旋律和调性，只换音色——唱好的素材用这个。"
                : "把音高搬到目标音色的音域里——说话素材、或者目标音色偏高偏低时用这个。"}
            </p>
          </div>
        )}

        {overLimit && (
          <p className="text-destructive text-xs">
            选区 {span.toFixed(1)} 秒，超过这个模型单次的上限 {model?.max_duration_s} 秒。
            把选区拉短，或者在波形上分成几段分别换。
          </p>
        )}
        {tooShort && (
          <p className="text-destructive text-xs">选区太短了，至少 0.5 秒。</p>
        )}

        {model && model.params.length > 0 && (
          <details className="border-border rounded-lg border">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">更多设置</summary>
            <div className="grid gap-3 px-3 pb-3 sm:grid-cols-2">
              {model.params.map((p) => (
                <ParamField
                  key={p.name}
                  param={p}
                  value={options[p.name] ?? ""}
                  onChange={(v) => setOptions((prev) => ({ ...prev, [p.name]: v }))}
                  disabled={busy}
                />
              ))}
            </div>
          </details>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={!canRun} onClick={() => void start()}>
            {busy || convert.isPending ? (
              <Loader2Icon className="animate-spin" />
            ) : (
              <WandSparklesIcon />
            )}
            {busy ? "正在换声…" : "开始换声"}
          </Button>
          {busy && (
            <span className="readout text-muted-foreground text-xs">
              {job?.message ?? "转换中…"}
            </span>
          )}
          {job?.status === "error" && (
            <span className="text-destructive text-xs">{job.error ?? "换声失败。"}</span>
          )}
        </div>

        {busy && <Progress value={Math.round((job?.progress ?? 0) * 100)} />}

      </div>

      {/* ------------------------------------------------------- 3. results */}
      <div className="bg-card border-border space-y-3 rounded-xl border p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-lg font-extrabold uppercase tracking-wide">结果</h2>
          <span className="readout text-muted-foreground text-xs">
            {results.length > 0 ? `${results.length} 条` : ""}
          </span>
        </div>
        {results.length === 0 ? (
          <p className="text-muted-foreground border-border rounded-lg border border-dashed px-3 py-8 text-center text-sm">
            {busy ? "第一次换声完成后会出现在这里。" : "还没有结果。换声完成的结果会留在这里，可以换几个音色对着听。"}
          </p>
        ) : (
          <ul aria-label="结果" className="@container grid gap-1.5">
            {results.map((result) => (
              <ResultRow
                key={result.id}
                result={result}
                modelNames={modelNames}
                onDeleted={(id) => setResults((prev) => prev.filter((r) => r.id !== id))}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
