/**
 * Curated GGUF chat models for the prompt-assistant LLM.
 *
 * Deliberately small and hand-picked rather than "browse any HF repo": these
 * are single-file quantized chats sized for a machine that's also running an
 * audio model. Every entry is Apache-2.0 except Llama 3.2 3B, which is under
 * the Llama 3.2 Community Licence — worth stating rather than smoothing over,
 * since the licence line is shown on the row before anything is downloaded.
 */

import { rm, stat } from "node:fs/promises";
import { join } from "node:path";

import {
  DownloadError,
  downloadToFile,
  MODEL_HEADROOM_BYTES,
  retryLine,
  TransferRate,
} from "../download.js";
import { CancelledJob, ModelError } from "../errors.js";

export interface LlmModelSpec {
  id: string;
  name: string;
  vendor: string;
  license: string;
  /** HF repo holding the GGUF file. */
  hf_repo: string;
  /** Exact filename within the repo — single file, no glob needed. */
  filename: string;
  size_bytes: number;
  description: string;
  /** Shown as the default pick in the Models page's install flow. */
  recommended: boolean;
}

// Filenames and sizes verified against the repos' file listings directly
// (huggingface.co/api/models/<repo>) rather than assumed — the official Qwen3
// GGUF repos publish only Q8_0 for the two smaller sizes, not the Q4_K_M every
// third-party GGUF repo defaults to. Getting this wrong 404s at download time.
// Llama 3.2's row was checked the same way, against both hubs: second-state's
// repo carries the same thirteen quantisations on ModelScope and Hugging Face,
// so the ModelScope-first download below needs no special-casing.
export const LLM_MODELS: LlmModelSpec[] = [
  {
    id: "qwen3-0.6b",
    name: "Qwen3 0.6B",
    vendor: "Alibaba",
    license: "Apache-2.0",
    hf_repo: "Qwen/Qwen3-0.6B-GGUF",
    filename: "Qwen3-0.6B-Q8_0.gguf",
    size_bytes: 639_446_688,
    description: "最小的一档：老机器上最快，改写质量低一些。",
    recommended: false,
  },
  {
    id: "qwen3-1.7b",
    name: "Qwen3 1.7B",
    vendor: "Alibaba",
    license: "Apache-2.0",
    hf_repo: "Qwen/Qwen3-1.7B-GGUF",
    filename: "Qwen3-1.7B-Q8_0.gguf",
    size_bytes: 1_834_426_016,
    description: "默认档：速度和改写质量在多数显卡上平衡得最好。",
    recommended: true,
  },
  {
    id: "qwen3-4b",
    name: "Qwen3 4B",
    vendor: "Alibaba",
    license: "Apache-2.0",
    hf_repo: "Qwen/Qwen3-4B-GGUF",
    filename: "Qwen3-4B-Q4_K_M.gguf",
    size_bytes: 2_497_280_256,
    description: "改写质量最好；加载更慢，和音频模型同时开着时更占显存。",
    recommended: false,
  },
  {
    id: "llama-3.2-3b",
    name: "Llama 3.2 3B Instruct",
    vendor: "Meta",
    license: "Llama 3.2 Community",
    hf_repo: "second-state/Llama-3.2-3B-Instruct-GGUF",
    filename: "Llama-3.2-3B-Instruct-Q8_0.gguf",
    size_bytes: 3_421_899_040,
    description:
      "Meta 家的选项：英文改写可以，中文明显弱于 Qwen3——而作曲助手多半就在改中文。" +
      "想对比一下再装，日常还是用 Qwen3。",
    recommended: false,
  },
];

export function llmModelSpec(id: string): LlmModelSpec | null {
  return LLM_MODELS.find((m) => m.id === id) ?? null;
}

/* -------------------------------------------------------------- weights */

export type LlmProgressFn = (fraction: number, message: string) => void;

/** `<dataDir>/models/llm/<id>/<filename>` — a sibling of `models/audiocpp/`,
 *  single file per model since the catalog pins an exact filename rather than
 *  a glob. */
export function weightsPath(modelsDir: string, spec: LlmModelSpec): string {
  return join(modelsDir, "llm", spec.id, spec.filename);
}

export async function isDownloaded(modelsDir: string, spec: LlmModelSpec): Promise<boolean> {
  try {
    return (await stat(weightsPath(modelsDir, spec))).isFile();
  } catch {
    return false;
  }
}

/**
 * Pull `spec.filename` from `spec.hf_repo`. Same direct-fetch approach as
 * `AudioCppModel.fetchWeights` — no glob to resolve, just one file. Streamed
 * to disk and checked against the catalog's `size_bytes`, so a cut-off
 * transfer fails here instead of at load time.
 *
 * Two hubs, in order: ModelScope mirrors these repos under the same path and
 * filename, so it is tried first (it is reachable from mainland China, where
 * huggingface.co often is not), and Hugging Face is the fallback. Both serve
 * byte-identical files, so the catalog's size checksum holds either way.
 */
function weightsUrls(spec: LlmModelSpec): string[] {
  return [
    `https://modelscope.cn/models/${spec.hf_repo}/resolve/master/${spec.filename}`,
    `https://huggingface.co/${spec.hf_repo}/resolve/main/${spec.filename}`,
  ];
}

export async function downloadWeights(
  modelsDir: string,
  spec: LlmModelSpec,
  hfToken: string | null,
  progress?: LlmProgressFn,
): Promise<void> {
  const rate = new TransferRate();
  let fraction = 0;
  const urls = weightsUrls(spec);
  let lastError: ModelError | null = null;
  for (let attempt = 0; attempt < urls.length; attempt++) {
    const url = urls[attempt]!;
    const fromHuggingFace = url.includes("huggingface.co");
    try {
      await downloadToFile(url, weightsPath(modelsDir, spec), {
        headers: hfToken && fromHuggingFace ? { Authorization: `Bearer ${hfToken}` } : {},
        expectedBytes: spec.size_bytes,
        headroomBytes: MODEL_HEADROOM_BYTES,
        onRetry: (notice) => progress?.(fraction, retryLine(notice)),
        checkResponse: (resp) => {
          if (resp.ok) return;
          if (resp.status === 401 || resp.status === 403) {
            throw new ModelError(
              `${spec.hf_repo} refused the download (HTTP ${resp.status}). If it's a gated ` +
                `repo, add a Hugging Face token in Settings.`,
            );
          }
          throw new ModelError(`HTTP ${resp.status} fetching ${spec.filename} from ${spec.hf_repo}.`);
        },
        onProgress: (done, total) => {
          if (progress && total) {
            fraction = Math.min(0.95, done / total);
            progress(fraction, `下载 — ${rate.line(done, total)}`);
          }
        },
      });
      lastError = null;
      break;
    } catch (exc) {
      // A cancel is the user's own doing: it must not go on to the next host
      // and must not be reported as an unreachable model host.
      if (exc instanceof CancelledJob) throw exc;
      if (exc instanceof ModelError) lastError = exc;
      else if (exc instanceof DownloadError) lastError = new ModelError(exc.message);
      else lastError = new ModelError(`Could not reach the model host to download ${spec.name}: ${String(exc)}`);
      // 换下一个源再试；都失败就把最后一个错抛出去
      if (attempt === urls.length - 1) throw lastError;
    }
  }
  if (lastError) throw lastError;
  progress?.(1.0, "下载完成");
}

export async function deleteWeights(modelsDir: string, spec: LlmModelSpec): Promise<void> {
  await rm(join(modelsDir, "llm", spec.id), { recursive: true, force: true });
}

