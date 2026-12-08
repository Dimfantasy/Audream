/**
 * MiniMax Music 3's structured caption.
 *
 * The model is trained on a caption that names three things in order — the
 * global facts, the singing, and how the arrangement moves — and the official
 * model card recommends writing it that way: "Global Metadata", "Vocal
 * Details", "Arrangement". It is still one text field to the engine, so this is
 * a *shape* for what you write, not a new request field.
 *
 * The composed string is the only thing stored (the composer keeps `prompt` as
 * its single source of truth), so the three boxes are a view over it: they are
 * parsed back out on every render, and every edit recomposes the whole caption.
 * That is what keeps the tempo/key row, the element chips and "reuse this
 * prompt" working exactly as they did — they keep writing to `prompt`.
 */

/** The headings, in the order the model card puts them. Kept in English: they
 *  are part of what the model reads, not interface wording. */
const HEADINGS = ["Global Metadata", "Vocal Details", "Arrangement"] as const;

export type CaptionKey = "global" | "vocal" | "arrangement";

/** One string per heading; a heading left blank is simply empty. */
export type CaptionParts = Record<CaptionKey, string>;

const KEYS: CaptionKey[] = ["global", "vocal", "arrangement"];

/** Where `marker` starts a line, or -1. */
function lineStart(text: string, marker: string): number {
  let from = 0;
  for (;;) {
    const at = text.indexOf(marker, from);
    if (at < 0) return -1;
    if (at === 0 || text[at - 1] === "\n") return at;
    from = at + 1;
  }
}

/**
 * Read the sections back out of a caption, or null when it is not written in
 * that shape (a plain caption, an old prompt, something pasted from elsewhere).
 *
 * A caption does not have to carry all three: typing the first section and then
 * the second leaves a caption with two, and the boxes have to survive that —
 * requiring all three is what made the earlier text vanish from the view, and
 * the next edit then rebuilt the caption from empty sections. So a caption is
 * "in sections" as soon as it starts with one of the headings and every heading
 * it does carry starts a line, in the model's order.
 */
export function captionParts(prompt: string): CaptionParts | null {
  const text = prompt.replace(/\r\n/g, "\n");
  if (!text.trim()) return null;
  const found = HEADINGS.map((heading, index) => ({
    heading,
    index,
    at: lineStart(text, `${heading}:`),
  }))
    .filter((hit) => hit.at >= 0)
    .sort((a, b) => a.at - b.at);
  if (found.length === 0) return null;
  // Prose before the first heading is a prompt that merely mentions one, not a
  // caption written in sections.
  if (text.slice(0, found[0]!.at).trim()) return null;
  const parts: CaptionParts = { global: "", vocal: "", arrangement: "" };
  found.forEach((hit, i) => {
    const start = hit.at + hit.heading.length + 1;
    const end = i + 1 < found.length ? found[i + 1]!.at : text.length;
    parts[KEYS[hit.index]!] = text.slice(start, end).trim();
  });
  return parts;
}

/**
 * The caption the engine receives, built from the three sections.
 *
 * A section with nothing in it is left out rather than written as an empty
 * "Vocal Details: " line — the model reads the text, and a dangling label is
 * something to interpret. All three empty means an empty caption, which is what
 * the composer assumes when it says a prompt may be left blank.
 */
export function captionPrompt(parts: CaptionParts): string {
  return KEYS.map((key, index) => {
    const value = parts[key].trim();
    return value ? `${HEADINGS[index]}: ${value}` : "";
  })
    .filter(Boolean)
    .join("\n");
}
