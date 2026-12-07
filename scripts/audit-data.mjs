#!/usr/bin/env node
/**
 * Compare `data\` with the library database: files nothing points at, caches
 * whose subject is gone, rows whose file is missing.
 *
 *   node scripts/audit-data.mjs [--data D:\Audream\data] [--json]
 *
 * Read-only. Deleting is a decision, not part of an audit - and the trap this
 * catches often is a file that *looks* orphaned because its reference lives in
 * a table you did not think of (`voice-*.wav` is named by `voice_samples`, the
 * studio's `.mp4` and `.sprite.png` by `story_videos`), so every check here
 * resolves against the column that actually holds it.
 */

import { readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const dataFlag = args.indexOf("--data");
const data = dataFlag >= 0 ? resolve(args[dataFlag + 1]) : resolve(repo, "..", "data");
const json = args.includes("--json");

const module = await import(pathToFileURL(join(repo, "node_modules", "better-sqlite3", "lib", "index.js")).href);
const db = new module.default(join(data, "audream.db"), { readonly: true, fileMustExist: true });
const ids = (table, column = "id") => new Set(db.prepare(`select "${column}" as v from "${table}"`).all().map((r) => r.v));

const soundRows = db.prepare("select id, filename, artwork from sounds").all();
const soundNames = new Set(soundRows.map((r) => r.filename).filter(Boolean));
const voiceNames = new Set(db.prepare("select filename from voice_samples").all().map((r) => r.filename).filter(Boolean));
const studioNames = new Set(
  db.prepare("select filename, sprite from story_videos").all().flatMap((r) => [r.filename, r.sprite]).filter(Boolean),
);

const problems = [];
const note = (kind, path, extra = {}) => problems.push({ kind, path, ...extra });
const list = (dir) => {
  try {
    return readdirSync(join(data, dir));
  } catch {
    return [];
  }
};
const size = (rel) => statSync(join(data, rel)).size;

// --- sounds ---------------------------------------------------------------
const wavFiles = list("sounds").filter((name) => name.toLowerCase().endsWith(".wav"));
for (const name of wavFiles) {
  // A take and a voice sample both live in sounds\; each is named by its own
  // table, so a file is only orphaned when neither knows it.
  if (!soundNames.has(name) && !voiceNames.has(name)) note("sound-file-without-row", `sounds/${name}`, { bytes: size(`sounds/${name}`) });
}
for (const row of soundRows) {
  if (row.filename && !wavFiles.includes(row.filename)) note("row-without-file", `sounds/${row.filename}`, { id: row.id });
}

// --- caches ---------------------------------------------------------------
// A cache entry is named after the id it describes; it is stale once that id is
// deleted.
const cacheKinds = [
  { dir: "waveforms", keys: ids("sounds"), strip: (name) => name.replace(/\.json$/, "") },
  { dir: "previews", keys: ids("sounds"), strip: (name) => name.replace(/\.[^.]+$/, "") },
  { dir: "voice-design", keys: ids("voice_samples"), strip: (name) => name.replace(/\.[^.]+$/, "") },
];
for (const kind of cacheKinds) {
  for (const name of list(join("cache", kind.dir))) {
    if (!kind.keys.has(kind.strip(name))) note("stale-cache", `cache/${kind.dir}/${name}`, { bytes: size(`cache/${kind.dir}/${name}`) });
  }
}

// --- artwork --------------------------------------------------------------
const artworkRefs = [...new Set(soundRows.map((r) => r.artwork).filter(Boolean))];
for (const name of list("artwork")) {
  if (!artworkRefs.some((ref) => ref === name || ref.endsWith(`/${name}`))) note("orphan-artwork", `artwork/${name}`, { bytes: size(`artwork/${name}`) });
}

// --- studio media ---------------------------------------------------------
for (const name of list("media")) {
  if (!studioNames.has(name)) note("orphan-media", `media/${name}`, { bytes: size(`media/${name}`) });
}

db.close();

if (json) {
  console.log(JSON.stringify(problems, null, 2));
  process.exit(0);
}
if (problems.length === 0) {
  console.log(`data (${data}): nothing orphaned, nothing missing`);
  process.exit(0);
}

const mb = (n) => (n / 1024 / 1024).toFixed(2);
for (const p of problems) {
  console.log(`${p.kind.padEnd(22)} ${p.path}${p.bytes ? `  ${mb(p.bytes)} MB` : ""}${p.id ? `  (${p.id})` : ""}`);
}
console.log(`\n${problems.length} item(s)`);

