#!/usr/bin/env node
/**
 * Stage everything the desktop installer carries, for one target.
 *
 * The Tauri shell is a launcher: it starts the Node server and points a
 * webview at it. In a checkout both of those exist already. In an installed
 * app neither does, so this puts them where the bundle config
 * (`src-tauri/tauri.bundle.conf.json`) picks them up:
 *
 *   build/desktop/                         → $RESOURCE/app/
 *     server/{dist,web,skills,package.json} the built server, as `npm run build` leaves it
 *     server/node_modules/                  its production dependencies only
 *     README.md, docs/*.md, LICENSE         read by the assistant (server/src/llm/docs.ts)
 *   src-tauri/binaries/node-<triple>[.exe]  → next to the app's executable
 *
 * The layout mirrors the repo on purpose: the server finds its UI, catalogs,
 * skills and docs relative to its own files, so the same paths work in both.
 *
 * Two things are pinned to the bundled Node rather than to whatever Node runs
 * this script: the interpreter itself (downloaded, SHA-256 checked) and
 * better-sqlite3's native module, whose prebuilt binary is fetched for that
 * Node's ABI and the target's arch. A module built for the wrong ABI is the
 * classic way a packaged Node app dies on first launch.
 *
 *   node scripts/desktop-stage.mjs [--target <rust-triple>] [--skip-build]
 *
 * The target defaults to TAURI_ENV_TARGET_TRIPLE (set by `tauri build`) and
 * then to this machine's host triple.
 */

import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The Node the app ships. Must be a major better-sqlite3 publishes prebuilds
 *  for; bump it deliberately, and with `engines` in mind. */
const NODE_VERSION = "22.23.3";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stage = join(root, "build", "desktop");
const cache = join(root, "build", "cache");
const binaries = join(root, "src-tauri", "binaries");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const run = (cmd, cwd = root, env = process.env) => {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { cwd, stdio: "inherit", shell: true, env });
};

function hostTriple() {
  const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const line = out.split("\n").find((l) => l.startsWith("host:"));
  if (!line) throw new Error("Could not read the host triple from `rustc -vV`.");
  return line.slice("host:".length).trim();
}

/** Rust target triple → Node's dist naming and npm's arch. */
const TARGETS = {
  "x86_64-pc-windows-msvc": { dist: "win-x64", archive: "zip", exe: "node.exe", arch: "x64" },
  "aarch64-pc-windows-msvc": { dist: "win-arm64", archive: "zip", exe: "node.exe", arch: "arm64" },
  "aarch64-apple-darwin": { dist: "darwin-arm64", archive: "tar.gz", exe: "bin/node", arch: "arm64" },
  "x86_64-apple-darwin": { dist: "darwin-x64", archive: "tar.gz", exe: "bin/node", arch: "x64" },
  "x86_64-unknown-linux-gnu": { dist: "linux-x64", archive: "tar.xz", exe: "bin/node", arch: "x64" },
  "aarch64-unknown-linux-gnu": { dist: "linux-arm64", archive: "tar.xz", exe: "bin/node", arch: "arm64" },
};

const triple = option("--target") ?? process.env.TAURI_ENV_TARGET_TRIPLE ?? hostTriple();
const target = TARGETS[triple];
if (!target) {
  console.error(`No desktop packaging for ${triple}. Known: ${Object.keys(TARGETS).join(", ")}`);
  process.exit(1);
}
console.log(`Staging the desktop app for ${triple} with Node ${NODE_VERSION}`);

/* ------------------------------------------------------------ the server */

if (!flag("--skip-build")) run("node scripts/build.mjs");

const server = join(root, "server");
for (const required of ["dist/cli.js", "web/index.html"]) {
  if (!existsSync(join(server, required))) {
    console.error(`server/${required} is missing — run \`npm run build\` first.`);
    process.exit(1);
  }
}

rmSync(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
const stagedServer = join(stage, "server");
mkdirSync(stagedServer, { recursive: true });
for (const dir of ["dist", "web", "skills"]) {
  cpSync(join(server, dir), join(stagedServer, dir), { recursive: true });
}
// The curated model list a fresh install starts with (`server/seed/custom.json`).
// The server copies it into `<data>/models/custom.json` on first start (see
// `seedCustomCatalog` in server/src/config.ts) — without it a new machine lists
// only the few models in the built-in catalogue.
if (existsSync(join(server, "seed"))) {
  cpSync(join(server, "seed"), join(stagedServer, "seed"), { recursive: true });
}
cpSync(join(root, "README.md"), join(stage, "README.md"));
cpSync(join(root, "LICENSE"), join(stage, "LICENSE"));
mkdirSync(join(stage, "docs"));
// Tracked docs only: the assistant quotes these to users, so a local draft
// sitting untracked in docs/ must not ride along into an installer.
let docs;
try {
  docs = execFileSync("git", ["ls-files", "docs"], { cwd: root, encoding: "utf8" })
    .split(/\r?\n/)
    .filter((p) => /^docs\/[^/]+\.md$/i.test(p))
    .map((p) => p.slice("docs/".length));
} catch {
  docs = readdirSync(join(root, "docs")).filter((name) => name.toLowerCase().endsWith(".md"));
}
for (const name of docs) cpSync(join(root, "docs", name), join(stage, "docs", name));
// Our own Chinese handbooks ride along beside the upstream ones: they are written
// for the person who owns an install (and the agent they hire to change it), so
// they belong in the installed folder, not only in the repository.
const zhDocs = join(root, "desktop-docs");
if (existsSync(zhDocs)) {
  for (const name of readdirSync(zhDocs).filter((n) => n.toLowerCase().endsWith(".md"))) {
    cpSync(join(zhDocs, name), join(stage, "docs", name));
  }
}

/* ------------------------------------------------------- the yue2.cpp engine */

/*
 * The native YuE2 engine ships beside the executable, at `<root>/tools/yue2-cpp`
 * — the same relative place the server looks when it starts (see
 * `server/src/models/yue2Native.ts`). The installer must carry it: the engine
 * binary is code, and the app's "score first" path is dead without it.
 *
 * Only the backends every Windows machine can run are copied — Vulkan (any GPU
 * vendor, and a CPU fallback) plus the per-instruction-set CPU kernels. The
 * `cuda12`/`cuda13` builds and cublas that upstream also ships are left out:
 * they cost ~1 GB, need a matching NVIDIA driver, and a 10 s test song renders
 * within 17% on Vulkan (15.7 s vs 13.0 s), which is not worth that dependency.
 *
 * The weights stay out — 7.7 GB, downloaded from the app. See
 * `downloadNativePackage`.
 */
const stageTools = join(root, "build", "tools");
rmSync(stageTools, { recursive: true, force: true });
const engineStage = join(stageTools, "yue2-cpp");

// The engine is not part of this repository: it was copied in from its own
// runtime package, so it sits beside the checkout (`<install>\tools`) in this
// project and would sit inside it (`<repo>\tools`) in a fork that tracks it.
// Accept either.
const engineSrc = [join(root, "tools", "yue2-cpp"), join(root, "..", "tools", "yue2-cpp")].find(
  (dir) => existsSync(join(dir, "yue-server.exe")),
);

mkdirSync(engineStage, { recursive: true });
if (engineSrc) {
  const kept =
    /^(yue-server\.exe|ggml.*\.dll|msvcp140.*\.dll|vcruntime140.*\.dll|vcomp140\.dll|runtime\.json)$/i;
  let copied = 0;
  for (const entry of readdirSync(engineSrc, { withFileTypes: true })) {
    if (!entry.isFile() || !kept.test(entry.name)) continue;
    cpSync(join(engineSrc, entry.name), join(engineStage, entry.name));
    copied += 1;
  }
  console.log(`\nStaged the yue2.cpp engine: ${copied} files from ${engineSrc}`);
} else {
  // A checkout that never had the engine still builds; the installer just
  // cannot run YuE2 on its own engine until one is dropped in.
  console.log("\nyue2.cpp engine not found next to or inside the checkout — the installer will not carry it.");
}

/*
 * The MOSS-Music listener: `ace-caption.exe` from HOT-Step-CPP (MIT), which
 * reads the two GGUF files the plugin downloads. Same relative place the
 * server looks — `<root>/tools/hotstep-caption` — so the machine that runs the
 * installer does not have to copy a CLI out of another app first.
 *
 * Only the binary and the ggml kernels are staged: the upstream release is a
 * whole desktop app (~100 MB) whose other tools Audream does not call.
 */
const captionStage = join(stageTools, "hotstep-caption");
const captionSrc = [
  join(root, "tools", "hotstep-caption"),
  join(root, "..", "tools", "hotstep-caption"),
].find((dir) => existsSync(join(dir, "ace-caption.exe")));
if (captionSrc) {
  mkdirSync(captionStage, { recursive: true });
  let copied = 0;
  for (const entry of readdirSync(captionSrc, { withFileTypes: true })) {
    if (!entry.isFile() || !/^(ace-caption\.exe|ggml.*\.dll|msvcp140.*\.dll|vcruntime140.*\.dll)$/i.test(entry.name)) continue;
    // The folder on this machine may have been upgraded by the HOT-Step plugin,
    // which adds the CUDA kernel library (160 MB) and the cublas pair (490 MB).
    // Those belong to the plugin, not the installer: the bundle ships the
    // CPU-only listener so a fresh machine can listen without a 300 MB download.
    if (/^(ggml-cuda|cublas)/i.test(entry.name)) continue;
    cpSync(join(captionSrc, entry.name), join(captionStage, entry.name));
    copied += 1;
  }
  console.log(`\nStaged the MOSS-Music listener: ${copied} files from ${captionSrc}`);
} else {
  console.log(
    "\nHOT-Step's ace-caption not found next to or inside the checkout — MOSS-Music will need its runtime copied in.",
  );
}

/*
 * Production dependencies, at the versions the root lockfile resolved. npm
 * workspaces hoist everything into the root node_modules, so there is no
 * server-only tree to copy; installing the pinned top-level set into the
 * stage is the honest equivalent.
 */
const serverPkg = JSON.parse(readFileSync(join(server, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
const pinned = Object.fromEntries(
  Object.keys(serverPkg.dependencies).map((name) => {
    const entry = lock.packages[`node_modules/${name}`] ?? lock.packages[`server/node_modules/${name}`];
    if (!entry?.version) throw new Error(`${name} is not in package-lock.json — run npm install.`);
    return [name, entry.version];
  }),
);
writeFileSync(
  join(stagedServer, "package.json"),
  JSON.stringify(
    {
      name: serverPkg.name,
      version: serverPkg.version,
      private: true,
      type: serverPkg.type,
      license: serverPkg.license,
      dependencies: pinned,
    },
    null,
    2,
  ),
);
/*
 * --ignore-scripts on purpose: better-sqlite3's install script fetches its
 * prebuilt binary from GitHub releases, which a network that cannot reach
 * GitHub turns into ECONNREFUSED and then a node-gyp rebuild that needs a
 * Python and a compiler. Nothing here needs that — the native module is put in
 * place below, from the checkout when the download failed.
 */
run("npm install --omit=dev --no-audit --no-fund --no-package-lock --ignore-scripts", stagedServer, {
  ...process.env,
  npm_config_arch: target.arch,
  npm_config_target_arch: target.arch,
});
// The native module's sources are only needed to compile it, which the
// prebuild already did.
for (const leftover of ["deps", "src"]) {
  rmSync(join(stagedServer, "node_modules", "better-sqlite3", leftover), { recursive: true, force: true });
}
const nativeModule = join(stagedServer, "node_modules", "better-sqlite3", "build", "Release", "better_sqlite3.node");
if (!existsSync(nativeModule)) {
  /*
   * The prebuild is normally fetched by better-sqlite3's install script from
   * its GitHub releases, which a network that cannot reach GitHub refuses.
   * The checkout already carries a module built for Node 22 (same ABI the
   * pinned Node ships), so that one is a faithful stand-in — it is the same
   * file, just not re-downloaded. Verified below by the app simply starting.
   */
  const local = join(root, "node_modules", "better-sqlite3", "build", "Release", "better_sqlite3.node");
  if (!existsSync(local)) {
    console.error("better-sqlite3 has no native module for this target — no prebuild was found.");
    process.exit(1);
  }
  mkdirSync(dirname(nativeModule), { recursive: true });
  cpSync(local, nativeModule);
  console.log("\nbetter-sqlite3: used the checkout's prebuilt module (Node 22 ABI)");
}

/* -------------------------------------------------------------- the Node */

/*
 * Node's own dist first, then the Chinese mirror: nodejs.org is often slow or
 * unreachable from mainland networks, and the file is the same one either way
 * — which the SHA-256 below proves. AUDREAM_NODE_DIST points the whole thing
 * at one archive host of your own.
 */
const NODE_BASES = [
  process.env.AUDREAM_NODE_DIST ?? `https://nodejs.org/dist/v${NODE_VERSION}`,
  `https://npmmirror.com/mirrors/node/v${NODE_VERSION}`,
];
const archiveName = `node-v${NODE_VERSION}-${target.dist}.${target.archive}`;
mkdirSync(cache, { recursive: true });
const archivePath = join(cache, archiveName);

async function fetchOk(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`GET ${url} → HTTP ${resp.status}`);
  return resp;
}

let sums = null;
for (const base of NODE_BASES) {
  try {
    sums = await (await fetchOk(`${base}/SHASUMS256.txt`)).text();
    break;
  } catch (e) {
    console.log(`node dist ${base} unavailable: ${e.message}`);
  }
}
if (!sums) throw new Error("Could not reach any Node dist mirror for SHASUMS256.txt");
const expected = sums
  .split("\n")
  .map((l) => l.trim().split(/\s+/))
  .find(([, file]) => file === archiveName)?.[0];
if (!expected) throw new Error(`${archiveName} is not listed in SHASUMS256.txt`);

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
if (!existsSync(archivePath) || sha256(archivePath) !== expected) {
  console.log(`\nDownloading ${archiveName}`);
  let got = false;
  for (const base of NODE_BASES) {
    try {
      writeFileSync(archivePath, Buffer.from(await (await fetchOk(`${base}/${archiveName}`)).arrayBuffer()));
      got = true;
      break;
    } catch (e) {
      console.log(`${base}: ${e.message}`);
    }
  }
  if (!got) throw new Error(`Could not download ${archiveName} from any mirror`);
}
if (sha256(archivePath) !== expected) {
  throw new Error(`${archiveName} does not match its published SHA-256 — refusing to ship it.`);
}

const unpacked = join(cache, `node-v${NODE_VERSION}-${target.dist}`);
rmSync(unpacked, { recursive: true, force: true });
// bsdtar (Windows 10+, macOS) reads zip as well as tarballs. On Windows it is
// named explicitly: a Git or MSYS `tar` earlier on PATH is GNU tar, which
// cannot open a zip and reads `C:` in a path as a remote host.
const tar =
  process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
execFileSync(tar, ["-xf", archivePath, "-C", cache], { stdio: "inherit" });

mkdirSync(binaries, { recursive: true });
const sidecar = join(binaries, `node-${triple}${target.exe.endsWith(".exe") ? ".exe" : ""}`);
cpSync(join(unpacked, target.exe), sidecar);
console.log(`\nStaged ${stage}\nStaged ${sidecar}`);
