/**
 * Every setting on the Settings page, grouped by what a person is trying to
 * do rather than by which service stores it.
 *
 * This list is the search index and the section nav. A row on the page looks
 * its label and description up here by id, so the words you search for are
 * the words you see, and `#/settings?s=<id>` deep-links to it.
 */

import type { Capabilities, CapabilityKey } from "@/lib/api";

export interface SettingsGroupMeta {
  id: string;
  /** Which settings page this group is drawn on. One page per thing you
   *  came to change — see SETTINGS_PAGES. */
  page: string;
  title: string;
  description: string;
  /** Dangerous or one-way actions: rendered last, with confirmation. */
  danger?: boolean;
}

/** The settings pages, in the order the left-hand list shows them. The first
 *  one is where `/settings` lands. */
export interface SettingsPageMeta {
  id: string;
  title: string;
  description: string;
}

export interface SettingMeta {
  id: string;
  group: string;
  label: string;
  description: string;
  /** Extra words people search with that are not in the label. */
  keywords?: string[];
}

export const SETTINGS_PAGES: SettingsPageMeta[] = [
  { id: "general", title: "常规", description: "声音与文件、性能、存储，以及界面。" },
  { id: "models", title: "模型与引擎", description: "模型从哪个源下载、装了什么、引擎是什么版本。" },
  { id: "downloads", title: "下载", description: "正在下的东西、排队顺序，以及一起暂停或取消。" },
  { id: "plugins", title: "插件", description: "音色转换、分轨、起谱、听辨这些工具，以及提示词和封面两个小模型。" },
  { id: "agents", title: "智能体", description: "通过 MCP 使用 Audream 的智能体。" },
  { id: "appearance", title: "外观", description: "整页的明暗、配色和强调色，以及面板背后那层动的东西。" },
  { id: "about", title: "关于", description: "这个软件是什么、有什么特点，以及许可与声明。" },
  { id: "updates", title: "更新", description: "版本检查，以及所有可能离开这台机器的数据。" },
];

export const SETTINGS_GROUPS: SettingsGroupMeta[] = [
  // 常规
  {
    id: "sound",
    page: "general",
    title: "声音与文件",
    description: "你怎么在这里听到声音，以及每个生成文件长什么样。",
  },
  {
    id: "performance",
    page: "general",
    title: "性能",
    description: "生成跑在哪里，以及它占用内存多久。",
  },
  {
    id: "storage",
    page: "general",
    title: "存储",
    description: "声音、权重和索引在磁盘上的位置。",
  },
  {
    id: "interface",
    page: "general",
    title: "界面",
    description: "只保存在这个浏览器里，不在服务端。",
  },
  // 外观 — the theme used to be a dialog opened from the sidebar. It is a
  // page now, beside 智能体 and 关于, because it is a place you go to look
  // at something, not a switch you flip on the way past.
  {
    id: "look",
    page: "appearance",
    title: "整页外观",
    description: "明暗跟着系统走，或者固定浅色 / 深色；颜色主题在这两种模式下都生效。",
  },
  // 强调色 is its own card rather than a third row under 配色: it is not part
  // of the palette — the palette tints the ground, this colours what is
  // written on it, and the two are chosen for different reasons.
  {
    id: "accent",
    page: "appearance",
    title: "强调色",
    description: "文字、按钮和波形上那一层颜色；默认黑白，与页面配色互不影响。",
  },
  {
    id: "ambient",
    page: "appearance",
    title: "背景",
    description: "面板后面那一层背景：会动的样式，或者你自己的一张图片；以及它要不要跟着鼠标和声音动。",
  },
  {
    id: "danger",
    page: "general",
    title: "重置",
    description: "不可逆操作，每个都会先问你。",
    danger: true,
  },
  // 模型与引擎
  {
    id: "models",
    page: "models",
    title: "引擎与文件",
    description: "本地模型、专用引擎与工作台、外部服务与凭据——一般不用改。",
  },
  {
    id: "helpers",
    page: "plugins",
    title: "辅助模型",
    description: "提示词改写和封面图这两个小模型，都跑在这台机器上。",
  },
  // 智能体
  {
    id: "mcp",
    page: "agents",
    title: "智能体遥测",
    description: "把工具调用导出到自己的收集器。",
  },
  // 更新
  {
    id: "updates",
    page: "updates",
    title: "更新",
    description: "每天问一次有没有新版本，绝不自动下载。",
  },
  {
    id: "feedback",
    page: "updates",
    title: "反馈与建议",
    description: "把遇到的问题或想要的功能发出去；带不带诊断信息由你决定。",
  },
];

export const SETTINGS: SettingMeta[] = [
  // Sound & files
  {
    id: "output-device",
    group: "sound",
    label: "Playback device",
    description: "Where Audream plays audio. Previews only; generated files are unchanged.",
    keywords: ["speaker", "headphones", "headset", "output", "test tone", "sink"],
  },
  {
    id: "output-format",
    group: "sound",
    label: "File format",
    description:
      "WAV keeps full quality; FLAC is lossless at about half the size; MP3 is smaller still and lossy. Both are transcoded on download.",
    keywords: ["wav", "mp3", "flac", "export", "codec", "lossless"],
  },
  {
    id: "normalize",
    group: "sound",
    label: "Normalise loudness",
    description: "Bring every sound to a consistent integrated loudness, in LUFS.",
    keywords: ["lufs", "volume", "level", "loudness", "normalize"],
  },
  {
    id: "trim-silence",
    group: "sound",
    label: "Trim silence",
    description: "Strip leading and trailing silence from generated audio.",
    keywords: ["silence", "cut", "gap"],
  },
  {
    id: "score-engine",
    group: "sound",
    label: "Score engine",
    description: "Which engine reads a score off a take: audio.cpp's SheetSage2, or YuE2's transcriber whose score can be sung back.",
    keywords: ["score", "abc", "sheetsage", "transcribe", "起谱"],
  },
  // Performance
  {
    id: "device",
    group: "performance",
    label: "Compute device",
    description: "Where generation runs. Auto picks the fastest available.",
    keywords: ["gpu", "cuda", "mps", "cpu", "hardware"],
  },
  {
    id: "auto-unload",
    group: "performance",
    label: "Auto-unload model",
    description: "Free VRAM after this many idle minutes. 0 keeps the model resident.",
    keywords: ["vram", "memory", "idle", "timeout", "unload"],
  },
  // Models & engines
  {
    id: "engine-workbench",
    group: "models",
    label: "专用引擎与工作台",
    description: "自定义工作台与专用引擎的接入办法。",
    keywords: ["dsh", "workbench", "custom", "dedicated engine", "adapt", "yue2", "改造"],
  },
  {
    id: "local-models",
    group: "models",
    label: "本地模型",
    description:
      "把已经装在本机别处（另一个 audio.cpp、手工放好的包目录）的模型接进来直接用，不再下一份。每条连接可以重连或断开。",
    keywords: ["external", "local", "connect", "weights", "another install", "reconnect"],
  },
  {
    id: "endpoints",
    group: "models",
    label: "自定义端点",
    description:
      "把生成发给别的服务器或托管接口。不用就空着，每个端点会出现在模型选择里。",
    keywords: ["localai", "elevenlabs", "fal", "api", "server", "gateway", "remote", "yue2"],
  },
  {
    id: "hf-token",
    group: "models",
    label: "Hugging Face 令牌",
    description: "只有需要登录的 HF 仓库才要；用魔搭下载时用不到。只写不读，保存后不再显示。",
    keywords: ["huggingface", "hf", "access token", "credentials", "account", "gated"],
  },
  // Prompt assistant & artwork
  {
    id: "llm-mode",
    group: "helpers",
    label: "Prompt assistant",
    description: "A small model that rewrites terse prompts into descriptive ones.",
    keywords: ["llm", "ollama", "lm studio", "enhance", "rewrite", "openai"],
  },
  {
    id: "artwork",
    group: "helpers",
    label: "Artwork",
    description: "Cover art for music and avatars for voices, drawn by a small local image model.",
    keywords: ["image", "cover", "avatar", "stable diffusion", "automatic1111", "comfyui", "sd"],
  },
  // Storage
  {
    id: "data-dir",
    group: "storage",
    label: "Data directory",
    description: "The open profile's folder. Set the install root with AUDREAM_DATA_DIR.",
    keywords: ["profile", "path", "library", "AUDREAM_DATA_DIR"],
  },
  {
    id: "sounds-dir",
    group: "storage",
    label: "Sounds folder",
    description:
      "Where generated audio is written. Existing sounds move across, so not while something is generating.",
    keywords: ["path", "directory", "disk", "output folder"],
  },
  {
    id: "weights-dir",
    group: "storage",
    label: "Model weights",
    description: "Shared by every profile, and the largest thing here. Point it at your own audio.cpp folder to share one set of downloads.",
    keywords: ["path", "disk", "size", "audio.cpp", "models folder"],
  },
  {
    id: "clear-cache",
    group: "storage",
    label: "清除缓存",
    description: "波形和试听的缓存随时可以重建；已经装完的更新包也在这里清掉。作品、模型和设置都不动。",
    keywords: ["cache", "disk", "space", "waveform", "installer", "缓存", "清理", "空间"],
  },
  // Interface
  {
    id: "language",
    group: "interface",
    label: "Language",
    description:
      "The interface language. Chinese is this build's base; English turns the Chinese layer off and translates the words this build adds.",
    keywords: ["language", "locale", "i18n", "chinese", "english", "界面", "语言", "中文", "英文"],
  },
  {
    id: "close-window",
    group: "interface",
    label: "关闭窗口时",
    description:
      "关闭按钮按下去做什么：每次询问（默认）、最小化（窗口收到任务栏，服务端继续跑，正在生成的不会中断）或直接退出（连服务端一起关）。记住的选择也在这里改。",
    keywords: ["close", "quit", "minimize", "exit", "关闭", "退出", "最小化", "托盘"],
  },
  {
    id: "sidebar-keep",
    group: "interface",
    label: "Keep the sidebar open in the studio",
    description:
      "Off: opening a studio story folds the navigation to an icon rail so the timeline gets the width. Nothing else touches it.",
    keywords: ["navigation", "rail", "collapse", "layout"],
  },
  {
    id: "theme-mode",
    group: "look",
    label: "整体外观",
    description: "跟随系统就跟操作系统的深浅走；固定一种则不受系统影响。",
    keywords: ["mode", "dark", "light", "system", "theme", "主题", "深色", "浅色", "系统", "暗色"],
  },
  {
    id: "theme-palette",
    group: "look",
    label: "配色",
    description: "整套界面的颜色，浅色和深色各有一套：深色下颜色更重、更暗。自定义可以自己挑色相。",
    keywords: ["palette", "colour", "theme", "配色", "默认", "暖灰", "海绿", "浅绿", "青岸", "宣纸", "淡青", "香橙", "玫瑰", "主题", "底色", "自定义"],
  },
  {
    id: "accent-colour",
    group: "accent",
    label: "文字与波形",
    description:
      "侧栏当前项、主按钮、播放进度、设置分组标题和波形都用这个颜色。黑白就是不染色；跟随配色取当前主题的强调色；自定义自己挑色相和浓淡。",
    keywords: [
      "accent",
      "text colour",
      "ink",
      "waveform",
      "highlight",
      "文字颜色",
      "强调色",
      "主题色",
      "波形",
      "按钮",
      "高亮",
      "黑白",
    ],
  },
  {
    id: "background",
    group: "ambient",
    label: "背景",
    description:
      "What moves behind the panels. Smoke drifts in from a corner and your pointer blows it away; Liquid is warm colour you can stir; Gradient is a quiet wash of the accent from the corners; Pixel is a grid of soft lights that shows the spectrum of what is playing. None keeps the plain ground.",
    keywords: ["ambient", "animation", "smoke", "liquid", "gradient", "pixel", "image", "none", "visualizer", "motion", "wallpaper"],
  },
  {
    id: "wallpaper",
    group: "ambient",
    label: "背景图片",
    description:
      "选一张本地图片铺在整个窗口下面：可以调压暗、模糊和面板的不透明度，让字始终清楚。图片只保存在这台机器上。",
    keywords: ["wallpaper", "image", "background", "picture", "photo", "背景图", "壁纸", "图片", "照片", "压暗", "模糊"],
  },
  {
    id: "background-reactive",
    group: "ambient",
    label: "Reactive background",
    description: "The pointer pushes the background and whatever is playing moves it. Off, it just drifts on its own.",
    keywords: ["ambient", "visualizer", "audio", "reactive", "music", "mouse", "pointer", "cursor"],
  },
  // Updates & telemetry
  {
    id: "update-check",
    group: "updates",
    label: "Check for updates",
    description:
      "Once a day, ask the release feed named below whether a newer version exists. It never downloads anything on its own, and it does not look at the files on this machine.",
    keywords: ["version", "upgrade", "privacy", "network"],
  },
  {
    id: "feedback-send",
    group: "feedback",
    label: "Send a report or a suggestion",
    description:
      "Write it, then press Submit. Nothing leaves this machine until you do, and the copy button sends nothing at all.",
    keywords: ["bug", "report", "idea", "contact", "email", "suggestion", "反馈", "建议"],
  },
  {
    id: "otel-endpoint",
    group: "mcp",
    label: "MCP telemetry",
    description: "Export agent tool calls as OpenTelemetry traces and metrics to your own collector.",
    keywords: ["otel", "otlp", "opentelemetry", "traces", "metrics", "jaeger", "honeycomb", "agents"],
  },
  // Reset
  {
    id: "clear-hf-token",
    group: "danger",
    label: "Clear Hugging Face token",
    description: "Removes the saved token. Gated downloads stop working until you add one again.",
    keywords: ["delete", "remove", "credentials"],
  },
  {
    id: "rerun-setup",
    group: "danger",
    label: "Run first-run setup again",
    description:
      "Walks through the model picks again. It only opens on its own when no models are installed.",
    keywords: ["onboarding", "wizard", "welcome", "reset"],
  },
];

const BY_ID = new Map(SETTINGS.map((s) => [s.id, s]));

/**
 * The capability a setting needs (see `Capabilities`). A server that turns it
 * off neither shows the row nor finds it in search; rows not listed are
 * always there.
 */
const NEEDS: Record<string, CapabilityKey> = {
  device: "local_models",
  "auto-unload": "local_models",
  // Connecting an outside folder: same trust as pointing at a path.
  "local-models": "filesystem",
  endpoints: "custom_endpoints",
  "hf-token": "downloads",
  "llm-mode": "downloads",
  artwork: "downloads",
  "data-dir": "filesystem",
  "sounds-dir": "filesystem",
  "weights-dir": "downloads",
  "update-check": "updates",
  // The server sends traces to a URL you give it: the same trust as an endpoint.
  "otel-endpoint": "custom_endpoints",
  "clear-hf-token": "downloads",
  "rerun-setup": "setup_wizard",
};

/** Rows that depend on the setup rather than on a single capability. */
const WHEN: Record<string, (can: Capabilities) => boolean> = {};

export function settingAllowed(id: string, can: Capabilities): boolean {
  const need = NEEDS[id];
  const when = WHEN[id];
  return (!need || can[need]) && (!when || when(can));
}

export function settingMeta(id: string): SettingMeta {
  const meta = BY_ID.get(id);
  if (!meta) throw new Error(`Unknown setting id: ${id}`);
  return meta;
}

/** The page a group is drawn on, `general` if the id is unknown. */
export function groupPage(groupId: string): string {
  return SETTINGS_GROUPS.find((g) => g.id === groupId)?.page ?? SETTINGS_PAGES[0]!.id;
}

/** The page a single setting lives on, for `?s=<id>` deep links. */
export function settingPage(id: string): string | null {
  const meta = BY_ID.get(id);
  return meta ? groupPage(meta.group) : null;
}

export function pageMeta(id: string): SettingsPageMeta {
  return SETTINGS_PAGES.find((p) => p.id === id) ?? SETTINGS_PAGES[0]!;
}

export function matchesQuery(meta: SettingMeta, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const group = SETTINGS_GROUPS.find((g) => g.id === meta.group)?.title ?? "";
  const hay = [meta.label, meta.description, group, ...(meta.keywords ?? [])]
    .join(" ")
    .toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}
