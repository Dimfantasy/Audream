/**
 * The picture behind the app — Settings → 外观 → 背景 → 图片.
 *
 * It is a per-browser preference, like everything else in `ui-prefs`: it
 * changes what the window looks like, never what the server does, so it is
 * stored here rather than in `Settings`. It is *not* in localStorage though:
 * one wallpaper is several megabytes of binary, and localStorage is a small
 * string store. IndexedDB keeps the original file (no recompression), and the
 * stored copy is a Blob, so the layer paints it from an object URL.
 *
 * The preference fields (fit / dim / blur / panel opacity) live in ui-prefs;
 * this module owns the picture itself.
 */

import { create } from "zustand";

const DB_NAME = "audream-ui";
const STORE = "wallpaper";
const KEY = "current";

/** The picture a wallpaper may be, in bytes. Generous on purpose: a 4K PNG
 *  is ~10–20 MB, and this is a local file, not an upload. */
export const MAX_WALLPAPER_BYTES = 40 * 1024 * 1024;

export type WallpaperError = "unsupported" | "too-large" | "unreadable" | "failed";

export interface Wallpaper {
  blob: Blob;
  name: string;
  width: number;
  height: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("indexedDB"));
  });
}

/** One request against the wallpaper store, then close the connection. */
async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("indexedDB"));
      transaction.onerror = () => reject(transaction.error ?? new Error("indexedDB"));
    });
  } finally {
    db.close();
  }
}

function isWallpaper(value: unknown): value is Wallpaper {
  if (!value || typeof value !== "object") return false;
  const w = value as Partial<Wallpaper>;
  return (
    w.blob instanceof Blob &&
    typeof w.name === "string" &&
    Number.isFinite(w.width) &&
    Number.isFinite(w.height)
  );
}

/** The stored picture, or null when none has been chosen (or it is gone). */
async function readWallpaper(): Promise<Wallpaper | null> {
  const found = await withStore<Wallpaper | undefined>("readonly", (store) => store.get(KEY));
  return isWallpaper(found) ? found : null;
}

async function writeWallpaper(wallpaper: Wallpaper): Promise<void> {
  await withStore("readwrite", (store) => store.put(wallpaper, KEY));
}

async function dropWallpaper(): Promise<void> {
  await withStore("readwrite", (store) => store.delete(KEY));
}

/** Natural size of the picture, for the row that shows which one is set. */
async function sizeOf(blob: Blob): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return size;
    } catch {
      /* fall through to an <img>, which also covers formats this cannot read */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error("image"));
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export type WallpaperStatus = "idle" | "loading" | "ready" | "empty";

interface WallpaperStore {
  status: WallpaperStatus;
  wallpaper: Wallpaper | null;
  /** Object URL for the current picture, or null. */
  url: string | null;
  error: WallpaperError | null;
  /** Read the stored picture once. Safe to call from every mount. */
  load: () => Promise<void>;
  /** Replace it with a file the user picked or dropped. */
  choose: (file: File) => Promise<void>;
  /** Forget it (the pref goes back to the plain ground separately). */
  clear: () => Promise<void>;
}

/** One in-flight read, shared by the settings row and the layer behind the
 *  app: both mount at once, and StrictMode mounts twice. */
let reading: Promise<void> | null = null;

function swapUrl(next: string | null): void {
  const previous = useWallpaper.getState().url;
  if (previous && previous !== next) URL.revokeObjectURL(previous);
}

export const useWallpaper = create<WallpaperStore>((set, get) => ({
  status: "idle",
  wallpaper: null,
  url: null,
  error: null,

  load: async () => {
    const { status } = get();
    if (status === "ready" || status === "empty") return;
    if (reading) return reading;
    set({ status: "loading", error: null });
    reading = (async () => {
      try {
        const found = await readWallpaper();
        if (found) {
          const url = URL.createObjectURL(found.blob);
          swapUrl(url);
          set({ status: "ready", wallpaper: found, url });
        } else {
          set({ status: "empty", wallpaper: null, url: null });
        }
      } catch {
        // No IndexedDB (private window, storage blocked): the picture is
        // unavailable, but the rest of the appearance page still works.
        // Not a save failure, so no error line — choosing a file will say so
        // if storage really refuses it.
        set({ status: "empty", error: null });
      } finally {
        reading = null;
      }
    })();
    return reading;
  },

  choose: async (file) => {
    if (!file.type.startsWith("image/")) {
      set({ error: "unsupported" });
      return;
    }
    if (file.size > MAX_WALLPAPER_BYTES) {
      set({ error: "too-large" });
      return;
    }
    set({ status: "loading", error: null });
    try {
      const size = await sizeOf(file);
      const wallpaper: Wallpaper = {
        blob: file,
        name: file.name || "wallpaper",
        width: size.width,
        height: size.height,
      };
      await writeWallpaper(wallpaper);
      const url = URL.createObjectURL(file);
      swapUrl(url);
      set({ status: "ready", wallpaper, url, error: null });
    } catch (error) {
      set({
        // A failed save leaves the previous picture in place and usable.
        status: get().wallpaper ? "ready" : "empty",
        error: error instanceof Error && error.message === "image" ? "unreadable" : "failed",
      });
    }
  },

  clear: async () => {
    try {
      await dropWallpaper();
    } catch {
      /* already gone, or storage blocked: the visible copy goes anyway */
    }
    swapUrl(null);
    set({ status: "empty", wallpaper: null, url: null, error: null });
  },
}));
