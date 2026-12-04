/**
 * Editing a score by hand: the ABC text on the left, the staff it draws on the
 * right, and one knob that matters to a non-musician — the tempo.
 *
 * The composer's score box is a small textarea, which is the right shape for
 * "paste a score and sing it" and the wrong one for "change a few notes": ABC
 * is line-based, and a 60-line score inside a 288px box is unreadable while
 * editing. This dialog is the same text with room around it, a live preview so
 * every keystroke shows what it did to the melody, and the composer's own
 * preview so the change can be heard before it is applied.
 *
 * The tempo field is deliberately not a second copy of the score: it rewrites
 * the `Q:` header in the text, so there is one source of truth and editing one
 * side is visible on the other.
 */

import { useEffect, useState } from "react";
import { RotateCcwIcon } from "@/lib/icons";

import { ScoreView } from "@/components/score-view";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** The `Q:1/4=96` tempo, if the score states one. */
function tempoOf(abc: string): number | null {
  const match = /^Q:\s*1\/4\s*=\s*(\d+)/m.exec(abc);
  return match ? Number(match[1]) : null;
}

/**
 * Set the tempo in place. A score that already names one has its line replaced;
 * one that does not gets a `Q:` header after the length line, which is where ABC
 * readers look for it.
 */
function withTempo(abc: string, bpm: number): string {
  const line = `Q:1/4=${bpm}`;
  if (/^Q:.*$/m.test(abc)) return abc.replace(/^Q:.*$/m, line);
  const lines = abc.split("\n");
  const length = lines.findIndex((l) => /^L:/.test(l));
  const at = length >= 0 ? length + 1 : lines.findIndex((l) => /^K:/.test(l));
  if (at >= 0) lines.splice(at, 0, line);
  else lines.unshift(line);
  return lines.join("\n");
}

export interface ScoreEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The score to edit — what the box holds now. */
  score: string;
  /** Applied when the dialog is confirmed. */
  onSave: (score: string) => void;
}

export function ScoreEditorDialog({ open, onOpenChange, score, onSave }: ScoreEditorDialogProps) {
  const [draft, setDraft] = useState(score);
  /** What the staff draws: the draft, but only after typing pauses, so abcjs is
   *  not re-laying out a sixty-line score on every keystroke. */
  const [preview, setPreview] = useState(score);

  // A fresh copy each time it opens: cancel must leave the box untouched, and
  // a dialog that remembered an abandoned edit would be a trap.
  useEffect(() => {
    if (!open) return;
    setDraft(score);
    setPreview(score);
  }, [open, score]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => setPreview(draft), 450);
    return () => window.clearTimeout(timer);
  }, [draft, open]);

  const bpm = tempoOf(draft);
  const dirty = draft !== score;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Edit the score</DialogTitle>
          <DialogDescription>
            Change the tempo, or the notes themselves — the staff redraws as you type, and the
            preview beside it plays what is in the box.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="min-w-0">
            <div className="mb-2 flex items-end justify-between gap-2">
              <div className="flex items-center gap-2">
                <Label htmlFor="score-tempo" className="text-xs">
                  Tempo
                </Label>
                <Input
                  id="score-tempo"
                  inputMode="numeric"
                  value={bpm ?? ""}
                  placeholder="—"
                  onChange={(e) => {
                    const n = Number(e.target.value.replace(/\D/g, ""));
                    if (!n) return;
                    setDraft((current) => withTempo(current, Math.min(300, Math.max(30, n))));
                  }}
                  className="h-7 w-16 font-mono text-xs"
                />
                <span className="text-muted-foreground text-xs">BPM</span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 text-xs"
                disabled={!dirty}
                onClick={() => setDraft(score)}
              >
                <RotateCcwIcon className="size-3.5" />
                Reset
              </Button>
            </div>
            <Textarea
              aria-label="Score (ABC)"
              value={draft}
              spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
              className="h-[46vh] max-h-[46vh] resize-none font-mono text-[11px] leading-relaxed"
            />
          </div>

          <div className="min-w-0">
            <p className="text-muted-foreground mb-2 text-xs">What it plays</p>
            {preview.trim() ? (
              <ScoreView score={preview} compact bare className="max-h-[46vh] overflow-y-auto" />
            ) : (
              <p className="text-muted-foreground rounded-lg border border-dashed p-6 text-center text-xs">
                Nothing to draw yet.
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              onSave(draft);
              onOpenChange(false);
            }}
          >
            Use this score
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
