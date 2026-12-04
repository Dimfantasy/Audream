/**
 * 外观 — the theme, as a page instead of a dialog off the sidebar.
 *
 * The shape is borrowed from the one settings page everybody has already used
 * (Chrome's Appearance): a segmented choice for light/dark/system at the top,
 * the colours as a row of swatches rather than a dropdown, and a live preview
 * underneath so the choice is answerable without leaving the page. What it is
 * not is a copy of Chrome's content: there is no font size or toolbar switch
 * here, because Audream has neither.
 *
 * Everything on this page applies as it is picked — the app is the preview.
 * The card under 配色 is a miniature of that app, drawn from the same tokens,
 * so what it shows is what you get rather than a picture of it.
 */

import { useTheme } from "next-themes";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { SettingRow, SettingsGroup, useMarkSaved } from "@/components/settings-layout";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { CheckIcon, ImagePlus, MonitorIcon, MoonIcon, SunIcon } from "@/lib/icons";
import { useUiPrefs, WALLPAPER_DEFAULTS, type Accent, type Palette } from "@/lib/ui-prefs";
import { useWallpaper, type WallpaperError } from "@/lib/wallpaper";

type Background = ReturnType<typeof useUiPrefs.getState>["background"];

/** The three looks, in the order they read: the OS decides, then the two
 *  fixed ends. `system` is not a palette — it is a rule for picking one. */
const MODES: { id: "system" | "light" | "dark"; label: string; Icon: typeof SunIcon }[] = [
  { id: "system", label: "跟随系统", Icon: MonitorIcon },
  { id: "light", label: "浅色", Icon: SunIcon },
  { id: "dark", label: "深色", Icon: MoonIcon },
];

/**
 * The colour themes: hue, chroma, and (for 青岸 and 宣纸) a lighter ground
 * because their character is a near-white page with one strong accent, not a
 * tinted one. The swatch is drawn from the same numbers the stylesheet uses,
 * so it shows what the mode on screen would look like.
 *
 * `默认` is the warm paper / dusk the app has always shipped and needs no
 * block of its own; `custom` is the same recipe with the hue coming from the
 * slider.
 */
const PALETTES: { id: Palette; label: string; h: number; s: number; lightL?: number }[] = [
  // 默认 has no hue: white by day, black by night. `look` special-cases it.
  { id: "default", label: "默认", h: 0, s: 0 },
  { id: "warm", label: "暖灰", h: 36, s: 5, lightL: 90 },
  { id: "sea", label: "海绿", h: 158, s: 34 },
  { id: "green", label: "浅绿", h: 142, s: 30 },
  { id: "coast", label: "青岸", h: 178, s: 24, lightL: 95 },
  { id: "xuan", label: "宣纸", h: 38, s: 20, lightL: 92 },
  { id: "cyan", label: "淡青", h: 186, s: 45 },
  { id: "orange", label: "香橙", h: 28, s: 45 },
  { id: "rose", label: "玫瑰", h: 342, s: 40 },
  { id: "custom", label: "自定义", h: 285, s: 55 },
];

/** The ground and the card a swatch is split between, for a mode. The dark
 *  pair is brighter than the real dark surfaces (9–12% lightness) on purpose:
 *  ten swatches at that range would be ten near-black circles. */
function look(
  p: { id?: Palette; h: number; s: number; lightL?: number },
  dark: boolean,
): { ground: string; card: string; ink: string } {
  if (p.id === "default") {
    return dark
      ? { ground: "#000000", card: "#121212", ink: "#f1ece0" }
      : { ground: "#ffffff", card: "#f4f4f4", ink: "#14130f" };
  }
  const l = p.lightL ?? 91;
  return dark
    ? {
        ground: `hsl(${p.h} ${Math.round(p.s * 0.9)}% 15%)`,
        card: `hsl(${p.h} ${Math.round(p.s * 0.75)}% 22%)`,
        ink: "#f1ece0",
      }
    : {
        ground: `hsl(${p.h} ${p.s}% ${l}%)`,
        card: `hsl(${p.h} ${Math.round(p.s * 1.4)}% ${l + 4}%)`,
        ink: "#14130f",
      };
}

const BACKGROUNDS: { id: Background; label: string }[] = [
  { id: "smoke", label: "烟雾" },
  { id: "liquid", label: "流体" },
  { id: "gradient", label: "渐变" },
  { id: "pixel", label: "像素" },
  { id: "image", label: "图片" },
  { id: "none", label: "无" },
];

/** A swatch of one ambient background, in CSS only — the real field is a
 *  WebGL canvas behind the panels and cannot be sampled cheaply. The picture
 *  is the exception: its swatch is the picture itself. */
function swatch(id: Background, picture: string | null): CSSProperties {
  if (id === "none") return { background: "var(--ambient-ground)" };
  if (id === "image") {
    if (picture) {
      return {
        backgroundImage: `url("${picture}")`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      };
    }
    // No picture yet: a hatched sample says "an image goes here", which a
    // flat grey tile would not.
    return {
      backgroundColor: "var(--muted)",
      backgroundImage:
        "linear-gradient(135deg, color-mix(in oklab, var(--muted-foreground) 22%, transparent) 25%, transparent 25% 50%, color-mix(in oklab, var(--muted-foreground) 22%, transparent) 50% 75%, transparent 75%)",
      backgroundSize: "10px 10px",
    };
  }
  const c = (n: number) => `var(--ambient-${id}-${n})`;
  if (id === "pixel") {
    return {
      backgroundColor: "var(--ambient-ground)",
      backgroundImage: `conic-gradient(${c(1)} 25%, transparent 0 50%, ${c(2)} 0 75%, transparent 0)`,
      backgroundSize: "10px 10px",
    };
  }
  if (id === "gradient") {
    // The field itself is a wash of the accent coming up from the bottom-left
    // corner — there is only one tone for it, so the ground is the second.
    return {
      background: `radial-gradient(120% 100% at 0% 100%, color-mix(in oklab, ${c(1)} 65%, transparent), transparent 62%), var(--ambient-ground)`,
    };
  }
  if (id === "liquid") {
    return {
      background: `radial-gradient(circle at 30% 35%, ${c(1)} 0 22%, transparent 45%), radial-gradient(circle at 72% 65%, ${c(2)} 0 20%, transparent 48%), ${c(3)}`,
    };
  }
  return {
    background: `radial-gradient(ellipse at 25% 70%, ${c(1)}, transparent 60%), radial-gradient(ellipse at 75% 30%, ${c(2)}, transparent 55%), var(--ambient-ground)`,
  };
}

/** A setting with a handful of exclusive positions, drawn as pills rather than
 *  radios: the fact that these are one setting with three answers is the whole
 *  point, and a segmented control says that before you read the labels. */
function Segmented<T extends string>({
  label,
  value,
  options,
  onPick,
}: {
  /** Names the group for a screen reader; the row's own label is beside it. */
  label: string;
  value: string;
  options: { id: T; label: string; Icon?: typeof SunIcon }[];
  onPick: (id: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="bg-muted inline-flex gap-0.5 rounded-full p-0.5"
    >
      {options.map(({ id, label: text, Icon }) => {
        const on = value === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onPick(id)}
            className={cn(
              "focus-visible:ring-ring/50 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm transition-colors outline-none focus-visible:ring-3",
              on ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {Icon && <Icon className="size-4" aria-hidden="true" />}
            {text}
          </button>
        );
      })}
    </div>
  );
}

const ACCENTS: { id: Accent; label: string }[] = [
  { id: "mono", label: "黑白" },
  { id: "theme", label: "跟随配色" },
  { id: "custom", label: "自定义" },
];

/** The same three things the accent actually colours, at the size they are in
 *  the app: a line of text, a solid button, and a waveform with its played
 *  half in ink and the rest washed out. Drawn with the live tokens, so it
 *  changes as the handle moves rather than after the setting is saved. */
function AccentPreview() {
  const heights = [10, 16, 22, 13, 26, 18, 9, 20, 14, 24, 11, 17, 22, 12, 19, 15];
  return (
    <div
      className="border-border bg-card flex flex-wrap items-center gap-4 rounded-lg border px-3 py-2.5"
      aria-hidden="true"
    >
      <span className="text-sm font-medium" style={{ color: "var(--accent-ink)" }}>
        文字
      </span>
      <span
        className="rounded-full px-2.5 py-1 text-xs font-medium"
        style={{ background: "var(--accent-strong)", color: "var(--accent-on)" }}
      >
        播放
      </span>
      <span className="flex h-7 min-w-28 flex-1 items-center gap-[3px]">
        {heights.map((h, i) => (
          <span
            key={i}
            className="w-[3px] rounded-full"
            style={{
              height: `${h}px`,
              // Eight bars played, eight to come: the same split a waveform has.
              background: i < 8 ? "var(--accent-ink)" : "var(--accent-soft)",
            }}
          />
        ))}
      </span>
    </div>
  );
}

/** One hue, one chroma, and the two questions that make the accent: is it
 *  ink (黑白), the palette's own colour (跟随配色), or something picked here. */
function AccentPicker({
  accent,
  hue,
  chroma,
  dark,
  onPick,
  onTune,
}: {
  accent: Accent;
  hue: number;
  chroma: number;
  dark: boolean;
  onPick: (a: Accent) => void;
  onTune: (patch: { accentHue?: number; accentChroma?: number }) => void;
}) {
  return (
    <div className="space-y-2.5">
      <Segmented label="强调色" value={accent} options={ACCENTS} onPick={onPick} />
      {accent === "custom" && (
        <div className="space-y-2 pt-0.5">
          <ToneSlider
            label="色相"
            ariaLabel="强调色的色相"
            value={hue}
            min={0}
            max={360}
            suffix="°"
            track={hueTrack(chroma, dark)}
            onChange={(v) => onTune({ accentHue: v })}
          />
          <ToneSlider
            label="浓淡"
            ariaLabel="强调色的浓淡"
            value={chroma}
            min={10}
            max={95}
            suffix="%"
            track={chromaTrack(hue, dark)}
            onChange={(v) => onTune({ accentChroma: v })}
          />
        </div>
      )}
      <AccentPreview />
    </div>
  );
}

/** One theme, half ground and half card — the same split Chrome's own theme
 *  circles use, so a swatch reads as "a surface with something on it" rather
 *  than as a flat paint chip. Drawn for the mode that is on screen. */
function PaletteDot({
  p,
  selected,
  disabled,
  dark,
}: {
  p: (typeof PALETTES)[number];
  selected: boolean;
  disabled: boolean;
  dark: boolean;
}) {
  const l = look(p, dark);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative block size-9 rounded-full ring-1 ring-black/10 transition-shadow",
        selected && !disabled && "ring-2 ring-foreground/70 ring-offset-2 ring-offset-background",
      )}
      style={{ background: `linear-gradient(135deg, ${l.ground} 0 68%, ${l.card} 68% 92%, ${l.ink} 92% 100%)` }}
    >
      {selected && !disabled && (
        <CheckIcon
          className="absolute inset-0 m-auto size-4"
          style={{ color: l.ink }}
          aria-hidden="true"
        />
      )}
    </span>
  );
}

function PalettePicker({
  palette,
  disabled,
  dark,
  customHue,
  onPick,
}: {
  palette: Palette;
  disabled: boolean;
  dark: boolean;
  /** The live hue, so the 自定义 swatch is the colour you picked rather than
   *  the one it shipped with. */
  customHue: number;
  onPick: (p: Palette) => void;
}) {
  return (
    <div role="radiogroup" aria-label="配色" className="flex flex-wrap items-start gap-x-5 gap-y-3">
      {PALETTES.map((p) => {
        const shown = p.id === "custom" ? { ...p, h: customHue } : p;
        return (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={palette === p.id}
            aria-label={p.label}
            disabled={disabled}
            onClick={() => onPick(p.id)}
            className="focus-visible:ring-ring/50 group flex flex-col items-center gap-1.5 rounded-lg p-1 outline-none focus-visible:ring-3 disabled:cursor-not-allowed"
          >
            <PaletteDot p={shown} selected={palette === p.id} disabled={disabled} dark={dark} />
            <span
              className={cn(
                "text-xs",
                palette === p.id && !disabled
                  ? "text-foreground font-medium"
                  : "text-muted-foreground",
              )}
            >
              {p.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** One hue, whole degrees, or one chroma, whole percents. A slider rather than
 *  a colour wheel: the same choice with a handle you can drag and no invisible
 *  corners. */
function ToneSlider({
  label,
  ariaLabel,
  value,
  min,
  max,
  suffix,
  track,
  onChange,
}: {
  /** Three or four characters, so the two sliders line up. */
  label: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  suffix: string;
  /** The gradient under the handle, showing what the numbers mean. */
  track: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <span className="text-muted-foreground w-8 shrink-0 text-xs">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        aria-label={ariaLabel}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-2 w-56 cursor-pointer appearance-none rounded-full outline-none"
        style={{ background: track }}
      />
      <span className="readout text-muted-foreground w-9 text-xs tabular-nums">
        {value}
        {suffix}
      </span>
    </div>
  );
}

/** Nine hues across the spectrum, at the lightness the accent would be painted
 *  in this mode — so dragging the handle shows the colour you are buying. */
function hueTrack(chroma: number, dark: boolean): string {
  const stops = [0, 45, 90, 135, 180, 225, 270, 315, 360]
    .map((h) => `hsl(${h} ${chroma}% ${dark ? 64 : 40}%)`)
    .join(", ");
  return `linear-gradient(90deg, ${stops})`;
}

/** The same hue from near-grey to as strong as the slider goes. */
function chromaTrack(hue: number, dark: boolean): string {
  const l = dark ? 64 : 40;
  return `linear-gradient(90deg, hsl(${hue} 8% ${l}%), hsl(${hue} 95% ${l}%))`;
}

/**
 * The miniature: a sidebar, a panel and a row of bars, on the ambient ground
 * you picked. Drawn with the app's own tokens, so it changes the moment the
 * choice does — this is a preview of the tokens, not a screenshot.
 */
function LookPreview() {
  return (
    <div className="border-border overflow-hidden rounded-lg border" aria-hidden="true">
      {/* The page ground, not the ambient field: what this card answers is
          "which paper is the app printed on", and the field behind it is the
          next section's question. */}
      <div className="bg-background flex h-36 gap-2 p-2">
        <div className="bg-sidebar ring-sidebar-border/70 w-1/5 rounded-md ring-1" />
        <div className="bg-card ring-border flex flex-1 flex-col gap-2 rounded-md p-2.5 ring-1">
          <div className="bg-foreground/70 h-1.5 w-1/3 rounded-full" />
          <div className="bg-muted-foreground/35 h-1 w-1/2 rounded-full" />
          <div className="mt-auto flex h-8 items-end gap-1">
            {[10, 18, 26, 14, 30, 22, 12, 24, 16, 28, 9, 20].map((h, i) => (
              <span
                key={i}
                // The accent, not --signal: this is the waveform the accent
                // setting colours, and with 黑白 chosen it must go black.
                className="w-1.5 rounded-full bg-(--accent-ink)/70"
                style={{ height: `${h}px` }}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** What went wrong with a picture, in words. The runtime language layer
 *  translates these by their text like any other string on screen. */
const WALLPAPER_ERRORS: Record<WallpaperError, string> = {
  unsupported: "这个文件不是图片，换一张 PNG、JPG 或 WebP。",
  "too-large": "图片超过 40 MB，换一张小一点的。",
  unreadable: "读不出这张图片，可能已经损坏。",
  failed: "没能存下这张图片，再试一次。",
};

/**
 * 图片 background: pick a picture, then tune how much of it the app lets
 * through. The picture itself lives in IndexedDB (see `lib/wallpaper.ts`);
 * these are the knobs around it, in `ui-prefs`.
 *
 * A drop target as well as a picker: dragging a picture onto the row is the
 * gesture a desktop user already has, and the settings page is a window.
 */
function WallpaperControls() {
  const wallpaper = useWallpaper((s) => s.wallpaper);
  const url = useWallpaper((s) => s.url);
  const status = useWallpaper((s) => s.status);
  const error = useWallpaper((s) => s.error);
  const load = useWallpaper((s) => s.load);
  const choose = useWallpaper((s) => s.choose);
  const clear = useWallpaper((s) => s.clear);

  const fit = useUiPrefs((s) => s.wallpaperFit);
  const dim = useUiPrefs((s) => s.wallpaperDim);
  const blur = useUiPrefs((s) => s.wallpaperBlur);
  const panel = useUiPrefs((s) => s.wallpaperPanel);
  const set = useUiPrefs((s) => s.set);
  const markSaved = useMarkSaved();

  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    await choose(file);
    // A rejected file keeps its message on screen; only a stored picture
    // counts as a saved change.
    if (!useWallpaper.getState().error) markSaved("wallpaper");
  };

  const tune = (patch: {
    wallpaperFit?: "cover" | "contain";
    wallpaperDim?: number;
    wallpaperBlur?: number;
    wallpaperPanel?: number;
  }) => {
    set(patch);
    markSaved("wallpaper");
  };

  const open = () => input.current?.click();

  return (
    <div
      className={cn(
        "space-y-3 rounded-lg transition-shadow",
        dragging && "ring-ring ring-2 ring-offset-2 ring-offset-background",
      )}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        void pick(event.dataTransfer.files?.[0]);
      }}
    >
      <input
        ref={input}
        type="file"
        accept="image/*"
        aria-hidden="true"
        tabIndex={-1}
        className="sr-only"
        onChange={(event) => {
          void pick(event.target.files?.[0]);
          // Let the same file be picked again after 移除.
          event.target.value = "";
        }}
      />

      {url && wallpaper ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="border-border bg-muted block h-16 w-28 shrink-0 overflow-hidden rounded-md border">
            <img src={url} alt="" className="size-full object-cover" />
          </span>
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className="block truncate text-sm font-medium">{wallpaper.name}</span>
            <span className="readout text-muted-foreground block text-xs">
              {wallpaper.width} × {wallpaper.height}
            </span>
          </span>
          <span className="flex shrink-0 gap-2">
            <Button variant="outline" size="sm" onClick={open}>
              更换图片
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void clear()}>
              移除
            </Button>
          </span>
        </div>
      ) : (
        <button
          type="button"
          onClick={open}
          className="border-border-strong/50 bg-muted/40 hover:bg-muted flex w-full items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-7 text-sm transition-colors"
        >
          <ImagePlus className="size-4" aria-hidden="true" />
          {status === "loading" ? "正在读取…" : "选择一张图片，或把图片拖到这里"}
        </button>
      )}

      {error && (
        <p className="text-danger text-xs" role="alert">
          {WALLPAPER_ERRORS[error]}
        </p>
      )}

      <p className="text-muted-foreground text-xs">PNG、JPG 或 WebP，最大 40 MB。图片只保存在这台机器上。</p>

      <div className="space-y-2 pt-0.5">
        <ToneSlider
          label="压暗"
          ariaLabel="图片的压暗程度"
          value={dim}
          min={0}
          max={70}
          suffix="%"
          track="linear-gradient(90deg, rgb(0 0 0 / 0), rgb(0 0 0 / 0.7))"
          onChange={(v) => tune({ wallpaperDim: v })}
        />
        <ToneSlider
          label="模糊"
          ariaLabel="图片的模糊程度"
          value={blur}
          min={0}
          max={40}
          suffix="px"
          track="linear-gradient(90deg, rgb(0 0 0 / 0.04), rgb(0 0 0 / 0.3))"
          onChange={(v) => tune({ wallpaperBlur: v })}
        />
        <ToneSlider
          label="面板"
          ariaLabel="面板的不透明度"
          value={panel}
          min={40}
          max={100}
          suffix="%"
          track="linear-gradient(90deg, transparent, var(--border-strong))"
          onChange={(v) => tune({ wallpaperPanel: v })}
        />
        <div className="flex items-center gap-3">
          <span className="text-muted-foreground w-8 shrink-0 text-xs">铺法</span>
          <Segmented
            label="图片铺法"
            value={fit}
            options={[
              { id: "cover", label: "填满" },
              { id: "contain", label: "完整" },
            ]}
            onPick={(id) => tune({ wallpaperFit: id })}
          />
        </div>
      </div>
    </div>
  );
}

export function AppearancePage() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  const palette = useUiPrefs((s) => s.palette);
  const customHue = useUiPrefs((s) => s.customHue);
  const background = useUiPrefs((s) => s.background);
  const reactive = useUiPrefs((s) => s.backgroundReactive);
  const wallpaperFit = useUiPrefs((s) => s.wallpaperFit);
  const wallpaperDim = useUiPrefs((s) => s.wallpaperDim);
  const wallpaperBlur = useUiPrefs((s) => s.wallpaperBlur);
  const wallpaperPanel = useUiPrefs((s) => s.wallpaperPanel);
  const wallpaperUrl = useWallpaper((s) => s.url);
  const accent = useUiPrefs((s) => s.accent);
  const accentHue = useUiPrefs((s) => s.accentHue);
  const accentChroma = useUiPrefs((s) => s.accentChroma);
  const set = useUiPrefs((s) => s.set);
  const markSaved = useMarkSaved();

  const pickMode = (id: "system" | "light" | "dark") => {
    setTheme(id);
    markSaved("theme-mode");
  };
  const pickPalette = (id: Palette) => {
    set({ palette: id });
    markSaved("theme-palette");
  };
  const pickAccent = (id: Accent) => {
    set({ accent: id });
    markSaved("accent-colour");
  };
  const tuneAccent = (patch: { accentHue?: number; accentChroma?: number }) => {
    set(patch);
    markSaved("accent-colour");
  };
  const pickBackground = (id: Background) => {
    set({ background: id });
    markSaved("background");
  };

  return (
    <>
      <SettingsGroup id="look">
        <SettingRow
          id="theme-mode"
          stack
          modified={(theme ?? "system") !== "light"}
          onReset={() => pickMode("light")}
          control={
            <Segmented label="整页外观" value={theme ?? "light"} options={MODES} onPick={pickMode} />
          }
        />
        {/* 配色 sits *under* 整体外观, not beside it: it is a second question
            about the same answer — "which colours" — and a sibling row made it
            look like an independent switch. Every theme now has a dark set as
            well as a light one, so the choices stay available in either mode;
            the swatches show the version of the mode you are in. */}
        <div className="border-border/60 ml-5 border-l pl-2">
          <SettingRow
            id="theme-palette"
            stack
            modified={palette !== "default"}
            onReset={() => pickPalette("default")}
            control={
              <>
                <PalettePicker
                  palette={palette}
                  disabled={false}
                  dark={dark}
                  customHue={customHue}
                  onPick={pickPalette}
                />
                {palette === "custom" && (
                  <div className="mt-3">
                    <ToneSlider
                      label="色相"
                      ariaLabel="自定义配色的色相"
                      value={customHue}
                      min={0}
                      max={360}
                      suffix="°"
                      track={hueTrack(60, dark)}
                      onChange={(v) => {
                        set({ customHue: v });
                        markSaved("theme-palette");
                      }}
                    />
                  </div>
                )}
              </>
            }
          >
            <LookPreview />
          </SettingRow>
        </div>
      </SettingsGroup>

      {/* 强调色: a card of its own, not a third row under 配色. The palette
          answers "which paper is this" and is tuned for surfaces; the ink on
          top of it wants a different colour, and the two had been welded
          together — every theme's accent came with its palette, so a waveform
          was green because the page was. Now the page can be any colour and
          the ink still be black. */}
      <SettingsGroup id="accent">
        <SettingRow
          id="accent-colour"
          stack
          modified={accent !== "mono"}
          onReset={() => pickAccent("mono")}
          control={
            <AccentPicker
              accent={accent}
              hue={accentHue}
              chroma={accentChroma}
              dark={dark}
              onPick={pickAccent}
              onTune={tuneAccent}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup id="ambient">
        <SettingRow
          id="background"
          stack
          modified={background !== "pixel"}
          onReset={() => pickBackground("pixel")}
          control={
            <div role="radiogroup" aria-label="背景" className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {BACKGROUNDS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  role="radio"
                  aria-checked={background === b.id}
                  onClick={() => pickBackground(b.id)}
                  className={cn(
                    "focus-visible:ring-ring/50 flex flex-col gap-1.5 rounded-lg border p-1.5 text-left text-xs transition-colors outline-none focus-visible:ring-3",
                    background === b.id
                      ? "border-primary bg-accent"
                      : "border-border hover:bg-accent/60",
                  )}
                >
                  <span className="block h-12 rounded-md border" style={swatch(b.id, wallpaperUrl)} aria-hidden="true" />
                  <span className="flex items-center justify-between px-0.5 font-medium">
                    {b.label}
                    {background === b.id && <CheckIcon className="text-primary size-3.5" aria-hidden="true" />}
                  </span>
                </button>
              ))}
            </div>
          }
        />
        {/* The picture's own knobs, only while it is the background: fitting
            and dimming a photo has no meaning for a field that draws itself. */}
        {background === "image" && (
          <SettingRow
            id="wallpaper"
            stack
            modified={
              wallpaperFit !== WALLPAPER_DEFAULTS.fit ||
              wallpaperDim !== WALLPAPER_DEFAULTS.dim ||
              wallpaperBlur !== WALLPAPER_DEFAULTS.blur ||
              wallpaperPanel !== WALLPAPER_DEFAULTS.panel
            }
            onReset={() => {
              set({
                wallpaperFit: WALLPAPER_DEFAULTS.fit,
                wallpaperDim: WALLPAPER_DEFAULTS.dim,
                wallpaperBlur: WALLPAPER_DEFAULTS.blur,
                wallpaperPanel: WALLPAPER_DEFAULTS.panel,
              });
              markSaved("wallpaper");
            }}
            control={<WallpaperControls />}
          />
        )}
        <SettingRow
          id="background-reactive"
          htmlFor="background-reactive"
          modified={!reactive}
          onReset={() => {
            set({ backgroundReactive: true });
            markSaved("background-reactive");
          }}
          control={
            <Switch
              id="background-reactive"
              checked={reactive}
              disabled={background === "none" || background === "image"}
              onCheckedChange={(on) => {
                set({ backgroundReactive: on });
                markSaved("background-reactive");
              }}
            />
          }
        />
      </SettingsGroup>
    </>
  );
}
