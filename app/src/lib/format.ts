/** Small presentation helpers shared across screens. */

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m > 0 ? `${m}:${String(s).padStart(2, "0")}` : `${s}s`;
}

/**
 * `m:ss`, for a clock that runs while something plays.
 *
 * `formatDuration` is for a length — a label beside a row, where one decimal is
 * information ("7.0s" is a short take). Put that same string on a playhead and
 * it changes four times a second, which reads as a flicker rather than as a
 * number. Whole seconds, floor, fixed width: the second hand moves once a
 * second and nothing else shifts.
 */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  // Stops at MB no longer: model downloads are the first thing here measured in
  // gigabytes, and "11097.5 MB" is a number you have to divide in your head
  // before it means anything.
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function formatMb(mb: number | null | undefined): string {
  if (mb === null || mb === undefined) return "—";
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/**
 * The name a take will have before it exists.
 *
 * This is the server's own rule (`defaultName` in `server/src/service.ts`),
 * copied rather than guessed at: 12 characters plus the ellipsis — the 13 a
 * finished take's name is — cut back to a space when the prompt has one near
 * the limit. A row that is still generating used to print the whole prompt and
 * then *become* a short name when it settled, which made the take look like it
 * had been renamed at the last second. With this it wears its final name from
 * the first frame.
 */
export function shortTakeName(prompt: string): string {
  const text = prompt.trim().replace(/\s+/g, " ");
  if (!text) return "Untitled";
  const LIMIT = 12;
  const first = text.slice(0, 1).toUpperCase();
  if (text.length <= LIMIT) return first + text.slice(1);
  const head = text.slice(0, LIMIT);
  const space = head.lastIndexOf(" ");
  const cut = space >= LIMIT * 0.6 ? head.slice(0, space) : head;
  return `${cut.trimEnd()}…`;
}

/**
 * The name to show for a sound's `model`.
 *
 *  A sound that came in through the importer carries where it came from
 *  instead of a model id ("import" / "recording" / "midi"), so the catalogue
 *  has nothing to offer and the raw id would leak onto the row. Those read as
 *  "Local" — it is a file off this machine, not something a model made. */
export function modelLabel(modelId: string, name?: string | null): string {
  if (name) return name;
  return LOCAL_MODEL_IDS.has(modelId) ? "Local" : modelId;
}

const LOCAL_MODEL_IDS = new Set(["import", "recording", "midi"]);

export function formatRelative(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const diff = Date.now() - then;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

export function formatHz(hz: number): string {
  return `${(hz / 1000).toFixed(1)} kHz`;
}

/** The model number out of a GPU's marketing name.
 *
 *  `GET /api/system` reports what the driver says: "NVIDIA GeForce RTX 5070
 *  Ti", "AMD Radeon RX 7900 XTX", "Intel(R) Arc(TM) A770 Graphics". In the
 *  sidebar's performance card — 171px, next to the VRAM total — the first
 *  half is the same on every machine with that vendor and carries nothing:
 *  what you need to see is which card it *is*. So the name is cut back to the
 *  part that identifies it, and the full string stays in the tooltip.
 *
 *  A name with none of these markers (Apple's "M3 Pro", an unfamiliar vendor)
 *  is returned untouched rather than guessed at. */
export function shortGpuName(name: string | null | undefined): string {
  const full = (name ?? "").replace(/\s+/g, " ").trim();
  if (!full) return "GPU";
  // Ordered: `RTX` before `GTX` and before a bare `RX`, because a regex
  // alternation is tried left to right and `RX` would match inside "RTX".
  const marker = /\b(RTX|GTX|RX|Radeon|Arc|Iris|UHD|Quadro|Tesla)\b/i.exec(full);
  if (!marker || marker.index === 0) return full;
  // `Intel(R) Arc(TM) A770` — keep the "(TM)" out of the cut. Everything
  // before the marker goes; the trademark noise after it is cleaned below.
  return full
    .slice(marker.index)
    .replace(/^Radeon\s+(?=(?:RX|Pro)\b)/i, "")
    .replace(/\((?:R|TM|C)\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * File URL for a sound, honouring the user's preferred download format.
 *
 * `sound.file` always points at the stored WAV master; mp3 is a lazy
 * transcode the server produces on request via `?format=mp3`. wav stays the
 * bare URL rather than an explicit `?format=wav`, since that's what every
 * cached/pre-transcode reference to `sound.file` already looks like.
 *
 * `name` rides along so the server can offer a saved file called after the
 * song instead of its UUID: a download's name comes from this URL whenever
 * anything opens it directly (the studio's link, a right-click → Save as).
 */
/** What a download can be delivered as. `wav` is the file on disk; the other
 *  two are written at download time (see the server's file route). */
export type DownloadFormat = "wav" | "mp3" | "flac";

export function soundFileUrl(
  file: string,
  format: DownloadFormat | undefined,
  name?: string | null,
  sampleRate?: number,
): string {
  const params = new URLSearchParams();
  if (format && format !== "wav") params.set("format", format);
  if (name?.trim()) params.set("name", name.trim());
  // A delivery rate is a download's own choice (see the sound's download
  // dialog): the server writes the same take again at that rate.
  if (sampleRate) params.set("sample_rate", String(sampleRate));
  const query = params.toString();
  return query ? `${file}?${query}` : file;
}

export function soundDownloadName(
  name: string,
  format: DownloadFormat | undefined,
  sampleRate?: number,
): string {
  // The rate rides in the name so two downloads of one take stay apart on
  // disk: "Song.wav" and "Song (96 kHz).wav".
  const rate = sampleRate ? ` (${sampleRate / 1000} kHz)` : "";
  return `${name}${rate}.${format && format !== "wav" ? format : "wav"}`;
}

/** The subset of the File System Access API this app uses. Declared by hand
 *  because the DOM lib does not carry it in every TypeScript version. */
interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: { description?: string; accept: Record<string, string[]> }[];
}
interface SaveFileHandle {
  createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
}
type SaveFilePicker = (options?: SaveFilePickerOptions) => Promise<SaveFileHandle>;

/**
 * The browser's own "save as" dialog, when this window has one.
 *
 * A blob download always lands in the browser's download folder with whatever
 * name the page chose — on a desktop app that is the wrong default twice: no
 * say over where the file goes, and no hint that it worked. `showSaveFilePicker`
 * is the platform dialog, so this returns it when the window supports it.
 *
 * Under automation (`navigator.webdriver`) it is skipped: the dialog is native,
 * a driver cannot answer it, and every export in the app would hang there.
 */
function savePicker(): SaveFilePicker | null {
  if (typeof navigator !== "undefined" && navigator.webdriver) return null;
  const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker })
    .showSaveFilePicker;
  return typeof picker === "function" ? picker.bind(window) : null;
}

/**
 * Download a sound, respecting the user's mp3/wav preference.
 *
 * A plain `<a href>` can't be used for this: the browser's own navigation
 * can't read response headers, so there would be no way to tell a real mp3
 * from the server's silent wav fallback (Audream doesn't bundle ffmpeg, so
 * that fallback is common). Fetching manually lets us check
 * X-Audream-Format-Fallback and say so, instead of handing over a .mp3
 * filename that's actually a wav with no explanation.
 *
 * `sampleRate` asks for the same take written at another rate (44.1–192 kHz).
 * It only makes sense for WAV, so a rate request always delivers one.
 *
 * Returns the format actually delivered — never a rate, and never one this
 * machine could not encode — so the caller can decide whether it owes the user
 * an explanation.
 */
export async function downloadSound(
  file: string,
  name: string,
  format: DownloadFormat | undefined,
  sampleRate?: number,
  opts?: {
    /** Aborts the transfer; the caller catches `AbortError` from `fetch`. */
    signal?: AbortSignal;
  },
): Promise<DownloadFormat> {
  const res = await fetch(soundFileUrl(file, format, name, sampleRate), { signal: opts?.signal });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const fellBack = res.headers.get("X-Audream-Format-Fallback") === "wav";
  const delivered: DownloadFormat =
    !sampleRate && format && format !== "wav" && !fellBack ? format : "wav";
  await saveBlob(await res.blob(), soundDownloadName(name, delivered, sampleRate));
  return delivered;
}

/**
 * Hand a blob to the user as a file.
 *
 * Preferred path is the platform's save dialog, so the file is named after the
 * song and the user chooses where it lands. Everything else falls back to the
 * anchor trick every export here used to use.
 *
 * The fallback revokes the object URL on a timer, not immediately: revoking in
 * the same tick can cancel the transfer before the browser has read the blob,
 * which lands a 0-byte file that opens as nothing.
 */
export async function saveBlob(
  blob: Blob,
  fileName: string,
): Promise<"saved" | "downloaded" | "cancelled"> {
  const picker = savePicker();
  if (picker) {
    const extension = fileName.replace(/^.*\./, "").toLowerCase();
    // The picker filters by the accept map, so a batch export sent through the
    // audio pair would be offered as "WAV audio" and suggest a .wav name for a
    // .zip. Every file this app hands over gets its own type here.
    const kinds: Record<string, { description: string; accept: Record<string, string[]> }> = {
      wav: { description: "WAV audio", accept: { "audio/wav": [".wav"] } },
      mp3: { description: "MP3 audio", accept: { "audio/mpeg": [".mp3"] } },
      flac: { description: "FLAC audio", accept: { "audio/flac": [".flac"] } },
      zip: { description: "ZIP archive", accept: { "application/zip": [".zip"] } },
      mid: { description: "MIDI", accept: { "audio/midi": [".mid"] } },
      mp4: { description: "MP4 video", accept: { "video/mp4": [".mp4"] } },
    };
    try {
      const handle = await picker({
        suggestedName: fileName,
        types: [kinds[extension] ?? { description: "File", accept: {} }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return "saved";
    } catch (error) {
      // Cancelling the dialog is a complete answer — nothing to fall back to.
      if ((error as DOMException | undefined)?.name === "AbortError") return "cancelled";
      // Anything else (the gesture expired during the fetch, a webview that
      // advertises the API but refuses it) still gets the file.
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return "downloaded";
}
