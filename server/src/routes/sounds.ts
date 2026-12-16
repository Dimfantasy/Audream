/**
 * Library routes: sounds, non-destructive edits and the tag index.
 */

import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import type { FastifyInstance } from "fastify";
import { z } from "zod";

import * as dsp from "../audio/dsp.js";
import { UNSET, type ListSoundsOptions, type UpdateSoundPatch } from "../db.js";
import type { Source } from "../schemas.js";
import { soundEditRequestSchema, soundPatchSchema, soundProcessSchema, understandRequestSchema } from "../schemas.js";
import type { AudreamService } from "../service.js";
import { HttpError, boolQuery, enumQuery, intQuery, listQuery, strQuery } from "./helpers.js";

/** Open the OS file manager with `path` selected, one spawn per platform.
 *  Audream is local-only by design — the server and the browser hitting it
 *  always share a machine — so shelling out here is the same trust boundary
 *  as reading the file off disk in the first place. */
function revealInFileManager(path: string): void {
  const child =
    process.platform === "win32"
      ? spawn("explorer.exe", [`/select,${path}`], { detached: true, stdio: "ignore" })
      : process.platform === "darwin"
        ? spawn("open", ["-R", path], { detached: true, stdio: "ignore" })
        : spawn("xdg-open", [dirname(path)], { detached: true, stdio: "ignore" });
  child.unref();
}

type IdParams = { Params: { sound_id: string } };

/** Refuse anything implausible before it hits the disk. Well past any real
 *  take, small enough that a mis-posted file cannot fill the data directory.
 *
 *  Larger than the server-wide body limit (`helpers.MAX_UPLOAD_BYTES`, sized
 *  for a voice clip) because an imported track or a long take is legitimately
 *  bigger than that. It is applied as this route's own `bodyLimit` — a check
 *  in the handler alone never ran, since the global limit had already
 *  refused anything over it at the parser. */
const MAX_SOUND_UPLOAD_BYTES = 256 * 1024 * 1024;

/** What put a sound in the library via upload. Stored as the sound's `model`,
 *  which the UI reads as a label, so it is a closed set rather than whatever
 *  string a caller sends. */
const uploadSourceSchema = z.enum(["recording", "import", "midi"]).default("recording");

const SOURCES: readonly Source[] = ["app", "api", "mcp"];

/** The filters a list request carries, parsed once so `/api/sounds` and
 *  `/api/tags` cannot drift apart: the tag menu has to count exactly what the
 *  list underneath it would show, or it offers tags with nothing under them. */
function soundFilters(
  raw: Record<string, string | string[] | undefined>,
): ListSoundsOptions {
  // 0 means "not asked for" on both ends: a length filter is a window, and
  // asking for "under 30 seconds" says nothing about where it starts.
  const minDuration = intQuery(raw.min_duration, "min_duration", 0, 0, 86_400);
  const maxDuration = intQuery(raw.max_duration, "max_duration", 0, 0, 86_400);
  return {
    limit: intQuery(raw.limit, "limit", 100, 1, 500),
    offset: intQuery(raw.offset, "offset", 0, 0, Number.MAX_SAFE_INTEGER),
    q: strQuery(raw.q),
    tag: strQuery(raw.tag),
    model: strQuery(raw.model),
    models: listQuery(raw.models),
    favorite: boolQuery(raw.favorite, "favorite"),
    local: boolQuery(raw.local, "local"),
    min_duration: minDuration || undefined,
    max_duration: maxDuration || undefined,
    session_id: strQuery(raw.session_id),
    project_id: strQuery(raw.project_id),
    parent_id: strQuery(raw.parent_id),
    voice_id: strQuery(raw.voice_id),
    source: enumQuery(raw.source, "source", SOURCES),
    category: enumQuery(raw.category, "category", ["voice", "music", "sfx", "story"] as const),
  };
}

export function registerSounds(app: FastifyInstance, svc: AudreamService): void {
  app.get("/api/sounds", async (request) =>
    svc.listSounds(soundFilters(request.query as Record<string, string | string[] | undefined>)),
  );

  app.get<IdParams>("/api/sounds/:sound_id", async (request) => {
    const sound = svc.getSound(request.params.sound_id);
    if (sound === null) throw new HttpError(404, "Sound not found");
    return sound;
  });

  /**
   * The waveform to draw for one take, at detail resolution.
   *
   * Separate from `GET /api/sounds/:id` on purpose: every row carries the 256
   * peaks a list needs, and only the panel that draws a big picture wants the
   * 2048. Measured once by the server and cached on disk (see
   * `AudreamService.soundWaveform`), so opening a take draws from a small JSON
   * file instead of downloading and decoding its audio — which is what the
   * detail view used to do on every visit, and what made a 56 MB take take
   * seconds to show a waveform.
   */
  app.get<IdParams>("/api/sounds/:sound_id/waveform", async (request) => {
    const waveform = await svc.soundWaveform(request.params.sound_id);
    if (waveform === null) throw new HttpError(404, "Sound not found");
    return waveform;
  });

  app.patch<IdParams>("/api/sounds/:sound_id", async (request) => {
    const parsed = soundPatchSchema.parse(request.body);
    const patch: UpdateSoundPatch = {
      name: parsed.name,
      favorite: parsed.favorite,
      tags: parsed.tags,
      // Forward the score only when the client actually sent it: a rename
      // must not look like "score absent" and clear the score (and, with it,
      // the saved replay codes). An explicit null or "" clears it.
      score: hasKey(request.body, "score") ? parsed.score ?? null : undefined,
      // project_id=null is a real target state (unfile it), so it is only
      // forwarded when the client actually sent the field — otherwise a plain
      // rename would silently unfile the sound. Zod collapses "absent" and
      // "explicitly undefined" into the same value, hence the raw-body probe.
      project_id: hasKey(request.body, "project_id") ? parsed.project_id ?? null : UNSET,
    };
    const sound = svc.updateSound(request.params.sound_id, patch);
    if (sound === null) throw new HttpError(404, "Sound not found");
    return sound;
  });

  app.delete<IdParams>("/api/sounds/:sound_id", async (request, reply) => {
    if (!(await svc.deleteSound(request.params.sound_id))) {
      throw new HttpError(404, "Sound not found");
    }
    return reply.code(204).send();
  });

  /** Non-destructive: always creates and returns a new derived sound (see
   *  `Sound.parent_id`) rather than modifying `sound_id`'s audio in place. */
  /**
   * Take audio recorded in the browser into the library — the microphone, on
   * its way to a timeline track.
   *
   * The body is the file itself, as with `/api/voices/upload`, and the WAV
   * parsers registered there cover this route too: content type parsers are
   * per-instance, not per-plugin. Decoded here rather than in the service so a
   * corrupt upload fails as a 400 at the boundary, where the caller can still
   * do something about it.
   */
  app.post("/api/sounds/upload", { bodyLimit: MAX_SOUND_UPLOAD_BYTES }, async (request, reply) => {
    const body = request.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw new HttpError(400, "Expected a WAV file as the request body");
    }
    if (body.length > MAX_SOUND_UPLOAD_BYTES) {
      throw new HttpError(413, "That recording is too large");
    }
    const query = request.query as Record<string, string | string[] | undefined>;
    const name = strQuery(query.name) ?? "Recording";
    const source = uploadSourceSchema.safeParse(strQuery(query.source) ?? undefined);
    if (!source.success) {
      throw new HttpError(422, "Query parameter 'source' must be one of recording, import, midi");
    }
    // Which shelf the file lands on. Optional: a recording made inside the app
    // arrives from a page that already knows (see `category` in the studio),
    // and an old caller that sends nothing still gets a usable sound.
    const category = z
      .enum(["voice", "music", "sfx"])
      .optional()
      .safeParse(strQuery(query.category) ?? undefined);
    if (!category.success) {
      throw new HttpError(422, "Query parameter 'category' must be one of voice, music, sfx");
    }

    // `readWav` takes a path, so the bytes land in a temp file first and only
    // reach the library once they have decoded cleanly.
    const tmp = await mkdtemp(join(tmpdir(), "audream-upload-"));
    try {
      const path = join(tmp, "upload.wav");
      await writeFile(path, body);
      let decoded;
      try {
        decoded = dsp.readWav(path);
      } catch {
        throw new HttpError(400, "That file isn't readable as a WAV.");
      }
      const sound = svc.importSound(decoded.audio, decoded.sampleRate, {
        name,
        source: source.data,
        projectId: strQuery(query.project_id) ?? null,
        category: category.data ?? null,
      });
      return reply.code(201).send(sound);
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  });

  app.post<IdParams>("/api/sounds/:sound_id/edit", async (request, reply) => {
    const req = soundEditRequestSchema.parse(request.body);
    const sound = svc.editSound(request.params.sound_id, req);
    if (sound === null) throw new HttpError(404, "Sound not found");
    return reply.code(201).send(sound);
  });

  /**
   * 音频处理：把勾选的处理跑一遍，写成预览文件，**不**建库记录。
   *
   * 详情页过去每个按钮各生成一个新声音（一个降噪就多一条"分轨"），于是处理
   * 一次就多几行。现在一次处理只有一个请求，结果先落在 `<cache>/previews/`，
   * 听完再决定保存还是丢弃 —— 见 `saveProcessPreview`。
   */
  app.post<IdParams>("/api/sounds/:sound_id/process", async (request, reply) => {
    const { ops } = soundProcessSchema.parse(request.body);
    const preview = svc.processPreview(request.params.sound_id, ops);
    if (preview === null) throw new HttpError(404, "Sound not found");
    return reply.code(201).send(preview);
  });

  /** Keep the preview: it becomes a new take in the library, byte for byte. */
  app.post<{ Params: { sound_id: string; token: string } }>(
    "/api/sounds/:sound_id/process/:token/save",
    async (request, reply) => {
      const sound = svc.saveProcessPreview(request.params.sound_id, request.params.token);
      if (sound === null) throw new HttpError(404, "Sound not found");
      return reply.code(201).send(sound);
    },
  );

  /** Throw a preview away — the dialog's 丢弃, and what closing it does. */
  app.delete<{ Params: { token: string } }>("/api/previews/:token", async (request) => {
    return { removed: svc.discardProcessPreview(request.params.token) };
  });

  /**
   * 音频起谱：把这条声音交给 SheetSage2（audio.cpp 的 midi 任务），回一份 ABC。
   *
   * 带 `start_s`/`end_s` 时只读那一段，结果作为「段落乐谱」存进
   * `sound_scores`（一条声音最多三条）；不带就读整首，同样存一条。存下来
   * 是为了详情页和侧栏都能一直看到它，而不是关掉对话框就没了。
   */
  app.post<IdParams>("/api/sounds/:sound_id/score", async (request, reply) => {
    if (svc.getSound(request.params.sound_id) === null) {
      throw new HttpError(404, "Sound not found");
    }
    const body = (request.body ?? {}) as { start_s?: unknown; end_s?: unknown };
    const start = typeof body.start_s === "number" ? body.start_s : null;
    const end = typeof body.end_s === "number" ? body.end_s : null;
    if ((start === null) !== (end === null)) {
      throw new HttpError(422, "Give both start_s and end_s, or neither.");
    }
    if (start !== null && end !== null && (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)) {
      throw new HttpError(422, "The range has to end after it starts.");
    }
    const job = svc.submitScoreTranscription(
      request.params.sound_id,
      start !== null && end !== null ? { start_s: start, end_s: end } : null,
    );
    return reply.code(202).send({ job_id: job.id });
  });

  /**
   * Is the listener installed, and will it run on the GPU?
   *
   * The dialog asks this when it opens: "CPU" and "GPU" are ten-times
   * different waits, and a progress bar paced for the CPU build on a CUDA
   * machine sits at 3% for a job that finished in twelve seconds.
   */
  app.get("/api/sounds/understand/capability", async () => svc.captionCapability());

  /**
   * 音频理解：让 MOSS-Music 听一遍这条声音。
   *
   * `prose` 出风格/编制/情绪/制作的描述，`lyrics` 转歌词。走独立运行时（HOT-Step
   * 的 ace-caption），不是 audio.cpp 的模型家族，所以和起谱一样是个插件权重。
   */
  app.post<IdParams>("/api/sounds/:sound_id/understand", async (request, reply) => {
    const req = understandRequestSchema.parse(request.body ?? {});
    if (svc.getSound(request.params.sound_id) === null) {
      throw new HttpError(404, "Sound not found");
    }
    const job = svc.submitCaption(request.params.sound_id, {
      mode: req.mode,
      prompt: req.prompt ?? null,
      start_s: req.start_s,
      end_s: req.end_s ?? null,
    });
    return reply.code(202).send({ job_id: job.id });
  });

  /** 删掉一条段落乐谱（整首那份 `sounds.score` 不在这条路上，删不了）。 */
  app.delete<{ Params: { sound_id: string; score_id: string } }>(
    "/api/sounds/:sound_id/scores/:score_id",
    async (request, reply) => {
      const removed = svc.deleteSoundScore(request.params.sound_id, request.params.score_id);
      if (!removed) throw new HttpError(404, "Score not found");
      return reply.code(204).send();
    },
  );

  /** 合轨：把选中的几条声音从 0 秒叠成一条新声音。 */
  app.post("/api/sounds/merge", async (request, reply) => {
    const body = (request.body ?? {}) as { ids?: unknown; name?: unknown; project_id?: unknown };
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
    const name = typeof body.name === "string" ? body.name : null;
    // The project the Library was showing, if any: the merged sound is filed
    // there instead of needing a second step.
    const projectId = typeof body.project_id === "string" ? body.project_id : null;
    const sound = svc.mergeSounds(ids, name, projectId);
    return reply.code(201).send(sound);
  });


  /** Reveal the WAV on disk in the OS file manager — Explorer, Finder, or
   *  whatever the desktop's default is on Linux. Only meaningful because
   *  Audream never leaves the machine it runs on. */
  app.post<IdParams>("/api/sounds/:sound_id/reveal", async (request, reply) => {
    const path = svc.absolutePath(request.params.sound_id);
    if (path === null) throw new HttpError(404, "Sound not found");
    revealInFileManager(path);
    return reply.code(204).send();
  });

  // Counts within whatever scope the same query asks for: the Library sends
  // its shelf, project and favourite filters, so a tag in the menu always has
  // sounds under it on the page behind the menu.
  app.get("/api/tags", async (request) =>
    svc.listTags(soundFilters(request.query as Record<string, string | string[] | undefined>)),
  );
}

function hasKey(body: unknown, key: string): boolean {
  return typeof body === "object" && body !== null && key in body;
}
