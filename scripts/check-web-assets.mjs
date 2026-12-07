#!/usr/bin/env node
/**
 * Find page assets nothing reaches, after the app folder has been installed
 * over several times.
 *
 *   node scripts/check-web-assets.mjs                       # repo/server/web
 *   node scripts/check-web-assets.mjs D:\Audream\app\server\web
 *   node scripts/check-web-assets.mjs D:\Audream\app\server\web --delete
 *
 * Each build names its chunks by content hash, so an in-place upgrade leaves
 * the previous build's files behind. They are not obviously stale: the old
 * chunks import each other, so "does any file mention this name" answers *yes*
 * for every leftover. The question is reachability from `index.html`, which is
 * what this walks.
 */

import { readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const [target, ...flags] = process.argv.slice(2);
const web = resolve(target ?? "server/web");
const assets = join(web, "assets");
const remove = flags.includes("--delete");

const names = readdirSync(assets).filter((name) => statSync(join(assets, name)).isFile());
const known = new Set(names);
const cache = new Map();
const read = (path) => {
  if (!cache.has(path)) cache.set(path, readFileSync(path, "utf8"));
  return cache.get(path);
};

// Asset names look like `settings-BOAJiF3I.js`: the hash is part of the name,
// not a fifth extension, so a name is `something.ext`.
const assetPattern = /[A-Za-z0-9_\-]+\.(?:js|css|woff2?|svg|png|jpe?g|webp|wasm)/g;

const seen = new Set();
const queue = [];
const push = (name) => {
  if (known.has(name) && !seen.has(name)) {
    seen.add(name);
    queue.push(name);
  }
};

for (const match of read(join(web, "index.html")).matchAll(assetPattern)) push(match[0]);
while (queue.length > 0) {
  const name = queue.shift();
  for (const match of read(join(assets, name)).matchAll(assetPattern)) push(match[0]);
}

const orphans = names.filter((name) => !seen.has(name));
console.log(`${web}\n  assets ${names.length}  reachable ${seen.size}  unreachable ${orphans.length}`);
for (const name of orphans) console.log(`    ${name}`);

// A walk that lost the entry point reports everything as unreachable; refuse to
// act on that instead of emptying the folder.
if (orphans.length >= names.length * 0.5) {
  console.error("  refusing: more than half look unreachable, the walk is probably wrong");
  process.exit(1);
}
if (remove && orphans.length > 0) {
  for (const name of orphans) unlinkSync(join(assets, name));
  console.log(`  deleted ${orphans.length}, left ${names.length - orphans.length}`);
}
