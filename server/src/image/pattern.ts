/**
 * The cover a music track wears when it has no artwork of its own.
 *
 * This is the same idea YuE2 solves with DiceBear: a track does not need a
 * generated picture to look like a record, it needs a *place* — a square that
 * is the same square every time you look at it, distinctive enough to find by
 * eye in a list, and cheap enough that a library of two hundred tracks does
 * not need a model, a download or a GPU to look finished.
 *
 * YuE2 draws DiceBear's CC0 pattern styles. This draws the one look that
 * carries a whole library on its own: bands of a single hue swept across the
 * square. The hue comes from what the track says it is (genre and mood words
 * in its prompt and tags), the shapes from its id — so the same track always
 * wears the same picture, a re-render costs nothing, and two tracks by the
 * same model in the same style still differ.
 *
 * No dependency on purpose. The output is a PNG written by hand from `zlib`,
 * which keeps the feature inside the server (one `/artwork/` URL for every
 * consumer, exports and MCP callers included) instead of adding a rendering
 * library to the bundle for a decorative square.
 */

import { deflateSync } from "node:zlib";

/** Side of the square. Matches the artwork engine's own cover size, so a
 *  pattern and a generated cover sit in a row without one being upscaled. */
export const PATTERN_SIZE = 512;

/** FNV-1a over the UTF-8 bytes: the same number on every machine and run. */
export function hashText(text: string): number {
  let h = 0x811c9dc5;
  for (const byte of Buffer.from(text, "utf8")) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32 — small, fast, and good enough for where a line bends. */
function rngFrom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * What a track's words say the cover should be coloured like.
 *
 * Ordered most specific first: "synthwave" wins over the "night" in "night
 * drive", and a track that names no genre at all still gets a stable hue from
 * its own id rather than a default grey.
 */
const HUES: ReadonlyArray<readonly [RegExp, number]> = [
  [/\b(synthwave|retrowave|outrun|neon|cyberpunk|darksynth)\b/i, 288],
  [/\b(lo-?fi|chillhop|chill|downtempo|trip-?hop)\b/i, 234],
  [/\b(jazz|swing|bebop|blues|soul|funk)\b/i, 30],
  [/\b(rock|metal|punk|grunge|garage|indie)\b/i, 5],
  [/\b(pop|dance|edm|house|techno|trance|disco|club)\b/i, 330],
  [/\b(classical|orchestral|orchestra|cinematic|epic|soundtrack|score|piano)\b/i, 214],
  [/\b(folk|country|acoustic|bluegrass|americana|bard)\b/i, 96],
  [/\b(hip-?hop|rap|trap|drill|grime|r&b|rnb)\b/i, 20],
  [/\b(ambient|drone|meditat|new age|space|cosmic|dream)\b/i, 196],
  [/\b(latin|reggae|afro|salsa|bossa|tropical|island)\b/i, 160],
  [/\b(vaporwave|vapor|city|urban|night)\b/i, 268],
  [/\b(warm|sunset|sunrise|golden|amber|summer)\b/i, 36],
  [/\b(cold|winter|snow|frozen|ice)\b/i, 205],
];

/** The hue a track's own words pick, or one derived from the seed. */
export function hueFor(text: string, seed: string): number {
  for (const [pattern, hue] of HUES) {
    if (pattern.test(text)) return hue;
  }
  return hashText(seed) % 360;
}

interface Shapes {
  bands: number;
  cos: number;
  sin: number;
  /** Half the axis the bands are laid across, in pixels. */
  half: number;
  /** Where each boundary sits with nothing bending it, left to right. */
  bases: number[];
  /** The sweep every boundary shares, so they travel together as one surface. */
  warp: { amp1: number; freq1: number; phase1: number; amp2: number; freq2: number; phase2: number };
  /** What each boundary does on its own — small, so boundaries never cross. */
  wobble: { amp: number; freq: number; phase: number }[];
}

function shapesFor(seed: string, size: number): Shapes {
  const rand = rngFrom(hashText(seed));
  // Five to seven bands. Three reads as a gradient, nine as a barcode; at
  // the 44 px a library row gives it, five still shows two or three edges,
  // which is the whole difference between "a cover" and "a colour block".
  const bands = 5 + Math.floor(rand() * 3);
  // A slight tilt only. Past ~20° the bands stop reading as a surface and
  // start reading as a rotated rectangle.
  const angle = (rand() - 0.5) * 0.5;
  const half = size * 0.82;

  // Uneven widths. Evenly spaced bands read as a scale or a flag; the covers
  // worth looking at have one narrow dark edge and room to breathe after it.
  const weights = Array.from({ length: bands }, () => 0.55 + rand() * 1.0);
  const total = weights.reduce((a, b) => a + b, 0);
  const bases: number[] = [];
  let walked = -half;
  for (let k = 0; k < bands - 1; k += 1) {
    walked += ((half * 2) * weights[k]!) / total;
    bases.push(walked);
  }

  const warp = {
    amp1: size * (0.085 + rand() * 0.075),
    freq1: (1.3 + rand() * 1.1) / size,
    phase1: rand() * Math.PI * 2,
    amp2: size * (0.015 + rand() * 0.03),
    freq2: (4.0 + rand() * 2.5) / size,
    phase2: rand() * Math.PI * 2,
  };
  const wobble = bases.map(() => ({
    amp: size * (0.012 + rand() * 0.03),
    freq: (2.0 + rand() * 3.0) / size,
    phase: rand() * Math.PI * 2,
  }));
  return { bands, cos: Math.cos(angle), sin: Math.sin(angle), half, bases, warp, wobble };
}

/** HSL to 0-255 RGB. */
function hsl(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r, g, b] =
    hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

function paletteFor(text: string, seed: string, bands: number): [number, number, number][] {
  const hue = hueFor(text, seed);
  const out: [number, number, number][] = [];
  for (let i = 0; i < bands; i += 1) {
    const t = bands === 1 ? 0 : i / (bands - 1);
    // Dark and saturated at the top of the ramp, nearly white at the end:
    // the shape of every one of these covers, and the reason a pale one still
    // reads as a picture rather than as an empty tile.
    const light = 0.34 + t * 0.6;
    const sat = 0.72 - t * 0.42;
    // A drift of a few degrees per band, alternating, so neighbouring bands
    // separate without turning into a rainbow.
    const drift = (i % 2 === 0 ? 1 : -1) * (i === 0 ? 0 : 5);
    out.push(hsl(hue + drift, sat, light));
  }
  return out;
}

/** How far a pixel is blended into its neighbour, in pixels. */
const EDGE = 1.4;

function render(size: number, palette: [number, number, number][], shapes: Shapes): Buffer {
  const { cos, sin, half, bases, warp, wobble } = shapes;
  const rgb = Buffer.alloc(size * size * 3);
  const center = size / 2;
  // Boundary positions only depend on the coordinate along the bands, so they
  // are computed once per row-offset and read back per pixel. Two sines per
  // boundary per sample instead of per pixel is the difference between ~10 ms
  // and ~80 ms for a square, and this renders on demand.
  const alongMin = -half;
  const alongMax = half;
  const tableStep = 2;
  const tableLen = Math.ceil((alongMax - alongMin) / tableStep) + 2;
  const table = new Float32Array(bases.length * tableLen);
  for (let i = 0; i < tableLen; i += 1) {
    const v = alongMin + i * tableStep;
    const sweep =
      warp.amp1 * Math.sin(v * warp.freq1 + warp.phase1) + warp.amp2 * Math.sin(v * warp.freq2 + warp.phase2);
    for (let k = 0; k < bases.length; k += 1) {
      const w = wobble[k]!;
      table[k * tableLen + i] = bases[k]! + sweep + w.amp * Math.sin(v * w.freq + w.phase);
    }
  }

  const bounds = new Float64Array(bases.length);
  for (let y = 0; y < size; y += 1) {
    const dy = y - center;
    for (let x = 0; x < size; x += 1) {
      const dx = x - center;
      const u = dx * cos + dy * sin;
      const v = -dx * sin + dy * cos;
      const fi = (v - alongMin) / tableStep;
      const i0 = Math.min(tableLen - 2, Math.max(0, Math.floor(fi)));
      const ft = Math.min(1, Math.max(0, fi - i0));
      for (let k = 0; k < bases.length; k += 1) {
        const a = table[k * tableLen + i0]!;
        const b = table[k * tableLen + i0 + 1]!;
        bounds[k] = a + (b - a) * ft;
      }

      // Which band the pixel is in, and how close it is to either edge.
      let band = 0;
      while (band < bases.length && u > bounds[band]!) band += 1;
      const lo = band > 0 ? bounds[band - 1]! : Number.NEGATIVE_INFINITY;
      const hi = band < bases.length ? bounds[band]! : Number.POSITIVE_INFINITY;
      let [r, g, b] = palette[band]!;
      // Anti-aliasing by hand rather than by supersampling: the picture is
      // flat colour, so the only pixels that need blending are the ones next
      // to a boundary.
      if (band > 0 && u - lo < EDGE) {
        const t = 0.5 + (u - lo) / (EDGE * 2);
        const prev = palette[band - 1]!;
        r = prev[0] + (r - prev[0]) * t;
        g = prev[1] + (g - prev[1]) * t;
        b = prev[2] + (b - prev[2]) * t;
      }
      if (band < bases.length && hi - u < EDGE) {
        const t = 0.5 + (hi - u) / (EDGE * 2);
        const next = palette[band + 1]!;
        r = next[0] + (r - next[0]) * t;
        g = next[1] + (g - next[1]) * t;
        b = next[2] + (b - next[2]) * t;
      }
      const o = (y * size + x) * 3;
      rgb[o] = r;
      rgb[o + 1] = g;
      rgb[o + 2] = b;
    }
  }
  return rgb;
}

/* ------------------------------------------------------- the other three */

/** Which drawing a square gets. Music is `bands`; the rest exist because a
 *  spoken read, a sound effect and a story mixdown are three different things
 *  to find by eye, and one silhouette for all of them makes a library read as
 *  one long list of the same cover. */
export type CoverStyle = "bands" | "lines" | "spokes" | "pixels";

/**
 * A pale ground in the sound's own hue, in eight flat steps rather than a
 * gradient: a per-pixel ramp is incompressible in PNG, and at 44px nobody can
 * tell eight steps from a continuum.
 */
function ground(size: number, hue: number, top = 0.94, bottom = 0.86): Buffer {
  const rgb = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y += 1) {
    const step = Math.min(7, Math.floor((y / size) * 8)) / 7;
    const [r, g, b] = hsl(hue, 0.5 - step * 0.14, top - (top - bottom) * step);
    for (let x = 0; x < size; x += 1) {
      const o = (y * size + x) * 3;
      rgb[o] = r;
      rgb[o + 1] = g;
      rgb[o + 2] = b;
    }
  }
  return rgb;
}

function blend(
  rgb: Buffer,
  size: number,
  x: number,
  y: number,
  color: [number, number, number],
  alpha: number,
): void {
  if (x < 0 || y < 0 || x >= size || y >= size || alpha <= 0) return;
  const o = (y * size + x) * 3;
  rgb[o] = Math.round(rgb[o]! + (color[0] - rgb[o]!) * alpha);
  rgb[o + 1] = Math.round(rgb[o + 1]! + (color[1] - rgb[o + 1]!) * alpha);
  rgb[o + 2] = Math.round(rgb[o + 2]! + (color[2] - rgb[o + 2]!) * alpha);
}

/** An anti-aliased thick segment with one pixel of feather each side. */
function stroke(
  rgb: Buffer,
  size: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  lw: number,
  color: [number, number, number],
): void {
  const half = lw / 2;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - half - 1));
  const maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1) + half + 1));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - half - 1));
  const maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1) + half + 1));
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy || 1;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      let t = ((px - x0) * dx + (py - y0) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
      const a = Math.min(1, half + 0.5 - d);
      if (a > 0) blend(rgb, size, x, y, color, a);
    }
  }
}

/**
 * A spoken read: five flowing curves, each its own colour, meeting at both
 * ends. The meeting is what makes it read as one sound rather than five
 * separate lines — the same way a waveform starts and ends at zero.
 */
function renderLines(size: number, seed: string, text: string): Buffer {
  const rand = rngFrom(hashText(seed));
  const hue = hueFor(text, seed);
  const rgb = ground(size, hue);
  const mid = size * 0.52;
  const spread = [-0.17, -0.08, 0, 0.08, 0.17];
  const hues = [hue, hue + 28, hue - 22, hue + 52, hue - 44];
  // Thick enough to survive the 40px tile a library row gives it: a 3px line
  // at 512 is a tenth of a pixel by then, and the square reads as empty.
  const widths = [0.013, 0.011, 0.015, 0.01, 0.012];
  for (let i = 0; i < spread.length; i += 1) {
    const a1 = size * (0.05 + rand() * 0.09);
    const a2 = size * (0.02 + rand() * 0.04);
    const f1 = 1.0 + rand() * 1.6;
    const f2 = 2.2 + rand() * 2.0;
    const p1 = rand() * Math.PI * 2;
    const p2 = rand() * Math.PI * 2;
    const y0 = mid + spread[i]! * size;
    const color = hsl(hues[i]!, 0.68, 0.5);
    let prevX = 0;
    let prevY = mid;
    for (let x = 0; x <= size; x += 1) {
      const t = x / (size - 1);
      // Taper to the common point at both ends.
      const env = Math.pow(Math.sin(Math.PI * t), 0.5);
      const wave =
        a1 * Math.sin(2 * Math.PI * f1 * t + p1) + a2 * Math.sin(2 * Math.PI * f2 * t + p2);
      const y = mid + (y0 - mid + wave) * env;
      if (x > 0) stroke(rgb, size, prevX, prevY, x, y, widths[i]! * size, color);
      prevX = x;
      prevY = y;
    }
  }
  return rgb;
}

/**
 * A sound effect: a hollow burst. Thin rays leave an empty middle and stop at
 * uneven distances, so the square reads as something that just went *bang* —
 * no object in the middle, because a sound effect has nothing to draw.
 */
function renderSpokes(size: number, seed: string, text: string): Buffer {
  const rand = rngFrom(hashText(seed));
  const hue = hueFor(text, seed);
  const rgb = ground(size, hue, 0.94, 0.9);
  const cx = size / 2;
  const cy = size / 2;
  const count = 84 + Math.floor(rand() * 40);
  const step = (Math.PI * 2) / count;
  const inner = size * 0.15;
  // The silhouette: a slow swell plus a faster shimmer, so the burst has a
  // shape instead of being a perfect circle of equal rays.
  const outer: number[] = [];
  const phase = rand() * Math.PI * 2;
  const phase2 = rand() * Math.PI * 2;
  for (let k = 0; k < count; k += 1) {
    const t = k / count;
    const swell = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 + phase);
    const shimmer = 0.5 + 0.5 * Math.sin(t * Math.PI * 10 + phase2);
    outer.push(size * (0.26 + 0.16 * swell + 0.05 * shimmer));
  }
  const colors: [number, number, number][] = [];
  for (let k = 0; k < count; k += 1) {
    const t = k / count;
    colors.push(hsl(hue + Math.sin(t * Math.PI * 4) * 8, 0.6, 0.34 + 0.22 * (0.5 + 0.5 * Math.cos(t * Math.PI * 6))));
  }
  const halfW = size * 0.0055;
  const reach = Math.max(...outer);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const d = Math.hypot(dx, dy);
      if (d < inner || d > reach) continue;
      let ang = Math.atan2(dy, dx);
      if (ang < 0) ang += Math.PI * 2;
      const k = Math.round(ang / step) % count;
      const end = outer[k]!;
      if (d > end) continue;
      // Distance to this ray, measured along the arc: no divide by d needed
      // near the middle because nothing is drawn there.
      const arc = Math.abs(d * Math.sin(ang - k * step));
      if (arc > halfW) continue;
      const a = Math.min(1, halfW + 0.5 - arc);
      // Fade the very tip so a ray ends rather than being cut off.
      const tip = Math.min(1, (end - d) / (size * 0.02));
      blend(rgb, size, x, y, colors[k]!, a * Math.max(0, tip));
    }
  }
  return rgb;
}

/**
 * A story mixdown: stacked blocks, like a level meter drawn on graph paper.
 * No envelope — a meter that always swells in the middle would give every
 * story the same silhouette.
 */
function renderPixels(size: number, seed: string, text: string): Buffer {
  const rand = rngFrom(hashText(seed));
  const hue = hueFor(text, seed);
  const rgb = ground(size, hue, 0.95, 0.88);
  const cols = 13;
  const rows = 9;
  const cell = size / (cols + 3);
  const gap = cell * 0.28;
  const block = Math.round(cell - gap);
  const left = (size - (cols * cell - gap)) / 2;
  const bottom = size * 0.78;
  const spikes = new Set<number>();
  const spikeCount = 1 + Math.floor(rand() * 2);
  while (spikes.size < spikeCount) spikes.add(Math.floor(rand() * cols));
  for (let i = 0; i < cols; i += 1) {
    const n = spikes.has(i) ? rows : 1 + Math.floor(rand() * rows * 0.8);
    const t = i / (cols - 1);
    for (let j = 0; j < n; j += 1) {
      const color = hsl(hue - 24 + t * 56 + j * 3, 0.62, 0.34 + (j / rows) * 0.34);
      const x0 = Math.round(left + i * cell);
      const y0 = Math.round(bottom - (j + 1) * cell + gap / 2);
      for (let y = Math.max(0, y0); y < Math.min(size, y0 + block); y += 1) {
        for (let x = Math.max(0, x0); x < Math.min(size, x0 + block); x += 1) blend(rgb, size, x, y, color, 1);
      }
    }
  }
  return rgb;
}

/* ------------------------------------------------------------------- PNG */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const head = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(head), 0);
  return Buffer.concat([length, head, crc]);
}

/**
 * A truecolour (8-bit RGB, no alpha) PNG.
 *
 * Rows are filtered with `Up` because the picture is made of large flat
 * regions that change slowly down the square — that filter turns most of the
 * image into runs of zero, which is where the ~20 KB file comes from. `Sub`
 * would do as well for the vertical bands and worse for the tilted ones.
 */
function encodePng(size: number, rgb: Buffer): Buffer {
  const stride = size * 3;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * stride;
    const outStart = y * (stride + 1);
    raw[outStart] = y === 0 ? 0 : 2;
    if (y === 0) {
      rgb.copy(raw, outStart + 1, rowStart, rowStart + stride);
    } else {
      const prev = rowStart - stride;
      for (let i = 0; i < stride; i += 1) {
        raw[outStart + 1 + i] = (rgb[rowStart + i]! - rgb[prev + i]!) & 0xff;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ cache */

/**
 * Rendered squares, newest last. The URL a track wears is derived from its
 * id and the words in its prompt, so an entry can never be wrong — only
 * unnecessary, which is what the cap is for. 240 covers at ~20 KB is a few
 * megabytes, and a library that fits on one screen never evicts.
 */
const CACHE_LIMIT = 240;
const cache = new Map<string, Buffer>();

/** A sound's square: `seed` fixes the shapes, `text` picks the hue, `style`
 *  picks which drawing a kind of sound gets. */
export function patternPng(
  seed: string,
  text: string,
  style: CoverStyle = "bands",
  size = PATTERN_SIZE,
): Buffer {
  const key = `${seed}\u0000${text}\u0000${style}\u0000${size}`;
  const hit = cache.get(key);
  if (hit) {
    // Refresh its place in the queue without growing the map.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  let rgb: Buffer;
  if (style === "bands") {
    const shapes = shapesFor(seed, size);
    const palette = paletteFor(text, seed, shapes.bands);
    rgb = render(size, palette, shapes);
  } else if (style === "lines") {
    rgb = renderLines(size, seed, text);
  } else if (style === "spokes") {
    rgb = renderSpokes(size, seed, text);
  } else {
    rgb = renderPixels(size, seed, text);
  }
  const png = encodePng(size, rgb);
  cache.set(key, png);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  return png;
}
