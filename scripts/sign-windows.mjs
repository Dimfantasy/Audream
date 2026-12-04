#!/usr/bin/env node
/**
 * Sign the Windows build with an Authenticode certificate.
 *
 * SmartScreen is a reputation system, not a licence check: an unsigned
 * installer says "unknown publisher" and the download is blocked until enough
 * people have run it. Signing with a certificate is what turns that into a
 * publisher name — and with an EV certificate (or a cloud signing service on
 * the EV tier) the block is gone from the first download.
 *
 * What this does: `signtool sign` on the shell and on the installer, with
 * SHA-256 and an RFC 3161 timestamp, so a build signed today stays valid after
 * the certificate expires. Nothing is signed when no certificate is
 * configured — a build for a test machine should not fail because of that.
 *
 * Configure one of these, then run `npm run desktop:sign`:
 *
 *   AUDREAM_SIGN_THUMBPRINT   SHA-1 thumbprint of a certificate already in the
 *                             Windows store (a USB token / HSM from the CA).
 *   AUDREAM_SIGN_PFX          path to a .pfx, plus AUDREAM_SIGN_PFX_PASSWORD.
 *
 * Optional: AUDREAM_SIGN_TIMESTAMP (default: DigiCert), AUDREAM_SIGNTOOL.
 *
 *   node scripts/sign-windows.mjs [file …]
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const release = join(root, "src-tauri", "target", "release");
const bundleDir = join(release, "bundle", "nsis");

const TIMESTAMP = process.env.AUDREAM_SIGN_TIMESTAMP ?? "http://timestamp.digicert.com";

/** signtool ships with the Windows SDK; take the newest one installed. */
function findSigntool() {
  if (process.env.AUDREAM_SIGNTOOL) return process.env.AUDREAM_SIGNTOOL;
  const bases = [
    join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Windows Kits", "10", "bin"),
    join(process.env.ProgramFiles ?? "C:\\Program Files", "Windows Kits", "10", "bin"),
  ];
  const candidates = [];
  for (const base of bases) {
    if (!existsSync(base)) continue;
    for (const version of readdirSync(base)) {
      const exe = join(base, version, "x64", "signtool.exe");
      if (existsSync(exe)) candidates.push({ version, exe });
    }
  }
  candidates.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  return candidates[0]?.exe ?? null;
}

function targets() {
  const given = process.argv.slice(2);
  if (given.length > 0) return given.map((p) => resolve(p));
  const files = [];
  const exe = join(release, "Audream.exe");
  if (existsSync(exe)) files.push(exe);
  if (existsSync(bundleDir)) {
    for (const name of readdirSync(bundleDir)) {
      if (name.toLowerCase().endsWith(".exe")) files.push(join(bundleDir, name));
    }
  }
  return files;
}

const thumbprint = process.env.AUDREAM_SIGN_THUMBPRINT?.trim();
const pfx = process.env.AUDREAM_SIGN_PFX?.trim();
const pfxPassword = process.env.AUDREAM_SIGN_PFX_PASSWORD ?? "";

const files = targets();
if (files.length === 0) {
  console.error("No binaries to sign — build the desktop app first (`npm run desktop:build`).");
  process.exit(1);
}

if (!thumbprint && !pfx) {
  console.log("No certificate configured — the build stays unsigned.");
  console.log("  set AUDREAM_SIGN_THUMBPRINT=<sha1 thumbprint>   (certificate in the Windows store)");
  console.log("  or  set AUDREAM_SIGN_PFX=<path to .pfx> + AUDREAM_SIGN_PFX_PASSWORD");
  console.log("Files that would be signed:");
  for (const file of files) console.log(`  ${file}`);
  process.exit(0);
}

const signtool = findSigntool();
if (!signtool) {
  console.error("signtool.exe not found. Install the Windows SDK, or set AUDREAM_SIGNTOOL.");
  process.exit(1);
}

// /sha1 picks a certificate out of the store (a token's cert lives there);
// /f reads a .pfx straight from disk. /tr + /td is the RFC 3161 timestamp.
const identity = thumbprint
  ? ["/sha1", thumbprint]
  : ["/f", pfx, ...(pfxPassword ? ["/p", pfxPassword] : [])];

let failed = false;
for (const file of files) {
  console.log(`\nSigning ${file}`);
  try {
    execFileSync(
      signtool,
      ["sign", "/fd", "SHA256", "/tr", TIMESTAMP, "/td", "SHA256", ...identity, "/v", file],
      { stdio: "inherit" },
    );
    execFileSync(signtool, ["verify", "/pa", "/v", file], { stdio: "inherit" });
  } catch (error) {
    failed = true;
    console.error(`Could not sign ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

process.exit(failed ? 1 : 0);
