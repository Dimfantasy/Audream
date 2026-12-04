/**
 * Unpacking a release archive, for every installer that has one.
 *
 * Node ships neither a zip nor a tar reader, and pulling a dependency in for
 * two install paths isn't worth it: every platform we target has a `tar` that
 * reads gzip, and on Windows and macOS that `tar` is bsdtar, which reads zip
 * too. GNU tar (Linux) does not, so zip falls back to `unzip` there.
 *
 * The failure this module exists to prevent: on Windows, resolving `tar` via
 * PATH is not safe. A machine with Git Bash/MSYS2/Cygwin/WSL tools ahead of
 * System32 gets GNU tar, not the bundled bsdtar — and GNU tar parses a bare
 * drive letter (`C:\...`) as a `user@host:path` remote-shell spec, failing
 * with "Cannot connect to C: resolve failed" on every extraction. Pin to the
 * known System32 bsdtar so this does not depend on PATH order.
 */

import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";

/** Nothing unpacked. The message is written for a person. */
export class UnpackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnpackError";
  }
}

/**
 * Runs `cmd` and returns its exit code plus captured stderr — swallowing
 * stderr here is how "Could not unpack X" ends up being the only diagnostic
 * a user ever sees for a real underlying error (bad archive, wrong tar,
 * permission denied). The caller decides whether to surface `stderr`.
 */
function run(cmd: string, args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stderr: stderr.trim() }));
  });
}

function windowsTar(): string {
  const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return join(systemRoot, "System32", "tar.exe");
}

/**
 * Whether a member name would land outside the destination, or create a file
 * whose type we don't want in an engine folder.
 *
 * The extraction commands happen to refuse `..` on Windows (bsdtar prints
 * "Path contains '..'" and exits non-zero), but that is one implementation's
 * behaviour, not a guarantee: GNU tar on Linux is happy to write through a
 * `../` member, and a symlink member can redirect a later member outside.
 * So the archive is listed first and refused here, before anything is
 * unpacked — a check we own beats a behaviour we inherit.
 */
function unsafeMember(name: string): boolean {
  const member = name.replace(/\\/g, "/").trim();
  if (!member) return true;
  if (/^[A-Za-z]:/.test(member)) return true;      // C:\… and C:/…
  if (member.startsWith("/")) return true;          // absolute
  if (member.split("/").some((part) => part === "..")) return true;
  return false;
}

/** Run `cmd` and capture stdout, for `tar -t`. */
function capture(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr: stderr.trim() }));
  });
}

/**
 * Reject an archive that carries a path outside `dest` or a link member.
 *
 * `tar -tvf` is used for the type column (a name printed by `-tf` says
 * nothing about whether the member is a symlink); only the leading letter of
 * each line is read, so a file name containing spaces cannot confuse it.
 */
async function checkMembers(archive: string, tarCmd: string): Promise<void> {
  const listing = await capture(tarCmd, ["-tf", archive]);
  if (listing.code !== 0) {
    throw new UnpackError(
      `Could not read ${basename(archive)} — it may be corrupt or not an archive.` +
        (listing.stderr ? `\n\n${listing.stderr}` : ""),
    );
  }
  const names = listing.stdout.split(/\r?\n/).filter((line) => line.trim() !== "");
  const bad = names.find((name) => unsafeMember(name));
  if (bad !== undefined) {
    throw new UnpackError(
      `${basename(archive)} contains a path outside the folder it unpacks into ` +
        `(${bad.trim()}) — refusing to unpack it.`,
    );
  }
  const types = await capture(tarCmd, ["-tvf", archive]);
  if (types.code === 0) {
    const link = types.stdout
      .split(/\r?\n/)
      .find((line) => /^[lh]/.test(line));
    if (link !== undefined) {
      throw new UnpackError(
        `${basename(archive)} contains a symbolic or hard link — refusing to unpack it.`,
      );
    }
  }
}

/**
 * Unpack `archive` into `dest`, which is created if it is not there.
 *
 * Throws `UnpackError` with the command's own stderr attached: "it failed" is
 * not something anybody can act on.
 */
export async function extractArchive(archive: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  const name = basename(archive).toLowerCase();
  const tarCmd = process.platform === "win32" ? windowsTar() : "tar";

  if (name.endsWith(".zip") && process.platform === "linux") {
    const listing = await capture("unzip", ["-Z1", archive]);
    if (listing.code !== 0) {
      throw new UnpackError(
        `Could not read ${basename(archive)} — install \`unzip\`, or download the release manually.` +
          (listing.stderr ? `\n\n${listing.stderr}` : ""),
      );
    }
    const bad = listing.stdout.split(/\r?\n/).find((line) => line.trim() !== "" && unsafeMember(line));
    if (bad !== undefined) {
      throw new UnpackError(
        `${basename(archive)} contains a path outside the folder it unpacks into (${bad.trim()}) — ` +
          `refusing to unpack it.`,
      );
    }
    const { code, stderr } = await run("unzip", ["-o", archive, "-d", dest]);
    if (code !== 0) {
      throw new UnpackError(
        `Could not unpack ${basename(archive)} — install \`unzip\`, or download ` +
          `the release manually.` +
          (stderr ? `\n\n${stderr}` : ""),
      );
    }
    return;
  }
  if (name.endsWith(".zip") || name.endsWith(".tar.gz") || name.endsWith(".tgz") || name.endsWith(".tar")) {
    await checkMembers(archive, tarCmd);
    const { code, stderr } = await run(tarCmd, ["-xf", archive, "-C", dest]);
    if (code !== 0) {
      throw new UnpackError(
        `Could not unpack ${basename(archive)}.` + (stderr ? `\n\n${stderr}` : ""),
      );
    }
    return;
  }
  throw new UnpackError(
    `${basename(archive)} is not an archive this can unpack — expected .zip, .tar, .tar.gz or .tgz.`,
  );
}
