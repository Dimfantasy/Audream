/**
 * Where a model's weights come from.
 *
 * The adapter used to talk to Hugging Face directly, in two places: listing a
 * repo and building a file URL. That made every mirror a code change. A source
 * here is one look-up and one URL builder, so a catalog entry can name where
 * it lives (`weights_source`) and nothing else has to change.
 *
 *   "hf"         Hugging Face, or the same files served by hf-mirror.com.
 *   "modelscope" ModelScope (魔塔): its file API pages by `Revision=master`
 *                and its download route takes `FilePath=`.
 *
 * Two separate ideas live here:
 *
 *   - `weights_source` — where *this entry's* repo is (a fact about the model).
 *   - `weights_source` preference (settings) — which hub to use when a model is
 *     published on both (`DownloadSource`). A model published on one hub only
 *     ignores the preference, so switching hubs can never hide a model.
 *   - `weights_mirror` — the second registration, so "both hubs have it" is
 *     data on the entry rather than a guess. A mirror names the repo on the
 *     other hub; its file layout is the same unless it overrides `glob`.
 *
 * `resolveWeightsLocation()` is the one place those three combine.
 */

export type WeightsSource = "hf" | "modelscope";

/** The user's hub preference, as stored in settings. `hf-mirror` is not a
 *  third source: it is Hugging Face reached through the Chinese mirror host,
 *  which is why it only ever changes a URL, never which repo is listed. */
export type DownloadSource = "modelscope" | "hf" | "hf-mirror";

export const DOWNLOAD_SOURCES: readonly DownloadSource[] = ["modelscope", "hf", "hf-mirror"];

export function isDownloadSource(value: unknown): value is DownloadSource {
  return typeof value === "string" && (DOWNLOAD_SOURCES as readonly string[]).includes(value);
}

/** The other hub's copy of the same weights. */
export interface WeightsMirror {
  source: WeightsSource;
  repo: string;
  /** Repo-relative patterns, when the mirror's layout differs from the
   *  primary's. Null means "the entry's own `weights_glob`". */
  glob: string[] | null;
}

/** What resolution needs of a catalog entry. */
export interface ModelWeights {
  weights_source: WeightsSource;
  hf_repo: string;
  weights_mirror: WeightsMirror | null;
  /** Pin an HF entry to hf-mirror.com whatever the preference says. For a model
   *  published on Hugging Face only, on a machine where huggingface.co itself
   *  cannot be reached. */
  weights_host: "hf-mirror" | null;
}

/** One place weights can be listed and fetched from, after resolution. */
export interface WeightsLocation {
  source: WeightsSource;
  repo: string;
  /** The HF-family host files are fetched from; null for ModelScope, whose
   *  file API is its own thing. */
  host: "https://huggingface.co" | "https://hf-mirror.com" | null;
  /** Patterns to match in that repo, when they differ from the entry's. */
  glob: string[] | null;
}

export const HF_HOST = "https://huggingface.co";
export const HF_MIRROR_HOST = "https://hf-mirror.com";

export interface RepoWeightsFile {
  /** Repo-relative path, e.g. "IndexTTS2.5-GGUF/index-tts2_5-q8_0.gguf". */
  path: string;
  size: number;
  sha256: string | null;
}

const MODELSCOPE_API = "https://modelscope.cn/api/v1/models";
const MODELSCOPE_PAGE = 1000;

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
}

/**
 * The hub this model's download would actually go to right now.
 *
 * The preference picks only between hubs the model is published on: an entry
 * with one source keeps it, whatever the preference says. That is what makes
 * the setting safe — it reorders, it never removes.
 */
export function resolveWeightsLocation(
  spec: ModelWeights,
  preference: DownloadSource,
): WeightsLocation {
  const wanted: WeightsSource = preference === "modelscope" ? "modelscope" : "hf";
  const primary: WeightsLocation = {
    source: spec.weights_source,
    repo: spec.hf_repo,
    host: spec.weights_source === "hf" ? HF_HOST : null,
    glob: null,
  };
  let chosen = primary;
  if (primary.source !== wanted && spec.weights_mirror?.source === wanted) {
    chosen = {
      source: spec.weights_mirror.source,
      repo: spec.weights_mirror.repo,
      host: spec.weights_mirror.source === "hf" ? HF_HOST : null,
      glob: spec.weights_mirror.glob,
    };
  }
  // hf-mirror only changes the host of an HF fetch. A model that resolves to
  // ModelScope (single-source, or the preference is ModelScope) is untouched.
  // A pinned entry (`weights_host: "hf-mirror"`) is one published on HF only,
  // for a machine where huggingface.co cannot be reached: it takes the mirror
  // whatever the preference says, because there is nothing else to fall back on.
  const host =
    chosen.source === "hf"
      ? spec.weights_host === "hf-mirror" || preference === "hf-mirror"
        ? HF_MIRROR_HOST
        : HF_HOST
      : null;
  return { ...chosen, host };
}

/** `resolveWeightsLocation`, reduced to the label the UI shows per entry. */
export function effectiveDownloadSource(
  spec: ModelWeights,
  preference: DownloadSource,
): DownloadSource {
  const location = resolveWeightsLocation(spec, preference);
  if (location.source === "modelscope") return "modelscope";
  return location.host === HF_MIRROR_HOST ? "hf-mirror" : "hf";
}

async function listModelScope(repo: string): Promise<RepoWeightsFile[]> {
  const out: RepoWeightsFile[] = [];
  for (let page = 1; page <= 50; page++) {
    const url =
      `${MODELSCOPE_API}/${repo}/repo/files?Revision=master&Recursive=true` +
      `&PageSize=${MODELSCOPE_PAGE}&PageNumber=${page}`;
    const response = await fetch(url, {
      headers: { "user-agent": "audream", accept: "application/json" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      throw new Error(`ModelScope answered ${response.status} for ${repo}`);
    }
    const body = (await response.json()) as {
      Code?: number;
      Message?: string;
      Data?: { Files?: Array<{ Path?: string; Type?: string; Size?: number; Sha256?: string }> };
    };
    if (body.Code !== undefined && body.Code !== 200) {
      throw new Error(`ModelScope: ${body.Message ?? `code ${body.Code}`} (${repo})`);
    }
    const files = body.Data?.Files ?? [];
    for (const file of files) {
      if (!file.Path || (file.Type && file.Type !== "blob")) continue;
      out.push({
        path: file.Path,
        size: Number(file.Size ?? 0),
        sha256: isSha256(file.Sha256) ? file.Sha256 : null,
      });
    }
    if (files.length < MODELSCOPE_PAGE) break;
  }
  return out;
}

async function listHuggingFace(
  repo: string,
  token: string | null,
  host: string,
): Promise<RepoWeightsFile[]> {
  const { listFiles } = await import("@huggingface/hub");
  const out: RepoWeightsFile[] = [];
  for await (const file of listFiles({
    repo: { type: "model", name: repo },
    recursive: true,
    // hf-mirror.com speaks the same API, so the same client lists either
    // host; only the origin changes.
    hubUrl: host,
    credentials: token ? { accessToken: token } : undefined,
  })) {
    if (file.type !== "file") continue;
    out.push({
      path: file.path,
      size: file.lfs?.size ?? file.size ?? 0,
      sha256: isSha256(file.lfs?.oid) ? file.lfs.oid : null,
    });
  }
  return out;
}

/** Every file in a repo, whichever host it lives on. */
export async function listRepoWeights(
  location: WeightsLocation,
  token: string | null,
): Promise<RepoWeightsFile[]> {
  return location.source === "modelscope"
    ? listModelScope(location.repo)
    : listHuggingFace(location.repo, token, location.host ?? HF_HOST);
}

/** The URL one file is fetched from, for the transfer that follows the listing. */
export function weightsUrl(location: WeightsLocation, path: string): string {
  if (location.source === "modelscope") {
    return `${MODELSCOPE_API}/${location.repo}/repo?Revision=master&FilePath=${encodeURIComponent(path)}`;
  }
  return `${location.host ?? HF_HOST}/${location.repo}/resolve/main/${path}`;
}

/** The model page a person can open to see the repo, matched to its hub. */
export function repoPageUrl(location: WeightsLocation): string {
  if (location.source === "modelscope") {
    return `https://modelscope.cn/models/${location.repo}`;
  }
  return `${location.host ?? HF_HOST}/${location.repo}`;
}
