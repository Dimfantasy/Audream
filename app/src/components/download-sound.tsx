/**
 * Handing one sound to the user, with the rate it is written at.
 *
 * A download used to be the stored file and nothing else. The one real choice
 * a take offers is the sample rate it leaves at — a video edit or a mastering
 * chain may want 96 kHz, while the take itself is 48 — so clicking Download
 * asks, the same way the library's export used to. Everything below the take's
 * own rate would be a lossy step for nothing, so the list only carries the
 * rates above it; a take already at the top of the list, or an mp3 delivery,
 * just downloads.
 *
 * Returns the trigger's click handler and the dialog to render beside it, so
 * every place that offers a download (card, page, player, studio clip) shows
 * the same one surface instead of its own copy.
 */

import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Sound } from "@/lib/api";
import { downloadSound, type DownloadFormat } from "@/lib/format";

/** Delivery rates a download can be written at, besides its own. */
const RATES = [44100, 48000, 88200, 96000, 192000];

export function useSoundDownload({
  sound,
  format,
}: {
  sound: Sound | null;
  /** The user's download preference; a compressed format cannot carry a rate. */
  format?: DownloadFormat;
}): { start: () => void; busy: boolean; dialog: ReactNode } {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const inflight = useRef<AbortController | null>(null);
  /** "own" = the file as stored; a number = written again at that rate. */
  const [rate, setRate] = useState("own");

  const own = sound?.sample_rate ?? 0;
  // Only WAV at a rate above the take's own is a question worth asking: an
  // imported file may already be at 192 kHz, and a catalogue track is not a
  // library WAV at all.
  const higher = RATES.filter((hz) => hz > own);
  const compressed = format === "mp3" || format === "flac";
  const hasChoice =
    sound !== null && sound.file.startsWith("/files/") && !compressed && higher.length > 0;

  const run = async (target?: number) => {
    if (!sound) return;
    const controller = new AbortController();
    inflight.current = controller;
    setBusy(true);
    try {
      const delivered = await downloadSound(sound.file, sound.name, format, target, {
        signal: controller.signal,
      });
      if (compressed && delivered === "wav") {
        // ffmpeg is not bundled, so the server hands back the WAV it has and
        // says so in a header. Naming the format the person asked for is the
        // only way they can tell that apart from the setting not working.
        toast.info(`Downloaded as WAV — ${format} needs ffmpeg on the server`, {
          description: "Install ffmpeg and it'll transcode automatically next time.",
        });
      }
      setOpen(false);
    } catch (error) {
      // Cancelling is an answer, not a failure.
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        toast.error("Download failed");
      }
    } finally {
      inflight.current = null;
      setBusy(false);
    }
  };

  const start = () => {
    if (!sound) return;
    if (!hasChoice) {
      void run();
      return;
    }
    // Every download starts from the take as it is stored: a rate picked for
    // one file should not quietly become the default for the next.
    setRate("own");
    setOpen(true);
  };

  const dialog = (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Closing during a transfer is how it gets cancelled: no question
        // about the file is left open once the dialog is gone.
        if (!next) inflight.current?.abort();
        setOpen(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Download</DialogTitle>
          <DialogDescription>
            Above a sound&apos;s own rate the audio is resampled: a wider file, not a clearer one.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="download-rate" className="text-xs">
            Sample rate
          </Label>
          <Select value={rate} onValueChange={setRate} disabled={busy}>
            <SelectTrigger id="download-rate" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="own">Own rate</SelectItem>
              {higher.map((hz) => (
                <SelectItem key={hz} value={String(hz)}>
                  {`${hz / 1000} kHz`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* A widened file is written on the server before the first byte
            moves — a 3-minute take at 96 kHz takes about half a minute — so
            cancelling has to stay possible while the button reports the wait. */}
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => {
              inflight.current?.abort();
              setOpen(false);
            }}
          >
            Cancel
          </Button>
          <Button
            onClick={() => void run(rate === "own" ? undefined : Number(rate))}
            disabled={busy}
          >
            {busy ? "Downloading…" : "Download"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { start, busy, dialog };
}
