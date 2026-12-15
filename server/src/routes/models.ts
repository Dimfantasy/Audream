/**
 * Health and model routes.
 */

import type { FastifyInstance } from "fastify";

import { ModelError } from "../errors.js";
import { engineInstallFromUrlsSchema, engineInstallRequestSchema } from "../models/releaseInstall.js";
import { loraImportRequestSchema, loraInstallRequestSchema } from "../models/lora.js";
import {
  modelDownloadAbortSchema,
  modelDownloadRequestSchema,
  localLinkProbeSchema,
  nativePackageDownloadSchema,
} from "../schemas.js";
import type { AudreamService } from "../service.js";
import { HttpError } from "./helpers.js";

type IdParams = { Params: { model_id: string } };

export function registerModels(app: FastifyInstance, svc: AudreamService): void {
  app.get("/api/health", async () => svc.health());

  app.get("/api/models", async () => svc.listModels());

  /** Every model the audio.cpp adapter could run, verified or not. Enable one
   *  via PATCH /settings {"enabled_audiocpp_models": [...]} — it then appears
   *  in GET /models without an app restart. */
  app.get("/api/models/audiocpp/catalog", async () => svc.audiocppCatalog());

  /** Which audio.cpp binary resolved, how, and where its weights live. The
   *  app had no way to see any of this before — it was CLI-only. */
  app.get("/api/models/audiocpp/runtime", async () => svc.audiocppRuntime());

  /** What the newest audio.cpp release publishes, scored for this machine, so
   *  the engine page can show (and copy) the exact download link. Needs
   *  api.github.com; when that is unreachable the app offers the pasted-link
   *  install below instead. */
  app.get("/api/models/audiocpp/release", async () => {
    try {
      return await svc.audiocppRelease();
    } catch (exc) {
      throw new HttpError(502, exc instanceof Error ? exc.message : String(exc));
    }
  });

  /** Read-only update check: what is running, what is published, and whether
   *  the second is newer. The engine panel asks this before it downloads
   *  anything, so "检查更新" no longer means "install the newest release". */
  app.get("/api/models/audiocpp/engine/update", async () => svc.audiocppEngineUpdate());

  app.post("/api/models/audiocpp/engine/install", async (request, reply) => {
    const raw = (request.body ?? {}) as Record<string, unknown>;
    // Pasted accelerator links: the only way in when GitHub itself is blocked.
    if (raw.urls !== undefined) {
      const body = engineInstallFromUrlsSchema.parse(raw);
      const job = svc.submitAudiocppEngineInstallFromUrls(body.urls);
      return reply.code(202).send({ job_id: job.id });
    }
    // Validated, not cast: `version` ends up in a GitHub API path and the
    // release it names ends up as a directory — see releaseInstall.ts.
    const body = engineInstallRequestSchema.parse(raw);
    const job = svc.submitAudiocppEngineInstall(body.version, body.backend);
    return reply.code(202).send({ job_id: job.id });
  });

  /** Which known models a folder outside Audream looks like. Read-only: the
   *  connection itself is saved through PATCH /api/settings
   *  (`local_model_dirs`), so there is one place that owns the list. */
  app.post("/api/models/local-links/probe", async (request) => {
    const body = localLinkProbeSchema.parse(request.body ?? {});
    return svc.probeLocalModels(body.dir);
  });

  /** The native engine's own weight package (yue2.cpp). It is not a model, so
   *  it is not in /api/models: it has no loader of its own, and a catalogue row
   *  for it would put something un-runnable in the picker. */
  app.get("/api/models/yue2/native-package", async () => svc.nativePackageStatus());

  app.post("/api/models/yue2/native-package/download", async (request, reply) => {
    const body = nativePackageDownloadSchema.parse(request.body ?? {});
    const job = svc.submitNativePackageDownload(body.urls, body.backbone);
    return reply.code(202).send({ job_id: job.id });
  });

  app.post("/api/models/yue2/native-package/download/abort", async (request, reply) => {
    const body = modelDownloadAbortSchema.parse(request.body ?? {});
    await svc.abortNativePackageDownload(body.remove_partial ?? false);
    return reply.code(204).send();
  });

  /** Delete the package's weights (backbones + VAE), keeping the engine binary. */
  app.delete("/api/models/yue2/native-package", async (_request, reply) => {
    await svc.deleteNativePackage();
    return reply.code(204).send();
  });

  /** The yue2.cpp engine itself: which build is on disk, and what the GitHub
   *  release offers. The installer already ships a Vulkan build, so this is
   *  the update path (and the CUDA build's only route in). */
  app.get<{ Querystring: { refresh?: string } }>("/api/models/yue2/engine", async (request) =>
    svc.yue2EngineStatus(request.query.refresh === "1"),
  );

  app.post("/api/models/yue2/engine/install", async (request, reply) => {
    const body = engineInstallRequestSchema.parse(request.body ?? {});
    const job = svc.submitYue2EngineInstall(body.version, body.backend ?? null);
    return reply.code(202).send({ job_id: job.id });
  });

  /** The acemusic.cpp engine: which builds are on disk and what GitHub publishes. */
  app.get<{ Querystring: { refresh?: string } }>("/api/models/acemusic/engine", async (request) =>
    svc.acemusicEngineStatus(request.query.refresh === "1"),
  );

  app.post("/api/models/acemusic/engine/install", async (request, reply) => {
    const body = engineInstallRequestSchema.parse(request.body ?? {});
    const job = svc.submitAcemusicEngineInstall(body.version, body.backend ?? null);
    return reply.code(202).send({ job_id: job.id });
  });

  /** The LoRA shelf: the curated downloads, the rest as links, what is on disk. */
  app.get("/api/models/lora", async () => svc.loraState());

  app.post("/api/models/lora/install", async (request, reply) => {
    const body = loraInstallRequestSchema.parse(request.body ?? {});
    const job = svc.submitLoraInstall(body.id);
    return reply.code(202).send({ job_id: job.id });
  });

  app.delete<{ Params: { family: string; lora_id: string } }>(
    "/api/models/lora/:family/:lora_id",
    async (request, reply) => {
      const family = request.params.family === "ace" ? "ace" : "yue2";
      if (!svc.removeLora(family, request.params.lora_id)) {
        throw new HttpError(404, "That LoRA is not installed.");
      }
      return reply.code(204).send();
    },
  );

  /** Copy adapters from another studio's folder (YuE2 Studio's, usually). */
  app.post("/api/models/lora/import", async (request, reply) => {
    const body = loraImportRequestSchema.parse(request.body ?? {});
    const job = svc.submitLoraImport(body.from ?? null, body.family ?? "yue2");
    return reply.code(202).send({ job_id: job.id });
  });

  /** 重连: re-read a connected folder and say what is wrong when it is. */
  app.post<{ Params: { model_id: string } }>(
    "/api/models/local-links/:model_id/reconnect",
    async (request) => svc.reconnectLocalModel(request.params.model_id),
  );

  app.get<IdParams>("/api/models/:model_id", async (request) => {
    try {
      return await svc.getModel(request.params.model_id);
    } catch (exc) {
      if (exc instanceof ModelError) throw new HttpError(404, exc.message);
      throw exc;
    }
  });

  /**
   * Per-component precision (MiniMax Music 3): which parts have bytes on disk,
   * and which of them the mix currently uses.
   */
  app.get<IdParams>("/api/models/:model_id/mix", async (request) => {
    try {
      return await svc.modelMix(request.params.model_id);
    } catch (exc) {
      if (exc instanceof ModelError) throw new HttpError(404, exc.message);
      throw exc;
    }
  });

  /** Save the whole mix at once; `{ choice: null }` restores the package precision. */
  app.put<IdParams>("/api/models/:model_id/mix", async (request) => {
    const body = (request.body ?? {}) as { choice?: unknown };
    try {
      return await svc.setModelMix(request.params.model_id, body.choice ?? {});
    } catch (exc) {
      if (exc instanceof ModelError) throw new HttpError(400, exc.message);
      throw exc;
    }
  });

  /** Delete one part's own file, so its chip becomes a download again. */
  app.delete<{ Params: { model_id: string }; Querystring: { key?: string; option?: string } }>(
    "/api/models/:model_id/mix",
    async (request) => {
      const { key, option } = request.query;
      if (!key || !option) throw new HttpError(400, "key and option are required");
      try {
        return await svc.deleteMixComponent(request.params.model_id, key, option);
      } catch (exc) {
        if (exc instanceof ModelError) throw new HttpError(400, exc.message);
        throw exc;
      }
    },
  );

  /** Download part quantisations: one (`key`+`option`) or several (`files`). */
  app.post<IdParams>("/api/models/:model_id/mix/download", async (request, reply) => {
    const body = (request.body ?? {}) as {
      key?: string;
      option?: string;
      files?: { key?: string; option?: string }[];
    };
    const targets = (body.files ?? (body.key && body.option ? [{ key: body.key, option: body.option }] : []))
      .filter((t): t is { key: string; option: string } => Boolean(t.key && t.option));
    if (!targets.length) throw new HttpError(400, "key+option, or files[], are required");
    const job = svc.submitMixDownload(request.params.model_id, targets);
    return reply.code(202).send({ job_id: job.id });
  });

  app.post<IdParams>("/api/models/:model_id/download", async (request, reply) => {
    // ModelError already maps to 400 in the global handler.
    const body = modelDownloadRequestSchema.parse(request.body ?? {});
    const job = svc.submitDownload(request.params.model_id, body.variant ?? undefined);
    return reply.code(202).send({ job_id: job.id });
  });

  /**
   * Stop a download. `remove_partial: false` (the default) is a pause — the
   * unfinished transfer is kept and the next download resumes from it;
   * `true` deletes it, so nothing is left behind.
   */
  app.post<IdParams>("/api/models/:model_id/download/abort", async (request, reply) => {
    const body = modelDownloadAbortSchema.parse(request.body ?? {});
    await svc.abortDownload(request.params.model_id, body.remove_partial ?? false);
    return reply.code(204).send();
  });

  /** Dismiss the remembered failure of this model's last download. */
  app.delete<IdParams>("/api/models/:model_id/download-failure", async (request, reply) => {
    try {
      svc.clearDownloadFailure(request.params.model_id);
    } catch (exc) {
      if (exc instanceof ModelError) throw new HttpError(404, exc.message);
      throw exc;
    }
    return reply.code(204).send();
  });

  app.post<IdParams>("/api/models/:model_id/selftest", async (request) =>
    svc.selfTestModel(request.params.model_id),
  );

  app.post<IdParams>("/api/models/:model_id/load", async (request) =>
    svc.loadModel(request.params.model_id),
  );

  app.post<IdParams>("/api/models/:model_id/unload", async (request) => {
    const info = await svc.unloadModel(request.params.model_id);
    if (info === null) {
      throw new HttpError(404, `Model ${request.params.model_id} is not loaded`);
    }
    return info;
  });

  /** `?variant=<id>` deletes one quantisation; without it every version goes. */
  app.delete<{ Params: { model_id: string }; Querystring: { variant?: string } }>(
    "/api/models/:model_id/weights",
    async (request, reply) => {
      await svc.deleteWeights(request.params.model_id, request.query.variant ?? null);
      return reply.code(204).send();
    },
  );
}
