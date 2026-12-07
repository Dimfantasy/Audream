/**
 * Settings and log-tail routes.
 */

import type { FastifyInstance } from "fastify";
import { basename } from "node:path";

import type { SettingsData } from "../config.js";
import { CHANGELOG_SHOWN, readChangelog } from "../changelog.js";
import { envVar } from "../env.js";

import { logKeepDays } from "../logging.js";
import { cacheUsage, clearCache } from "../maintenance.js";
import { settingsPatchSchema } from "../schemas.js";
import type { AudreamService } from "../service.js";
import { HttpError, intQuery } from "./helpers.js";

export function registerSettings(app: FastifyInstance, svc: AudreamService): void {
  app.get("/api/settings", async () => svc.getSettings());

  /** What this server lets its user do. See capabilities.ts. */
  app.get("/api/capabilities", async () => svc.capabilities);

  app.patch("/api/settings", async (request) => {
    const parsed = settingsPatchSchema.parse(request.body ?? {});
    // `exclude_none=True` in the Python. The service keys its side effects off
    // `"x" in patch`, so an omitted field must not survive as an explicit null.
    const patch: Partial<SettingsData> = {};
    const locked = svc.capabilities.settings_locked;
    for (const [key, value] of Object.entries(parsed)) {
      if (value === null || value === undefined) continue;
      // Names something on a host the user doesn't own: ignored, not refused,
      // so a client that sends every field still saves the rest.
      if (locked.includes(key)) continue;
      (patch as Record<string, unknown>)[key] = value;
    }
    return svc.updateSettings(patch);
  });

  /** What the daily update check last learned, whether it is on, and where the
   *  installer download for it has got to. One call, because the page shows
   *  both at once and two polls would drift apart. */
  app.get("/api/update", async () => ({
    ...svc.updates.status(),
    installer: svc.installer.state(),
    install_dir: svc.installer.installDirectory(),
    // The released history travels with the build (see `changelog.ts`); the
    // page puts the notes of a version newer than this build above these row.
    changelog: readChangelog().slice(0, CHANGELOG_SHOWN),
  }));

  /** Ask now (the "Check now" button). Does nothing when the check is off. */
  app.post("/api/update/check", async () => ({
    ...(await svc.updates.check()),
    installer: svc.installer.state(),
  }));

  /** Start or resume downloading the installer. Answers the current state at
   *  once; the download itself runs in the background and the page polls. */
  app.post("/api/update/download", async () => {
    void svc.installer.start();
    return { ...svc.updates.status(), installer: svc.installer.state() };
  });

  /** Stop the download, keeping what arrived (it resumes from there). */
  app.post("/api/update/download/pause", async () => svc.installer.state());

  /** Hand the verified installer to a detached script and let it replace this
   *  build. Answers before the app disappears, so the page can say goodbye. */
  app.post("/api/update/install", async () => {
    const result = await svc.installer.install();
    if (!result.started) throw new HttpError(409, "No verified installer is ready to run.");
    return result;
  });

  /** The full copies of older versions the installer left in `data/versions`. */
  app.get("/api/update/versions", async () => ({
    versions: await svc.installer.versions(),
    install_root: svc.installer.supported(),
  }));

  /** Put one of them back. Same detach: the running program cannot overwrite
   *  itself. */
  app.post("/api/update/rollback", async (request) => {
    const body = (request.body ?? {}) as { stamp?: unknown };
    const stamp = typeof body.stamp === "string" ? body.stamp : "";
    const result = await svc.installer.rollback(stamp);
    if (!result.started) throw new HttpError(404, "That backup is not there any more.");
    return result;
  });

  /**
   * Tail of the persistent log file (see docs/INSTALL.md#troubleshooting).
   *
   * A convenience for the app/MCP to show recent server activity without
   * shelling in — not a substitute for the log file itself, which is the thing
   * to `grep` for a full per-job trail.
   */
  app.get("/api/logs", async (request) => {
    const query = request.query as Record<string, string | string[] | undefined>;
    return {
      lines: svc.tailLog(intQuery(query.lines, "lines", 200, 1, 5000)),
      // What the app needs to say "kept for N days" without hard-coding it.
      keepDays: logKeepDays(),
      file: basename(envVar("AUDREAM_LOG_FILE") ?? "audream.log"),
    };
  });

  /** What 清除缓存 would remove, before it removes anything: the waveform and
   *  preview caches, and the installers of versions already on disk. */
  app.get("/api/cache", async () => cacheUsage(svc.config.paths));

  /** Do it. Only what `cacheUsage` reported as removable is touched — an
   *  installer for a newer version, or a half-finished download, stays. */
  app.post("/api/cache/clear", async () => clearCache(svc.config.paths));
}
