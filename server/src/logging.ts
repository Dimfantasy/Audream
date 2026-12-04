/**
 * Console + rotating-file logging.
 *
 * What's needed here is small —
 * a level, a format, a
 * console handler and a size-rotating file handler — so this implements that
 * directly rather than pulling in a logging framework.
 *
 * Every job-related line is tagged with its job id (see jobs.ts), so
 * `grep <job-id>` over the file tells the whole story of one generation without
 * needing to poll the API by hand.
 */

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { envVar } from "./env.js";

/**
 * Kept small on purpose — a job's progress lines are throttled, so even a long
 * run writes a handful of lines, not thousands. 3 x 10MB is months of normal
 * use.
 */
export const LOG_MAX_BYTES = 10_000_000;
export const LOG_BACKUP_COUNT = 3;

/**
 * How many days of lines the file keeps before the oldest are dropped.
 *
 * The log exists to answer "what went wrong just now"; a month-old line is
 * read by nobody and makes the one that matters hard to find. Seven days is
 * long enough for "it broke last week", short enough that the file stays
 * small. `AUDREAM_LOG_KEEP_DAYS` overrides it.
 */
export function logKeepDays(): number {
  const raw = envVar("AUDREAM_LOG_KEEP_DAYS");
  const n = raw === undefined ? NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return 7;
  return Math.min(90, n);
}

/** `2026-12-01 15:21:07` — the date is there so a line can say when it
 *  happened, and so old lines can be dropped without guessing. */
const DATED = /^(\d{4})-(\d{2})-(\d{2}) /;
/** What every line looked like before the date was added. */
const LEGACY = /^\d{2}:\d{2}:\d{2}\s+\w+\s+/;

export type LogLevel = "debug" | "info" | "warning" | "error" | "critical";

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warning: 30,
  error: 40,
  critical: 50,
};

let threshold = LEVELS.info;

/** Per-logger overrides, so one noisy source can be quietened without raising
 *  the global level (the Python did this for httpx). */
const overrides = new Map<string, number>();

interface FileSink {
  path: string;
  fd: number;
  size: number;
}

let sink: FileSink | null = null;

function parseLevel(name: string): number {
  return LEVELS[name.toLowerCase() as LogLevel] ?? LEVELS.info;
}

export const LOG_LEVELS = Object.keys(LEVELS) as LogLevel[];

/**
 * The level to run at: `--log-level` if given, else `AUDREAM_LOG_LEVEL`, else
 * info.
 *
 * The environment variable exists because nothing that starts the server
 * passes the flag: not `npm run dev`, the Docker image or the desktop app.
 * All of them inherit the environment, so one variable reaches every one.
 * `"warn"` is accepted for `"warning"`, since that's what people type. An
 * unknown value is reported rather than silently treated as info, so a typo
 * doesn't look like "debug logging shows nothing new".
 */
export function resolveLogLevel(
  flag: string | undefined,
  env: string | undefined = envVar("AUDREAM_LOG_LEVEL"),
): { level: LogLevel; source: "flag" | "env" | "default"; invalid: string | null } {
  const pick = (raw: string | undefined): LogLevel | null => {
    const v = raw?.trim().toLowerCase();
    if (!v) return null;
    if (v === "warn") return "warning";
    return (LOG_LEVELS as string[]).includes(v) ? (v as LogLevel) : null;
  };
  for (const [raw, source] of [
    [flag, "flag"],
    [env, "env"],
  ] as const) {
    if (raw === undefined || !raw.trim()) continue;
    const level = pick(raw);
    return level ? { level, source, invalid: null } : { level: "info", source, invalid: raw };
  }
  return { level: "info", source: "default", invalid: null };
}

function stamp(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  );
}

/** How often a long-running server re-checks the file for lines that have
 *  aged out. Hourly is plenty: the cutoff moves once a day. */
const PRUNE_EVERY_MS = 60 * 60 * 1000;
let lastPrune = 0;

/**
 * The lines of a log that are still inside the retention window.
 *
 * Lines carry their own date, so this is a filter rather than a guess. A line
 * with no date of its own — a stack trace's `    at …`, or anything written
 * before the date was added — belongs to the dated line above it and goes when
 * that one goes.
 */
export function pruneLines(lines: string[], days: number, now: Date = new Date()): string[] {
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  const p = (n: number) => String(n).padStart(2, "0");
  const limit = `${cutoff.getFullYear()}-${p(cutoff.getMonth() + 1)}-${p(cutoff.getDate())}`;
  let day = "";
  return lines.filter((line) => {
    const m = DATED.exec(line);
    if (m) day = `${m[1]}-${m[2]}-${m[3]}`;
    // Nothing dated above it: keep it rather than silently eating a line the
    // server had no way to date.
    if (!day) return true;
    // ISO dates compare as strings, which is the whole reason for the format.
    return day >= limit;
  });
}

/** Rewrite the file without its stale lines. Returns how many went. */
function pruneFile(path: string, days: number): number {
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch {
    return 0;
  }
  const lines = text.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const kept = pruneLines(lines, days);
  if (kept.length === lines.length) return 0;
  const tmp = `${path}.tmp`;
  try {
    writeFileSync(tmp, kept.length ? `${kept.join("\n")}\n` : "", "utf-8");
    renameSync(tmp, path);
  } catch {
    return 0;
  }
  return lines.length - kept.length;
}

/**
 * Drop rotated backups that are older than the window.
 *
 * A rotated file's mtime is its last write, which is a fair answer to "when
 * is this from". Without this the size-rotation files would pile up forever
 * even though the live file is pruned.
 */
function pruneBackups(path: string, days: number): void {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  for (let i = 1; i <= LOG_BACKUP_COUNT; i++) {
    const file = `${path}.${i}`;
    try {
      if (statSync(file).mtimeMs < cutoff) rmSync(file, { force: true });
    } catch {
      /* not there, or in use: nothing to prune */
    }
  }
}

/** Shift `.1` → `.2` … and the live file into `.1`. */
function shiftBackups(path: string): void {
  rmSync(`${path}.${LOG_BACKUP_COUNT}`, { force: true });
  for (let i = LOG_BACKUP_COUNT - 1; i >= 1; i--) {
    const from = `${path}.${i}`;
    if (existsSync(from)) renameSync(from, `${path}.${i + 1}`);
  }
  renameSync(path, `${path}.1`);
}

/**
 * One-time: a log written before lines carried a date cannot be aged, so it is
 * moved aside rather than mixed into the new file. It stays on disk as `.1`
 * for a while (the backup pruner deletes it after the retention window) and
 * the live file starts clean.
 */
function archiveLegacy(path: string): void {
  let last = "";
  try {
    const lines = readFileSync(path, "utf-8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i]) {
        last = lines[i]!;
        break;
      }
    }
  } catch {
    return;
  }
  if (!last || DATED.test(last) || !LEGACY.test(last)) return;
  try {
    shiftBackups(path);
  } catch {
    /* nothing to archive */
  }
}

function openSink(path: string): FileSink | null {
  try {
    mkdirSync(dirname(path), { recursive: true });
    archiveLegacy(path);
    const days = logKeepDays();
    pruneFile(path, days);
    pruneBackups(path, days);
    lastPrune = Date.now();
    const fd = openSync(path, "a");
    const size = existsSync(path) ? statSync(path).size : 0;
    return { path, fd, size };
  } catch (exc) {
    // Logging setup must not crash the server.
    console.warn(
      `${stamp()} WARNING audream: could not open log file ${path} ` +
        `(${String(exc)}); logging to console only`,
    );
    return null;
  }
}

/** Size-check-and-rotate, matching RotatingFileHandler: `.log` -> `.log.1`,
 *  each backup shifting up one and the oldest dropped. */
function rotate(current: FileSink): void {
  closeSync(current.fd);
  shiftBackups(current.path);
  current.fd = openSync(current.path, "a");
  current.size = 0;
}

/** Re-open the sink around a prune: replacing the file under an open handle
 *  would leave the handle writing to a file nobody can see. */
function pruneSink(current: FileSink): void {
  try {
    closeSync(current.fd);
  } catch {
    /* already closed */
  }
  const days = logKeepDays();
  pruneFile(current.path, days);
  pruneBackups(current.path, days);
  try {
    current.fd = openSync(current.path, "a");
    current.size = statSync(current.path).size;
  } catch {
    sink = null;
  }
}


function emit(level: number, levelName: string, name: string, message: string): void {
  const effective = overrides.get(name) ?? threshold;
  if (level < effective) return;
  const line = `${stamp()} ${levelName.toUpperCase().padEnd(7)} ${name}: ${message}`;
  if (level >= LEVELS.warning) console.error(line);
  else console.log(line);
  if (sink === null) return;
  // Once an hour, take the lines that have aged out with them.
  if (Date.now() - lastPrune > PRUNE_EVERY_MS) {
    lastPrune = Date.now();
    pruneSink(sink);
    if (sink === null) return;
  }
  const bytes = Buffer.from(`${line}\n`, "utf-8");
  try {
    if (sink.size + bytes.length > LOG_MAX_BYTES) {
      rotate(sink);
      pruneBackups(sink.path, logKeepDays());
    }
    writeSync(sink.fd, bytes);
    sink.size += bytes.length;
  } catch {
    // A full disk or a rotation losing a race with another process must not
    // take the server down; the console handler still has the line.
  }
}

export class Logger {
  constructor(private readonly name: string) {}

  debug(message: string): void {
    emit(LEVELS.debug, "debug", this.name, message);
  }
  info(message: string): void {
    emit(LEVELS.info, "info", this.name, message);
  }
  warning(message: string): void {
    emit(LEVELS.warning, "warning", this.name, message);
  }
  error(message: string): void {
    emit(LEVELS.error, "error", this.name, message);
  }
  critical(message: string): void {
    emit(LEVELS.critical, "critical", this.name, message);
  }
}

export function getLogger(name: string): Logger {
  return new Logger(name);
}

/** Raise the floor for one logger by name — the Python muted httpx this way. */
export function setLoggerLevel(name: string, level: string): void {
  overrides.set(name, parseLevel(level));
}

/**
 * Console + a rotating file at `logPath`. Calling twice re-points the file
 * sink rather than doubling every line, which is what adding a second set of
 * handlers in Python would have done — duplicate output reads as the server
 * doing everything twice.
 */
export function configureLogging(logLevel: string, logPath: string): void {
  threshold = parseLevel(logLevel);
  if (sink !== null) {
    try {
      closeSync(sink.fd);
    } catch {
      /* already gone */
    }
    sink = null;
  }
  sink = openSink(logPath);
  // service.tailLog() reads this to show the log in the app.
  process.env.AUDREAM_LOG_FILE = logPath;
}
