/**
 * A story's reference video.
 *
 * Three things are worth pinning down here. The bytes have to survive the trip
 * (the body is streamed to a temp file and renamed, so a failure at any point
 * must leave nothing behind), ranges have to work (a `<video>` that cannot
 * seek is a video you watch from the beginning every time), and the trim has
 * to be clamped on the server rather than trusted from a drag — a band whose
 * out-point is past the end of the file is a timeline that runs on into
 * nothing.
 */

import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { Config } from "../src/config.js";
import { Database } from "../src/db.js";
import { filmArgs, findFfmpeg, resetFfmpegCache } from "../src/audio/ffmpeg.js";
import type { Story, StoryVideo } from "../src/schemas.js";

/** Not a real MP4: the server never looks inside one, and what is being tested
 *  is the byte path, not a decoder. 20 distinctive bytes so a range reply is
 *  obviously the right slice. */
const BYTES = Buffer.from("0123456789abcdefghij", "utf-8");

/** The header the app sends on every call, and the one the server wants on a
 *  mutating request that carries no body: without it a DELETE looks exactly
 *  like a cross-site form's and is refused. */
const CSRF = { "x-audream": "1" };

let app: FastifyInstance;
let dataDir: string;
let storyId: string;

const media = () => app.audream.config.paths.media;

async function makeStory(): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/stories", payload: {} });
  expect(res.statusCode).toBe(201);
  return (res.json() as Story).id;
}

/** Upload, with the numbers the browser reads off a `<video>` before sending. */
async function upload(
  meta: { duration?: string; width?: string; height?: string; name?: string } = {},
  bytes: Buffer = BYTES,
) {
  const query = new URLSearchParams({
    name: meta.name ?? "reference.mp4",
    duration: meta.duration ?? "12.5",
    width: meta.width ?? "1920",
    height: meta.height ?? "1080",
  });
  return app.inject({
    method: "POST",
    url: `/api/stories/${storyId}/video?${query.toString()}`,
    payload: bytes,
    headers: { "content-type": "video/mp4" },
  });
}

const videoOf = (story: Story): StoryVideo => {
  expect(story.video).toBeTruthy();
  return story.video as StoryVideo;
};

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "audream-story-video-"));
  app = buildApp(new Config(dataDir), { serveUi: false });
  await app.ready();
  storyId = await makeStory();
});

afterEach(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe("POST /api/stories/:id/video", () => {
  it("stores the file and returns the story with the numbers that were sent", async () => {
    const res = await upload();
    expect(res.statusCode).toBe(201);
    const story = res.json() as Story;
    const video = videoOf(story);
    expect(video.name).toBe("reference.mp4");
    expect(video.duration_s).toBe(12.5);
    expect(video.width).toBe(1920);
    expect(video.height).toBe(1080);
    // Nothing trimmed yet: the whole file plays from the top of the timeline.
    expect(video.start_s).toBe(0);
    expect(video.in_s).toBe(0);
    expect(video.out_s).toBe(12.5);
    expect(video.filename).toMatch(/\.mp4$/);
    // The uploaded bytes are where the row says they are, and no temp file was
    // left beside them.
    const stored = await stat(join(media(), video.filename));
    expect(stored.size).toBe(BYTES.length);
    expect((await readdir(media())).filter((f) => f.startsWith(".upload-"))).toEqual([]);
  });

  it("replaces the previous video and deletes its file", async () => {
    const first = videoOf((await upload()).json() as Story);
    const second = videoOf(
      (await upload({ name: "cut2.mp4", duration: "30" }, Buffer.from("second"))).json() as Story,
    );
    expect(second.filename).not.toBe(first.filename);
    expect(second.duration_s).toBe(30);
    await expect(stat(join(media(), first.filename))).rejects.toThrow();
    expect(await readdir(media())).toEqual([second.filename]);
  });

  it("refuses an unknown story and an empty upload", async () => {
    const missing = await app.inject({
      method: "POST",
      url: "/api/stories/nope/video?name=x.mp4&duration=1",
      payload: BYTES,
      headers: { "content-type": "video/mp4" },
    });
    expect(missing.statusCode).toBe(404);

    const empty = await upload({}, Buffer.alloc(0));
    expect(empty.statusCode).toBe(400);
  });

  it("takes the extension from the file name when the type is generic", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/stories/${storyId}/video?name=take.webm&duration=4&width=640&height=360`,
      payload: BYTES,
      headers: { "content-type": "video/webm" },
    });
    expect(res.statusCode).toBe(201);
    expect(videoOf(res.json() as Story).filename).toMatch(/\.webm$/);
  });
});

describe("GET /api/stories/:id/video", () => {
  it("serves the bytes, and serves a range as a 206", async () => {
    const video = videoOf((await upload()).json() as Story);

    const whole = await app.inject({ method: "GET", url: `/api/stories/${storyId}/video` });
    expect(whole.statusCode).toBe(200);
    expect(whole.headers["content-type"]).toBe("video/mp4");
    expect(whole.headers["accept-ranges"]).toBe("bytes");
    expect(whole.headers["content-length"]).toBe(String(BYTES.length));
    expect(whole.rawPayload.toString("utf-8")).toBe(BYTES.toString("utf-8"));

    const part = await app.inject({
      method: "GET",
      url: `/api/stories/${storyId}/video`,
      headers: { range: "bytes=5-9" },
    });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe(`bytes 5-9/${BYTES.length}`);
    expect(part.rawPayload.toString("utf-8")).toBe("56789");

    const past = await app.inject({
      method: "GET",
      url: `/api/stories/${storyId}/video`,
      headers: { range: "bytes=999-" },
    });
    expect(past.statusCode).toBe(416);
    expect(video.filename).toBeTruthy();
  });

  it("404s when the story has no video", async () => {
    const res = await app.inject({ method: "GET", url: `/api/stories/${storyId}/video` });
    expect(res.statusCode).toBe(404);
  });
});

describe("PATCH /api/stories/:id/video", () => {
  it("trims and moves the band", async () => {
    await upload();
    const res = await app.inject({
      method: "PATCH",
      url: `/api/stories/${storyId}/video`,
      payload: { start_s: 3.5, in_s: 2, out_s: 9 },
    });
    expect(res.statusCode).toBe(200);
    const video = videoOf(res.json() as Story);
    expect(video.start_s).toBe(3.5);
    expect(video.in_s).toBe(2);
    expect(video.out_s).toBe(9);
  });

  it("clamps a drag past the ends of the file instead of refusing it", async () => {
    await upload();
    const past = videoOf(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/stories/${storyId}/video`,
          payload: { in_s: 40, out_s: 60 },
        })
      ).json() as Story,
    );
    // in_s is pulled back to leave the minimum span, and out_s to the file's end.
    expect(past.in_s).toBeLessThan(12.5);
    expect(past.out_s).toBe(12.5);

    const inverted = videoOf(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/stories/${storyId}/video`,
          payload: { in_s: 5, out_s: 1 },
        })
      ).json() as Story,
    );
    expect(inverted.in_s).toBe(5);
    expect(inverted.out_s).toBeGreaterThan(5);
  });

  it("refuses an empty patch and a story with no video", async () => {
    await upload();
    const empty = await app.inject({
      method: "PATCH",
      url: `/api/stories/${storyId}/video`,
      payload: {},
    });
    expect(empty.statusCode).toBe(422);

    const other = await makeStory();
    const none = await app.inject({
      method: "PATCH",
      url: `/api/stories/${other}/video`,
      payload: { in_s: 1 },
    });
    expect(none.statusCode).toBe(400);
  });
});

describe("the contact sheet", () => {
  it("round-trips a PNG and is cleared when the video is replaced", async () => {
    await upload();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const posted = await app.inject({
      method: "POST",
      url: `/api/stories/${storyId}/video/sprite`,
      payload: { png: png.toString("base64"), frames: 6, width: 160, height: 90 },
    });
    expect(posted.statusCode).toBe(200);
    const video = videoOf(posted.json() as Story);
    expect(video.sprite).toMatch(/\.sprite\.png$/);
    expect(video.sprite_frames).toBe(6);

    const got = await app.inject({
      method: "GET",
      url: `/api/stories/${storyId}/video/sprite`,
    });
    expect(got.statusCode).toBe(200);
    expect(got.headers["content-type"]).toBe("image/png");
    expect(got.rawPayload.equals(png)).toBe(true);

    // A different video has different frames: the old sheet must not survive
    // and be drawn against material it was never sampled from.
    const replaced = videoOf((await upload({ name: "new.mp4" })).json() as Story);
    expect(replaced.sprite).toBeNull();
    expect(replaced.sprite_frames).toBe(0);
    const gone = await app.inject({
      method: "GET",
      url: `/api/stories/${storyId}/video/sprite`,
    });
    expect(gone.statusCode).toBe(404);
  });
});

describe("DELETE", () => {
  it("removes the row, the file and the contact sheet", async () => {
    const video = videoOf((await upload()).json() as Story);
    await app.inject({
      method: "POST",
      url: `/api/stories/${storyId}/video/sprite`,
      payload: { png: Buffer.from("x").toString("base64"), frames: 1, width: 1, height: 1 },
    });
    const trimmed = videoOf(
      (await app.inject({ method: "GET", url: `/api/stories/${storyId}` })).json() as Story,
    );

    const res = await app.inject({
      method: "DELETE",
      url: `/api/stories/${storyId}/video`,
      headers: CSRF,
    });
    expect(res.statusCode).toBe(204);
    await expect(stat(join(media(), video.filename))).rejects.toThrow();
    if (trimmed.sprite) await expect(stat(join(media(), trimmed.sprite))).rejects.toThrow();
    expect(await readdir(media())).toEqual([]);

    const again = await app.inject({
      method: "DELETE",
      url: `/api/stories/${storyId}/video`,
      headers: CSRF,
    });
    expect(again.statusCode).toBe(404);
    const story = (await app.inject({ method: "GET", url: `/api/stories/${storyId}` }))
      .json() as Story;
    expect(story.video).toBeNull();
  });

  it("goes with the story", async () => {
    const video = videoOf((await upload()).json() as Story);
    const res = await app.inject({
      method: "DELETE",
      url: `/api/stories/${storyId}`,
      headers: CSRF,
    });
    expect(res.statusCode).toBe(204);
    await expect(stat(join(media(), video.filename))).rejects.toThrow();
  });
});

describe("exporting the film", () => {
  it("refuses a story with no video, and one with no film written yet", async () => {
    const none = await app.inject({
      method: "POST",
      url: `/api/stories/${storyId}/video/export`,
      headers: CSRF,
    });
    expect(none.statusCode).toBe(400);
    expect(none.json().detail).toMatch(/no video/i);

    await upload();
    const missing = await app.inject({ method: "GET", url: `/api/stories/${storyId}/video/export` });
    expect(missing.statusCode).toBe(404);
  });

  it("serves the written film as a download, and drops it with the video", async () => {
    const video = videoOf((await upload()).json() as Story);
    const stem = video.filename.replace(/\.[^.]*$/, "");
    const filmPath = join(media(), `${stem}.film.mp4`);
    await writeFile(filmPath, Buffer.from("not really an mp4"));

    const res = await app.inject({ method: "GET", url: `/api/stories/${storyId}/video/export` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("video/mp4");
    expect(String(res.headers["content-disposition"])).toMatch(/^attachment; filename=/);
    expect(res.rawPayload.toString()).toBe("not really an mp4");

    await app.inject({
      method: "DELETE",
      url: `/api/stories/${storyId}/video`,
      headers: CSRF,
    });
    await expect(stat(filmPath)).rejects.toThrow();
  });

  it("builds an ffmpeg command that copies the picture and only encodes the mix", () => {
    const args = filmArgs({
      videoPath: "C:/media/a.mp4",
      mixPath: "C:/media/a.mix.wav",
      inS: 1.5,
      startS: 3,
      spanS: 8,
      outPath: "C:/media/a.film.mp4",
    });
    expect(args.join(" ")).toBe(
      [
        "-hide_banner -nostdin -y -progress pipe:1 -nostats",
        "-ss 1.500 -t 8.000 -i C:/media/a.mp4",
        "-ss 3.000 -t 8.000 -i C:/media/a.mix.wav",
        "-map 0:v:0 -map 1:a:0 -c:v copy -c:a aac -b:a 192k -ar 48000",
        "-movflags +faststart C:/media/a.film.mp4",
      ].join(" "),
    );
    // The band sits at story second 3: the picture is cut at its own in-point
    // and the sound at the band's start, so both stand at the same second.
    expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
  });

  it("keeps the film's own sound when there is nothing to mix", () => {
    const args = filmArgs({
      videoPath: "C:/media/a.mov",
      mixPath: null,
      inS: 0,
      startS: 0,
      spanS: 4,
      outPath: "C:/media/a.film.mp4",
    });
    expect(args.join(" ")).toContain("-map 0:v:0 -map 0:a? -c copy");
    expect(args.join(" ")).not.toContain("aac");
  });
});

describe("finding ffmpeg", () => {
  afterEach(() => resetFfmpegCache());

  it("uses AUDREAM_FFMPEG when it points at a real file", async () => {
    const fake = join(dataDir, "ffmpeg-fake.exe");
    await writeFile(fake, "stub");
    process.env.AUDREAM_FFMPEG = fake;
    try {
      resetFfmpegCache();
      expect(findFfmpeg(dataDir)).toBe(fake);
    } finally {
      delete process.env.AUDREAM_FFMPEG;
    }
  });

  it("finds the copy HOT-Step carries", async () => {
    const bin = join(dataDir, "hotstep", "app", "v9", "server");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "ffmpeg.exe"), "stub");
    resetFfmpegCache();
    expect(findFfmpeg(dataDir)).toBe(join(bin, "ffmpeg.exe"));
  });
});

describe("the shelf", () => {
  it("carries no video, because a thumbnail cannot show one", async () => {
    await upload();
    const list = (await app.inject({ method: "GET", url: "/api/stories" })).json() as Story[];
    expect(list.find((s) => s.id === storyId)?.video).toBeUndefined();
  });

  it("is not pruned at startup just because it has no lines yet", async () => {
    const file = join(dataDir, "prune.db");
    const db = new Database(file);
    const story = db.createStory("story-1", "Untitled story", new Date().toISOString());
    db.setStoryVideo(story.id, {
      filename: "a.mp4",
      name: "a.mp4",
      duration_s: 3,
      width: 1,
      height: 1,
      start_s: 0,
      in_s: 0,
      out_s: 3,
      sprite: null,
      sprite_frames: 0,
      sprite_w: 0,
      sprite_h: 0,
      created_at: new Date().toISOString(),
    });
    expect(db.pruneEmptyStories("Untitled story")).toBe(0);
    db.close();
  });
});
