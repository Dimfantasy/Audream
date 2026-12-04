/**
 * 导入本地音频：把磁盘上的 wav/mp3/m4a/flac/ogg 收进作品库。
 *
 * 解码交给浏览器（`lib/audio-file.ts` 的 `toWav`）：服务端只认 WAV，而
 * Audream 不捆绑 ffmpeg，浏览器自带每种能播格式的解码器。WAV 原样上传，
 * 24-bit/float 不会被顺手压成 16-bit。
 *
 * 导入的声音没有模型可言，所以它自己带一个「分类」——音色页/音乐页/音效页
 * 靠它归位，模型那一栏显示「本地」。
 */

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileAudioIcon, UploadIcon } from "@/lib/icons";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { AUDIO_ACCEPT, stemOf, toWav } from "@/lib/audio-file";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

export type ImportCategory = "voice" | "music" | "sfx";

const CATEGORIES: { id: ImportCategory; label: string }[] = [
  { id: "voice", label: "Voice" },
  { id: "music", label: "Music" },
  { id: "sfx", label: "Sound effect" },
];

export function ImportSoundsDialog({ category = "music" }: { category?: ImportCategory }) {
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [shelf, setShelf] = useState<ImportCategory>(category);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();

  const openWith = (next: boolean) => {
    setOpen(next);
    if (next) setShelf(category);
  };

  const add = (picked: FileList | null) => {
    if (!picked?.length) return;
    setFiles((current) => {
      const seen = new Set(current.map((f) => `${f.name}:${f.size}`));
      return [...current, ...[...picked].filter((f) => !seen.has(`${f.name}:${f.size}`))];
    });
  };

  const run = async () => {
    if (!files.length) return;
    setBusy(true);
    let landed = 0;
    const failed: string[] = [];
    for (const file of files) {
      try {
        const wav = await toWav(file, file.name);
        await api.uploadSound(stemOf(file.name) || "Imported sound", wav, "import", shelf);
        landed++;
      } catch (err) {
        failed.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    await qc.invalidateQueries({ queryKey: ["sounds"] });
    setBusy(false);
    if (landed > 0) {
      toast.success(
        landed === 1 ? "Imported 1 sound" : `Imported ${landed} sounds`,
        { description: "It's in the library, marked as local." },
      );
    }
    if (failed.length) {
      toast.error(failed.length === 1 ? "One file didn't import" : `${failed.length} files didn't import`, {
        description: failed[0],
      });
      // Keep what failed visible so it can be retried or swapped out.
      setFiles((current) => current.filter((f) => failed.some((m) => m.startsWith(`${f.name}:`))));
    } else {
      setFiles([]);
      setOpen(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={openWith}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 gap-1.5">
          <UploadIcon className="size-3.5" />
          Import
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import audio from this computer</DialogTitle>
          <DialogDescription>
            WAV, MP3, M4A, FLAC, OGG — the browser decodes it and the library
            keeps a WAV. Imported sounds carry no model; they show up as local.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <input
            ref={input}
            type="file"
            accept={AUDIO_ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => {
              add(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => input.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              add(e.dataTransfer.files);
            }}
            className="border-border text-muted-foreground hover:border-border-strong/70 hover:text-foreground flex w-full flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 transition-colors"
          >
            <FileAudioIcon className="size-6" aria-hidden="true" />
            <span className="text-sm font-medium">Choose files or drop them here</span>
            <span className="text-xs">Several at a time is fine.</span>
          </button>

          {files.length > 0 && (
            <ul className="max-h-40 space-y-1 overflow-y-auto">
              {files.map((f) => (
                <li
                  key={`${f.name}:${f.size}`}
                  className="bg-field flex items-center gap-2 rounded-md px-2 py-1.5 text-sm"
                  data-i18n-skip
                >
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                    {formatBytes(f.size)}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1.5 text-xs"
                    onClick={() => setFiles((cur) => cur.filter((x) => x !== f))}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <div className="space-y-1.5">
            <Label>Where it belongs</Label>
            <div className="grid grid-cols-3 gap-1.5">
              {CATEGORIES.map((c) => (
                <Button
                  key={c.id}
                  type="button"
                  variant={shelf === c.id ? "default" : "outline"}
                  size="sm"
                  className={cn("justify-center", shelf === c.id && "font-medium")}
                  onClick={() => setShelf(c.id)}
                >
                  {c.label}
                </Button>
              ))}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void run()} disabled={busy || files.length === 0}>
            {busy ? "Importing…" : files.length > 1 ? `Import ${files.length} files` : "Import"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
