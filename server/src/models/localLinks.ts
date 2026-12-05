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
 *     audio.cpp install's whole models root, which is the common one, or
 *   - it holds the model's weights file directly (`breeze-tts-2-bf16.gguf`) —
 *     the shape another app's models folder has, where each model is one GGUF
 *     and the folder name says nothing. Precision suffixes are ignored when
 *     comparing, because a bf16 build is still that model.
 *
 * A name match is then checked against the files the model needs, so a folder
 * that merely borrowed the name is reported as incomplete rather than
 * connected and silently failing at generation time.
 */

import { readdir, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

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
   *  when the user picked a models root, or the file itself when the folder
   *  holds loose GGUFs. */
  dir: string;
  /** Whether `dir` is a single weights file rather than a package folder. The
   *  two are connected the same way; only the wording differs. */
  kind: "dir" | "file";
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

/**
 * A filename reduced to the model it is a build of.
 *
 * `breeze-tts-2-bf16.gguf` and `breeze-tts-2-q8_0.gguf` are the same model at
 * two precisions: what tells them apart is a trailing precision token, which
 * its owner chose when they made the file. Recognition has to look past it, or
 * someone who downloaded a bf16 build elsewhere sees "没认出" for a model whose
 * name is right there in the filename.
 */
function modelKey(name: string): string {
  let key = name
    .toLowerCase()
    .replace(/\.gguf$/, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const QUANT = /_(?:q\d+(?:_\d+)?(?:_k)?(?:_[a-z0-9]+)?|iq\d+(?:_[a-z0-9]+)*|bf16|fp16|f16|fp32|f32|int8|int4|8bit|4bit|orig|v\d+(?:_\d+)?)$/;
  // Several tokens can stack (`..._8bit_experts_q4_k_s`), so strip until it
  // stops changing. Bounded by the string length in the worst case.
  for (let i = 0; i < 8; i++) {
    const next = key.replace(QUANT, "");
    if (next === key) break;
    key = next;
  }
  return key;
}

/** Every name a spec's weights file goes by, quantisation stripped: its globs
 *  (the declared file and each precision variant), the files it must have, its
 *  id, and its package folder without the `-GGUF` tail. */
function fileKeys(spec: ModelSpec): string[] {
  const out = new Set<string>();
  out.add(modelKey(spec.id.replace(/^audiocpp-/, "")));
  const target = spec.audiocpp_target_dir?.trim();
  if (target) out.add(modelKey(target.split("/").filter(Boolean).pop()!.replace(/[-_]?gguf$/i, "")));
  const declared = [
    ...spec.weights_glob,
    ...spec.variants.map((variant) => variant.glob),
    ...spec.weights_required,
  ];
  for (const rel of declared) {
    const base = rel.split("/").pop();
    if (base) out.add(modelKey(base));
  }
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
  const byFileKey = new Map<string, ModelSpec[]>();
  for (const spec of specs) {
    for (const target of targetsOf(spec)) {
      const list = byTarget.get(target) ?? [];
      list.push(spec);
      byTarget.set(target, list);
    }
    for (const key of fileKeys(spec)) {
      const list = byFileKey.get(key) ?? [];
      list.push(spec);
      byFileKey.set(key, list);
    }
  }

  const matches: { spec: ModelSpec; dir: string; kind: "dir" | "file" }[] = [];
  const self = basename(dir).toLowerCase();
  for (const spec of byTarget.get(self) ?? []) matches.push({ spec, dir, kind: "dir" });

  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const nested = join(dir, entry.name);
      for (const spec of byTarget.get(entry.name.toLowerCase()) ?? []) {
        matches.push({ spec, dir: nested, kind: "dir" });
      }
      continue;
    }
    // Loose weights: another tool's models root, where each GGUF sits directly
    // in the folder under its own name (`breeze-tts-2-bf16.gguf`) instead of
    // inside the audio.cpp package directory Audream would have made.
    if (!entry.isFile() || !/\.gguf$/i.test(entry.name)) continue;
    for (const spec of byFileKey.get(modelKey(entry.name)) ?? []) {
      matches.push({ spec, dir: join(dir, entry.name), kind: "file" });
    }
  }

  const seen = new Set<string>();
  const candidates: LocalCandidate[] = [];
  for (const match of matches) {
    const key = `${match.spec.id}\u0000${match.dir}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (match.kind === "file") {
      const ownDir = defaultDirOf(match.spec);
      candidates.push({
        model_id: match.spec.id,
        name: match.spec.name,
        dir: match.dir,
        kind: "file",
        // The file is right there under a name that says which model it is:
        // there is nothing left to look for inside it.
        complete: true,
        relation: ownDir !== null && samePath(dirname(match.dir), ownDir) ? "own" : "other",
      });
      continue;
    }
    const complete = await hasFiles(match.spec, match.dir);
    candidates.push({
      model_id: match.spec.id,
      name: match.spec.name,
      dir: match.dir,
      kind: "dir",
      complete,
      relation: await relationOf(match.spec, match.dir, defaultDirOf(match.spec)),
    });
  }

  if (candidates.length === 0) {
    return {
      dir,
      candidates,
      note:
        `没认出这是哪个模型。Audream 靠名字认：文件夹要么本身叫 audio.cpp 的包目录名` +
        `（例如 index_tts2、qwen3_tts），要么里面装着这些子文件夹，` +
        `或者直接放着模型自己的 .gguf（breeze-tts-2-bf16.gguf 这种带量化后缀的也算）。` +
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
