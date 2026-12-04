/**
 * 提示词助手（本地模式）的模型面板：跑的是 llama-server（llama.cpp），
 * 权重是三档 Qwen3 GGUF。这里把「装引擎 / 选哪档 / 下了没有」讲清楚，
 * 并给出下载按钮 —— 之前只写了一句「去模型页装」，用户根本找不到。
 *
 * 下载走 HF 与魔搭双源（魔搭有官方同款仓库），进度来自任务流。
 *
 * 之前这里只有按钮没有状态：点「Install engine」后按钮禁用了，但页面上
 * 什么都不动 —— 后台其实在拉几十 MB，看起来像没反应。现在按钮变成进度
 * 条 + 取消，和模型下载各自记自己的 job id。
 *
 * 那个 job id 现在从下载队列（`useDownloadRow` / `GET /api/downloads`）里
 * 认领，而不是只存在组件状态里：切到别的页面再回来，状态还在、进度还在，
 * 下完或失败也还知道是哪一档 —— 以前一离开这一页，那行就退回「下载」，
 * 而后台其实还在拉。
 */

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { DownloadIcon, RotateCcwIcon } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/format";
import type { LlmStatus } from "@/lib/api";
import { useJobStream } from "@/hooks/use-job-stream";
import {
  useCancelJob,
  useDownloads,
  useLlmEngineInstall,
  useLlmEngineUninstall,
  useLlmModelDelete,
  useLlmModelDownload,
  useLlmStatus,
  useRetryDownload,
  useStopDownload,
  qk,
} from "@/lib/queries";
import { DeleteButton } from "@/components/delete-button";

export function LlmModelsPanel({ status }: { status: LlmStatus }) {
  // 自己再取一次，带轮询：下完之后这里立刻能看到「已安装」。
  const live = useLlmStatus(4000);
  const current = live.data ?? status;
  const install = useLlmEngineInstall();
  const download = useLlmModelDownload();
  const retry = useRetryDownload();
  const deleteModel = useLlmModelDelete();
  const uninstallEngine = useLlmEngineUninstall();
  const cancel = useCancelJob();
  const stop = useStopDownload();
  const qc = useQueryClient();
  /** 队列里的提示词下载：引擎（subject 为 null）与模型各一条。 */
  const queue = useDownloads();
  /** 点下去到队列下一次轮询之间，先按这个 job 显示进度。 */
  const [engineEcho, setEngineEcho] = useState<string | null>(null);
  const [modelEcho, setModelEcho] = useState<{ job: string; model: string } | null>(null);

  const running = (queue.data?.active ?? []).filter((item) => item.kind === "llm");
  const settled = (queue.data?.recent ?? []).filter((item) => item.kind === "llm");
  const engineRunning = running.find((item) => item.subject === null) ?? null;
  const modelRunning = running.find((item) => item.subject !== null) ?? null;
  /** 引擎上一次没装完（暂停或失败），队列里还留着那条。 */
  const engineSettled = settled.find((item) => item.subject === null) ?? null;

  const engineJob = engineEcho ?? engineRunning?.id ?? null;
  // 队列已经接手这一次点击（同一条任务）之后就不必再回显它。
  const echo = modelEcho && (!modelRunning || modelRunning.id === modelEcho.job) ? modelEcho : null;
  const modelJob = echo?.job ?? modelRunning?.id ?? null;
  const engineStream = useJobStream(engineJob);
  const modelStream = useJobStream(modelJob);

  // 任务结束后刷新状态：装好的引擎、下好的模型都要在这一页立刻变成「已就绪」。
  useEffect(() => {
    const job = engineStream.job;
    if (!job || !engineJob) return;
    if (["done", "error", "cancelled"].includes(job.status)) {
      setEngineEcho(null);
      void qc.invalidateQueries({ queryKey: qk.llmStatus });
    }
  }, [engineStream.job, engineJob, qc]);

  useEffect(() => {
    const job = modelStream.job;
    if (!job || !modelJob) return;
    if (["done", "error", "cancelled"].includes(job.status)) {
      setModelEcho(null);
      void qc.invalidateQueries({ queryKey: qk.llmStatus });
    }
  }, [modelStream.job, modelJob, qc]);

  const enginePct = Math.round((engineStream.job?.progress ?? engineRunning?.progress ?? 0) * 100);
  const modelPct = Math.round((modelStream.job?.progress ?? modelRunning?.progress ?? 0) * 100);
  const engineBusy = engineJob !== null || install.isPending;
  const modelBusy = modelJob !== null || download.isPending;

  return (
    <div className="mt-2 space-y-2">
      {/* 引擎和模型排在同一列：引擎在最上面，先装它，再挑一个模型。
          引擎不再单独一行「说明 + 按钮」——那行里的按钮和这一行自己的
          按钮是同一个动作，看起来就像重复了一遍。 */}
      <p className="text-muted-foreground label-caps">运行时</p>
      <div className="border-border flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-xs font-medium">llama-server</span>
            <span className="text-muted-foreground text-[11px] tabular-nums">
              {current.engine.installed
                ? `llama.cpp ${current.engine.version ?? ""}${
                    current.engine.backend ? ` · ${current.engine.backend}` : ""
                  }`
                : "必要引擎"}
            </span>
          </div>
          <p className="text-muted-foreground mt-0.5 text-[11px] leading-relaxed">
            {current.engine.installed
              ? "已就绪；下面的模型按需下载一个即可。"
              : "提示词助手的必要引擎文件：先装好它，下面的模型再按需下载一个。"}
          </p>
          {engineJob && (
            <div className="mt-1 flex items-center gap-2">
              <Progress value={enginePct} className="h-1.5 w-24" />
              <span className="readout text-muted-foreground text-[11px] tabular-nums">
                {enginePct}% · {engineStream.job?.message || "下载中"}
              </span>
            </div>
          )}
          {engineStream.job?.status === "error" && (
            <p className="text-destructive mt-1 text-[11px] leading-relaxed">
              {engineStream.job.error ?? "引擎安装失败"}
            </p>
          )}
          {!current.engine.installed && !engineJob && engineSettled?.error && (
            <p className="text-destructive mt-1 text-[11px] leading-relaxed">{engineSettled.error}</p>
          )}
        </div>
        {engineJob ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-[11px]"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(engineJob)}
          >
            取消
          </Button>
        ) : current.engine.installed ? (
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground text-[11px]">已就绪</span>
            <DeleteButton
              label="卸载"
              title="删掉 llama-server 本体（模型权重会保留）"
              disabled={uninstallEngine.isPending}
              onConfirm={() => uninstallEngine.mutate()}
            />
          </div>
        ) : engineSettled ? (
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-[11px]"
            disabled={retry.isPending || install.isPending}
            title={engineSettled.status === "paused" ? "从断点接着下" : "重新开始这次下载"}
            onClick={() => retry.mutate(engineSettled.id)}
          >
            <RotateCcwIcon className="size-3" aria-hidden="true" />
            {engineSettled.status === "paused" ? "继续" : "重试"}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5"
            disabled={engineBusy}
            onClick={() => {
              void install.mutateAsync().then((ref) => setEngineEcho(ref.job_id));
            }}
          >
            <DownloadIcon className="size-3.5" />
            安装引擎
          </Button>
        )}
      </div>

      <p className="text-muted-foreground label-caps">模型</p>
      {current.catalog.map((model) => {
        /** 这一档正在下（队列里那条，或刚点下去的回显）。 */
        const runningId =
          modelEcho?.model === model.id
            ? modelEcho.job
            : (running.find((item) => item.subject === model.id)?.id ?? null);
        /** 这一档上一次没下完：暂停的给「继续」，失败的给「重试」。 */
        const row = settled.find((item) => item.subject === model.id);
        const rowPaused = row?.status === "paused";
        return (
          <div
            key={model.id}
            className="border-border flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-xs font-medium">{model.name}</span>
                {model.recommended && (
                  <span className="text-muted-foreground shrink-0 label-caps">Recommended</span>
                )}
                <span className="text-muted-foreground text-[11px] tabular-nums">
                  {formatBytes(model.size_bytes)} · {model.license}
                </span>
              </div>
              <p className="text-muted-foreground mt-0.5 text-[11px] leading-relaxed">
                {model.description}
              </p>
            </div>
            {model.installed ? (
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground text-[11px]">已下载</span>
                <DeleteButton
                  label="删除"
                  title={`删掉 ${model.name} 的权重文件`}
                  disabled={deleteModel.isPending}
                  onConfirm={() => deleteModel.mutate(model.id)}
                />
              </div>
            ) : runningId ? (
              <div className="flex items-center gap-2">
                <Progress value={modelPct} className="h-1.5 w-24" />
                <span className="readout text-muted-foreground text-[11px] tabular-nums">
                  {modelPct}%
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-[11px]"
                  disabled={stop.isPending}
                  onClick={() => stop.mutate({ id: runningId, mode: "pause" })}
                >
                  暂停
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-[11px]"
                  disabled={cancel.isPending}
                  onClick={() => cancel.mutate(runningId)}
                >
                  取消
                </Button>
              </div>
            ) : row ? (
              <div className="flex items-center gap-2">
                {row.error && (
                  <span className="text-destructive max-w-56 text-[11px] leading-relaxed">
                    {row.error}
                  </span>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-[11px]"
                  disabled={retry.isPending || download.isPending}
                  title={rowPaused ? "从断点接着下" : "重新开始这次下载"}
                  onClick={() => retry.mutate(row.id)}
                >
                  <RotateCcwIcon className="size-3" aria-hidden="true" />
                  {rowPaused ? "继续" : "重试"}
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                disabled={modelBusy}
                onClick={() => {
                  void download
                    .mutateAsync(model.id)
                    .then((ref) => setModelEcho({ job: ref.job_id, model: model.id }));
                }}
              >
                <DownloadIcon className="size-3.5" />
                下载
              </Button>
            )}
          </div>
        );
      })}
      {/* 一个模型下失败时，错误落在这条任务上；说清楚是哪一份。 */}
      {modelStream.job?.status === "error" && (
        <p className="text-destructive text-[11px] leading-relaxed">
          {modelStream.job.error ?? "模型下载失败"}
        </p>
      )}
    </div>
  );
}

