/**
 * 模型与引擎: the model manager on the Settings page of the same name.
 *
 * Three things here, top to bottom:
 *
 *   1. The download source — which hub a download prefers. A model published
 *      on both hubs follows it; one published on a single hub keeps that hub,
 *      so switching can never hide a model. The server resolves this per entry
 *      (`download_source`), which is what each row's chip shows.
 *   2. Four tabs: 语音 / 音乐 / 音效 / 引擎. The first three are the audio.cpp
 *      weights, filed by what they make; the fourth is the runtime itself.
 *   3. Rows with one action each (download / repair / load / unload), a status,
 *      and a click into the existing details panel for the licence, files and
 *      deletion. Nothing is listed that the user did not pick: the list is the
 *      registry (the curated `custom.json` plus the shipped models it uses),
 *      never "everything on the internet".
 *
 * The engine is an engine: audio.cpp comes from GitHub releases, not a model
 * hub, so the download source does not apply to it — and the tab says so.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  CpuIcon,
  DownloadIcon,
  HardDriveIcon,
  PauseIcon,
  Trash2Icon,
  XIcon,
} from "@/lib/icons";

import { LicenseChip } from "@/components/license-badge";
import { ModelMixInline } from "@/components/model-mix-inline";
import { ModelMixDeleteDialog } from "@/components/model-mix-delete";
import { NativePackageDeleteDialog } from "@/components/native-package-delete";
import { NativePackageRow } from "@/components/native-package-row";
import { Yue2EngineRow } from "@/components/yue2-engine-row";
import { AcemusicEngineRow } from "@/components/acemusic-engine-row";
import { UnverifiedTag } from "@/components/model-detail-panel";
import {
  ModelMark,
  ON_DISK,
  useModelJob,
} from "@/components/model-shared";
import { useSettingSave } from "@/components/settings-layout";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useJobStream } from "@/hooks/use-job-stream";
import { formatBytes, formatMb } from "@/lib/format";
import { useModelDetailStore } from "@/lib/model-detail-store";
import { useCaseLabels } from "@/lib/model-use-cases";
import {
  useAudioCppCatalog,
  useAudioCppEngineInstall,
  useAudioCppRelease,
  useAudioCppRuntime,
  useCan,
  useDownloadRow,
  useModelAction,
  useModels,
  useSettings,
  qk,
} from "@/lib/queries";
import { cn } from "@/lib/utils";
import { api, errorMessage } from "@/lib/api";
import type { AudioCppCatalogEntry, Model } from "@/lib/api";

type TabId = "voice" | "music" | "sfx" | "engine";

const TABS: { id: TabId; label: string; hint: string }[] = [
  { id: "voice", label: "语音模型", hint: "文字转语音与音色克隆" },
  { id: "music", label: "音乐模型", hint: "歌曲、器乐与人声" },
  { id: "sfx", label: "音效模型", hint: "音效、环境声与声音设计" },
  { id: "engine", label: "引擎模型", hint: "跑这些模型的 audio.cpp 运行库" },
];

const CATEGORY_TAB: Record<Exclude<TabId, "engine">, AudioCppCatalogEntry["category"]> = {
  voice: "voice",
  music: "music",
  sfx: "sfx",
};

/** The download source's display text, for the picker and the row chips. */
const SOURCE_LABEL: Record<"modelscope" | "hf" | "hf-mirror", string> = {
  modelscope: "魔搭 ModelScope",
  hf: "Hugging Face",
  "hf-mirror": "HF 镜像",
};

/** Short enough for a row's metadata line, where it repeats on every entry. */
const SOURCE_SHORT: Record<"modelscope" | "hf" | "hf-mirror", string> = {
  modelscope: "魔搭",
  hf: "HF",
  "hf-mirror": "HF 镜像",
};

const SOURCE_HINT: Record<"modelscope" | "hf" | "hf-mirror", string> = {
  modelscope: "国内直连，默认。",
  hf: "Hugging Face 官方直连，需要能访问 huggingface.co。",
  "hf-mirror": "huggingface.co 的国内镜像，域名换成 hf-mirror.com。",
};

interface Row {
  model: Model;
  entry: AudioCppCatalogEntry;
}

/**
 * Whether this model can run as it stands: at least one build of its weights is
 * on disk.
 *
 * Deliberately not `model.status`: a paused download flips it to `incomplete`
 * and a running one to `downloading`, even when another build of the same model
 * is installed and usable. Ranking on that made the row jump between the
 * downloaded and not-yet-downloaded groups on every pause, resume, and
 * second-version download — the list moved under the cursor exactly when the
 * user was trying to press 暂停 or 继续.
 */
function hasWeights(row: Row): boolean {
  // A package model's weights are its parts: every component having something
  // on disk is a runnable model, even with no whole-package precision done.
  if (row.model.mix?.ready === true) return true;
  const variants = row.model.variants ?? [];
  if (variants.length > 0) return variants.some((v) => v.on_disk);
  return (
    row.model.status === "installed" ||
    row.model.status === "loaded" ||
    row.model.status === "needs_runtime"
  );
}

/**
 * One row per model. The server already sends one catalog entry per package,
 * so the join drops the twin registrations of the same weights; the second
 * pass is for an older server that does not, and prefers the curated entry
 * (its name, its source chip) over the shipped twin.
 *
 * Order is by name and nothing else: two sections already say what is
 * downloaded and what is not, so a row must never move for a reason other than
 * "its download finished" (which moves it into 已下载, once).
 */
function rowsOf(
  models: Model[] | undefined,
  catalog: AudioCppCatalogEntry[] | undefined,
  category: AudioCppCatalogEntry["category"],
): Row[] {
  const byId = new Map((catalog ?? []).map((e) => [e.id, e]));
  const byKey = new Map<string, Row>();
  for (const model of models ?? []) {
    // Voice conversion is an engine for the Voice Lab's 转换音色 panel, not a
    // model you pick to generate with. Its weights are owned by Settings →
    // Plugins (one download button there), so a second row here would be a
    // duplicate switch for the same file.
    if (model.task === "vc") continue;
    const entry = byId.get(model.id);
    if (!entry || entry.category !== category) continue;
    const key = entry.weights_key ?? entry.id;
    const existing = byKey.get(key);
    if (!existing || (entry.source === "custom" && existing.entry.source !== "custom")) {
      byKey.set(key, { model, entry });
    }
  }
  return [...byKey.values()].sort((a, b) => a.model.name.localeCompare(b.model.name));
}

export function ModelsManager() {
  const { data: models, isLoading, isError, error } = useModels();
  const { data: catalog } = useAudioCppCatalog();
  const { data: settings } = useSettings();
  const can = useCan();
  const { save, pending } = useSettingSave();
  // `?tab=engine` is how setup lands someone on the runtime download first: on
  // a fresh install that is the one thing everything else waits for.
  const [params] = useSearchParams();
  const asked = params.get("tab");
  const [tab, setTab] = useState<TabId>(
    asked === "voice" || asked === "music" || asked === "sfx" || asked === "engine" ? asked : "voice",
  );
  const [savedAt, setSavedAt] = useState(0);

  const counts = useMemo(() => {
    const out: Record<Exclude<TabId, "engine">, { total: number; installed: number }> = {
      voice: { total: 0, installed: 0 },
      music: { total: 0, installed: 0 },
      sfx: { total: 0, installed: 0 },
    };
    for (const key of Object.keys(out) as (keyof typeof out)[]) {
      const rows = rowsOf(models, catalog, CATEGORY_TAB[key]);
      // The tab's count is the 已下载 section's count, so the two can never
      // disagree (a paused or running transfer does not change either).
      out[key] = { total: rows.length, installed: rows.filter(hasWeights).length };
    }
    return out;
  }, [models, catalog]);

  // Downloads per-row need the streaming job; the page keeps the list in sync
  // through the row's own invalidation, as the old Models page did.
  useEffect(() => {
    if (!savedAt) return;
    const timer = window.setTimeout(() => setSavedAt(0), 1600);
    return () => window.clearTimeout(timer);
  }, [savedAt]);

  const source = settings?.weights_source ?? "modelscope";

  return (
    <section aria-labelledby="models-manager-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <label htmlFor="download-source" className="text-sm font-medium whitespace-nowrap">
            下载源
          </label>
          <Select
            value={source}
            disabled={pending || !can.downloads}
            onValueChange={(value) =>
              save(
                "download-source",
                { weights_source: value as "modelscope" | "hf" | "hf-mirror" },
                { onSuccess: () => setSavedAt(Date.now()) },
              )
            }
          >
            <SelectTrigger id="download-source" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="modelscope">{SOURCE_LABEL.modelscope}</SelectItem>
              <SelectItem value="hf">{SOURCE_LABEL.hf}</SelectItem>
              <SelectItem value="hf-mirror">{SOURCE_LABEL["hf-mirror"]}</SelectItem>
            </SelectContent>
          </Select>
          {savedAt !== 0 && (
            <span className="readout text-ok flex items-center gap-1" role="status">
              <CheckCircle2Icon className="size-3" aria-hidden="true" />
              已保存
            </span>
          )}
        </div>
        <p className="text-muted-foreground text-xs">
          {SOURCE_HINT[source]}两边都有的模型按这里选，只有一边的照旧。
        </p>
      </div>

      <div
        role="tablist"
        aria-label="模型分类"
        className="bg-muted flex max-w-full items-center gap-0.5 overflow-x-auto rounded-2xl p-0.5"
      >
        {TABS.map((t) => {
          const on = tab === t.id;
          const count = t.id === "engine" ? null : counts[t.id];
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setTab(t.id)}
              title={t.hint}
              className={cn(
                "focus-visible:ring-ring/50 flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-3",
                on ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
              {count && (
                <span className="readout text-muted-foreground text-[10px]">
                  {count.installed}/{count.total}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {tab === "engine" ? (
        <div className="space-y-4">
          <EnginePanel />
          <Yue2EngineRow />
          <AcemusicEngineRow />
        </div>
      ) : (
        <div className="space-y-4">
          {isLoading ? (
            <ListShell>
              <li className="text-muted-foreground px-4 py-6 text-sm">正在读取模型…</li>
            </ListShell>
          ) : isError ? (
            <ListShell>
              <li className="text-danger px-4 py-6 text-sm">
                读不到模型列表：{error instanceof Error ? error.message : "未知错误"}
              </li>
            </ListShell>
          ) : (
            <ModelList tab={tab} models={models} catalog={catalog} />
          )}
        </div>
      )}
    </section>
  );
}

function ListShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-border bg-card @container overflow-hidden rounded-xl border">
      <ul className="divide-border divide-y">{children}</ul>
    </div>
  );
}

function ModelList({
  tab,
  models,
  catalog,
}: {
  tab: Exclude<TabId, "engine">;
  models: Model[] | undefined;
  catalog: AudioCppCatalogEntry[] | undefined;
}) {
  const rows = rowsOf(models, catalog, CATEGORY_TAB[tab]);
  const can = useCan();
  if (rows.length === 0) {
    return (
      <ListShell>
        <li className="text-muted-foreground px-4 py-6 text-sm">这一类还没有可用的模型。</li>
      </ListShell>
    );
  }
  // Two sections, not one ranked list: what is on disk, then what is not.
  // A download only ever moves a row from the second into the first, when it
  // finishes — nothing else reorders these, so 暂停 / 继续 / picking another
  // build all happen in place.
  const downloaded = rows.filter(hasWeights);
  const available = rows.filter((row) => !hasWeights(row));
  return (
    <div className="space-y-5">
      {downloaded.length > 0 && (
        <section aria-labelledby="models-downloaded-title" className="space-y-2">
          {/* No count beside the label: the tab above already reads
              "downloaded/total", and a number here would make the label a
              counted template for the translator. */}
          <p id="models-downloaded-title" className="text-muted-foreground label-caps px-1">
            已下载
          </p>
          <ListShell>
            {downloaded.map((row) => (
              <ModelRow key={row.model.id} row={row} canDownload={can.downloads} />
            ))}
          </ListShell>
        </section>
      )}
      {available.length > 0 && (
        <section aria-labelledby="models-available-title" className="space-y-2">
          <p id="models-available-title" className="text-muted-foreground label-caps px-1">
            可下载
          </p>
          <ListShell>
            {available.map((row) => (
              <ModelRow key={row.model.id} row={row} canDownload={can.downloads} />
            ))}
          </ListShell>
        </section>
      )}
    </div>
  );
}

function ModelRow({ row, canDownload }: { row: Row; canDownload: boolean }) {
  const [mixDeleteOpen, setMixDeleteOpen] = useState(false);
  const [nativeDeleteOpen, setNativeDeleteOpen] = useState(false);
  const open = useModelDetailStore((s) => s.open);
  const setJob = useModelDetailStore((s) => s.setJob);
  const { save } = useSettingSave();
  const { data: settings } = useSettings();
  const { download, abort } = useModelAction();
  const { model, entry } = row;
  const { job, downloading, progressPct, busyLabel } = useModelJob(model);
  const variants = model.variants ?? [];
  /** The chip the user picked. Naming a version that is not downloaded is a
   *  download request, not a broken install, so it is not what "in use" means. */
  const picked = variants.find((v) => v.selected) ?? null;
  /** What the next render will actually load — the server resolves this the
   *  same way the weights lookup does: the pick when it is on disk, else the
   *  largest quant that is. */
  const inUse = variants.find((v) => v.in_use) ?? (picked?.on_disk ? picked : null);
  const target = picked ?? inUse ?? variants[0] ?? null;
  /**
   * A package model's weights are its parts, not one quantisation: when every
   * part has something on disk the server can assemble the mix and run it, so
   * the row must read as installed even though no whole precision is complete.
   */
  const mixReady = model.mix?.ready === true;
  /** Weights are present, but the runtime that runs them is not. The server
   *  says so explicitly; the row must not answer "installed" and send the
   *  user to a workbench that has no model to pick. */
  const needsRuntime = model.status === "needs_runtime";
  const anyOnDisk = mixReady || (variants.length
    ? variants.some((v) => v.on_disk)
    : ON_DISK.has(model.status));
  const usable = mixReady || (variants.length ? inUse !== null : anyOnDisk);
  /** A pick whose file is not here while another one is: the row offers to
   *  fetch it and says what it runs meanwhile. */
  const stale = picked !== null && !picked.on_disk && inUse !== null;
  /** A paused transfer of *another* build, while one is installed: the model's
   *  status stays `installed` (it can still run), so the download queue is the
   *  only thing that knows the transfer was paused — without it the row went
   *  back to saying "下载 Q8" and the 已暂停 line never appeared.
   *
   *  The queue is the only source: inferring "paused" from `incomplete` made a
   *  cancelled transfer look like a paused one, and offered 继续下载 for a
   *  download that no longer existed. */
  const pausedRow = useDownloadRow("model", model.id).settled;
  const resume = pausedRow?.status === "paused";
  /** A model with a dedicated engine has two weight sets, and the native one is
   *  what makes the model run on that engine — so the row names *that* one and
   *  offers it as its download, installed or not. Downloading the model and then
   *  discovering a second 7 GB package is the complaint this answers. */
  const nativePkg = model.native_package ?? null;
  const nativePrimary = nativePkg !== null;
  const needsDownload = !downloading && (!usable || stale);
  const sourceLabel = SOURCE_SHORT[entry.download_source ?? "modelscope"];
  const sizeLabel = target?.size_bytes
    ? formatBytes(target.size_bytes)
    : formatMb(model.vram_estimate_mb);
  /** What the model is for, above the fold: on a download list this is the
   *  question ("do I need this one?"), and the description only answers it
   *  once the detail panel is open. */
  const uses = useCaseLabels(model);

  const choose = (variantId: string) => {
    if (settings && settings.model_variants[model.id] === variantId) return;
    save("model-variants", {
      model_variants: { ...(settings?.model_variants ?? {}), [model.id]: variantId },
    });
  };

  const start = () => {
    download.mutate(
      { id: model.id, variant: target?.id },
      { onSuccess: (ref) => setJob(model.id, ref.job_id) },
    );
  };
  // A non-commercial licence still asks first; the panel's dialog is where
  // that acknowledgement lives, and its download uses the chosen variant.
  const request = () => (model.license.commercial === "no" ? open(model.id, "download") : start());
  const stop = (removePartial: boolean) => abort.mutate({ id: model.id, removePartial });

  return (
    <li className="group relative">
      <div
        className="pointer-events-none absolute inset-0 transition-colors group-hover:bg-muted/50"
        aria-hidden="true"
      />
      <button
        type="button"
        onClick={() => open(model.id)}
        className="focus-visible:ring-ring absolute inset-0 z-0 outline-none focus-visible:ring-2 focus-visible:ring-inset"
        aria-label={`${model.name}：查看详情`}
      />
      <div className="pointer-events-none relative flex items-center gap-3 px-3 py-2.5 @sm:px-4">
        <ModelMark vendor={model.vendor} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium">{model.name}</span>
            {!entry.verified && entry.source !== "custom" && <UnverifiedTag />}
            {model.local_dir != null && (
              <span
                className="readout text-muted-foreground shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px]"
                title={model.local_dir}
              >
                本地
              </span>
            )}
            <LicenseChip license={model.license} className="hidden @xl:inline-flex" />
          </div>
          {uses.length > 0 && (
            <div className="text-muted-foreground mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-xs">
              <span className="text-muted-foreground/60">Best for</span>
              <span className="flex flex-wrap items-baseline gap-x-1">
                {uses.map((label, i) => (
                  <span key={label} className="flex items-baseline gap-1">
                    {i > 0 && (
                      <span aria-hidden="true" className="text-muted-foreground/40">
                        ·
                      </span>
                    )}
                    <span className="text-foreground/80">{label}</span>
                  </span>
                ))}
              </span>
            </div>
          )}
          <div className="text-muted-foreground mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs">
            <span className="truncate">{model.vendor}</span>
            <span aria-hidden="true">·</span>
            <span className="readout" title={nativePrimary ? "yue2.cpp 的权重（含 VAE）" : target?.size_bytes ? "这个版本的文件大小" : "估算显存占用"}>
              {target?.size_bytes ? null : (
                <CpuIcon className="mr-0.5 inline size-3 align-[-1px]" aria-hidden="true" />
              )}
              {nativePrimary ? `${formatBytes(nativePkg.bytes_total)} · yue2.cpp` : sizeLabel}
            </span>
            {!nativePrimary && (
              <>
                <span aria-hidden="true">·</span>
                <span
                  title={
                    entry.mirror
                      ? `两个下载源都有（当前用 ${SOURCE_LABEL[entry.download_source ?? "modelscope"]}），按上面的「下载源」选`
                      : `只在一边发布，固定用 ${SOURCE_LABEL[entry.download_source ?? "modelscope"]} 下载`
                  }
                >
                  下载源 {sourceLabel}
                  {entry.mirror && <span className="text-muted-foreground/70">·双源</span>}
                </span>
              </>
            )}
            <span aria-hidden="true" className="@md:hidden">·</span>
            <RowStatus
              downloading={downloading}
              anyOnDisk={anyOnDisk}
              usable={usable}
              needsRuntime={needsRuntime}
              paused={resume}
              hasVariants={variants.length > 0}
              className="@md:hidden"
            />
          </div>

          {nativePkg && <NativePackageRow pkg={nativePkg} compact nativeOnly={model.native_only} />}
          {model.mix && <ModelMixInline modelId={model.id} />}
          {model.mix && (
            <ModelMixDeleteDialog
              modelId={model.id}
              modelName={model.name}
              open={mixDeleteOpen}
              onOpenChange={setMixDeleteOpen}
            />
          )}
          {nativePkg && (
            <NativePackageDeleteDialog
              pkg={nativePkg}
              open={nativeDeleteOpen}
              onOpenChange={setNativeDeleteOpen}
            />
          )}

          {variants.length > 0 && !model.mix && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {variants.map((variant) => (
                <button
                  key={variant.id}
                  type="button"
                  role="radio"
                  aria-checked={(picked ?? inUse)?.id === variant.id}
                  onClick={() => choose(variant.id)}
                  title={`${variant.label}${variant.size_bytes ? ` · ${formatBytes(variant.size_bytes)}` : ""}${variant.on_disk ? " · 已下载" : ""}${variant.in_use ? " · 正在使用" : ""}`}
                  className={cn(
                    "pointer-events-auto relative z-10 flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs transition-colors",
                    (picked ?? inUse)?.id === variant.id
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border text-muted-foreground hover:border-border-strong/60 hover:text-foreground",
                  )}
                >
                  <span className="readout">{variant.label}</span>
                  {variant.size_bytes !== null && (
                    <span className="text-muted-foreground text-[10px]">
                      {formatBytes(variant.size_bytes)}
                    </span>
                  )}
                  {variant.on_disk && <CheckCircle2Icon className="text-ok size-3" aria-hidden="true" />}
                </button>
              ))}
              {anyOnDisk && (
                <span className="text-muted-foreground/80 text-[11px]">
                  已下载：
                  {variants
                    .filter((v) => v.on_disk)
                    .map((v) => v.label)
                    .join("、")}
                </span>
              )}
              {stale && picked && inUse && (
                <span className="text-warn text-[11px]">
                  选中的 {picked.label} 还没下载，现在用 {inUse.label}
                </span>
              )}
            </div>
          )}

          {downloading && (
            <div className="mt-1.5">
              <div className="text-muted-foreground mb-1 flex items-center justify-between gap-2 text-xs">
                <span className="truncate">{job?.message ?? busyLabel}</span>
                <span className="readout shrink-0">{progressPct}%</span>
              </div>
              <Progress value={progressPct} />
            </div>
          )}
          {!downloading && resume && (
            <p className="text-warn mt-0.5 text-xs">
              已暂停：点「继续下载」接着下，不用从头来。
            </p>
          )}
          {!downloading && model.download_failure && (
            <p className="text-danger mt-0.5 truncate text-xs">
              上次下载失败：{model.download_failure.title}
            </p>
          )}
          {!downloading && model.local_error != null && (
            <p className="text-danger mt-0.5 line-clamp-2 text-xs" title={model.local_error}>
              {model.local_error}
            </p>
          )}
        </div>
        <div className="hidden shrink-0 @md:block">
          <RowStatus
            downloading={downloading}
            anyOnDisk={anyOnDisk}
            usable={usable}
            needsRuntime={needsRuntime}
            paused={resume}
            hasVariants={variants.length > 0}
          />
        </div>
        <div className="pointer-events-auto z-10 flex shrink-0 items-center gap-1.5">
          {canDownload &&
            (nativePkg ? nativePkg.installed || model.audio_weights_on_disk === true : anyOnDisk) &&
            !downloading &&
            model.local_dir == null && (
            <Button
              size="icon-sm"
              variant="ghost"
              className="text-muted-foreground hover:text-danger"
              aria-label={`移除 ${model.name} 的权重`}
              title="移除权重（会先确认）"
              onClick={() =>
                model.mix
                  ? setMixDeleteOpen(true)
                  : nativePkg
                    ? setNativeDeleteOpen(true)
                    : open(model.id, "delete")
              }
            >
              <Trash2Icon />
            </Button>
          )}
          {downloading ? (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => stop(false)}
                disabled={abort.isPending}
                title="暂停：已下载的部分保留，下次从这里接着下"
              >
                <PauseIcon />
                暂停
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-muted-foreground hover:text-danger"
                onClick={() => stop(true)}
                disabled={abort.isPending}
                title="取消：停止下载并删除已下载的部分"
              >
                <XIcon />
                取消
              </Button>
            </>
          ) : canDownload && needsDownload && model.local_dir == null && !nativePrimary ? (
            <Button size="sm" variant="outline" onClick={request} disabled={download.isPending}>
              <DownloadIcon />
              {resume
                ? "继续下载"
                : variants.length && target
                  ? `下载 ${target.label}`
                  : "下载"}
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** The row's state, in the same LED language as the rest of the app. A model
 *  with variants is "installed" as soon as one of them can be loaded — the
 *  server says which one that is (`in_use`), because the weights lookup falls
 *  back to another quant when the pick names a version that is not here. */
function RowStatus({
  downloading,
  anyOnDisk,
  usable,
  needsRuntime,
  paused,
  hasVariants,
  className,
}: {
  downloading: boolean;
  anyOnDisk: boolean;
  usable: boolean;
  needsRuntime: boolean;
  paused: boolean;
  hasVariants: boolean;
  className?: string;
}) {
  const label = downloading
    ? "下载中"
    : needsRuntime
      ? "需引擎"
    : !hasVariants
      ? anyOnDisk
        ? "已安装"
        : paused
          ? "已暂停"
          : "未安装"
      : usable
        ? "已安装"
        : paused
          ? "已暂停"
          : "未安装";
  const led = downloading || paused
    ? "text-warn"
    : needsRuntime
      ? "text-warn"
      : usable || (!hasVariants && anyOnDisk)
      ? "text-ok"
      : "";
  return (
    <span
      className={cn(
        "text-muted-foreground inline-flex items-center gap-1.5 text-xs whitespace-nowrap",
        className,
      )}
    >
      <span
        className={cn("sb-led size-1.5", led)}
        data-off={label === "未安装" || undefined}
        data-live={downloading || undefined}
        aria-hidden="true"
      />
      {label}
    </span>
  );
}

/**
 * 引擎模型: the audio.cpp runtime itself.
 *
 * One engine, one row: what resolved (a managed install, AUDREAM_AUDIOCPP_BIN,
 * or a copy on PATH), which backend, and the install/update action. GitHub is
 * where it comes from, so the download source above deliberately does not
 * apply — a mirror of model weights is not a mirror of release binaries.
 *
 * Below the row, the way in when this machine cannot reach GitHub at all: the
 * release page, the same page through the built-in accelerator, its asset
 * links when GitHub *can* be asked (each already accelerated), and the folder
 * a build downloaded by hand goes into — because "download it with your
 * accelerator, then go find where it goes" is the step that leaves people
 * stuck.
 */
function EnginePanel() {
  const qc = useQueryClient();
  const { data: runtime, isLoading } = useAudioCppRuntime();
  const { data: settings } = useSettings();
  const { save } = useSettingSave();
  const install = useAudioCppEngineInstall();
  const release = useAudioCppRelease();
  const [jobId, setJobId] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  /** The release links and manual-install folders are reference material, not
   *  the everyday action: the row above is the install surface, and these open
   *  only when that is not enough. Closed by default. */
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [prefixDraft, setPrefixDraft] = useState<string | null>(null);
  /** Asking GitHub is its own step, and a slow one on a blocked host. */
  const [checking, setChecking] = useState(false);
  /** What the check found. `warn` is "could not ask", which is not the same
   *  answer as "already newest" and must not be shown as one. */
  const [notice, setNotice] = useState<{ kind: "info" | "warn"; text: string } | null>(null);
  /** The newer tag a check found. While it is set the button installs that
   *  exact version instead of re-checking — one click per step, no second
   *  silent download. */
  const [target, setTarget] = useState<string | null>(null);
  const { job, error: jobError, active: jobActive } = useJobStream(jobId);
  /** A job id the server no longer knows — the backend was restarted, say.
   *  Remembering it keeps the adoption effect below from picking the same dead
   *  id straight back up and showing 安装中 forever. */
  const lostJobId = useRef<string | null>(null);

  /** The saved accelerator prefix, normalized to end with exactly one "/" so
   *  `prefix + url` is always a working link. */
  const savedPrefix = normalizePrefix(settings?.accelerator_prefix ?? "");
  /** What links are actually built with, and what the download path uses: the
   *  saved prefix, or the one the app ships — never empty, because the whole
   *  point is that a machine which cannot reach github.com still installs. */
  const prefix = runtime?.accelerator || savedPrefix || BUILT_IN_ACCELERATOR;

  const savePrefix = () => {
    if (prefixDraft === null) return;
    const next = normalizePrefix(prefixDraft);
    setPrefixDraft(null);
    if (next === savedPrefix) return;
    save("engine-accelerator", { accelerator_prefix: next });
    // The panel draws its links from what the server resolved, so it has to
    // be asked again — otherwise the row would keep showing the old prefix
    // until the page is reloaded.
    void qc.invalidateQueries({ queryKey: qk.audiocppRuntime });
  };

  useEffect(() => {
    if (!job) return;
    if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
      void qc.invalidateQueries({ queryKey: qk.audiocppRuntime });
      // Whatever the outcome, the next click has to ask again: the version on
      // disk changed, and a stale "更新到 v0.9.7" over a finished install is a
      // button that lies.
      setTarget(null);
      if (job.status === "done") {
        setNotice({ kind: "info", text: `引擎就绪：${job.message || "安装完成"}。旧版本已清理。` });
      }
    }
  }, [job, qc]);

  /** Ask before downloading. This is the whole point of the button: a machine
   *  already on the newest tag gets an answer, not a 300 MB download. */
  const checkForUpdate = async (): Promise<void> => {
    setChecking(true);
    setNotice(null);
    setTarget(null);
    try {
      const status = await api.getAudioCppEngineUpdate();
      if (status.latest === null) {
        setNotice({
          kind: "warn",
          text: `无法确认最新版本（${status.error ?? "连不上 GitHub"}）。要用加速链接或「重新安装最新版」，点右边这个按钮。`,
        });
        return;
      }
      if (!status.update_available) {
        setNotice({
          kind: "info",
          text: `已是最新版本 ${status.installed ?? runtime?.engine.version ?? status.latest}，不需要下载。`,
        });
        return;
      }
      setNotice({
        kind: "info",
        text: `有新版本 ${status.latest}（当前 ${status.installed ?? "未知"}）。点「更新到 ${status.latest}」开始下载。`,
      });
      setTarget(status.latest);
    } catch (error) {
      setNotice({ kind: "warn", text: `检查更新失败：${errorMessage(error)}` });
    } finally {
      setChecking(false);
    }
  };

  // An install outlives this panel: switching tabs unmounts it, the job keeps
  // running on the server, and the id only lived in component state — so the
  // page came back reading 「安装」 while the download it started was still
  // going. The runtime reports the active job; adopt it and the progress bar
  // (and the job stream) come back with the page.
  const runningJobId = runtime?.engine_job_id ?? null;
  useEffect(() => {
    if (!runningJobId || runningJobId === jobId) return;
    if (runningJobId === lostJobId.current) return;
    setJobId(runningJobId);
  }, [runningJobId, jobId]);

  // The stream says the job is gone (the server was restarted mid-install):
  // stop claiming 安装中 and ask the runtime again, so the panel shows what is
  // actually on disk instead of a bar that never moves.
  useEffect(() => {
    if (!jobError || !jobId) return;
    lostJobId.current = jobId;
    setJobId(null);
    void qc.invalidateQueries({ queryKey: qk.audiocppRuntime });
  }, [jobError, jobId, qc]);

  const copy = (value: string) => {
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(value);
        window.setTimeout(() => setCopied((current) => (current === value ? null : current)), 1500);
      })
      // Clipboard refused (permissions, insecure context): nothing to undo.
      .catch(() => {});
  };

  if (isLoading || !runtime) {
    return (
      <ListShell>
        <li className="text-muted-foreground px-4 py-6 text-sm">正在读取引擎信息…</li>
      </ListShell>
    );
  }

  const engine = runtime.engine;
  // `jobActive` rather than the job's status: on the way back to this page the
  // id is known before the first event arrives, and the button should already
  // read 安装中 — that gap is exactly the 「点了又变回下载」 the user saw.
  const installing = jobActive;
  const progressPct = Math.round((job?.progress ?? 0) * 100);
  const sourceLabel =
    engine.source === "managed"
      ? "内置安装"
      : engine.source === "env"
        ? "环境变量指定"
        : engine.source === "path"
          ? "PATH 中找到"
          : "未找到";
  const recommended = (release.data?.assets ?? []).filter((asset) => asset.recommended);
  const releasePage = runtime.release_page;
  /** The release page through the accelerator: what to open in a browser when
   *  the app's own download is too slow. Built from the release page itself,
   *  so it works even when GitHub cannot be reached to ask for asset names. */
  const acceleratedPage = prefix + releasePage;
  /** Where a build downloaded by hand goes: one folder per version under this
   *  root, each holding `audiocpp_cli.exe`. */
  const dropDir = runtime.install_root;

  return (
    <div className="space-y-3">
      <ListShell>
        <li className="flex items-center gap-3 px-3 py-3 @sm:px-4">
          <span className="bg-muted text-muted-foreground ring-border flex size-9 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset">
            <HardDriveIcon className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="text-sm font-medium">audio.cpp</span>
              <span className="readout text-muted-foreground text-xs">
                {engine.version ?? (engine.installed ? "外部二进制" : "未安装")}
              </span>
              {engine.backend && (
                <span className="readout text-muted-foreground text-xs">
                  <CpuIcon className="mr-0.5 inline size-3 align-[-1px]" aria-hidden="true" />
                  {engine.backend}
                </span>
              )}
              {engine.cuda_backend === false && (
                <span className="text-danger text-xs">CPU 版（没有 CUDA 后端）</span>
              )}
            </div>
            <p className="text-muted-foreground mt-0.5 truncate text-xs">
              {engine.installed ? (
                <>
                  {sourceLabel}
                  {engine.path && <span className="readout"> · {engine.path}</span>}
                </>
              ) : (
                "没有找到 audiocpp_cli。装一个，下面这些模型才有东西可跑。"
              )}
            </p>
            {engine.cuda_backend === false && (
              <p className="text-danger mt-0.5 text-xs leading-relaxed">
                这个引擎包只有 CPU 后端：它不会用显卡，跑起来很慢。想用显卡就在上面点「重新安装」
                （会按显卡挑 CUDA 包）；没有 NVIDIA 显卡的话，这就是最快的方式。
              </p>
            )}
            {installing && (
              <div className="mt-1.5">
                <div className="text-muted-foreground mb-1 flex items-center justify-between gap-2 text-xs">
                  <span className="truncate">{job?.message ?? "安装 audio.cpp"}</span>
                  <span className="readout shrink-0">{progressPct}%</span>
                </div>
                <Progress value={progressPct} />
              </div>
            )}
            {!installing && job?.status === "error" && (
              <p className="text-danger mt-0.5 line-clamp-2 text-xs" title={job.error ?? job.message ?? undefined}>
                安装失败：{job.error ?? job.message}
              </p>
            )}
            {!installing && notice && (
              <p
                className={cn(
                  "mt-0.5 line-clamp-3 text-xs",
                  notice.kind === "warn" ? "text-danger" : "text-muted-foreground",
                )}
                title={notice.text}
              >
                {notice.text}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant={engine.installed ? "outline" : "default"}
              disabled={installing || install.isPending || checking}
              onClick={() => {
                // Not installed: nothing to compare against, so install. A
                // check that found a newer tag: install exactly that one.
                // Otherwise: ask first — the old behaviour downloaded on the
                // first click whether or not there was anything newer.
                if (!engine.installed || target) {
                  install.mutate(target ?? undefined, {
                    onSuccess: (ref) => setJobId(ref.job_id),
                  });
                  return;
                }
                void checkForUpdate();
              }}
            >
              <DownloadIcon />
              {installing
                ? "安装中…"
                : checking
                  ? "检查中…"
                  : !engine.installed
                    ? "安装"
                    : target
                      ? `更新到 ${target}`
                      : "检查更新"}
            </Button>
            {engine.installed && !installing && notice?.kind === "warn" && (
              <Button
                size="sm"
                variant="ghost"
                disabled={install.isPending}
                onClick={() => install.mutate(undefined, { onSuccess: (ref) => setJobId(ref.job_id) })}
                title="不比对版本，直接重新下载最新发布版"
              >
                重新安装
              </Button>
            )}
          </div>
        </li>
        {(runtime.installed_versions ?? []).length > 0 && (
          <li className="text-muted-foreground px-3 py-2.5 text-xs @sm:px-4">
            引擎目录里已有的版本：
            {(runtime.installed_versions ?? []).map((v) => (
              <span key={v} className="readout text-foreground ml-1 rounded bg-muted px-1 py-0.5">
                {v}
              </span>
            ))}
          </li>
        )}
      </ListShell>

      <Collapsible open={downloadOpen} onOpenChange={setDownloadOpen}>
        <CollapsibleTrigger asChild>
          <Button
            variant="outline"
            className="h-9 w-full justify-start gap-2 rounded-xl px-3 text-[13px] font-medium"
          >
            <ChevronDownIcon
              className={cn("transition-transform", downloadOpen && "rotate-180")}
            />
            {downloadOpen
              ? "Hide download links and manual install"
              : "Download links and manual install"}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-3">
          <p className="text-muted-foreground px-1 text-xs leading-relaxed">
            引擎从 audio.cpp 的 GitHub Releases 下载，不受上面的「下载源」影响——那是模型权重的镜像。加速站是内置的（gh-proxy.com），「安装」按钮直连失败时自己会走它；下面也给了下载地址和加速地址，下载太慢就自己下，放哪儿下面写着。
          </p>
          <section className="border-border bg-card rounded-xl border p-3 @sm:p-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-sm font-medium">下载地址</span>
          <code className="readout text-muted-foreground min-w-0 flex-1 truncate text-xs" title={releasePage}>
            {releasePage}
          </code>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => copy(releasePage)}>
            {copied === releasePage ? <CheckIcon /> : <CopyIcon />}
            {copied === releasePage ? "已复制" : "复制"}
          </Button>
        </div>

        {/* The accelerator is a prefix on the github.com URL (gh-proxy style:
            `https://gh-proxy.com/https://github.com/…`). It is built in and the
            install button uses it without being asked; it is shown here so it
            can be copied into a browser when the app's own download is slow. */}
        <div className="mt-2 flex min-w-0 items-center gap-2">
          <span className="text-muted-foreground shrink-0 text-xs">加速地址</span>
          <code className="readout min-w-0 flex-1 truncate text-xs" title={prefix}>
            {prefix}
          </code>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => copy(prefix)}>
            {copied === prefix ? <CheckIcon /> : <CopyIcon />}
            {copied === prefix ? "已复制" : "复制"}
          </Button>
        </div>
        <p className="text-muted-foreground mt-1 text-xs">
          「安装」按钮先直连 GitHub，连不上（或太慢）就自动改走这个加速站，不用填任何东西；下面每个包也直接给出加速后的链接。
        </p>

        {release.isPending ? (
          <p className="text-muted-foreground mt-2 text-xs">正在向 GitHub 询问最新版本…</p>
        ) : release.data ? (
          <div className="mt-2 space-y-1.5">
            <p className="text-muted-foreground text-xs">
              {release.data.tag} · 这台机器要装的包：
            </p>
            {recommended.map((asset) => {
              // The accelerated form is the link worth copying: this is the
              // machine that reaches GitHub poorly or not at all.
              const accelerated = prefix + asset.url;
              return (
                <div
                  key={asset.name}
                  className="bg-muted/40 flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5"
                >
                  <code className="readout min-w-0 flex-1 truncate text-xs" title={accelerated}>
                    {accelerated}
                  </code>
                  {asset.size !== null && (
                    <span className="readout text-muted-foreground shrink-0 text-xs">
                      {formatBytes(asset.size)}
                    </span>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="shrink-0"
                    onClick={() => copy(accelerated)}
                  >
                    {copied === accelerated ? "已复制" : "复制加速链接"}
                  </Button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="mt-2 space-y-1">
            {/* The server's own words (English, and usually a fetch error) are
                kept as the tooltip: the sentence below says the only thing
                that matters, which is what to do next. */}
            <p
              className="text-muted-foreground text-xs"
              title={release.error instanceof Error ? release.error.message : undefined}
            >
              这台机器连不上 GitHub，软件读不到包名。在浏览器里打开下面这个加速过的 release 页面，挑 Windows 的包（cuda 或 cpu）下载就行。
            </p>
            <div className="bg-muted/40 flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5">
              <code className="readout min-w-0 flex-1 truncate text-xs" title={acceleratedPage}>
                {acceleratedPage}
              </code>
              <Button
                size="sm"
                variant="ghost"
                className="shrink-0"
                onClick={() => copy(acceleratedPage)}
              >
                {copied === acceleratedPage ? "已复制" : "复制加速链接"}
              </Button>
            </div>
          </div>
        )}

        {/* Optional, and it has a save button: typed text used to sit there
            unsaved with nothing to press — which reads as broken. */}
        <div className="mt-3 flex min-w-0 items-center gap-2">
          <span className="text-muted-foreground shrink-0 text-xs">换个加速站</span>
          <Input
            value={prefixDraft ?? savedPrefix}
            placeholder={BUILT_IN_ACCELERATOR}
            className="readout h-8 min-w-0 flex-1 text-xs"
            onChange={(event) => setPrefixDraft(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && savePrefix()}
          />
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            disabled={prefixDraft === null || normalizePrefix(prefixDraft) === savedPrefix}
            onClick={savePrefix}
          >
            保存
          </Button>
        </div>
        <p className="text-muted-foreground mt-1 text-xs">
          留空就是内置的 <code className="readout">{BUILT_IN_ACCELERATOR}</code>，填了这一行就换成你填的。
        </p>

        <div className="border-border mt-3 border-t pt-3">
          <p className="text-sm font-medium">下载太慢的话，自己下</p>
          <p className="text-muted-foreground mt-1 text-xs">
            所有引擎都在下面这个目录里，一个引擎一个子文件夹（<code className="readout">audiocpp</code>、
            <code className="readout">llama</code>、<code className="readout">yue2-cpp</code>、
            <code className="readout">hotstep</code>…）。audio.cpp 的每个版本放进{" "}
            <code className="readout">audiocpp</code> 里，文件夹名就是版本号（例如{" "}
            <code className="readout">v0.9.7</code>），把 zip 里的{" "}
            <code className="readout">audiocpp_cli.exe</code> 解进去；CUDA 版再把 cudart 那个包里的
            dll 一起放进去。回到这一页刷新，就是「内置安装」。
          </p>
          <div className="bg-muted/40 mt-2 flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5">
            <code className="readout min-w-0 flex-1 truncate text-xs" title={dropDir}>
              {dropDir}
            </code>
            <Button size="sm" variant="ghost" className="shrink-0" onClick={() => copy(dropDir)}>
              {copied === dropDir ? "已复制" : "复制路径"}
            </Button>
          </div>
          {runtime.engines_root && (
            <div className="bg-muted/40 mt-1 flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5">
              <span className="text-muted-foreground shrink-0 text-xs">引擎目录</span>
              <code
                className="readout min-w-0 flex-1 truncate text-xs"
                title={runtime.engines_root}
              >
                {runtime.engines_root}
              </code>
              <Button
                size="sm"
                variant="ghost"
                className="shrink-0"
                onClick={() => copy(runtime.engines_root!)}
              >
                {copied === runtime.engines_root ? "已复制" : "复制路径"}
              </Button>
            </div>
          )}
        </div>
          </section>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

/**
 * The accelerator Audream ships with. Same string as `DEFAULT_ACCELERATOR` in
 * server/src/models/releaseInstall.ts: the server uses it whenever a direct
 * request to GitHub fails, and this panel shows the links it produces.
 */
const BUILT_IN_ACCELERATOR = "https://gh-proxy.com/";

/**
 * A user-typed accelerator prefix, normalized so `prefix + url` is a link:
 * trimmed, `https://` added when the scheme is missing, and exactly one
 * trailing slash. "" stays "" (the built-in default is used instead).
 */
function normalizePrefix(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, "") + "/";
}
