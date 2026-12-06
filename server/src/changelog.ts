/**
 * The release history, as the update page shows it.
 *
 * The source is the repository's own `CHANGELOG.md` (English) and
 * `CHANGELOG.zh.md` (the same versions in Chinese): the build step parses both
 * into `dist/changelog.json` (see `scripts/copy-assets.mjs`), so the app carries
 * the history of the versions it can run without asking the network for it. A
 * version that is *newer* than the build cannot be in that file — its notes come
 * from the update manifest, and the release itself carries both files as
 * assets, which `remoteChangelog.ts` fetches (see `mergeChangelog`).
 *
 * Parsing rather than hand-maintaining a second file is deliberate: there is
 * exactly one place a release is described, and it is the one a person writes
 * when they cut the release.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface ChangelogEntry {
  /** "0.6.7" — the heading's bracketed version, without the v. */
  version: string;
  /** "2026-12-05", or null when the heading carried no date. */
  date: string | null;
  /** One string per bullet, `**bold**` left in place for the UI to render. */
  notes: string[];
  /** The same notes in Chinese, index for index. Absent when `CHANGELOG.zh.md`
   *  does not cover this version, and the page then shows the English. */
  notes_zh?: string[];
}

const HEADING = /^##\s+\[([^\]]+)\](?:\s*-\s*([0-9]{4}-[0-9]{2}-[0-9]{2}))?\s*$/;
const BULLET = /^[-*]\s+(.*)$/;

/**
 * The versions in `markdown`, newest first, with the unreleased section left
 * out: it describes what the next build will have, and it has no version to
 * match a release against.
 */
export function parseChangelog(markdown: string): ChangelogEntry[] {
  const entries: ChangelogEntry[] = [];
  let current: ChangelogEntry | null = null;
  let bullet: string | null = null;

  const flush = () => {
    if (current && bullet) current.notes.push(bullet.trim());
    bullet = null;
  };

  for (const raw of markdown.split(/\r?\n/)) {
    const heading = HEADING.exec(raw);
    if (heading) {
      flush();
      const version = heading[1]!.trim();
      const skipped = /^unreleased$/i.test(version);
      current = skipped ? null : { version, date: heading[2] ?? null, notes: [] };
      if (current) entries.push(current);
      continue;
    }
    if (!current) continue;
    // A sub-heading ("### Fixed") ends the bullet above it and is dropped: the
    // bullets' own bold lead is what a reader scans, and a label per group
    // inside an accordion is one level of nesting too many.
    if (/^#{2,}\s/.test(raw)) {
      flush();
      continue;
    }
    const item = BULLET.exec(raw);
    if (item) {
      flush();
      bullet = item[1]!;
      continue;
    }
    // An indented line that is not a new bullet continues the one above.
    if (bullet && raw.trim() !== "") bullet += ` ${raw.trim()}`;
    else if (raw.trim() === "") flush();
  }
  flush();
  return entries.filter((entry) => entry.notes.length > 0);
}

/**
 * Hang the Chinese notes on the English entries, version by version.
 *
 * A version only takes its Chinese when both files have the *same number* of
 * bullets in it: the two are aligned by position, and a section that drifted by
 * one bullet would otherwise label every following paragraph with the one
 * before it. A version that disagrees is left in English — visibly untranslated
 * rather than quietly mislabelled.
 */
export function pairChangelogs(english: ChangelogEntry[], chinese: ChangelogEntry[]): ChangelogEntry[] {
  const byVersion = new Map(chinese.map((entry) => [entry.version, entry.notes]));
  return english.map((entry) => {
    const zh = byVersion.get(entry.version);
    if (!zh || zh.length !== entry.notes.length) return entry;
    return { ...entry, notes_zh: zh };
  });
}

/** Newest first. `1.10.0` goes above `1.9.2`; a prerelease compares on its core. */
function compareVersions(a: string, b: string): number {
  const core = (version: string) =>
    version
      .replace(/^v/i, "")
      .split("-")[0]!
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);
  const x = core(a);
  const y = core(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const order = (y[i] ?? 0) - (x[i] ?? 0);
    if (order !== 0) return order;
  }
  return 0;
}

/**
 * What the build shipped, with what the release feed answered laid over it.
 *
 * The fetched copy wins for a version both have — that is how a note corrected
 * after its release reaches an install that never updates — and a version only
 * the feed has (one released after this build) is added on top. A fetched entry
 * without Chinese does not take the bundled Chinese away with it: the two
 * describe the same version, and only one of them is translated.
 */
export function mergeChangelog(
  bundled: ChangelogEntry[],
  remote: ChangelogEntry[] | null,
): ChangelogEntry[] {
  if (!remote || remote.length === 0) return bundled;
  const merged = new Map<string, ChangelogEntry>();
  for (const entry of bundled) merged.set(entry.version, entry);
  for (const entry of remote) {
    const existing = merged.get(entry.version);
    merged.set(entry.version, { ...entry, notes_zh: entry.notes_zh ?? existing?.notes_zh });
  }
  return [...merged.values()].sort((a, b) => compareVersions(a.version, b.version));
}

/** How many released versions the page lists. Five is a screenful of rows. */
export const CHANGELOG_SHOWN = 5;

let bundledCache: ChangelogEntry[] | null = null;
let remoteEntries: ChangelogEntry[] | null = null;

/** The history fetched from the release, replacing the bundled copy for the
 *  versions it covers. Null clears it (a test, or a feed that stopped). */
export function setRemoteChangelog(entries: ChangelogEntry[] | null): void {
  remoteEntries = entries;
}

/**
 * The history this build shipped with, newest first, with the fetched copy laid
 * over it.
 *
 * `dist/changelog.json` is written by the build (see `scripts/copy-assets.mjs`)
 * from the repository's `CHANGELOG.md` and `CHANGELOG.zh.md`. A build without it
 * — `tsc` run alone in a checkout, or an install from an older package —
 * answers with an empty list rather than throwing: the update page then shows
 * only the newer version's notes, which is still the useful half.
 */
export function readChangelog(): ChangelogEntry[] {
  return mergeChangelog(bundledEntries(), remoteEntries);
}

function bundledEntries(): ChangelogEntry[] {
  if (bundledCache) return bundledCache;
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const file = join(here, "changelog.json");
    if (!existsSync(file)) return (bundledCache = []);
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    bundledCache = Array.isArray(parsed)
      ? parsed
          .filter(
            (entry): entry is ChangelogEntry =>
              typeof entry === "object" &&
              entry !== null &&
              typeof (entry as ChangelogEntry).version === "string" &&
              Array.isArray((entry as ChangelogEntry).notes),
          )
          .map((entry) => {
            const notes = entry.notes.filter((note) => typeof note === "string");
            const zh = Array.isArray(entry.notes_zh)
              ? entry.notes_zh.filter((note) => typeof note === "string")
              : null;
            return {
              version: entry.version,
              date: entry.date ?? null,
              notes,
              // Same rule as `pairChangelogs`: only a full-length copy counts.
              ...(zh && zh.length === notes.length ? { notes_zh: zh } : {}),
            };
          })
      : [];
  } catch {
    bundledCache = [];
  }
  return bundledCache;
}
