/**
 * Per-component precision for a package model (MiniMax Music 3).
 *
 * The loader is handed a *directory* and opens names compiled into the
 * binary, so a mix cannot be expressed by passing different filenames. What
 * it can be expressed as is a directory whose canonical names point at
 * whichever quantisations the user picked — that is what this module builds
 * (`<package>/mix`), out of hard links so nothing is copied twice.
 *
 * Where a component's bytes come from, in order:
 *
 *   1. `<package>/mix/quants/<file>` — downloaded on its own, under its real
 *      name (`language_model_bf16.gguf`).
 *   2. the installed whole-package precision whose id matches the option
 *      (`q8_0/language_model_q4_0.gguf`, whose contents are Q8 whatever the
 *      name says). So picking Q8 for everything costs no new download.
 *
 * Nothing here touches the network; a component that resolves to neither is
 * simply not selectable.
 */
import { copyFile, link, mkdir, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface MixOption {
  id: string;
  label: string;
  /** File name inside `quants_dir` once downloaded on its own. */
  file: string;
  /** Repo-relative name, i.e. what the download would ask for. */
  src: string;
  size_bytes: number | null;
}

export interface MixComponent {
  key: string;
  label: string;
  hint: string;
  /** The canonical name the loader opens for this component. */
  base: string;
  options: MixOption[];
}

export interface MixSpec {
  dir: string;
  quants_dir: string;
  components: MixComponent[];
}

/** key → option id. Missing keys mean "whatever the base precision has". */
export type MixChoice = Record<string, string>;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Read the catalogue's `mix` block, or null for a model without one. */
export function parseMix(raw: unknown): MixSpec | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const components: MixComponent[] = [];
  for (const entry of Array.isArray(rec.components) ? rec.components : []) {
    if (!entry || typeof entry !== "object") continue;
    const c = entry as Record<string, unknown>;
    const key = str(c.key);
    const base = str(c.base);
    if (!key || !base) continue;
    const options: MixOption[] = [];
    for (const o of Array.isArray(c.options) ? c.options : []) {
      if (!o || typeof o !== "object") continue;
      const opt = o as Record<string, unknown>;
      const id = str(opt.id);
      const file = str(opt.file) || str(opt.src);
      if (!id || !file) continue;
      options.push({
        id,
        label: str(opt.label) || id,
        file,
        src: str(opt.src) || file,
        size_bytes: typeof opt.size_bytes === "number" ? opt.size_bytes : null,
      });
    }
    if (options.length === 0) continue;
    components.push({
      key,
      label: str(c.label) || key,
      hint: str(c.hint),
      base,
      options,
    });
  }
  if (components.length === 0) return null;
  return {
    dir: str(rec.dir) || "mix",
    quants_dir: str(rec.quants_dir) || `${str(rec.dir) || "mix"}/quants`,
    components,
  };
}

/** Every component has a known option. Unknown ids are dropped, not fatal. */
export function cleanChoice(spec: MixSpec, raw: unknown): MixChoice {
  const out: MixChoice = {};
  if (!raw || typeof raw !== "object") return out;
  const rec = raw as Record<string, unknown>;
  for (const component of spec.components) {
    const id = str(rec[component.key]);
    if (id && component.options.some((o) => o.id === id)) out[component.key] = id;
  }
  return out;
}

/** True when the choice names one option for every component. */
export function isComplete(spec: MixSpec, choice: MixChoice): boolean {
  return spec.components.every((c) => Boolean(choice[c.key]));
}

/**
 * True when every component has at least one option whose bytes are on disk —
 * i.e. some combination of the parts can run. This, not a complete
 * whole-package precision, is what "this model is downloaded" means for a
 * package model: the parts are the unit, and a per-part install never has one
 * whole precision finished.
 */
export async function allAvailable(spec: MixSpec, sources: MixSources): Promise<boolean> {
  for (const component of spec.components) {
    let any = false;
    for (const option of component.options) {
      if ((await resolveComponent(sources, component, option.id)) !== null) {
        any = true;
        break;
      }
    }
    if (!any) return false;
  }
  return true;
}

/**
 * A complete choice built out of what is actually on disk: the saved pick for
 * each component when its bytes are here, otherwise the largest readable option
 * (the same "biggest wins" rule `inUseVariant` uses). Null when a component has
 * nothing at all, which is what makes the model not-downloaded.
 */
export async function resolvedChoice(
  spec: MixSpec,
  sources: MixSources,
  preferred: MixChoice,
): Promise<MixChoice | null> {
  const out: MixChoice = {};
  for (const component of spec.components) {
    const wanted = preferred[component.key];
    const saved = wanted ? component.options.find((o) => o.id === wanted) : undefined;
    if (saved && (await resolveComponent(sources, component, saved.id)) !== null) {
      out[component.key] = saved.id;
      continue;
    }
    const best = await largestReadable(component, sources);
    if (!best) return null;
    out[component.key] = best.id;
  }
  return out;
}

/** The largest option of one component whose bytes are on disk. */
async function largestReadable(
  component: MixComponent,
  sources: MixSources,
): Promise<MixOption | null> {
  const readable: MixOption[] = [];
  for (const option of component.options) {
    if ((await resolveComponent(sources, component, option.id)) !== null) readable.push(option);
  }
  return readable.sort((a, b) => (b.size_bytes ?? 0) - (a.size_bytes ?? 0))[0] ?? null;
}

/**
 * Add a pick for every component the caller left out, choosing what is on disk.
 * Picks the caller *did* name are kept even when their bytes are not here yet:
 * naming a precision that still has to be downloaded is a request, not a lie.
 */
export async function fillMissing(
  spec: MixSpec,
  sources: MixSources,
  choice: MixChoice,
): Promise<MixChoice> {
  const out: MixChoice = { ...choice };
  for (const component of spec.components) {
    if (out[component.key]) continue;
    const best = await largestReadable(component, sources);
    if (best) out[component.key] = best.id;
  }
  return out;
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    const s = await stat(path);
    return s.isFile() ? s.size : null;
  } catch {
    return null;
  }
}

export interface MixSources {
  /** `<package>` — the model's weights root. */
  packageDir: string;
  quantsDir: string;
  /** Absolute directory per whole-package precision id (`q8_0`, `bf16`…). */
  tierDirs: Map<string, string>;
}

/** Where a component's bytes actually are, or null when not downloaded. */
export async function resolveComponent(
  sources: MixSources,
  component: MixComponent,
  optionId: string,
): Promise<string | null> {
  const option = component.options.find((o) => o.id === optionId);
  if (!option) return null;
  const rootFile = join(sources.packageDir, ...option.file.split("/"));
  if ((await sizeOf(rootFile)) !== null) return rootFile;
  const own = join(sources.quantsDir, ...option.file.split("/"));
  if ((await sizeOf(own)) !== null) return own;
  const tier = sources.tierDirs.get(option.id);
  if (tier) {
    const fromTier = join(tier, ...component.base.split("/"));
    if ((await sizeOf(fromTier)) !== null) return fromTier;
  }
  // A part with a single precision (condition encoder, vocoder) has no tier of
  // its own: the bytes are the same file in every precision folder, so any
  // complete one will do. A part with several (LM, DiT, depth) must NOT inherit
  // a folder's file — that file is whichever quantisation the folder is, and
  // calling it BF16 because the folder is the only one installed would be a lie.
  if (component.options.length === 1) {
    for (const dir of sources.tierDirs.values()) {
      const anyTier = join(dir, ...component.base.split("/"));
      if ((await sizeOf(anyTier)) !== null) return anyTier;
    }
    const atRoot = join(sources.packageDir, ...component.base.split("/"));
    if ((await sizeOf(atRoot)) !== null) return atRoot;
  }
  return null;
}

export interface MixPlan {
  component: string;
  base: string;
  source: string;
}

/**
 * Resolve a whole choice into the links `buildMixDir` will make. Returns null
 * with the first component that has no bytes on disk.
 */
export async function planMix(
  spec: MixSpec,
  sources: MixSources,
  choice: MixChoice,
): Promise<{ plan: MixPlan[] } | { missing: { component: MixComponent; option: MixOption } }> {
  if (!isComplete(spec, choice)) {
    const missing = spec.components.find((c) => !choice[c.key])!;
    return { missing: { component: missing, option: missing.options[0]! } };
  }
  const plan: MixPlan[] = [];
  for (const component of spec.components) {
    const optionId = choice[component.key]!;
    const source = await resolveComponent(sources, component, optionId);
    if (source === null) {
      return {
        missing: { component, option: component.options.find((o) => o.id === optionId)! },
      };
    }
    plan.push({ component: component.key, base: component.base, source });
  }
  return { plan };
}

/** Hard-link `from` onto `to`, falling back to a copy across volumes. */
async function place(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  const same =
    (await sizeOf(to)) !== null && (await stat(to)).size === (await stat(from)).size;
  if (same) return; // already built; re-linking would throw on Windows
  try {
    await unlink(to);
  } catch {}
  try {
    await link(from, to);
  } catch {
    await copyFile(from, to);
  }
}

/**
 * Materialise `<package>/mix` so the loader can be pointed at it: every
 * canonical name the loader preflights, the three chosen components linked to
 * their quantisation and the rest (configs, tokenizer, fixed components)
 * linked from `baseDir`.
 */
export async function buildMixDir(opts: {
  mixDir: string;
  plan: MixPlan[];
  /** Where the canonical non-component files come from (a ready precision). */
  baseDir: string;
  required: string[];
}): Promise<void> {
  const { mixDir, plan, baseDir, required } = opts;
  await mkdir(mixDir, { recursive: true });
  const chosen = new Map(plan.map((p) => [p.base, p.source]));
  for (const rel of required) {
    const target = join(mixDir, ...rel.split("/"));
    const source = chosen.get(rel) ?? join(baseDir, ...(rel.includes("/") ? rel.split("/") : [rel]));
    // A component whose canonical name is the chosen file itself is covered by
    // `chosen`; everything else must exist in the base precision, or the mix
    // cannot be assembled and the caller falls back.
    if ((await sizeOf(source)) === null) {
      throw new Error(`mix needs ${rel}, which is not in ${baseDir}`);
    }
    await place(source, target);
  }
}
