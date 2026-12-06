/**
 * The release history, as the update page shows it.
 *
 * The source is the repository's own `CHANGELOG.md`: the build step parses it
 * into `dist/changelog.json` (see `scripts/copy-assets.mjs`), so the app carries
 * the history of the versions it can run without asking the network for it. A
 * version that is *newer* than the build cannot be in that file — its notes come
 * from the update manifest instead, and the page puts them on top.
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

/** How many released versions the page lists. Five is a screenful of rows. */
export const CHANGELOG_SHOWN = 5;

let cached: ChangelogEntry[] | null = null;

/**
 * The history this build shipped with, newest first.
 *
 * `dist/changelog.json` is written by the build (see `scripts/copy-assets.mjs`)
 * from the repository's `CHANGELOG.md`. A build without it — `tsc` run alone in
 * a checkout, or an install from an older package — answers with an empty list
 * rather than throwing: the update page then shows only the newer version's
 * notes, which is still the useful half.
 */
export function readChangelog(): ChangelogEntry[] {
  if (cached) return cached;
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const file = join(here, "changelog.json");
    if (!existsSync(file)) return (cached = []);
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    cached = Array.isArray(parsed)
      ? parsed
          .filter(
            (entry): entry is ChangelogEntry =>
              typeof entry === "object" &&
              entry !== null &&
              typeof (entry as ChangelogEntry).version === "string" &&
              Array.isArray((entry as ChangelogEntry).notes),
          )
          .map((entry) => ({
            version: entry.version,
            date: entry.date ?? null,
            notes: entry.notes.filter((note) => typeof note === "string"),
          }))
      : [];
  } catch {
    cached = [];
  }
  return cached;
}
