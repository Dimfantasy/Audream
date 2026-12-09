/**
 * `GET /files/{filename}` — the generated audio itself.
 */

import { createReadStream, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

import type { FastifyInstance } from "fastify";

import * as dsp from "../audio/dsp.js";
import type { Config } from "../config.js";
import { FORMAT_FALLBACK_HEADER, HttpError, strQuery } from "./helpers.js";

/**
 * The rates a download may be delivered at, besides the take's own.
 *
 * The same closed set the Library export used to offer: these are the rates a
 * video editor, a mastering chain or a CD authoring tool will ask for. A
 * delivery rate is not a quality setting — above the take's own rate the file
 * is a wider container for the same music (see `deliverAtRate`).
 */
const DELIVERY_RATES: readonly number[] = [44100, 48000, 88200, 96000, 192000];

/** The compressed deliveries: what the file is called and how it is served.
 *  MP3 for size, FLAC for size without losing anything. */
const MP3 = { ext: "mp3", mime: "audio/mpeg" } as const;
const FLAC = { ext: "flac", mime: "audio/flac" } as const;

/** The rate in a WAV's `fmt ` chunk, from the bytes already in hand — no
 *  decode, so asking a 60 MB take for its own rate costs a copy, not a pass
 *  over every sample. Our own files are canonical RIFF/WAVE. */
function wavSampleRate(buf: Buffer): number | null {
  if (buf.length < 28 || buf.toString("ascii", 0, 4) !== "RIFF") return null;
  if (buf.toString("ascii", 8, 12) !== "WAVE") return null;
  const rate = buf.readUInt32LE(24);
  return rate > 0 && rate <= 768000 ? rate : null;
}

/**
 * The stored WAV as delivered bytes at `target`.
 *
 * Same rate → the file itself, byte for byte. Anything else is a real resample
 * through the same windowed-sinc the editor uses: 24-bit in, 24-bit out, no
 * dither (nothing is being truncated). Band-limited interpolation overshoots
 * on material already near full scale — measured +2.7 dB of true peak on a
 * take at -4 dBFS with its RMS unchanged — so a peak over 0.999 is trimmed by
 * a hair of gain: that is filter ringing, not a louder song, and left alone it
 * clips.
 */
function deliverAtRate(path: string, target: number): { data: Buffer; own: number | null } {
  const src = readFileSync(path);
  const own = wavSampleRate(src);
  if (own === target) return { data: src, own };
  const { audio, sampleRate } = dsp.readWav(path);
  let out = dsp.resampleAudio(audio, sampleRate, target);
  let peak = 0;
  for (const channel of out) {
    for (const v of channel) {
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
  }
  if (peak > 0.999) {
    const gain = 0.999 / peak;
    out = out.map((channel) => channel.map((v) => v * gain));
  }
  return { data: dsp.encodePcm24(out, target), own: sampleRate };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** `pattern-<sound id>.png` — the built-in square, not a stored file. */
const PATTERN_FILE = /^pattern-([A-Za-z0-9_-]{6,64})\.png$/;

export function registerFiles(
  app: FastifyInstance,
  config: Config,
  /** Draws the built-in square for a track with no artwork of its own — see
   *  `ImageService`'s sibling `pattern.ts`. Injected rather than imported so
   *  this file keeps knowing only about bytes and headers. */
  drawPattern?: (soundId: string) => Buffer | null,
): void {
  app.get<{ Params: { filename: string } }>("/files/:filename", async (request, reply) => {
    const filename = request.params.filename;
    // Path traversal guard: only a bare filename inside sounds/ is servable.
    if (filename.includes("/") || filename.includes("\\") || filename.includes("..")) {
      throw new HttpError(400, "Invalid filename");
    }
    const src = join(config.paths.sounds, filename);
    if (!isFile(src)) throw new HttpError(404, "File not found");

    // The song's own name, when the caller has one to offer. Without it a
    // saved file is called after its UUID, which is what "the download isn't
    // my song" looks like from the other side: same bytes, unusable name.
    const wanted = strQuery((request.query as Record<string, string | undefined>).name);

    // A delivery rate turns the same sound into a file at another sample rate.
    // This is the download's own rate choice, so it takes precedence over
    // `format=mp3`: an mp3 cannot carry 96 kHz, and the caller who asks for one
    // is asking for a wider file, not a re-encode. Range requests are not
    // served for it — the bytes are produced here, not on disk, and a download
    // is read whole anyway.
    const rateText = strQuery((request.query as Record<string, string | undefined>).sample_rate);
    if (rateText !== null) {
      const target = Number(rateText);
      if (!DELIVERY_RATES.includes(target)) {
        throw new HttpError(
          422,
          `A delivery rate must be one of ${DELIVERY_RATES.join(", ")} Hz.`,
        );
      }
      let delivered: { data: Buffer; own: number | null };
      try {
        delivered = deliverAtRate(src, target);
      } catch {
        throw new HttpError(415, "That file is not a WAV, so it cannot be resampled.");
      }
      const widening = delivered.own !== target;
      const label = `${target / 1000} kHz`;
      const name = wanted ? `${wanted}${widening ? ` (${label})` : ""}.wav` : filename;
      return reply
        .header("Content-Type", "audio/wav")
        .header("Content-Length", delivered.data.length)
        .header("Content-Disposition", disposition(name))
        .send(delivered.data);
    }

    const format = strQuery((request.query as Record<string, string | undefined>).format);
    if (format === "mp3" || format === "flac") {
      const spec = format === "mp3" ? MP3 : FLAC;
      const stem = filename.replace(/\.[^.]*$/, "");
      const dst = join(config.paths.cache, `${stem}.${spec.ext}`);
      if (isFile(dst) || (await dsp.transcodeAudio(src, dst, format))) {
        return send(reply, dst, spec.mime, wanted ? `${wanted}.${spec.ext}` : basename(dst));
      }
      // ffmpeg missing (or the transcode itself failed) is common enough —
      // Audream doesn't bundle ffmpeg — that erroring here would make "set
      // output format to mp3/flac" break downloads outright. Falling back to
      // the WAV is the friendlier outcome, but doing that silently is its own
      // bug: a user who asked for a compressed file and always gets a .wav with
      // no explanation has no way to tell the fallback from the setting simply
      // not working. This header lets the UI say which one actually happened.
      reply.header(FORMAT_FALLBACK_HEADER, "wav");
      return send(reply, src, "audio/wav", wanted ? `${wanted}.wav` : filename);
    }
    return send(reply, src, "audio/wav", wanted ? `${wanted}.wav` : filename);
  });

  /**
   * `GET /previews/{token}.wav` — an 音频处理 result that has not been kept.
   *
   * Separate from `/files` on purpose: a preview is not in the library, has no
   * row, and must disappear when the dialog is done with it. `no-store` because
   * the same token is never reused, so a cached copy is only ever a file the
   * user threw away.
   */
  app.get<{ Params: { filename: string } }>("/previews/:filename", async (request, reply) => {
    const filename = request.params.filename;
    if (!/^[0-9a-f-]{36}\.wav$/i.test(filename)) throw new HttpError(400, "Invalid filename");
    const src = join(config.paths.cache, "previews", filename);
    if (!isFile(src)) throw new HttpError(404, "File not found");
    reply.header("Cache-Control", "no-store");
    return send(reply, src, "audio/wav", filename);
  });

  /**
   * `GET /artwork/{filename}` — generated cover art and voice avatars.
   *
   * Inline rather than an attachment, unlike the audio above: these are shown
   * in an `<img>`, never downloaded. Cached hard because the filename is a
   * fresh UUID per render — a redraw produces a new name, so a stale cache
   * entry can never be served for new artwork.
   *
   * `pattern-<sound id>.png` is the one name that isn't a file: it is drawn
   * from the track itself, so a library with no artwork at all still has a
   * square per track without anybody generating one. Its cache lifetime is
   * shorter than the immutable files' because the colours follow the track's
   * own words — rename it into another genre and a client that cached for a
   * year would keep the old hue.
   */
  app.get<{ Params: { filename: string } }>("/artwork/:filename", async (request, reply) => {
    const filename = request.params.filename;
    if (filename.includes("/") || filename.includes("\\") || filename.includes("..")) {
      throw new HttpError(400, "Invalid filename");
    }
    const pattern = PATTERN_FILE.exec(filename);
    if (pattern) {
      const bytes = drawPattern?.(pattern[1]!);
      if (!bytes) throw new HttpError(404, "Artwork not found");
      return reply
        .header("Content-Type", "image/png")
        .header("Content-Length", bytes.length)
        .header("Cache-Control", "public, max-age=3600")
        .send(bytes);
    }
    const src = join(config.paths.artwork, filename);
    if (!isFile(src)) throw new HttpError(404, "Artwork not found");
    return reply
      .header("Content-Type", "image/png")
      .header("Content-Length", statSync(src).size)
      .header("Cache-Control", "public, max-age=31536000, immutable")
      .send(createReadStream(src));
  });
}

/**
 * The byte range a `Range: bytes=…` header asks for, clamped to the file, or
 * `"unsatisfiable"`, or null for "send the whole file" (no header, a form we
 * don't serve such as several ranges, or garbage, which RFC 9110 says to
 * ignore).
 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    // "bytes=-500": the last 500 bytes.
    const n = Number(m[2]);
    if (n === 0) return "unsatisfiable";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}

/** `Content-Disposition` for a saved audio file.
 *
 *  Chinese song names are the common case here, and a bare `filename="…"` is
 *  latin-1 — the download lands with a row of question marks. `filename*` is
 *  the RFC 5987 form browsers actually read for UTF-8, with an ASCII fallback
 *  for anything that ignores it. Quotes, separators and newlines would let a
 *  song's name break the header, so they are flattened first. */
export function disposition(downloadName: string): string {
  const safe = downloadName.replace(/[\\/:*?"<>|\r\n\t]/g, " ").trim() || "audio.wav";
  const ascii = safe.replace(/[^\x20-\x7E]/g, "_");
  const encoded = /[^\x20-\x7E]/.test(safe) ? `; filename*=UTF-8''${encodeURIComponent(safe)}` : "";
  return `attachment; filename="${ascii}"${encoded}`;
}

function send(
  reply: import("fastify").FastifyReply,
  path: string,
  contentType: string,
  downloadName: string,
) {
  const size = statSync(path).size;
  // Range support is what lets a player seek: without `Accept-Ranges` and a
  // 206 for a range, Chromium (the desktop app's WebView2 included) treats the
  // audio as unseekable and every scrub snaps back to where it was.
  reply
    .header("Content-Type", contentType)
    .header("Accept-Ranges", "bytes")
    .header("Content-Disposition", disposition(downloadName));
  const range = parseRange(reply.request.headers.range, size);
  if (range === "unsatisfiable") {
    return reply.code(416).header("Content-Range", `bytes */${size}`).send();
  }
  if (range) {
    return reply
      .code(206)
      .header("Content-Range", `bytes ${range.start}-${range.end}/${size}`)
      .header("Content-Length", range.end - range.start + 1)
      .send(createReadStream(path, { start: range.start, end: range.end }));
  }
  return reply.header("Content-Length", size).send(createReadStream(path));
}
