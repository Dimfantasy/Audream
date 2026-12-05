/**
 * The voice composer's functional cards — 演绎 (how a line is performed) and
 * 情绪 (IndexTTS2's emotion conditioning).
 *
 * A card exists for a model that declares the capability, so the panel answers
 * "what can this model do" by simply being there. That test is a per-entry flag
 * (`supports.style_control` / `supports.emotion_control`) plus the family's own
 * parameter list for 语速 / 语种, because one family is not uniform: Qwen3-TTS'
 * Base checkpoint lists audio.cpp's `instruct` option and ignores it — measured
 * byte-identical with and without — while VoiceDesign and CustomVoice act on it.
 *
 * Everything here writes into `requestOptions`, the same map the raw knobs use,
 * so there is one path to the model (see `wireRequestOptions`). Keys:
 *
 *   instruct                          — the delivery instruction
 *   duration_factor / speed           — 语速 (two names, opposite directions)
 *   lang                              — 语种, where the family offers a choice
 *   emotion_text + use_emotion_text   — a written emotion; this is also the
 *                                       演绎 card's free-text box on families
 *                                       that condition on written emotion
 *                                       rather than on a separate instruction
 *                                       (a typed line is often truer than a
 *                                       preset label), and the 情绪 card's
 *                                       presets write the same key, so the box
 *                                       always shows what will be sent
 *   emotion_vector                    — the 情绪 card's other input: eight
 *                                       weights, fixed order (happy, angry, sad,
 *                                       afraid, disgusted, melancholy,
 *                                       surprised, calm), blended by the engine.
 *                                       While it is set the text-side keys are
 *                                       stored but not sent, and the 演绎 box
 *                                       greys out instead of losing its text.
 *   emotion_auto                      — "read the emotion off the line itself";
 *                                       expanded to the two keys above with the
 *                                       script as the text (see the hook)
 *   emotion_alpha                     — its strength (0 disables it)
 *   use_random_emotion                — let the model pick the emotion
 *   dialect + template_name=dialect   — 川渝 / 粤语, always written as a pair
 *
 * Measured on IndexTTS2.5 (fixed seed, same line, same reference): a written
 * "愤怒地大声喊出来" at strength 1 moved 3.15 s / 306 Hz to 3.91 s / 401 Hz,
 * strength 0.5 landed in between, and strength 0 was byte-identical to sending
 * no emotion at all — which is why 0 reads as "Off" rather than "0%".
 * Feeding the line itself as the emotion text moves it too (a calm line
 * 3.00 → 3.59 s, an angry line 2.51 → 3.27 s with F0 +12%), which is what the
 * 跟随正文 switch uses.
 */

import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, RotateCcwIcon } from "@/lib/icons";

import { Button } from "@/components/ui/button";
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
import type { Model, ModelParam } from "@/lib/api";
import {
  formatOmniInstruct,
  OMNIVOICE_INSTRUCT_GROUPS,
  parseOmniInstruct,
  type InstructGroup,
} from "@/lib/omnivoice";
import type { ComposerSettings } from "@/lib/session-store";

interface CardProps {
  model: Model;
  options: Record<string, string>;
  onChange: (patch: Partial<ComposerSettings>) => void;
  disabled?: boolean;
  /** A cloned voice is picked. Measured on Ming 3.0 TTS: with a reference the
   *  dialect pair still changes the render (3.8 s → 4.8 s) but the accent
   *  follows the reference, so the dialect is inaudible — which is what the
   *  方言 card warns about rather than leaving the buttons looking untouched. */
  hasReferenceVoice?: boolean;
}

/** Write options, or remove them when the value is empty — a key left at ""
 *  is not the same request to audio.cpp as a key that is absent. */
function put(
  options: Record<string, string>,
  onChange: CardProps["onChange"],
  patch: Record<string, string | null>,
): void {
  const next = { ...options };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === "") delete next[key];
    else next[key] = value;
  }
  onChange({ requestOptions: next });
}

/** The family's speed control, under whichever name it uses. */
function speedParam(model: Model): ModelParam | undefined {
  return model.params.find((p) =>
    ["duration_factor", "speed", "speaking_rate"].includes(p.name),
  );
}

/** The family's language choice, when it offers one as a list. */
function langParam(model: Model): ModelParam | undefined {
  return model.params.find(
    (p) => (p.name === "lang" || p.name === "language") && (p.choices?.length ?? 0) > 0,
  );
}

/** One written emotion per button. The label is for the reader, the text is
 *  what the model gets. Twelve, because that is the useful spread of a
 *  read-aloud line and the grid stays two rows of six on a wide panel. */
const EMOTIONS: { label: string; text: string }[] = [
  { label: "平静", text: "平静地、平稳地念" },
  { label: "愉快", text: "愉快地、带着笑意地说" },
  { label: "温柔", text: "温柔地、轻声细语地说" },
  { label: "惊喜", text: "又惊又喜地、语调上扬地说" },
  { label: "伤感", text: "伤感地、语速放慢地说" },
  { label: "紧张", text: "紧张地、语速偏快、声音发紧地说" },
  { label: "愤怒", text: "愤怒地、提高音量地说" },
  { label: "悲伤", text: "悲伤地、低声抽泣地说" },
  { label: "恐惧", text: "害怕地、声音发抖地说" },
  { label: "厌恶", text: "厌恶地、嫌弃地说" },
  { label: "低落", text: "低落、有气无力地念" },
  { label: "惊讶", text: "惊讶地、语调上扬地说" },
];

/**
 * IndexTTS2 的八维情绪向量：八个权重按固定顺序喂给引擎，引擎再用它们加权
 * 组合 checkpoint 里预存的八个情绪嵌入，所以它是「混合」而不是「选一个」。
 * 顺序不能改——引擎按下标读（`emotion_vector` = 八个浮点，逗号分隔）。
 */
const EMOTION_DIMS: { key: string; label: string }[] = [
  { key: "happy", label: "高兴" },
  { key: "angry", label: "愤怒" },
  { key: "sad", label: "悲伤" },
  { key: "afraid", label: "恐惧" },
  { key: "disgusted", label: "厌恶" },
  { key: "melancholy", label: "低落" },
  { key: "surprised", label: "惊讶" },
  { key: "calm", label: "平静" },
];

/** 十二组固定权重，顺序同 EMOTION_DIMS。数值照搬 IndexTTS2 生态里那一套
 *  （yovoice 的预设表与官方示例一致），改一个数就会改变这一档的手感。 */
const EMOTION_VECTORS: { label: string; vector: number[] }[] = [
  { label: "平静", vector: [0, 0, 0, 0, 0, 0, 0, 0.6] },
  { label: "愉快", vector: [0.6, 0, 0, 0, 0, 0, 0.1, 0] },
  { label: "温柔", vector: [0.15, 0, 0, 0, 0, 0, 0, 0.5] },
  { label: "惊喜", vector: [0.4, 0, 0, 0, 0, 0, 0.35, 0] },
  { label: "伤感", vector: [0, 0, 0.35, 0, 0, 0.2, 0, 0.15] },
  { label: "紧张", vector: [0, 0, 0, 0.35, 0, 0, 0.2, 0] },
  { label: "愤怒", vector: [0, 0.5, 0, 0, 0, 0, 0, 0] },
  { label: "悲伤", vector: [0, 0, 0.5, 0, 0, 0, 0, 0] },
  { label: "恐惧", vector: [0, 0, 0, 0.45, 0, 0, 0, 0] },
  { label: "厌恶", vector: [0, 0, 0, 0, 0.45, 0, 0, 0] },
  { label: "低落", vector: [0, 0, 0, 0, 0, 0.5, 0, 0] },
  { label: "惊讶", vector: [0, 0, 0, 0, 0, 0, 0.5, 0] },
];

/** Switching the 情绪 card to the vector controls starts from 平静 0.5 — the
 *  same default the reference implementation uses, so the switch itself does
 *  not move the voice before the reader picks anything. */
const DEFAULT_VECTOR = [0, 0, 0, 0, 0, 0, 0, 0.5];

/** The eight weights, parsed from the stored `"0.6,0,…"` string. Anything that
 *  is not eight finite numbers reads as the frame's default (all zero), so a
 *  malformed value can never send a broken vector to the engine. */
function parseVector(value: string | undefined): number[] {
  if (!value) return [];
  const parts = value.split(",").map((p) => Number(p.trim()));
  if (parts.length !== 8 || parts.some((n) => !Number.isFinite(n))) return [];
  return parts.map(clamp01);
}

/** Back to the wire format the engine reads: eight comma-separated floats. */
function formatVector(values: number[]): string {
  return values.map((v) => String(Number(clamp01(v).toFixed(2)))).join(",");
}


/** The four one-tap instructions for 演绎. Each names something measurable
 *  (pace, pitch, volume) instead of an emotion word: measured on BreezeTTS 2
 *  at a fixed seed, "兴奋地、语调上扬地说" moved 6.56 s → 6.48 s (nothing) while
 *  "低沉地…语速很慢" moved it to 8.80 s. The engine listens to what changes. */
const DELIVERY_PRESETS: { label: string; text: string }[] = [
  { label: "平静", text: "平稳地念，语速正常，音量适中" },
  { label: "温和", text: "轻声细语，语速稍慢，情绪温和" },
  { label: "兴奋", text: "语速偏快，音调上扬，音量偏大" },
  { label: "低沉", text: "声音低沉，语速偏慢，音量偏小" },
];

/** The dialects audio.cpp's Ming 3.0 TTS declares. `dialect` does nothing on
 *  its own — measured: the value alone leaves the default template in place and
 *  the audio unchanged — so the card always writes it together with
 *  `template_name=dialect`, and clears both when going back. */
const DIALECTS: { label: string; value: string }[] = [
  { label: "川渝", value: "chuanyu dialect" },
  { label: "粤语", value: "cantonese" },
];

export function VoiceCards({
  model,
  options,
  onChange,
  disabled,
  hasReferenceVoice,
}: CardProps) {
  const style = model.supports.style_control === true;
  const speed = speedParam(model);
  const lang = langParam(model);
  const emotion = model.supports.emotion_control === true;
  const dialect = model.supports.dialect_control === true;
  /** Ming 3.0 conditions through exclusive templates (`basic`, `emotion`,
   *  `dialect`, `tts`…), so its emotion and pace controls are template picks
   *  rather than the IndexTTS-style written channel: they get their own cards. */
  const ming = model.family === "ming3_tts";
  /** Ming 3.0 Audio Tiny ships emotion as part of the voice id (`灵信远_高兴`),
   *  so its control is a character + emotion picker rather than a template. */
  const builtinGroups = model.builtin_voice_groups ?? [];
  const builtinPlain = model.builtin_voices ?? [];
  const builtinVoice = builtinGroups.length > 0 || builtinPlain.length > 0;
  if (!style && !speed && !lang && !emotion && !dialect && !ming && !builtinVoice) return null;
  return (
    <div className="space-y-2">
      {(style || emotion || speed || lang) && (
        <Card title="演绎">
          <DeliveryBody
            model={model}
            style={style}
            emotion={emotion}
            speed={speed}
            lang={lang}
            options={options}
            onChange={onChange}
            disabled={disabled}
          />
        </Card>
      )}
      {emotion && (
        <Card title="情绪">
          <EmotionBody options={options} onChange={onChange} disabled={disabled} />
        </Card>
      )}
      {ming && (
        <Card title="情绪">
          <MingEmotionBody options={options} onChange={onChange} disabled={disabled} />
        </Card>
      )}
      {ming && (
        <Card title="基础">
          <MingBasicBody options={options} onChange={onChange} disabled={disabled} />
        </Card>
      )}
      {builtinVoice && (
        <Card title="内置音色">
          <BuiltinVoiceBody
            model={model}
            options={options}
            onChange={onChange}
            disabled={disabled}
            hasReferenceVoice={hasReferenceVoice}
          />
        </Card>
      )}
      {dialect && (
        <Card title="方言">
          <DialectBody
            options={options}
            onChange={onChange}
            disabled={disabled}
            hasReferenceVoice={hasReferenceVoice}
          />
        </Card>
      )}
    </div>
  );
}

/** A titled block that can be folded away, open by default: the point of a
 *  functional card is to be usable without hunting for it. Shared with the
 *  SFX cards (`sfx-cards.tsx`) so the two workbenches look the same. */
export function Card({
  title,
  children,
  extra,
}: {
  title: string;
  children: React.ReactNode;
  extra?: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="border-border bg-field/40 rounded-lg border">
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <h3 className="text-xs font-semibold">{title}</h3>
        {extra}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={open ? `Collapse ${title}` : `Expand ${title}`}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 ml-auto flex items-center gap-1 rounded text-[11px] outline-none focus-visible:ring-2"
        >
          {open ? "收起" : "展开"}
          {open ? (
            <ChevronDownIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <ChevronRightIcon className="size-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
      {open && <div className="space-y-2 px-2.5 pb-2.5">{children}</div>}
    </section>
  );
}

/* ------------------------------------------------------------- 演绎 body */

function DeliveryBody({
  model,
  style,
  emotion,
  speed,
  lang,
  options,
  onChange,
  disabled,
}: {
  model: Model;
  style: boolean;
  /** emotion_control: the family's written-emotion channel (IndexTTS2's
   *  `emotion_text`) is also a way to write the delivery by hand. What a person
   *  types there is often truer than any preset label, so the box exists for
   *  this family too — it just speaks the emotion channel underneath. */
  emotion: boolean;
  speed: ModelParam | undefined;
  lang: ModelParam | undefined;
  options: Record<string, string>;
  onChange: CardProps["onChange"];
  disabled?: boolean;
}) {
  // The line-following switch owns the emotion text while it is on, so the box
  // steps aside rather than showing a value the request will not send.
  const follow = emotion && options.emotion_auto === "true";
  // One box, whatever the family calls its free-text channel.
  const freeKey = style ? "instruct" : emotion ? "emotion_text" : null;
  const text = freeKey ? (options[freeKey] ?? "") : "";
  const preset = style ? DELIVERY_PRESETS.find((p) => p.text === text) : undefined;
  /** The 情绪 card's vector controls own the emotion while they are on: this box
   *  keeps what was written (a line someone typed should not vanish because the
   *  mode changed) but stops sending it, and reads as disabled instead of
   *  looking like an editor that quietly does nothing. */
  const vectorOn = freeKey === "emotion_text" && options.emotion_vector !== undefined;

  /** Write the box. On the emotion channel the flag has to travel with the
   *  text (`emotion_text` alone is not read), and typing here outranks both the
   *  line-following switch and a random pick: this is the line the reader wants
   *  said. Clearing removes the flag as well, so no orphan switch is left on. */
  const write = (value: string) => {
    if (!freeKey) return;
    if (freeKey === "instruct") {
      put(options, onChange, { instruct: value });
      return;
    }
    const filled = value.trim().length > 0;
    put(options, onChange, {
      emotion_text: filled ? value : null,
      use_emotion_text: filled ? "true" : null,
      emotion_auto: null,
      use_random_emotion: null,
    });
  };

  /** Ming 3.0's conditioning templates are exclusive: the `emotion`, `basic`
   *  and `dialect` templates each replace the free-text conditioning, so this
   *  box keeps its text but stops being sent — the same rule the vector mode
   *  follows (write nothing away, grey it out, say why, restore on switch
   *  back). */
  const template = options.template_name;
  const FREE_TEXT_TEMPLATES = new Set(["tts", "multilingual", "freeform", "voice_design"]);
  const templateInert =
    freeKey === "instruct" && template !== undefined && !FREE_TEXT_TEMPLATES.has(template);
  const inertCard =
    template === "emotion" ? "情绪" : template === "basic" ? "基础" : template === "dialect" ? "方言" : null;

  return (
    <>
      {/* Controls first, the free-text box last: the box is what talks to the
          card below it (a 情绪 preset writes into it), so it should sit next to
          that card rather than behind the speed and language rows. */}
      {speed && <SpeedRow model={model} param={speed} options={options} onChange={onChange} disabled={disabled} />}

      {/* OmniVoice reads `instruct` as words from a closed list, not as prose:
          its own picker, one value per group, so nothing typed for another
          family can reach it as an unknown item. */}
      {model.family === "omnivoice" && (
        <OmniInstructPicks options={options} onChange={onChange} disabled={disabled} />
      )}

      {lang && (
        <label className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">语种</span>
          <Select
            value={options[lang.name] || String(lang.default || "auto")}
            disabled={disabled}
            onValueChange={(value) => put(options, onChange, { [lang.name]: value })}
          >
            <SelectTrigger aria-label="语种" className="h-7 w-32 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LANG_LABELS.map(([code, label]) => (
                <SelectItem key={code} value={code} className="text-xs">
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      )}

      {freeKey && follow && (
        <p className="text-muted-foreground/80 text-[11px] leading-snug">
          正在跟随正文：情绪由台词自动判断。关掉情绪卡里的「跟随正文」才能在这里手写。
        </p>
      )}

      {freeKey && !follow && (
        <>
          <Textarea
            value={text}
            disabled={disabled || vectorOn || templateInert}
            rows={2}
            placeholder={
              style
                ? "例如：语速偏慢，声音低沉，像在讲一个秘密"
                : "例如：压着怒火，一字一顿，声音发紧"
            }
            className="field-sizing-fixed resize-none text-sm"
            onChange={(e) => write(e.target.value)}
            aria-label={style ? "演绎指令" : "演绎文字"}
          />
          {vectorOn && (
            <p className="text-warn text-[11px] leading-snug">
              情绪卡正在用八维向量：这段话留在框里，但不会发给模型；切回「文字描述」就重新生效。
            </p>
          )}
          {templateInert && (
            <p className="text-warn text-[11px] leading-snug">
              现在用「{inertCard}」模板：这段话留在框里，但不会发给模型；把那张卡里的选择关掉就恢复。
            </p>
          )}
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label={style ? "演绎预设" : "演绎文字操作"}
          >
            {style &&
              DELIVERY_PRESETS.map((p) => (
                <Button
                  key={p.label}
                  type="button"
                  size="sm"
                  variant={p.text === text ? "secondary" : "outline"}
                  aria-pressed={p.text === text}
                  disabled={disabled}
                  className="h-7 px-2 text-xs"
                  onClick={() => write(p.text)}
                >
                  {p.label}
                </Button>
              ))}
            {text.length > 0 && !vectorOn && !templateInert && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-muted-foreground h-7 px-2 text-xs"
                disabled={disabled}
                onClick={() => write("")}
              >
                清除
              </Button>
            )}
          </div>
          <p className="text-muted-foreground/80 text-[11px] leading-snug">
            {style
              ? preset
                ? "模型把这句话当演绎指令读。写快慢、音量、语气这类变化最有效。"
                : "写具体的变化——快慢、音量、语气——比写感受有用。"
              : vectorOn
                ? "改成八维向量后，情绪由情绪卡里那八条权重决定。"
                : "这段话交给模型的情绪模型理解：写情绪、写说话的状态都行；情绪卡里点选的预设也会写进这里。"}
          </p>
        </>
      )}
    </>
  );
}

/**
 * OmniVoice's 演绎 controls.
 *
 * One row per group the engine knows (gender, age, pitch, accent or dialect,
 * whisper), each a single choice. It writes the same `instruct` key every other
 * family uses, but never a sentence: the loader rejects anything outside its
 * list by name, which is exactly what a "语速偏快" written for BreezeTTS did.
 * Words it would reject — a value left over from another family — are shown as
 * ignored instead of being sent and failing the read.
 */
function OmniInstructPicks({
  options,
  onChange,
  disabled,
}: {
  options: Record<string, string>;
  onChange: CardProps["onChange"];
  disabled?: boolean;
}) {
  const { picks, unknown } = parseOmniInstruct(options.instruct);
  const choose = (group: InstructGroup["key"], value: string) => {
    const next = { ...picks };
    if (next[group] === value) delete next[group];
    else next[group] = value;
    put(options, onChange, { instruct: formatOmniInstruct(next) || null });
  };
  return (
    <div className="space-y-1.5">
      {OMNIVOICE_INSTRUCT_GROUPS.map((group) => (
        <div key={group.key} className="flex items-start gap-2">
          <span className="text-muted-foreground w-7 shrink-0 pt-1 text-[11px]">{group.label}</span>
          <div className="flex flex-wrap gap-1" role="group" aria-label={group.label}>
            {group.options.map((option) => {
              const active = picks[group.key] === option.value;
              return (
                <Button
                  key={option.value}
                  type="button"
                  size="sm"
                  variant={active ? "secondary" : "outline"}
                  aria-pressed={active}
                  disabled={disabled}
                  className="h-6 px-1.5 text-[11px]"
                  onClick={() => choose(group.key, option.value)}
                >
                  {option.label}
                </Button>
              );
            })}
          </div>
        </div>
      ))}
      {unknown.length > 0 && (
        <div className="space-y-0.5">
          <p className="text-warn text-[11px] leading-snug">
            OmniVoice 不认这段指令里的这些词（已经不会发给模型）：
          </p>
          <p className="readout text-warn text-[11px] leading-snug">{unknown.join("、")}</p>
          <p className="text-muted-foreground/80 text-[11px] leading-snug">
            上面点选的才是它认的词。
          </p>
        </div>
      )}
      <p className="text-muted-foreground/80 text-[11px] leading-snug">
        OmniVoice 只认这几类词，每组选一个；口音和方言不能同时用。
      </p>
    </div>
  );
}

/** The language choices audio.cpp offers, with names a person reads. Anything
 *  the family lists that is not here falls back to its own code. */const LANG_LABELS: [string, string][] = [
  ["auto", "自动"],
  ["zh", "中文"],
  ["en", "英语"],
  ["ja", "日语"],
  ["ko", "韩语"],
  ["es", "西班牙语"],
  ["ar", "阿拉伯语"],
  ["de", "德语"],
  ["fr", "法语"],
  ["ru", "俄语"],
  ["pt", "葡萄牙语"],
  ["it", "意大利语"],
];

/**
 * 语速, over whichever parameter the family uses.
 *
 * `speed` and `speaking_rate` are faster when larger; IndexTTS2's
 * `duration_factor` is the opposite (larger = longer = slower), so the control
 * always reads as a speed multiplier and the stored value is converted on the
 * way out.
 */
function SpeedRow({
  param,
  options,
  onChange,
  disabled,
}: {
  model: Model;
  param: ModelParam;
  options: Record<string, string>;
  onChange: CardProps["onChange"];
  disabled?: boolean;
}) {
  const inverted = param.name === "duration_factor";
  const min = Number(param.minimum ?? 0.5);
  const max = Number(param.maximum ?? 2);
  const stored = Number(options[param.name] ?? param.default ?? 1);
  const speed = inverted ? 1 / (stored || 1) : stored;
  const clamp = (n: number) => Math.min(max, Math.max(min, n));

  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-muted-foreground text-xs">语速</span>
        <span className="readout text-xs tabular-nums">
          {speed >= 0.995 && speed <= 1.005 ? "正常" : `${speed.toFixed(2)}×`}
        </span>
      </div>
      <Slider
        min={min}
        max={max}
        step={0.05}
        value={[clamp(speed)]}
        disabled={disabled}
        aria-label="语速"
        onValueChange={([v]) => {
          const next = clamp(v);
          const value = inverted ? 1 / next : next;
          put(options, onChange, {
            // 1× is the model's own default, so an untouched slider stays out
            // of the request entirely.
            [param.name]: Math.abs(value - 1) < 0.005 ? null : value.toFixed(2),
          });
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------- 方言 body */

function DialectBody({
  options,
  onChange,
  disabled,
  hasReferenceVoice,
}: Omit<CardProps, "model">) {
  const current = options.dialect ?? "";
  /** Both keys travel together: `dialect` alone is ignored by the runtime. */
  const write = (value: string | null) =>
    put(options, onChange, { dialect: value, template_name: value ? "dialect" : null });

  return (
    <>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="方言">
        <Button
          type="button"
          size="sm"
          variant={current === "" ? "secondary" : "outline"}
          aria-pressed={current === ""}
          disabled={disabled}
          className="h-7 px-2 text-xs"
          onClick={() => write(null)}
        >
          默认
        </Button>
        {DIALECTS.map((d) => (
          <Button
            key={d.value}
            type="button"
            size="sm"
            variant={current === d.value ? "secondary" : "outline"}
            aria-pressed={current === d.value}
            disabled={disabled}
            className="h-7 px-2 text-xs"
            onClick={() => write(d.value)}
          >
            {d.label}
          </Button>
        ))}
      </div>
      <p className="text-muted-foreground/80 text-[11px] leading-snug">
        这句台词按方言读。只有川渝与粤语两种；「默认」是模型自己的读法。
      </p>
      {hasReferenceVoice && (
        <p className="text-muted-foreground/80 text-[11px] leading-snug">
          现在用了参考音色，它的口音会盖过方言——听感上基本没差别（时长与语气仍会变）。想听方言，先把音色切回「使用模型默认音色」。
        </p>
      )}
    </>
  );
}

/* ------------------------------------------------------------- Ming 3.0 */
/** Ming 3.0's emotion template takes a label; the seven are the checkpoint's
 *  trained set (same set the reference implementation exposes). Writing one
 *  switches `template_name` to `emotion`, and that template replaces the
 *  free-text conditioning — the 演绎 box greys out while it is on. */
const MING_EMOTIONS: { label: string; value: string }[] = [
  { label: "中性", value: "neutral" },
  { label: "高兴", value: "happy" },
  { label: "悲伤", value: "sad" },
  { label: "生气", value: "angry" },
  { label: "害怕", value: "fearful" },
  { label: "厌恶", value: "disgusted" },
  { label: "惊讶", value: "surprised" },
];

function MingEmotionBody({
  options,
  onChange,
  disabled,
}: Omit<CardProps, "model">) {
  const active = options.template_name === "emotion";
  const current = active ? (options.emotion ?? "") : "";
  /** Leaving the template also drops the label, so the request does not carry a
   *  value the engine will ignore on the next template. */
  const write = (value: string | null) =>
    put(options, onChange, {
      emotion: value,
      ...(value ? { template_name: "emotion" } : active ? { template_name: null } : {}),
    });

  return (
    <>
      <div className="grid grid-cols-4 gap-1" role="group" aria-label="情绪标签">
        {MING_EMOTIONS.map((e) => (
          <Button
            key={e.value}
            type="button"
            size="sm"
            variant={current === e.value ? "secondary" : "outline"}
            aria-pressed={current === e.value}
            disabled={disabled}
            className="h-7 px-1 text-xs"
            onClick={() => write(e.value)}
          >
            {e.label}
          </Button>
        ))}
        <Button
          type="button"
          size="sm"
          variant={active ? "outline" : "secondary"}
          aria-pressed={!active}
          disabled={disabled}
          className="h-7 px-1 text-xs"
          onClick={() => write(null)}
        >
          关闭
        </Button>
      </div>
      <p className="text-muted-foreground/80 text-[11px] leading-snug">
        按模型的情绪模板整句演绎；开着的时候，演绎卡里的文字不发送。
      </p>
    </>
  );
}

/** Ming 3.0's `basic` template: three categorical picks, not a waveform
 *  resample. Values are the engine's own enum (it lists them in Chinese). */
const MING_BASIC: { key: string; label: string; choices: string[] }[] = [
  { key: "speed", label: "语速", choices: ["慢速", "中速", "快速"] },
  { key: "pitch", label: "音高", choices: ["低", "中", "高"] },
  { key: "volume", label: "音量", choices: ["低", "中", "高"] },
];

function MingBasicBody({
  options,
  onChange,
  disabled,
}: Omit<CardProps, "model">) {
  const active = options.template_name === "basic";
  return (
    <>
      {MING_BASIC.map((row) => (
        <div key={row.key} className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">{row.label}</span>
          <div className="flex gap-1" role="group" aria-label={row.label}>
            {row.choices.map((choice) => {
              const chosen = active && options[row.key] === choice;
              return (
                <Button
                  key={choice}
                  type="button"
                  size="sm"
                  variant={chosen ? "secondary" : "outline"}
                  aria-pressed={chosen}
                  disabled={disabled}
                  className="h-7 px-2 text-xs"
                  onClick={() =>
                    put(options, onChange, { [row.key]: choice, template_name: "basic" })
                  }
                >
                  {choice}
                </Button>
              );
            })}
          </div>
        </div>
      ))}
      <div className="flex items-center justify-end">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-muted-foreground h-7 px-2 text-xs"
          disabled={disabled || !active}
          onClick={() =>
            put(options, onChange, {
              speed: null,
              pitch: null,
              volume: null,
              template_name: null,
            })
          }
        >
          <RotateCcwIcon className="size-3" aria-hidden="true" />
          默认
        </Button>
      </div>
      <p className="text-muted-foreground/80 text-[11px] leading-snug">
        三档是模型自己的分类，不是波形变速；开着的时候，演绎卡里的文字不发送。
      </p>
    </>
  );
}

/* ------------------------------------------------------------- 内置音色 */

/** A sentinel for the "no built-in voice" choice: Radix Select refuses an
 *  empty-string item value, and clearing has to be one of its options. */
const BUILTIN_DEFAULT = "\u0000default";

/**
 * Ming 3.0 Audio Tiny's voice picker.
 *
 * This family has no emotion request option: emotion *is* the voice id
 * (`灵信远_高兴`), measured to change the render (中性 2.0 s, 高兴 2.1 s,
 * 悲伤 2.4 s at a fixed seed). So the card offers character + emotion and
 * writes `voice_id`, which the engine reads from the request options map.
 * A voice picked in the composer's 音色 slot wins over this (the engine
 * ignores `voice_id` when a reference clip is supplied), so the card greys
 * out instead of pretending.
 */
function BuiltinVoiceBody({
  model,
  options,
  onChange,
  disabled,
  hasReferenceVoice,
}: Omit<CardProps, "hasReferenceVoice"> & { hasReferenceVoice?: boolean }) {
  const groups = model.builtin_voice_groups ?? [];
  const plain = model.builtin_voices ?? [];
  const current = options.voice_id ?? "";
  const inert = Boolean(hasReferenceVoice);

  const byBase = new Map(groups.map((g) => [g.base, g]));
  let base = current;
  if (current && !plain.includes(current)) {
    const hit = groups.find((g) => g.emotions.some((e) => `${g.base}_${e}` === current));
    if (hit) base = hit.base;
  }
  const group = byBase.get(base);

  const chooseBase = (next: string) => {
    if (next === BUILTIN_DEFAULT) {
      put(options, onChange, { voice_id: null });
      return;
    }
    const hit = byBase.get(next);
    if (!hit) {
      put(options, onChange, { voice_id: next });
      return;
    }
    // Switching character starts from its neutral rendition when it has one,
    // so the emotion chip row always shows a real, selected value.
    const start = hit.emotions.includes("中性") ? "中性" : hit.emotions[0];
    put(options, onChange, { voice_id: `${next}_${start}` });
  };

  return (
    <>
      <label className="flex items-center justify-between gap-2 text-xs">
        <span className="text-muted-foreground">角色</span>
        <Select
          value={base || BUILTIN_DEFAULT}
          disabled={disabled || inert}
          onValueChange={chooseBase}
        >
          <SelectTrigger aria-label="内置音色角色" className="h-7 w-44 text-xs">
            <SelectValue placeholder="默认音色" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={BUILTIN_DEFAULT} className="text-xs">
              默认音色
            </SelectItem>
            {groups.map((g) => (
              <SelectItem key={`g:${g.base}`} value={g.base} className="text-xs">
                {g.base}
              </SelectItem>
            ))}
            {plain.map((v) => (
              <SelectItem key={`p:${v}`} value={v} className="text-xs">
                {v}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>

      {group && (
        <div className="flex flex-wrap gap-1" role="group" aria-label="内置音色情绪">
          {group.emotions.map((e) => {
            const value = `${group.base}_${e}`;
            return (
              <Button
                key={e}
                type="button"
                size="sm"
                variant={current === value ? "secondary" : "outline"}
                aria-pressed={current === value}
                disabled={disabled || inert}
                className="h-7 px-2 text-xs"
                onClick={() => put(options, onChange, { voice_id: value })}
              >
                {e}
              </Button>
            );
          })}
        </div>
      )}

      {inert && (
        <p className="text-warn text-[11px] leading-snug">
          音色栏已经选了音色：模型以那里为准，这里不生效。把音色切回「使用模型默认音色」才会用这里的内置音色。
        </p>
      )}
      <p className="text-muted-foreground/80 text-[11px] leading-snug">
        这个模型把情绪做在音色里（例如「灵信远_高兴」），所以选角色和情绪就是选音色。
      </p>
    </>
  );
}

/* ------------------------------------------------------------- 情绪 body */
function EmotionBody({
  options,
  onChange,
  disabled,
}: Omit<CardProps, "model">) {
  const auto = options.emotion_auto === "true";
  const text = options.emotion_text ?? "";
  const random = options.use_random_emotion === "true";
  const strength = clamp01(Number(options.emotion_alpha ?? "1"));
  /** Presence of the key *is* the mode: the vector is one more thing the
   *  request carries, and the raw-knob list must not offer a second editor for
   *  it (see CARD_PARAMS). */
  const vectorMode = options.emotion_vector !== undefined;
  const vector = parseVector(options.emotion_vector);
  const shown = vector.length === 8 ? vector : DEFAULT_VECTOR.map(() => 0);
  const on = vectorMode || auto || random || text.length > 0;

  /** Writing the vector clears the text-side *switches* — the engine reads the
   *  vector and a written emotion as two answers to one question — but the
   *  written text itself stays stored: it is the reader's own line, and
   *  switching the mode must not throw it away (the request drops it while the
   *  vector is on, see `wireRequestOptions`). */
  const writeVector = (values: number[]) =>
    put(options, onChange, {
      emotion_vector: formatVector(values),
      use_emotion_text: null,
      emotion_auto: null,
      use_random_emotion: null,
    });

  return (
    <>
      <div className="flex items-center gap-1" role="group" aria-label="情绪输入方式">
        <Button
          type="button"
          size="sm"
          variant={vectorMode ? "outline" : "secondary"}
          aria-pressed={!vectorMode}
          disabled={disabled}
          className="h-7 px-2 text-xs"
          onClick={() =>
            put(options, onChange, {
              emotion_vector: null,
              // The text was kept while the vector was on; re-arm the flag the
              // engine needs in order to read it again.
              ...(options.emotion_text ? { use_emotion_text: "true" } : {}),
            })
          }
        >
          文字描述
        </Button>
        <Button
          type="button"
          size="sm"
          variant={vectorMode ? "secondary" : "outline"}
          aria-pressed={vectorMode}
          disabled={disabled}
          className="h-7 px-2 text-xs"
          onClick={() => writeVector(DEFAULT_VECTOR)}
        >
          八维向量
        </Button>
      </div>

      {!vectorMode && (
        <>
          <label className="flex items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              跟随正文 <span className="text-muted-foreground/70">（由模型按台词判断情绪）</span>
            </span>
            <Switch
              checked={auto}
              disabled={disabled}
              aria-label="跟随正文情绪"
              onCheckedChange={(next) =>
                next
                  ? put(options, onChange, {
                      emotion_auto: "true",
                      emotion_text: null,
                      use_random_emotion: null,
                    })
                  : put(options, onChange, { emotion_auto: null })
              }
            />
          </label>

          <div className="grid grid-cols-4 gap-1" role="group" aria-label="情绪预设">
            {EMOTIONS.map((e) => (
              <Button
                key={e.label}
                type="button"
                size="sm"
                variant={e.text === text && !auto && !random ? "secondary" : "outline"}
                aria-pressed={e.text === text && !auto && !random}
                disabled={disabled || auto}
                className="h-7 px-1 text-xs"
                onClick={() =>
                  put(options, onChange, {
                    emotion_text: e.text,
                    use_emotion_text: "true",
                    emotion_auto: null,
                    use_random_emotion: null,
                  })
                }
              >
                {e.label}
              </Button>
            ))}
          </div>
        </>
      )}

      {vectorMode && (
        <>
          <div className="grid grid-cols-4 gap-1" role="group" aria-label="情绪预设向量">
            {EMOTION_VECTORS.map((e) => {
              const value = formatVector(e.vector);
              return (
                <Button
                  key={e.label}
                  type="button"
                  size="sm"
                  variant={value === options.emotion_vector ? "secondary" : "outline"}
                  aria-pressed={value === options.emotion_vector}
                  disabled={disabled}
                  className="h-7 px-1 text-xs"
                  onClick={() => writeVector(e.vector)}
                >
                  {e.label}
                </Button>
              );
            })}
          </div>

          <div className="space-y-1.5" role="group" aria-label="情绪权重">
            {EMOTION_DIMS.map((dim, i) => (
              <div key={dim.key} className="flex items-center gap-2">
                <span className="text-muted-foreground w-8 shrink-0 text-xs">{dim.label}</span>
                <Slider
                  min={0}
                  max={1}
                  step={0.05}
                  value={[shown[i] ?? 0]}
                  disabled={disabled}
                  aria-label={`${dim.label}权重`}
                  onValueChange={([v]) => {
                    const next = [...shown];
                    next[i] = clamp01(v);
                    writeVector(next);
                  }}
                />
                <span className="readout w-9 text-right text-xs tabular-nums">
                  {Math.round((shown[i] ?? 0) * 100)}%
                </span>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="space-y-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-muted-foreground text-xs">强度</span>
          <span className="readout text-xs tabular-nums">
            {strength === 0 ? "关" : `${Math.round(strength * 100)}%`}
          </span>
        </div>
        <Slider
          min={0}
          max={1}
          step={0.05}
          value={[strength]}
          disabled={disabled || !on}
          aria-label="情绪强度"
          onValueChange={([v]) =>
            put(options, onChange, {
              emotion_alpha: v >= 1 ? null : String(clamp01(v)),
            })
          }
        />
      </div>

      {!vectorMode && (
        <div className="flex items-center gap-2">
          <label className="flex flex-1 items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">随机情绪</span>
            <Switch
              checked={random}
              disabled={disabled || auto}
              aria-label="随机情绪"
              onCheckedChange={(next) =>
                next
                  ? put(options, onChange, {
                      use_random_emotion: "true",
                      use_emotion_text: null,
                      emotion_text: null,
                      emotion_auto: null,
                    })
                  : put(options, onChange, { use_random_emotion: null })
              }
            />
          </label>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-muted-foreground h-7 px-2 text-xs"
            disabled={disabled || !on}
            onClick={() =>
              put(options, onChange, {
                emotion_text: null,
                use_emotion_text: null,
                use_random_emotion: null,
                emotion_auto: null,
                emotion_alpha: null,
              })
            }
          >
            <RotateCcwIcon className="size-3" aria-hidden="true" />
            重置
          </Button>
        </div>
      )}

      {vectorMode && (
        <div className="flex items-center justify-end">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-muted-foreground h-7 px-2 text-xs"
            disabled={disabled}
            onClick={() => writeVector(Array(8).fill(0))}
          >
            <RotateCcwIcon className="size-3" aria-hidden="true" />
            重置
          </Button>
        </div>
      )}

      <p className="text-muted-foreground/80 text-[11px] leading-snug">
        {vectorMode
          ? "八条权重一起决定这一句的语气（可以叠加）；强度 0 等于不加。"
          : "情绪叠在参考片段自带的语气上；强度 0 等于不加。"}
      </p>
    </>
  );
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.min(1, Math.max(0, n));
}

export { EMOTIONS, DELIVERY_PRESETS };
