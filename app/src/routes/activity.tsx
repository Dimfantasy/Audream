/**
 * Activity — a window into what the server is actually doing.
 *
 * The backend writes a rotating log under the data directory with every
 * job-related line tagged by job id. That file is the real diagnostic tool,
 * but reading it means knowing where it lives and having a terminal open —
 * so this surfaces the tail of it in the app, parsed rather than dumped.
 *
 * The reading itself is `components/log-tail`, shared with the studio's Logs
 * panel: level and source come out as filters, the routine chatter is folded,
 * and the job id becomes a first-class thing you can click to isolate one
 * generation's whole story. What is left here is the page around it — the
 * heading, the backend's health, and the `?job=` link the History panel
 * arrives with.
 */

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Loader2Icon, RotateCwIcon } from "@/lib/icons";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { LogTail } from "@/components/log-tail";
import { isDesktop, restartBackend } from "@/lib/desktop";
import { cn } from "@/lib/utils";

/** How often to re-check the backend. Cheap — one small request — so this can
 *  run faster than the log tail. */
const HEALTH_POLL_MS = 5000;

/**
 * Backend health, over HTTP rather than through the desktop shell.
 *
 * The shell can answer this too (`backend_health`), but that answer goes
 * through the Tauri bridge and a rejected invoke reads exactly like a dead
 * server: the page showed "not responding" in red while the very request that
 * drew the page had come back fine. The page already talks to the server, so
 * it can just ask — and what it is asking is the same check the shell does.
 */
function useBackendHealth() {
  return useQuery({
    queryKey: ["backend-health"],
    queryFn: async () => {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        return res.ok;
      } catch {
        return false;
      }
    },
    refetchInterval: HEALTH_POLL_MS,
  });
}

/** The status line, with the one action that makes sense: restart it. */
function BackendHealth() {
  const queryClient = useQueryClient();
  const { data: healthy, isLoading } = useBackendHealth();
  const desktop = isDesktop();

  const restart = useMutation({
    mutationFn: restartBackend,
    onSuccess: () => {
      toast.success("Backend restarted");
      queryClient.invalidateQueries({ queryKey: ["backend-health"] });
    },
    onError: (error) =>
      toast.error("Could not restart the backend", {
        description: error instanceof Error ? error.message : "unknown error",
      }),
  });

  return (
    <div className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          isLoading ? "bg-muted-foreground/40" : healthy ? "bg-ok" : "bg-danger",
        )}
        aria-hidden="true"
      />
      <span className="text-muted-foreground">
        后端 {isLoading ? "检查中…" : healthy ? "正常" : "无响应"}
      </span>
      {!healthy && !isLoading && (
        <span className="text-muted-foreground text-xs">
          这一页还在，说明服务端刚刚还活着——先刷新一下，真不行再重启
        </span>
      )}
      {desktop && (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          onClick={() => restart.mutate()}
          disabled={restart.isPending}
        >
          {restart.isPending ? <Loader2Icon className="animate-spin" /> : <RotateCwIcon />}
          重启后端
        </Button>
      )}
    </div>
  );
}

export function ActivityPage() {
  // `/activity?job=…` is how the studio's History sends you here, so the
  // filter it asked for has to survive the navigation. Held in state after
  // that: clearing it should not need a second URL.
  const [params] = useSearchParams();
  const linked = params.get("job");
  const [jobFilter, setJobFilter] = useState<string | null>(linked);
  useEffect(() => {
    if (linked) setJobFilter(linked);
  }, [linked]);

  return (
    <div className="flex h-[calc(100svh-7rem)] flex-col gap-4">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">活动</h1>
        <p className="text-muted-foreground max-w-prose text-sm">
          服务器自己写的记录，最新的在最后。这里只留「发生了什么」：模型检查、下载和逐条进度这类日常记录收在「日常记录」里，
          出过的错单独标出来。每次生成都带一个任务号，点一下只看那一次。
        </p>
      </div>

      <BackendHealth />

      <LogTail jobFilter={jobFilter} onJobFilter={setJobFilter} />
    </div>
  );
}
