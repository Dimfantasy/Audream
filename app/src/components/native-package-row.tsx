/**
 * The native engine's own weight package, offered where the model is.
 *
 * The engine binary can ship with the app; these gigabytes cannot. Without them
 * the model still renders on audio.cpp — it just cannot plan or keep a score —
 * so the row only appears while the files are missing, and leaves once they
 * land. It lives here rather than inside one form because two places need it:
 * the music composer (under the engine choice) and the model's own detail
 * panel, which is where "install this model" actually happens.
 *
 * The hub publishes the same backbone at three precisions (BF16 … Q6_K), and
 * which one fits is a VRAM question, not a taste one: 7.2 GB of BF16 on a 7 GB
 * card simply does not run. So the picker is part of the row — it chooses what
 * to download and what the engine loads.
 */

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { DownloadIcon, LinkIcon } from "@/lib/icons";
import { useJobStream } from "@/hooks/use-job-stream";
import { api, type Model } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { qk, useUpdateSettings } from "@/lib/queries";
import { cn } from "@/lib/utils";

export function NativePackageRow({
  pkg,
  compact = false,
  always = false,
  nativeOnly = false,
}: {
  pkg: NonNullable<Model["native_package"]>;
  /** One line, no card: for use inside a model list row, where this *is* the
   *  model's own download rather than a second thing to install. */
  compact?: boolean;
  /** Keep the card even when everything is installed — the detail panel is
   *  where the quant can be switched, so it must still be there. */
  always?: boolean;
  /** The model runs on this engine only, so "audio.cpp still renders it" is
   *  not true and must not be offered as an alternative. */
  nativeOnly?: boolean;
}) {
  const qc = useQueryClient();
  const [jobId, setJobId] = useState<string | null>(pkg.active_job_id ?? null);
  const [links, setLinks] = useState("");
  const [showLinks, setShowLinks] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const { job } = useJobStream(jobId);
  const saveSettings = useUpdateSettings();

  const backbones = pkg.backbones ?? [];
  const installed = backbones.find((b) => b.present) ?? null;
  const chosenId = draft ?? pkg.selected ?? installed?.id ?? backbones[0]?.id ?? null;
  const chosen = backbones.find((b) => b.id === chosenId) ?? null;
  /** The VAE is one file whatever the backbone is; the row's size is "what a
   *  download of this quant would cost". */
  const vaeBytes = pkg.files.find((file) => /Vae/i.test(file.name))?.bytes ?? 0;
  const chosenBytes = chosen ? chosen.bytes + vaeBytes : pkg.bytes_total;

  const start = useMutation({
    // With links pasted, the server fetches exactly those (through whatever
    // accelerator the user has); without, it uses the hub the download source
    // names, with hf-mirror behind it.
    mutationFn: ({ urls, backbone }: { urls?: string[]; backbone?: string }) =>
      api.downloadNativePackage(urls, backbone),
    onSuccess: (ref) => {
      setJobId(ref.job_id);
      setShowLinks(false);
    },
  });
  const stop = useMutation({
    // `false` pauses: the `.part` stays and the next download resumes from
    // there. `true` throws the bytes away. Both were reachable from the
    // downloads queue but only cancel was reachable here, so the same transfer
    // stopped from this row always lost its progress.
    mutationFn: (removePartial: boolean) => api.abortNativePackageDownload(removePartial),
    onSuccess: () => setJobId(null),
  });

  /** Remember the pick: it is what the engine loads on the next run, and what
   *  the download fetches while nothing of it is on disk. */
  const choose = (id: string) => {
    setDraft(id);
    // The patch type is the literal union the server's schema accepts; the row
    // only ever offers ids that came from that same list.
    const backbone = id as "bf16" | "q8_0" | "q6_k";
    saveSettings.mutate(
      { yue2_native_backbone: backbone },
      { onSuccess: () => void qc.invalidateQueries({ queryKey: qk.models }) },
    );
  };

  useEffect(() => {
    // A download started from another row (the compact one in the list) or
    // before this component mounted: the server knows the job, so pick it up
    // instead of showing an idle "下载" next to a running transfer.
    if (!jobId && pkg.active_job_id) setJobId(pkg.active_job_id);
  }, [pkg.active_job_id, jobId]);

  useEffect(() => {
    if (!job || job.id !== jobId) return;
    if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
      setJobId(null);
      // The package's state rides on the model record (`native_package`), so
      // this is what makes the row disappear — and the model turn "installed"
      // — once the last file lands.
      void qc.invalidateQueries({ queryKey: qk.models });
    }
  }, [job, jobId, qc]);

  // In the composer and the detail panel this is an install prompt: once the
  // files are here it has nothing left to say and goes away. In a model row it
  // is the model's identity — that row must keep naming the weights it runs on,
  // installed or not — so `compact` never hides.
  const present = backbones.filter((backbone) => backbone.present);
  if (pkg.installed && present.length <= 1 && !compact && !always) return null;
  const running = jobId !== null && job?.status !== "error" && job?.status !== "cancelled";
  const needsFetch = chosen === null || !chosen.present;
  const percent = Math.round((job?.progress ?? 0) * 100);
  const transferred = Math.round((job?.progress ?? 0) * chosenBytes);
  const pasted = links.split(/\s+/).filter(Boolean);

  return (
    <div
      className={cn(
        compact
          ? // Inside a model row: one line, no card of its own — the row is
            // where "download this model" happens, so this has to read as that
            // row's own download rather than a second, unrelated one.
            "pointer-events-auto relative z-10 mt-1.5 flex flex-wrap items-center gap-1.5"
          : "border-border/60 bg-muted/25 space-y-1.5 rounded-xl border px-3 py-2",
      )}
    >
      <div className={cn("flex flex-wrap items-center gap-2", compact && "w-full")}>
        <span className={cn("font-medium", compact ? "text-[11px]" : "text-xs")}>
          {compact ? "yue2.cpp 权重" : "yue2.cpp 权重包"}
        </span>
        <span className="readout text-muted-foreground text-xs">{formatBytes(chosenBytes)}</span>
        {running ? (
          <>
            <Progress value={percent} className="h-1.5 min-w-24 flex-1" />
            {/* The byte count next to the percentage: 312 MB of 7.2 GB still
                rounds to 4%, but it visibly moves, which is the difference
                between "slow" and "stuck at 0". */}
            <span className="readout text-xs tabular-nums">
              {percent}% · {formatBytes(transferred)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => stop.mutate(false)}
              disabled={stop.isPending}
              title="停下，已下的部分留着，下次接着下"
            >
              暂停
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => stop.mutate(true)}
              disabled={stop.isPending}
              title="停下并删掉已下的部分"
            >
              取消
            </Button>
          </>
        ) : (
          <>
            {needsFetch ? (
              <Button
                size="sm"
                variant="outline"
                className="ml-auto"
                onClick={() =>
                  start.mutate({ urls: pasted.length ? pasted : undefined, backbone: chosenId ?? undefined })
                }
                disabled={start.isPending}
              >
                <DownloadIcon /> 下载
              </Button>
            ) : compact ? (
              <span className="text-ok ml-auto text-[11px]">已下载</span>
            ) : (
              <span className="text-muted-foreground ml-auto text-xs">引擎用这个精度</span>
            )}
            {!compact && (
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={showLinks}
                onClick={() => setShowLinks((open) => !open)}
              >
                <LinkIcon /> 加速链接
              </Button>
            )}
          </>
        )}
      </div>

      {backbones.length > 0 && !running && (
        <div className="flex min-w-0 items-center gap-2">
          {!compact && <span className="text-muted-foreground shrink-0 text-xs">精度</span>}
          <Select value={chosenId ?? undefined} onValueChange={choose}>
            <SelectTrigger
              className={cn("min-w-0 flex-1 text-xs", compact ? "h-7" : "h-8")}
              aria-label="主干精度"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {backbones.map((backbone) => (
                <SelectItem key={backbone.id} value={backbone.id} className="text-xs">
                  {backbone.label} · {formatBytes(backbone.bytes + vaeBytes)} · 显存 {backbone.vram}
                  {backbone.present ? " · 已下载" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {!compact && (
        <p className="text-muted-foreground text-xs leading-relaxed">
          {nativeOnly
            ? "yue2.cpp 专用引擎自己的权重（主干 + VAE）。这个模型只跑 yue2.cpp，装好才能生成歌曲并拿回乐谱。精度越低越省显存，音质略降。"
            : "yue2.cpp 专用引擎自己的权重（主干 + VAE），和 audio.cpp 的量化权重不是一套。装好才能用 yue2.cpp 生成并拿回乐谱；不装也行，audio.cpp 照样能生成，只是没有乐谱、不能按乐谱重奏。精度越低越省显存，音质略降。"}
        </p>
      )}
      {running && job?.message && (
        <p className="text-muted-foreground readout truncate text-xs" title={job.message}>
          {job.message}
        </p>
      )}
      {!compact && !pkg.engine_binary && (
        <p className="text-danger text-xs">
          这台机器上没有 yue2.cpp 引擎本体（yue-server.exe，应在安装目录的 tools\yue2-cpp 下），只下权重它也跑不起来。
        </p>
      )}
      {!compact && showLinks && !running && (
        <>
          <p className="text-muted-foreground text-xs">
            一行一个直链：一个主干（BF16 / Q8_0 / Q6_K 任选一个）加 YuE2-Vae-F32.gguf，加速前缀接在
            huggingface.co 或 modelscope.cn 的地址前面。
          </p>
          <Textarea
            value={links}
            onChange={(event) => setLinks(event.target.value)}
            placeholder={
              "https://你的加速前缀/https://huggingface.co/Serveurperso/YuE2-GGUF/resolve/main/YuE2-3B-Q8_0.gguf\nhttps://你的加速前缀/https://huggingface.co/Serveurperso/YuE2-GGUF/resolve/main/YuE2-Vae-F32.gguf"
            }
            aria-label="File links"
            className="min-h-16 w-full font-mono text-xs"
          />
        </>
      )}
      {job?.status === "error" && (
        <p className="text-destructive w-full text-xs whitespace-pre-wrap">{job.error ?? "下载失败"}</p>
      )}
    </div>
  );
}
