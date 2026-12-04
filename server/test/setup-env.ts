// Env vars fall back to their pre-rename SOUNDBOX_* names (src/env.ts), so a
// SOUNDBOX_* left in the developer's shell would leak into every test that
// clears the MIRLI_* name to get a default. Drop them; renameFallbacks.test.ts
// sets the ones it needs.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("SOUNDBOX_")) delete process.env[name];
}

// The tests run on the bundled Node at `tools\node22\node.exe`, which sits
// inside the desktop install, so `desktopInstallRoot()` would find
// `D:\Audream` and `defaultDataDir()` would answer with the user's real
// `data\` folder — every test that reads a default (the seeded catalogue, the
// model manager, the data-dir fallbacks) then depends on whatever is installed
// on this machine. A test run is never a desktop install.
process.env.AUDREAM_NO_DESKTOP_INSTALL = "1";
