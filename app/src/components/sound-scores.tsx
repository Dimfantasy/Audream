/**
 * A take's scores: the one it was sung from, and the ones read off parts of it.
 *
 * The whole-take score belongs to the render — the engine composed it before
 * it sang. A section score is made afterwards, by reading a highlighted range
 * with SheetSage2 ("from audio to score"), and is kept with the range it came
 * from so the staff says which stretch of the take it describes. Three of
 * those at most: four staves stacked in a details panel is not something
 * anyone reads. The whole-take score has no delete button — it is half of what
 * the take is, and nothing in a details panel should be able to throw that
 * away; a section score can go, with the usual confirm.
 *
 * Every score can leave as a file or come back as notes: `.mid` for another
 * tool, and "load into the MIDI panel" for rendering it here on an instrument
 * (the roll and the roll's writer are the same library the piano roll uses).
 */

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { AudioLinesIcon, DownloadIcon, Loader2Icon, Trash2Icon } from "@/lib/icons";
import { toast } from "sonner";

import { ScoreView } from "@/components/score-view";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { abcToScore } from "@/lib/abc";
import { saveBlob, formatDuration } from "@/lib/format";
import { writeMidiFile } from "@/lib/midi";
import { useMidiStore } from "@/lib/midi-store";
import { useCreateStory, useDeleteSoundScore } from "@/lib/queries";
import { useStudioIntent } from "@/lib/studio-intent";
import type { Job, Sound, SoundScore } from "@/lib/api";

/** How many section scores a take keeps. The server enforces the same cap;
 *  this copy is what the panel counts its slots with. */
export const MAX_SECTION_SCORES = 3;

export function SoundScores({
  sound,
  job,
  onRead,
}: {
  sound: Sound;
  job: Job | null;
  /** Ask the engine to read a score from the take. Passed by the caller that
   *  owns the job, so the section heading is also a way in — the toolbar icon
   *  is easy to miss in a narrow panel. */
  onRead?: () => void;
}) {
  const scores = sound.scores ?? [];
  const reading = job !== null && (job.status === "queued" || job.status === "running");
  const remove = useDeleteSoundScore();
  const createStory = useCreateStory();
  const navigate = useNavigate();
  const [pending, setPending] = useState<SoundScore | null>(null);

  const saveMidi = (abc: string, name: string): void => {
    const { notes, bpm } = abcToScore(abc);
    if (notes.length === 0) {
      toast.error("This score has no notes to export");
      return;
    }
    const bytes = writeMidiFile(notes, bpm);
    void saveBlob(new Blob([bytes as BlobPart], { type: "audio/midi" }), `${name}.mid`);
  };

  const loadIntoRoll = (abc: string): void => {
    const { notes, bpm } = abcToScore(abc);
    if (notes.length === 0) {
      toast.error("This score has no notes to load");
      return;
    }
    const store = useMidiStore.getState();
    store.setBpm(bpm);
    store.setNotes(notes);
    // The MIDI panel is a panel *of a studio*: there is nowhere else it can
    // be, so the click takes the notes to a studio rather than naming a place
    // to go and look for. A studio of its own, so the take lands somewhere it
    // is the only thing, and the intent opens the panel on arrival.
    useStudioIntent.getState().want("midi");
    createStory.mutate(
      {
        title: sound.name || null,
        projectId: sound.effective_project_id ?? null,
        builder: "music",
      },
      {
        onSuccess: (story) => {
          navigate(`/studio/music/${story.id}`);
          toast.success("Loaded into the MIDI panel", {
            description: "Render it there on an instrument; the notes are waiting.",
          });
        },
      },
    );
  };

  const actions = (abc: string, name: string): React.ReactNode => (
    <div className="flex items-center gap-0.5">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Save this score as a .mid file"
        title="Save this score as a .mid file"
        onClick={() => saveMidi(abc, name)}
      >
        <DownloadIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Load this score into the MIDI panel"
        title="Load this score into the MIDI panel"
        onClick={() => loadIntoRoll(abc)}
      >
        <AudioLinesIcon />
      </Button>
    </div>
  );

  // Nothing to show and nothing on the way: the panel is already long, and an
  // empty "Score" heading would only be a promise of something that is not
  // here. The entry point lives in the editor's toolbar.
  if (!sound.score && scores.length === 0 && !reading && !onRead) return null;

  return (
    <section className="border-border/60 mt-4 border-t pt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-medium">Score</h4>
        <div className="flex items-center gap-2">
          {onRead && !reading && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-[11px]"
              onClick={onRead}
              disabled={scores.length >= MAX_SECTION_SCORES}
            >
              Read a score
            </Button>
          )}
          <span className="text-muted-foreground text-[11px] tabular-nums">
            {scores.length} / {MAX_SECTION_SCORES}
          </span>
        </div>
      </div>

      {reading && (
        <p className="text-muted-foreground mt-1 inline-flex items-center gap-1.5 text-xs">
          <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
          <span>Reading the recording…</span>
          <span className="tabular-nums">{Math.round((job?.progress ?? 0) * 100)}%</span>
        </p>
      )}

      {sound.score && (
        <div className="mt-1">
          <div className="text-muted-foreground flex items-baseline justify-between gap-2 text-[11px]">
            <span>Whole take</span>
            <div className="flex items-center gap-2">
              <span className="tabular-nums">{sound.score.split("\n").length} lines</span>
              {actions(sound.score, sound.name)}
            </div>
          </div>
          {sound.edit === "extend" && (
            <p className="text-muted-foreground mt-1 text-[11px] leading-snug">
              Continues the score of the take it was extended from — the extension adds no new
              bars.
            </p>
          )}          <ScoreView score={sound.score} compact />
        </div>
      )}

      {scores.map((score) => (
        <div key={score.id} className="border-border/60 mt-3 border-t pt-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium tabular-nums">
              {formatDuration(score.start_s)} – {formatDuration(score.end_s)}
              <span className="text-muted-foreground ml-1.5 font-normal">
                ({formatDuration(score.end_s - score.start_s)})
              </span>
            </span>
            <div className="flex items-center gap-0.5">
              {actions(score.abc, `${sound.name} ${formatDuration(score.start_s)}`)}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Delete this section score"
                onClick={() => setPending(score)}
              >
                <Trash2Icon />
              </Button>
            </div>
          </div>
          <ScoreView score={score.abc} compact />
        </div>
      ))}

      <Dialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete this section score?</DialogTitle>
            <DialogDescription>
              The score for this stretch is dropped. The audio and the whole-take score stay.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                if (pending) remove.mutate({ id: sound.id, scoreId: pending.id });
                setPending(null);
              }}
            >
              Delete score
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
