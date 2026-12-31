/**
 * The composer's own helpers — things the music workbench asks for that are not
 * a generation: today, "write the score without singing it" and "read a score
 * off a recording you already have".
 *
 * Kept apart from `/api/enhance/*` (which is the *text* assistant) because this
 * runs the music model itself, and from `/api/generate` because nothing is
 * saved and no audio comes back.
 */

import type { FastifyInstance } from "fastify";

import {
  planDraftRequestSchema,
  scoreDraftRequestSchema,
  scoreFromAudioRequestSchema,
} from "../schemas.js";
import type { AudreamService } from "../service.js";

export function registerMusic(app: FastifyInstance, svc: AudreamService): void {
  /**
   * Write the arrangement plan only.
   *
   * ACE Music always plans before it sings. This exposes that stage on its own
   * so the plan can be read and edited before a render is spent on it. No
   * sound is saved.
   */
  app.post("/api/music/plan", async (request) => {
    const req = planDraftRequestSchema.parse(request.body ?? {});
    return await svc.draftPlan({
      style: req.style,
      lyrics: req.lyrics,
      durationS: req.duration_s,
      bpm: req.bpm ?? null,
      keyscale: req.keyscale ?? null,
      timesignature: req.timesignature ?? null,
      lmSeed: req.lm_seed ?? null,
    });
  });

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
      engine: req.engine,
      durationS: req.duration_s ?? null,
      bpm: req.bpm ?? null,
      keyscale: req.keyscale ?? null,
      timesignature: req.timesignature ?? null,
    });
  });

  /**
   * Read a score off a recording, with the same engine that would sing it.
   *
   * The transcriber is the yue2.cpp one (`--transcriber`), not audio.cpp's
   * `sheetsage2` family: what comes back has to be able to go straight into a
   * request's `abc`, and only the engine's own notation does. Reading takes
   * about a second per six seconds of audio here, and again nothing is saved.
   */
  app.post("/api/music/score/from-audio", async (request) => {
    const req = scoreFromAudioRequestSchema.parse(request.body ?? {});
    return await svc.scoreFromAudio(req.sound_id, {
      melodyOnly: req.melody_only ?? false,
      engine: req.engine ?? null,
    });
  });
}
