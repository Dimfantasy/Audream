/**
 * The acemusic.cpp engine row on the engines tab.
 *
 * Both published builds can be installed side by side, and the app keeps them
 * separate so an NVIDIA card and an integrated GPU on the same machine do not
 * have to re-download each other's copy. There is no bundled build: every row
 * is a download, and the release page and asset links are shown for a manual
 * install when GitHub is slow.
 *
 * The progress bar goes inside the row being installed — the job's own
 * `request.backend` says which build it is, so the bar follows the click.
 */

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useJobStream } from "@/hooks/use-job-stream";
import { DownloadIcon } from "@/lib/icons";
import { api, errorMessage, type AcemusicEngineState } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import {
  qk,
  useAcemusicEngine,
  useAcemusicEngineInstall,
  useSettings,
} from "@/lib/queries";

/** The build a running install job belongs to, from the job's own request. */
function buildOfJob(request: unknown): string | null {
  if (request === null || typeof request !== "object") return null;
  const backend = (request as { backend?: unknown }).backend;
  return typeof backend === "string" && backend ? backend : null;
}

export function AcemusicEngineRow() {
  const qc = useQueryClient();
  const { data: state, isError, error, refetch } = useAcemusicEngine();
  const { data: settings } = useSettings();
  const install = useAcemusicEngineInstall();
  const [jobId, setJobId] = useState<string | null>(state?.active_job_id ?? null);
  const [started, setStarted] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "info" | "warn"; text: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  /** Kept after the job stream is cleared so a failed install stays visible. */
  const [failure, setFailure] = useState<string | null>(null);
  const { job } = useJobStream(jobId);

  const retry = async () => {
    setRetrying(true);
    try {
      qc.setQueryData(qk.acemusicEngine, await api.getAcemusicEngine(true));
    } catch {
      /* the card already shows why */
    } finally {
      setRetrying(false);
    }
  };

  useEffect(() => {
    if (!jobId && state?.active_job_id) setJobId(state.active_job_id);
  }, [state?.active_job_id, jobId]);

  useEffect(() => {
    if (!job || job.id !== jobId) return;
    if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
      if (job.status === "error") {
        setFailure(job.error ?? "安装失败");
      }
      setJobId(null);
      setStarted(null);
      void qc.invalidateQueries({ queryKey: qk.acemusicEngine });
      // Installing the engine is what turns weights-only into a runnable
      // model; the model list must be refetched or the composer keeps saying
      // "not installed".
      void qc.invalidateQueries({ queryKey: qk.models });
    }
  }, [job, jobId, qc]);

  if (!state) {
    if (!isError) return null;
    return (
      <div className="space-y-2 rounded-lg border p-4">
        <p className="text-muted-foreground text-sm">读不到 acemusic.cpp 引擎状态</p>
        <p className="text-danger line-clamp-2 text-xs" title={error instanceof Error ? error.message : undefined}>
          {error instanceof Error ? error.message : "未知错误"}
        </p>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          重试
        </Button>
      </div>
    );
  }

  const running = job !== null && (job.status === "queued" || job.status === "running");
  const tag = state.latest?.tag ?? null;
  const runningBuild = running ? (started ?? buildOfJob(job?.request)) : null;
  // Same fallback the server uses: leaving the setting empty means the
  // built-in gh-proxy prefix, not a direct-only download.
  const savedPrefix = settings?.accelerator_prefix?.trim() ?? "";
  const chosenPrefix = savedPrefix || "https://gh-proxy.com/";
  const prefix = chosenPrefix.endsWith("/") ? chosenPrefix : `${chosenPrefix}/`;

  const start = (id: string, version?: string) => {
    setFailure(null);
    setStarted(id);
    install.mutate(
      { version, backend: id },
      {
        onSuccess: (ref) => setJobId(ref.job_id),
        onError: () => setStarted(null),
      },
    );
  };

  /** Re-read the release before every download; an up-to-date build stops here. */
  const checkAndStart = async (id: string) => {
    setChecking(id);
    setNotice(null);
    setFailure(null);
    let fresh: AcemusicEngineState;
    try {
      fresh = await api.getAcemusicEngine(true);
      qc.setQueryData(qk.acemusicEngine, fresh);
    } catch (exc) {
      setChecking(null);
      setNotice({ kind: "warn", text: `检查更新失败：${errorMessage(exc)}` });
      return;
    }
    setChecking(null);
    const build = fresh.builds.find((b) => b.id === id);
    const latestTag = fresh.latest?.tag ?? null;
    const known = latestTag !== null && latestTag !== "latest";
    if (build?.present && known && build.version === latestTag) {
      setNotice({ kind: "info", text: `已是最新版本 ${latestTag}，不需要下载。` });
      return;
    }
    start(id, latestTag ?? undefined);
  };

  const copy = (value: string) => {
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(value);
        window.setTimeout(
          () => setCopied((current) => (current === value ? null : current)),
          1500,
        );
      })
      .catch(() => {});
  };

  const accelerated = (url: string) => `${prefix}${url}`;

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span>acemusic.cpp 引擎</span>
          {tag && tag !== "latest" && (
            <span className="readout text-muted-foreground text-xs">· {tag}</span>
          )}
          {state.installed && (
            <span className="text-muted-foreground text-xs">已安装在 {state.dir}</span>
          )}
        </div>
        <p className="text-muted-foreground text-xs leading-relaxed">
          ACE Music V1 Flash 的专用引擎（<code className="readout">am-server</code>
          ），Vulkan 与 CUDA 13 两个构建各自独立安装。装到 <code className="readout">{state.dir}</code>
          ，引擎本体不随安装包附带。
        </p>
      </div>

      <ul className="space-y-2">
        {state.builds.map((build) => {
          const offered = state.latest?.builds.find((b) => b.id === build.id) ?? null;
          const size = offered?.size ?? null;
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
                  <span
                    title={build.present ? `已安装在 ${build.dir}` : `将安装到 ${build.dir}`}
                  >
                    {build.present
                      ? (build.version ?? "已安装")
                      : build.partial
                        ? "未完成"
                        : "未安装"}
                  </span>
                  {upToDate && <span className="text-muted-foreground">已是最新</span>}
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={running || install.isPending || offered === null || checking !== null}
                onClick={() => void checkAndStart(build.id)}
              >
                <DownloadIcon />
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
        {failure && (
          <p className="text-danger line-clamp-2 text-xs" title={failure}>
            {failure}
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
        {state.latest_error && (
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
        {state.latest?.from_cache && (
          <p className="text-muted-foreground text-xs">
            {state.latest.tag === "latest"
              ? "GitHub 接口读不到（限流或网络不通）；下面用的是最新发布版（latest）的下载地址。"
              : "这是上次读到的版本（GitHub 暂时限流，下载地址照样可用）。"}
          </p>
        )}
      </div>

      <details className="border-border border-t pt-2 text-xs">
        <summary className="text-muted-foreground cursor-pointer">下载地址</summary>
        <div className="mt-2 space-y-1.5">
          <p className="text-muted-foreground leading-relaxed">
            引擎从 GitHub Releases 下载，不受上面的「下载源」影响。页面：
          </p>
          <div className="bg-muted/40 flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5">
            <code className="readout min-w-0 flex-1 truncate text-xs" title={state.release_page}>
              {state.release_page}
            </code>
            <Button
              size="sm"
              variant="ghost"
              className="shrink-0"
              onClick={() => copy(state.release_page)}
            >
              {copied === state.release_page ? "已复制" : "复制"}
            </Button>
          </div>
          {state.latest?.builds.map((build) => {
            const direct = build.url;
            const proxied = accelerated(direct);
            return (
              <div key={build.id} className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">{build.label}</span>
                  {build.size !== null && (
                    <span className="readout text-muted-foreground">
                      {formatBytes(build.size)}
                    </span>
                  )}
                </div>
                <div className="bg-muted/40 flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5">
                  <code className="readout min-w-0 flex-1 truncate text-xs" title={proxied}>
                    {proxied}
                  </code>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="shrink-0"
                    onClick={() => copy(proxied)}
                  >
                    {copied === proxied ? "已复制" : "复制"}
                  </Button>
                </div>
              </div>
            );
          })}
          <p className="text-muted-foreground leading-relaxed">
             下载按钮先直连 GitHub，失败会自动改走加速前缀；手动的 zip 解到{' '}
            <code className="readout">{state.dir}/builds/&lt;vulkan|cuda13&gt;</code> 里也行。
          </p>
        </div>
      </details>
    </div>
  );
}
