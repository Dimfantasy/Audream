/**
 * The server's log, as something you can read in a column.
 *
 * One component behind two surfaces: the Activity page, where it is the whole
 * screen, and the studio's Logs panel, where it is a corner of the right-hand
 * stack beside the arrangement it is explaining. `compact` is the difference,
 * and it is only chrome — the same tail, the same parse, the same filters.
 *
 * It is a *log*, though, and a log is written for whoever has a terminal open.
 * So two things sit on top of the raw lines (see lib/logs.ts for both): every
 * line says which day it happened, and every line the app recognises gets a
 * one-sentence reading in plain Chinese underneath it. The chatter — model
 * scans, download percentages, progress ticks — is folded behind 日常记录 by
 * default, because reading forty of those to find one failure is how the page
 * stopped being useful.
 *
 * The job id is the thing worth clicking. Every generation tags its lines
 * with one, so isolating a job turns a wall of monospace into the story of
 * the render that just went wrong. In the studio the History panel hands the
 * id straight over, which is why `jobFilter` can be driven from outside.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangleIcon,
  PauseIcon,
  PlayIcon,
  SearchIcon,
  XIcon,
} from "@/lib/icons";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import { useCan } from "@/lib/queries";
import {
  LEVEL_CLASS,
  LOG_POLL_MS,
  LOG_TAIL_LINES,
  groupRows,
  isEventRow,
  isProblem,
  parseLog,
  reading,
  stampLabel,
  type LogEntry,
  type LogRow,
} from "@/lib/logs";
import { cn } from "@/lib/utils";

type LogTailProps = Parameters<typeof LogTailView>[0];

/** The log, or a line saying this server keeps it to itself. */
export function LogTail(props: LogTailProps) {
  const can = useCan();
  if (!can.logs) {
    return (
      <p className={cn("text-muted-foreground p-4 text-sm", props.className)}>
        This server doesn't share its log.
      </p>
    );
  }
  return <LogTailView {...props} />;
}

/** The raw line, with its job id as the one thing you can click. */
function Message({ entry, onJob }: { entry: LogEntry; onJob: (id: string) => void }) {
  if (!entry.jobId) return <>{entry.message}</>;
  const at = entry.message.indexOf(entry.jobId);
  return (
    <>
      {entry.message.slice(0, at)}
      <button
        type="button"
        onClick={() => onJob(entry.jobId!)}
        className="text-primary underline decoration-dotted underline-offset-2"
        title="只看这一次生成"
      >
        {entry.jobId.slice(0, 8)}
      </button>
      {entry.message.slice(at + entry.jobId.length)}
    </>
  );
}

/** When a folded run happened: one time if it was one line, a range if not. */
function when(row: LogRow): string {
  const last = stampLabel(row.entry);
  if (row.count === 1) return last;
  const first = stampLabel(row.first);
  return first === last ? last : `${first} – ${last}`;
}

function LogTailView({
  compact = false,
  jobFilter: jobFilterProp,
  onJobFilter,
  className,
}: {
  /** Panel-sized: smaller controls, no footer note, no source column. */
  compact?: boolean;
  /** Show one job only. Controlled when `onJobFilter` is given, so the studio
   *  can point the panel at a render from the History beside it. */
  jobFilter?: string | null;
  onJobFilter?: (jobId: string | null) => void;
  className?: string;
}) {
  const [follow, setFollow] = useState(true);
  const [level, setLevel] = useState<"all" | "problems">("all");
  const [routine, setRoutine] = useState(false);
  const [q, setQ] = useState("");
  const [ownJob, setOwnJob] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const controlled = onJobFilter !== undefined;
  const jobFilter = controlled ? (jobFilterProp ?? null) : ownJob;
  const setJobFilter = (id: string | null): void => {
    if (controlled) onJobFilter(id);
    else setOwnJob(id);
  };

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["logs"],
    queryFn: () => api.getLogs(LOG_TAIL_LINES),
    refetchInterval: follow ? LOG_POLL_MS : false,
  });

  const entries = useMemo(() => parseLog(data?.lines ?? []), [data]);
  const rows = useMemo(() => groupRows(entries), [entries]);

  const needle = q.trim().toLowerCase();
  // The studio's panel is a corner of a column with four controls already in
  // it: there the log stays whole, and the fold belongs to the page built for
  // reading one.
  const showRoutine = compact || routine;
  const filtered = useMemo(
    () =>
      rows.filter((row) => {
        const e = row.entry;
        if (level === "problems" && !isProblem(e)) return false;
        if (jobFilter && e.jobId !== jobFilter) return false;
        // A search is a question about the whole log: answering it with the
        // routine lines hidden would say "no such line" about a line that is
        // right there.
        if (!showRoutine && !needle && !isEventRow(row)) return false;
        if (needle && !e.raw.toLowerCase().includes(needle)) return false;
        return true;
      }),
    [rows, level, q, jobFilter, showRoutine, needle],
  );

  const foldedCount = useMemo(() => rows.filter((row) => !isEventRow(row)).length, [rows]);
  const problems = useMemo(
    () => entries.filter((e) => e.level === "ERROR" || e.level === "CRITICAL"),
    [entries],
  );
  const latest = problems[problems.length - 1];

  // Stick to the newest line while following, the way `tail -f` does.
  useEffect(() => {
    if (!follow) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [filtered, follow]);

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-32 flex-1">
          <SearchIcon
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
            aria-hidden="true"
          />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter lines…"
            className={cn("pl-8", compact && "h-8 text-xs")}
            aria-label="Filter log lines"
          />
        </div>

        <Select value={level} onValueChange={(v) => setLevel(v as typeof level)}>
          <SelectTrigger
            className={cn(compact ? "h-8 w-32 text-xs" : "w-40")}
            aria-label="Level filter"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Everything</SelectItem>
            <SelectItem value="problems">Warnings &amp; errors</SelectItem>
          </SelectContent>
        </Select>

        {/* The fold. Off by default: "what happened" is the question, and the
            answer is not forty progress ticks. */}
        {!compact && (
          <Button
            variant={routine ? "default" : "outline"}
            onClick={() => setRoutine((r) => !r)}
            aria-pressed={routine}
            title="模型检查、下载进度、逐条进度这类日常记录"
          >
            {routine ? "收起日常" : `日常记录 ${foldedCount}`}
          </Button>
        )}

        <Button
          variant={follow ? "default" : "outline"}
          size={compact ? "sm" : "default"}
          onClick={() => setFollow((f) => !f)}
          aria-pressed={follow}
        >
          {follow ? <PauseIcon /> : <PlayIcon />}
          {follow ? "Following" : "Paused"}
        </Button>
      </div>

      {jobFilter && (
        <div className="bg-primary/10 flex items-center gap-2 rounded-lg px-3 py-2 text-sm">
          <span className="text-muted-foreground shrink-0">Showing one job:</span>
          <code className="min-w-0 truncate font-mono text-xs">{jobFilter}</code>
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            onClick={() => setJobFilter(null)}
            aria-label="Clear job filter"
          >
            <XIcon />
          </Button>
        </div>
      )}

      {problems.length > 0 && level === "all" && !jobFilter && latest && (
        <button
          type="button"
          onClick={() => setLevel("problems")}
          className="flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-left text-sm ring-1 ring-red-600/25 ring-inset dark:ring-red-400/25"
        >
          <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block">
              最近 {LOG_TAIL_LINES} 行里有 {problems.length} 条错误，最近一条在 {stampLabel(latest)}
              {reading(latest) ? `：${reading(latest)}` : "（原因见那一行）"}
            </span>
            <span className="text-muted-foreground block text-xs">
              只看这些（更早的错误不会被删，日志保留最近 {data?.keepDays ?? 7} 天）
            </span>
          </span>
        </button>
      )}

      <div
        ref={scrollRef}
        className="bg-muted/40 min-h-0 flex-1 overflow-auto rounded-xl border font-mono text-xs"
      >
        {isLoading ? (
          <div className="space-y-2 p-3">
            {Array.from({ length: compact ? 6 : 12 }).map((_, i) => (
              <Skeleton key={i} className="h-4 w-full" />
            ))}
          </div>
        ) : isError ? (
          <p className="text-muted-foreground p-4 font-sans text-sm">
            Could not read the log: {error instanceof Error ? error.message : "unknown error"}
          </p>
        ) : filtered.length === 0 ? (
          <p className="text-muted-foreground p-4 font-sans text-sm">
            {entries.length === 0
              ? "今天还没有记录。生成一次东西，这里就会有。"
              : !compact && foldedCount > 0 && !routine && !needle
                ? `只有 ${foldedCount} 条日常记录（模型检查、进度、更新检查），没有出错的事。需要时点「日常记录」展开。`
                : "No lines match these filters."}
          </p>
        ) : (
          <ul className="divide-border/50 divide-y">
            {filtered.map((row) => {
              const e = row.entry;
              const read = reading(e);
              return (
                <li
                  key={row.key}
                  data-i18n-skip
                  className={cn(
                    "flex gap-3 px-3 py-1 leading-relaxed",
                    (e.level === "ERROR" || e.level === "CRITICAL") && "bg-danger/5",
                    e.level === "WARNING" && "bg-warn/5",
                  )}
                >
                  <span className="text-muted-foreground/70 shrink-0 tabular-nums">
                    {when(row)}
                  </span>
                  {e.level && (
                    <span className={cn("w-14 shrink-0", LEVEL_CLASS[e.level])}>{e.level}</span>
                  )}
                  {!compact && (
                    <span className="text-muted-foreground/70 hidden w-24 shrink-0 truncate sm:block">
                      {e.source}
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block break-words whitespace-pre-wrap">
                      <Message entry={e} onJob={setJobFilter} />
                      {row.count > 1 && (
                        <span className="text-muted-foreground/70 ml-2 font-sans text-[11px]">
                          ×{row.count}
                        </span>
                      )}
                    </span>
                    {read && (
                      <span className="text-muted-foreground/80 mt-0.5 block font-sans text-[11px]">
                        {read}
                      </span>
                    )}
                    {(e.level === "ERROR" || e.level === "CRITICAL") && e.detail.length > 0 && (
                      <span className="text-muted-foreground/50 mt-0.5 block text-[11px] whitespace-pre-wrap">
                        {e.detail.slice(0, 3).join("\n")}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {!compact && (
        <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
          <span>
            显示 {filtered.length} / {rows.length} 行
            {foldedCount > 0 && !routine && `（另有 ${foldedCount} 条日常记录收着）`}
          </span>
          <span aria-hidden="true">·</span>
          <span>日志保留最近 {data?.keepDays ?? 7} 天，更早的自动删除</span>
          <span aria-hidden="true">·</span>
          <span>
            完整文件在数据目录：<code>{data?.file ?? "audream.log"}</code>
          </span>
        </p>
      )}
    </div>
  );
}
