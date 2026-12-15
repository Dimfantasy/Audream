/**
 * The yue2.cpp engine row on the engines tab, under the audio.cpp runtime.
 *
 * Two builds can be installed at once and the app picks one when it starts:
 * CUDA 13 when the driver can run it, else Vulkan, else the copy the installer
 * ships. So the row lists both builds with their own state and button, marks
 * the one in use, and never asks anyone to "replace" a working engine.
 *
 * The progress bar goes inside the row being installed, not under the list:
 * one bar at the bottom sits directly beneath the last row, which is CUDA, and
 * downloading the Vulkan build then looked like it was downloading CUDA. The
 * job's own `request.backend` says which build it is, so the bar can follow it.
 *
 * The message area has a fixed height on purpose: an error used to grow the
 * card after the fact, and a border that jumps while you read is worse than
 * the error itself.
 */

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { useJobStream } from "@/hooks/use-job-stream";
import { api, errorMessage, type Yue2EngineState } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { qk, useUpdateSettings, useYue2Engine, useYue2EngineInstall } from "@/lib/queries";

/** The build a running install job belongs to, from the job's own request. */
function buildOfJob(request: unknown): string | null {
  if (request === null || typeof request !== "object") return null;
  const backend = (request as { backend?: unknown }).backend;
  return typeof backend === "string" && backend ? backend : null;
}

export function Yue2EngineRow() {
  const qc = useQueryClient();
  const { data: state } = useYue2Engine();
  const install = useYue2EngineInstall();
  const saveSettings = useUpdateSettings();
  const [jobId, setJobId] = useState<string | null>(state?.active_job_id ?? null);
  // The row the person pressed, so the bar is under it from the first frame
  // instead of waiting for the job stream to say which build it is.
  const [started, setStarted] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "info" | "warn"; text: string } | null>(null);
  const [ghToken, setGhToken] = useState("");
  const { job } = useJobStream(jobId);

  /** Ask again, past the server's release cache (the rate-limit escape). */
  const retry = async () => {
    setRetrying(true);
    try {
      qc.setQueryData(qk.yue2Engine, await api.getYue2Engine(true));
    } catch {
      /* the card already shows why */
    } finally {
      setRetrying(false);
    }
  };

  // A job started on another page (or before this page mounted) reports
  // itself; adopt it so the bar and its messages come back with the panel.
  useEffect(() => {
    if (!jobId && state?.active_job_id) setJobId(state.active_job_id);
  }, [state?.active_job_id, jobId]);

  useEffect(() => {
    if (!job || job.id !== jobId) return;
    if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
      setJobId(null);
      setStarted(null);
      void qc.invalidateQueries({ queryKey: qk.yue2Engine });
      void qc.invalidateQueries({ queryKey: qk.models });
    }
  }, [job, jobId, qc]);

  if (!state) return null;

  const running = job !== null && (job.status === "queued" || job.status === "running");
  const tag = state.latest?.tag ?? null;
  // Which row the bar belongs to. `started` covers the frame before the job
  // arrives; the job's request covers a remount and a job from another page.
  const runningBuild = running ? (started ?? buildOfJob(job?.request)) : null;

  const start = (id: string, version?: string) => {
    // Set before the request: `mutate` is v5, so its options can only carry
    // the callbacks that follow the mutation, not one that runs in front.
    setStarted(id);
    install.mutate(
      { version, backend: id },
      {
        onSuccess: (ref) => setJobId(ref.job_id),
        onError: () => setStarted(null),
      },
    );
  };

  /**
   * Ask GitHub for the release again before every download, bypassing the
   * ten-minute card cache. A build already on the checked tag stops here; a
   * token-only download for the same version is what people were seeing.
   */
  const checkAndStart = async (id: string) => {
    setChecking(id);
    setNotice(null);
    let fresh: Yue2EngineState;
    try {
      fresh = await api.getYue2Engine(true);
      qc.setQueryData(qk.yue2Engine, fresh);
    } catch (exc) {
      setChecking(null);
      setNotice({ kind: "warn", text: `检查更新失败：${errorMessage(exc)}` });
      return;
    }
    setChecking(null);
    const build = fresh.builds.find((b) => b.id === id);
    const latestTag = fresh.latest?.tag ?? null;
    // "latest" is the no-API fallback, not a tag anything can be compared to.
    const known = latestTag !== null && latestTag !== "latest";
    if (build?.present && known && build.version === latestTag) {
      setNotice({ kind: "info", text: `已是最新版本 ${latestTag}，不需要下载。` });
      return;
    }
    start(id, latestTag ?? undefined);
  };

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span>yue2.cpp 引擎</span>
          {state.backend && (
            <span className="readout text-muted-foreground text-xs">{state.backend}</span>
          )}
          {tag && <span className="readout text-muted-foreground text-xs">· {tag}</span>}
        </div>
        <p className="text-muted-foreground text-xs leading-relaxed">
          YuE2 的专用引擎：先写出一份可读可改的 ABC 乐谱，再按谱演唱，并把乐谱一起交回来——audio.cpp
          跑 YuE2 时不返回乐谱，也读不了你改过的谱。安装包自带 Vulkan 版，这里用来更新或加装 CUDA 版。
        </p>
      </div>

      <ul className="space-y-2">
        {state.builds.map((build) => {
          const offered = state.latest?.builds.find((b) => b.id === build.id) ?? null;
          const size = offered?.size ?? null;
          // Only a build that carries a tag can be compared with the release;
          // the installer's own copy does since `runtime.json` records it.
          const upToDate = tag !== null && build.version === tag;
          const busy = runningBuild === build.id;
          return (
            <li
              key={build.id}
              className="flex flex-wrap items-center gap-2 border-t pt-2 first:border-t-0 first:pt-0"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 text-xs">
                  <span className="text-sm">{build.label}</span>
                  {size !== null && (
                    <span className="readout text-muted-foreground">{formatBytes(size)}</span>
                  )}
                  <span title={build.present ? `已安装在 ${build.dir}` : `将安装到 ${build.dir}`}>
                    {build.present
                      ? (build.version ?? (build.bundled ? "内置" : "已安装"))
                      : build.partial
                        ? "未完成"
                        : "未安装"}
                  </span>
                  {upToDate && <span className="text-muted-foreground">已是最新</span>}
                  {build.active && <span className="text-foreground">当前使用</span>}
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={running || install.isPending || offered === null || checking !== null}
                onClick={() => void checkAndStart(build.id)}
              >
                {checking === build.id
                  ? "检查中…"
                  : build.present
                    ? upToDate
                      ? "检查更新"
                      : "更新"
                    : build.partial
                      ? "重新安装"
                      : "下载"}
              </Button>
              {busy && (
                // Full width, so it wraps under this row instead of under the
                // next one — the whole point of the fix.
                <div className="w-full space-y-1 pt-1">
                  <Progress value={Math.round((job?.progress ?? 0) * 100)} />
                  {job?.message && (
                    <p
                      className="text-muted-foreground readout truncate text-xs"
                      title={job.message}
                    >
                      {job.message}
                    </p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <div className="min-h-5 space-y-1">
        {/* A job whose build we cannot name still has to show something. */}
        {running && runningBuild === null && (
          <>
            <Progress value={Math.round((job?.progress ?? 0) * 100)} />
            {job?.message && (
              <p className="text-muted-foreground readout truncate text-xs" title={job.message}>
                {job.message}
              </p>
            )}
          </>
        )}
        {job?.status === "error" && (
          <p className="text-danger line-clamp-2 text-xs" title={job.error ?? undefined}>
            {job.error ?? "安装失败"}
          </p>
        )}
        {notice && (
          <p
            className={
              notice.kind === "warn"
                ? "text-danger line-clamp-2 text-xs"
                : "text-muted-foreground line-clamp-2 text-xs"
            }
            title={notice.text}
          >
            {notice.text}
          </p>
        )}
        {!tag && state.latest_error && (
          <div className="flex items-start gap-2">
            <p
              className="text-muted-foreground line-clamp-2 flex-1 text-xs"
              title={state.latest_error}
            >
              读不到 GitHub：{state.latest_error}
            </p>
            <Button size="sm" variant="ghost" disabled={retrying} onClick={() => void retry()}>
              重试
            </Button>
          </div>
        )}
        {tag && state.latest?.from_cache && (
          <p className="text-muted-foreground text-xs">
            这是上次读到的版本（GitHub 暂时限流，下载地址照样可用）。
          </p>
        )}
        {(state.latest?.from_cache || state.latest_error !== null) && (
          <div className="space-y-1">
            <p className="text-muted-foreground text-xs">
              填一个 GitHub 令牌可以解除限流（匿名 60 次/小时，带令牌 5000 次/小时）。
            </p>
            <div className="flex gap-2">
              <Input
                type="password"
                autoComplete="off"
                className="h-8"
                value={ghToken}
                placeholder="ghp_…"
                onChange={(event) => setGhToken(event.target.value)}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!ghToken.trim() || saveSettings.isPending}
                onClick={() =>
                  saveSettings.mutate(
                    { github_token: ghToken.trim() },
                    {
                      onSuccess: () => {
                        setGhToken("");
                        void retry();
                      },
                    },
                  )
                }
              >
                保存
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
