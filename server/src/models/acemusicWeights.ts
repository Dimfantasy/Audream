/**
 * ACE Music V1 Flash weights for acemusic.cpp's `am-server`.
 *
 * These are not audio.cpp's packages: the engine reads five GGUF files, one
 * per component, and the LM and DiT are published at four precisions. The
 * download therefore offers a precision *bundle* — LM, DiT, decoder, audio
 * encoder and transcriber — matching the engine's own `models.sh` default set.
 * The decoder is F32 at every precision (quantising it is quantising the
 * audio); the transcriber follows the LM: F32 for BF16, Q8_0 otherwise.
 *
 * Files land flat under `<models>/acemusic-native/`, with the hub's own file
 * names, so a manual run of `am-server.exe --lm … --dit … --decoder …` works
 * from that folder. Both hubs publish the same names; ModelScope keeps each
 * component in its own subfolder (lm, dit, decoder, transcriber), which is
 * the only path difference.
 *
 * Sources: `catterda/ACE-Music-V1-Flash-GGUF` on ModelScope (the published
 * mirror) and `Serveurperso/ACE-Music-V1-Flash-GGUF` on Hugging Face (the
 * origin). The preference picks the first one, the other stays as a retry.
 */

import { existsSync, mkdirSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { getConfig } from "../config.js";
import { downloadToFile, fmtBytes, retryLine } from "../download.js";
import { CancelledJob, ModelError } from "../errors.js";
import { getLogger } from "../logging.js";
import { acemusicBuildBinary, ACEMUSIC_ENGINE_BUILDS } from "./acemusicEngine.js";
import {
  HF_HOST,
  HF_MIRROR_HOST,
  weightsUrl,
  type DownloadSource,
  type WeightsLocation,
} from "./hubSource.js";

const log = getLogger("audream.acemusicweights");

/** Destination file names a transfer is currently writing, across download
 *  entry points. Two jobs (the model row and the dedicated weights route) use
 *  different job ids; without this they can open the same `.part` twice and
 *  corrupt each other's bytes while each stream hashes only what it received. */
const inFlightDests = new Set<string>();

export const ACEMUSIC_REPO_MS = "catterda/ACE-Music-V1-Flash-GGUF";
export const ACEMUSIC_REPO_HF = "Serveurperso/ACE-Music-V1-Flash-GGUF";
/** The catalog id this package is registered under; the model row owns the
 *  precision selection in `model_variants`, so the two must agree. */
export const ACEMUSIC_MODEL_ID = "acemusic-v1-flash";

export const ACEMUSIC_PRECISION_IDS = ["bf16", "q8_0", "q6_k", "q5_k_m"] as const;
export type AcemusicPrecisionId = (typeof ACEMUSIC_PRECISION_IDS)[number];

export const DEFAULT_ACEMUSIC_PRECISION: AcemusicPrecisionId = "q8_0";

type Source = "modelscope" | "hf";

/** One file the engine needs, with where it lives on each hub and its hash. */
export interface AcemusicWeightFile {
  name: string;
  component: "lm" | "dit" | "decoder" | "audio-encoder" | "transcriber";
  bytes: number;
  msPath: string;
  hfPath: string;
  sha256: Record<Source, string>;
}

const FILE_TAG: Record<AcemusicPrecisionId, string> = {
  bf16: "BF16",
  q8_0: "Q8_0",
  q6_k: "Q6_K",
  q5_k_m: "Q5_K_M",
};

/* Sizes and hashes are the published ones, checked against the ModelScope file
 * list and Hugging Face's LFS oids. SheetSage2 differs between the two: the
 * ModelScope checkpoint records a different base_model_revision in its GGUF
 * metadata, so the file bytes (and hash) differ while the tensors are the
 * same. Hence a hash per source rather than one shared value. */
const LM: Record<AcemusicPrecisionId, { bytes: number; sha256: string }> = {
  bf16: {
    bytes: 3_916_917_024,
    sha256: "5aeb682a7b78622c11852c083cc24672bd1a9c54ff18347b0287b671b1a64f52",
  },
  q8_0: {
    bytes: 2_088_167_040,
    sha256: "1d8fedee9a141795eabfea791eddfc0d6dead336fa368bc1a4a62ccdbe9de437",
  },
  q6_k: {
    bytes: 1_615_682_912,
    sha256: "a831df9178c2b1a49073b5230360d5f40082676475f983b25263794e77bd1cab",
  },
  q5_k_m: {
    bytes: 1_451_769_184,
    sha256: "c66b8259e5576e0b042c898b5fcea1476e3109a46bb484b75d599c6cf46e6803",
  },
};

const DIT: Record<AcemusicPrecisionId, { bytes: number; sha256: string }> = {
  bf16: {
    bytes: 5_893_076_224,
    sha256: "c599c3fe4ee997700e8b2d6dcc2c47a2b4011789dee6ff66442fbfec0ac891e1",
  },
  q8_0: {
    bytes: 3_195_109_792,
    sha256: "aee4b1d7563513e9a8486324fcfbcd0dcae105fa698b9fcbfad76fc7061c6f67",
  },
  q6_k: {
    bytes: 2_498_011_552,
    sha256: "3ce6d57474ecf19f8cba0c386d47433230b3a8491da49321d7b0d582d666cf11",
  },
  q5_k_m: {
    bytes: 2_213_216_672,
    sha256: "727f0f7019ae35883a17fe82d66a802d4d311035804e266b3c86e2217c590e3a",
  },
};

const DECODER: AcemusicWeightFile = {
  name: "ACE-Music-V1-Flash-decoder-F32.gguf",
  component: "decoder",
  bytes: 724_339_840,
  msPath: "decoder/ACE-Music-V1-Flash-decoder-F32.gguf",
  hfPath: "ACE-Music-V1-Flash-decoder-F32.gguf",
  sha256: {
    modelscope: "1cf44fe9b25ac5c0e077fabd1a98318120237b4c59566a4c83d34cc71a700a05",
    hf: "1cf44fe9b25ac5c0e077fabd1a98318120237b4c59566a4c83d34cc71a700a05",
  },
};

const MERT: Record<"F32" | "Q8_0", AcemusicWeightFile> = {
  F32: {
    name: "MERT-v2-FullSong-F32.gguf",
    component: "audio-encoder",
    bytes: 2_529_780_448,
  msPath: "transcriber/MERT-v2-FullSong-F32.gguf",
    hfPath: "MERT-v2-FullSong-F32.gguf",
    sha256: {
      modelscope: "695b247660405474fffa7bab4d019227325b8d169f96aaa96bad488033fec637",
      hf: "695b247660405474fffa7bab4d019227325b8d169f96aaa96bad488033fec637",
    },
  },
  Q8_0: {
    name: "MERT-v2-FullSong-Q8_0.gguf",
    component: "audio-encoder",
    bytes: 902_283_712,
  msPath: "transcriber/MERT-v2-FullSong-Q8_0.gguf",
    hfPath: "MERT-v2-FullSong-Q8_0.gguf",
    sha256: {
      modelscope: "35a6032ec7e8123c02becdefc7bfe10a3adb33faa8a1951dc0af864b4494b8ef",
      hf: "35a6032ec7e8123c02becdefc7bfe10a3adb33faa8a1951dc0af864b4494b8ef",
    },
  },
};

const SHEETSAGE: Record<"F32" | "Q8_0", AcemusicWeightFile> = {
  F32: {
    name: "SheetSage2-F32.gguf",
    component: "transcriber",
    bytes: 228_738_176,
  msPath: "transcriber/SheetSage2-F32.gguf",
    hfPath: "SheetSage2-F32.gguf",
    sha256: {
      modelscope: "93892eed7e42c40d469c3a5dfbd786f783e1a2932c7cb3c8085a1915b0339f11",
      hf: "4988c01b64c2812dd71eb89a9ab1937a3385ff2ba869bf495ccb69af4ec744cd",
    },
  },
  Q8_0: {
    name: "SheetSage2-Q8_0.gguf",
    component: "transcriber",
    bytes: 105_629_856,
  msPath: "transcriber/SheetSage2-Q8_0.gguf",
    hfPath: "SheetSage2-Q8_0.gguf",
    sha256: {
      modelscope: "7d19c2ec92596856e2fc52de6b2fb7700770fb48f519ff4d8572bd4ae9fd593b",
      hf: "95d8fa8761753b4833782a52b68d5c0afa3bd3cfbc03d3dcbbf8ded0c13f611e",
    },
  },
};

function lmFile(quant: AcemusicPrecisionId): AcemusicWeightFile {
  const name = `ACE-Music-V1-Flash-lm-${FILE_TAG[quant]}.gguf`;
  return {
    name,
    component: "lm",
    bytes: LM[quant].bytes,
    msPath: `lm/${name}`,
    hfPath: name,
    sha256: { modelscope: LM[quant].sha256, hf: LM[quant].sha256 },
  };
}

function ditFile(quant: AcemusicPrecisionId): AcemusicWeightFile {
  const name = `ACE-Music-V1-Flash-dit-${FILE_TAG[quant]}.gguf`;
  return {
    name,
    component: "dit",
    bytes: DIT[quant].bytes,
    msPath: `dit/${name}`,
    hfPath: name,
    sha256: { modelscope: DIT[quant].sha256, hf: DIT[quant].sha256 },
  };
}

export interface AcemusicPrecisionOption {
  id: AcemusicPrecisionId;
  label: string;
  files: AcemusicWeightFile[];
}

/**
 * The four precision bundles. Labels are the quant names only; the UI says
 * which one is recommended and what fits in how much VRAM.
 */
export const ACEMUSIC_PRECISIONS: readonly AcemusicPrecisionOption[] = ACEMUSIC_PRECISION_IDS.map(
  (id) => {
    const transcriber = id === "bf16" ? "F32" : "Q8_0";
    return {
      id,
      label: FILE_TAG[id],
      files: [lmFile(id), ditFile(id), DECODER, MERT[transcriber], SHEETSAGE[transcriber]],
    };
  },
);

export function acemusicPrecisionById(
  id: string | null | undefined,
): AcemusicPrecisionOption {
  return (
    ACEMUSIC_PRECISIONS.find((option) => option.id === id) ??
    ACEMUSIC_PRECISIONS.find((option) => option.id === DEFAULT_ACEMUSIC_PRECISION)!
  );
}

function configuredPrecision(): AcemusicPrecisionOption {
  try {
    return acemusicPrecisionById(getConfig().settings.model_variants[ACEMUSIC_MODEL_ID]);
  } catch {
    return acemusicPrecisionById(DEFAULT_ACEMUSIC_PRECISION);
  }
}

/** The bundle the settings currently select (or the default). */
export function acemusicSelectedPrecision(): AcemusicPrecisionId {
  return configuredPrecision().id;
}

/** `<models>/acemusic-native` — the flat folder `am-server` reads from. */
export function acemusicWeightsDir(): string {
  return join(getConfig().paths.models, "acemusic-native");
}

function sizeOnDisk(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function filePresent(dir: string, file: AcemusicWeightFile): boolean {
  return sizeOnDisk(join(dir, file.name)) === file.bytes;
}

/**
 * The precision bundles that are complete on disk, most precise first.
 *
 * A saved pick can name a bundle that was never downloaded. The engine must
 * still run the biggest complete bundle that is actually there, exactly as
 * `inUseVariant` reports it in the model list — otherwise clicking an
 * undownloaded chip would make a working installation look broken.
 */
export function acemusicCompletePrecisions(
  dir: string = acemusicWeightsDir(),
): AcemusicPrecisionOption[] {
  const bytes = (option: AcemusicPrecisionOption): number =>
    option.files.reduce((sum, file) => sum + file.bytes, 0);
  return ACEMUSIC_PRECISIONS.filter((option) =>
    option.files.every((file) => filePresent(dir, file)),
  ).sort((a, b) => bytes(b) - bytes(a));
}

/**
 * The bundle this machine would actually load: the saved pick when it is
 * complete, else the most precise complete bundle, else the saved pick (so the
 * missing-files message names what the user asked for).
 */
export function acemusicEffectivePrecision(
  dir: string = acemusicWeightsDir(),
): AcemusicPrecisionOption {
  const selected = configuredPrecision();
  const complete = acemusicCompletePrecisions(dir);
  return complete.find((option) => option.id === selected.id) ?? complete[0] ?? selected;
}

export interface AcemusicWeightsFileInfo {
  name: string;
  component: string;
  bytes: number;
  present: boolean;
}

export interface AcemusicWeightsPrecisionInfo {
  id: AcemusicPrecisionId;
  label: string;
  bytes: number;
  present_bytes: number;
  installed: boolean;
}

export interface AcemusicWeightsInfo {
  /** The selected bundle is complete, so the engine can start with it. */
  installed: boolean;
  bytes_total: number;
  bytes_present: number;
  files: AcemusicWeightsFileInfo[];
  dir: string;
  engine_binary: boolean;
  precisions: AcemusicWeightsPrecisionInfo[];
  selected: AcemusicPrecisionId;
  repos: { modelscope: string; hf: string };
}

export function acemusicWeightsInfo(): AcemusicWeightsInfo {
  const dir = acemusicWeightsDir();
  const selected = configuredPrecision();
  const selectedFiles = selected.files.map((file) => ({
    name: file.name,
    component: file.component,
    bytes: file.bytes,
    present: filePresent(dir, file),
  }));
  const bytesTotal = selected.files.reduce((sum, file) => sum + file.bytes, 0);
  const bytesPresent = selectedFiles.reduce((sum, file) => sum + (file.present ? file.bytes : 0), 0);
  return {
    installed: selectedFiles.every((file) => file.present),
    bytes_total: bytesTotal,
    bytes_present: bytesPresent,
    files: selectedFiles,
    dir,
    engine_binary: ACEMUSIC_ENGINE_BUILDS.some(
      (build) => sizeOnDisk(acemusicBuildBinary(build.id)) > 0,
    ),
    precisions: ACEMUSIC_PRECISIONS.map((option) => {
      const files = option.files.map((file) => ({ file, present: filePresent(dir, file) }));
      return {
        id: option.id,
        label: option.label,
        bytes: option.files.reduce((sum, file) => sum + file.bytes, 0),
        present_bytes: files.reduce((sum, entry) => sum + (entry.present ? entry.file.bytes : 0), 0),
        installed: files.every((entry) => entry.present),
      };
    }),
    selected: selected.id,
    repos: {
      modelscope: `https://modelscope.cn/models/${ACEMUSIC_REPO_MS}`,
      hf: `https://huggingface.co/${ACEMUSIC_REPO_HF}`,
    },
  };
}

/** All distinct file names across the precision bundles, for delete/partials. */
function allWeightNames(): string[] {
  return [...new Set(ACEMUSIC_PRECISIONS.flatMap((option) => option.files.map((file) => file.name)))];
}

/** Remove unfinished transfers. With `precision`, only that bundle's. */
export async function removeAcemusicWeightPartials(
  precision?: string | null,
): Promise<void> {
  const dir = acemusicWeightsDir();
  const files = precision
    ? acemusicPrecisionById(precision).files.map((file) => file.name)
    : allWeightNames();
  for (const name of files) {
    for (const suffix of [".part", ".part.meta"]) {
      await rm(join(dir, `${name}${suffix}`), { force: true }).catch(() => {});
    }
  }
}

/** Whether one precision has an unfinished transfer on disk. */
export function hasAcemusicWeightPartial(precision: string): boolean {
  const option = acemusicPrecisionById(precision);
  const dir = acemusicWeightsDir();
  return option.files.some(
    (file) =>
      existsSync(join(dir, `${file.name}.part`)) ||
      existsSync(join(dir, `${file.name}.part.meta`)),
  );
}

/** Delete the downloaded weights, leaving the engine binary alone. */
export async function removeAcemusicWeights(): Promise<{ files: string[]; bytes: number }> {
  const dir = acemusicWeightsDir();
  if (inFlightDests.size) {
    throw new ModelError("An ACE Music weights download is still running. Stop it before deleting.");
  }
  const removed: string[] = [];
  let bytes = 0;
  for (const name of allWeightNames()) {
    for (const suffix of ["", ".part", ".part.meta"]) {
      const file = join(dir, `${name}${suffix}`);
      const size = sizeOnDisk(file);
      if (!existsSync(file)) continue;
      try {
        await rm(file, { force: true });
        bytes += size;
        if (suffix === "") removed.push(name);
      } catch {
        // Locked by a running engine: the rest still goes, and the caller
        // reports what was actually removed rather than claiming success.
      }
    }
  }
  // A locked file (a running engine on Windows, or an adopted server we do
  // not own) must not look like a successful delete.
  const left = allWeightNames().flatMap((name) =>
    ["", ".part", ".part.meta"]
      .map((suffix) => `${name}${suffix}`)
      .filter((file) => existsSync(join(dir, file))),
  );
  if (left.length) {
    throw new ModelError(
      `Could not delete ${left.length} ACE Music weight file(s) — they are still in use. ` +
        `Close any acemusic.cpp server that is running, then try again (${left.slice(0, 3).join(", ")}` +
        `${left.length > 3 ? ", …" : ""}).`,
    );
  }
  return { files: removed, bytes };
}

/**
 * Remove one precision's files, leaving shared components for the other
 * precisions that may still be installed. The decoder is shared by all four;
 * MERT/SheetSage Q8_0 is shared by the three quantised bundles; BF16 owns the
 * F32 transcriber. Returns false when nothing of this precision was on disk.
 */
export async function removeAcemusicPrecision(precision: string): Promise<boolean> {
  const option = acemusicPrecisionById(precision);
  const dir = acemusicWeightsDir();
  if (inFlightDests.size) {
    throw new ModelError("An ACE Music weights download is still running. Stop it before deleting.");
  }
  const size = (file: AcemusicWeightFile): number => (filePresent(dir, file) ? file.bytes : 0);
  const uniqueFor = (p: AcemusicPrecisionOption): AcemusicWeightFile[] => [
    ...p.files.filter((file) => file.component === "lm" || file.component === "dit"),
    ...(p.id === "bf16" ? [MERT.F32, SHEETSAGE.F32] : []),
  ];
  const unique = uniqueFor(option);
  const otherUniquePresent = (): boolean =>
    ACEMUSIC_PRECISIONS.filter((p) => p.id !== option.id).some((p) =>
      uniqueFor(p).some((file) => size(file) > 0),
    );
  const otherQuantisedPresent = (): boolean =>
    ACEMUSIC_PRECISIONS.filter((p) => p.id !== option.id && p.id !== "bf16").some((p) =>
      p.files
        .filter((file) => file.component === "lm" || file.component === "dit")
        .some((file) => size(file) > 0),
    );

  const targets: AcemusicWeightFile[] = [...unique];
  if (!otherUniquePresent()) targets.push(DECODER);
  if (!otherQuantisedPresent()) targets.push(MERT.Q8_0, SHEETSAGE.Q8_0);

  let removed = false;
  const drop = async (file: AcemusicWeightFile): Promise<void> => {
    const path = join(dir, file.name);
    if (!existsSync(path)) return;
    await rm(path, { force: true }).catch(() => {});
    if (!existsSync(path)) removed = true;
  };

  for (const file of targets) await drop(file);
  const left = targets.filter((file) => existsSync(join(dir, file.name)));
  if (left.length) {
    throw new ModelError(
      `Could not delete ${left.length} ACE Music weight file(s) — they are still in use. ` +
        `Close any acemusic.cpp server that is running, then try again (${left
          .slice(0, 3)
          .map((file) => file.name)
          .join(", ")}${left.length > 3 ? ", …" : ""}).`,
    );
  }
  return removed;
}

/* ------------------------------------------------------------ downloading */

/** Sources the package lives on, preference first; the others are retries. */
export function acemusicWeightHosts(preference: DownloadSource): WeightsLocation[] {
  const scope: WeightsLocation = {
    source: "modelscope",
    repo: ACEMUSIC_REPO_MS,
    host: null,
    glob: null,
  };
  const origin: WeightsLocation = {
    source: "hf",
    repo: ACEMUSIC_REPO_HF,
    host: HF_HOST,
    glob: null,
  };
  const mirror: WeightsLocation = { ...origin, host: HF_MIRROR_HOST };
  if (preference === "modelscope") return [scope, origin, mirror];
  if (preference === "hf-mirror") return [mirror, origin, scope];
  return [origin, mirror, scope];
}

export interface AcemusicWeightsDownloadOptions {
  preference: DownloadSource;
  /** Which bundle to fetch; the configured one when omitted. */
  precision?: string | null;
  progress?: AcemusicDownloadProgress;
  signal?: AbortSignal;
  /** Overrides the default: a paused job keeps its `.part`. */
  keepPartialOnAbort?: () => boolean;
}

/** The job's cancellable progress reporter, handle included when it has one. */
export type AcemusicDownloadProgress = ((
  fraction: number,
  message: string,
) => void) & {
  handle?: { paused?: boolean };
};

/**
 * Fetch one precision bundle into `<models>/acemusic-native/`.
 *
 * Existing files of the right size are skipped, so switching to a bundle that
 * shares the decoder/transcriber does not download them twice. Each file is
 * checked against the size and the hub-specific sha256; a failed source is
 * retried on the next one in `acemusicWeightHosts`.
 */
export async function downloadAcemusicWeights(
  options: AcemusicWeightsDownloadOptions,
): Promise<void> {
  const option = acemusicPrecisionById(options.precision ?? configuredPrecision().id);
  const dir = acemusicWeightsDir();
  mkdirSync(dir, { recursive: true });
  const hosts = acemusicWeightHosts(options.preference);
  const total = option.files.reduce((sum, file) => sum + file.bytes, 0);
  let done = 0;
  /** Progress reported by the last chunk, reused while a retry waits. */
  let lastFraction = 0;
  const needed = option.files
    .filter((file) => sizeOnDisk(join(dir, file.name)) !== file.bytes)
    .map((file) => file.name);
  const busy = needed.filter((name) => inFlightDests.has(name));
  if (busy.length) {
    throw new ModelError(
      `Another download is already writing ${busy.join(", ")}. Let it finish (or stop it) before starting this one.`,
    );
  }
  for (const name of needed) inFlightDests.add(name);

  try {
  for (const file of option.files) {
    const dest = join(dir, file.name);
    if (sizeOnDisk(dest) === file.bytes) {
      done += file.bytes;
      continue;
    }
    options.progress?.(total ? done / total : 0, `Downloading ${file.name}`);
    lastFraction = total ? done / total : 0;
    let result: { bytes: number; sha256: string | null } | null = null;
    let lastError: unknown = null;
    for (const host of hosts) {
      const url = weightsUrl(host, host.source === "modelscope" ? file.msPath : file.hfPath);
      try {
        result = await downloadToFile(url, dest, {
          headers: { "user-agent": "audream" },
          expectedBytes: file.bytes,
          expectedSha256: file.sha256[host.source],
          signal: options.signal,
          onProgress: (transferred, received) => {
            const size = received || file.bytes;
            const fraction = total ? (done + Math.min(transferred, size)) / total : 0;
            lastFraction = Math.min(0.99, fraction);
            options.progress?.(
              Math.min(0.99, fraction),
              `Downloading ${file.name} — ${fmtBytes(done + transferred)} / ${fmtBytes(total)}`,
            );
          },
          // Reported through the same callback, which also notices a cancel
          // (or pause) while the transfer is waiting to retry.
          onRetry: (notice) => options.progress?.(lastFraction, retryLine(notice)),
          // A pause keeps the `.part`; a cancel removes it, matching the jobs
          // layer's distinction and the model-row download.
          keepPartialOnAbort:
            options.keepPartialOnAbort ??
            (() => Boolean(options.progress?.handle?.paused)),
        });
        break;
      } catch (exc) {
        if (exc instanceof CancelledJob) throw exc;
        lastError = exc;
        const hostName = host.host ?? "ModelScope";
        log.warning(
          `acemusic weights: ${file.name} from ${hostName} failed ` +
            `(${exc instanceof Error ? exc.message : String(exc)})`,
        );
      }
    }
    if (result === null) {
      throw lastError instanceof Error
        ? lastError
        : new ModelError(`${file.name} could not be downloaded from any source.`);
    }
    done += file.bytes;
  }

  const missing = option.files.filter((file) => !filePresent(dir, file));
  if (missing.length) {
    throw new ModelError(
      `The download finished but ${missing.map((file) => file.name).join(", ")} is still missing from ${dir}.`,
    );
  }
  options.progress?.(1, "ACE Music weights installed");
  } finally {
    for (const name of needed) inFlightDests.delete(name);
  }
}
