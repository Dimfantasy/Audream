/**
 * What an install accumulates and nobody looks at: the caches behind the
 * waveform drawings and the voice-design previews, and the installers of
 * versions that are already on disk.
 *
 * Both are safe to throw away, and both are thrown away only when someone asks:
 * 设置 → 常规 → 存储 → 清除缓存. Nothing here runs on its own, because the two
 * costs are different from the usual cache: re-measuring a waveform takes a
 * moment per take, and re-downloading an installer takes an hour on a slow
 * link. The page shows the size before the button is pressed, so the choice is
 * made with the number in view.
 *
 * What it never touches: `sounds/` (the takes), `artwork/` (not a cache — a
 * cover that is generated again is not the same cover), `media/` (a story's
 * reference video), `models/` (weights), and `versions/` (the rollback copies).
 */

import { existsSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { VERSION, type Paths } from "./config.js";

/** A downloaded installer still sitting under `updates/`. */
export interface InstallerLeftover {
  version: string;
  bytes: number;
}

export interface CacheUsage {
  /** `data/cache/**` — waveform peaks, processing previews, voice previews. */
  cache_bytes: number;
  cache_files: number;
  /** Installed versions' installers under `data/updates/**`. */
  installers: InstallerLeftover[];
  installer_bytes: number;
  total_bytes: number;
  /** Folders deliberately kept, with the reason the page can show. */
  kept: string[];
}

const VERSION_RE = /^\d+(\.\d+){1,3}$/;

/** `1.2.3` against `1.10.0`: the numbers, not the strings. */
export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

async function dirUsage(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = await dirUsage(path);
      bytes += inner.bytes;
      files += inner.files;
    } else {
      bytes += (await stat(path).catch(() => ({ size: 0 }))).size;
      files += 1;
    }
  }
  return { bytes, files };
}

/** A transfer that has started but not finished: `.part` beside the target. */
async function hasPartial(dir: string): Promise<boolean> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await hasPartial(path)) return true;
    } else if (entry.name.endsWith(".part") || entry.name.endsWith(".part.meta")) {
      return true;
    }
  }
  return false;
}

/**
 * Which installer folders can go, and why the others stay.
 *
 * Three reasons to keep one: it belongs to a version newer than this build (the
 * update page is about to install it), a transfer into it is unfinished, or the
 * folder is not a version at all — `apply-update.ps1` and `rollback.ps1` live
 * here too, and they are the mechanism, not leftovers.
 */
async function installerLeftovers(
  paths: Paths,
  current: string,
): Promise<{ removable: InstallerLeftover[]; kept: string[] }> {
  const dir = join(paths.base, "updates");
  const removable: InstallerLeftover[] = [];
  const kept: string[] = [];
  if (!existsSync(dir)) return { removable, kept };

  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    if (!VERSION_RE.test(entry.name)) {
      kept.push(entry.name);
      continue;
    }
    if (compareVersions(entry.name, current) > 0) {
      kept.push(entry.name);
      continue;
    }
    if (await hasPartial(path)) {
      kept.push(entry.name);
      continue;
    }
    const usage = await dirUsage(path);
    removable.push({ version: entry.name, bytes: usage.bytes });
  }
  return { removable, kept };
}

export async function cacheUsage(paths: Paths, current: string = VERSION): Promise<CacheUsage> {
  const cache = await dirUsage(paths.cache);
  const { removable, kept } = await installerLeftovers(paths, current);
  const installerBytes = removable.reduce((sum, item) => sum + item.bytes, 0);
  return {
    cache_bytes: cache.bytes,
    cache_files: cache.files,
    installers: removable,
    installer_bytes: installerBytes,
    total_bytes: cache.bytes + installerBytes,
    kept,
  };
}

/**
 * Delete the caches and the finished installers; answer what went.
 *
 * The directory itself stays — `paths.ensure()` recreates it anyway, and an
 * empty `cache/` is what the next waveform write expects to find.
 */
export async function clearCache(
  paths: Paths,
  current: string = VERSION,
): Promise<{ freed_bytes: number; files: number; kept: string[] }> {
  const before = await cacheUsage(paths, current);
  let files = 0;

  for (const entry of await readdir(paths.cache, { withFileTypes: true }).catch(() => [])) {
    const path = join(paths.cache, entry.name);
    const usage = entry.isDirectory() ? await dirUsage(path) : { bytes: 0, files: 1 };
    await rm(path, { recursive: true, force: true }).catch(() => {});
    files += usage.files;
  }

  for (const leftover of before.installers) {
    const path = join(paths.base, "updates", leftover.version);
    const usage = await dirUsage(path).catch(() => ({ bytes: 0, files: 0 }));
    await rm(path, { recursive: true, force: true }).catch(() => {});
    files += usage.files;
  }

  return { freed_bytes: before.total_bytes, files, kept: before.kept };
}
