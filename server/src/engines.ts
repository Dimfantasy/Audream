/**
 * Where the engines and their side files live — one rule, one folder.
 *
 * Audream runs several native programs: `audiocpp_cli`, `llama-server`,
 * `sd-server`, `yue-server` (yue2.cpp), `ace-caption` (MOSS listening) and the
 * HOT-Step program a plugin installs. Before this module they were split over
 * two roots — downloaded ones under `<data>/bin/<engine>`, the ones the
 * installer or a plugin brings under `<install>/tools/<engine>` — which is how
 * one machine ended up with two audio.cpp versions in two directories and the
 * engine page describing only one of them.
 *
 * The rule now:
 *
 *   <install>/tools/<engine>/...     every engine, next to the program
 *   <data>/models/...                every weight
 *   <data>/...                       everything else (sounds, media, cache, db)
 *
 * `<install>` is the folder holding `Audream.exe`. A checkout or a headless
 * server has no such folder, so engines fall back to `<data>/bin` — the same
 * tree, resolved through `enginesRoot()` in exactly one place.
 *
 * `migrateEngines()` moves anything an older build left in `<data>/bin` (or the
 * old hand-installed `tools/audio.cpp`) into the canonical tree once, so the
 * resolution order never has to guess between two copies.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/** Every engine folder this app resolves by name. Anything else under the
 *  engine root was put there by hand; it is left alone. */
export const ENGINE_FOLDERS = [
  "audiocpp",
  "llama",
  "sd",
  "espeak",
  "yue2-cpp",
  "hotstep",
  "hotstep-caption",
] as const;

/**
 * The canonical engine root.
 *
 * `install` is the folder `Audream.exe` sits in (`desktopInstallRoot()`), null
 * outside a desktop install. Passing it in rather than reading config keeps
 * this module dependency-free, so `Paths` can call it while it is being built.
 */
export function enginesRoot(base: string, install: string | null): string {
  return install ? join(install, "tools") : join(base, "bin");
}

/** `<engines>/<name>` — where one engine's versions/files live. */
export function engineDir(engines: string, name: string): string {
  return join(engines, name);
}

function isEmptyDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory() && readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/** Move `src` to `dst`, falling back to a copy when the two are on different
 *  volumes (a data directory moved to another disk is exactly that). */
function movePath(src: string, dst: string): void {
  try {
    renameSync(src, dst);
  } catch {
    cpSync(src, dst, { recursive: true, errorOnExist: false, force: true });
    rmSync(src, { recursive: true, force: true });
  }
}

/**
 * Move the entries of `src` into `dst`, one level down.
 *
 * `dst` is created when missing. An entry that already exists at the target is
 * left alone — the canonical copy wins, and nothing is overwritten while the
 * app is running. An empty source folder is removed afterwards.
 */
function moveChildren(src: string, dst: string): void {
  if (!existsSync(src)) return;
  let entries: string[];
  try {
    entries = readdirSync(src);
  } catch {
    return;
  }
  if (entries.length === 0) {
    rmSync(src, { recursive: true, force: true });
    return;
  }
  mkdirSync(dst, { recursive: true });
  for (const name of entries) {
    const from = join(src, name);
    const to = join(dst, name);
    if (existsSync(to)) continue;
    try {
      movePath(from, to);
    } catch {
      // A file in use (an engine still running) stays where it is; the
      // resolvers keep the legacy folder as a fallback until it is free.
    }
  }
  if (isEmptyDir(src)) rmSync(src, { recursive: true, force: true });
}

/**
 * Bring an older layout up to the canonical one.
 *
 * Idempotent and best-effort: it runs on every start, moves only what it knows
 * about, refuses to overwrite, and never throws — a failed move is a slower
 * fallback path, not a broken launch.
 *
 * The three sources it knows:
 *   - `<data>/bin/<engine>` — where builds downloaded before this rule landed;
 *   - `<install>/tools/audio.cpp/<version>` — a hand-installed audio.cpp, the
 *     folder `AUDREAM_AUDIOCPP_BIN` used to point at;
 *   - the plugins' old `tools/<plugin>` folders, which are `<install>/tools`
 *     already, so they need nothing.
 */
export function migrateEngines(base: string, install: string | null): void {
  const engines = enginesRoot(base, install);
  const legacyBin = join(base, "bin");
  if (legacyBin === engines) return;
  for (const name of ENGINE_FOLDERS) {
    moveChildren(join(legacyBin, name), join(engines, name));
  }
  if (install) moveChildren(join(install, "tools", "audio.cpp"), join(engines, "audiocpp"));
  if (isEmptyDir(legacyBin)) rmSync(legacyBin, { recursive: true, force: true });
}

/**
 * Version folders an engine root holds, newest first.
 *
 * Shared by the managed installers (audio.cpp, llama.cpp, sd) so "which build
 * is in force" has one answer across all of them: the most recently touched
 * folder that actually contains `binary`.
 */
export function installedVersionDirs(root: string, binary: string): string[] {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirs: { name: string; mtime: number }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    if (!existsSync(join(dir, binary))) continue;
    try {
      dirs.push({ name: entry.name, mtime: statSync(dir).mtimeMs });
    } catch {
      /* gone between readdir and stat */
    }
  }
  dirs.sort((a, b) => b.mtime - a.mtime);
  return dirs.map((d) => d.name);
}
