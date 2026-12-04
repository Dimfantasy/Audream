/**
 * Small per-browser interface preferences that are not server settings:
 * nothing here changes what the server does or what a sound sounds like,
 * so they live in localStorage rather than in `Settings`. Each is a tiny
 * zustand store so a toggle in Settings and the component that obeys it
 * stay in step without a refetch.
 */

import { create } from "zustand";

const KEY = "audream.ui-prefs";

/**
 * The colour theme. Every one of these has a light *and* a dark set of
 * surfaces (index.css keys both off `data-palette`), which is the Chrome
 * behaviour the user asked for: the theme colours the window in dark mode
 * too, only dimmer.
 *
 * `default` is plain white and plain black — no tint at all; 暖灰 is the warm
 * neutral, and the rest are named after what they are — 海绿, 浅绿, 青岸,
 * 宣纸, 淡青, 香橙, 玫瑰 — and `custom` is whatever hue the slider was set to.
 */
export type Palette =
  | "default"
  | "warm"
  | "sea"
  | "green"
  | "coast"
  | "xuan"
  | "cyan"
  | "orange"
  | "rose"
  | "custom";
export const PALETTES: Palette[] = [
  "default",
  "warm",
  "sea",
  "green",
  "coast",
  "xuan",
  "cyan",
  "orange",
  "rose",
  "custom",
];

/**
 * The colour the *ink* carries, as opposed to the ground: the sidebar's
 * current row, primary buttons, the dock's progress, the bar beside a settings
 * heading, and every waveform.
 *
 * It is a separate choice from the palette because the two answer different
 * questions — a palette says which paper this is, this says what colour is
 * written on it — and the palette's own accent is picked for the ground, not
 * for a waveform. `mono` is plain ink (black by day, white by night) and is
 * the default: the app ships monochrome, and colour is something you ask for.
 * `theme` follows the palette's accent; `custom` is one hue and one chroma.
 */
export type Accent = "mono" | "theme" | "custom";
export const ACCENTS: Accent[] = ["mono", "theme", "custom"];

interface UiPrefs {
  /** Keep the sidebar open on studio pages, where it folds to a rail by
   *  default so the timeline gets the width. */
  sidebarKeepExpanded: boolean;
  /** Interface language. Chinese is the base this fork ships; English turns
   *  the Chinese layer off and translates the strings this fork adds. */
  lang: "zh" | "en";
  /** Which colour theme to paint with — in either mode. */
  palette: Palette;
  /** The hue (0–360) the `custom` palette is built from. */
  customHue: number;
  /** Which colour the text and the waveforms take — see `Accent`. */
  accent: Accent;
  /** The hue (0–360) and the chroma (10–95 %) a `custom` accent is built from. */
  accentHue: number;
  accentChroma: number;
  /** How the studio lays its panels out: the three columns, or a canvas of
   *  cards you place yourself (see `panel-canvas`). One choice for every
   *  story, because it is how you work rather than what you are working on. */
  studioLayout: "columns" | "canvas";
  /** The moving ground behind the panels (components/ambient-background),
   *  a picture of your own, or none. */
  background: "smoke" | "liquid" | "gradient" | "pixel" | "image" | "none";
  /** Whether that ground reacts: the pointer pushes it and sound moves it.
   *  Off, it only drifts. Meaningless for `image`, which is a still picture. */
  backgroundReactive: boolean;
  /** How the picture is laid on the window: cover crops it to the window,
   *  contain keeps the whole frame and leaves bars. */
  wallpaperFit: "cover" | "contain";
  /** Percent of black laid over the picture, so a bright one cannot fight
   *  the text in the panels. */
  wallpaperDim: number;
  /** Blur in pixels. The layer is scaled up slightly so the blurred edges
   *  do not show. */
  wallpaperBlur: number;
  /** How opaque the shell's panels are over the picture, in percent: 100
   *  is the plain palette surface, 40 lets most of the picture through
   *  behind a frosted pane. */
  wallpaperPanel: number;
  set: (patch: Partial<Omit<UiPrefs, "set">>) => void;
}

const BACKGROUNDS = ["smoke", "liquid", "gradient", "pixel", "image", "none"];
const WALLPAPER_FITS = ["cover", "contain"];

/** What a picture background starts as. The appearance page resets to these
 *  and judges "Changed" against them, so there is one copy. */
export const WALLPAPER_DEFAULTS = {
  fit: "cover" as "cover" | "contain",
  dim: 25,
  blur: 0,
  panel: 80,
};

/** Palette names an older build could have saved, and what they became.
 *  `white` is gone (the user asked for no white — 默认 is white now);
 *  `paper` became 默认, `sky` became 海绿, and `slate` was dropped. */
const RENAMED: Record<string, Palette> = {
  white: "default",
  paper: "default",
  sky: "sea",
  slate: "default",
};

/**
 * The interface language a first run starts in: Chinese on a Chinese system,
 * English everywhere else.
 *
 * Only for the first run — once the language has been picked in Settings it
 * lives in localStorage and this never runs again. The sentence layer reads the
 * same value out of the same key, so it has to be written on the first load
 * too; see `load()`.
 */
function systemLang(): "zh" | "en" {
  if (typeof navigator === "undefined") return "zh";
  const tags = [...(navigator.languages ?? []), navigator.language ?? ""];
  return tags.some((tag) => /^zh(-|_|$)/i.test(tag)) ? "zh" : "en";
}

function load(): Omit<UiPrefs, "set"> {
  const defaults: Omit<UiPrefs, "set"> = {
    sidebarKeepExpanded: false,
    lang: systemLang(),
    palette: "default",
    customHue: 285,
    accent: "mono",
    accentHue: 285,
    accentChroma: 62,
    studioLayout: "columns",
    background: "pixel",
    backgroundReactive: true,
    wallpaperFit: WALLPAPER_DEFAULTS.fit,
    wallpaperDim: WALLPAPER_DEFAULTS.dim,
    wallpaperBlur: WALLPAPER_DEFAULTS.blur,
    wallpaperPanel: WALLPAPER_DEFAULTS.panel,
  };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) {
      // First run: persist the system-derived language so the sentence layer
      // (`/i18n/runtime.js`, which reads this same key before React starts)
      // agrees with the interface instead of defaulting to Chinese under an
      // English UI.
      try {
        localStorage.setItem(KEY, JSON.stringify(defaults));
      } catch {
        /* private window: the choice lasts the session */
      }
      return defaults;
    }
    const parsed = JSON.parse(raw) as Partial<typeof defaults> & { backgroundSound?: boolean };
    // An earlier build saved only a sound switch: carry its choice over.
    if (parsed.backgroundReactive === undefined && typeof parsed.backgroundSound === "boolean") {
      parsed.backgroundReactive = parsed.backgroundSound;
    }
    delete parsed.backgroundSound;
    const merged = { ...defaults, ...parsed };
    // A name from an older build ("off") or a hand edit falls back to the default.
    if (!BACKGROUNDS.includes(merged.background)) merged.background = defaults.background;
    if (!WALLPAPER_FITS.includes(merged.wallpaperFit)) merged.wallpaperFit = defaults.wallpaperFit;
    const clamp = (value: number, min: number, max: number, fallback: number) =>
      Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
    merged.wallpaperDim = clamp(merged.wallpaperDim, 0, 70, defaults.wallpaperDim);
    merged.wallpaperBlur = clamp(merged.wallpaperBlur, 0, 40, defaults.wallpaperBlur);
    merged.wallpaperPanel = clamp(merged.wallpaperPanel, 40, 100, defaults.wallpaperPanel);
    if (typeof merged.palette === "string" && RENAMED[merged.palette]) merged.palette = RENAMED[merged.palette]!;
    if (!PALETTES.includes(merged.palette)) merged.palette = defaults.palette;
    if (!Number.isFinite(merged.customHue) || merged.customHue < 0 || merged.customHue > 360) {
      merged.customHue = defaults.customHue;
    }
    // An older build has no accent at all, which is exactly the default: plain
    // ink. A hand edit or a name from a build that had others falls back too.
    if (!ACCENTS.includes(merged.accent)) merged.accent = defaults.accent;
    if (!Number.isFinite(merged.accentHue) || merged.accentHue < 0 || merged.accentHue > 360) {
      merged.accentHue = defaults.accentHue;
    }
    if (!Number.isFinite(merged.accentChroma) || merged.accentChroma < 10 || merged.accentChroma > 95) {
      merged.accentChroma = defaults.accentChroma;
    }
    if (merged.lang !== "en") merged.lang = "zh";
    return merged;
  } catch {
    return defaults;
  }
}

/**
 * Paint the chosen palette, as `data-palette` on <html> (index.css keys both
 * the light and the dark token sets off it). Every theme including 默认 has a
 * block, so the attribute is always set — 默认 is plain white and black rather
 * than "whatever bare :root happens to be".
 *
 * The custom theme is one hue with two declared sets; its number rides on the
 * element as `--custom-h`, read by `hsl(var(--custom-h) …)` in that block.
 */
export function applyPalette(palette: Palette, customHue?: number): void {
  const root = document.documentElement;
  root.dataset.palette = palette;
  if (palette === "custom") {
    const hue = customHue ?? useUiPrefs.getState().customHue;
    root.style.setProperty("--custom-h", String(Math.round(((hue % 360) + 360) % 360)));
  } else {
    root.style.removeProperty("--custom-h");
  }
}

/** Before the first paint, from the persisted preference. main.tsx calls it. */
export function applyStoredPalette(): void {
  const { palette, customHue } = useUiPrefs.getState();
  applyPalette(palette, customHue);
}

/**
 * Paint the accent choice, as `data-accent` on <html>.
 *
 * index.css keys the two modes off that attribute, so this is a one-line
 * switch: `mono` and `custom` have blocks of their own, and `theme` has none,
 * which is what makes it fall back to the palette's own accent. The custom
 * hue and chroma ride on the element the same way the palette's hue does.
 */
export function applyAccent(accent: Accent, hue?: number, chroma?: number): void {
  const root = document.documentElement;
  root.dataset.accent = accent;
  if (accent === "custom") {
    const { accentHue, accentChroma } = useUiPrefs.getState();
    const h = Math.round((((hue ?? accentHue) % 360) + 360) % 360);
    const c = Math.round(chroma ?? accentChroma);
    root.style.setProperty("--accent-h", String(h));
    root.style.setProperty("--accent-s", `${c}%`);
  } else {
    root.style.removeProperty("--accent-h");
    root.style.removeProperty("--accent-s");
  }
}

/** The accent, for the same moment `applyStoredPalette` runs. */
export function applyStoredAccent(): void {
  const { accent, accentHue, accentChroma } = useUiPrefs.getState();
  applyAccent(accent, accentHue, accentChroma);
}

/**
 * The picture background, as two facts on <html>: whether the shell should
 * frost its panels, and how opaque those panels are.
 *
 * index.css reads both in one rule — a `color-mix` against the palette's own
 * `--background` / `--sidebar`, which is what keeps every colour theme
 * working under a picture instead of needing a fourth palette. `image` off
 * leaves the attribute at `off`, so the same panels are opaque again and the
 * plain ground shows through the gaps as before.
 */
export function applyWallpaper(background: string, panel: number): void {
  const root = document.documentElement;
  // At 100% the panel is the solid surface and there is nothing to frost —
  // skipping the attribute also skips a full-window backdrop-filter.
  root.dataset.wallpaper = background === "image" && panel < 100 ? "on" : "off";
  root.style.setProperty("--wallpaper-panel-alpha", `${panel}%`);
}

/** The wallpaper choice, for the first paint, beside the palette. */
export function applyStoredWallpaper(): void {
  const { background, wallpaperPanel } = useUiPrefs.getState();
  applyWallpaper(background, wallpaperPanel);
}

/**
 * Switch the interface language and reload.
 *
 * The Chinese layer is a document-level patcher (patches/zh/zh.js) that runs
 * outside React, so switching in place would leave already-patched text nodes
 * in the old language until they re-render. A reload is the honest gesture:
 * the pref is saved first, the layer reads it before the app boots, and the
 * page comes back entirely in one language.
 */
export function applyLanguage(lang: "zh" | "en"): void {
  useUiPrefs.getState().set({ lang });
  location.reload();
}

export const useUiPrefs = create<UiPrefs>((set, get) => ({
  ...load(),
  set: (patch) => {
    set(patch);
    try {
      const { set: _set, ...rest } = get();
      localStorage.setItem(KEY, JSON.stringify(rest));
    } catch {
      /* private window, or storage blocked: the choice lasts the session */
    }
  },
}));

/** Pages that want the width more than they want the nav: the studio story
 *  pages with a timeline. Nothing reachable from the sidebar's main rows is
 *  in here: folding the rail the moment you click a nav item reads as a bug,
 *  not as a courtesy. The sidebar folds only when you open a story. */
export function wantsRail(pathname: string): boolean {
  return pathname.startsWith("/studio/");
}
