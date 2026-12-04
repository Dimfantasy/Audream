/**
 * The Audream mark: a lowercase "a" with three uneven arcs coming off its
 * right side — a wave leaving the letter, the way sound leaves a speaker.
 * Drawn as strokes only, so the same numbers render the favicon, the sidebar
 * icon, the launcher's .ico and the press-kit files with no font or image.
 *
 * Geometry lives here, in the icon's own units (about 300 square), so every
 * consumer scales one viewBox instead of re-drawing the letter.
 */

/** One pen stroke: `d` in icon units, `width` also in icon units. */
export interface MarkStroke {
  d: string;
  width: number;
}

/** The "a": bowl, then the stem flush with its right edge. */
const BOWL = "M204 226A42 42 0 1 0 204 310A42 42 0 1 0 204 226";
const STEM = "M246 230V306";
/** Radii, half-spans (degrees) and pen widths: same centre as the bowl, so
 *  they read as one family. The spans shrink as the radius grows, which keeps
 *  the three arcs inside the same vertical band. */
const ARCS: MarkStroke[] = [
  { d: "M258.5 165.6A116 116 0 0 1 258.5 370.4", width: 22 },
  { d: "M304.3 148.5A156 156 0 0 1 304.3 387.5", width: 20 },
  { d: "M358.5 147.3A196 196 0 0 1 358.5 388.7", width: 18 },
];

export const MARK_STROKES: MarkStroke[] = [
  { d: BOWL, width: 26 },
  { d: STEM, width: 26 },
  ...ARCS,
];

/** The square the icon is drawn in, strokes and tile included: the tight
 *  bbox of the strokes plus breathing room so nothing touches the tile edge. */
export const ICON_BOX = { x: 118.2, y: 127.9, size: 280.2, radius: 61.6 } as const;

/** Ink and paper. The icon is the one place the app is always white, in both
 *  themes: it reads as a sticker on the dark ground. */
export const ICON_INK = "#17171a";
export const ICON_TILE = "#ffffff";
export const ICON_EDGE = "#e5e0d4";

/** Where the wordmark's dot sits relative to the icon, in icon units. */
export const MARK_VIEWBOX = `${ICON_BOX.x} ${ICON_BOX.y} ${ICON_BOX.size} ${ICON_BOX.size}`;

/** The whole icon as standalone SVG markup, for the static files: favicon,
 *  the PWA icons and the launcher's bitmap. `tile` false leaves the strokes on
 *  whatever ground the caller paints. */
export function iconSvgMarkup({ tile = true, ink = ICON_INK }: { tile?: boolean; ink?: string } = {}): string {
  const strokes = MARK_STROKES.map(
    (s) => `<path d="${s.d}" stroke-width="${s.width}"/>`,
  ).join("");
  const frame = tile
    ? `<rect x="${ICON_BOX.x}" y="${ICON_BOX.y}" width="${ICON_BOX.size}" height="${ICON_BOX.size}" ` +
      `rx="${ICON_BOX.radius}" fill="${ICON_TILE}" stroke="${ICON_EDGE}" stroke-width="${ICON_BOX.size * 0.006}"/>`
    : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_VIEWBOX}">` +
    frame +
    `<g fill="none" stroke="${ink}" stroke-linecap="round" stroke-linejoin="round">${strokes}</g>` +
    `</svg>`
  );
}
