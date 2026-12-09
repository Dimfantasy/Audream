#!/usr/bin/env node
/**
 * Publish a release: the installer, and the `latest.json` the app asks for.
 *
 *   node scripts/publish-release.mjs [--dry-run]
 *
 * The version comes from `package.json`; the notes from `CHANGELOG.md`
 * (`node scripts/version.mjs notes`), so a release says what changed without
 * anybody retyping it. The installer is the NSIS one under
 * `src-tauri/target/release/bundle/nsis/`.
 *
 * Why a checked-in script: the app's update check reads
 * `releases/latest/download/latest.json` and downloads what that file names,
 * verifying the sha256 it carries. A wrong hash is a silent, install-time
 * failure for every user, so it is computed here rather than typed.
 *
 * The release is created as a draft, both assets are uploaded, and only then is
 * it published — otherwise there is a window where `releases/latest` points at
 * a release whose `latest.json` names an installer that is not there yet.
 *
 * The token comes from `GITHUB_TOKEN`, or from the credential store git already
 * uses (`git credential fill`), so a machine that can push can publish.
 *
 * On a machine behind a TLS-inspecting proxy, Node's bundled roots do not
 * include the interception CA: run it as `node --use-system-ca
 * scripts/publish-release.mjs` and the Windows store is used instead.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const API = "https://api.github.com";

const dryRun = process.argv.includes("--dry-run");

function fail(message) {
  console.error(`publish-release: ${message}`);
  process.exit(1);
}

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** `owner/name`, from the `repository` field in package.json — the one place a
 *  fork edits. */
function repository() {
  const pkg = JSON.parse(read("package.json"));
  const raw = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  const m = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(raw ?? "");
  if (!m) fail("package.json has no github repository url");
  return { owner: m[1], repo: m[2] };
}

const version = () => JSON.parse(read("package.json")).version;

function changelogNotes(v, command = "notes") {
  return execFileSync(process.execPath, [join(ROOT, "scripts", "version.mjs"), command, v], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();
}

/** The same section in Chinese, or null when `CHANGELOG.zh.md` has not been
 *  written for this version: a missing translation must not stop a release. */
function changelogNotesZh(v) {
  try {
    return changelogNotes(v, "notes-zh");
  } catch {
    console.log(`  CHANGELOG.zh.md has no section for ${v}: the manifest carries English only`);
    return null;
  }
}

/** The tag the previous release carried: the version heading below this one in
 *  `CHANGELOG.md`, which is the record of what was actually released. Counting
 *  down from the version breaks the moment a number is skipped — this fork
 *  went 0.6.13 → 0.7.1, and arithmetic would point at a `v0.7.0` that was
 *  never tagged. The count only answers for a version the changelog has not
 *  got yet. */
function previousTag(v) {
  const headings = [...read("CHANGELOG.md").matchAll(/^## \[(\d+\.\d+\.\d+)\][^\n]*$/gm)].map(
    (m) => m[1],
  );
  const at = headings.indexOf(v);
  if (at >= 0 && headings[at + 1]) return `v${headings[at + 1]}`;
  const [major, minor, patch] = v.split(".").map(Number);
  if (patch > 0) return `v${major}.${minor}.${patch - 1}`;
  if (minor > 0) return `v${major}.${minor - 1}.0`;
  return `v${major - 1}.0.0`;
}

function token() {
  const fromEnv = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (fromEnv) return fromEnv.trim();
  try {
    const out = execFileSync("git", ["credential", "fill"], {
      cwd: ROOT,
      input: "protocol=https\nhost=github.com\n\n",
      encoding: "utf8",
    });
    const m = /^password=(.+)$/m.exec(out);
    if (m) return m[1].trim();
  } catch {
    /* fall through to the message */
  }
  return fail("no GitHub token: set GITHUB_TOKEN, or sign in with git so `git credential fill` answers");
}

async function api(auth, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${auth}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "audream-publish",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    // Thrown, not exited: a 404 on "does this release exist yet" is a normal
    // answer, and only the caller knows which one it asked.
    const err = new Error(`${method} ${path} answered ${res.status}: ${text.slice(0, 400)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

/** `POST /repos/{owner}/{repo}/releases` answers with an `upload_url` that ends
 *  in a URI template; the assets are posted to it by name. */
async function upload(auth, uploadUrl, name, file) {
  const body = readFileSync(file);
  const url = `${uploadUrl.replace(/\{.*$/, "")}?name=${encodeURIComponent(name)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${auth}`,
      accept: "application/vnd.github+json",
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      "user-agent": "audream-publish",
    },
    body,
  });
  if (!res.ok) fail(`uploading ${name} answered ${res.status}: ${(await res.text()).slice(0, 400)}`);
  const size = body.length < 1024 * 1024 ? `${(body.length / 1024).toFixed(0)} KB` : `${(body.length / 1024 / 1024).toFixed(1)} MB`;
  console.log(`  uploaded ${name} — ${size}`);
}

const v = version();
const { owner, repo } = repository();
const slug = `${owner}/${repo}`;
const installerName = `Audream_${v}_x64-setup.exe`;
const installerPath = join(ROOT, "src-tauri", "target", "release", "bundle", "nsis", installerName);

try {
  statSync(installerPath);
} catch {
  fail(`no installer at ${installerPath}: build it first`);
}

/** The exe is only a build product now: it is what the zip is made of, and the
 *  release does not carry it. Kept as a guard so publishing cannot pick up a
 *  zip made from an older build by accident. */

/**
 * The zip that everyone downloads, the updater included.
 *
 * Edge and Chrome put their own warning in front of an .exe download, so the
 * installer is handed out zipped — and it is the *only* asset now: the update
 * unpacks it and runs the setup inside (see `server/src/updateInstall.ts`).
 * Written by `scripts/pack-installer.mjs` into the NSIS bundle directory and
 * copied to `安装包` beside the repo; either is accepted so a zip built by hand
 * still publishes.
 */
const zipName = installerName.replace(/\.exe$/, ".zip");
const zipPath = [
  join(ROOT, "src-tauri", "target", "release", "bundle", "nsis", zipName),
  join(ROOT, "..", "安装包", zipName),
].find((candidate) => {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
});
if (!zipPath) fail(`no ${zipName}: pack the installer first (the release carries the zip, not the exe)`);
const zipBytes = readFileSync(zipPath);
const notesZh = changelogNotesZh(v);
const manifest = {
  version: v,
  url: `https://github.com/${slug}/releases/tag/v${v}`,
  compare_url: `https://github.com/${slug}/compare/${previousTag(v)}...v${v}`,
  repo: slug,
  notes: changelogNotes(v),
  ...(notesZh ? { notes_zh: notesZh } : {}),
  downloads: [
    {
      label: "Windows 10/11 x64 (zip)",
      url: `https://github.com/${slug}/releases/download/v${v}/${zipName}`,
      sha256: createHash("sha256").update(zipBytes).digest("hex"),
      size: zipBytes.length,
    },
  ],
};
const latestText = JSON.stringify(manifest, null, 2) + "\n";

console.log(`${slug} v${v}`);
console.log(`  installer ${zipName} — ${(zipBytes.length / 1024 / 1024).toFixed(1)} MB`);
console.log(`  sha256    ${manifest.downloads[0].sha256}`);

// Kept beside the build whether or not the upload runs: a failed publish leaves
// the manifest to look at, and it is what gets uploaded.
const latestPath = join(ROOT, "tmp", "latest.json");
mkdirSync(join(ROOT, "tmp"), { recursive: true });
writeFileSync(latestPath, latestText, "utf8");

/**
 * The changelog, attached to the release in both languages.
 *
 * This release's own section only — never the repository's whole
 * `CHANGELOG.md`: the asset answers "what did this version change" for whoever
 * opens it on the release page, and older versions stay in the repository and
 * in each build's bundled copy.
 *
 * The app still reads `releases/latest/download/CHANGELOG.md` when it meets a
 * version newer than itself: it parses the file and merges by version number,
 * so one section is what that needs. A missing Chinese file is skipped rather
 * than fatal.
 */
const changelogs = [
  { name: "CHANGELOG.md", text: changelogNotes(v) },
  ...(notesZh ? [{ name: "CHANGELOG.zh.md", text: notesZh }] : []),
].map((file) => {
  const path = join(ROOT, "tmp", file.name);
  writeFileSync(path, `${file.text}\n`, "utf8");
  return { name: file.name, path };
});

if (dryRun) {
  console.log("\n--- tmp/latest.json ---");
  console.log(latestText);
  console.log(
    `\n(dry run: publishing would push this branch and move ${`v${v}`} to HEAD first, ` +
      "so the release's source matches the installer it carries)",
  );
  process.exit(0);
}

const body = [
  `Windows 10/11 x64 — [${zipName}](https://github.com/${slug}/releases/download/v${v}/${zipName})`,
  "",
  "---",
  "",
  manifest.notes,
].join("\n");

const auth = token();
const tag = `v${v}`;

/**
 * Put the code this build was made from on the remote, and name the tag at it.
 *
 * GitHub creates a release's tag from the remote branch's head, so a branch
 * that was never pushed makes the release point at whatever `main` happened to
 * be — measured once the hard way: 0.7.1's assets were built from 22 commits
 * the remote had never seen, and the release's "Source code" download was the
 * previous release's tree. The branch is therefore pushed fast-forward only,
 * and the tag is moved to HEAD on purpose: a `vX.Y.Z` that already exists on
 * the remote is the stale one this is fixing, not something to respect.
 */
function syncSource() {
  const git = (args, what) => {
    try {
      const out = execFileSync("git", args, {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const line = out.trim().split("\n").at(-1) ?? "";
      console.log(`  ${what}${line ? ` — ${line}` : ""}`);
    } catch (exc) {
      const detail = String(exc.stderr ?? exc.message).trim().split("\n")[0];
      fail(`${what} failed: ${detail}`);
    }
  };
  git(["push", "origin", "HEAD"], `pushed ${v} to origin`);
  git(["tag", "-f", tag, "HEAD"], `moved ${tag} to HEAD`);
  git(["push", "--force", "origin", `refs/tags/${tag}`], `pushed ${tag}`);
}

syncSource();

// A compare link is only worth carrying when the tag it starts from is here:
// this repository's history begins at 0.6.6, so a first release has nothing to
// compare against and the manifest says what the backup folder is instead.
const previous = previousTag(v);
try {
  await api(auth, "GET", `/repos/${slug}/git/ref/tags/${previous}`);
} catch (exc) {
  if (exc.status !== 404) fail(exc.message);
  console.log(`  ${previous} is not in this repository: no compare link`);
  delete manifest.compare_url;
  writeFileSync(latestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

let found = null;
try {
  found = await api(auth, "GET", `/repos/${slug}/releases/tags/${tag}`);
} catch (exc) {
  if (exc.status !== 404) fail(exc.message);
}
if (found && !found.draft) fail(`${tag} is already published; bump the version instead`);

const release =
  found ??
  (await api(auth, "POST", `/repos/${slug}/releases`, {
    tag_name: tag,
    name: `Audream ${v}`,
    body,
    draft: true,
    prerelease: false,
  }));
console.log(`  release #${release.id} (${release.draft ? "draft" : "live"})`);

try {
  // A re-run of the same version replaces the assets it made last time.
  for (const asset of await api(auth, "GET", `/repos/${slug}/releases/${release.id}/assets`)) {
    if (
      asset.name === installerName ||
      asset.name === zipName ||
      asset.name === "latest.json" ||
      changelogs.some((file) => file.name === asset.name)
    ) {
      await api(auth, "DELETE", `/repos/${slug}/releases/assets/${asset.id}`);
    }
  }

  await upload(auth, release.upload_url, zipName, zipPath);
  await upload(auth, release.upload_url, "latest.json", latestPath);
  // The changelog itself, in both languages: the app reads these two files from
  // `releases/latest/download/` to learn what a version newer than its own
  // changed, and a person can read them on the release page.
  for (const file of changelogs) await upload(auth, release.upload_url, file.name, file.path);

  await api(auth, "PATCH", `/repos/${slug}/releases/${release.id}`, { draft: false, body });
} catch (exc) {
  console.error(`publish-release: ${exc.message}`);
  console.error(`  the draft is at https://github.com/${slug}/releases — delete it, or fix it and run again`);
  process.exit(1);
}

console.log(`published: https://github.com/${slug}/releases/tag/${tag}`);
console.log(`manifest:  https://github.com/${slug}/releases/latest/download/latest.json`);
