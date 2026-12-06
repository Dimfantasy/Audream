/**
 * Downloading and applying an update 鈥?the half of the updater that is not
 * "is there a newer version?".
 *
 * Three jobs, all of them about the *installer* rather than the app:
 *
 *   - **Fetch it.** One file, from the first mirror that answers. The download
 *     is the same `downloadToFile` engine model weights use (resume, retries,
 *     checksum, disk guard), with `preferRange` on for proxied links 鈥?a
 *     ranged request measured several times faster through the GitHub
 *     accelerators. A pause keeps the `.part`, so resuming continues instead
 *     of starting over.
 *   - **Verify it.** The manifest's sha256 is the only thing standing between a
 *     user and a third-party mirror, so a missing checksum fails the download
 *     rather than installing with a shrug.
 *   - **Apply it.** An installer cannot replace the files of the app that is
 *     running, and this server cannot survive its own replacement either, so
 *     the actual work is handed to a detached PowerShell that waits for the
 *     app to exit, removes the old program files, runs the new installer
 *     silently, and starts the new version. The same mechanism rolls back.
 *
 * Everything here is Windows-only by nature; on any other platform the
 * installer reports itself unavailable and the page keeps the plain download
 * link.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { Config } from "./config.js";
import { downloadToFile, TransferRate, fmtBytes } from "./download.js";
import { getLogger } from "./logging.js";
import { installCandidates, type UpdateAsset, type UpdateChecker } from "./updateCheck.js";

const _logger = getLogger("audream.update");
const log = { info: (m: string) => _logger.info(m), warn: (m: string) => _logger.warning(m) };

const VERSION_RE = /^\d+(\.\d+){1,3}$/;

export type InstallerPhase =
  | "idle"
  | "downloading"
  | "paused"
  | "verifying"
  | "ready"
  | "installing"
  | "failed";

export interface InstallerState {
  phase: InstallerPhase;
  /** The version being downloaded or ready to install. */
  version: string | null;
  /** Where the installer landed, once it has. */
  file: string | null;
  label: string | null;
  done: number;
  total: number;
  bytesPerSecond: number;
  error: string | null;
  /** Whether this build can install at all (a Windows install, not a dev run). */
  supported: boolean;
}

export interface InstalledVersion {
  /** The folder name under `data/versions/`, which is what a rollback takes. */
  stamp: string;
  version: string | null;
  created_at: string | null;
  bytes: number;
}

export class UpdateInstaller {
  private phase: InstallerPhase = "idle";
  private version: string | null = null;
  private file: string | null = null;
  private label: string | null = null;
  private error: string | null = null;
  private done = 0;
  private total = 0;
  private readonly rate = new TransferRate();
  private controller: AbortController | null = null;
  private paused = false;
  private running: Promise<InstallerState> | null = null;

  constructor(
    private readonly config: Config,
    private readonly updates: UpdateChecker,
  ) {}

  /** `<install>\data` 鈫?`<install>`, but only when that really is an install. */
  private installRoot(): string | null {
    const candidates = [dirname(this.config.paths.base), dirname(process.execPath)];
    for (const dir of candidates) {
      if (existsSync(join(dir, "uninstall.exe")) && existsSync(join(dir, "Audream.exe"))) return dir;
    }
    return null;
  }

  private get updatesDir(): string {
    return join(this.config.paths.base, "updates");
  }

  private get versionsDir(): string {
    return join(this.config.paths.base, "versions");
  }

  supported(): boolean {
    return process.platform === "win32" && this.installRoot() !== null;
  }

  /** The folder the app is installed in, for the migration note the page
   *  copies for an agent. Null when this is not an install. */
  installDirectory(): string | null {
    return this.installRoot();
  }

  state(): InstallerState {
    return {
      phase: this.phase,
      version: this.version,
      file: this.file,
      label: this.label,
      done: this.done,
      total: this.total,
      bytesPerSecond: Math.round(this.rate.bytesPerSecond() ?? 0),
      error: this.error,
      supported: this.supported(),
    };
  }

  /** The first asset with a checksum 鈥?a mirror's bytes are only as good as the
   *  hash that came with them, so an asset without one is not offered. */
  private asset(): UpdateAsset | null {
    const status = this.updates.status();
    if (!status.available || !status.latest) return null;
    return status.downloads.find((asset) => asset.sha256) ?? null;
  }

  /** Begin (or resume) the download. Safe to call twice: the second call is
   *  the running one. */
  start(): Promise<InstallerState> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  pause(): InstallerState {
    if (this.phase !== "downloading") return this.state();
    this.paused = true;
    this.controller?.abort();
    return this.state();
  }

  private async run(): Promise<InstallerState> {
    if (!this.supported()) {
      this.phase = "failed";
      this.error = "This build cannot install an update itself. Download it from the release page.";
      return this.state();
    }
    const asset = this.asset();
    const version = this.updates.status().latest;
    if (!asset || !version || !VERSION_RE.test(version)) {
      this.phase = "failed";
      this.error = "No installer is published for this version yet.";
      return this.state();
    }

    const dir = join(this.updatesDir, version);
    const name = basename(new URL(asset.url).pathname) || `Audream_${version}_x64-setup.exe`;
    const dest = join(dir, name);
    this.phase = "downloading";
    this.version = version;
    this.label = asset.label;
    this.error = null;
    this.paused = false;
    this.total = asset.size ?? 0;
    this.file = dest;

    // A previous run's file is only reused when it still matches the hash.
    const sha = asset.sha256;
    if (existsSync(dest) && sha) {
      const ok = await sha256Of(dest).then((h) => h === sha).catch(() => false);
      if (ok) {
        this.done = this.total = (await stat(dest)).size;
        this.phase = "ready";
        log.info(`update ${version}: installer already downloaded`);
        return this.state();
      }
      await rm(dest, { force: true }).catch(() => {});
    }

    await mkdir(dir, { recursive: true });
    const accelerator = (this.config.settings as { accelerator_prefix?: string }).accelerator_prefix ?? "";
    const failures: string[] = [];
    for (const target of installCandidates(asset.url, accelerator)) {
      this.controller = new AbortController();
      try {
        this.phase = "downloading";
        this.done = 0;
        await downloadToFile(target, dest, {
          expectedBytes: asset.size ?? undefined,
          expectedSha256: asset.sha256,
          signal: this.controller.signal,
          // A pause keeps the bytes: resuming is what makes a 41 MB download
          // over a slow mirror bearable.
          keepPartialOnAbort: () => this.paused,
          // Ranged requests are several times faster through the GitHub
          // accelerators; the direct URL keeps the plain request.
          preferRange: target !== asset.url,
          onProgress: (done, total) => {
            this.done = done;
            if (total) this.total = total;
            this.rate.add(done);
          },
        });
        this.phase = "ready";
        this.error = null;
        this.done = this.total = (await stat(dest)).size;
        log.info(`update ${version}: downloaded ${fmtBytes(this.done)} to ${dest}`);
        return this.state();
      } catch (exc) {
        const aborted = this.controller.signal.aborted;
        if (aborted && this.paused) {
          this.phase = "paused";
          return this.state();
        }
        failures.push(`${new URL(target).host}: ${exc instanceof Error ? exc.message : String(exc)}`);
        log.info(`update download failed via ${new URL(target).host}: ${exc}`);
      } finally {
        this.controller = null;
      }
    }
    this.phase = "failed";
    this.error = failures[0] ?? "No download source answered.";
    return this.state();
  }

  /**
   * Hand the install to a detached script and return immediately.
   *
   * The script waits for this app to exit, removes the old program files (the
   * uninstaller is what keeps a half-updated `app\` from surviving), runs the
   * new installer silently, and starts the new version. It has to be detached:
   * the process that owns the file it is replacing cannot outlive it.
   */
  async install(): Promise<{ started: boolean; script: string | null }> {
    const root = this.installRoot();
    if (!root || !this.file || !existsSync(this.file)) return { started: false, script: null };
    this.phase = "installing";
    const script = join(this.updatesDir, "apply-update.ps1");
    const task = `AudreamUpdate-${Date.now()}`;
    await mkdir(dirname(script), { recursive: true });
    await writeFile(
      script,
      detachScript({
        root,
        setup: this.file,
        // Reopening the app is the last step: an update that leaves the user
        // staring at a closed window is a crash to them.
        relaunch: join(root, "Audream.exe"),
        versions: this.versionsDir,
        task,
      }),
      "utf8",
    );
    if (!runViaScheduler(script, task)) {
      this.phase = "ready";
      return { started: false, script };
    }
    log.info(`update ${this.version}: applying ${this.file}`);
    return { started: true, script };
  }

  /** `data/versions/*`, newest first. Written by the installer's pre-install
   *  hook (a full copy of the previous `app\`). */
  async versions(): Promise<InstalledVersion[]> {
    if (!existsSync(this.versionsDir)) return [];
    const entries = await readdir(this.versionsDir, { withFileTypes: true });
    const out: InstalledVersion[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = join(this.versionsDir, entry.name);
      const app = join(dir, "app");
      if (!existsSync(app)) continue;
      const info = await readVersion(join(app, "server", "package.json"));
      out.push({
        stamp: entry.name,
        version: info.version,
        created_at: info.created_at ?? (await stat(dir)).mtime.toISOString(),
        bytes: await dirSize(dir),
      });
    }
    out.sort((a, b) => b.stamp.localeCompare(a.stamp));
    return out;
  }

  /** Put a backed-up `app\` back and restart. The same detach trick: the
   *  running program cannot overwrite itself. */
  async rollback(stamp: string): Promise<{ started: boolean; script: string | null }> {
    const root = this.installRoot();
    if (!root) return { started: false, script: null };
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(stamp)) return { started: false, script: null };
    const from = join(this.versionsDir, stamp, "app");
    if (!existsSync(from)) return { started: false, script: null };
    const script = join(this.updatesDir, "rollback.ps1");
    const task = `AudreamRollback-${Date.now()}`;
    await mkdir(dirname(script), { recursive: true });
    await writeFile(
      script,
      rollbackScript({ root, from, relaunch: join(root, "Audream.exe"), task }),
      "utf8",
    );
    if (!runViaScheduler(script, task)) return { started: false, script };
    log.info(`rollback: restoring ${from}`);
    return { started: true, script };
  }

  /** Drop everything downloaded for versions other than `keep`, and old logs. */
  async clean(keep: string | null): Promise<void> {
    if (!existsSync(this.updatesDir)) return;
    for (const entry of await readdir(this.updatesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (keep && entry.name === keep) continue;
      await rm(join(this.updatesDir, entry.name), { recursive: true, force: true }).catch(() => {});
    }
  }
}

/* ------------------------------------------------------------------ helpers */

async function sha256Of(path: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  const { createReadStream } = await import("node:fs");
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve())
      .on("error", reject);
  });
  return hash.digest("hex");
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += await dirSize(path);
    else total += (await stat(path).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

async function readVersion(packageJson: string): Promise<{ version: string | null; created_at: string | null }> {
  try {
    const body = JSON.parse(await readFile(packageJson, "utf8")) as { version?: unknown };
    const version = typeof body.version === "string" && VERSION_RE.test(body.version) ? body.version : null;
    const statOf = await stat(packageJson).catch(() => null);
    const created = statOf ? new Date(statOf.mtimeMs - 60_000).toISOString() : null;
    return { version, created_at: created };
  } catch {
    return { version: null, created_at: null };
  }
}

/** Single-quoted PowerShell literal. Paths come from the install, but a quote
 *  in one would end the literal and turn the rest into code. */
function ps(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * The script that finishes an update once the app has closed.
 *
 * `setup` is normally the NSIS installer. It can also be the `.zip` the release
 * publishes instead — the asset people download without a browser warning — in
 * which case the first thing the script does is unpack it and point `$setup` at
 * the installer inside. That runs *before* the old files are touched: a zip that
 * cannot be read must leave a working install behind, not none.
 */
export function detachScript(opts: {
  root: string;
  setup: string;
  relaunch: string;
  versions: string;
  task: string;
}): string {
  const { root, setup, relaunch, versions, task } = opts;
  return [
    "# Written by Audream to finish an update after the app has closed.",
    "$ErrorActionPreference = 'SilentlyContinue'",
    "Start-Sleep -Seconds 2",
    `$setup = ${ps(setup)}`,
    // A zip asset is unpacked here, before anything is removed. Two attempts:
    // a virus scanner holding the file open for a second is the usual failure.
    `if ($setup -like '*.zip') {`,
    `  $unpacked = Join-Path (Split-Path -Parent $setup) 'unpacked'`,
    `  Remove-Item -LiteralPath $unpacked -Recurse -Force -ErrorAction SilentlyContinue`,
    `  $ok = $false`,
    `  foreach ($attempt in 1, 2) {`,
    `    try { Expand-Archive -LiteralPath $setup -DestinationPath $unpacked -Force -ErrorAction Stop; $ok = $true; break } catch { Start-Sleep -Seconds 2 }`,
    `  }`,
    `  $inner = if ($ok) { Get-ChildItem -LiteralPath $unpacked -Filter '*.exe' -Recurse | Select-Object -First 1 }`,
    `  $setup = if ($inner) { $inner.FullName } else { $null }`,
    `  if (-not $setup) {`,
    // Nothing was removed yet, so the app that is there still runs. Say so by
    // starting it again rather than leaving a closed window behind.
    `    if (Test-Path ${ps(relaunch)}) { Start-Process -FilePath ${ps(relaunch)} }`,
    `    schtasks.exe /Delete /TN ${ps(task)} /F | Out-Null`,
    `    Remove-Item -LiteralPath $PSCommandPath -Force`,
    `    exit 1`,
    `  }`,
    `}`,
    // Only our own processes: a machine may be running other Node apps.
    `Get-Process | Where-Object { $_.Path -like ${ps(`${root}\\*`)} } | Stop-Process -Force`,
    "Start-Sleep -Seconds 2",
    // Keep the old program folder before the uninstaller removes it: this is
    // what Settings → Updates lists as a previous version. (The installer's
    // own hook does the same for a user who runs setup.exe by hand; by this
    // point `app\` is gone, so the hook finds nothing and skips.)
    `$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'`,
    `$dest = Join-Path ${ps(versions)} $stamp`,
    `if (Test-Path ${ps(join(root, "app"))}) { New-Item -ItemType Directory -Force -Path $dest | Out-Null; robocopy ${ps(join(root, "app"))} (Join-Path $dest 'app') /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null }`,
    // The shell (`Audream.exe`) is replaced by the installer too, so a restore
    // that only put `app\` back would leave a new launcher in front of an old
    // program. Keep the exe with the copy.
    `Copy-Item ${ps(join(root, "Audream.exe"))} (Join-Path $dest 'Audream.exe') -Force`,
    `Get-ChildItem ${ps(versions)} -Directory | Sort-Object Name -Descending | Select-Object -Skip 2 | Remove-Item -Recurse -Force`,
    // The uninstaller is an NSIS stub: it copies itself to %TEMP% and returns,
    // so `-Wait` does not wait for the removal. Watch `app\` go instead, or the
    // installer below runs while the old files are still being deleted and
    // quietly does nothing.
    `if (Test-Path ${ps(join(root, "uninstall.exe"))}) {`,
    `  Start-Process -FilePath ${ps(join(root, "uninstall.exe"))} -ArgumentList '/S' | Out-Null`,
    `  for ($i = 0; $i -lt 90; $i++) { if (-not (Test-Path ${ps(join(root, "app"))})) { break }; Start-Sleep -Seconds 1 }`,
    `}`,
    "Start-Sleep -Seconds 1",
    // `/D=` must be last and unquoted; it is the NSIS install-directory switch.
    `Start-Process -FilePath $setup -ArgumentList '/S', ${ps(`/D=${root}`)} -Wait`,
    `for ($i = 0; $i -lt 90; $i++) { if (Test-Path ${ps(relaunch)}) { break }; Start-Sleep -Seconds 1 }`,
    "Start-Sleep -Seconds 2",
    `if (Test-Path ${ps(relaunch)}) { Start-Process -FilePath ${ps(relaunch)} }`,
    `schtasks.exe /Delete /TN ${ps(task)} /F | Out-Null`,
    "Remove-Item -LiteralPath $PSCommandPath -Force",
    "",
  ].join("\r\n");
}

function rollbackScript(opts: { root: string; from: string; relaunch: string; task: string }): string {
  const { root, from, relaunch, task } = opts;
  const target = join(root, "app");
  return [
    "# Written by Audream to restore the previous version after the app has closed.",
    "$ErrorActionPreference = 'SilentlyContinue'",
    "Start-Sleep -Seconds 2",
    `Get-Process | Where-Object { $_.Path -like ${ps(`${root}\\*`)} } | Stop-Process -Force`,
    "Start-Sleep -Seconds 2",
    `robocopy ${ps(from)} ${ps(target)} /MIR /NFL /NDL /NJH /NJS /NP | Out-Null`,
    `if (Test-Path ${ps(join(from, "..", "Audream.exe"))}) { Copy-Item ${ps(join(from, "..", "Audream.exe"))} ${ps(join(root, "Audream.exe"))} -Force }`,
    "Start-Sleep -Seconds 1",
    `if (Test-Path ${ps(relaunch)}) { Start-Process -FilePath ${ps(relaunch)} }`,
    `schtasks.exe /Delete /TN ${ps(task)} /F | Out-Null`,
    "Remove-Item -LiteralPath $PSCommandPath -Force",
    "",
  ].join("\r\n");
}

/** Run a helper script through Task Scheduler.
 *
 *  A child process cannot be trusted to outlive the app it is replacing: the
 *  installer kills the process tree, and Windows may also put the app's
 *  children in a job object that dies with it. Task Scheduler is outside that
 *  tree entirely — the task keeps running when the app, the server and this
 *  process are all gone, which is exactly what an installer needs.
 *
 *  `/SC ONCE /ST 23:59 /F` then `/Run` is the idiom: a one-shot task that is
 *  started now rather than waited for. The task is registered for the current
 *  user ("run only when logged on"), so no password is needed and the app it
 *  reopens appears on this desktop. The script deletes it when it is done. */
function runViaScheduler(script: string, task: string): boolean {
  const tr = `"powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "${script}"`;
  const created = spawnSync(
    "schtasks.exe",
    ["/Create", "/TN", task, "/TR", tr, "/SC", "ONCE", "/ST", "23:59", "/F"],
    { windowsHide: true, encoding: "utf8" },
  );
  if (created.status !== 0) {
    log.warn(`update: could not register ${task}: ${created.stderr || created.stdout}`);
    return false;
  }
  const started = spawnSync("schtasks.exe", ["/Run", "/TN", task], {
    windowsHide: true,
    encoding: "utf8",
  });
  if (started.status !== 0) {
    log.warn(`update: could not start ${task}: ${started.stderr || started.stdout}`);
    return false;
  }
  return true;
}
