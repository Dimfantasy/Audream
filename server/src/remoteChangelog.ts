/**
 * The release notes as the *release* has them, not as this build froze them.
 *
 * Every release carries its own `CHANGELOG.md` and `CHANGELOG.zh.md`, so
 * `releases/latest/download/CHANGELOG.md` always describes every version that
 * exists — including the one this build has never heard of. Reading them from
 * there is what lets the update page say what a *new* version changed without
 * shipping a new build first, and it is also how a note corrected after its
 * release reaches installs that never updated.
 *
 * The files are plain Markdown parsed by the same `parseChangelog` the build
 * uses, so a release asset and the bundled copy cannot disagree about format.
 * Both are small (a hundred kilobytes), fetched on the same daily schedule as
 * the version check, through the same mirrors, and anything that goes wrong
 * falls back to the bundled history: the page must never fail to open because
 * GitHub did not answer.
 *
 * The last good answer is kept on disk (`changelog-cache.json`), so a restart
 * offline still shows the newest notes rather than reverting to the build's.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ChangelogEntry } from "./changelog.js";
import { pairChangelogs, parseChangelog } from "./changelog.js";
import { getLogger } from "./logging.js";

const _logger = getLogger("audream.changelog");
const log = { info: (m: string) => _logger.info(m), warn: (m: string) => _logger.warning(m) };

/** What a release carries. Two files, one language each. */
export const CHANGELOG_ASSETS = { english: "CHANGELOG.md", chinese: "CHANGELOG.zh.md" } as const;

export const CACHE_FILE = "changelog-cache.json";

const TIMEOUT_MS = 8_000;

/** Every URL that could hold one of those assets, mirrors first, GitHub last. */
export function changelogAssetUrls(
  repo: string,
  prefixes: readonly string[],
  asset: string,
): string[] {
  const raw = `https://github.com/${repo}/releases/latest/download/${asset}`;
  return prefixes.map((prefix) => `${prefix}${raw}`);
}

/** The first of these URLs that answers with text, or null when none does. */
async function firstText(
  urls: readonly string[],
  fetchFn: typeof fetch,
  userAgent: string,
): Promise<string | null> {
  for (const url of urls) {
    try {
      const res = await fetchFn(url, {
        method: "GET",
        redirect: "follow",
        headers: { accept: "text/plain, text/markdown;q=0.9, */*;q=0.5", "user-agent": userAgent },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const text = await res.text();
      if (text.trim()) return text;
    } catch {
      /* the next mirror, or GitHub itself */
    }
  }
  return null;
}

export interface ChangelogSource {
  /** `owner/name`. */
  repo: string;
  /** Mirror prefixes, highest priority first; `""` (GitHub) is last. */
  prefixes: readonly string[];
  fetch?: typeof fetch;
  userAgent?: string;
}

/**
 * Both files, parsed and paired, newest version first — or null when the
 * English one could not be read (there is nothing to show without it). A
 * missing Chinese file is not a failure: the entries come back untranslated.
 */
export async function fetchReleaseChangelog(source: ChangelogSource): Promise<ChangelogEntry[] | null> {
  const fetchFn = source.fetch ?? fetch;
  const userAgent = source.userAgent ?? "Audream";
  const urls = (asset: string) => changelogAssetUrls(source.repo, source.prefixes, asset);

  const [english, chinese] = await Promise.all([
    firstText(urls(CHANGELOG_ASSETS.english), fetchFn, userAgent),
    firstText(urls(CHANGELOG_ASSETS.chinese), fetchFn, userAgent),
  ]);
  if (!english) return null;
  const entries = parseChangelog(english);
  if (entries.length === 0) return null;
  return chinese ? pairChangelogs(entries, parseChangelog(chinese)) : entries;
}

export function cachedChangelogPath(dir: string): string {
  return join(dir, CACHE_FILE);
}

/** The entries saved last time, or null when there are none worth trusting. */
export function readCachedChangelog(dir: string): ChangelogEntry[] | null {
  try {
    const file = cachedChangelogPath(dir);
    if (!existsSync(file)) return null;
    const raw = JSON.parse(readFileSync(file, "utf8")) as { entries?: unknown };
    if (!Array.isArray(raw.entries)) return null;
    const entries = raw.entries.filter((entry): entry is ChangelogEntry => {
      if (!entry || typeof entry !== "object") return false;
      const item = entry as ChangelogEntry;
      return typeof item.version === "string" && Array.isArray(item.notes);
    });
    return entries.length > 0 ? entries : null;
  } catch {
    return null;
  }
}

export function saveCachedChangelog(dir: string, entries: ChangelogEntry[]): void {
  try {
    writeFileSync(
      cachedChangelogPath(dir),
      `${JSON.stringify({ fetched_at: new Date().toISOString(), entries })}\n`,
      "utf8",
    );
  } catch (exc) {
    log.warn(`could not cache the changelog: ${exc instanceof Error ? exc.message : exc}`);
  }
}
