/**
 * The download queue: what is being fetched right now, and how to stop it.
 *
 * One list rather than one per feature, because a model download, a plugin's
 * weights and a native engine's package all compete for the same link and the
 * same disk — and before this, each was only visible on the page that started
 * it.
 */

import type { FastifyInstance } from "fastify";

import type { AudreamService } from "../service.js";
import { HttpError } from "./helpers.js";

type IdParams = { Params: { download_id: string; mode: string } };
type OneParams = { Params: { download_id: string } };

const MODES = new Set(["pause", "cancel"]);

export function registerDownloads(app: FastifyInstance, svc: AudreamService): void {
  /** Everything in flight, in the order it was started. Read by the header
   *  chip (every page) and 设置 → 下载. */
  app.get("/api/downloads", async () => svc.downloads());

  /** Stop one: `pause` keeps the `.part` for a resume, `cancel` deletes it.
   *  The id is a job id, or `plugin:<id>` for the plugin store's own. */
  app.post<IdParams>("/api/downloads/:download_id/:mode", async (request, reply) => {
    const mode = request.params.mode;
    if (!MODES.has(mode)) throw new HttpError(404, `Unknown download action "${mode}"`);
    try {
      await svc.stopDownload(request.params.download_id, mode as "pause" | "cancel");
    } catch (exc) {
      throw new HttpError(400, exc instanceof Error ? exc.message : String(exc));
    }
    return reply.code(204).send();
  });

  /**
   * Try the same transfer again.
   *
   * A row is one attempt, not a saved transfer: retrying submits the request
   * that attempt carried, so the new job gets a fresh `.part` bookkeeping and
   * the downloads page shows one row instead of two.
   */
  app.post<OneParams>("/api/downloads/:download_id/retry", async (request, reply) => {
    try {
      await svc.retryDownload(request.params.download_id);
    } catch (exc) {
      throw new HttpError(400, exc instanceof Error ? exc.message : String(exc));
    }
    return reply.code(204).send();
  });

  /** Forget one finished row. This does not delete any weights — see
   *  `DELETE /api/models/:model_id` for that. */
  app.delete<OneParams>("/api/downloads/:download_id", async (request, reply) => {
    const gone = await svc.forgetDownload(request.params.download_id);
    if (!gone) throw new HttpError(404, "这条下载记录已经不在了。");
    return reply.code(204).send();
  });

  /** Forget every finished row: the queue's 清空 button. */
  app.delete("/api/downloads", async () => ({ cleared: await svc.clearDownloadHistory() }));
}
