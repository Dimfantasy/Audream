/**
 * eSpeak-ng, for the text-to-speech families that phonemise through it.
 *
 * Kokoro, Kitten TTS and the Piper lineage do not carry their own G2P: they
 * dlopen the eSpeak-ng shared library and read `espeak-ng-data` beside it. The
 * audio.cpp release does not ship either, so every request on those families
 * fails with "Could not load eSpeak-ng; install the shared library or provide
 * its path" — a model that is installed, loadable and unusable.
 *
 * Audream vendors a copy of the library and its data (from the CC0/GPL
 * `espeakng-loader` wheel, 9 MB) next to the audio.cpp runtime, and this is
 * what points the children at it. Two pieces are needed and neither alone is
 * enough:
 *
 *  - the DLL has to be findable. On Windows that means beside the executable
 *    or on `PATH`, and the wheel's copy carries a build-machine path baked into
 *    it, so `PATH` is the reliable half.
 *  - `ESPEAK_DATA_PATH` has to name the directory *containing*
 *    `espeak-ng-data`, not the data directory itself. Getting that one level
 *    wrong is the difference between "failed to initialize; check its data
 *    directory" and speech.
 *
 * Both are set on the server process rather than per request: audio.cpp is
 * spawned as a child, children inherit the environment, and this way the
 * resident server and every CLI call agree without threading options through
 * the request schema.
 */

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { getLogger } from "../logging.js";

const log = getLogger("audream.espeak");

/** Where a copy of `espeak-ng.dll` + `espeak-ng-data/` may live, best first. */
export const ESPEAK_DIR_ENV = "AUDREAM_ESPEAK_DIR";

/** The marker that proves a directory really holds eSpeak data: every install
 *  has a phontab, and one level short of it does not. */
function holdsData(dir: string): boolean {
  return existsSync(join(dir, "espeak-ng-data", "phontab"));
}

/** Candidate install directories, best first. */
export function espeakCandidates(binaryPath?: string | null): string[] {
  const out: string[] = [];
  const fromEnv = process.env[ESPEAK_DIR_ENV]?.trim();
  if (fromEnv) out.push(fromEnv);
  if (binaryPath) {
    out.push(dirname(binaryPath));
    // The canonical home: `<engine root>/espeak`, a sibling of the engine
    // folders. `<engine root>/audiocpp/<version>/` is two levels below it.
    out.push(resolve(dirname(binaryPath), "..", "..", "espeak"));
  }
  // `<data>/bin/espeak` is the pre-`engines.ts` location, kept for a data
  // directory written by an older build (the migration moves it on start).
  const dataDir = process.env.AUDREAM_DATA_DIR?.trim();
  if (dataDir) out.push(join(dataDir, "bin", "espeak"));
  return out;
}

/**
 * Point this process — and therefore every audio.cpp child — at a vendored
 * eSpeak-ng. Returns the directory it settled on, or null when none is found
 * (the families that need it then fail with audio.cpp's own message, which is
 * at least accurate).
 *
 * Idempotent, and it never overrides an `ESPEAK_DATA_PATH` the operator set by
 * hand: a machine with a system-wide eSpeak installed should keep using it.
 */
export function applyEspeakEnv(binaryPath?: string | null): string | null {
  if (process.env.ESPEAK_DATA_PATH?.trim()) return process.env.ESPEAK_DATA_PATH.trim();
  for (const dir of espeakCandidates(binaryPath)) {
    if (!holdsData(dir)) continue;
    process.env.ESPEAK_DATA_PATH = dir;
    if (process.platform === "win32") {
      const path = process.env.PATH ?? "";
      if (!path.split(";").some((part) => part.trim().toLowerCase() === dir.toLowerCase())) {
        process.env.PATH = `${dir};${path}`;
      }
    }
    log.info(`eSpeak-ng data at ${dir}`);
    return dir;
  }
  return null;
}
