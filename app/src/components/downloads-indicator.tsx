/**
 * 页头的下载标：有东西在下的时候才出现，点开就是队列。
 *
 * 和旁边那个生成队列标分工相同：生成的任务排在 GPU 上，下载的任务排在网
 * 线上，两者互不相干，所以是两个标而不是一个。它必须在每一页都看得见——
 * 在「模型与引擎」点下的 3 GB，人可能已经翻到「创作」去了。
 */

import { DownloadIcon, Loader2Icon } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DownloadRow, DownloadQueue } from "@/components/download-queue";
import { useDownloads } from "@/lib/queries";
import { cn } from "@/lib/utils";

export function DownloadsIndicator({ className }: { className?: string }) {
  const { data } = useDownloads();
  const active = data?.active ?? [];
  if (!active.length) return null;

  const running = active.filter((item) => item.status === "running").length;
  const waiting = active.length - running;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn("h-7 gap-1.5 px-2 text-xs", className)}
          aria-label={`${active.length} 个下载进行中`}
          title="下载队列"
        >
          {running > 0 ? (
            <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <DownloadIcon className="size-3.5" aria-hidden="true" />
          )}
          {waiting > 0 ? `${waiting} 个等待` : "下载中"}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0">
        <div className="border-b px-3 py-2">
          <p className="text-sm font-medium">下载队列</p>
          <p className="text-muted-foreground text-[11px]">
            {`${running} 个在下 · ${waiting} 个排队。暂停保留已下的部分，取消会删掉。`}
          </p>
        </div>
        <ul className="divide-border/60 max-h-80 divide-y overflow-y-auto">
          {active.map((item) => (
            <DownloadRow key={item.id} item={item} dense />
          ))}
        </ul>
        <div className="border-t px-3 py-2">
          <a
            href="#/settings/downloads"
            className="text-muted-foreground hover:text-foreground text-[11px] underline-offset-2 hover:underline"
          >
            打开设置 → 下载（含最近失败）
          </a>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The page version — same list, plus the recent failures. */
export function DownloadsPage() {
  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm leading-relaxed">
        {"模型权重、插件权重、引擎包和 yue2.cpp 的权重包都排在这一条队列里。同时最多下 2 个，其余的排队；一个卡住不会挡住下一个。失败和暂停的会留在下面，可以重试、继续或删掉。"}
      </p>
      <DownloadQueue />
    </div>
  );
}
