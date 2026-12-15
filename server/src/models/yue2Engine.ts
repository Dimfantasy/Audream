/**
 * Installing the yue2.cpp engine from its GitHub release, and choosing which
 * build of it the app runs.
 *
 * The installer ships a Vulkan build, and that stays true — this module adds
 * the update path, the repair path, and the CUDA build, which is 534 MB and
 * would otherwise have to ride inside every installer.
 *
 * Layout. Both builds can be on disk at once, so each downloaded build lives
 * in its own folder under `builds/`, and the bundled one stays flat at the
 * root (that is where the installer puts it):
 *
 *   <engines>/yue2-cpp/
 *     yue-server.exe  —          bundled Vulkan build
 *     builds/vulkan/             downloaded Vulkan build
 *     builds/cuda13/             downloaded CUDA 13 build
 *
 * Keeping the marker next to the files it describes is why a downloaded build
 * never shows a stale version after a reinstall: reinstalling rewrites the
 * root, and leaves `builds/` alone.
 *
 * Choosing. A downloaded CUDA build wins when the driver can run CUDA 13 and
 * the build is complete; otherwise a downloaded Vulkan build; otherwise the
 * bundled one. That is the whole point of keeping both: a machine that moves
 * between a CUDA card and an integrated GPU does not have to re-download.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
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
  releaseApiUrl,
  verifyAsset,
  type Release,
  type ReleaseAsset,
} from "./releaseInstall.js";

const log = getLogger("audream.yue2engine");

/** The repository the app installs this engine from. */
export const YUE2_ENGINE_REPO = "Dimfantasy/yue2.cpp-windows";

/** CUDA 13 needs an R580+ driver, which is what `nvidia-smi` reports as 13. */
export const YUE2_CUDA_DRIVER = 13;

export interface Yue2EngineBuild {
  id: "vulkan" | "cuda13";
  label: string;
  asset: string;
  /** What the engine's own `runtime.json` calls this backend. */
  backend: string;
}

export const YUE2_ENGINE_BUILDS: readonly Yue2EngineBuild[] = [
  {
    id: "vulkan",
    label: "Vulkan + CPU",
    asset: "yue2-server-vulkan-cpu-win64.zip",
    backend: "vulkan+cpu",
  },
  {
    id: "cuda13",
    label: "CUDA 13 + CPU",
    asset: "yue2-server-cuda13-win64.zip",
    backend: "cuda13+cpu",
  },
];

export const DEFAULT_YUE2_BUILD = "vulkan";

export function buildById(id: string | null | undefined): Yue2EngineBuild {
  return YUE2_ENGINE_BUILDS.find((b) => b.id === id) ?? YUE2_ENGINE_BUILDS[0]!;
}

/** `<engines>/yue2-cpp` — `<install>/tools/yue2-cpp` on a desktop install. */
export function yue2EngineDir(): string {
  return join(getConfig().paths.engines, "yue2-cpp");
}

/** Where one downloaded build lives. */
export function yue2BuildDir(id: string): string {
  return join(yue2EngineDir(), "builds", buildById(id).id);
}

export function yue2BuildBinary(id: string): string {
  return join(yue2BuildDir(id), "yue-server.exe");
}

/** The build the installer put there. */
export function yue2BundledBinary(): string {
  return join(yue2EngineDir(), "yue-server.exe");
}

interface InstalledMarker {
  tag: string;
  asset: string;
  backend: string;
  installed_at: string;
}

function readJson<T>(path: string): T | null {
  try {
    // Markers written by PowerShell (Get-Content / Set-Content) can carry a
    // UTF-8 BOM. JSON.parse rejects it, which used to make a perfectly valid
    // installed.json look like an unknown version and kept "更新" enabled.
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

/** Anything at all in this folder — used to tell "missing" from "half done". */
function folderHasFiles(path: string): boolean {
  try {
    return readdirSync(path).length > 0;
  } catch {
    return false;
  }
}

export interface InstalledBuild {
  id: string;
  label: string;
  backend: string;
  /** Release tag this build came from; null when it is the bundled one. */
  version: string | null;
  dir: string;
  /** The exe is there and non-empty — including the copy the installer ships. */
  present: boolean;
  /** Files are there but the exe is not: an install that stopped halfway. */
  partial: boolean;
  /** This is the copy the installer put there, not a downloaded one. */
  bundled: boolean;
  /** The app would pick this build right now. */
  active: boolean;
}

export interface Yue2EngineState {
  installed: boolean;
  dir: string;
  /** Where the bundled build lives. */
  bundled: boolean;
  /** The build in use; null when nothing can run. */
  active: string | null;
  /** What the app decided on for this machine's driver. */
  backend: string | null;
  builds: InstalledBuild[];
  latest: {
    tag: string;
    published_at: string | null;
    builds: { id: string; label: string; asset: string; size: number | null; installed: boolean }[];
    /** This listing came off disk because api.github.com could not be read. */
    from_cache: boolean;
  } | null;
  latest_error: string | null;
  active_job_id: string | null;
}

/** A build plus whether it is the copy the installer put there. */
export interface ChosenBuild extends Yue2EngineBuild {
  bundled: boolean;
}

/**
 * Which build to run: a downloaded CUDA build on a driver that can run it,
 * else a downloaded Vulkan build, else the bundled one. `driverCuda` is
 * injectable so the choice can be tested without an NVIDIA card.
 */
export function chooseBuild(options: { driverCuda?: number | null } = {}): ChosenBuild | null {
  const driver = options.driverCuda === undefined ? driverCudaVersion() : options.driverCuda;
  const has = (build: Yue2EngineBuild) => sizeOnDisk(yue2BuildBinary(build.id)) > 0;
  const cuda = buildById("cuda13");
  if (has(cuda) && (driver === null || driver >= YUE2_CUDA_DRIVER)) {
    return { ...cuda, bundled: false };
  }
  const vulkan = buildById("vulkan");
  if (has(vulkan)) return { ...vulkan, bundled: false };
  if (sizeOnDisk(yue2BundledBinary()) > 0) return { ...vulkan, bundled: true };
  // A CUDA build on a driver that cannot run it still beats nothing.
  return has(cuda) ? { ...cuda, bundled: false } : null;
}

/** The exe the app would launch right now, or null when there is none. */
export function chosenBinary(): string | null {
  const build = chooseBuild();
  if (build === null) return null;
  return build.bundled ? yue2BundledBinary() : yue2BuildBinary(build.id);
}

/** Every build the app knows about, with what is on disk. */
export function installedBuilds(options: { driverCuda?: number | null } = {}): InstalledBuild[] {
  const chosen = chooseBuild(options);
  const list: InstalledBuild[] = [];
  // The installer writes the Vulkan build flat at the root, not under
  // `builds/`. That copy is what makes a fresh install work with no download,
  // so it counts as the Vulkan build being present — otherwise the row says
  // "not installed" on a machine that can already generate.
  const bundledAtRoot = sizeOnDisk(yue2BundledBinary()) > 0;
  const bundledRuntime = readJson<{ backend?: string; tag?: string }>(join(yue2EngineDir(), "runtime.json"));
  for (const build of YUE2_ENGINE_BUILDS) {
    const dir = yue2BuildDir(build.id);
    const marker = readJson<InstalledMarker>(join(dir, "installed.json"));
    const runtime = readJson<{ backend?: string }>(join(dir, "runtime.json"));
    const downloaded = sizeOnDisk(join(dir, "yue-server.exe")) > 0;
    const bundled = !downloaded && build.id === "vulkan" && bundledAtRoot;
    // A folder with files but no exe is an install that stopped halfway — a
    // killed download, a full disk, a machine switched off mid-copy. Saying
    // "not installed" next to a folder someone can open is what makes them
    // press download twice and wonder why nothing changed.
    const partial = !downloaded && !bundled && folderHasFiles(dir);
    list.push({
      id: build.id,
      label: build.label,
      backend: runtime?.backend ?? marker?.backend ?? (bundled ? bundledRuntime?.backend : undefined) ?? build.backend,
      version: downloaded || bundled ? (marker?.tag ?? (bundled ? (bundledRuntime?.tag ?? null) : null)) : null,
      dir: bundled ? yue2EngineDir() : dir,
      present: downloaded || bundled,
      partial,
      bundled,
      active: chosen !== null && chosen.id === build.id,
    });
  }
  return list;
}

/* ----------------------------------------------------- the newest release */

let cache: { at: number; value: CheckedRelease } | null = null;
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

/** What survives on disk so the card still works while GitHub is rate-limiting. */
interface StoredRelease {
  tag: string;
  published_at: string | null;
  builds: { id: string; label: string; asset: string; size: number | null }[];
}

function releaseStorePath(): string {
  return join(yue2EngineDir(), "release.json");
}

/** Deterministic, so a stored listing needs no API call to become links.
 *  `latest` is GitHub's own alias — `releases/latest/download/<asset>` redirects
 *  to the newest release without touching api.github.com at all. */
function assetUrl(tag: string, name: string): string {
  const path = tag === "latest" ? "latest/download" : `download/${tag}`;
  return `https://github.com/${YUE2_ENGINE_REPO}/releases/${path}/${name}`;
}

function storeRelease(release: CheckedRelease): void {
  try {
    mkdirSync(yue2EngineDir(), { recursive: true });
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
    log.warning(`yue2 engine: could not store the release listing (${String(exc)})`);
  }
}

export function readStoredRelease(): StoredRelease | null {
  const stored = readJson<StoredRelease>(releaseStorePath());
  if (!stored || !stored.tag || !Array.isArray(stored.builds) || !stored.builds.length) return null;
  return stored;
}

/**
 * Read one release. Cached for ten minutes: the engine tab asks on every
 * visit, and api.github.com answers an unauthenticated client only 60 times an
 * hour — a page that refreshes its status should not be what exhausts that.
 */
async function fetchRelease(version: string, refresh = false): Promise<CheckedRelease> {
  if (!refresh && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  try {
    const value = await fetchReleaseLive(version);
    cache = { at: Date.now(), value };
    storeRelease(value);
    return value;
  } catch (exc) {
    // api.github.com answers 60 anonymous calls an hour and this card asks on
    // every visit. The asset names and the `releases/latest/download/` alias
    // are fixed, so the install can go ahead without the API — only the exact
    // tag and size are unknown, and neither is needed to download a file whose
    // SHA256SUMS is fetched from the same place.
    const stored = readStoredRelease();
    const tag = stored?.tag ?? (version === "latest" ? "latest" : version);
    log.warning(
      `yue2 engine: GitHub unreadable (${exc instanceof Error ? exc.message : String(exc)}); ` +
        `using ${stored ? `the stored release ${tag}` : "the releases/latest links"}`,
    );
    const fallback: CheckedRelease = {
      tag,
      published_at: stored?.published_at ?? null,
      builds:
        stored?.builds.map((build) => ({
          id: build.id,
          label: build.label,
          asset: {
            name: build.asset,
            browser_download_url: assetUrl(tag, build.asset),
            size: build.size,
            digest: null,
          },
        })) ??
        YUE2_ENGINE_BUILDS.map((build) => ({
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
    cache = { at: Date.now(), value: fallback };
    return fallback;
  }
}

/** Headers for api.github.com, with the optional token from Settings. The
 *  anonymous limit is 60 calls an hour; a token lifts it to 5000. */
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
  const url = releaseApiUrl(YUE2_ENGINE_REPO, version, (m) => new ModelError(m));
  let response: Response;
  try {
    response = await fetch(url, {
      headers: githubHeaders(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (exc) {
    throw new ModelError(
      `Could not reach GitHub to read ${YUE2_ENGINE_REPO}: ${exc instanceof Error ? exc.message : String(exc)}.`,
    );
  }
  if (!response.ok) {
    throw new ModelError(
      response.status === 403
        ? `GitHub is rate-limiting this machine right now (403). Try again in a few minutes.`
        : response.status === 404
          ? `${YUE2_ENGINE_REPO} has no release called "${version}".`
          : `GitHub answered ${response.status} for ${YUE2_ENGINE_REPO}.`,
    );
  }
  const release = (await response.json()) as Release & { published_at?: string | null };
  const tag = checkRelease(YUE2_ENGINE_REPO, release, (m) => new ModelError(m));
  const assets = release.assets ?? [];
  const builds: ReleaseBuild[] = [];
  for (const build of YUE2_ENGINE_BUILDS) {
    const asset = assets.find((a) => a.name === build.asset);
    if (asset) builds.push({ id: build.id, label: build.label, asset });
  }
  if (!builds.length) {
    throw new ModelError(
      `Release ${tag} of ${YUE2_ENGINE_REPO} has no engine zip (${YUE2_ENGINE_BUILDS.map((b) => b.asset).join(", ")}).`,
    );
  }
  const value: CheckedRelease = {
    tag,
    published_at: release.published_at ?? null,
    builds,
    manifest: assets.find((a) => a.name === "SHA256SUMS") ?? null,
  };
  cache = { at: Date.now(), value };
  return value;
}

/** Drop the cached release, so the next look goes to GitHub. */
export function forgetReleaseCache(): void {
  cache = null;
}

/** The state of the engine on disk, plus the newest release when reachable. */
export async function yue2EngineState(options: { withLatest?: boolean } = {}): Promise<Yue2EngineState> {
  const builds = installedBuilds();
  const chosen = chooseBuild();
  const dir = yue2EngineDir();
  const state: Yue2EngineState = {
    installed: builds.some((b) => b.present) || sizeOnDisk(yue2BundledBinary()) > 0,
    dir,
    bundled: sizeOnDisk(yue2BundledBinary()) > 0,
    active: chosen?.id ?? null,
    backend: chosen?.backend ?? null,
    builds,
    latest: null,
    latest_error: null,
    active_job_id: null,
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

export interface Yue2EngineInstallOptions {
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
 * `stopNativeEngine()` only matters when the build being replaced is the one
 * running; the engine loads its DLLs from its own folder, so nothing else is
 * touched.
 */
export async function installYue2Engine(options: Yue2EngineInstallOptions = {}): Promise<void> {
  const release = await fetchRelease(options.version?.trim() || "latest");
  const wanted = buildById(options.backend ?? DEFAULT_YUE2_BUILD);
  const build = release.builds.find((b) => b.id === wanted.id) ?? release.builds[0]!;
  log.info(`installing yue2.cpp engine ${release.tag} (${build.asset.name}) from ${YUE2_ENGINE_REPO}`);

  const dir = yue2BuildDir(build.id);
  const staging = join(tmpdir(), `audream-yue2-engine-${release.tag}-${Date.now()}`);
  mkdirSync(staging, { recursive: true });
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

    // Direct first, then the accelerator from Settings 鈫?妯″瀷涓庡紩鎿? on a
    // network where github.com is slow or blocked, the release link is the one
    // thing that cannot be reached, and that setting exists for it.
    let downloaded;
    try {
      downloaded = await fetchInto(build.asset.browser_download_url);
    } catch (exc) {
      const proxied = acceleratedUrl(build.asset.browser_download_url, acceleratorPrefix());
      if (proxied === build.asset.browser_download_url) throw exc;
      log.warning(
        `yue2 engine: direct download failed (${exc instanceof Error ? exc.message : String(exc)}); retrying through the accelerator`,
      );
      downloaded = await fetchInto(proxied);
    }

    let manifest: string | null = null;
    if (release.manifest) {
      try {
        const res = await fetch(release.manifest.browser_download_url, {
          headers: { "user-agent": "audream" },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) manifest = await res.text();
      } catch {
        /* an unreadable manifest is not a reason to refuse GitHub's digest */
      }
    }
    verifyAsset(YUE2_ENGINE_REPO, build.asset, downloaded.sha256, manifest, (m) => new ModelError(m));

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
    if (!files.includes("yue-server.exe")) {
      throw new ModelError(`${build.asset.name} does not contain yue-server.exe — refusing to install it.`);
    }

    // Windows holds the exe and the dlls of a running process: stop it first.
    const { stopNativeEngine } = await import("./yue2Native.js");
    stopNativeEngine();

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
      backend: buildById(build.id).backend,
      installed_at: new Date().toISOString(),
    };
    writeFileSync(join(dir, "installed.json"), `${JSON.stringify(marker, null, 2)}\n`, "utf8");

    if (sizeOnDisk(join(dir, "yue-server.exe")) === 0) {
      throw new ModelError(`The engine unpacked into ${dir} but yue-server.exe is not there.`);
    }
    options.progress?.(1, "Engine installed");
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Throw one downloaded build away; the bundled copy is never touched. */
export function removeYue2Build(id: string): void {
  const dir = yue2BuildDir(id);
  if (!existsSync(dir)) return;
  rmSync(dir, { recursive: true, force: true });
}
