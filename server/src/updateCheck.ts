/**
 * "Is there a newer version?" — the one request Audream makes on its own.
 *
 * Once a day (at most) a running server asks for a *manifest*: a small JSON
 * that says what the newest version is, what changed, and where its installer
 * can be downloaded from. The manifest is a release asset
 * (`releases/latest/download/latest.json`), so it is uploaded with the build
 * rather than kept in code.
 *
 * The request is a plain GET with a user-agent: no install id, no account, no
 * machine name and no cookie. Every failure is swallowed and logged: offline,
 * a slow network or a mirror that died must never reach the person using the
 * app.
 *
 * ## Mirrors
 *
 * github.com is not reachable from everywhere (it is not, from mainland China),
 * so a *prefix* can be put in front of any GitHub URL to fetch it through a
 * public mirror: `https://ghfast.top/https://github.com/...`. The list is tried
 * in order, GitHub itself last. It is configuration — these services come and
 * go — and the first entry is the app's own accelerator setting, the same one
 * the engine downloads use, so it is set once.
 *
 * ## Two manifest shapes
 *
 * The project's own endpoint (`https://audream.app/api/update`) answers
 * `{ latest, url }`. A fork that publishes `latest.json` on GitHub answers the
 * richer shape below. Both are understood.
 *
 * A build that names no repository has no feed at all: it does not ask, and
 * says so (see `disabled_by: "repo"`).
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Config } from "./config.js";
import { VERSION } from "./config.js";
import { setRemoteChangelog } from "./changelog.js";
import { fetchReleaseChangelog, readCachedChangelog, saveCachedChangelog } from "./remoteChangelog.js";
import { getLogger } from "./logging.js";
import { envVar } from "./env.js";

const _logger = getLogger("audream.update");
const log = { info: (m: string) => _logger.info(m), warn: (m: string) => _logger.warning(m) };

/** Where the question goes when a build predates `latest.json` and names no
 *  repository. Overridable for tests and for a fork's own host. */
export const DEFAULT_UPDATE_URL = "https://audream.app/api/update";

/** Public GitHub mirrors, tried in this order. Free services: they are
 *  configuration, not promises — `AUDREAM_UPDATE_MIRRORS` replaces the list
 *  (comma separated), and an empty value turns mirroring off. */
export const DEFAULT_MIRRORS = ["https://ghfast.top/", "https://gh-proxy.com/"];

/** Ask again no sooner than this after a good answer. A little under a day so
 *  a server left running does not drift past 24 h between asks. */
export const MIN_INTERVAL_MS = 20 * 60 * 60 * 1000;
/** Wait this long after startup before the first ask: it is not worth slowing
 *  a launch for, and a server that dies in its first minute never asks. */
const FIRST_CHECK_DELAY_MS = 30_000;
/** How often to look at the clock while running. */
const TICK_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 8_000;
const THROTTLE_FILE = "update-check.json";

/** One downloadable installer. `url` is the GitHub release asset; mirrors are
 *  composed from it at download time (see `installCandidates`). */
export interface UpdateAsset {
  label: string;
  url: string;
  sha256: string | null;
  size: number | null;
}

/** Why no check will happen. `"repo"` is "this build names no update source". */
export type DisabledReason = "env" | "setting" | "repo" | null;

export interface UpdateStatus {
  /** Whether a check will happen: the setting is on and a source is configured. */
  enabled: boolean;
  disabled_by: DisabledReason;
  current: string;
  latest: string | null;
  /** True when `latest` is newer than `current`. */
  available: boolean;
  /** Release page for `latest`. */
  url: string | null;
  /** What the release says changed, as Markdown. Null when the manifest does
   *  not carry it — the page then offers the release link instead. */
  notes: string | null;
  /** The same notes in Chinese, when the manifest carries them. */
  notes_zh: string | null;
  notes_url: string | null;
  /** `https://github.com/<repo>/compare/v<old>...v<new>` — the diff an agent
   *  reads to migrate a customised install. */
  compare_url: string | null;
  repo: string | null;
  downloads: UpdateAsset[];
  /** ISO time of the last answer, or null if there has not been one. */
  checked_at: string | null;
  /** The endpoint asked, so the Settings page can say where the request goes. */
  endpoint: string;
  error: string | null;
}

interface Saved {
  checked_at: string;
  latest: string | null;
  url: string | null;
  notes?: string | null;
  notes_zh?: string | null;
  notes_url?: string | null;
  compare_url?: string | null;
  repo?: string | null;
  downloads?: UpdateAsset[];
}

/** `1.10.0` > `1.9.2`. Prereleases compare by their numeric core only. */
export function isNewer(latest: string, current: string): boolean {
  const parts = (v: string) =>
    v
      .replace(/^v/i, "")
      .split("-")[0]!
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parts(latest);
  const b = parts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

const VERSION_RE = /^\d+(\.\d+){1,3}(-[0-9A-Za-z.-]+)?$/;

/** `owner/name`, exactly. A repo is pasted into URLs, so anything else is
 *  refused rather than escaped. */
export function validRepo(repo: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(repo.trim());
}

/** The prefixes to try in front of a GitHub URL, highest priority first.
 *  `""` (GitHub itself) is always last. */
export function mirrorPrefixes(configured?: string | null): string[] {
  const raw = envVar("AUDREAM_UPDATE_MIRRORS");
  const own = configured?.trim();
  // An unset accelerator is not "try GitHub first": GitHub is the last entry
  // always, because the mirrors are the reason a mainland install can reach it
  // at all. `AUDREAM_UPDATE_MIRRORS=""` is the way to say "GitHub only".
  const list = raw === undefined ? [...(own ? [own] : []), ...DEFAULT_MIRRORS] : raw.split(",");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...list, ""]) {
    const trimmed = item.trim();
    const prefix = trimmed ? (trimmed.endsWith("/") ? trimmed : `${trimmed}/`) : "";
    if (seen.has(prefix)) continue;
    seen.add(prefix);
    out.push(prefix);
  }
  return out;
}

/** Every URL that could hold a GitHub asset, in the order worth trying: each
 *  mirror prefix first, the original URL last. */
export function installCandidates(url: string, configured?: string | null): string[] {
  if (!/^https:\/\/github\.com\//i.test(url)) return [url];
  return mirrorPrefixes(configured).map((prefix) => `${prefix}${url}`);
}

/** The manifest URLs to ask, in order. Empty means this build has no source. */
export function manifestUrls(configured: string | null, accelerator?: string | null): string[] {
  const explicit = envVar("AUDREAM_UPDATE_URL")?.trim();
  if (explicit) return [explicit];
  const repo = envVar("AUDREAM_UPDATE_REPO")?.trim() || configured?.trim() || "";
  // No repository, no manifest: a fork must not silently ask the upstream
  // project, whose newest version would be somebody else's build.
  if (!validRepo(repo)) return [];
  const raw = `https://github.com/${repo}/releases/latest/download/latest.json`;
  return mirrorPrefixes(accelerator).map((prefix) => `${prefix}${raw}`);
}

export interface UpdateCheckerOptions {
  fetch?: typeof fetch;
  now?: () => number;
  /** Defaults to this server's own version. */
  version?: string;
}

export class UpdateChecker {
  private readonly config: Config;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly version: string;
  private saved: Saved | null = null;
  private error: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<UpdateStatus> | null = null;

  constructor(config: Config, opts: UpdateCheckerOptions = {}) {
    this.config = config;
    this.fetchFn = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.version = opts.version ?? VERSION;
    this.saved = this.load();
    // The last changelog the release feed answered, so an offline restart keeps
    // the newest notes instead of falling back to this build's copy.
    const cached = readCachedChangelog(this.config.paths.base);
    if (cached) setRemoteChangelog(cached);
  }

  private get file(): string {
    // `base`, not the profile directory: one install is one count, however many
    // profiles it has.
    return join(this.config.paths.base, THROTTLE_FILE);
  }

  private load(): Saved | null {
    try {
      if (!existsSync(this.file)) return null;
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Saved>;
      if (typeof raw.checked_at !== "string") return null;
      return {
        checked_at: raw.checked_at,
        latest: typeof raw.latest === "string" ? raw.latest : null,
        url: typeof raw.url === "string" ? raw.url : null,
        notes: typeof raw.notes === "string" ? raw.notes : null,
        notes_zh: typeof raw.notes_zh === "string" ? raw.notes_zh : null,
        notes_url: typeof raw.notes_url === "string" ? raw.notes_url : null,
        compare_url: typeof raw.compare_url === "string" ? raw.compare_url : null,
        repo: typeof raw.repo === "string" ? raw.repo : null,
        downloads: Array.isArray(raw.downloads) ? raw.downloads : [],
      };
    } catch {
      return null;
    }
  }

  private persist(): void {
    if (!this.saved) return;
    try {
      writeFileSync(this.file, JSON.stringify(this.saved), "utf8");
    } catch (exc) {
      log.warn(`could not save the update check time: ${exc instanceof Error ? exc.message : exc}`);
    }
  }

  /** Where the request goes, for the Settings page's disclosure. Empty when
   *  this build names no source. */
  endpoint(): string {
    return manifestUrls(this.repoSetting(), this.accelerator())[0] ?? "";
  }

  /** The accelerator the user configured for engine downloads; updates share
   *  it so the setting is set once. */
  private accelerator(): string {
    return (this.config.settings as { accelerator_prefix?: string }).accelerator_prefix ?? "";
  }

  /** The repository the user configured, if any. */
  private repoSetting(): string | null {
    const value = (this.config.settings as { update_repo?: string | null }).update_repo;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  /** Why no check will happen, or null when one will. */
  private disabledBy(): DisabledReason {
    const env = envVar("AUDREAM_UPDATE_CHECK");
    if (env !== undefined && /^(0|false|off|no)$/i.test(env.trim())) return "env";
    if (!this.config.settings.update_check) return "setting";
    // Nothing to ask: a build that names no repository has no release feed.
    if (manifestUrls(this.repoSetting(), this.accelerator()).length === 0) return "repo";
    return null;
  }

  status(): UpdateStatus {
    const disabledBy = this.disabledBy();
    const latest = this.saved?.latest ?? null;
    return {
      enabled: disabledBy === null,
      disabled_by: disabledBy,
      current: this.version,
      latest,
      // A turned-off check shows nothing, even from an older answer: the page
      // must not nag someone who said no.
      available: disabledBy === null && latest !== null && isNewer(latest, this.version),
      url: disabledBy === null ? (this.saved?.url ?? null) : null,
      notes: disabledBy === null ? (this.saved?.notes ?? null) : null,
      notes_zh: disabledBy === null ? (this.saved?.notes_zh ?? null) : null,
      notes_url: disabledBy === null ? (this.saved?.notes_url ?? null) : null,
      compare_url: disabledBy === null ? (this.saved?.compare_url ?? null) : null,
      repo: this.saved?.repo ?? this.repoSetting(),
      downloads: disabledBy === null ? (this.saved?.downloads ?? []) : [],
      checked_at: this.saved?.checked_at ?? null,
      endpoint: this.endpoint(),
      error: this.error,
    };
  }

  /** Begin the background schedule. Safe to call when disabled: the setting is
   *  read at each tick, so turning it on later takes effect without a restart. */
  start(): void {
    if (this.timer) return;
    const first = setTimeout(() => void this.tick(), FIRST_CHECK_DELAY_MS);
    first.unref();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    this.firstTimer = first;
  }

  private firstTimer: NodeJS.Timeout | null = null;

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.timer = null;
    this.firstTimer = null;
  }

  private async tick(): Promise<void> {
    if (this.disabledBy() !== null) return;
    if (this.saved) {
      const age = this.now() - Date.parse(this.saved.checked_at);
      if (Number.isFinite(age) && age >= 0 && age < MIN_INTERVAL_MS) return;
    }
    await this.check();
  }

  /**
   * Ask now, whatever the throttle says. This is what the "Check now" button
   * calls, and it is still refused when the check is turned off.
   */
  check(): Promise<UpdateStatus> {
    if (this.disabledBy() !== null) return Promise.resolve(this.status());
    // One request at a time: a double-click must not be counted twice.
    this.inFlight ??= this.ask().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  /** Ask every mirror in turn until one answers with something usable. */
  private async ask(): Promise<UpdateStatus> {
    const urls = manifestUrls(this.repoSetting(), this.accelerator());
    const errors: string[] = [];
    for (const url of urls) {
      try {
        const saved = await this.askOne(url);
        this.saved = saved;
        this.error = null;
        this.persist();
        log.info(
          `update check: running ${this.version}, latest ${saved.latest ?? "unknown"}` +
            (saved.latest && isNewer(saved.latest, this.version) ? " (newer available)" : ""),
        );
        // The history as the release tells it, including versions newer than
        // this build. Not awaited: the page must open on the answer we have.
        void this.refreshChangelog();
        return this.status();
      } catch (exc) {
        let host = url;
        try {
          host = new URL(url).host;
        } catch {
          /* keep the raw string */
        }
        errors.push(`${host}: ${exc instanceof Error ? exc.message : String(exc)}`);
      }
    }
    this.error = errors[0] ?? "No update source is configured.";
    log.info(`update check failed: ${errors.join(" · ")}`);
    return this.status();
  }

  /**
   * Read the changelog the newest release carries, in both languages.
   *
   * Best-effort by design: a release that predates the two files, a mirror that
   * is down, or no network at all leaves the bundled history in place, which is
   * what the page was showing anyway.
   */
  async refreshChangelog(): Promise<void> {
    const repo = this.repoSetting();
    if (!repo) return;
    try {
      const entries = await fetchReleaseChangelog({
        repo,
        prefixes: mirrorPrefixes(this.accelerator()),
        userAgent: `Audream/${this.version}`,
      });
      if (!entries) return;
      setRemoteChangelog(entries);
      saveCachedChangelog(this.config.paths.base, entries);
      log.info(`changelog: ${entries.length} versions read from the release`);
    } catch (exc) {
      log.warn(`changelog: could not read the release's files: ${exc instanceof Error ? exc.message : exc}`);
    }
  }

  /**
   * One URL. Understands both shapes:
   *
   *   `{ latest, url }`       — the project's own endpoint
   *   `{ version, notes, … }` — a `latest.json` release asset
   */
  private async askOne(url: string): Promise<Saved> {
    const res = await this.fetchFn(url, {
      method: "GET",
      redirect: "follow",
      headers: { accept: "application/json", "user-agent": `Audream/${this.version}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    const body = (await res.json()) as Record<string, unknown>;
    const checked_at = new Date(this.now()).toISOString();

    const rawVersion = typeof body.version === "string" ? body.version : body.latest;
    const latest =
      typeof rawVersion === "string" && VERSION_RE.test(rawVersion.replace(/^v/i, ""))
        ? rawVersion.replace(/^v/i, "")
        : null;
    if (latest === null) throw new Error("no version in the answer");

    const page = firstString(body.url, body.notes_url, body.html_url);
    const repo = typeof body.repo === "string" && validRepo(body.repo) ? body.repo.trim() : null;
    return {
      checked_at,
      latest,
      url: page && /^https:\/\//.test(page) ? page : null,
      notes: typeof body.notes === "string" ? body.notes : null,
      notes_zh: typeof body.notes_zh === "string" ? body.notes_zh : null,
      notes_url: typeof body.notes_url === "string" ? body.notes_url : null,
      compare_url: typeof body.compare_url === "string" ? body.compare_url : null,
      repo,
      downloads: parseDownloads(body.downloads),
    };
  }
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value) return value;
  }
  return null;
}

/** Keep only the entries a download can actually use: an https URL, and a
 *  sha256 that is a sha256 (`""` and garbage are dropped rather than trusted). */
function parseDownloads(raw: unknown): UpdateAsset[] {
  if (!Array.isArray(raw)) return [];
  const out: UpdateAsset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const url = typeof entry.url === "string" ? entry.url : null;
    if (!url) continue;
    // https, or a loopback address — the second is how a test fixture is
    // served, and nothing but this machine is reachable at one.
    if (!/^https:\/\//i.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url)) continue;
    const sha = typeof entry.sha256 === "string" ? entry.sha256.trim().toLowerCase() : null;
    out.push({
      label: typeof entry.label === "string" && entry.label ? entry.label : "Download",
      url,
      sha256: sha && /^[0-9a-f]{64}$/.test(sha) ? sha : null,
      size: typeof entry.size === "number" && Number.isFinite(entry.size) && entry.size > 0 ? entry.size : null,
    });
  }
  return out;
}
