/**
 * Fetches and manages the `audiocpp_cli` binary itself.
 *
 * Every model Audream runs goes through one native binary rather than a
 * pip-installable package, so this module is the auto-managed alternative to
 * "download it yourself and set AUDREAM_AUDIOCPP_BIN": resolve OS + backend,
 * download the matching GitHub release asset, verify it, and cache it under
 * the data directory. `audiocpp.findBinary()` checks this managed location
 * before falling back to PATH, so an installed-via-CLI binary is picked up
 * automatically.
 */

import { spawnSync } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, sep } from "node:path";

import { defaultDataDir, desktopInstallRoot, getConfig } from "../config.js";
import { extractArchive } from "../archive.js";
import { enginesRoot } from "../engines.js";
import { DownloadError, downloadToFile, fmtBytes } from "../download.js";
import {
  acceleratedUrl,
  checkRelease,
  DEFAULT_ACCELERATOR,
  isSafeReleaseTag,
  releaseApiUrl,
  verifyAsset,
  type Release,
  type ReleaseAsset,
} from "./releaseInstall.js";
import { envVar } from "../env.js";

export const GITHUB_REPO = "0xShug0/audio.cpp";

/** The release page, shown in the app so it can be copied into whatever
 *  accelerator the user has. Not a network call — it is always this URL. */
export const RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases`;
export const BINARY_NAME =
  process.platform === "win32" ? "audiocpp_cli.exe" : "audiocpp_cli";

/** Used when the caller doesn't pin a version. */
export const DEFAULT_VERSION = "latest";

/** Bring-your-own override: an absolute path to an audiocpp_cli the user
 *  installed themselves. Re-exported from `audiocpp.ts`, which is where the
 *  error messages that name it live. */
export const BIN_ENV = "AUDREAM_AUDIOCPP_BIN";

/** How long a single HTTP call may take. Release metadata is small; the binary
 *  download itself streams with its own progress reporting below. */
const HTTP_TIMEOUT_MS = 30_000;

/** Raised for anything the user could plausibly fix (no matching asset,
 *  checksum mismatch, network). Message is written for a human. */
export class InstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstallError";
  }
}

export type InstallProgressFn = (fraction: number, message: string) => void;

/**
 * Where a resolved binary came from. `null` when none was found.
 *
 * "managed" is our own install under `<engine root>/audiocpp/<version>`;
 * "env" and "path" are the bring-your-own routes. Only a managed install has
 * a version we know, and only a managed install is ours to upgrade or delete.
 */
export type BinarySource = "managed" | "env" | "path";

export interface InstallStatus {
  installed: boolean;
  version: string | null;
  path: string | null;
  backend: string | null;
  source: BinarySource | null;
  /** Whether the managed package ships `ggml-cuda.dll`. Null when there is no
   *  managed install (a binary from PATH is not ours to inspect). */
  cuda_backend?: boolean | null;
}

/**
 * `<engine root>/audiocpp/` — one folder per version, each holding the CLI.
 *
 * The engine root is `<install>/tools` for a desktop install (see
 * `engines.ts`), so this is the folder the engine page prints as "download it
 * yourself, put it here" and the folder `findBinary()` reads. They are the
 * same string by construction, which is the whole point: the page used to name
 * `<data>/bin/audiocpp` while `AUDREAM_AUDIOCPP_BIN` pointed the app at a
 * second copy somewhere else.
 */
function installRoot(): string {
  let root: string;
  try {
    root = getConfig().paths.engines;
  } catch {
    // Config not constructed yet (tests, CLI before startup) — fall back to
    // the same place Config() would pick, so a status check still works.
    root = enginesRoot(defaultDataDir(), desktopInstallRoot());
  }
  return join(root, "audiocpp");
}

function versionDir(version: string): string {
  return join(installRoot(), version);
}

/** `<engine root>/audiocpp` — the folder a hand-downloaded build goes into,
 *  one folder per version, so the engine page can name it instead of leaving
 *  "download it yourself" at that. */
export function managedRoot(): string {
  return installRoot();
}

/**
 * Does the binary we would actually launch ship a CUDA backend?
 *
 * The CLI refuses to start when it is asked for a backend the package does not
 * contain ("CUDA backend requested but it is not registered in this build"), so
 * asking a CPU-only package for CUDA is not a slow render — it is no render.
 * Synchronous on purpose: `backend()` is called from the sync command builders,
 * and a `readdirSync` over one folder per engine call is cheaper than making
 * every call site async.
 *
 * `null` means "cannot tell": no managed install and no pinned binary, i.e. a
 * `audiocpp_cli` from PATH, whose DLLs are not ours to inspect.
 */
export function cudaBackendOnDisk(): boolean | null {
  const pinned = (envVar(BIN_ENV) ?? "").trim();
  if (pinned) {
    return existsSync(join(dirname(pinned), "ggml-cuda.dll"));
  }
  const root = managedRoot();
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .filter(
      (dir) =>
        existsSync(join(dir, BINARY_NAME)) || existsSync(join(dir, `${BINARY_NAME}.exe`)),
    )
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (!dirs.length) return null;
  return existsSync(join(dirs[0]!, "ggml-cuda.dll"));
}

/**
 * The accelerator to put in front of github.com URLs: the user's preference
 * when they set one, otherwise the one that ships with the app.
 *
 * Never empty — the whole point is that a machine which cannot reach GitHub
 * still installs its runtime. `设置 → 模型与引擎` can point it at another
 * proxy; leaving the field alone means gh-proxy.
 */
export function acceleratorPrefix(): string {
  let configured = "";
  try {
    configured = getConfig().settings.accelerator_prefix?.trim() ?? "";
  } catch {
    // Config not constructed yet (tests, CLI before startup).
  }
  const chosen = configured || DEFAULT_ACCELERATOR;
  return chosen.endsWith("/") ? chosen : `${chosen}/`;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The binary from the most recently installed version, if any.
 *
 * `installedVersions()` sorts by mtime of the version directory, so a fresh
 * install always wins over an older cached version without needing a separate
 * "active" pointer file to keep in sync.
 */
export async function findManagedBinary(): Promise<string | null> {
  for (const version of await installedVersions()) {
    const candidate = join(versionDir(version), BINARY_NAME);
    if (await isFile(candidate)) return candidate;
  }
  return null;
}

export async function installedVersions(): Promise<string[]> {
  const root = installRoot();
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirs: { name: string; mtime: number }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    if (!(await isFile(join(dir, BINARY_NAME)))) continue;
    dirs.push({ name: entry.name, mtime: (await stat(dir)).mtimeMs });
  }
  dirs.sort((a, b) => b.mtime - a.mtime);
  return dirs.map((d) => d.name);
}

/**
 * Whether *a* usable audiocpp_cli exists, managed or not.
 *
 * Resolves through the same `findBinary()` order generation uses, so someone
 * who set `AUDREAM_AUDIOCPP_BIN` or ran `brew install audio-cpp` isn't told
 * the runtime is missing and pushed into downloading a second copy. Only a
 * managed install carries a version — an external binary's release tag isn't
 * ours to know, and inferring it from a directory name would be a guess
 * presented as fact.
 */
export async function status(): Promise<InstallStatus> {
  const binary = await findBinary();
  if (binary === null) {
    return { installed: false, version: null, path: null, backend: null, source: null };
  }
  const managed = isManagedPath(binary);
  const cuda = managed ? cudaBackendOnDisk() : null;
  const detected = detectBackend();
  return {
    installed: true,
    version: managed ? basename(join(binary, "..")) : null,
    path: binary,
    // What will actually run, not what the card is: a CPU-only package on a
    // machine with an NVIDIA card runs on the CPU, and saying "cuda" there is
    // the sentence that made the failure confusing.
    backend: detected === "cuda" && cuda === false ? "cpu" : detected,
    source: managed ? "managed" : (envVar(BIN_ENV) ?? "").trim() ? "env" : "path",
    // What the package can do, not what the card can do: the engine page uses
    // this to tell "CPU build installed" apart from "GPU is broken".
    cuda_backend: cuda,
  };
}

/** Whether `path` is one of ours, i.e. sits under the managed install root.
 *  Prefix comparison rather than a re-scan of `installedVersions()`: the
 *  question is only "did we put it there", and both sides come from `join()`
 *  so separators already agree. */
function isManagedPath(path: string): boolean {
  const root = installRoot();
  return path === root || path.startsWith(root + sep);
}

/**
 * Locate audiocpp_cli: explicit env var, then a `soundbox model install
 * audiocpp`-managed install, then PATH.
 *
 * The managed dir is checked before PATH so a user who ran the installer
 * doesn't have a stray system-wide `audiocpp_cli` silently win instead.
 */
export async function findBinary(): Promise<string | null> {
  const override = (envVar(BIN_ENV) ?? "").trim();
  if (override) return (await isFile(override)) ? override : null;

  const managed = await findManagedBinary();
  if (managed) return managed;

  const onPath = await which(BINARY_NAME);
  if (onPath) return onPath;

  // A process this app spawns (e.g. via the Tauri desktop shell, or any
  // other launcher that doesn't source a login shell's rc files) often gets
  // a PATH that omits Homebrew entirely, even though `brew install
  // audio-cpp` — the documented macOS install path (docs/AUDIOCPP.md) — put
  // the binary right where PATH lookup should have found it. Check the
  // well-known Homebrew prefixes directly rather than make every launcher
  // responsible for propagating PATH correctly.
  if (process.platform === "darwin") {
    for (const prefix of ["/opt/homebrew/bin", "/usr/local/bin"]) {
      const candidate = join(prefix, BINARY_NAME);
      if (await isFile(candidate)) return candidate;
    }
  }

  return null;
}

/** `shutil.which` equivalent: PATH lookup honouring PATHEXT on Windows. */
async function which(name: string): Promise<string | null> {
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
      : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = join(dir, name.toLowerCase().endsWith(ext.toLowerCase()) ? name : name + ext);
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

/* ---------------------------------------------------------- asset matching */

function platformTag(): string {
  if (process.platform === "win32") return "windows";
  if (process.platform === "darwin") return "macos";
  return "linux";
}

let _backendCache: string | null = null;

/**
 * Best-effort GPU backend guess, the same signal audiocpp.ts's generate-time
 * `backend()` uses, so "what did we install" and "what will we run with" don't
 * disagree.
 *
 * Deviation from the Python, which asked torch whether CUDA/MPS were
 * available. There is no torch in the Node backend (that was the point of
 * moving to audio.cpp), so this probes the environment directly: Apple silicon
 * always has Metal, and an `nvidia-smi` that runs and exits cleanly is the
 * cheapest reliable CUDA signal. Never fail here — a wrong guess costs speed,
 * an exception costs the install.
 */
export function detectBackend(): string {
  if (_backendCache !== null) return _backendCache;
  let result = "cpu";
  try {
    if (process.platform === "darwin") {
      result = "metal";
    } else {
      const probe = spawnSync("nvidia-smi", ["-L"], {
        timeout: 5_000,
        windowsHide: true,
        stdio: "ignore",
      });
      if (probe.status === 0) result = "cuda";
    }
  } catch {
    result = "cpu";
  }
  _backendCache = result;
  return result;
}

let _driverCudaCache: number | null | undefined;

/**
 * The newest CUDA version the installed NVIDIA driver supports, as
 * major + minor/100 (12.4 → 12.04), or null when it can't be read.
 *
 * Upstream publishes one CUDA build per toolkit (0.9.x: cuda12.4 and
 * cuda13.3), and a build newer than the driver fails to load its backend. The
 * header line is "CUDA Version: 12.4" on older drivers and "CUDA UMD Version:
 * 13.4" on newer ones.
 */
export function driverCudaVersion(): number | null {
  if (_driverCudaCache !== undefined) return _driverCudaCache;
  let result: number | null = null;
  try {
    const probe = spawnSync("nvidia-smi", [], { timeout: 5_000, windowsHide: true, encoding: "utf-8" });
    if (probe.status === 0) result = parseCudaVersion(probe.stdout ?? "");
  } catch {
    result = null;
  }
  _driverCudaCache = result;
  return result;
}

export function parseCudaVersion(nvidiaSmiOutput: string): number | null {
  const m = /CUDA (?:UMD )?Version:\s*(\d+)\.(\d+)/.exec(nvidiaSmiOutput);
  return m ? Number(m[1]) + Number(m[2]) / 100 : null;
}

/** The CUDA toolkit an asset was built against ("cuda12.4" → 12.04), or null
 *  for an asset whose name carries no version (0.6.x's "cuda-balance"). */
function assetCudaVersion(assetName: string): number | null {
  const m = /cuda(\d+)(?:\.(\d+))?/.exec(assetName.toLowerCase());
  return m ? Number(m[1]) + Number(m[2] ?? 0) / 100 : null;
}

/**
 * A tie-break in [0, 1) between CUDA builds that otherwise score the same:
 * the newest one the driver can run, or the oldest when the driver's version
 * is unknown (the most likely to load). A build newer than the driver gets 0.
 */
export function cudaPreference(assetName: string, driverCuda: number | null): number {
  const v = assetCudaVersion(assetName);
  if (v === null) return 0;
  if (driverCuda === null) return 0.5 - v / 1000;
  return v <= driverCuda ? 0.5 + v / 1000 : 0;
}

function archTag(): string {
  const machine = process.arch.toLowerCase();
  if (machine === "x64" || machine === "amd64" || machine === "x86_64") return "x64";
  if (machine === "arm64" || machine === "aarch64") return "arm64";
  return machine;
}

/**
 * Higher is a better match. 0 means "wrong platform, never pick this."
 *
 * Release asset naming isn't standardized across projects, so this matches on
 * substrings rather than a strict pattern.
 */
export function assetScore(
  assetName: string,
  platform: string,
  backend: string,
  arch: string,
): number {
  const name = assetName.toLowerCase();
  if (!matchesPlatform(name, platform)) return 0;
  // The CUDA runtime package is DLLs only — it ships no audiocpp_cli at all,
  // so picking it as the primary asset fails with "contains no audiocpp_cli".
  // It's fetched separately as a companion; see companionAsset().
  if (isRuntimeOnlyAsset(name)) return 0;
  // 0.9.x also publishes packages with no CLI in them: the C API libraries
  // (`-lib-`), server config examples, and a Linux CUDA build made for Colab
  // that ships audiocpp_server alone.
  if (/-lib-|server-config|colab/.test(name)) return 0;
  let score = 1;
  if (backend !== "cpu" && name.includes(backend)) score += 3;
  if (backend === "cpu" && name.includes("cpu")) score += 1;
  if (name.includes(arch)) score += 1;
  // Prefer the vendor's own recommended default among the CPU-profile
  // variants (fast/balance/portable): "balance" is AVX2 and runs on any
  // modern x86-64, where "fast" is built for the packager's CPU and can fault
  // on anything missing its SIMD extensions. Without this the choice comes
  // down to asset ordering, which is not a decision anyone made.
  if (name.includes("balance")) score += 1;
  return score;
}

/** Upstream names its Linux assets after the distribution ("ubuntu-x64")
 *  rather than the OS. */
function matchesPlatform(name: string, platform: string): boolean {
  if (name.includes(platform)) return true;
  if (platform === "windows") return name.includes(".exe") || name.includes("win");
  if (platform === "linux") return name.includes("ubuntu");
  return false;
}

/** A package that carries shared libraries but no executable: audio.cpp's
 *  split-out CUDA runtime, which every CUDA profile package needs alongside
 *  it. 0.6.x called it `cuda-runtime`, 0.9.x calls it `cudart`. */
function isRuntimeOnlyAsset(assetName: string): boolean {
  return /runtime|cudart/.test(assetName.toLowerCase());
}

/**
 * The extra package `primary` needs unpacked beside it, if any.
 *
 * CUDA releases are split in two — one profile package with the binary, plus
 * one large shared runtime package of CUDA DLLs — so installing only the
 * profile package yields a binary that loads but reports "CUDA backend
 * requested but it is not registered in this build". Both halves have to land
 * in the same directory for the backend to register.
 */
export function companionAsset(release: Release, primary: ReleaseAsset): ReleaseAsset | null {
  if (!primary.name.toLowerCase().includes("cuda")) return null;
  const platform = platformTag();
  // The runtime has to match the toolkit the binary was built with: a
  // cuda13.3 binary beside cuda12.4 DLLs fails to load its backend.
  const wanted = assetCudaVersion(primary.name);
  for (const asset of release.assets ?? []) {
    const name = asset.name.toLowerCase();
    if (
      matchesPlatform(name, platform) &&
      name.includes("cuda") &&
      isRuntimeOnlyAsset(name) &&
      (wanted === null || assetCudaVersion(name) === wanted)
    ) {
      return asset;
    }
  }
  return null;
}

/* ----------------------------------------------------------------- network */

async function fetchWithTimeout(url: string, headers: Record<string, string>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const installError = (message: string) => new InstallError(message);

async function getRelease(version: string): Promise<Release> {
  // Validated before it goes anywhere near a URL — see releaseInstall.ts.
  const url = releaseApiUrl(GITHUB_REPO, version, installError);
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "audream" };
  let release: Release;
  try {
    release = await readRelease(url, headers);
  } catch (direct) {
    // The direct call failing is the normal case on a machine that cannot
    // reach api.github.com — try the accelerator we ship before giving up,
    // so the package list (and the accelerated links under it) still loads.
    const viaProxy = acceleratedUrl(url, acceleratorPrefix());
    try {
      release = await readRelease(viaProxy, headers);
      console.log(`audio.cpp release: api.github.com unreachable, read ${version} through ${viaProxy}`);
    } catch (proxied) {
      throw new InstallError(
        `Could not reach GitHub to look up audio.cpp release '${version}' ` +
          `(direct: ${describeFailure(direct)}; through ${acceleratorPrefix()}: ` +
          `${describeFailure(proxied)}). Check your network, or set a working accelerator ` +
          `in 设置 → 模型与引擎, or download a binary manually per docs/AUDIOCPP.md ` +
          `and set AUDREAM_AUDIOCPP_BIN.`,
      );
    }
  }
  checkRelease(GITHUB_REPO, release, installError);
  return release;
}

async function readRelease(url: string, headers: Record<string, string>): Promise<Release> {
  const resp = await fetchWithTimeout(url, headers);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return (await resp.json()) as Release;
}

function describeFailure(exc: unknown): string {
  return exc instanceof Error ? exc.message : String(exc);
}

/**
 * A CUDA build newer than the driver cannot load its backend at all.
 *
 * The engine installs fine and then refuses to start: `audiocpp_cli` prints
 * "CUDA backend requested but it is not registered in this build" and exits 1,
 * so the user sees a generation failure with nothing to act on. Such an asset
 * must never win the pick — a CPU build is slower, but it runs.
 */
export function cudaTooNewForDriver(
  assetName: string,
  resolved: string,
  driverCuda: number | null,
): boolean {
  if (resolved !== "cuda") return false;
  if (!/cuda/i.test(assetName)) return false;
  return cudaPreference(assetName, driverCuda) === 0;
}

function pickAsset(release: Release, backend: string | null): ReleaseAsset {
  const platform = platformTag();
  const arch = archTag();
  const resolved = backend || detectBackend();
  const assets = release.assets ?? [];
  const driverCuda = resolved === "cuda" ? driverCudaVersion() : null;
  const scored = assets
    .map((a) => ({ score: assetScore(a.name, platform, resolved, arch), asset: a }))
    .filter((pair) => pair.score > 0)
    .map((pair) => ({
      ...pair,
      score: cudaTooNewForDriver(pair.asset.name, resolved, driverCuda)
        ? 0
        : pair.score + (resolved === "cuda" ? cudaPreference(pair.asset.name, driverCuda) : 0),
    }))
    .filter((pair) => pair.score > 0);
  if (scored.length === 0) {
    const names = assets.map((a) => a.name).join(", ") || "(no assets published)";
    throw new InstallError(
      `No audio.cpp release asset matches this machine ` +
        `(${platform}/${resolved}/${arch}) in release '${release.tag_name}'. ` +
        `Available assets: ${names}\n\n` +
        `Download one manually from ` +
        `https://github.com/${GITHUB_REPO}/releases and set AUDREAM_AUDIOCPP_BIN ` +
        `instead — see docs/AUDIOCPP.md.`,
    );
  }
  scored.sort((a, b) => b.score - a.score);
  return scored[0]!.asset;
}

function checksumAsset(release: Release): ReleaseAsset | null {
  for (const asset of release.assets ?? []) {
    const name = asset.name.toLowerCase();
    if (
      name === "checksums.txt" ||
      name === "sha256sums.txt" ||
      name === "sha256sums" ||
      name.endsWith(".sha256")
    ) {
      return asset;
    }
  }
  return null;
}

/** Stream one release asset to `dest`, returning its SHA-256.
 *
 *  The direct github.com URL first, then the same URL behind the accelerator:
 *  a machine that cannot reach github.com is the reason this feature exists,
 *  and failing the install after one refused connection would leave the user
 *  pasting links by hand — which is what this is replacing. */
async function download(
  url: string,
  dest: string,
  progress?: InstallProgressFn,
): Promise<string> {
  const attempt = async (target: string) => {
    const { sha256 } = await downloadToFile(target, dest, {
      headers: { "User-Agent": "audream" },
      onProgress: (done, total) => {
        // Reported even when the server never said how big the file is: the
        // job log is throttled to one line per 10% of progress, so a transfer
        // with an unknown total used to log nothing at all — a gigabyte of
        // downloads looked like a stalled install.
        if (!progress) return;
        progress(
          total ? Math.min(0.9, done / total) : 0,
          total
            ? `Downloading audiocpp_cli — ${fmtBytes(done)} / ${fmtBytes(total)}`
            : `Downloading audiocpp_cli — ${fmtBytes(done)}`,
        );
      },
    });
    return sha256;
  };

  try {
    return await attempt(url);
  } catch (direct) {
    const viaProxy = acceleratedUrl(url, acceleratorPrefix());
    if (viaProxy === url) {
      if (direct instanceof DownloadError) throw new InstallError(`Download failed: ${direct.message}`);
      throw direct;
    }
    // A half-written file from the refused attempt must not be resumed as if
    // it came from the proxy.
    await rm(dest, { force: true }).catch(() => {});
    if (progress) progress(0, "Direct download failed — retrying through the accelerator");
    try {
      return await attempt(viaProxy);
    } catch (proxied) {
      throw new InstallError(
        `Download failed: ${describeFailure(direct)} (direct) / ${describeFailure(proxied)} ` +
          `(through ${acceleratorPrefix()}).`,
      );
    }
  }
}

/** The release's checksum manifest, or null when it publishes none. A
 *  manifest that is listed but can't be fetched is an error, not a reason to
 *  skip verification. */
async function fetchManifest(sums: ReleaseAsset | null): Promise<string | null> {
  if (sums === null) return null;
  const url = sums.browser_download_url;
  const read = async (target: string) => {
    const resp = await fetchWithTimeout(target, { "User-Agent": "audream" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.text();
  };
  try {
    return await read(url);
  } catch (direct) {
    // Same reason as the archive download: no checksum means no install, and
    // no install over a GitHub that cannot be reached is what this fixes.
    const viaProxy = acceleratedUrl(url, acceleratorPrefix());
    if (viaProxy === url) {
      throw new InstallError(
        `Could not fetch ${sums.name} to verify the download (${describeFailure(direct)}). Try again.`,
      );
    }
    try {
      return await read(viaProxy);
    } catch (proxied) {
      throw new InstallError(
        `Could not fetch ${sums.name} to verify the download ` +
          `(${describeFailure(direct)} direct / ${describeFailure(proxied)} through ` +
          `${acceleratorPrefix()}). Try again.`,
      );
    }
  }
}

/**
 * Unpack a release archive. The tar/zip rules (and the Windows System32 pin)
 * live in `archive.ts`, which the plugin page uses for the same job; a failure
 * comes back here as the install error this path has always reported.
 */
async function extract(archive: string, dest: string): Promise<void> {
  // Some releases publish the bare binary with no archive at all.
  if (!/\.(zip|tar|tar\.gz|tgz)$/i.test(basename(archive))) {
    await mkdir(dest, { recursive: true });
    await copyFile(archive, join(dest, basename(archive)));
    return;
  }
  try {
    await extractArchive(archive, dest);
  } catch (exc) {
    throw new InstallError(exc instanceof Error ? exc.message : String(exc));
  }
}

async function findExtractedBinary(root: string): Promise<string | null> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      const nested = await findExtractedBinary(path);
      if (nested) return nested;
    } else if (entry.name === BINARY_NAME) {
      return path;
    }
  }
  return null;
}

/* --------------------------------------------------------------------- API */

/**
 * Download, verify, and install audiocpp_cli. Returns the binary path.
 *
 * Idempotent-ish: re-running with the same version re-downloads (releases are
 * immutable, so this is only wasted bandwidth, never wrong state), and the
 * result always lands at the same `<version>/audiocpp_cli[.exe]` path.
 */
export async function install(
  version: string = DEFAULT_VERSION,
  backend: string | null = null,
  progress?: InstallProgressFn,
): Promise<string> {
  const release = await getRelease(version);
  // checkRelease() has already vetted this as a directory name.
  const resolvedVersion = release.tag_name!;
  const asset = pickAsset(release, backend);

  const destDir = versionDir(resolvedVersion);
  // The first thing this does is download, so the first line has to say so:
  // "Installing …" at 0% for the minutes a slow link takes reads as a hang,
  // and was reported as one.
  progress?.(0.0, `Downloading audio.cpp ${resolvedVersion} (${asset.name})`);

  // A CUDA profile package is useless without the shared runtime DLLs, so the
  // two are fetched and unpacked as one unit — a half-installed CUDA build
  // fails at generate time with a message about the *backend*, giving no hint
  // that a second download was ever involved.
  const companion = companionAsset(release, asset);
  const sums = checksumAsset(release);

  const tmp = await mkdtemp(join(tmpdir(), "audream-audiocpp-install-"));
  try {
    const checksumText = await fetchManifest(sums);

    // The runtime package dwarfs the profile package (hundreds of MB vs tens),
    // so it takes the bulk of the progress bar rather than an equal share.
    const parts: { asset: ReleaseAsset; from: number; to: number }[] = companion
      ? [
          { asset, from: 0.0, to: 0.25 },
          { asset: companion, from: 0.25, to: 0.9 },
        ]
      : [{ asset, from: 0.0, to: 0.9 }];

    for (const part of parts) {
      const archive = join(tmp, part.asset.name);
      const sha256 = await download(part.asset.browser_download_url, archive, (f, m) =>
        progress?.(part.from + f * (part.to - part.from), m),
      );
      // Before extraction: nothing unverified gets unpacked into the install
      // directory, let alone run.
      verifyAsset(GITHUB_REPO, part.asset, sha256, checksumText, installError);
      progress?.(part.to, `Extracting ${part.asset.name}`);
      // Both unpack into the same directory: the CUDA DLLs have to sit beside
      // the executable that loads them.
      await extract(archive, destDir);
      // Reclaim as we go — profile plus runtime is well over a gigabyte of
      // archives, and keeping both until the end doubles the peak disk use.
      await rm(archive, { force: true }).catch(() => {});
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }

  let binary = await findExtractedBinary(destDir);
  if (binary === null) {
    throw new InstallError(
      `Downloaded ${asset.name} but it contains no ${BINARY_NAME}. The ` +
        `release layout may have changed — check ` +
        `https://github.com/${GITHUB_REPO}/releases/tag/${resolvedVersion}.`,
    );
  }
  const target = join(destDir, BINARY_NAME);
  if (binary !== target) {
    // Normalize to a predictable path regardless of the archive's internal
    // folder structure, so findManagedBinary() doesn't need to search on every
    // lookup.
    await rename(binary, target);
    binary = target;
  }

  if (process.platform !== "win32") {
    const mode = (await stat(binary)).mode;
    await chmod(binary, mode | 0o111);
  }

  // Prove it runs before anything older is deleted: a package that unpacks but
  // cannot start must not take the working engine with it.
  let reported: string;
  try {
    reported = verifyBinary(binary);
  } catch (exc) {
    await rm(destDir, { recursive: true, force: true }).catch(() => {});
    throw exc;
  }
  progress?.(0.97, `Verified ${reported || resolvedVersion}`);
  const removed = await pruneOtherVersions(resolvedVersion);

  progress?.(1.0, `Installed audio.cpp ${resolvedVersion}`);
  void removed;
  return binary;
}

/** True if `path` exists and is executable by this process. */
export async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The release tag GitHub currently calls "latest".
 *
 * Same call `describeRelease()` makes, split out because the update check only
 * needs the tag — asking for the whole asset list to answer "is there anything
 * newer?" is a second round trip to a host that may be blocked.
 */
export async function latestVersion(): Promise<string> {
  const release = await getRelease(DEFAULT_VERSION);
  return release.tag_name!;
}

/**
 * Compare two release tags numerically: `v0.9.10` is newer than `v0.9.9`,
 * which plain string ordering gets backwards. Returns 1 when `a` is newer,
 * -1 when `b` is, 0 when they are the same release.
 */
export function compareVersions(a: string, b: string): number {
  const parts = (value: string): number[] =>
    value
      .replace(/^v/i, "")
      .split(/[.+\-_]/)
      .map((piece) => Number.parseInt(piece, 10))
      .filter((n) => Number.isFinite(n));
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export interface EngineUpdateStatus {
  /** The managed version in force, or null when the binary came from PATH or
   *  `AUDREAM_AUDIOCPP_BIN` (its tag is not ours to claim). */
  installed: string | null;
  /** Newest published tag, or null when GitHub could not be asked. */
  latest: string | null;
  /** True only when `latest` is known and newer than what is running. */
  update_available: boolean;
  /** Why the check could not answer, when `latest` is null. */
  error: string | null;
}

/**
 * "Is there a newer audio.cpp than the one I am running?"
 *
 * Read-only: nothing is downloaded until the caller asks for an install, and a
 * machine already on the newest tag gets `update_available: false` instead of
 * a second copy of the same version. When GitHub cannot be reached the answer
 * is `error`, not a guess — the UI offers "reinstall the newest release" as an
 * explicit choice rather than pretending it knows.
 */
export async function updateStatus(): Promise<EngineUpdateStatus> {
  const current = await status();
  const installed = current.source === "managed" ? current.version : null;
  try {
    const latest = await latestVersion();
    return {
      installed,
      latest,
      update_available: installed !== null && compareVersions(latest, installed) > 0,
      error: null,
    };
  } catch (exc) {
    return { installed, latest: null, update_available: false, error: describeFailure(exc) };
  }
}

/** Run the freshly installed CLI once: a release that unpacks but cannot
 *  start its own binary must not replace a working engine. `--version` is the
 *  cheapest honest check — it loads the executable and its DLLs and prints the
 *  tag, which is also what the panel shows after an update. */
function verifyBinary(binary: string): string {
  const probe = spawnSync(binary, ["--version"], {
    timeout: 60_000,
    windowsHide: true,
    encoding: "utf-8",
  });
  const output = `${probe.stdout ?? ""}${probe.stderr ?? ""}`.trim();
  if (probe.status !== 0) {
    const tail = output.split(/\r?\n/).slice(-4).join(" ");
    throw new InstallError(
      `The downloaded engine does not start (exit ${probe.status ?? "?"}).` +
        (tail ? ` It said: ${tail}` : "") +
        " The previous version was left in place.",
    );
  }
  const first = output.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  return first.trim();
}

/**
 * Delete every managed version except `keep` — the one just verified.
 *
 * Called only after the new binary has run and printed its version, so a
 * failed update leaves the old engine where it was. A version that
 * `AUDREAM_AUDIOCPP_BIN` points at is never removed: that variable is an
 * explicit choice, and deleting the folder under it would be a silent way to
 * break the engine the user configured.
 */
export async function pruneOtherVersions(keep: string): Promise<string[]> {
  const pinned = (envVar(BIN_ENV) ?? "").trim();
  const pinnedDir = pinned ? pinned.replace(/\\/g, "/").toLowerCase() : "";
  const removed: string[] = [];
  for (const version of await installedVersions()) {
    if (version === keep) continue;
    if (pinnedDir !== "" && pinnedDir.includes(`/audiocpp/${version.toLowerCase()}/`)) continue;
    try {
      await rm(versionDir(version), { recursive: true, force: true });
      removed.push(version);
    } catch {
      // Held open by a running generation: leaving it is harmless, the next
      // install prunes it.
    }
  }
  if (removed.length > 0) {
    console.log(`audio.cpp: removed older managed versions ${removed.join(", ")} (keeping ${keep})`);
  }
  return removed;
}


/* --------------------------------------------- installing from pasted links */

export interface ReleaseAssetInfo {
  name: string;
  url: string;
  size: number | null;
  /** One of the packages this machine would install, so the UI can put the
   *  link the user actually needs first instead of the whole asset list. */
  recommended: boolean;
}

export interface ReleaseInfo {
  tag: string;
  page: string;
  assets: ReleaseAssetInfo[];
}

/**
 * What the newest (or a named) release publishes, scored for this machine.
 *
 * Needs api.github.com. Where that is unreachable — which is exactly when
 * someone reaches for an accelerator — this refuses with the reason, and the
 * app falls back to the pasted-link path below.
 */
export async function describeRelease(
  version: string = DEFAULT_VERSION,
  backend: string | null = null,
): Promise<ReleaseInfo> {
  const release = await getRelease(version);
  const tag = release.tag_name!;
  const platform = platformTag();
  const arch = archTag();
  const resolved = backend || detectBackend();
  const driverCuda = resolved === "cuda" ? driverCudaVersion() : null;
  const ranked = (release.assets ?? [])
    .map((asset) => {
      let score = assetScore(asset.name, platform, resolved, arch);
      if (score > 0 && resolved === "cuda") {
        score = cudaTooNewForDriver(asset.name, resolved, driverCuda)
          ? 0
          : score + cudaPreference(asset.name, driverCuda);
      }
      return { asset, score };
    })
    .filter((pair) => pair.score > 0)
    .sort((a, b) => b.score - a.score);
  const primary: ReleaseAsset | null = ranked.length > 0 ? ranked[0]!.asset : null;
  const companion = primary === null ? null : companionAsset(release, primary);
  const wanted = new Set([primary?.name, companion?.name].filter((n): n is string => Boolean(n)));
  return {
    tag,
    page: `${RELEASES_PAGE}/tag/${tag}`,
    assets: (release.assets ?? []).map((asset) => ({
      name: asset.name,
      url: asset.browser_download_url,
      size: asset.size ?? null,
      recommended: wanted.has(asset.name),
    })),
  };
}

export interface ParsedReleaseAsset {
  url: string;
  tag: string;
  asset: string;
}

const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$/;

/**
 * The `releases/download/<tag>/<asset>` path inside `raw`, if this link names a
 * published asset of `repo`.
 *
 * A link is matched by finding the github.com URL inside it: an accelerator
 * wraps the original URL (`gh-proxy.com/https://github.com/…`), so the
 * github.com part sits in the middle. The embedded URL is parsed — not
 * substring-matched — so `https://gh-proxy.com/https://evil.tld/…` is refused
 * even though it contains the repo path further along: whatever host actually
 * serves the bytes, the path we are asking for has to be this repo's own
 * release asset.
 */
export function parseReleaseAssetUrl(
  raw: string,
  repo: string = GITHUB_REPO,
): ParsedReleaseAsset | null {
  const url = raw.trim();
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // Malformed percent-encoding: keep the raw text and let the checks below
    // decide, rather than throwing at a user who pasted something odd.
  }
  const at = decoded.toLowerCase().indexOf("https://github.com/");
  if (at < 0) return null;
  let target: URL;
  try {
    target = new URL(decoded.slice(at));
  } catch {
    return null;
  }
  if (target.protocol !== "https:" || target.host.toLowerCase() !== "github.com") return null;
  if (target.username !== "" || target.password !== "") return null;
  const marker = `/${repo.toLowerCase()}/releases/download/`;
  if (!target.pathname.toLowerCase().startsWith(marker)) return null;
  const rest = target.pathname.slice(marker.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const tag = rest.slice(0, slash);
  const asset = rest.slice(slash + 1);
  if (!isSafeReleaseTag(tag) || tag === "latest") return null;
  if (!ASSET_NAME.test(asset)) return null;
  return { url, tag, asset };
}

/**
 * The hosts a pasted engine link may download from: github.com itself, the
 * accelerator configured in Settings → 模型与引擎 (gh-proxy by default), and
 * anything named in `AUDREAM_ENGINE_HOSTS` for a hand-rolled mirror.
 *
 * Without this list the path check below only proves the *URL* mentions this
 * repo's release; the bytes could come from any host, and an .exe from
 * anywhere the user was talked into pasting is still code execution. The
 * accelerator is a deliberate choice already stored in settings, so it is the
 * one third party this trusts — the env var is how a different mirror is
 * added.
 */
export const ENGINE_HOSTS_ENV = "AUDREAM_ENGINE_HOSTS";

export function allowedEngineHosts(): Set<string> {
  const hosts = new Set(["github.com"]);
  try {
    hosts.add(new URL(acceleratorPrefix()).host.toLowerCase());
  } catch {
    // A malformed prefix isn't a host to trust; the default above still applies.
  }
  for (const raw of (envVar(ENGINE_HOSTS_ENV) ?? "").split(",")) {
    const host = raw.trim().toLowerCase();
    if (host) hosts.add(host);
  }
  return hosts;
}

/**
 * Install from links the user pasted: their accelerator in front of the
 * github.com release assets.
 *
 * This exists because a network that cannot reach github.com cannot read a
 * release either, so the normal installer has nothing to resolve assets
 * against. What holds: the link has to download from github.com, the
 * configured accelerator, or `AUDREAM_ENGINE_HOSTS`, and the embedded
 * github.com URL has to be this repo's own `releases/download/<tag>/<asset>`
 * path; all links have to be the same tag; and when GitHub *is* reachable the
 * downloads are verified against the release's own digests exactly like a
 * direct install. When it is not, the SHA-256 of each file is logged for
 * comparison with the release's checksums.txt.
 */
export async function installFromUrls(
  urls: string[],
  progress?: InstallProgressFn,
): Promise<string> {
  const hosts = allowedEngineHosts();
  const parsed: ParsedReleaseAsset[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    const url = raw.trim();
    if (!url) continue;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new InstallError(`"${url}" is not a complete link — it has to start with https://.`);
    }
    if (parsedUrl.protocol !== "https:") {
      throw new InstallError(`"${url}" is not https — only https links are accepted.`);
    }
    if (!hosts.has(parsedUrl.host.toLowerCase())) {
      throw new InstallError(
        `"${url}" downloads from ${parsedUrl.host}. A pasted engine link has to come from ` +
          `github.com, the accelerator set in Settings → 模型与引擎, or a host listed in ` +
          `${ENGINE_HOSTS_ENV}.`,
      );
    }
    const hit = parseReleaseAssetUrl(url);
    if (hit === null) {
      throw new InstallError(
        `That link does not contain a ${GITHUB_REPO} release path. It has to look like ` +
          `https://github.com/${GITHUB_REPO}/releases/download/<tag>/<file>, with your ` +
          `accelerator in front of it.`,
      );
    }
    const key = `${hit.tag}/${hit.asset}`;
    if (seen.has(key)) continue;
    seen.add(key);
    parsed.push(hit);
  }
  if (parsed.length === 0) throw new InstallError("Paste at least one link.");

  const tag = parsed[0]!.tag;
  const stray = parsed.find((part) => part.tag !== tag);
  if (stray) {
    throw new InstallError(
      `These links are for different releases (${tag} and ${stray.tag}) — paste the ` +
        `packages of a single version, the binary and its CUDA runtime together.`,
    );
  }

  const destDir = versionDir(tag);
  // GitHub's own hashes, when it is reachable. When it is not — the case this
  // path was built for — there is nothing to compare against, so the hashes
  // go to the log instead of being silently dropped.
  let release: Release | null = null;
  try {
    release = await getRelease(tag);
  } catch {
    release = null;
  }
  let checksumText: string | null = null;
  if (release !== null) {
    try {
      checksumText = await fetchManifest(checksumAsset(release));
    } catch {
      checksumText = null;
    }
  }

  const tmp = await mkdtemp(join(tmpdir(), "audream-audiocpp-mirror-"));
  try {
    for (const [index, part] of parsed.entries()) {
      const from = (index / parsed.length) * 0.9;
      const to = ((index + 1) / parsed.length) * 0.9;
      const archive = join(tmp, part.asset);
      progress?.(from, `Downloading ${part.asset}`);
      const sha256 = await download(part.url, archive, (fraction, message) =>
        progress?.(from + fraction * (to - from), message),
      );
      const published = release?.assets?.find((asset) => asset.name === part.asset) ?? null;
      if (published !== null) {
        verifyAsset(GITHUB_REPO, published, sha256, checksumText, installError);
      } else if (release !== null) {
        throw new InstallError(
          `Release ${tag} publishes no asset named ${part.asset}. Check the link — the ` +
            `file name has to match the one on the release page.`,
        );
      } else {
        console.warn(
          `installing ${part.asset} from a pasted link without verification ` +
            `(GitHub unreachable); sha256=${sha256}`,
        );
      }
      progress?.(to, `Extracting ${part.asset}`);
      // Both halves of a CUDA release unpack into the same directory: the
      // shared DLLs have to sit beside the executable that loads them.
      await extract(archive, destDir);
      await rm(archive, { force: true }).catch(() => {});
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }

  let binary = await findExtractedBinary(destDir);
  if (binary === null) {
    throw new InstallError(
      `The downloaded package contains no ${BINARY_NAME}. Make sure the link points at the ` +
        `release asset for this platform, not at the release page or a source archive.`,
    );
  }
  const target = join(destDir, BINARY_NAME);
  if (binary !== target) {
    await rename(binary, target);
    binary = target;
  }
  if (process.platform !== "win32") {
    const mode = (await stat(binary)).mode;
    await chmod(binary, mode | 0o111);
  }

  // Same rule as the GitHub path: the pasted package has to start before the
  // older version is deleted.
  let reported: string;
  try {
    reported = verifyBinary(binary);
  } catch (exc) {
    await rm(destDir, { recursive: true, force: true }).catch(() => {});
    throw exc;
  }
  progress?.(0.97, `Verified ${reported || tag}`);
  await pruneOtherVersions(tag);

  progress?.(1.0, `Installed audio.cpp ${tag}`);
  return binary;
}
