/**
 * The music request form — model, lyrics/instrumental, styles, track name,
 * advanced settings, quantity and submit.
 *
 * Extracted out of `routes/music-studio.tsx` so a second surface (the Voice
 * Studio's prompt panel for a music/SFX arrangement, see `routes/story.tsx`)
 * can offer the exact same controls — including the prompt assistant
 * (enhance, write lyrics) — instead of a stripped-down copy that drifts from
 * this one. Every field here reads and writes through `useGenerateSession`'s
 * `settings`/`patch`, so both callers stay wired to the same shared session,
 * job stream and store the rest of the app already uses.
 *
 * Purely the form: no takes shelf, no split-pane layout. A caller that wants
 * those (music-studio.tsx) keeps them; a caller that just wants the request
 * side (story.tsx) gets exactly that.
 */

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ChevronDownIcon,
  ClipboardCopyIcon,
  DicesIcon,
  EraserIcon,
  FileTextIcon,
  LoaderCircleIcon,
  XIcon,
  LockIcon,
  LockOpenIcon,
  MicVocalIcon,
  MinusIcon,
  PencilIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SquareIcon,
} from "@/lib/icons";

import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { CaptionFields } from "@/components/caption-fields";
import { LoadingVerb } from "@/components/loading-verb";
import { LoraSection } from "@/components/lora-section";
import { ScoreEditorDialog } from "@/components/score-editor-dialog";
import { ScoreFromAudioDialog } from "@/components/score-from-audio-dialog";
import { StemChoice } from "@/components/stem-picker";
import { COMMON_STEM_NAMES, api, errorMessage } from "@/lib/api";
import type { EditKind, Model, ModelEngine, Project } from "@/lib/api";
import { captionParts, captionPrompt, type CaptionKey } from "@/lib/caption";
import { formatDuration } from "@/lib/format";
import {
  ACE_SAMPLING_FIELDS,
  ACE_SAMPLING_STAGES,
  aceSamplingCount,
  clearAceSampling,
  readAceSampling,
  setAceSamplingField,
} from "@/lib/ace-sampling";
import {
  HARMONY_CUSTOM,
  HARMONY_NONE,
  HARMONY_PRESETS,
  presetById,
} from "@/lib/harmony";
import { SEMANTIC_DEFAULTS } from "@/lib/semantic-sampling";
import { readStyleFields, writeStyleField, keyOptions, TIME_SIGNATURES } from "@/lib/style-fields";
import { separators } from "@/lib/separators";
import { useModels } from "@/lib/queries";
import {
  MAX_EXTEND_TOTAL_S,
  preferredModel,
  resolveEngineId,
  useSessionStore,
} from "@/lib/session-store";
import type { ComposerSettings } from "@/lib/session-store";
import { useUiPrefs } from "@/lib/ui-prefs";
import { cn } from "@/lib/utils";
import { isStyleEdit, modelSupportsEdit, styleKindForModel } from "@/lib/edit-entry";

/** What the form calls each edit, in the chip and on the button. */
const EDIT_VERB: Record<EditKind, string> = {
  extend: "Extend",
  cover: "Restyle",
  repaint: "Repaint",
  restyle: "Restyle",
};
const EDIT_GERUND: Record<EditKind, string> = {
  extend: "Extending",
  cover: "Restyling",
  repaint: "Repainting",
  restyle: "Restyling",
};

const NO_PROJECT = "__none__";

/** The counter under the styles box, and the textarea's own maxLength — a
 *  readability ceiling on one field, not an API limit. */
const PROMPT_MAX = 2000;

/**
 * Style chips — not genres for their own sake, every one names an
 * instrument, a production technique or a decade's timbre, which is what
 * these models actually respond to. Five show at a time and the dice
 * re-deals, because a fixed five would only ever teach the same five words.
 *
 * Each chip carries a Chinese label as well as the term itself: these
 * models were trained on English descriptions, so the chip *adds* English to
 * the prompt no matter what the interface language is — but a Chinese
 * interface showing nothing but English chips is a picker the reader has to
 * translate in their head first.
 */
const STYLE_POOL: { en: string; zh: string }[] = [
  { en: "Brass Section", zh: "铜管组" },
  { en: "Atmospheric", zh: "氛围感" },
  { en: "80s Pop", zh: "80 年代流行" },
  { en: "R&B", zh: "节奏布鲁斯" },
  { en: "Keys", zh: "键盘" },
  { en: "Analog Synth", zh: "模拟合成器" },
  { en: "Fingerpicked Acoustic", zh: "指弹木吉他" },
  { en: "Lo-fi Tape Hiss", zh: "低保真磁带噪声" },
  { en: "Gated Reverb Drums", zh: "门限混响鼓" },
  { en: "Upright Bass", zh: "立式贝斯" },
  { en: "String Ensemble", zh: "弦乐合奏" },
  { en: "Trap Hi-Hats", zh: "Trap 镲片" },
  { en: "Dub Delay", zh: "回响延迟" },
  { en: "Hammond Organ", zh: "哈蒙德风琴" },
  { en: "Boom Bap Break", zh: "Boom Bap 鼓组" },
  { en: "Ambient Pads", zh: "氛围铺底" },
  { en: "Muted Funk Guitar", zh: "闷音放克吉他" },
  { en: "Taiko Drums", zh: "太鼓" },
  { en: "Detuned Saw Lead", zh: "失谐锯齿主音" },
  { en: "Bossa Nova Guitar", zh: "巴萨诺瓦吉他" },
  { en: "Choir Swell", zh: "合唱渐强" },
  { en: "Four-on-the-floor", zh: "四踩鼓" },
  { en: "Slide Guitar", zh: "滑棒吉他" },
  { en: "Rhodes Piano", zh: "罗德电钢" },
  { en: "Sub Bass", zh: "超低音" },
  { en: "Marimba", zh: "马林巴" },
  { en: "Distorted Power Chords", zh: "失真强力和弦" },
  { en: "Shuffled Breakbeat", zh: "摇摆碎拍" },
  { en: "Pizzicato Strings", zh: "拨弦弦乐" },
  { en: "Vinyl Crackle", zh: "黑胶爆音" },
];

function dealStyles(): { en: string; zh: string }[] {
  const pool = [...STYLE_POOL];
  const out: { en: string; zh: string }[] = [];
  for (let i = 0; i < 5 && pool.length; i++) {
    out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  }
  return out;
}

/** The section tags these models understand, in the order a song uses them:
 *  what the lyrics box tags lines with. */
const LYRIC_SECTIONS = [
  "Intro",
  "Verse 1",
  "Pre-Chorus",
  "Chorus",
  "Verse 2",
  "Bridge",
  "Instrumental Break",
  "Outro",
];

/** How the score stage is asked to work, in the order the tabs read: the
 *  fullest plan first, the model's own decision (no score) last. */
const SCORE_MODES = [
  { id: "full", label: "Melody + chords" },
  { id: "melody", label: "Melody" },
  { id: "off", label: "No score" },
] as const;

/** ACE Music has no melody-only mode and no standalone score pass: it either
 *  writes an ABC score before singing, or sings straight from the plan. */
const ACE_SCORE_MODES = [
  { id: "full", label: "Write a score" },
  { id: "off", label: "No score" },
] as const;

/**
 * The sections the chord plan can name.
 *
 * The keys are the names the composer writes after `%` in the score, which is
 * how the engine matches a plan to a section; `"*"` is its wildcard for every
 * section that has no list of its own. Anything else in the box would never be
 * matched, so the form only offers these.
 */
const HARMONY_SECTIONS = [
  { key: "intro", label: "Intro section", placeholder: "Cm Ab" },
  { key: "verse", label: "Verse section", placeholder: "Fm Db Ab Eb" },
  { key: "chorus", label: "Chorus section", placeholder: "Db Ab Eb Fm" },
  { key: "outro", label: "Outro section", placeholder: "Cm Ab" },
  { key: "*", label: "Any other section", placeholder: "Bb F Gm Eb" },
] as const;

/**
 * A number the screen leaves empty until it is touched.
 *
 * The placeholder is the checkpoint's own value for that field, so an empty box
 * reads as "the model's default", not as zero — and nothing is sent for it.
 */
function SamplingField({
  id,
  label,
  value,
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  value: number | null;
  placeholder: number;
  onChange: (value: number | null) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode="decimal"
        value={value ?? ""}
        placeholder={String(placeholder)}
        onChange={(event) => {
          const raw = event.target.value.trim();
          const parsed = Number(raw);
          onChange(raw === "" || Number.isNaN(parsed) ? null : parsed);
        }}
        className="h-8 w-20 font-mono text-xs"
      />
    </div>
  );
}

/** One of the engine's three harmony strengths: a 0–8 slider with a hint. */function HarmonySlider({
  id,
  label,
  value,
  onChange,
  hint,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
  hint: string;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between">
        <Label htmlFor={id}>{label}</Label>
        <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
          {value.toFixed(1)}
        </span>
      </div>
      <Slider
        id={id}
        min={0}
        max={8}
        step={0.5}
        value={[value]}
        onValueChange={([next]) => onChange(next ?? 0)}
      />
      <p className="text-muted-foreground text-xs leading-relaxed">{hint}</p>
    </div>
  );
}

/** What the engine picker calls each engine. Ids come from the server (see
 *  `ModelEngine`); a name it has never heard of shows its id rather than
 *  disappearing. Kept to the engine's own name — the one-liner under the
 *  picker explains what it is. */
const ENGINE_NAMES: Record<string, string> = {
  yue2cpp: "yue2.cpp",
  audiocpp: "audio.cpp",
  acemusic: "acemusic.cpp",
};

/** A select needs a value that is not the empty string, which Radix reserves
 *  for "nothing chosen". "Auto" is a real choice here — the model decides. */
const AUTO = "__auto__";

export interface MusicRequestFormProps {
  settings: ComposerSettings;
  patch: (patch: Partial<ComposerSettings>) => void;
  model: Model | undefined;
  models: Model[];
  modelsLoading: boolean;
  llmEnabled: boolean;
  enhance: (n?: number) => void;
  enhancing: boolean;
  enhanceError: string | null;
  writeLyrics: () => void;
  writingLyrics: boolean;
  lyricsError: string | null;
  running: boolean;
  canSubmit: boolean;
  submit: () => void;
  cancelCurrent: () => void;
  estimateS: number | null;
  estimateNote: string | null;
  /** Omit to hide the Project field — a caller with its own notion of where
   *  a take belongs (a story's timeline, say) has no use for it. */
  projects?: Project[];
  projectId?: string | null;
  onChangeProject?: (id: string | null) => void;
  /** "Create" on the Music studio, something else wherever this form means
   *  "generate and do something other than just save to the library" with
   *  its result. */
  submitLabel?: string;
  /** Whether a stem-separation model is installed, which is what makes
   *  "split this into tracks" offerable at all. False hides the block rather
   *  than showing a switch that would fail on submit. */
  canSeparate?: boolean;
}

export function MusicRequestForm({
  settings,
  patch,
  model,
  models,
  modelsLoading,
  llmEnabled,
  enhance,
  enhancing,
  enhanceError,
  writeLyrics,
  writingLyrics,
  lyricsError,
  running,
  canSubmit,
  submit,
  cancelCurrent,
  estimateS,
  estimateNote,
  projects,
  projectId,
  onChangeProject,
  submitLabel = "Create",
  canSeparate = false,
}: MusicRequestFormProps) {
  const canSing = Boolean(model?.supports.lyrics);
  // Which stems "split this into tracks" offers: the separator's own, not a
  // fixed four. The same list decides what the request names as its
  // separator, so the chips and the run cannot drift apart.
  const sepStems = separators(useModels().data)[0]?.stems ?? [...COMMON_STEM_NAMES];
  // The engine row. Every model runs on audio.cpp; a dedicated engine
  // (YuE2's yue2.cpp) is an alternative only for the models that ship one.
  // The row is shown for every model, even when there is just one choice: it
  // says *what will run this model*, which is a real fact — an ACE-Step take
  // never touches yue2.cpp, and that is worth seeing rather than inferring from
  // a control that silently disappeared.
  //
  // Null in settings means "this model's default", which the server also
  // resolves, so the select shows the default without writing it back until
  // the user picks. A leftover pick from the previous model is ignored rather
  // than shown as a blank select.
  const engines = model?.engines ?? [];
  const engineOptions: ModelEngine[] = engines.length
    ? engines
    : model
      ? [{ id: "audiocpp", available: true, default: true }]
      : [];
  // The same resolution the request builder uses: a remembered engine from
  // another model, or an unavailable one, falls back to one that can run.
  const engineId = model?.engines?.length
    ? resolveEngineId(model, settings.engine)
    : (engineOptions.find((e) => e.available)?.id ?? engineOptions[0]?.id ?? null);
  const engineChoice = engineOptions.find((e) => e.id === engineId) ?? null;
  /** The score box only belongs to the engine that composes a score. */
  const scoreEngine = engineOptions.some((e) => e.id === "yue2cpp") && engineId === "yue2cpp";
  /** ACE Music has its own plan/score pipeline, and a plan block no other
   *  engine has. */
  const aceEngine = engineId === "acemusic";
  const showScore = scoreEngine || aceEngine;
  const scoreModes = aceEngine ? ACE_SCORE_MODES : SCORE_MODES;
  /** Whether the length can be left to the model, and how — from the catalog
   *  entry; the score engine's answer is implied even for an entry written
   *  before that flag existed. Null means the number is the user's. */
  const autoMode = model?.auto_duration ?? (scoreEngine || aceEngine ? "engine" : null);
  // An edit of an existing take. The source rides on the settings so the
  // chip can name it; `editable` is whether *this* model can run it, and
  // `editCapable` the first in the list that can, for the switch offer.
  const edit = settings.edit;
  const source = settings.sourceSound;
  const styleEdit = isStyleEdit(edit);
  const editable = Boolean(edit && model && modelSupportsEdit(model, edit));
  const editCapable = edit
    ? preferredModel(
        models.filter((m) =>
          styleEdit ? styleKindForModel(m) !== null : modelSupportsEdit(m, edit),
        ),
      )
    : undefined;
  const clearEdit = () => patch({ edit: null, sourceSound: null, editOptions: {} });
  /** ACE-Step's shift, when the family advertises it: the control, and the
   *  value to show (the settings' own if it was touched, the loader's default
   *  otherwise). */
  const aceShift = model?.params?.find((p) => p.name === "shift") ?? null;
  const aceShiftValue = Number(settings.requestOptions?.shift ?? aceShift?.default ?? 3);
  /**
   * MiniMax Music 3's two remaining sampler knobs, declared by its loader.
   *
   * `guidance_scale` (the Guidance slider) steers the flow stage, which turns
   * latents into audio; `ar_guidance_scale` steers the autoregressive stage,
   * which is where the caption and the lyrics are actually turned into audio
   * codes. That is the knob that decides how literally a written arrangement
   * is followed, so it belongs on screen next to steps and guidance rather
   * than in a hidden JSON box. `top_k` is its partner: how far each step may
   * wander from the likeliest codes.
   */
  const arGuidance = model?.params?.find((p) => p.name === "ar_guidance_scale") ?? null;
  const arGuidanceValue = Number(
    settings.requestOptions?.ar_guidance_scale ?? arGuidance?.default ?? 1.5,
  );
  const topK = model?.params?.find((p) => p.name === "top_k") ?? null;
  const topKValue = Number(settings.requestOptions?.top_k ?? topK?.default ?? 50);
  /** Filled chord rows, for the collapsed summary. */
  const harmonyPreset = presetById(settings.harmonyPreset);
  const harmonyCount =
    harmonyPreset?.id
      ? 2
      : Object.values(settings.harmonyChords).filter((text) => text.trim()).length;
  const harmonySummary = harmonyCount ? `${harmonyCount} set` : null;
  const samplingCount = [
    settings.semanticTemperature,
    settings.semanticTopP,
    settings.semanticTopK,
    settings.semanticRepetition,
    settings.semanticWindow,
    settings.semanticMinTokens,
  ].filter((value) => value != null).length;
  const aceSamplingSet = aceSamplingCount(settings.requestOptions);
  /** The second cover knob (ACE only): how much of the source melody survives. */
  const coverNoise = model?.params?.find((p) => p.name === "cover_noise_strength") ?? null;
  // Instrumental is its own state rather than `lyrics === ""`, so clearing
  // the box mid-edit does not silently flip the mode back. A model with no
  // vocal path pins it on: it cannot sing words, so offering the choice
  // would be offering nothing.
  const [instrumental, setInstrumental] = useState(true);
  useEffect(() => {
    if (!canSing) setInstrumental(true);
  }, [canSing]);
  // Starting an edit on a sung take lands with its words in the box, so the
  // box has to be open — otherwise they'd be sung unseen.
  useEffect(() => {
    if (edit && settings.lyrics.trim() && canSing) setInstrumental(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on entering an edit
  }, [edit, source?.id]);
  const vocal = canSing && !instrumental;
  /** The score box is hidden and left out of the request in "No score" mode,
   *  so its draft cannot count as content for an empty prompt either. */
  const scoreContent = settings.cot === "off" ? "" : settings.score;
  /** Whether a blank styles box still has something for this model to run on.
   *  ACE Music can work from its arrangement plan or a score (the server fills
   *  the caption the engine insists on); the other engines need a score or
   *  lyrics, and an edit already has its source. */
  const canLeavePromptEmpty = Boolean(
    edit ||
      (aceEngine
        ? settings.plan.trim() || scoreContent.trim()
        : (canSing && settings.lyrics.trim()) || (showScore && scoreContent.trim())),
  );
  /** The length an auto instrumental is actually asked for, when the model
   *  names one (ACE-Step 60 s, MiniMax 90 s — see `instrumental_default_s`).
   *  Shown beside the Auto/Fixed toggle so "auto" is never a mystery number. */
  const autoInstrumentalS =
    model?.instrumental_default_s && !vocal && settings.autoDuration ? model.instrumental_default_s : null;

  const toggleInstrumental = (on: boolean) => {
    setInstrumental(on);
    // Lyrics left in the box would still be sung — the request sends
    // whatever is there for a lyrics-capable model — so switching to
    // instrumental has to actually empty it. Measured on ACE-Step 1.5 Base:
    // a script of `[Intro]`-style tags with a line of prose under each comes
    // back with a voice on it, and adding `[instrumental]` on the first line
    // does not stop that. Nothing typed in this box stays wordless.
    if (on) patch({ lyrics: "", trackName: "" });
  };

  const [styles, setStyles] = useState(dealStyles);
  /** The chips, the tempo/frequency/key row and the dice are reference
   *  material, not something you touch on every render — folded under one
   *  line so the two boxes that you do type in get the height instead. */
  const [elementsOpen, setElementsOpen] = useState(false);
  /**
   * Whether the caption is written as MiniMax Music 3's three sections.
   *
   * Only that model has them; every other model keeps the single box. The
   * caption itself stays in `settings.prompt` — the three boxes are a view over
   * it, not a second copy — so which one is showing is remembered by whether
   * the prompt still reads as sections, not by a new setting.
   */
  const canStructureCaption = model?.family === "minimax_music3";
  const [structuredCaption, setStructuredCaption] = useState(
    () => captionParts(settings.prompt) !== null,
  );
  useEffect(() => {
    // Leaving the model that has sections puts the single box back. The
    // caption is not touched either way: the headings are harmless as text.
    if (!canStructureCaption) setStructuredCaption(false);
  }, [canStructureCaption]);
  const zh = useUiPrefs((s) => s.lang) === "zh";
  const lyricsRef = useRef<HTMLTextAreaElement>(null);
  /** The last seed the lock rolled itself. Re-locking a box that still holds it
   *  rolls another one; a seed the user typed is left alone. */
  const autoSeed = useRef<number | null>(null);
  /** The same bookkeeping for the composition / arrangement seed below. */
  const autoMelodySeed = useRef<number | null>(null);
  /** Both seed locks do the same thing: pin the number in the box, or let the
   *  request leave the seed out and have every run roll its own. Locking an
   *  empty or still-auto box rolls a fresh number so lock/unlock/lock is a
   *  re-roll; a number the user typed is kept. */
  const cycleSeedLock = (
    value: number | null,
    locked: boolean,
    rolled: { current: number | null },
    onChange: (next: number | null, nextLocked: boolean) => void,
  ) => {
    if (locked) {
      onChange(value, false);
      return;
    }
    if (value === null || value === rolled.current) {
      const next = Math.floor(Math.random() * (2 ** 31 - 1));
      rolled.current = next;
      onChange(next, true);
      return;
    }
    onChange(value, true);
  };
  const addStyle = (style: string) => {
    const current = settings.prompt.trim();
    if (current.toLowerCase().includes(style.toLowerCase())) return;
    patch({ prompt: current ? `${current}, ${style}` : style });
  };

  const copyText = (text: string, what: string) => {
    const clip = navigator.clipboard;
    if (!clip) {
      toast.error(`Could not copy the ${what}`);
      return;
    }
    void clip
      .writeText(text)
      .then(() => toast.success(`Copied the ${what}`), () =>
        toast.error(`Could not copy the ${what}`),
      );
  };

  /** Drop a `[Chorus]`-style tag in at the caret: these models read the
   *  bracketed section names as structure, and typing the brackets by hand
   *  is the one part of writing lyrics a button can do better. */
  const insertSection = (name: string) => {
    const tag = `[${name}]`;
    const value = settings.lyrics;
    const el = lyricsRef.current;
    if (!el) {
      patch({ lyrics: value ? `${value}\n${tag}\n` : `${tag}\n` });
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? start;
    const before = value.slice(0, start);
    const glue = before && !before.endsWith("\n") ? "\n" : "";
    const inserted = `${glue}${tag}\n`;
    patch({ lyrics: before + inserted + value.slice(end) });
    const caret = before.length + inserted.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  // The facts a prompt states in words: tempo, key, metre, and a frequency.
  // The first three are read back out of the prompt (`lib/style-fields`) and
  // written into it when edited — one source of truth, so the caption and the
  // row can never disagree. The frequency is a style phrase, so it appends.
  const fields = readStyleFields(settings.prompt);
  const setField = (field: "bpm" | "key" | "meter", value: string) =>
    patch({ prompt: writeStyleField(settings.prompt, field, value) });
  /** The three sections, read back out of the caption on every render, and one
   *  writer that recomposes the caption from them. Everything else in this form
   *  keeps writing to `settings.prompt` (the tempo row, the element chips,
   *  "reuse this prompt"), which is why the boxes are derived rather than
   *  kept: there is one caption, and no second copy to drift from it. */
  const captionSections = captionParts(settings.prompt) ?? {
    global: "",
    vocal: "",
    arrangement: "",
  };
  const editCaption = (key: CaptionKey, value: string) =>
    patch({ prompt: captionPrompt({ ...captionSections, [key]: value }) });
  const [hz, setHz] = useState("");
  const addHz = () => {
    if (!hz.trim()) return;
    addStyle(hz.trim());
    setHz("");
  };

  // An extend may ask for more than the model renders in one pass: the server
  // feeds the clip its own tail and runs several. Clamping the slider to the
  // model's cap would make a clip already at it impossible to extend, which is
  // the case where extending matters most.
  const durationMax =
    edit === "extend" ? MAX_EXTEND_TOTAL_S : (model?.max_duration_s ?? 30);
  // Extending has to add something: the slider's floor is the source's own
  // length (the server refuses anything at or below it).
  const durationMin = edit === "extend" && source ? Math.min(Math.ceil(source.duration_s) + 1, durationMax) : 1;
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [harmonyOpen, setHarmonyOpen] = useState(false);
  const [samplingOpen, setSamplingOpen] = useState(false);
  const [aceSamplingOpen, setAceSamplingOpen] = useState(false);

  /* ----------------------------------------------------------- the score */
  /** Writing the score on its own: the native engine's composition stage, with
   *  no song rendered and nothing saved. See `server/src/models/yue2Native.ts`.
   *  The words are what it composes from, so the box is disabled until there
   *  are some — and it replaces what is in the score box, with the old one kept
   *  behind an undo. */
  const [composingScore, setComposingScore] = useState(false);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const [scoreEditorOpen, setScoreEditorOpen] = useState(false);
  /** Reading a score off a take with the engine's own transcriber. */
  const [readingScore, setReadingScore] = useState(false);
  /** The .abc import lives on a hidden input that the button clicks. */
  const scoreFilePicker = useRef<HTMLInputElement>(null);

  /** Put a score in the box with the old one one click away. Every way of
   *  getting one — composed, read off a take, imported — replaces what is
   *  there, and losing it without a way back is the one thing that would hurt. */
  const putScore = (next: string, message: string) => {
    const previous = settings.score;
    patch({ score: next });
    toast.success(message, {
      description: previous.trim() ? "The previous one is one click away." : undefined,
      action: previous.trim()
        ? { label: "Restore", onClick: () => patch({ score: previous }) }
        : undefined,
    });
  };

  const composeScore = () => {
    const lyrics = settings.lyrics.trim();
    // An instrumental has no words to compose from, and the composer still
    // writes a melody for one — the server asks for the score and silences the
    // vocal line, which is the same route an instrumental render takes. So the
    // only case with nothing to ask for is "words expected, none typed".
    if (composingScore || (!lyrics && !instrumental) || (aceEngine && !settings.prompt.trim())) return;
    setScoreError(null);
    setComposingScore(true);
    const optionOr = (key: string, fallback: string) =>
      settings.requestOptions?.[key] ?? fallback;
    const bpmText = aceEngine ? optionOr("bpm", fields.bpm).trim() : "";
    const bpm = /^\d{2,3}$/.test(bpmText) ? Number(bpmText) : null;
    const keyscale = aceEngine ? optionOr("keyscale", fields.key).trim() : "";
    const timesignature = aceEngine ? optionOr("timesignature", fields.meter).trim() : "";
    api
      .draftScore({
        style: settings.prompt,
        lyrics,
        cot: settings.cot === "melody" ? "melody" : "full",
        temperature: settings.melodyFreedom ?? undefined,
        melody_seed: settings.melodySeedLocked ? (settings.melodySeed ?? undefined) : undefined,
        ...(aceEngine
          ? {
              engine: "acemusic" as const,
              duration_s: settings.autoDuration ? undefined : settings.duration,
              bpm: bpm ?? undefined,
              keyscale: keyscale || undefined,
              timesignature: timesignature || undefined,
            }
          : {}),
      })
      .then((res) => {
        if (!res.score.trim()) {
          setScoreError("The engine returned an empty score.");
          return;
        }
        putScore(res.score, "A new score was written");
      })
      .catch((err: unknown) => setScoreError(errorMessage(err)))
      .finally(() => setComposingScore(false));
  };

  /** The engine listens to one take and writes the score down. It is the same
   *  engine that sings the score, so what comes back goes straight into the
   *  box — that is the whole point of asking it instead of audio.cpp. */
  const readScoreFrom = (soundId: string) => {
    if (readingScore) return;
    setScoreError(null);
    setReadingScore(true);
    api
      .scoreFromAudio({
        sound_id: soundId,
        engine: aceEngine ? "acemusic" : "yue2",
      })
      .then((res) => {
        if (!res.score.trim()) {
          setScoreError("The engine returned an empty score.");
          return;
        }
        putScore(res.score, "A score was read from that take");
      })
      .catch((err: unknown) => setScoreError(errorMessage(err)))
      .finally(() => setReadingScore(false));
  };

  const importScoreFile = (file: File | undefined) => {
    if (!file) return;
    file
      .text()
      .then((text) => {
        if (!text.trim()) {
          setScoreError("That file has no score text.");
          return;
        }
        putScore(text, "Score imported");
      })
      .catch(() => setScoreError("That file could not be read."));
  };

  /* --------------------------------------------------- the arrangement plan */
  const [composingPlan, setComposingPlan] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  /** The live plan request; a response for an older style is dropped. */
  const planRequestId = useRef(0);

  /** Put a plan in the box with the old one one click away. */
  const putPlan = (next: string, message: string, previousOverride?: string) => {
    const previous = previousOverride ?? settings.plan;
    patch({ plan: next });
    toast.success(message, {
      description: previous.trim() ? "The previous one is one click away." : undefined,
      action: previous.trim()
        ? { label: "Restore", onClick: () => patch({ plan: previous }) }
        : undefined,
    });
  };

  /**
   * Ask ACE Music to write its plan now, without rendering the song.
   *
   * The engine's own plan-only stage (`music: false`, see the server's
   * `draftAcemusicPlan`) stops after the language model writes the plan; what
   * comes back is the plan text for this workbench, nothing saved. The tempo,
   * key and metre in the style elements are sent as hard constraints, just as
   * they are on a render.
   */
  const composePlan = () => {
    if (composingPlan || !settings.prompt.trim()) return;
    const seq = ++planRequestId.current;
    const snapshot = {
      prompt: settings.prompt,
      lyrics: settings.lyrics,
      duration: settings.duration,
      modelId: settings.modelId,
      engine: settings.engine,
    };
    const optionOr = (key: string, fallback: string) =>
      settings.requestOptions?.[key] ?? fallback;
    const bpmText = optionOr("bpm", fields.bpm);
    const keyscale = optionOr("keyscale", fields.key).trim();
    const timesignature = optionOr("timesignature", fields.meter).trim();
    const bpm = /^\d{2,3}$/.test(bpmText.trim()) ? Number(bpmText.trim()) : null;
    setPlanError(null);
    setComposingPlan(true);
    api
      .draftPlan({
        style: settings.prompt,
        lyrics: settings.lyrics,
        duration_s: settings.duration,
        bpm: bpm ?? undefined,
        keyscale: keyscale || undefined,
        timesignature: timesignature || undefined,
        // An unlocked seed is "roll a new one every run", exactly like the
        // render seed above: only a locked value is sent as a constraint.
        lm_seed: settings.melodySeedLocked ? (settings.melodySeed ?? undefined) : undefined,
      })
      .then((res) => {
        const live = useSessionStore.getState().settings;
        if (
          seq !== planRequestId.current ||
          live.prompt !== snapshot.prompt ||
          live.lyrics !== snapshot.lyrics ||
          live.duration !== snapshot.duration ||
          live.modelId !== snapshot.modelId ||
          live.engine !== snapshot.engine
        ) {
          if (seq === planRequestId.current) {
            setPlanError(
              "The style or length changed while the plan was being written. Write it again.",
            );
          }
          return;
        }
        if (!res.plan.trim()) {
          setPlanError("The engine returned an empty plan.");
          return;
        }
        putPlan(res.plan, "A new arrangement plan was written", live.plan);
        // A supplied plan fixes the length it names; leaving the toggle on
        // "Auto" would promise a choice this render no longer has.
        if (live.autoDuration) patch({ autoDuration: false });
      })
      .catch((err: unknown) => setPlanError(errorMessage(err)))
      .finally(() => setComposingPlan(false));
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div>
        <Label htmlFor="music-model" className="sr-only">
          Model
        </Label>
        <Select
          // Controlled from the first render, empty string included: handing
          // Radix `undefined` before the catalogue names a default and a
          // string right after is exactly the uncontrolled-to-controlled
          // switch React warns about.
          value={settings.modelId}
          onValueChange={(id) => patch({ modelId: id })}
          disabled={!models.length}
        >
          <SelectTrigger id="music-model" className="w-full">
            <span className="text-muted-foreground mr-1 text-xs">Model</span>
            <SelectValue placeholder={modelsLoading ? "Loading…" : "No model"} />
          </SelectTrigger>
          <SelectContent>
            {models.map((m: Model) => (
              <SelectItem key={m.id} value={m.id}>
                {m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Which engine runs the model, under the model it runs. Shown for
          every model: audio.cpp is the only engine for most of them, and
          saying so is better than a row that vanishes and leaves the question
          "was there a choice?". */}
      {engineOptions.length > 0 && (
        <div className="space-y-1">
          <Label htmlFor="music-engine" className="sr-only">
            Engine
          </Label>
          <Select
            value={engineId ?? ""}
            onValueChange={(id) => patch({ engine: id })}
            disabled={engineOptions.length <= 1}
          >
            <SelectTrigger id="music-engine" className="w-full">
              <span className="text-muted-foreground mr-1 text-xs">Engine</span>
              <SelectValue placeholder="No engine" />
            </SelectTrigger>
            <SelectContent>
              {engineOptions.map((engine) => (
                <SelectItem key={engine.id} value={engine.id} disabled={!engine.available}>
                  {ENGINE_NAMES[engine.id] ?? engine.id}
                  {!engine.available && (
                    <span className="text-muted-foreground"> (not installed)</span>
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {engineChoice && !engineChoice.available && (
            <p className="text-muted-foreground text-xs leading-relaxed">
              {ENGINE_NAMES[engineChoice.id] ?? engineChoice.id} 在这台机器上还用不了
              {engineChoice.reason ? `：${engineChoice.reason}` : "。"}
            </p>
          )}
          {/* The yue2.cpp weight package is installed in 设置 → 模型与引擎,
              and only there: a second download button in the composer meant the
              same 3 GB could be started from two pages that did not tell each
              other what was already running. */}
        </div>
      )}

      {/* A take's saved music codes are being re-rendered instead of asking
          the language model to write a new arrangement. The moment the user
          edits something that shaped those codes, the store drops this tie
          and the form continues as an ordinary generation. */}
      {settings.replaySourceId && (
        <div className="border-primary/40 bg-primary/5 rounded-2xl border p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="label-caps opacity-70">Same arrangement, new performance</p>
              <p
                className="truncate text-sm font-medium"
                title={settings.replaySourceName ?? undefined}
              >
                {settings.replaySourceName ?? "Saved take"}
              </p>
              <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
                Rendering from this take&apos;s saved music codes, so the language model is
                not run. Seed, steps and sampler give a new performance; changing the style,
                lyrics, plan, score, arrangement seed, length or sampling switches to a full
                generation.
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Stop reusing this arrangement"
              onClick={() => patch({ replaySourceId: null, replaySourceName: null })}
            >
              <XIcon />
            </Button>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------ edit */}
      {edit && source && (
        <div className="border-primary/40 bg-primary/5 rounded-2xl border p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="label-caps opacity-70">
                {EDIT_GERUND[edit]}
              </p>
              <p className="truncate text-sm font-medium" title={source.name}>
                {source.name}
              </p>
              <p className="text-muted-foreground text-xs">
                {formatDuration(source.duration_s)}
                {edit === "extend" && ` → ${formatDuration(settings.duration)}`}
                {styleEdit && " · same length as the original"}
              </p>
              {styleEdit && (
                <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
                  {edit === "cover"
                    ? "ACE-Step re-sings it from the take's audio in the new style."
                    : "ACE Music re-renders it from the take's music codes in the new style; the language model is not run."}
                </p>
              )}
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Stop editing this take"
              onClick={clearEdit}
            >
              <XIcon />
            </Button>
          </div>

          {!editable && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="text-destructive">
                {model ? `${model.name} can't ${edit.toLowerCase()} an existing track.` : "Pick a model first."}
              </span>
              {editCapable && editCapable.id !== model?.id && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => patch({ modelId: editCapable.id })}
                >
                  Switch to {editCapable.name}
                </Button>
              )}
            </div>
          )}

          {edit === "cover" && editable && (
            <div className="mt-3 space-y-2">
              <div className="flex items-baseline justify-between">
                <Label htmlFor="cover-strength" className="text-xs">
                  Stay close to the original
                </Label>
                <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
                  {Math.round((settings.editOptions.cover_strength ?? 1) * 100)}%
                </span>
              </div>
              <Slider
                id="cover-strength"
                min={0}
                max={1}
                step={0.05}
                value={[settings.editOptions.cover_strength ?? 1]}
                onValueChange={([v]) =>
                  patch({ editOptions: { ...settings.editOptions, cover_strength: v } })
                }
              />
              {/* ACE's melody-preservation knob. It is the difference between
                  "a new track in this style" and "this tune, re-sung", and it
                  is invisible unless the form offers it. */}
              {coverNoise && (
                <>
                  <div className="flex items-baseline justify-between pt-1">
                    <Label htmlFor="cover-noise" className="text-xs">
                      保留原曲旋律
                    </Label>
                    <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
                      {Math.round((settings.editOptions.cover_noise_strength ?? 0) * 100)}%
                    </span>
                  </div>
                  <Slider
                    id="cover-noise"
                    min={0}
                    max={1}
                    step={0.05}
                    value={[settings.editOptions.cover_noise_strength ?? 0]}
                    onValueChange={([v]) =>
                      patch({
                        editOptions: { ...settings.editOptions, cover_noise_strength: v },
                      })
                    }
                  />
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    0 完全按新风格重写旋律；10~25% 会保留原曲的调子与走向。
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* ------------------------------------------------------- song name */}
      {/* Above the styles rather than under the score: this is what the take
          is called in the library, so it belongs with the request — under
          two fold-out panels is where it was easy to never find.

          Shown only where it means something: `track_name` is sent for a
          lyrics-capable model and dropped for any other, so a model with no
          vocal path would be showing an input the backend discards. */}
      {canSing && (
        <div>
          <Label htmlFor="track-name" className="sr-only">
            Song name
          </Label>
          <Input
            id="track-name"
            value={settings.trackName}
            onChange={(e) => patch({ trackName: e.target.value })}
            placeholder="Song name (optional)"
          />
        </div>
      )}

      {/* ---------------------------------------------------------- styles */}
      <div className="border-border/60 bg-card flex flex-col rounded-2xl border p-4">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="prompt" className="text-sm font-medium">
            Styles
          </Label>
          {/* MiniMax Music 3 reads a caption that names the global facts, the
              singing and the arrangement in order (see `lib/caption`). Every
              other model takes one free-form prompt, so this switch appears
              only for the model that has sections. */}
          {canStructureCaption && (
            <div className="border-border/70 flex items-center gap-0.5 rounded-md border p-0.5 text-xs">
              {(
                [
                  { id: "simple", label: "Simple" },
                  { id: "structured", label: "Structured" },
                ] as const
              ).map((mode) => {
                const active = structuredCaption === (mode.id === "structured");
                return (
                  <button
                    key={mode.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      const toStructured = mode.id === "structured";
                      // Switching a plain caption into sections must not drop
                      // it: everything a plain caption says is a global fact
                      // until the user moves it into another box. A caption
                      // that already reads as sections is left untouched.
                      if (toStructured && !captionParts(settings.prompt) && settings.prompt.trim()) {
                        patch({
                          prompt: captionPrompt({
                            global: settings.prompt.trim(),
                            vocal: "",
                            arrangement: "",
                          }),
                        });
                      }
                      setStructuredCaption(toStructured);
                    }}
                    className={cn(
                      "rounded px-2 py-0.5 transition-colors",
                      active
                        ? "bg-accent text-foreground font-medium"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Copy the styles"
              disabled={!settings.prompt}
              onClick={() => copyText(settings.prompt, "styles")}
            >
              <ClipboardCopyIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Clear the styles"
              disabled={!settings.prompt}
              onClick={() => patch({ prompt: "" })}
            >
              <EraserIcon />
            </Button>
            {/* The rewrite flattens whatever is in the box into one prompt, so
                it is offered only where the box is one prompt. */}
            {llmEnabled && !(canStructureCaption && structuredCaption) && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Rewrite this into a prompt the model responds to"
                    disabled={enhancing || !settings.prompt.trim()}
                    onClick={() => enhance()}
                  >
                    {enhancing ? <LoaderCircleIcon className="animate-spin" /> : <SparklesIcon />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {enhancing ? <LoadingVerb /> : "Enhance the prompt"}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>

        {canStructureCaption && structuredCaption ? (
          <CaptionFields parts={captionSections} onChange={editCaption} />
        ) : (
          <Textarea
            id="prompt"
            value={settings.prompt}
            maxLength={PROMPT_MAX}
            onChange={(e) => patch({ prompt: e.target.value })}
            placeholder="Name instruments, tempo and production — 90 BPM boom bap, dusty Rhodes chords, upright bass, vinyl crackle"
            className="mt-2 min-h-32 max-h-48 resize-none border-0 bg-transparent p-0 text-sm shadow-none placeholder:text-muted-foreground/30 focus-visible:ring-0 dark:bg-transparent"
          />
        )}

        {/* No caption is not the same as nothing to go on: an edit continues a
            take that already exists, a score says what to play, and lyrics say
            what to sing. Measured on ACE-Step and YuE2, the blank caption is
            the one that stays closest to the source — a written caption
            re-arranges the piece around itself. */}
        {canLeavePromptEmpty && (
          <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
            {edit
              ? "提示词可以留空：留空就顺着原曲的音色和调性往下写，写了就按它重写。"
              : aceEngine
                ? "提示词可以留空：有编曲方案或乐谱就能开工，风格会从方案里取；只有乐谱时用默认描述。"
                : "提示词可以留空：有乐谱（或歌词）就够模型开工，音色用它的默认设定。"}
          </p>
        )}

        {enhanceError && <p className="text-destructive text-xs">{enhanceError}</p>}

        <p className="text-muted-foreground mt-2 text-right text-xs tabular-nums">
          {settings.prompt.length.toLocaleString()} / {PROMPT_MAX.toLocaleString()} characters
        </p>

        <Collapsible open={elementsOpen} onOpenChange={setElementsOpen}>
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground mt-1 -mb-1 w-full justify-start px-1"
            >
              <ChevronDownIcon
                className={cn("transition-transform", elementsOpen && "rotate-180")}
              />
              {elementsOpen ? "Hide style elements" : "Edit style elements"}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3">
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Deal five different styles"
            onClick={() => setStyles(dealStyles())}
          >
            <DicesIcon />
          </Button>
          {styles.map((style) => (
            <Button
              key={style.en}
              variant="outline"
              size="sm"
              className="px-2.5"
              onClick={() => addStyle(style.en)}
            >
              <PlusIcon />
              {zh ? style.zh : style.en}
            </Button>
          ))}
        </div>

        {/* ---------------------------------------------------- quick terms */}
        {/* A number these models respond to more than any adjective. Tempo,
            key and metre are read out of the prompt and written back into it,
            so the row never disagrees with the caption you can see above it;
            where the family takes them as request options, the request carries
            them too (`wireRequestOptions`). Frequency stays a style phrase —
            it is where a low end sits, not a field the model has. */}
        <div className="mt-3 space-y-2 border-t pt-3">
          <div className="grid grid-cols-3 gap-2">
            <div className="min-w-0">
              <Label htmlFor="quick-bpm" className="text-muted-foreground text-xs">
                Tempo
              </Label>
              <div className="mt-1 flex items-center gap-1">
                <Input
                  id="quick-bpm"
                  inputMode="numeric"
                  value={fields.bpm}
                  onChange={(e) => setField("bpm", e.target.value)}
                  placeholder="—"
                  className="h-8 min-w-0 flex-1 text-xs"
                />
                <span className="text-muted-foreground text-xs">BPM</span>
              </div>
            </div>
            <div className="min-w-0">
              <Label htmlFor="quick-key" className="text-muted-foreground text-xs">
                Musical key
              </Label>
              <Select
                value={fields.key || AUTO}
                onValueChange={(v) => setField("key", v === AUTO ? "" : v)}
              >
                <SelectTrigger id="quick-key" className="mt-1 h-8 w-full text-xs" size="sm">
                  <SelectValue placeholder="Model's choice" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO}>Let the model decide</SelectItem>
                  {keyOptions(fields.key).map((k) => (
                    <SelectItem key={k} value={k}>
                      {k}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0">
              <Label htmlFor="quick-meter" className="text-muted-foreground text-xs">
                Time signature
              </Label>
              <Select
                value={fields.meter || AUTO}
                onValueChange={(v) => setField("meter", v === AUTO ? "" : v)}
              >
                <SelectTrigger id="quick-meter" className="mt-1 h-8 w-full text-xs" size="sm">
                  <SelectValue placeholder="Model's choice" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO}>Let the model decide</SelectItem>
                  {TIME_SIGNATURES.map((m) => (
                    <SelectItem key={m} value={m}>
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-muted-foreground text-xs leading-relaxed">
            Read from the prompt; editing one writes it back. Blank lets the model decide.
          </p>
          <div className="min-w-0">
            <Label htmlFor="quick-hz" className="text-muted-foreground text-xs">
              Frequency
            </Label>
            <div className="mt-1 flex items-center gap-1">
              <Input
                id="quick-hz"
                value={hz}
                onChange={(e) => setHz(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addHz()}
                placeholder="80Hz sub-bass"
                className="h-8 min-w-0 flex-1 text-xs"
              />
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Add frequency to the styles"
                disabled={!hz.trim()}
                onClick={addHz}
              >
                <PlusIcon />
              </Button>
            </div>
          </div>
        </div>
          </CollapsibleContent>
        </Collapsible>
      </div>

      {/* ---------------------------------------------------------- lyrics */}
      <div className="border-border/60 bg-card rounded-2xl border p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">{vocal ? "Lyrics" : "Lyrics disabled"}</span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Copy the lyrics"
              disabled={!settings.lyrics}
              onClick={() => copyText(settings.lyrics, "lyrics")}
            >
              <ClipboardCopyIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Clear the lyrics"
              disabled={!settings.lyrics}
              onClick={() => patch({ lyrics: "" })}
            >
              <EraserIcon />
            </Button>
            <span className="bg-border mx-0.5 h-4 w-px" aria-hidden="true" />
            {canSing ? (
              <Switch id="instrumental" checked={instrumental} onCheckedChange={toggleInstrumental} />
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span>
                    <Switch id="instrumental" checked disabled />
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  {model
                    ? `${model.name} has no vocal path — it cannot sing words.`
                    : "This model cannot sing words."}
                </TooltipContent>
              </Tooltip>
            )}
            <Label htmlFor="instrumental" className="text-muted-foreground text-sm">
              Instrumental
            </Label>
          </div>
        </div>

        {vocal && (
          <div className="mt-2 space-y-2">
            {/* The section tags, one tap each: what the models read as
                structure, and the part of writing lyrics nobody enjoys
                typing by hand. Some are already on the page when nothing has
                been typed, so the first tap is a tag rather than empty
                brackets. */}
            <div className="flex flex-wrap gap-1">
              {LYRIC_SECTIONS.map((section) => (
                <Button
                  key={section}
                  variant="outline"
                  size="sm"
                  className="text-muted-foreground h-6 rounded-full px-2 text-[11px]"
                  onClick={() => insertSection(section)}
                >
                  {`[${section}]`}
                </Button>
              ))}
            </div>
            <Textarea
              ref={lyricsRef}
              id="lyrics"
              value={settings.lyrics}
              onChange={(e) => patch({ lyrics: e.target.value })}
              placeholder={"[Verse 1]\nWords to sing, one line at a time"}
              className="min-h-32 max-h-72 resize-none text-sm placeholder:text-muted-foreground/30"
            />
            {llmEnabled && (
              <Button variant="outline" size="sm" onClick={writeLyrics} disabled={writingLyrics}>
                {writingLyrics ? <LoaderCircleIcon className="animate-spin" /> : <MicVocalIcon />}
                {writingLyrics ? <LoadingVerb /> : "Write lyrics"}
              </Button>
            )}
            {lyricsError && <p className="text-destructive text-xs">{lyricsError}</p>}
            <p className="text-muted-foreground text-xs leading-relaxed">
              Sung verbatim. A short render only has room for a few lines — two or four,
              tagged [verse] or [chorus], is what fits.
            </p>
          </div>
        )}
      </div>

      {/* ------------------------------------------------------ arrangement plan */}
      {/* acemusic.cpp writes a plan before it sings: tempo, key, metre, length
          and a rewritten description. Empty lets the engine write one; keeping
          one lets a later render start from the same arrangement. This block
          lives on ACE Music only — the other models have no plan stage. */}
      {aceEngine && (
        <div className="border-border/60 bg-card space-y-3 rounded-2xl border p-4">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="plan" className="text-sm font-medium">
              Arrangement plan
            </Label>
            {settings.plan.trim() !== "" && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Clear the arrangement plan"
                onClick={() => patch({ plan: "" })}
              >
                <XIcon />
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={composingPlan || running || !settings.prompt.trim()}
              title={
                settings.prompt.trim()
                  ? "Write the arrangement plan without rendering the song"
                  : "Write the style description first"
              }
              onClick={composePlan}
            >
              {composingPlan ? (
                <LoaderCircleIcon className="animate-spin" />
              ) : (
                <SparklesIcon />
              )}
              {composingPlan
                ? "Writing the plan…"
                : settings.plan.trim()
                  ? "Rewrite the plan"
                  : "Write a plan"}
            </Button>
          </div>
          <Textarea
            id="plan"
            value={settings.plan}
            onChange={(e) => patch({ plan: e.target.value })}
            placeholder="Leave empty and the model writes one — or write it now to keep the arrangement."
            className="min-h-24 max-h-64 resize-none font-mono text-xs placeholder:text-muted-foreground/30"
          />
          {planError && <p className="text-destructive text-xs">{planError}</p>}
          <p className="text-muted-foreground text-xs leading-relaxed">
            The plan sets tempo, key, metre, length and a rewritten description. Empty lets
            the model write it; paste or edit one to keep an arrangement. The tempo, key and
            metre in the style elements above (and the length below) override the same fields
            in the plan.
          </p>
        </div>
      )}

      {/* ----------------------------------------------------------- score */}
      {/* Only the models that hand their score back: the native YuE2 engine
          composes an ABC score before it sings, and returns it with the
          render, so the box is both an input (sing this score) and the place
          the last one comes back to. audio.cpp's loader takes no score, so
          the block would be a control over nothing. */}
      {showScore && (
        <div className="border-border/60 bg-card space-y-3 rounded-2xl border p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">Score (ABC)</span>
            {settings.score.trim() !== "" && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Clear the score"
                onClick={() => patch({ score: "" })}
              >
                <XIcon />
              </Button>
            )}
          </div>

          <div
            className={cn(
              "bg-muted/60 grid gap-1 rounded-lg p-1",
              scoreModes.length === 2 ? "grid-cols-2" : "grid-cols-3",
            )}
            role="tablist"
            aria-label="Score mode"
          >
            {scoreModes.map((mode) => (
              <button
                key={mode.id}
                type="button"
                role="tab"
                aria-selected={settings.cot === mode.id}
                onClick={() => patch({ cot: mode.id })}
                className={cn(
                  "rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                  settings.cot === mode.id
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {settings.cot === "off" ? (
            <p className="text-muted-foreground text-xs leading-relaxed">
              {aceEngine
                ? "No score: the model writes the plan and sings straight from the styles and the lyrics."
                : "No score stage: the model sings straight from the styles and the lyrics."}
            </p>
          ) : (
            <>
              {/* Two things the box could not do on its own: write a score
                  without singing it (a render is minutes, this is seconds),
                  and open the text in an editor big enough to change it. */}
              <div className="flex flex-wrap items-center gap-1.5">
                {/* Both native engines can write a score on its own: YuE2
                    through its composer, ACE Music through the v2
                    `music: false` stage. */}
                {(scoreEngine || aceEngine) && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1.5"
                    disabled={
                      composingScore ||
                      (!settings.lyrics.trim() && !instrumental) ||
                      (aceEngine && !settings.prompt.trim())
                    }
                    title={
                      aceEngine && !settings.prompt.trim()
                        ? "Write the style description first — ACE Music writes the score from it"
                        : settings.lyrics.trim()
                          ? "Write a score without rendering the song"
                          : instrumental
                            ? "Write a melody for this instrumental, without rendering it"
                            : "Write the lyrics first — the score is composed for them"
                    }
                    onClick={composeScore}
                  >
                    {composingScore ? (
                      <LoaderCircleIcon className="animate-spin" />
                    ) : (
                      <SparklesIcon />
                    )}
                    {composingScore
                      ? "Composing…"
                      : settings.score.trim()
                        ? "Compose another"
                        : "Compose a score"}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1.5"
                  disabled={!settings.score.trim()}
                  onClick={() => setScoreEditorOpen(true)}
                >
                  <PencilIcon />
                  Edit the score
                </Button>
                <ScoreFromAudioDialog
                  onPick={readScoreFrom}
                  disabled={composingScore || readingScore}
                />
                {readingScore && (
                  <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
                    <LoaderCircleIcon className="size-3.5 animate-spin" />
                    Listening to the take…
                  </span>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1.5"
                  disabled={composingScore || readingScore}
                  title="Bring in a score written as ABC text"
                  onClick={() => scoreFilePicker.current?.click()}
                >
                  <FileTextIcon />
                  Import .abc
                </Button>
                <input
                  ref={scoreFilePicker}
                  type="file"
                  accept=".abc,.txt,text/plain"
                  className="hidden"
                  aria-label="Score file"
                  onChange={(e) => {
                    importScoreFile(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </div>
              {scoreError && <p className="text-destructive text-xs">{scoreError}</p>}

              <Textarea
                id="score"
                value={settings.score}
                onChange={(e) => patch({ score: e.target.value })}
                placeholder={
                  "Leave empty and the model composes one — it appears here after a render.\nX:1\nM:4/4\nL:1/16\nQ:1/4=96\nK:C"
                }
                className="min-h-36 max-h-72 resize-none font-mono text-xs placeholder:text-muted-foreground/30"
              />
              <p className="text-muted-foreground text-xs leading-relaxed">
                {aceEngine
                  ? "The model writes an ABC score from the styles and lyrics, then sings it."
                  : settings.cot === "full"
                    ? "The model writes the melody with its chords as ABC, then sings it."
                    : "The model writes the melody as ABC, then sings it."}{" "}
                Paste a score to perform that one instead; to bring an earlier take back, use
                Regenerate in the song's More menu.
              </p>
            </>
          )}

          <ScoreEditorDialog
            open={scoreEditorOpen}
            onOpenChange={setScoreEditorOpen}
            score={settings.score}
            onSave={(score) => patch({ score })}
          />
        </div>
      )}

      {/* ------------------------------------------------------------ lora */}
      {/* Beside the score rather than on the Lora page: an adapter is part of
          this render, and the page is the library. Two engines, two answers —
          the native YuE2 engine stacks adapters, ACE-Step takes exactly one as
          a session option merged while the decoder loads. */}
      {scoreEngine && <LoraSection />}
      {!scoreEngine && model?.family === "ace_step" && <LoraSection family="ace" />}

      {/* --------------------------------------------------------- length */}
      {/* Out here rather than behind "More settings", which is for tuning the
          sampler — steps, CFG, seed. How long the thing is is not a tuning
          knob: it is part of what you are asking for, you decide it before
          you press the button, and on a model that charges by the second it
          is the setting with the most obvious consequence.

          Both style routes are as long as the take they start from — the
          backend locks the length — so there the control would be a control
          over nothing. */}
      {!styleEdit && (
        // audio.cpp's yue2 loader runs the pipeline its own way and picks the
        // length itself (measured: a 10 s request came back at 95 s), so the
        // slider there would be a control over nothing. The native engine does
        // honour it, which is why this is engine-specific rather than hidden
        // for the whole family.
        engineId === "audiocpp" && model?.family === "yue2" ? (
          <p className="text-muted-foreground text-xs leading-relaxed">
            <span>On audio.cpp the model decides the length itself, usually two to four minutes; the length slider does not apply on this engine.</span>
          </p>
        ) : (
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <Label htmlFor="duration">{edit === "extend" ? "Extend to" : "Length"}</Label>
            {/* Some models can leave the length to themselves: the native YuE2
                engine sings the whole score it wrote, and a family that plans
                its own length (ACE-Step) simply is not told one. A number is
                then a cut, not a plan. */}
            {autoMode && (
              <div
                className="bg-muted/60 flex gap-0.5 rounded-lg p-0.5"
                role="tablist"
                aria-label="Length mode"
              >
                {[
                  { id: true, label: "Auto" },
                  { id: false, label: "Fixed" },
                ].map((mode) => (
                  <button
                    key={String(mode.id)}
                    type="button"
                    role="tab"
                    aria-selected={settings.autoDuration === mode.id}
                    onClick={() => patch({ autoDuration: mode.id })}
                    className={cn(
                      "rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
                      settings.autoDuration === mode.id
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            )}
            {(!autoMode || !settings.autoDuration || autoInstrumentalS !== null) && (
              <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
                {/* Seconds while short — the slider moves in halves and 0.5s
                    matters for an SFX-length clip — then m:ss, because a
                    music model's ceiling is minutes now and "300.0s" is a
                    number you divide in your head. In auto mode on an
                    instrumental this is the length the model will be asked
                    for, not a number the user picked. */}
                {autoInstrumentalS !== null && settings.autoDuration
                  ? `${autoInstrumentalS}s`
                  : settings.duration < 60
                    ? `${settings.duration.toFixed(1)}s`
                    : formatDuration(settings.duration)}
              </span>
            )}
          </div>
          {autoMode && settings.autoDuration ? (
            <p className="text-muted-foreground text-xs leading-relaxed">
              {autoInstrumentalS !== null
                ? "An instrumental is asked for this length outright — the model's own instrumental default, shown beside the switch. Lyrics still decide their own length; switch to Fixed to pick another number."
                : scoreEngine
                  ? "The model decides: it writes the score and sings all of it, so the length follows the words and the styles. The finished take can be any length up to six minutes."
                  : autoMode === "estimate"
                    ? "The model decides from the words: it is given a length budget estimated from the lyrics — a few seconds per line, plus an intro and an outro — so a longer lyric makes a longer take. An instrumental is asked for the model's own instrumental length, shown beside the toggle."
                    : "The model decides: its planner sets the length from the words and the styles, so there is no number to pick here."}
            </p>
          ) : (
            <Slider
              id="duration"
              min={durationMin}
              max={durationMax}
              step={0.5}
              value={[Math.min(Math.max(settings.duration, durationMin), durationMax)]}
              onValueChange={([v]) => patch({ duration: v })}
            />
          )}
        </div>
        )
      )}

      {/* ----------------------------------------------------- split into */}
      {/* Not in "More settings": it changes what comes back — stems rather
          than a mix — which is a fact about the result, not a tuning knob.
          An edit is excluded because it already has a source; splitting one
          is the timeline's gesture, on the clip it produced. */}
      {canSeparate && !edit && (
        <div className="border-border/60 bg-card space-y-3 rounded-2xl border p-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Label htmlFor="split-stems">Split into tracks</Label>
              <p className="text-muted-foreground text-xs">
                Runs the take through the separator before it comes back. You get the
                stems you pick, not the mix — the mix stays in your library behind them.
              </p>
            </div>
            <Switch
              id="split-stems"
              checked={settings.stems !== null}
              onCheckedChange={(on) =>
                patch({ stems: on ? { keep: [...sepStems], rest: "discard" } : null })
              }
            />
          </div>
          {settings.stems && (
            <StemChoice
              stems={sepStems}
              picked={
                settings.stems.keep.length ? settings.stems.keep : [...sepStems]
              }
              onPicked={(keep) => patch({ stems: { keep, rest: settings.stems!.rest } })}
              rest={settings.stems.rest}
              onRest={(rest) =>
                patch({ stems: { keep: settings.stems!.keep, rest } })
              }
            />
          )}
        </div>
      )}

      {/* -------------------------------------------------------- advanced */}
      <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="w-full justify-start">
            <SlidersHorizontalIcon />
            {advancedOpen ? "Hide settings" : "More settings"}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="border-border/60 bg-card mt-2 space-y-4 rounded-2xl border p-4">
          {model?.supports.steps && (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <Label htmlFor="steps">Steps</Label>
                <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
                  {settings.steps ?? model.defaults.steps ?? 0}
                </span>
              </div>
              <Slider
                id="steps"
                min={1}
                max={aceEngine ? 100 : 200}
                step={1}
                value={[settings.steps ?? model.defaults.steps ?? 100]}
                onValueChange={([v]) => patch({ steps: v })}
              />
            </div>
          )}

          {aceEngine && (
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="ace-sampler">Sampler</Label>
              <Select
                value={
                  settings.requestOptions.sampler === "euler" ? "euler" : "ab3"
                }
                onValueChange={(value) =>
                  patch({
                    requestOptions: { ...settings.requestOptions, sampler: value },
                  })
                }
              >
                <SelectTrigger id="ace-sampler" size="sm" className="h-8 w-32 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ab3">ab3</SelectItem>
                  <SelectItem value="euler">euler</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {model?.supports.cfg && (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <Label htmlFor="cfg">{scoreEngine ? "Style adherence" : "Guidance"}</Label>
                <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
                  {(settings.cfg ?? model.defaults.cfg ?? 0).toFixed(1)}
                </span>
              </div>
              <Slider
                id="cfg"
                min={1}
                max={model.max_cfg ?? 15}
                step={0.1}
                value={[Math.min(settings.cfg ?? model.defaults.cfg ?? 7, model.max_cfg ?? 15)]}
                onValueChange={([v]) => patch({ cfg: v })}
              />
              {scoreEngine && (
                <p className="text-muted-foreground text-xs leading-relaxed">
                  1.0 is neutral; higher makes the take follow the styles and the words more
                  strictly, at the cost of a stiffer delivery.
                </p>
              )}
            </div>
          )}

          {/* The autoregressive stage is where a caption becomes audio codes,
              so this is the control that decides how literally the written
              arrangement is followed. Declared by MiniMax Music 3's loader, so
              it is offered only where that list advertises it. */}
          {arGuidance && (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <Label htmlFor="ar-guidance">AR guidance</Label>
                <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
                  {arGuidanceValue.toFixed(1)}
                </span>
              </div>
              <Slider
                id="ar-guidance"
                min={Number(arGuidance.minimum ?? 0)}
                max={Number(arGuidance.maximum ?? 10)}
                step={Number(arGuidance.step ?? 0.1)}
                value={[arGuidanceValue]}
                onValueChange={([v]) =>
                  patch({
                    requestOptions: {
                      ...settings.requestOptions,
                      ar_guidance_scale: String(v),
                    },
                  })
                }
              />
              <p className="text-muted-foreground text-xs leading-relaxed">
                How literally the audio follows the caption and the lyrics. Higher hews closer
                to what was written and can turn stiff or repetitive; lower lets the model
                improvise over it. Default 1.5.
              </p>
            </div>
          )}

          {topK && (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <Label htmlFor="top-k">Top-k</Label>
                <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
                  {Math.round(topKValue)}
                </span>
              </div>
              <Slider
                id="top-k"
                min={Number(topK.minimum ?? 1)}
                max={Number(topK.maximum ?? 1024)}
                step={Number(topK.step ?? 1)}
                value={[Math.round(topKValue)]}
                onValueChange={([v]) =>
                  patch({ requestOptions: { ...settings.requestOptions, top_k: String(v) } })
                }
              />
              <p className="text-muted-foreground text-xs leading-relaxed">
                How many of the likeliest codes each step may pick from. Lower is safer and can
                repeat itself; higher wanders further and can lose the key or the structure.
                Default 50.
              </p>
            </div>
          )}

          {/* How freely the composer invents the tune. It shapes the melody
              before any seed fixes it, so it sits above the two seed rows. */}
          {scoreEngine && (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <Label htmlFor="melody-freedom">Melody freedom</Label>
                <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
                  {(settings.melodyFreedom ?? 0.7).toFixed(2)}
                </span>
              </div>
              <Slider
                id="melody-freedom"
                min={0.3}
                max={1.2}
                step={0.05}
                value={[settings.melodyFreedom ?? 0.7]}
                onValueChange={([v]) => patch({ melodyFreedom: v })}
              />
              <p className="text-muted-foreground text-xs leading-relaxed">
                How adventurous the composed melody is. Lower stays in familiar shapes;
                higher takes more risks and misses more often.
              </p>
            </div>
          )}

          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="seed">Seed</Label>
            <div className="flex items-center gap-1.5">
              <Input
                id="seed"
                inputMode="numeric"
                value={settings.seed ?? ""}
                placeholder="Random"
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  const n = Number(raw);
                  // Typing a seed pins it; clearing it goes back to random.
                  // Leaving an editable value that the request silently drops
                  // made "enter 42" behave like "leave it empty".
                  const empty = raw === "" || Number.isNaN(n);
                  patch({ seed: empty ? null : n, seedLocked: !empty });
                }}
                className="h-8 w-32 font-mono text-xs"
              />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-pressed={settings.seedLocked}
                aria-label={settings.seedLocked ? "Unlock the seed" : "Lock the seed"}
                onClick={() =>
                  cycleSeedLock(
                    settings.seed,
                    settings.seedLocked,
                    autoSeed,
                    (seed, seedLocked) => patch({ seed, seedLocked }),
                  )
                }
              >
                {settings.seedLocked ? <LockIcon /> : <LockOpenIcon />}
              </Button>
            </div>
          </div>
          {settings.seedLocked && settings.variations > 1 && (
            <p className="text-muted-foreground text-xs leading-relaxed">
              A locked seed steps up by one for each extra take.
            </p>
          )}
          {/* A seed for the composition alone: hold it to keep the tune/plan
              while the render seed above changes the performance. */}
          {(scoreEngine || aceEngine) && (
            <>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="melody-seed">
                  {aceEngine ? "Arrangement seed" : "Melody seed"}
                </Label>
                <div className="flex items-center gap-1.5">
                  <Input
                    id="melody-seed"
                    inputMode="numeric"
                    value={settings.melodySeed ?? ""}
                    placeholder="Random"
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      const n = Number(raw);
                      const empty = raw === "" || Number.isNaN(n);
                      patch({ melodySeed: empty ? null : n, melodySeedLocked: !empty });
                    }}
                    className="h-8 w-32 font-mono text-xs"
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-pressed={settings.melodySeedLocked}
                    aria-label={
                      settings.melodySeedLocked
                        ? aceEngine
                          ? "Unlock the arrangement seed"
                          : "Unlock the melody seed"
                        : aceEngine
                          ? "Lock the arrangement seed"
                          : "Lock the melody seed"
                    }
                    onClick={() =>
                      cycleSeedLock(
                        settings.melodySeed,
                        settings.melodySeedLocked,
                        autoMelodySeed,
                        (melodySeed, melodySeedLocked) =>
                          patch({ melodySeed, melodySeedLocked }),
                      )
                    }
                  >
                    {settings.melodySeedLocked ? <LockIcon /> : <LockOpenIcon />}
                  </Button>
                </div>
              </div>
              <p className="text-muted-foreground text-xs leading-relaxed">
                {aceEngine
                  ? "Empty rolls a new one every run. Lock it to keep the plan, score and music codes while the seed above changes the performance."
                  : "Empty rolls a new one every run. Lock it to keep the melody while the seed above changes who sings it."}
              </p>
            </>
          )}

          {/* The three language-model stages ACE Music runs before the flow
              model: plan, score and music codes. Their sampling recipes are
              part of the engine's request, not the flow sampler above; the
              values stay hidden until asked for, and empty boxes keep the
              release defaults the placeholders show. */}
          {aceEngine && (
            <Collapsible open={aceSamplingOpen} onOpenChange={setAceSamplingOpen}>
              <CollapsibleTrigger asChild>
                <Button
                  variant="outline"
                  className="h-9 w-full justify-start gap-2 rounded-xl px-3 text-[13px] font-medium"
                >
                  <ChevronDownIcon
                    className={cn("transition-transform", aceSamplingOpen && "rotate-180")}
                  />
                  {aceSamplingOpen ? "Hide sampling" : "Sampling fine-tune"}
                  {aceSamplingSet > 0 && (
                    <span className="text-muted-foreground ms-auto font-mono text-xs font-normal">
                      ({aceSamplingSet})
                    </span>
                  )}
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-3 pt-3">
                <p className="text-muted-foreground text-xs leading-relaxed">
                  Overrides ACE Music&apos;s own defaults for the plan, score and music-code
                  stages. Empty boxes keep the engine values. Ranges: temperature 0.05–2,
                  top_p 0.01–1, top_k 1–1000, repetition penalty 1–2, penalty window 0–100.
                </p>
                {ACE_SAMPLING_STAGES.map((stage) => {
                  const values = readAceSampling(settings.requestOptions[stage.id]);
                  return (
                    <div
                      key={stage.id}
                      className="border-border/60 space-y-2 rounded-xl border p-3"
                    >
                      <p className="text-xs font-medium">{stage.label}</p>
                      {ACE_SAMPLING_FIELDS.map((field) => (
                        <SamplingField
                          key={field.id}
                          id={`ace-${stage.id}-${field.id}`}
                          label={field.label}
                          value={values[field.id] ?? null}
                          placeholder={stage.defaults[field.id]}
                          onChange={(value) =>
                            patch({
                              requestOptions: setAceSamplingField(
                                settings.requestOptions,
                                stage.id,
                                field.id,
                                value,
                              ),
                            })
                          }
                        />
                      ))}
                    </div>
                  );
                })}
                {aceSamplingSet > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      patch({ requestOptions: clearAceSampling(settings.requestOptions) })
                    }
                  >
                    Reset
                  </Button>
                )}
              </CollapsibleContent>
            </Collapsible>
          )}

          {/* The chords the composed score is held to. Only chord symbols are
              steered: where a symbol stands, how often it is written and every
              note stay the planner's, so the arrangement moves and the tune
              does not. Measured on this engine — a four-section plan came back
              with exactly those chords and none of the model's own loop. */}
          {scoreEngine && (
            <Collapsible open={harmonyOpen} onOpenChange={setHarmonyOpen}>
              <CollapsibleTrigger asChild>
                <Button
                  variant="outline"
                  className="h-9 w-full justify-start gap-2 rounded-xl px-3 text-[13px] font-medium"
                >
                  <ChevronDownIcon
                    className={cn("transition-transform", harmonyOpen && "rotate-180")}
                  />
                  {harmonyOpen ? "Hide section chords" : "Section chords"}
                  {harmonySummary && (
                    <span className="text-muted-foreground ms-auto font-mono text-xs font-normal">
                      {harmonySummary}
                    </span>
                  )}
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-3 pt-3">
                <div className="space-y-1.5">
                  <Label htmlFor="harmony-preset">Chord progression</Label>
                  <Select
                    value={settings.harmonyPreset || HARMONY_NONE}
                    onValueChange={(value) => patch({ harmonyPreset: value })}
                  >
                    <SelectTrigger id="harmony-preset" className="h-8 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={HARMONY_NONE}>Let the model choose</SelectItem>
                      {HARMONY_PRESETS.map((preset) => (
                        <SelectItem key={preset.id} value={preset.id}>
                          {preset.label} · {preset.degrees}
                        </SelectItem>
                      ))}
                      <SelectItem value={HARMONY_CUSTOM}>Custom chords…</SelectItem>
                    </SelectContent>
                  </Select>
                  {harmonyPreset && (
                    <p className="text-muted-foreground font-mono text-xs">
                      {harmonyPreset.chords.join(" ")}
                    </p>
                  )}
                </div>

                {settings.harmonyPreset === HARMONY_CUSTOM &&
                  HARMONY_SECTIONS.map((section) => (
                    <div key={section.key} className="flex items-center gap-3">
                      <Label htmlFor={`harmony-${section.key}`} className="w-20 shrink-0">
                        {section.label}
                      </Label>
                      <Input
                        id={`harmony-${section.key}`}
                        value={settings.harmonyChords[section.key] ?? ""}
                        placeholder={section.placeholder}
                        onChange={(e) =>
                          patch({
                            harmonyChords: {
                              ...settings.harmonyChords,
                              [section.key]: e.target.value,
                            },
                          })
                        }
                        className="h-8 font-mono text-xs"
                      />
                    </div>
                  ))}
                {settings.harmonyPreset === HARMONY_CUSTOM && (
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    One chord per bar group, cycled. Symbols start on their root — Fm, Bb, Cmaj7,
                    Bb/D. An empty row leaves that section to the planner.
                  </p>
                )}
                {harmonyPreset && (
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    The chords are written in C, so the piece lands in that key. The verse and the
                    chorus get these; the intro and the outro are still the model&apos;s.
                  </p>
                )}

                <HarmonySlider
                  id="chord-variety"
                  label="Chord variety"
                  value={settings.chordVariety}
                  onChange={(value) => patch({ chordVariety: value })}
                  hint="0 is off. Higher makes the model move off a chord the last bars already used, instead of looping one progression."
                />
                <HarmonySlider
                  id="outside-chords"
                  label="Outside chords"
                  value={settings.outsideChords}
                  onChange={(value) => patch({ outsideChords: value })}
                  hint="0 is off. Higher rewards one chord from outside the key now and then."
                />
                <HarmonySlider
                  id="section-strength"
                  label="Section variety"
                  value={settings.sectionStrength}
                  onChange={(value) => patch({ sectionStrength: value })}
                  hint="0 is off. Higher pushes each section away from opening on the previous section's chords, which is the “the chorus is the verse again” loop."
                />

                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="follow-sections">Follow the lyric sections</Label>
                    <p className="text-muted-foreground text-xs leading-relaxed">
                      The plan writes the sections the lyrics name, in that order, and ends only
                      after the last one.
                    </p>
                  </div>
                  <Switch
                    id="follow-sections"
                    checked={settings.followSections}
                    onCheckedChange={(value) => patch({ followSections: value })}
                  />
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}

          {/* The audio-codes stage: the one that writes what the decoder turns
              into sound. Its repetition penalty is the only one that can quiet
              a looping instrumental — the score stage's breaks the score. */}
          {scoreEngine && (
            <Collapsible open={samplingOpen} onOpenChange={setSamplingOpen}>
              <CollapsibleTrigger asChild>
                <Button
                  variant="outline"
                  className="h-9 w-full justify-start gap-2 rounded-xl px-3 text-[13px] font-medium"
                >
                  <ChevronDownIcon
                    className={cn("transition-transform", samplingOpen && "rotate-180")}
                  />
                  {samplingOpen ? "Hide audio codes" : "Audio codes"}
                  {samplingCount > 0 && (
                    <span className="text-muted-foreground ms-auto font-mono text-xs font-normal">
                      {samplingCount} set
                    </span>
                  )}
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-2 pt-3">
                <p className="text-muted-foreground text-xs leading-relaxed">
                  This stage writes the codes the decoder turns into sound — the layer that
                  actually decides what you hear. The placeholders are the model&apos;s own
                  values; an empty box keeps them.
                </p>
                <SamplingField
                  id="semantic-temperature"
                  label="Temperature"
                  value={settings.semanticTemperature}
                  placeholder={SEMANTIC_DEFAULTS.temperature}
                  onChange={(value) => patch({ semanticTemperature: value })}
                />
                <SamplingField
                  id="semantic-top-p"
                  label="Top P"
                  value={settings.semanticTopP}
                  placeholder={SEMANTIC_DEFAULTS.topP}
                  onChange={(value) => patch({ semanticTopP: value })}
                />
                <SamplingField
                  id="semantic-top-k"
                  label="Top K"
                  value={settings.semanticTopK}
                  placeholder={SEMANTIC_DEFAULTS.topK}
                  onChange={(value) => patch({ semanticTopK: value })}
                />
                <SamplingField
                  id="semantic-repetition"
                  label="Repetition penalty"
                  value={settings.semanticRepetition}
                  placeholder={SEMANTIC_DEFAULTS.repetitionPenalty}
                  onChange={(value) => patch({ semanticRepetition: value })}
                />
                <SamplingField
                  id="semantic-window"
                  label="Penalty window"
                  value={settings.semanticWindow}
                  placeholder={SEMANTIC_DEFAULTS.penaltyWindow}
                  onChange={(value) => patch({ semanticWindow: value })}
                />
                <SamplingField
                  id="semantic-min-tokens"
                  label="Min tokens"
                  value={settings.semanticMinTokens}
                  placeholder={SEMANTIC_DEFAULTS.minTokens}
                  onChange={(value) => patch({ semanticMinTokens: value })}
                />
                <p className="text-muted-foreground text-xs leading-relaxed">
                  The penalty and its window are the pair to try first against a looping
                  instrumental. The window never goes above 100; the engine refuses more.
                </p>
              </CollapsibleContent>
            </Collapsible>
          )}

          {/* ACE-Step's time-step bending. It is the one sampler knob that
              trades fidelity for motion, and the loader's own note says 1.0
              audibly degrades the diction of a reworded cover — so it belongs
              next to steps and guidance, not in a hidden JSON box. Offered
              only where the family advertises it. */}
          {aceShift && (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <Label htmlFor="ace-shift">时间步弯曲（shift）</Label>
                <span className="text-muted-foreground font-(family-name:--font-log) text-xs tabular-nums">
                  {aceShiftValue.toFixed(1)}
                </span>
              </div>
              <Slider
                id="ace-shift"
                min={Number(aceShift.minimum ?? 1)}
                max={Number(aceShift.maximum ?? 5)}
                step={Number(aceShift.step ?? 0.5)}
                value={[aceShiftValue]}
                onValueChange={([v]) =>
                  patch({ requestOptions: { ...settings.requestOptions, shift: String(v) } })
                }
              />
              <p className="text-muted-foreground text-xs leading-relaxed">
                越低越灵活、越高越稳。1.0 会让换掉歌词后的咬字明显变差，默认 3.0。
              </p>
            </div>
          )}



          <div className="space-y-1.5">
            <Label htmlFor="tags">Tags</Label>
            <Input
              id="tags"
              value={settings.tags.join(", ")}
              placeholder="Comma separated"
              onChange={(e) =>
                patch({
                  tags: e.target.value
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean),
                })
              }
              className="h-8 text-xs"
            />
          </div>

          {projects && onChangeProject && (
            <div className="space-y-1.5">
              <Label htmlFor="project">Project</Label>
              <Select
                value={projectId ?? NO_PROJECT}
                onValueChange={(v) => onChangeProject(v === NO_PROJECT ? null : v)}
              >
                <SelectTrigger id="project" className="w-full">
                  <SelectValue placeholder="No project" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_PROJECT}>No project</SelectItem>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </CollapsibleContent>
      </Collapsible>

      {/* ---------------------------------------------------------- create */}
      {/* Sticky to the bottom of the studio's scrolling form column, so Create
          stays in reach however far the style and lyric fields run. The
          page-coloured band and the fade above it let the fields scroll under
          it without a hard edge. */}
      <div className="bg-background before:from-background sticky bottom-0 z-10 flex items-center gap-2 pt-2 pb-3 before:pointer-events-none before:absolute before:inset-x-0 before:-top-4 before:h-4 before:bg-gradient-to-t before:to-transparent">
        <div className="border-border/60 flex shrink-0 items-center gap-1 rounded-md border px-2 py-1">
          <span className="text-muted-foreground text-xs">Quantity:</span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="One fewer take"
            disabled={settings.variations <= 1}
            onClick={() => patch({ variations: settings.variations - 1 })}
          >
            <MinusIcon />
          </Button>
          <span className="w-4 text-center text-sm tabular-nums">{settings.variations}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="One more take"
            disabled={settings.variations >= 4}
            onClick={() => patch({ variations: settings.variations + 1 })}
          >
            <PlusIcon />
          </Button>
        </div>

        {/* Generate stays live while something is rendering: the server has
            always queued (see `JobManager`), and replacing the button with a
            disabled spinner was the only reason a second take had to wait for
            the first. Stop is its own control beside it rather than a state
            the primary button transposes into — one button that becomes its
            own opposite is how you cancel a render you meant to add to. */}
        <Button className="flex-1" disabled={!canSubmit} onClick={submit}>
          {running ? (
            <>
              <PlusIcon />
              Queue another
            </>
          ) : edit && submitLabel === "Create" ? (
            EDIT_VERB[edit]
          ) : (
            submitLabel
          )}
        </Button>
        {running && (
          <Button
            variant="outline"
            size="icon"
            className="rounded-full"
            aria-label="Cancel this render"
            onClick={cancelCurrent}
          >
            <SquareIcon />
          </Button>
        )}
      </div>

      {estimateS != null && !running && !settings.autoDuration && (
        <p className="text-muted-foreground text-center text-xs" title={estimateNote ?? undefined}>
          About {Math.round(estimateS)}s on this machine
        </p>
      )}
    </div>
  );
}
