/**
 * Installing the acemusic.cpp engine from its GitHub release.
 *
 * The engine is not bundled with the installer. Both published builds live
 * side by side under `builds/`, so a machine can keep the Vulkan copy for an
 * integrated GPU and the CUDA 13 copy for an NVIDIA card without downloading
 * either again:
 *
 *   <engines>/acemusic-cpp/
 *     builds/vulkan/    am-server.exe + dlls
 *     builds/cuda13/    am-server.exe + dlls
 *
 * Everything here is provisioning: the engine is installed where the other
 * dedicated engines live and the weights go under `<models>/acemusic-native`.
 * It is not a `GenerationModel` and is not registered as one — a catalogue
 * entry for it would put a model in the picker that no adapter runs yet.
 */

import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { extractArchive } from "../archive.js";
import { getConfig } from "../config.js";
import { downloadToFile, fmtBytes } from "../download.js";
import { ModelError } from "../errors.js";
import { getLogger } from "../logging.js";
import { acceleratorPrefix, driverCudaVersion } from "./audiocppBinary.js";
import {
  acceleratedUrl,
  checkRelease,
  isSafeReleaseTag,
  releaseApiUrl,
  verifyAsset,
  type Release,
  type ReleaseAsset,
} from "./releaseInstall.js";

const log = getLogger("audream.acemusicengine");

/** The repository the app installs this engine from. */
export const ACEMUSIC_ENGINE_REPO = "Dimfantasy/acemusic.cpp-windows";

export const ACEMUSIC_RELEASE_PAGE = `https://github.com/${ACEMUSIC_ENGINE_REPO}/releases`;

export interface AcemusicEngineBuild {
  id: "vulkan" | "cuda13";
  label: string;
  asset: string;
  /** What the engine's own `runtime.json` calls this backend. */
  backend: string;
}

export const ACEMUSIC_ENGINE_BUILDS: readonly AcemusicEngineBuild[] = [
  {
    id: "vulkan",
    label: "Vulkan + CPU",
    asset: "acemusic.cpp-windows-x64-vulkan-cpu.zip",
    backend: "vulkan+cpu",
  },
  {
    id: "cuda13",
    label: "CUDA 13 + CPU",
    asset: "acemusic.cpp-windows-x64-cuda13.zip",
    backend: "cuda13+cpu",
  },
];

export const DEFAULT_ACEMUSIC_BUILD = "vulkan";

/** CUDA 13 needs an R580+ driver, which is what `nvidia-smi` reports as 13. */
export const ACEMUSIC_CUDA_DRIVER = 13;

export function acemusicBuildById(id: string | null | undefined): AcemusicEngineBuild {
  return ACEMUSIC_ENGINE_BUILDS.find((b) => b.id === id) ?? ACEMUSIC_ENGINE_BUILDS[0]!;
}

/**
 * Which downloaded build to run: the CUDA one on a driver that can load it,
 * else Vulkan, else a CUDA copy as the last thing that might still start. Both
 * can sit side by side, so the choice is made here rather than at install time.
 * `driverCuda` is injectable so the rule can be tested without an NVIDIA card.
 */
export function chooseAcemusicBuild(
  options: { driverCuda?: number | null } = {},
): AcemusicEngineBuild | null {
  const driver = options.driverCuda === undefined ? driverCudaVersion() : options.driverCuda;
  const has = (build: AcemusicEngineBuild) => sizeOnDisk(acemusicBuildBinary(build.id)) > 0;
  const cuda = acemusicBuildById("cuda13");
  if (has(cuda) && (driver === null || driver >= ACEMUSIC_CUDA_DRIVER)) return cuda;
  const vulkan = acemusicBuildById("vulkan");
  if (has(vulkan)) return vulkan;
  return has(cuda) ? cuda : null;
}

/** The `am-server.exe` the app would launch right now, or null when none is installed. */
export function chosenAcemusicBinary(): string | null {
  const build = chooseAcemusicBuild();
  return build === null ? null : acemusicBuildBinary(build.id);
}

/** `<engines>/acemusic-cpp` — `<install>/tools/acemusic-cpp` on a desktop install. */
export function acemusicEngineDir(): string {
  return join(getConfig().paths.engines, "acemusic-cpp");
}

export function acemusicBuildDir(id: string): string {
  return join(acemusicEngineDir(), "builds", acemusicBuildById(id).id);
}

export function acemusicBuildBinary(id: string): string {
  return join(acemusicBuildDir(id), "am-server.exe");
}

interface InstalledMarker {
  tag: string;
  asset: string;
  backend: string;
  installed_at: string;
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as T;
  } catch {
    return null;
  }
}

function sizeOnDisk(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function folderHasFiles(path: string): boolean {
  try {
    return readdirSync(path).length > 0;
  } catch {
    return false;
  }
}

export interface InstalledAcemusicBuild {
  id: string;
  label: string;
  backend: string;
  /** Release tag this build came from. */
  version: string | null;
  dir: string;
  /** `am-server.exe` is there and non-empty. */
  present: boolean;
  /** Files are there but the exe is not: an install that stopped halfway. */
  partial: boolean;
}

export interface AcemusicEngineState {
  installed: boolean;
  dir: string;
  builds: InstalledAcemusicBuild[];
  latest: {
    tag: string;
    published_at: string | null;
    builds: { id: string; label: string; asset: string; size: number | null; url: string; installed: boolean }[];
    /** This listing came off disk because api.github.com could not be read. */
    from_cache: boolean;
  } | null;
  latest_error: string | null;
  active_job_id: string | null;
  release_page: string;
}

/** Every build the app knows about, with what is on disk. */
export function acemusicInstalledBuilds(): InstalledAcemusicBuild[] {
  const list: InstalledAcemusicBuild[] = [];
  for (const build of ACEMUSIC_ENGINE_BUILDS) {
    const dir = acemusicBuildDir(build.id);
    const marker = readJson<InstalledMarker>(join(dir, "installed.json"));
    const runtime = readJson<{ backend?: string }>(join(dir, "runtime.json"));
    const present = sizeOnDisk(join(dir, "am-server.exe")) > 0;
    const partial = !present && folderHasFiles(dir);
    list.push({
      id: build.id,
      label: build.label,
      backend: runtime?.backend ?? marker?.backend ?? build.backend,
      version: present ? (marker?.tag ?? null) : null,
      dir,
      present,
      partial,
    });
  }
  return list;
}

/* ----------------------------------------------------- the newest release */

let cache: { at: number; version: string; value: CheckedRelease } | null = null;
const CACHE_MS = 10 * 60 * 1000;

interface ReleaseBuild {
  id: string;
  label: string;
  asset: ReleaseAsset;
}

interface CheckedRelease {
  tag: string;
  published_at: string | null;
  builds: ReleaseBuild[];
  manifest: ReleaseAsset | null;
  /** Read off disk because api.github.com could not be read. */
  from_cache?: boolean;
}

interface StoredRelease {
  tag: string;
  published_at: string | null;
  builds: { id: string; label: string; asset: string; size: number | null }[];
}

function releaseStorePath(): string {
  return join(acemusicEngineDir(), "release.json");
}

/** Deterministic, so a stored listing needs no API call to become links. */
function assetUrl(tag: string, name: string): string {
  const path = tag === "latest" ? "latest/download" : `download/${tag}`;
  return `https://github.com/${ACEMUSIC_ENGINE_REPO}/releases/${path}/${name}`;
}

function storeRelease(release: CheckedRelease): void {
  try {
    mkdirSync(acemusicEngineDir(), { recursive: true });
    const stored: StoredRelease = {
      tag: release.tag,
      published_at: release.published_at,
      builds: release.builds.map((build) => ({
        id: build.id,
        label: build.label,
        asset: build.asset.name,
        size: build.asset.size ?? null,
      })),
    };
    writeFileSync(releaseStorePath(), `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  } catch (exc) {
    log.warning(`acemusic engine: could not store the release listing (${String(exc)})`);
  }
}

export function readStoredRelease(): StoredRelease | null {
  const stored = readJson<StoredRelease>(releaseStorePath());
  if (
    !stored ||
    !isSafeReleaseTag(stored.tag) ||
    !Array.isArray(stored.builds) ||
    !stored.builds.length
  ) {
    return null;
  }
  // `release.json` is a cache written by this app, not a trust anchor. Only
  // accept the known build ids with their known asset names, so a damaged or
  // tampered cache cannot feed a path/tag into the install staging area.
  const builds: StoredRelease["builds"] = [];
  for (const build of ACEMUSIC_ENGINE_BUILDS) {
    const hit = stored.builds.find((item) => item.id === build.id && item.asset === build.asset);
    if (!hit) continue;
    builds.push({
      id: build.id,
      label: build.label,
      asset: build.asset,
      size: typeof hit.size === "number" && Number.isFinite(hit.size) ? hit.size : null,
    });
  }
  if (!builds.length) return null;
  return {
    tag: stored.tag,
    published_at: typeof stored.published_at === "string" ? stored.published_at : null,
    builds,
  };
}

/**
 * Read one release. Cached for ten minutes: the engine tab asks on every
 * visit, and api.github.com answers an unauthenticated client only 60 times an
 * hour.
 */
async function fetchRelease(version: string, refresh = false): Promise<CheckedRelease> {
  if (
    !refresh &&
    cache &&
    cache.version === version &&
    Date.now() - cache.at < CACHE_MS
  ) {
    return cache.value;
  }
  try {
    const value = await fetchReleaseLive(version);
    cache = { at: Date.now(), version, value };
    storeRelease(value);
    return value;
  } catch (exc) {
    const stored = readStoredRelease();
    // A specific tag may only use a stored release for that same tag; the
    // cache usually holds "latest", and installing v1 must not become v2.
    const matching =
      stored && (version === "latest" || stored.tag === version) ? stored : null;
    const tag = version === "latest" ? (matching?.tag ?? "latest") : version;
    log.warning(
      `acemusic engine: GitHub unreadable (${exc instanceof Error ? exc.message : String(exc)}); ` +
        `using ${matching ? `the stored release ${tag}` : `the release links for ${tag}`}`,
    );
    const fallback: CheckedRelease = {
      tag,
      published_at: matching?.published_at ?? null,
      builds:
        matching?.builds.map((build) => ({
          id: build.id,
          label: build.label,
          asset: {
            name: build.asset,
            browser_download_url: assetUrl(tag, build.asset),
            size: build.size,
            digest: null,
          },
        })) ??
        ACEMUSIC_ENGINE_BUILDS.map((build) => ({
          id: build.id,
          label: build.label,
          asset: {
            name: build.asset,
            browser_download_url: assetUrl("latest", build.asset),
            size: null,
            digest: null,
          },
        })),
      manifest: { name: "SHA256SUMS", browser_download_url: assetUrl(tag, "SHA256SUMS") },
      from_cache: true,
    };
    cache = { at: Date.now(), version, value: fallback };
    return fallback;
  }
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "user-agent": "audream",
    accept: "application/vnd.github+json",
  };
  try {
    const token = getConfig().settings.effectiveGithubToken();
    if (token) headers.authorization = `Bearer ${token}`;
  } catch {
    /* config not built yet (tests, CLI before startup) */
  }
  return headers;
}

async function fetchReleaseLive(version: string): Promise<CheckedRelease> {
  const url = releaseApiUrl(ACEMUSIC_ENGINE_REPO, version, (m) => new ModelError(m));
  let response: Response;
  try {
    response = await fetch(url, {
      headers: githubHeaders(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (exc) {
    throw new ModelError(
      `Could not reach GitHub to read ${ACEMUSIC_ENGINE_REPO}: ${exc instanceof Error ? exc.message : String(exc)}.`,
    );
  }
  if (!response.ok) {
    throw new ModelError(
      response.status === 403
        ? `GitHub is rate-limiting this machine right now (403). Try again in a few minutes.`
        : response.status === 404
          ? `${ACEMUSIC_ENGINE_REPO} has no release called "${version}".`
          : `GitHub answered ${response.status} for ${ACEMUSIC_ENGINE_REPO}.`,
    );
  }
  const release = (await response.json()) as Release & { published_at?: string | null };
  const tag = checkRelease(ACEMUSIC_ENGINE_REPO, release, (m) => new ModelError(m));
  const assets = release.assets ?? [];
  const builds: ReleaseBuild[] = [];
  for (const build of ACEMUSIC_ENGINE_BUILDS) {
    const asset = assets.find((a) => a.name === build.asset);
    if (asset) builds.push({ id: build.id, label: build.label, asset });
  }
  if (!builds.length) {
    throw new ModelError(
      `Release ${tag} of ${ACEMUSIC_ENGINE_REPO} has no engine zip (${ACEMUSIC_ENGINE_BUILDS.map((b) => b.asset).join(", ")}).`,
    );
  }
  const value: CheckedRelease = {
    tag,
    published_at: release.published_at ?? null,
    builds,
    manifest: assets.find((a) => a.name === "SHA256SUMS") ?? null,
  };
  return value;
}

/** Drop the cached release, so the next look goes to GitHub. */
export function forgetAcemusicReleaseCache(): void {
  cache = null;
}

/** The state of the engine on disk, plus the newest release when reachable. */
export async function acemusicEngineState(
  options: { withLatest?: boolean } = {},
): Promise<AcemusicEngineState> {
  const builds = acemusicInstalledBuilds();
  const state: AcemusicEngineState = {
    installed: builds.some((b) => b.present),
    dir: acemusicEngineDir(),
    builds,
    latest: null,
    latest_error: null,
    active_job_id: null,
    release_page: ACEMUSIC_RELEASE_PAGE,
  };
  if (options.withLatest === false) return state;
  try {
    const release = await fetchRelease("latest");
    state.latest = {
      tag: release.tag,
      published_at: release.published_at,
      builds: release.builds.map((build) => ({
        id: build.id,
        label: build.label,
        asset: build.asset.name,
        size: build.asset.size ?? null,
        url: build.asset.browser_download_url ?? assetUrl(release.tag, build.asset.name),
        installed: builds.some((b) => b.id === build.id && b.present),
      })),
      from_cache: release.from_cache ?? false,
    };
  } catch (exc) {
    state.latest_error = exc instanceof Error ? exc.message : String(exc);
  }
  return state;
}

/* ---------------------------------------------------------------- install */

export interface AcemusicEngineInstallOptions {
  /** "latest" or a release tag. */
  version?: string;
  /** Which build to fetch; the default when omitted or absent from the release. */
  backend?: string | null;
  progress?: (fraction: number, message?: string) => void;
  signal?: AbortSignal;
}

/**
 * Fetch, verify and unpack one build into `builds/<id>/`.
 *
 * The other build is left alone — that is the point of the folder per build.
 */
export async function installAcemusicEngine(
  options: AcemusicEngineInstallOptions = {},
): Promise<void> {
  const release = await fetchRelease(options.version?.trim() || "latest");
  const wanted = acemusicBuildById(options.backend ?? DEFAULT_ACEMUSIC_BUILD);
  const build = release.builds.find((b) => b.id === wanted.id) ?? release.builds[0]!;
  log.info(`installing acemusic.cpp engine ${release.tag} (${build.asset.name}) from ${ACEMUSIC_ENGINE_REPO}`);

  const dir = acemusicBuildDir(build.id);
  // Unpredictable staging folder: a tag/asset name is not a place another
  // local process should be able to pre-create or guess.
  const staging = mkdtempSync(join(tmpdir(), "audream-acemusic-engine-"));
  const archive = join(staging, build.asset.name);

  try {
    options.progress?.(0.02, `Downloading ${build.asset.name}`);
    const expected = build.asset.size ?? 0;
    const fetchInto = (url: string) =>
      downloadToFile(url, archive, {
        headers: { "user-agent": "audream" },
        expectedBytes: expected || undefined,
        signal: options.signal,
        onProgress: (transferred, received) => {
          const total = expected || received || 0;
          const fraction = total ? Math.min(0.9, transferred / total) : 0.05;
          options.progress?.(
            fraction,
            `Downloading ${build.asset.name} — ${fmtBytes(transferred)} / ${fmtBytes(total)}`,
          );
        },
      });

    // Direct first, then the accelerator from Settings → 模型与引擎, for a
    // network where github.com is slow or blocked.
    let downloaded;
    try {
      downloaded = await fetchInto(build.asset.browser_download_url);
    } catch (exc) {
      const proxied = acceleratedUrl(build.asset.browser_download_url, acceleratorPrefix());
      if (proxied === build.asset.browser_download_url) throw exc;
      log.warning(
        `acemusic engine: direct download failed (${exc instanceof Error ? exc.message : String(exc)}); retrying through the accelerator`,
      );
      downloaded = await fetchInto(proxied);
    }

    let manifest: string | null = null;
    if (release.manifest) {
      const readManifest = async (url: string): Promise<string | null> => {
        try {
          const res = await fetch(url, {
            headers: { "user-agent": "audream" },
            signal: AbortSignal.timeout(15_000),
          });
          return res.ok ? await res.text() : null;
        } catch {
          return null;
        }
      };
      // The manifest is the trust anchor for an archive that may itself have
      // come through a third-party accelerator. Only fetch it from GitHub
      // directly; a checksum served by the same accelerator that supplied the
      // zip would prove nothing. If GitHub's own digest is present the
      // archive is still verified without the manifest.
      manifest = await readManifest(release.manifest.browser_download_url);
    }
    verifyAsset(ACEMUSIC_ENGINE_REPO, build.asset, downloaded.sha256, manifest, (m) => new ModelError(m));

    options.progress?.(0.92, "Unpacking the engine");
    const unpacked = join(staging, "unpacked");
    mkdirSync(unpacked, { recursive: true });
    await extractArchive(archive, unpacked);

    const files = readdirSync(unpacked).filter((name) => {
      try {
        return statSync(join(unpacked, name)).isFile();
      } catch {
        return false;
      }
    });
    if (!files.includes("am-server.exe")) {
      throw new ModelError(`${build.asset.name} does not contain am-server.exe — refusing to install it.`);
    }

    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) {
      try {
        if (statSync(join(dir, name)).isFile()) rmSync(join(dir, name), { force: true });
      } catch {
        /* a file we cannot remove is reported by the check below */
      }
    }
    for (const name of files) copyFileSync(join(unpacked, name), join(dir, name));

    const marker: InstalledMarker = {
      tag: release.tag,
      asset: build.asset.name,
      backend: acemusicBuildById(build.id).backend,
      installed_at: new Date().toISOString(),
    };
    writeFileSync(join(dir, "installed.json"), `${JSON.stringify(marker, null, 2)}\n`, "utf8");

    if (sizeOnDisk(join(dir, "am-server.exe")) === 0) {
      throw new ModelError(`The engine unpacked into ${dir} but am-server.exe is not there.`);
    }
    options.progress?.(1, "Engine installed");
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
