/**
 * One list of everything being downloaded, whatever is downloading it.
 *
 * Before this, a model download lived in the job queue, a plugin weight lived
 * in `PluginStore`'s own map, and each was only visible on the page that
 * started it. Two of them could be in flight at once with neither page
 * mentioning the other, and the one thing a person actually wants to do —
 * "stop that one, it's stuck" — was buried two screens apart.
 *
 * This module is the shape and the wording, not the storage: the service reads
 * the job queue and the plugin store and reduces both to `DownloadItem`.
 */

import type { Job } from "./schemas.js";
import type { PluginStatus } from "./plugins.js";

/** What a download is fetching. The UI groups by this, and it decides which
 *  cleanup a cancel needs. */
export type DownloadKind = "model" | "package" | "engine" | "llm" | "instrument" | "image" | "plugin";

/**
 * `request.model` values that are not catalogue models but a thing the queue
 * fetches: the dedicated engines' weight packs and the engine installs.
 *
 * One spelling each, shared by the service that starts them and the reducer
 * that names them. Before this the literals were written twice — renaming one
 * side would have made an engine download show up as a model called
 * "audiocpp-engine" with no name and no cleanup.
 */
export const DOWNLOAD_TARGET = {
  nativePackage: "yue2-native",
  yue2Engine: "yue2-engine",
  acemusicEngine: "acemusic-engine",
  audiocppEngine: "audiocpp-engine",
  llmEngine: "llm-engine",
  imageEngine: "image-engine",
  lora: "lora",
} as const;

export interface DownloadItem {
  /** Job id, or `plugin:<id>` for the plugin store's own transfers. Both are
   *  what `POST /api/downloads/:id/...` takes. */
  id: string;
  kind: DownloadKind;
  /** Which thing of that kind: the model id, the plugin id, and `null` for an
   *  engine install. A page can ask "is *my* model downloading?" with a
   *  comparison instead of parsing `request.model` and re-inventing the
   *  `llm:`/`image:` prefixes — which is what the prompt-assistant and
   *  artwork panels used to do with a job id held in component state, so a
   *  page switch lost track of a transfer that was still running. */
  subject: string | null;
  /** What is being fetched, in the words of the page that offers it. */
  title: string;
  /** The second line: the engine, the quant, the build. */
  detail: string | null;
  /** `paused` is a cancelled download whose `.part` was kept on purpose. */
  status: "queued" | "running" | "paused" | "failed" | "done" | "cancelled";
  /** 0–1. Percentages are what the queue page shows; bytes are optional. */
  progress: number;
  received_bytes: number | null;
  total_bytes: number | null;
  /** The transfer's own last line ("Downloading X — 312 MB / 3.2 GB"). */
  message: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
  /** Whether stopping it keeps the `.part` for a resume (pause) or throws the
   *  bytes away (cancel). Both are always offered; a cancel of something that
   *  cannot clean up simply stops it. */
  can_pause: boolean;
}

export interface DownloadsSnapshot {
  /** Running or waiting, oldest first: the queue, as the page lists it. */
  active: DownloadItem[];
  /** Failed recently, newest first — "why did that stop?". */
  recent: DownloadItem[];
}

/** How many failed transfers the page keeps. Enough to see what went wrong in
 *  this session, small enough that the list cannot become a log. */
export const RECENT_DOWNLOAD_FAILURES = 6;

const TERMINAL = new Set(["done", "error", "cancelled"]);

/**
 * The one list, built from the job queue's newest-first history plus the plugin
 * store's own transfers.
 *
 * Two rules decide what a person sees, and both exist because the first draft
 * showed everything:
 *
 * - Only a failure earns a row. A finished transfer needs no decision, and a
 *   cancelled one is one the person just made; leaving either in the list is
 *   what turned 设置 → 下载 into a log nobody could clear.
 * - One row per thing. Each attempt is its own job, so retrying a 22 GB
 *   download that failed twice used to leave two identical rows.
 */
export function downloadSnapshot(
  jobs: Job[],
  plugins: PluginStatus[],
  nameOf: (modelId: string) => string | null,
): DownloadsSnapshot {
  const active: DownloadItem[] = [];
  const failed: DownloadItem[] = [];
  const seen = new Set<string>();
  // Newest first: the first row for a given thing is its latest attempt.
  for (const job of jobs) {
    const item = jobDownload(job, nameOf);
    if (!item) continue;
    const key = String(job.request.model ?? job.id);
    const newer = seen.has(key);
    seen.add(key);
    if (item.status === "running" || item.status === "queued") {
      active.push(item);
      continue;
    }
    // A newer attempt already settled — a success, or a cancel the person
    // made — answers the older failure. Without this, retrying a download
    // from its model row and then succeeding left the old failure in the list
    // with nothing left to do about it.
    if ((item.status !== "failed" && item.status !== "paused") || newer) continue;
    failed.push(item);
  }
  for (const plugin of plugins) {
    const item = pluginDownload(plugin);
    if (!item) continue;
    if (item.status === "running") active.push(item);
    else failed.push(item);
  }
  const ascending = (a: DownloadItem, b: DownloadItem) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
  return {
    // Oldest first: a queue reads top-down, and the first row is the one that
    // has been going longest.
    active: active.sort(ascending),
    recent: failed.sort((a, b) => ascending(b, a)).slice(0, RECENT_DOWNLOAD_FAILURES),
  };
}

/** Turn one job-queue download into an item. `nameOf` resolves a model id to
 *  the name the rest of the app shows; it is allowed to return null. */
export function jobDownload(
  job: Job,
  nameOf: (modelId: string) => string | null,
): DownloadItem | null {
  if (job.kind !== "download") return null;
  const model = typeof job.request.model === "string" ? job.request.model : "";
  const named = describeJobModel(model, nameOf);
  return {
    id: job.id,
    kind: named.kind,
    subject: named.subject,
    title: named.title,
    detail: named.detail,
    // A job's failed state is `error`; the queue calls it `failed` so a page
    // can switch on one spelling for "it stopped badly". A cancelled download
    // that kept its `.part` is `paused` — same job status, different meaning to
    // the person who pressed the button.
    status:
      job.status === "error"
        ? "failed"
        : job.status === "cancelled" && job.paused
          ? "paused"
          : (job.status as DownloadItem["status"]),
    progress: Math.max(0, Math.min(1, job.progress ?? 0)),
    received_bytes: null,
    total_bytes: named.totalBytes,
    message: (pausedMessage(job) ?? job.message) || null,
    error: job.error ?? null,
    created_at: job.created_at,
    finished_at: job.finished_at ?? null,
    can_pause: !TERMINAL.has(job.status),
  };
}

/** A paused transfer's line: what it did, and what pressing continue will do. */
function pausedMessage(job: Job): string | null {
  if (!job.paused || job.status !== "cancelled") return null;
  return "已暂停，点「继续」从断点接着下";
}

/** The job's `request.model` is a name, not always a model id: the engine and
 *  the native package use fixed keys (`DOWNLOAD_TARGET`), and the
 *  llm/image/instrument downloads prefix theirs. This is the one place that
 *  knows all of them. */
function describeJobModel(
  model: string,
  nameOf: (modelId: string) => string | null,
): {
  kind: DownloadKind;
  subject: string | null;
  title: string;
  detail: string | null;
  totalBytes: number | null;
} {
  if (model === DOWNLOAD_TARGET.nativePackage) {
    return { kind: "package", subject: null, title: "YuE2 权重包（yue2.cpp）", detail: "主干 + VAE", totalBytes: null };
  }
  if (model === DOWNLOAD_TARGET.acemusicEngine) {
    return { kind: "engine", subject: null, title: "acemusic.cpp 引擎", detail: null, totalBytes: null };
  }
  if (model === DOWNLOAD_TARGET.audiocppEngine) {
    return { kind: "engine", subject: null, title: "audio.cpp 引擎", detail: null, totalBytes: null };
  }
  if (model === DOWNLOAD_TARGET.llmEngine) {
    return { kind: "llm", subject: null, title: "提示词助手引擎（llama-server）", detail: null, totalBytes: null };
  }
  if (model.startsWith("llm:")) {
    const id = model.slice(4);
    return { kind: "llm", subject: id, title: nameOf(id) ?? "提示词模型", detail: id, totalBytes: null };
  }
  if (model === DOWNLOAD_TARGET.imageEngine) {
    return { kind: "image", subject: null, title: "封面图引擎（sd-server）", detail: null, totalBytes: null };
  }
  if (model.startsWith("image:")) {
    const id = model.slice(6);
    return { kind: "image", subject: id, title: nameOf(id) ?? "封面图模型", detail: id, totalBytes: null };
  }
  if (model.startsWith("instrument:")) {
    const id = model.slice("instrument:".length);
    return { kind: "instrument", subject: id, title: nameOf(id) ?? "乐器采样", detail: id, totalBytes: null };
  }
  return { kind: "model", subject: model, title: nameOf(model) ?? model, detail: null, totalBytes: null };
}

/** A plugin's own transfer (`PluginStore`), which never enters the job queue. */
export function pluginDownload(status: PluginStatus): DownloadItem | null {
  if (status.state === "idle") return null;
  const running = status.state === "downloading" || status.state === "installing";
  const paused = status.state === "paused";
  const variant = status.variants.find((v) => v.id === status.variant);
  return {
    id: `plugin:${status.id}`,
    kind: "plugin",
    subject: status.id,
    title: status.label,
    detail: variant ? variant.label : null,
    status: running ? "running" : paused ? "paused" : "failed",
    progress:
      status.total_bytes > 0 ? Math.max(0, Math.min(1, status.received / status.total_bytes)) : 0,
    received_bytes: status.received,
    total_bytes: status.total_bytes || null,
    message: paused
      ? "已暂停，点「继续」从断点接着下"
      : status.state === "installing"
        ? "正在解压"
        : null,
    error: status.error,
    created_at: status.started_at ?? new Date(0).toISOString(),
    finished_at: null,
    can_pause: running,
  };
}
