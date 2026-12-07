/**
 * Reading the server's log.
 *
 * The backend writes a rotating file under the data directory and `/api/logs`
 * hands back its tail as a list of raw lines. Everything that turns those
 * lines into something you can look at lives here, because two places now
 * show them — the Activity page, and the studio's Logs panel — and a log
 * viewer that parses levels slightly differently from the other one is a
 * quiet way to make the same failure look like two.
 *
 * Two things here are about being *read* rather than parsed:
 *
 * - every line says which day it happened, because "15:21" is not an answer to
 *   "when" and an error from three days ago is not news;
 * - a line's `reading` says what it means in a sentence, and `routine` marks
 *   the chatter (model scans, download steps, progress ticks) that the page
 *   keeps folded away by default. The raw line is never thrown away: the
 *   reading sits under it, not instead of it.
 */

export type Level = "INFO" | "WARNING" | "ERROR" | "DEBUG" | "CRITICAL";

export interface LogEntry {
  key: number;
  /** `2026-12-01`, or "" for a line that carried no date of its own. */
  day: string;
  /** `15:21:07`. */
  time: string;
  level: Level | null;
  source: string;
  message: string;
  jobId: string | null;
  raw: string;
  /** Lines that belong to this one but have no prefix: a stack trace's
   *  `    at …`, or anything written on the next line. */
  detail: string[];
}

/** How often to re-read the tail while following. Matches the pace a
 *  generation actually emits lines at — throttled to ~10 per job — so
 *  anything faster is just load for no new information. */
export const LOG_POLL_MS = 2000;
/** How much of the tail to ask for. The panel in the studio is a corner of a
 *  column, but the lines it wants are the same ones. */
export const LOG_TAIL_LINES = 500;

/** `2026-12-01 14:52:08 INFO    audream.jobs: job <uuid> 57% phase=generating Step 34/100`
 *  The date is optional: logs written before it was added have only the time. */
const LINE = /^(?:(\d{4}-\d{2}-\d{2}) )?(\d{2}:\d{2}:\d{2})\s+(\w+)\s+([\w.]+):\s*(.*)$/;
/** A stack frame or anything else that continues the line above it. */
const CONTINUATION = /^\s+(?:at\s|\S*Error:|\s*\.\.\.)/;
/** The second copy of a failure: the job line says why, then the exception
 *  says the same thing again with its class name. */
const REPEATED_ERROR = /^[A-Z]\w*(?:Error|Exception):/;
const JOB_ID = /\bjob ([0-9a-f]{8}-[0-9a-f-]{27})/i;

export function parseLog(lines: string[]): LogEntry[] {
  const out: LogEntry[] = [];
  lines.forEach((raw, i) => {
    const m = LINE.exec(raw);
    if (!m) {
      const previous = out[out.length - 1];
      // A stack trace belongs to the line that caused it — showing it as its
      // own entry reads as a second, unexplained failure.
      if (previous && (CONTINUATION.test(raw) || !/^\S/.test(raw))) {
        previous.detail.push(raw);
        return;
      }
      out.push({ key: i, day: "", time: "", level: null, source: "", message: raw, jobId: null, raw, detail: [] });
      return;
    }
    const [, day, time, level, source, message] = m;
    const previous = out[out.length - 1];
    // `job … failed: X` followed by `ModelError: X` is one failure written
    // twice. Keeping both makes the page (and the error count) say two.
    if (
      previous &&
      (previous.level === "ERROR" || previous.level === "CRITICAL") &&
      REPEATED_ERROR.test(message!)
    ) {
      previous.detail.push(message!);
      return;
    }
    out.push({
      key: i,
      day: day ?? "",
      time: time!,
      level: level as Level,
      // The logger name is the app's: strip whichever generation wrote the
      // line, so an old log still reads as "jobs" rather than "audream.jobs".
      source: source!.replace(/^(?:audream|mirli|soundbox)\./, ""),
      message: message!,
      jobId: JOB_ID.exec(message!)?.[1] ?? null,
      raw,
      detail: [],
    });
  });
  return out;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** `2026-12-01` for a date, in the viewer's own time zone. */
export function dayKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * When this line happened, as short as it can be without lying: today gets the
 * clock, yesterday says so, anything older gets its date. Nothing here guesses
 * — a line with no date shows only its time, which is all the server wrote.
 */
export function stampLabel(entry: LogEntry, now: Date = new Date()): string {
  if (!entry.day) return entry.time;
  if (entry.day === dayKey(now)) return entry.time;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (entry.day === dayKey(yesterday)) return `昨天 ${entry.time.slice(0, 5)}`;
  return `${entry.day.slice(5)} ${entry.time.slice(0, 5)}`;
}

export function isProblem(entry: LogEntry): boolean {
  return entry.level === "ERROR" || entry.level === "WARNING" || entry.level === "CRITICAL";
}

/**
 * The line with its changing parts blanked out: every generation logs
 * `job <id> done in <seconds>s`, and forty of those are one row ("×40"), not
 * forty answers to different questions.
 */
export function shapeOf(entry: LogEntry): string {
  return entry.message
    .replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/gi, "<id>")
    .replace(/\d+(?:\.\d+)?/g, "<n>");
}

/**
 * Chatter, folded away unless asked for.
 *
 * Everything here is a line the server writes *because it is working*: the
 * model scan at startup, the engine path, a progress tick per step, a download
 * percentage, the update poll this build has no feed for. Keeping them in the
 * same list as "job failed" is what made the page unreadable — the failures
 * were three hundred lines up, in a wall of percentages.
 */
export function isRoutine(entry: LogEntry): boolean {
  if (entry.level === "DEBUG") return true;
  const m = entry.message;
  if (/^job \S+ \d+% phase=/.test(m)) return true;
  if (/^job \S+ queued \(/.test(m)) return true;
  if (/^audio\.cpp models: /.test(m)) return true;
  if (/^eSpeak-ng data at /.test(m)) return true;
  if (/^update check failed/.test(m)) return true;
  if (/^pruned empty session/.test(m)) return true;
  return false;
}

/** What a model failure actually means, when the message names a known cause. */
function reason(m: string): string | null {
  if (/cloning-only voice/i.test(m)) return "这个模型只能克隆音色，得先给它一段参考音频";
  if (/unknown .* request option/i.test(m)) return "模型不认识这个参数，可能是运行库版本和设备不匹配";
  if (/uses structured controls/i.test(m)) return "这个模型要用结构化参数，不能直接写指令";
  if (/could not run this request \(HTTP \d+\)/i.test(m)) return "模型运行时拒绝了这次请求";
  // Neutral on purpose: the same text is a dead local engine and a dead
  // connection to Hugging Face, and the log line does not say which.
  if (/fetch failed|ECONNREFUSED|ETIMEDOUT|timed? ?out/i.test(m)) return "请求没有得到响应";
  if (/ENOENT|no such file/i.test(m)) return "找不到某个文件";
  if (/out of memory|CUDA out of memory/i.test(m)) return "显存 / 内存不够";
  return null;
}

/**
 * One plain sentence for a line, or null when there is nothing to add.
 *
 * Null is the honest answer for lines this file has never seen — a guessed
 * translation of a message nobody has read yet is worse than the message.
 */
export function reading(entry: LogEntry): string | null {
  const m = entry.message;
  if (entry.level === null) return null;

  const failed = /^job \S+ failed: (.*)$/.exec(m);
  if (failed) {
    const why = reason(failed[1]!);
    return why ?? "原因在下面的技术细节里";
  }
  if (/^job \S+ started\b/.test(m)) return "开始生成";
  if (/^job \S+ done in [\d.]+s/.test(m)) {
    const secs = /done in ([\d.]+)s/.exec(m)?.[1];
    return secs ? `生成完成，用时 ${secs} 秒` : "生成完成";
  }
  if (/^job \S+ queued\b/.test(m)) return "排队等候";
  if (/^job \S+ \d+% phase=/.test(m)) return "进度（日常）";
  if (/^audio\.cpp models: (\d+)/.test(m)) {
    const n = /^audio\.cpp models: (\d+)/.exec(m)?.[1];
    return `日常检查：audio.cpp 的${n ? ` ${n} 个` : ""}模型都在这台机器上，已为该配置启用`;
  }
  if (/^eSpeak-ng data at /.test(m)) return "日常检查：eSpeak 语音数据的位置";
  if (/^update check failed/.test(m)) return "日常检查：更新源没有连上（这个版本本来就没有更新源，不影响使用）";
  if (/^pruned empty session/.test(m)) return "日常：清掉一个空会话";
  if (entry.level === "ERROR" || entry.level === "CRITICAL") {
    const why = reason(m);
    if (why) return why;
  }
  return null;
}

export const LEVEL_CLASS: Record<string, string> = {
  ERROR: "text-red-500",
  CRITICAL: "text-red-500",
  WARNING: "text-warn",
  INFO: "text-muted-foreground",
  DEBUG: "text-muted-foreground/60",
};

/** One row: an entry, or several consecutive lines that said the same thing. */
export interface LogRow {
  key: number;
  entry: LogEntry;
  /** How many lines this row stands for. 1 for a single line. */
  count: number;
  /** The first line of the run, for "15:16 – 15:21". */
  first: LogEntry;
}

/**
 * Collapse runs of the same routine line into one row; leave events alone.
 *
 * Routine runs are the ones worth folding — forty progress ticks are one
 * progress. An event is never folded into another, because "generation
 * finished" twice is two generations, not one generation with a count.
 */
export function groupRows(entries: LogEntry[]): LogRow[] {
  const rows: LogRow[] = [];
  for (const entry of entries) {
    const last = rows[rows.length - 1];
    const routine = isRoutine(entry);
    if (
      last &&
      routine &&
      isRoutine(last.entry) &&
      last.entry.level === entry.level &&
      last.entry.source === entry.source &&
      shapeOf(last.entry) === shapeOf(entry)
    ) {
      last.count += 1;
      last.entry = entry; // the newest time is the one worth showing
      continue;
    }
    rows.push({ key: entry.key, entry, count: 1, first: entry });
  }
  return rows;
}

/** The lines a person came for, as opposed to the ones the server wrote while
 *  it was working. */
export function isEventRow(row: LogRow): boolean {
  return !isRoutine(row.entry) || row.entry.level === "ERROR" || row.entry.level === "CRITICAL";
}
