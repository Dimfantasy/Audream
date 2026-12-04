/**
 * The composer's own helpers — things the music workbench asks for that are not
 * a generation: today, "write the score without singing it".
 *
 * Kept apart from `/api/enhance/*` (which is the *text* assistant) because this
 * runs the music model itself, and from `/api/generate` because nothing is
 * saved and no audio comes back.
 */

import type { FastifyInstance } from "fastify";

import { scoreDraftRequestSchema } from "../schemas.js";
import type { AudreamService } from "../service.js";

export function registerMusic(app: FastifyInstance, svc: AudreamService): void {
  /**
   * Compose a score only.
   *
   * Synchronous on purpose: the work is a few seconds to a minute and the
   * answer is one string, so a job would add polling to arrive at the same
   * place. The client shows a spinner and keeps the old score until this
   * resolves.
   */
  app.post("/api/music/score", async (request) => {
    const req = scoreDraftRequestSchema.parse(request.body ?? {});
    return await svc.draftScore({
      style: req.style ?? "",
      lyrics: req.lyrics,
      cot: req.cot ?? "full",
      temperature: req.temperature ?? null,
      melodySeed: req.melody_seed ?? null,
    });
  });
}
