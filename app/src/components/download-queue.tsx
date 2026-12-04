/**
 * 下载队列：正在下的东西，以及能对它做的那两件事。
 *
 * 之前每个下载只在自己那一页露面——模型在「模型与引擎」，插件权重在
 * 「插件」，引擎包在引擎页——于是同时开了两个下载时，哪一页都不说另一件
 * 事；一个卡住的下载占着通道，而人在另一页按「下载」只看到按钮没反应。
 *
 * 这里是那一条列表的两处用法：页头的小标（在哪一页都看得见）和
 * 设置 → 下载（看得见全貌和最近失败）。同一份数据，`GET /api/downloads`。
 */

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/format";
import {
  useClearDownloadHistory,
  useDownloads,
  useForgetDownload,
  useRetryDownload,
  useStopDownload,
} from "@/lib/queries";
import type { DownloadItem } from "@/lib/api";
import { RotateCcwIcon, XIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";

const KIND_LABEL: Record<DownloadItem["kind"], string> = {
  model: "模型",
  package: "引擎权重包",
  engine: "引擎",
  llm: "提示词助手",
  instrument: "乐器采样",
  image: "封面图",
  plugin: "插件",
};

function percent(item: DownloadItem): number {
  return Math.max(0, Math.min(100, Math.round(item.progress * 100)));
}

function bytesLine(item: DownloadItem): string | null {
  if (item.received_bytes === null) return null;
  if (item.total_bytes === null) return formatBytes(item.received_bytes);
  return `${formatBytes(item.received_bytes)} / ${formatBytes(item.total_bytes)}`;
}

/** The row's second line: kind, build, and where the transfer is. Built as one
 *  string rather than four JSX fragments so the translator sees a sentence
 *  instead of a handful of "· 失败" pieces. */
function metaLine(item: DownloadItem): string {
  const bits = [KIND_LABEL[item.kind]];
  if (item.detail) bits.push(item.detail);
  if (item.status === "queued") bits.push("排队中");
  else if (item.status === "running") bits.push(`${percent(item)}%`);
  else if (item.status === "paused") bits.push("已暂停");
  else if (item.status === "failed") bits.push("失败");
  else if (item.status === "cancelled") bits.push("已停止");
  else bits.push("完成");
  return bits.join(" · ");
}

/** One transfer. The buttons are the whole point: stop it while it runs (pause
 *  keeps the bytes, cancel deletes them), or — once it failed — try it again or
 *  throw the row away. The × only forgets the record; the files on disk stay. */
export function DownloadRow({
  item,
  onDone,
  dense = false,
}: {
  item: DownloadItem;
  onDone?: () => void;
  dense?: boolean;
}) {
  const stop = useStopDownload();
  const retry = useRetryDownload();
  const forget = useForgetDownload();
  const running = item.status === "running" || item.status === "queued";
  /** Paused keeps its bytes: the row stays with a Continue button, so "paused"
   *  and "cancelled" no longer look like the same outcome. */
  const paused = item.status === "paused";
  const resumable = item.status === "failed" || paused;
  const settled = resumable || item.status === "cancelled" || item.status === "done";
  const busy = stop.isPending || retry.isPending || forget.isPending;

  return (
    <li className={cn("px-3", dense ? "py-2" : "py-3")}>
      <div className="flex items-baseline justify-between gap-2">
        <div className="min-w-0">
          <p className={cn("truncate", dense ? "text-xs" : "text-sm")} title={item.title}>
            {item.title}
          </p>
          <p className="text-muted-foreground text-[11px]">{metaLine(item)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {running && (
            <>
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-[11px]"
                disabled={stop.isPending || !item.can_pause}
                onClick={() => stop.mutate({ id: item.id, mode: "pause" }, { onSettled: onDone })}
              >
                暂停
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
                disabled={stop.isPending}
                onClick={() => stop.mutate({ id: item.id, mode: "cancel" }, { onSettled: onDone })}
              >
                取消
              </Button>
            </>
          )}
          {settled && (
            <>
              {resumable && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-[11px]"
                  disabled={busy}
                  title={paused ? "从断点接着下" : "重新开始这次下载"}
                  onClick={() => retry.mutate(item.id, { onSettled: onDone })}
                >
                  <RotateCcwIcon className="size-3" aria-hidden="true" />
                  {paused ? "继续" : "重试"}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                disabled={busy}
                title="从列表里去掉这条记录；暂停的会连下了一半的文件一起删"
                aria-label="删掉这条记录"
                onClick={() => forget.mutate(item.id, { onSettled: onDone })}
              >
                <XIcon className="size-3.5" aria-hidden="true" />
              </Button>
            </>
          )}
        </div>
      </div>

      {(running || paused) && (
        <>
          <Progress value={percent(item)} className="mt-1.5 h-1" />
          <div className="text-muted-foreground mt-1 flex items-baseline justify-between gap-2 text-[11px]">
            <span className="truncate" title={item.message ?? undefined}>
              {item.message ?? "连接中…"}
            </span>
            {bytesLine(item) && <span className="shrink-0 tabular-nums">{bytesLine(item)}</span>}
          </div>
        </>
      )}

      {item.error && (
        <p className="text-destructive mt-1 text-[11px] leading-relaxed whitespace-pre-wrap">
          {item.error}
        </p>
      )}
    </li>
  );
}

/**
 * The list itself.
 *
 * The page and the header chip read the same query key, so react-query runs
 * one poller for both — leaving the page open does not double the traffic, and
 * the chip keeps the list fresh on every other page.
 */
export function DownloadQueue({
  dense = false,
  showRecent = true,
  emptyHint,
}: {
  dense?: boolean;
  showRecent?: boolean;
  emptyHint?: string;
}) {
  const { data, isLoading } = useDownloads();
  const stop = useStopDownload();
  const clear = useClearDownloadHistory();
  const active = data?.active ?? [];
  const recent = data?.recent ?? [];

  if (isLoading && !data) {
    return <p className="text-muted-foreground px-3 py-4 text-xs">读取下载队列…</p>;
  }

  if (!active.length && !recent.length) {
    return (
      <div className="border-border rounded-xl border border-dashed px-4 py-6 text-center">
        <p className="text-sm">现在没有在下载的东西</p>
        <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
          {emptyHint ?? "模型、插件权重、引擎包的下载都会出现在这里，可以在这里一起暂停或取消。"}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {active.length > 0 && (
        <div className="border-border overflow-hidden rounded-xl border">
          <div className="border-b px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium">下载中</p>
                <p className="text-muted-foreground text-[11px]">
                  {`${active.length} 项 · 最多同时下 2 个，其余排队`}
                </p>
              </div>
              {active.length > 1 && (
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-[11px]"
                    disabled={stop.isPending}
                    onClick={() => {
                      for (const item of active) {
                        if (item.can_pause) stop.mutate({ id: item.id, mode: "pause" });
                      }
                    }}
                  >
                    全部暂停
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px]"
                    disabled={stop.isPending}
                    onClick={() => {
                      for (const item of active) stop.mutate({ id: item.id, mode: "cancel" });
                    }}
                  >
                    全部取消
                  </Button>
                </div>
              )}
            </div>
          </div>
          <ul className="divide-border/60 divide-y">
            {active.map((item) => (
              <DownloadRow key={item.id} item={item} dense={dense} />
            ))}
          </ul>
        </div>
      )}

      {showRecent && recent.length > 0 && (
        <div className="border-border overflow-hidden rounded-xl border">
          <div className="border-b px-3 py-2">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-medium">失败和暂停的</p>
                <p className="text-muted-foreground text-[11px]">
                  {"点「重试」再来一次、「继续」从断点接着下；× 去掉这条记录（暂停的会连下了一半的文件一起删）。下完的和取消的不会留在这里。"}
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 shrink-0 px-2 text-[11px]"
                disabled={clear.isPending}
                onClick={() => clear.mutate()}
              >
                全部清掉
              </Button>
            </div>
          </div>
          <ul className="divide-border/60 divide-y">
            {recent.map((item) => (
              <DownloadRow key={item.id} item={item} dense={dense} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
