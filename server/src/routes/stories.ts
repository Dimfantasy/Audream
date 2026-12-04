/**
 * Story routes.
 *
 * A story is a script that stays: ordered lines that each know where they read
 * in the script and where they sit in time. Sessions already group a run of
 * generations, but a session is a log — you don't rearrange one. A story is a
 * document, so it gets its own resource with its own child collection rather
 * than being expressed as a session with extra fields.
 *
 * Two things here are deliberately jobs rather than plain calls: speaking a
 * line and exporting the mixdown. Both take real time, and routing them
 * through the same queue as every other generation means the client shows
 * progress with the machinery it already has instead of a second convention
 * for "slow request".
 */

import type { FastifyInstance } from "fastify";
import { createReadStream, createWriteStream, statSync } from "node:fs";
import { rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";

import {
  segmentCreateSchema,
  segmentGenerateSchema,
  segmentPatchSchema,
  segmentReorderSchema,
  segmentSplitSchema,
  storyFromSoundSchema,
  studioReplySchema,
  storyPatchSchema,
  storyVideoPatchSchema,
  storyVideoSpriteSchema,
  trackPatchSchema,
  type Story,
} from "../schemas.js";
import type { AudreamService } from "../service.js";
import type { StoryEvent } from "../story-hub.js";
import { HttpError, intQuery, strQuery, streamSse } from "./helpers.js";
import { disposition, parseRange } from "./files.js";

type StoryParams = { Params: { story_id: string } };
type SegmentParams = { Params: { story_id: string; segment_id: string } };
type TrackParams = { Params: { story_id: string; track_index: string } };

function hasKey(body: unknown, key: string): boolean {
  return typeof body === "object" && body !== null && key in body;
}

/**
 * The types a reference video may arrive as, and the extension each one lands
 * under. A closed set on purpose: the extension decides the Content-Type the
 * player is served with, so it has to be something this map can answer.
 */
const VIDEO_TYPES: Record<string, { ext: string; mime: string }> = {
  mp4: { ext: "mp4", mime: "video/mp4" },
  m4v: { ext: "m4v", mime: "video/mp4" },
  webm: { ext: "webm", mime: "video/webm" },
  mov: { ext: "mov", mime: "video/quicktime" },
  ogv: { ext: "ogv", mime: "video/ogg" },
  mkv: { ext: "mkv", mime: "video/x-matroska" },
  avi: { ext: "avi", mime: "video/x-msvideo" },
};

/** The upload's own type when the browser named one it knows, else the
 *  extension on the file name, else mp4 — every WebView2 plays that. */
function videoKindOf(mime: string | undefined, name: string | null): { ext: string; mime: string } {
  const byMime = mime ? Object.values(VIDEO_TYPES).find((v) => v.mime === mime) : undefined;
  if (byMime) return byMime;
  const ext = (name ?? "").toLowerCase().match(/\.([a-z0-9]{2,4})$/)?.[1];
  if (ext && VIDEO_TYPES[ext]) return VIDEO_TYPES[ext];
  return VIDEO_TYPES.mp4!;
}

function videoMimeFor(filename: string): string {
  const ext = extname(filename).slice(1).toLowerCase();
  return VIDEO_TYPES[ext]?.mime ?? "video/mp4";
}

/** Well past any film someone would cut against, and a hard stop rather than
 *  a number to argue with: uploads stream to disk, so the ceiling is disk
 *  space, and this is where "that is not a video, that is your Downloads
 *  folder" begins. */
const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024;

export function registerStories(app: FastifyInstance, svc: AudreamService): void {
  /**
   * Reference videos arrive as the raw request body, like a voice clip.
   *
   * Streamed straight to a temp file instead of buffered: a film is hundreds
   * of megabytes, and buffering one is a memory spike the rest of the app
   * would feel. The route renames the temp file into `media/` once the size
   * and type check out, so a refused upload never leaves anything behind that
   * a later request could serve.
   */
  const tempOf = (): string => join(svc.config.paths.media, `.upload-${randomUUID()}`);
  // Deduped by mime: `mp4` and `m4v` are the same type to the wire, and Fastify
  // refuses a second parser for a type it already has.
  for (const mime of new Set(Object.values(VIDEO_TYPES).map((kind) => kind.mime))) {
    app.addContentTypeParser(mime, (request, payload, done) => {
      const declared = Number(request.headers["content-length"] ?? "0");
      if (Number.isFinite(declared) && declared > MAX_VIDEO_BYTES) {
        done(new HttpError(413, "That video is larger than 4 GB."), undefined);
        return;
      }
      const path = tempOf();
      pipeline(payload, createWriteStream(path)).then(
        () => done(null, path),
        (err: unknown) => {
          void unlink(path).catch(() => {});
          done(err as Error, undefined);
        },
      );
    });
  }

  app.get("/api/stories", async (request) => {
    const query = request.query as Record<string, string | string[] | undefined>;
    // With timelines: this list is the studio's shelf, and every card on it
    // draws the story's arrangement as its thumbnail.
    return svc.listStories(intQuery(query.limit, "limit", 50, 1, 200), true);
  });

  app.post("/api/stories", async (request, reply) => {
    const patch = request.body == null ? null : storyPatchSchema.parse(request.body);
    return reply
      .code(201)
      .send(
        svc.createStory(patch?.title ?? null, patch?.project_id ?? null, patch?.builder ?? "script"),
      );
  });

  app.get<StoryParams>("/api/stories/:story_id", async (request) => {
    const story = svc.getStory(request.params.story_id);
    if (story === null) throw new HttpError(404, "Story not found");
    return story;
  });

  app.patch<StoryParams>("/api/stories/:story_id", async (request) => {
    const patch = storyPatchSchema.parse(request.body ?? {});
    const hasTitle = hasKey(request.body, "title");
    const hasProject = hasKey(request.body, "project_id");
    const hasOptions = hasKey(request.body, "request_options");
    if (!hasTitle && !hasProject && !hasOptions) throw new HttpError(422, "Nothing to update");
    const id = request.params.story_id;
    let story: Story | null = null;
    if (hasTitle) {
      story = svc.renameStory(id, patch.title!); // min_length enforced by the schema
      if (story === null) throw new HttpError(404, "Story not found");
    }
    if (hasProject) {
      // Sent-at-all rather than truthy: null is a real target state (unfile).
      story = svc.setStoryProject(id, patch.project_id ?? null);
      if (story === null) throw new HttpError(404, "Story not found");
    }
    if (hasOptions) {
      // `{}` is a real target state too — it puts every line back on the
      // model's own defaults.
      story = svc.setStoryOptions(id, patch.request_options ?? {});
      if (story === null) throw new HttpError(404, "Story not found");
    }
    return story!;
  });

  /**
   * Delete a story. `?delete_sounds=true` takes its generated audio with it;
   * by default the audio stays in the library, just no longer part of a story.
   * Which is right depends on whether you're throwing away a draft or clearing
   * out a finished piece, so it's the caller's call rather than the schema's.
   */
  app.delete<StoryParams>("/api/stories/:story_id", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    const deleteSounds = query.delete_sounds === "true" || query.delete_sounds === "1";
    if (!(await svc.deleteStory(request.params.story_id, deleteSounds))) {
      throw new HttpError(404, "Story not found");
    }
    return reply.code(204).send();
  });


  /* ------------------------------------------------------------ the video */

  /**
   * Attach or replace the story's reference video. Body is the file itself.
   *
   * The browser sends the numbers the timeline needs along with it — length,
   * width and height, read off a `<video>` element before the upload — because
   * the server has no decoder and does not want one: the same browser that
   * will play it is the only thing that can say how long it is.
   */
  app.post<{ Params: { story_id: string } }>(
    "/api/stories/:story_id/video",
    { bodyLimit: MAX_VIDEO_BYTES },
    async (request, reply) => {
      const storyId = request.params.story_id;
      if (svc.getStory(storyId) === null) throw new HttpError(404, "Story not found");
      // The parser above turns the body into a path; anything else (a JSON
      // body from some other client) is not an upload.
      const temp = request.body;
      if (typeof temp !== "string") {
        throw new HttpError(400, "Expected a video file as the request body");
      }
      const query = (request.query ?? {}) as Record<string, string | undefined>;
      let moved = false;
      try {
        const size = statSync(temp).size;
        if (size === 0) throw new HttpError(400, "That upload is empty.");
        if (size > MAX_VIDEO_BYTES) throw new HttpError(413, "That video is larger than 4 GB.");
        const name =
          strQuery(query.name)?.slice(0, 200).trim() || "Reference video";
        const kind = videoKindOf(request.headers["content-type"], name);
        const filename = `${randomUUID()}.${kind.ext}`;
        await rename(temp, join(svc.config.paths.media, filename));
        moved = true;
        const number = (raw: string | undefined): number => {
          const n = Number(raw);
          return Number.isFinite(n) && n >= 0 ? n : 0;
        };
        svc.setStoryVideo(storyId, {
          filename,
          name,
          durationS: number(query.duration),
          width: number(query.width),
          height: number(query.height),
        });
        return reply.code(201).send(svc.getStory(storyId));
      } finally {
        if (!moved) await unlink(temp).catch(() => {});
      }
    },
  );

  /**
   * The video itself, with byte ranges.
   *
   * Ranges are what make a video scrub: a `<video>` reads the header, seeks to
   * wherever you jumped and asks for just that part, and without a 206 the
   * player downloads the whole file before the first frame appears.
   */
  app.get<StoryParams>("/api/stories/:story_id/video", async (request, reply) => {
    const video = svc.getStoryVideo(request.params.story_id);
    if (video === null) throw new HttpError(404, "This story has no video");
    const src = join(svc.config.paths.media, video.filename);
    let size: number;
    try {
      const stat = statSync(src);
      if (!stat.isFile()) throw new Error("not a file");
      size = stat.size;
    } catch {
      throw new HttpError(404, "The video file is missing");
    }
    reply
      .header("Content-Type", videoMimeFor(video.filename))
      .header("Accept-Ranges", "bytes")
      // Private: it is one story's own file, and the name is a fresh UUID per
      // import, so a cached copy can never outlive the video it belongs to.
      .header("Cache-Control", "private, max-age=86400");
    const range = parseRange(request.headers.range, size);
    if (range === "unsatisfiable") {
      return reply.code(416).header("Content-Range", `bytes */${size}`).send();
    }
    if (range) {
      return reply
        .code(206)
        .header("Content-Range", `bytes ${range.start}-${range.end}/${size}`)
        .header("Content-Length", range.end - range.start + 1)
        .send(createReadStream(src, { start: range.start, end: range.end }));
    }
    return reply.header("Content-Length", size).send(createReadStream(src));
  });

  /** The contact sheet the browser sampled from the video, as PNG bytes in a
   *  JSON envelope — one decode, then the band draws instantly after every
   *  reload instead of seeking the file again. */
  app.post<StoryParams>("/api/stories/:story_id/video/sprite", async (request) => {
    const body = storyVideoSpriteSchema.parse(request.body);
    const png = Buffer.from(body.png, "base64");
    if (png.length === 0 || png.length > 32 * 1024 * 1024) {
      throw new HttpError(413, "That contact sheet is not a usable size");
    }
    await svc.setStoryVideoSprite(request.params.story_id, png, {
      frames: body.frames,
      width: body.width,
      height: body.height,
    });
    return svc.getStory(request.params.story_id);
  });

  app.get<StoryParams>("/api/stories/:story_id/video/sprite", async (request, reply) => {
    const video = svc.getStoryVideo(request.params.story_id);
    if (video === null || !video.sprite) throw new HttpError(404, "No contact sheet");
    const src = join(svc.config.paths.media, video.sprite);
    try {
      if (!statSync(src).isFile()) throw new Error("not a file");
    } catch {
      throw new HttpError(404, "No contact sheet");
    }
    return reply
      .header("Content-Type", "image/png")
      .header("Content-Length", statSync(src).size)
      .header("Cache-Control", "private, max-age=86400")
      .send(createReadStream(src));
  });

  /** Trim, or move where the band starts. Clamped server-side — see
   *  `AudreamService.updateStoryVideo`. */
  app.patch<StoryParams>("/api/stories/:story_id/video", async (request) => {
    if (svc.getStory(request.params.story_id) === null) {
      throw new HttpError(404, "Story not found");
    }
    const patch = storyVideoPatchSchema.parse(request.body ?? {});
    if (Object.keys(patch).length === 0) throw new HttpError(422, "Nothing to update");
    svc.updateStoryVideo(request.params.story_id, patch);
    return svc.getStory(request.params.story_id);
  });

  app.delete<StoryParams>("/api/stories/:story_id/video", async (request, reply) => {
    if (!(await svc.deleteStoryVideo(request.params.story_id))) {
      throw new HttpError(404, "This story has no video");
    }
    return reply.code(204).send();
  });

  /**
   * Export the film: the story's mixdown laid onto the reference video.
   *
   * A job, not a request, because muxing a feature-length film takes minutes.
   * The answer is `{ job_id }` and the file is fetched from the GET below once
   * the job is done — the same shape the library export uses, so the studio's
   * job machinery already knows how to follow it.
   */
  app.post<StoryParams>("/api/stories/:story_id/video/export", async (request, reply) => {
    const job = svc.submitVideoExport(request.params.story_id);
    return reply.code(202).send({ job_id: job.id });
  });

  /** The written film, as a download. 404 until the job has produced one. */
  app.get<StoryParams>("/api/stories/:story_id/video/export", async (request, reply) => {
    const film = svc.storyFilm(request.params.story_id);
    if (film === null) throw new HttpError(404, "No film has been exported for this story yet");
    const size = statSync(film.path).size;
    return reply
      .header("Content-Type", "video/mp4")
      .header("Content-Length", size)
      .header("Cache-Control", "no-store")
      .header("Content-Disposition", disposition(film.name))
      .send(createReadStream(film.path));
  });


  /**
   * Build a story from an existing library sound. With `separate`, the sound is
   * split into stems first and each lands on its own track — the studio's way
   * of opening something mixed back up into its parts.
   */
  app.post("/api/stories/from-sound", async (request, reply) => {
    const body = storyFromSoundSchema.parse(request.body);
    const job = svc.submitStoryFromSound(body.sound_id, {
      separate: body.separate,
      model: body.model ?? null,
      stems: body.stems ?? null,
    });
    return reply.code(202).send({ job_id: job.id });
  });



  /**
   * Live view of one story: what changed, and whether an agent is mid-work.
   *
   * The studio holds this open while a story is on screen, so a script an
   * agent is writing over MCP appears as it is written rather than on the next
   * refresh. The first frame carries current agent activity, since a client
   * that connects mid-call would otherwise not know until the agent finished.
   */
  app.get<StoryParams & { Querystring: { answer?: string } }>(
    "/api/stories/:story_id/events",
    async (request, reply) => {
    const storyId = request.params.story_id;
    if (svc.getStory(storyId) === null) throw new HttpError(404, "Story not found");
    // `answer=1` is a mounted studio saying it can be asked things: its live
    // state, and to apply edits through its own handlers. See
    // `StoryHub.ask` and the `soundbox.studio_*` MCP tools.
    const answers = request.query.answer === "1";
    const queue = svc.stories.subscribe(storyId, { answers });
    await streamSse(request, reply, queue, {
      initial: (): StoryEvent[] => {
        const now = svc.stories.activity(storyId);
        return [
          { type: "agent", active: now.active, label: now.label ?? "", count: now.count },
        ];
      },
      cleanup: () => svc.stories.unsubscribe(storyId, queue),
    });
    },
  );

  /**
   * The studio's answer to a request it was sent down its event stream.
   * 404 when there is no such request any more — it timed out, or another
   * reply got there first — which tells the page to drop it quietly.
   */
  app.post<{ Params: { story_id: string; request_id: string } }>(
    "/api/stories/:story_id/studio/replies/:request_id",
    async (request, reply) => {
      const body = studioReplySchema.parse(request.body ?? {});
      const ok = svc.stories.answer(request.params.story_id, request.params.request_id, {
        ok: body.ok,
        result: body.result,
        error: body.error ?? null,
      });
      if (!ok) throw new HttpError(404, "No such studio request");
      return reply.code(204).send();
    },
  );

  /* ---------------------------------------------------------------- tracks */

  app.get<StoryParams>("/api/stories/:story_id/tracks", async (request) => {
    if (svc.getStory(request.params.story_id) === null) {
      throw new HttpError(404, "Story not found");
    }
    return svc.listTracks(request.params.story_id);
  });

  /** Upsert: a track's first setting is also its row's creation, so there is
   *  nothing to POST first. */
  app.patch<TrackParams>("/api/stories/:story_id/tracks/:track_index", async (request) => {
    const patch = trackPatchSchema.parse(request.body ?? {});
    const index = Number(request.params.track_index);
    if (!Number.isInteger(index)) throw new HttpError(422, "track_index must be an integer");
    const track = svc.updateTrack(request.params.story_id, index, patch);
    if (track === null) throw new HttpError(404, "Story not found");
    return track;
  });

  /** Removes the lane and the clips on it — see `Database.deleteTrack` for why
   *  the audio goes too. Lanes above slide down. */
  app.delete<TrackParams>("/api/stories/:story_id/tracks/:track_index", async (request) => {
    const index = Number(request.params.track_index);
    if (!Number.isInteger(index)) throw new HttpError(422, "track_index must be an integer");
    const removed = svc.deleteTrack(request.params.story_id, index);
    if (removed === null) throw new HttpError(404, "Story not found");
    return { removed_clips: removed };
  });

  /* -------------------------------------------------------------- segments */

  app.get<StoryParams>("/api/stories/:story_id/segments", async (request) => {
    if (svc.getStory(request.params.story_id) === null) {
      throw new HttpError(404, "Story not found");
    }
    return svc.listSegments(request.params.story_id);
  });

  app.post<StoryParams>("/api/stories/:story_id/segments", async (request, reply) => {
    if (svc.getStory(request.params.story_id) === null) {
      throw new HttpError(404, "Story not found");
    }
    const body = segmentCreateSchema.parse(request.body ?? {});
    return reply.code(201).send(svc.createSegment(request.params.story_id, body));
  });

  /** Reorder is registered before the `:segment_id` routes so "reorder" is not
   *  swallowed as a segment id. */
  app.put<StoryParams>("/api/stories/:story_id/segments/reorder", async (request) => {
    if (svc.getStory(request.params.story_id) === null) {
      throw new HttpError(404, "Story not found");
    }
    const body = segmentReorderSchema.parse(request.body);
    if (!svc.reorderSegments(request.params.story_id, body.segment_ids)) {
      // The client sent an order for a set of lines that no longer matches the
      // story — usually another tab added or deleted one. Refusing beats
      // applying half of it.
      throw new HttpError(409, "That ordering doesn't match this story's lines any more");
    }
    return svc.listSegments(request.params.story_id);
  });

  app.patch<SegmentParams>("/api/stories/:story_id/segments/:segment_id", async (request) => {
    const patch = segmentPatchSchema.parse(request.body ?? {});
    const segment = svc.updateSegment(request.params.segment_id, patch);
    if (segment === null) throw new HttpError(404, "Line not found");
    return segment;
  });

  app.delete<SegmentParams>(
    "/api/stories/:story_id/segments/:segment_id",
    async (request, reply) => {
      if (!svc.deleteSegment(request.params.segment_id)) {
        throw new HttpError(404, "Line not found");
      }
      return reply.code(204).send();
    },
  );

  app.post<SegmentParams>(
    "/api/stories/:story_id/segments/:segment_id/generate",
    async (request, reply) => {
      const body = segmentGenerateSchema.parse(request.body);
      const job = svc.submitSegmentGenerate(request.params.segment_id, body);
      return reply.code(202).send({ job_id: job.id });
    },
  );

  app.post<SegmentParams>(
    "/api/stories/:story_id/segments/:segment_id/split",
    async (request) => {
      const body = segmentSplitSchema.parse(request.body);
      const halves = svc.splitSegment(request.params.segment_id, body.at_s);
      if (halves === null) throw new HttpError(404, "Line not found");
      return halves;
    },
  );

  app.post<StoryParams>("/api/stories/:story_id/export", async (request, reply) => {
    const job = svc.submitStoryExport(request.params.story_id);
    return reply.code(202).send({ job_id: job.id });
  });
}
