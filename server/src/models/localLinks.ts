/**
 * 连接软件外本地的模型（设置 → 存储位置 → 本地模型）.
 *
 * A connection is `model id → a folder outside Audream that already holds that
 * model's weights`. Audream then runs the model in place: it neither downloads
 * nor deletes anything there (see `AudioCppModel.localDir`). This module is the
 * part that answers "this folder — which model is it?", so the user picks a
 * folder instead of having to know that `index_tts2` means IndexTTS-2.5.
 *
 * Matching is deliberately blunt and explains itself:
 *
 *   - the folder's own name equals a known model's audio.cpp package directory
 *     (`audiocpp_target_dir`, e.g. `index_tts2`), or
 *   - one of its subfolders does — the case where the user picked another
 *     audio.cpp install's whole models root, which is the common one.
 *
 * A name match is then checked against the files the model needs, so a folder
 * that merely borrowed the name is reported as incomplete rather than
 * connected and silently failing at generation time.
 */

import { readdir, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { basename, join, resolve, sep } from "node:path";

import { isUncPath } from "../pathGuards.js";

import { getConfig } from "../config.js";
import { AudioCppModel, catalog, type ModelSpec } from "./audiocpp.js";

/** How a recognised folder relates to the copy Audream itself would download. */
export type LocalRelation =
  /** The same folder the models root already uses: connecting buys nothing. */
  | "own"
  /** A different folder holding the same files (same names and sizes). */
  | "same"
  /** Everything else, including a partial copy. */
  | "other";

export interface LocalCandidate {
  model_id: string;
  name: string;
  /** What to save for this model: the folder picked, or the matching subfolder
   *  when the user picked a models root. */
  dir: string;
  /** False when the name matched but the files the model needs are not there. */
  complete: boolean;
  relation: LocalRelation;
}

export interface LocalProbe {
  /** The folder as resolved, so the UI can echo what was actually looked at. */
  dir: string;
  candidates: LocalCandidate[];
  /** Why there are no candidates, when there are none. */
  note: string | null;
}

/** Path comparison that ignores Windows' case and a trailing separator. */
function samePath(a: string, b: string): boolean {
  const clean = (path: string): string => resolve(path).replace(/[\\/]+$/, "");
  const left = clean(a);
  const right = clean(b);
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** Where Audream's own download of this model would land. */
function defaultDirOf(spec: ModelSpec): string | null {
  let models: string;
  try {
    models = getConfig().paths.models;
  } catch {
    return null;
  }
  const root = join(models, "audiocpp");
  const target = spec.audiocpp_target_dir?.trim();
  return target ? join(root, ...target.split("/").filter(Boolean)) : join(root, spec.id);
}

/** The files the package declares, as they sit inside its folder (the install
 *  drops the repo's prefix). */
function requiredRel(spec: ModelSpec): string[] {
  const prefix = spec.audiocpp_strip_prefix;
  const strip = (path: string): string =>
    prefix && path === prefix
      ? ""
      : prefix && path.startsWith(`${prefix}/`)
        ? path.slice(prefix.length + 1)
        : path;
  return spec.weights_required.map(strip).filter(Boolean);
}

/**
 * A fingerprint of the files a model needs: their names and sizes, sorted.
 *
 * Sizes rather than hashes on purpose — these are the same bytes copied from
 * the same download, and hashing 8 GB to notice a duplicate is the wrong trade.
 * `null` means the folder does not hold them all.
 */
async function fingerprint(spec: ModelSpec, dir: string): Promise<string | null> {
  const rels = requiredRel(spec);
  if (rels.length > 0) {
    const parts: string[] = [];
    for (const rel of rels) {
      try {
        const info = await stat(join(dir, ...rel.split("/")));
        if (!info.isFile()) return null;
        parts.push(`${rel}:${info.size}`);
      } catch {
        return null;
      }
    }
    return parts.sort().join("|");
  }
  // A file-layout entry with no declared list: the one file it would hand the
  // runtime is its fingerprint.
  try {
    const probe = new AudioCppModel(spec, dir, null, dir, null, "modelscope", dir);
    const file = await probe.weightsFile();
    if (file === null) return null;
    const info = await stat(file);
    return info.isFile() ? `${basename(file)}:${info.size}` : null;
  } catch {
    return null;
  }
}

/**
 * Which of the three cases `dir` is for this model.
 *
 * The "same" case exists because a user who copied the download to another
 * drive has the right folder and none of the point: connecting it makes two
 * independent copies, so deleting one stops surprising the other.
 */
export async function relationOf(
  spec: ModelSpec,
  dir: string,
  ownDir: string | null,
): Promise<LocalRelation> {
  if (ownDir !== null && samePath(dir, ownDir)) return "own";
  const mine = await fingerprint(spec, dir);
  const theirs = ownDir === null ? null : await fingerprint(spec, ownDir);
  return mine !== null && theirs !== null && mine === theirs ? "same" : "other";
}

/** The package directory names a spec can be recognised by. */
function targetsOf(spec: ModelSpec): string[] {
  const out = new Set<string>();
  const declared = spec.audiocpp_target_dir?.trim();
  if (declared) out.add(declared.split("/").filter(Boolean).pop()!.toLowerCase());
  // A single-file model with no package directory still lands in a folder
  // named after its id (see `AudioCppModel.weightsDir`).
  out.add(spec.id.toLowerCase());
  return [...out];
}

/** Whether `dir` holds the files `spec` needs, checked the same way the model
 *  itself checks (`isDownloaded` walks the folder's globs). Never throws: an
 *  unreadable folder is reported as incomplete, not as an error. */
async function hasFiles(spec: ModelSpec, dir: string): Promise<boolean> {
  try {
    const probe = new AudioCppModel(spec, dir, null, dir, null, "modelscope", dir);
    return await probe.isDownloaded();
  } catch {
    return false;
  }
}

/**
 * Which known models this folder could be.
 *
 * Both shapes are tried in one pass: the folder *is* a package directory, or
 * the folder *contains* package directories.
 */
export async function probeLocalDir(input: string): Promise<LocalProbe> {
  // A UNC path would make Windows open an SMB session — and hand the host the
  // signed-in user's credentials — just by stat'ing it. The API takes this path
  // from a request, so it is refused before it reaches the filesystem.
  if (isUncPath(input)) {
    return { dir: input.trim(), candidates: [], note: "网络共享不能当成本地模型目录。" };
  }
  const dir = resolve(input.trim());
  let info;
  try {
    info = await stat(dir);
  } catch {
    return { dir, candidates: [], note: `这个目录不存在：${dir}` };
  }
  if (!info.isDirectory()) {
    return { dir, candidates: [], note: `这不是一个目录：${dir}` };
  }

  const specs = catalog();
  const byTarget = new Map<string, ModelSpec[]>();
  for (const spec of specs) {
    for (const target of targetsOf(spec)) {
      const list = byTarget.get(target) ?? [];
      list.push(spec);
      byTarget.set(target, list);
    }
  }

  const matches: { spec: ModelSpec; dir: string }[] = [];
  const self = basename(dir).toLowerCase();
  for (const spec of byTarget.get(self) ?? []) matches.push({ spec, dir });

  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const nested = join(dir, entry.name);
    for (const spec of byTarget.get(entry.name.toLowerCase()) ?? []) {
      matches.push({ spec, dir: nested });
    }
  }

  const seen = new Set<string>();
  const candidates: LocalCandidate[] = [];
  for (const match of matches) {
    const key = `${match.spec.id}\u0000${match.dir}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const complete = await hasFiles(match.spec, match.dir);
    candidates.push({
      model_id: match.spec.id,
      name: match.spec.name,
      dir: match.dir,
      complete,
      relation: await relationOf(match.spec, match.dir, defaultDirOf(match.spec)),
    });
  }

  if (candidates.length === 0) {
    return {
      dir,
      candidates,
      note:
        `没认出这是哪个模型。Audream 靠文件夹名认：它要么本身叫 audio.cpp 的包目录名` +
        `（例如 index_tts2、qwen3_tts），要么里面装着这些子文件夹。` +
        `选另一个 audio.cpp 的 models 目录通常就能认出来。`,
    };
  }
  return { dir, candidates, note: null };
}

/** Keep a saved folder inside the data dir out of the way: connecting a model
 *  to the place Audream itself downloads to would make 断开/删除 ambiguous. */
export function isInside(parent: string, child: string): boolean {
  const p = parent.endsWith(sep) ? parent : parent + sep;
  return child.startsWith(p);
}
