/**
 * The score's voices as patterns, and the roll that edits one of them.
 *
 * A generated song is audio, so there is nothing to "open in a piano roll"
 * unless the composition behind it is kept — and for ACE Music and YuE2 it is:
 * the ABC score names the Vocal and Ins melody lines and marks its sections.
 * This panel turns each voice block into a Pattern, shows the two voices as a
 * rack, and opens the selected block in the same roll the MIDI take uses.
 *
 * The scope is deliberately honest. Drums, bass and every other part are not
 * in the score; they stay audio tracks. Changing a note here changes the
 * composition, not the take already on disk: "Regenerate" saves the score and
 * opens Generate with it filled in, because only a new render can turn the
 * edited notes back into sound.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { LoaderCircleIcon, PlayIcon, SquareIcon } from "@/lib/icons";
import { toast } from "sonner";

import { PianoRollSurface } from "@/components/piano-roll";
import { Button } from "@/components/ui/button";
import { applyPatternEdits, PatternWriteError } from "@/lib/score-patterns";
import type { ScorePatternInfo } from "@/lib/score-patterns";
import { dirtyNotes, usePatternStore } from "@/lib/pattern-store";
import type { RollNote } from "@/lib/midi-store";
import { liveVoice, nowS, unmuteAudio } from "@/lib/midi";
import type { MidiNote, Voice } from "@/lib/midi";
import type { Sound } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The short name a voice is worked with under; the score's own `snm` is often
 *  "Inst." or a full model name, neither of which tells a person which line
 *  they are about to edit. */
function voiceLabel(voice: { id: string; name: string }): string {
  const id = voice.id.toLowerCase();
  if (id.includes("vocal")) return "Vocal melody";
  if (id === "ins" || id.includes("inst")) return "Inst. melody";
  return voice.name || voice.id;
}

/** "intro" → "Intro"; a section written by a human is left as written. */
function sectionTitle(section: string): string {
  if (!section) return "";
  return section.charAt(0).toUpperCase() + section.slice(1);
}

function PatternName({
  pattern,
  ordinal,
  multiple,
}: {
  pattern: Pick<ScorePatternInfo, "section">;
  ordinal: number;
  multiple: boolean;
}) {
  return (
    <>
      {sectionTitle(pattern.section)}
      {multiple ? <> {ordinal + 1}</> : null}
    </>
  );
}

/** One pattern in the roll. The surface is shared with the take roll; only
 *  the notes, their fixed length and the store they write to differ. */
function PatternRoll({
  soundId,
  pattern,
  notes,
  bpm,
  beatsPerBar,
  readOnly,
  playheadS,
}: {
  soundId: string;
  pattern: ScorePatternInfo;
  notes: RollNote[];
  bpm: number;
  beatsPerBar: number;
  readOnly: boolean;
  playheadS: number | null;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const addNotes = useCallback(
    (list: MidiNote[]) => usePatternStore.getState().addNotes(soundId, pattern.id, list),
    [soundId, pattern.id],
  );
  const updateNote = useCallback(
    (id: string, patch: Partial<MidiNote>) =>
      usePatternStore.getState().updateNote(soundId, pattern.id, id, patch),
    [soundId, pattern.id],
  );
  const removeNote = useCallback(
    (id: string) => usePatternStore.getState().removeNote(soundId, pattern.id, id),
    [soundId, pattern.id],
  );

  return (
    <PianoRollSurface
      notes={notes}
      bpm={bpm}
      instrument="keys"
      selectedId={selectedId}
      onSelect={setSelectedId}
      onAdd={addNotes}
      onUpdate={updateNote}
      onRemove={removeNote}
      beatsPerBar={beatsPerBar}
      lengthBeats={pattern.bars * beatsPerBar}
      durationS={pattern.durationS}
      playheadS={playheadS}
      readOnly={readOnly}
    />
  );
}

export interface MusicPatternsPanelProps {
  /** The selected clip's sound. Null when the timeline selection is empty. */
  sound: Sound | null;
  readOnly?: boolean;
  /** Persist the ABC; the studio owns the request and the cache update. */
  onSaveScore: (soundId: string, score: string) => Promise<void>;
  /** Called after the score is saved (or was already clean), with the score to
   *  prefill. The studio opens Generate on it. */
  onRegenerate: (sound: Sound, score: string) => void;
  /** For a clip with no score: the audio editor is where it can be shaped. */
  onOpenAudio?: () => void;
}

export function MusicPatternsPanel({
  sound,
  readOnly = false,
  onSaveScore,
  onRegenerate,
  onOpenAudio,
}: MusicPatternsPanelProps) {
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);

  // The draft is loaded once per sound; switching tabs unmounts this panel,
  // but the store keeps the unsaved notes. A parse failure is shown rather
  // than raising out of the effect and taking the studio down with it.
  useEffect(() => {
    if (!sound?.score) {
      setLoadError(false);
      return;
    }
    try {
      usePatternStore.getState().ensure(sound.id, sound.score);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [sound?.id, sound?.score]);

  const draft = usePatternStore((s) => (sound ? s.drafts[sound.id] : undefined));
  const doc = draft?.doc ?? null;

  const sectionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pattern of doc?.patterns ?? []) {
      const key = `${pattern.voiceIndex}:${pattern.sectionIndex}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [doc]);

  const sectionOrdinals = useMemo(() => {
    const seen = new Map<string, number>();
    const out = new Map<string, number>();
    for (const pattern of doc?.patterns ?? []) {
      const key = `${pattern.voiceIndex}:${pattern.sectionIndex}`;
      const ordinal = seen.get(key) ?? 0;
      out.set(pattern.id, ordinal);
      seen.set(key, ordinal + 1);
    }
    return out;
  }, [doc]);

  const groups = useMemo(
    () =>
      (doc?.voices ?? [])
        .map((voice, voiceIndex) => ({
          voice,
          voiceIndex,
          label: voiceLabel(voice),
          patterns: (doc?.patterns ?? []).filter((pattern) => pattern.voiceIndex === voiceIndex),
        }))
        .filter((group) => group.patterns.length > 0),
    [doc],
  );

  const selected =
    draft?.selectedPatternId != null
      ? (doc?.patterns.find((pattern) => pattern.id === draft.selectedPatternId) ?? null)
      : null;
  const selectedVoice = selected ? (doc?.voices[selected.voiceIndex] ?? null) : null;
  const selectedNotes = selected ? (draft?.notes[selected.id] ?? []) : [];
  const selectedDirty = Boolean(selected && draft?.dirty.includes(selected.id));
  const selectedKey = selected ? `${selected.voiceIndex}:${selected.sectionIndex}` : "";
  const selectedMultiple = (sectionCounts.get(selectedKey) ?? 1) > 1;
  const selectedOrdinal = selected ? (sectionOrdinals.get(selected.id) ?? 0) : 0;
  const chordList = selected ? [...new Set(selected.chords.filter(Boolean))] : [];

  /* ------------------------------------------------------------- audition */
  // A fast loop of the pattern as it stands now. It goes through the same
  // built-in keys the roll auditions single notes with, not the song's own
  // instruments: the real audio still needs a re-render. Keeping it local
  // makes it useful while editing — a note can be checked in a second.
  const [auditioning, setAuditioning] = useState(false);
  const auditioningRef = useRef(false);
  const auditionVoice = useRef<Voice | null>(null);
  const auditionTimers = useRef<number[]>([]);
  const auditionLoop = useRef<number | null>(null);
  const auditionNotes = useRef<MidiNote[]>([]);
  const auditionSeconds = useRef(0);
  /** Where the current loop started on the wall clock, for the playhead. */
  const auditionStart = useRef(0);
  const [auditionS, setAuditionS] = useState(0);

  const clearAuditionTimers = useCallback((): void => {
    for (const timer of auditionTimers.current) window.clearTimeout(timer);
    auditionTimers.current = [];
    if (auditionLoop.current !== null) {
      window.clearTimeout(auditionLoop.current);
      auditionLoop.current = null;
    }
  }, []);

  const dropAudition = useCallback((): void => {
    // Also settles a start that is still waiting on the audio context: the
    // `unmuteAudio().then` below must not create a voice after unmount.
    auditioningRef.current = false;
    clearAuditionTimers();
    auditionVoice.current?.dispose();
    auditionVoice.current = null;
  }, [clearAuditionTimers]);

  const stopAudition = useCallback((): void => {
    auditioningRef.current = false;
    dropAudition();
    setAuditioning(false);
  }, [dropAudition]);

  const scheduleAudition = useCallback((): void => {
    const voice = auditionVoice.current;
    if (!voice || !auditioningRef.current) return;
    // The playhead follows the same clock the note timers are measured on.
    // The first note is scheduled with a 20ms lead, so the line starts there.
    auditionStart.current = performance.now() + 20;
    auditionTimers.current = [];
    for (const note of auditionNotes.current) {
      const atMs = Math.max(0, note.start_s) * 1000;
      auditionTimers.current.push(
        window.setTimeout(() => {
          // `at` is on the context's clock, not "now": 0 is the start of the
          // AudioContext's timeline, so Tone would put the release before the
          // attack and the whole preview would come out silent. A small lead
          // keeps the first note from landing a hair in the past.
          if (auditioningRef.current) {
            voice.play(note.note, note.duration_s, nowS() + 0.02, note.velocity);
          }
        }, atMs),
      );
    }
    // A short breath between repeats, so the last release is not swallowed by
    // the first note of the next pass.
    const gapMs = Math.max(0.4, auditionSeconds.current) * 1000 + 250;
    auditionLoop.current = window.setTimeout(() => {
      if (auditioningRef.current) scheduleAudition();
    }, gapMs);
  }, []);

  const toggleAudition = (): void => {
    if (auditioningRef.current) {
      stopAudition();
      return;
    }
    if (readOnly || selectedNotes.length === 0) return;
    auditioningRef.current = true;
    auditionNotes.current = selectedNotes;
    auditionSeconds.current = selected?.durationS ?? 1;
    auditionStart.current = performance.now() + 20;
    setAuditionS(0);
    setAuditioning(true);
    void unmuteAudio()
      .then(() => {
        if (!auditioningRef.current) return;
        auditionVoice.current = liveVoice("keys");
        scheduleAudition();
      })
      .catch(() => {
        stopAudition();
        toast.error("Could not start the preview");
      });
  };

  // A running loop belongs to the pattern it started on. Switching patterns or
  // editing its notes stops it rather than leaving the old version playing.
  useEffect(() => {
    stopAudition();
  }, [selected?.id, selectedNotes, stopAudition]);
  // A preview's playhead is drawn from the same wall clock as its note timers;
  // it runs only while auditioning, so stopping or an edit removes it with
  // the sound rather than leaving a line gliding over a stopped pattern.
  useEffect(() => {
    if (!auditioning) return;
    let frame = 0;
    const tick = (): void => {
      const elapsed = (performance.now() - auditionStart.current) / 1000;
      setAuditionS(Math.max(0, Math.min(elapsed, auditionSeconds.current)));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [auditioning]);
  // And leaving the tab must not leave a voice running behind it.
  useEffect(() => () => dropAudition(), [dropAudition]);

  const saveDraft = async (): Promise<string | null> => {
    if (!sound || !draft || saving) return null;
    const changed = draft.dirty.length > 0;
    let next = draft.baseScore;
    if (changed) {
      try {
        next = applyPatternEdits(draft.baseScore, dirtyNotes(draft));
      } catch (error) {
        if (error instanceof PatternWriteError && error.code === "overlap") {
          toast.error("Notes overlap", {
            description:
              "ABC keeps one voice per track. Move or shorten the overlapping notes first.",
          });
        } else {
          toast.error("This pattern could not be written to the score.");
        }
        return null;
      }
    }
    setSaving(true);
    try {
      if (changed) {
        await onSaveScore(sound.id, next);
        usePatternStore.getState().commit(sound.id, next);
      }
      return next;
    } catch {
      // The save hook reports its own failure; the draft stays dirty so the
      // edits are still here to retry.
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (): Promise<void> => {
    if (!draft || readOnly || draft.dirty.length === 0) return;
    const next = await saveDraft();
    if (next !== null) {
      toast.success("Score saved", {
        description: "The audio is unchanged. Regenerate to hear the new score.",
      });
    }
  };

  const handleRegenerate = async (): Promise<void> => {
    if (!sound || !draft || readOnly) return;
    const next = await saveDraft();
    if (next !== null) onRegenerate(sound, next);
  };

  if (!sound) {
    return (
      <EmptyState>
        <p className="text-sm">Select a clip with a score to edit its patterns.</p>
      </EmptyState>
    );
  }

  if (!sound.score) {
    return (
      <EmptyState>
        <p className="text-sm font-medium">This clip has no score.</p>
        <p className="text-muted-foreground max-w-md text-xs leading-relaxed">
          Imported audio has no notes to split, and MIDI takes are edited in the piano roll.
          Drums and bass in a generated song are audio too — this editor only sees the Vocal and
          Ins melody lines stored in the score.
        </p>
        {onOpenAudio && (
          <Button variant="outline" size="sm" className="h-7" onClick={onOpenAudio}>
            Open Audio
          </Button>
        )}
      </EmptyState>
    );
  }

  if (loadError) {
    return (
      <EmptyState>
        <p className="text-sm">This score could not be read as patterns.</p>
      </EmptyState>
    );
  }

  if (!draft || !doc) {
    return (
      <EmptyState>
        <p className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
          <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
          <span>Loading…</span>
        </p>
      </EmptyState>
    );
  }

  if (doc.patterns.length === 0) {
    return (
      <EmptyState>
        <p className="text-sm">No patterns in this score.</p>
      </EmptyState>
    );
  }

  if (!selected || !selectedVoice) {
    return (
      <EmptyState>
        <p className="text-sm">This score could not be read as patterns.</p>
      </EmptyState>
    );
  }

  return (
    <section aria-label="Patterns" className="flex h-full min-h-0 flex-col @3xl:flex-row">
      {/* ------------------------------------------------ channel rack */}
      <aside className="border-border/60 max-h-32 shrink-0 overflow-y-auto border-b px-3 py-2 @3xl:max-h-none @3xl:w-56 @3xl:border-r @3xl:border-b-0">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold">Tracks</span>
          <span className="text-muted-foreground text-[11px] tabular-nums">
            {groups.length}
          </span>
        </div>
        <div className="space-y-2">
          {groups.map((group) => (
            <div key={group.voice.id}>
              <div className="mb-1 flex items-center gap-1.5 text-xs font-medium">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    group.voiceIndex === 0 ? "bg-primary" : "bg-emerald-500",
                  )}
                />
                <span className="truncate" title={group.label}>
                  {group.label}
                </span>
              </div>
              <div className="flex flex-wrap gap-1">
                {group.patterns.map((pattern) => {
                  const key = `${pattern.voiceIndex}:${pattern.sectionIndex}`;
                  const multiple = (sectionCounts.get(key) ?? 1) > 1;
                  const ordinal = sectionOrdinals.get(pattern.id) ?? 0;
                  const active = pattern.id === selected.id;
                  return (
                    <Button
                      key={pattern.id}
                      variant="ghost"
                      size="sm"
                      aria-pressed={active}
                      className={cn(
                        "h-6 gap-1 rounded-md px-1.5 text-[11px] font-normal",
                        active
                          ? "bg-primary text-primary-foreground hover:bg-primary/90"
                          : "bg-muted/70 text-foreground hover:bg-muted",
                      )}
                      onClick={() =>
                        usePatternStore.getState().selectPattern(sound.id, pattern.id)
                      }
                    >
                      <PatternName pattern={pattern} ordinal={ordinal} multiple={multiple} />
                      {draft.dirty.includes(pattern.id) && (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            active ? "bg-primary-foreground/80" : "bg-amber-500",
                          )}
                        />
                      )}
                    </Button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <p className="text-muted-foreground mt-2 text-[11px] leading-snug">
          Each block is one pattern. Only the Vocal and Ins melody lines are here; drums and bass
          stay audio.
        </p>
      </aside>

      {/* ----------------------------------------------------- the roll */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-2">
          <span className="truncate text-xs font-medium">{voiceLabel(selectedVoice)}</span>
          <span className="text-muted-foreground text-xs" aria-hidden="true">
            ·
          </span>
          <span className="truncate text-xs font-medium">
            <PatternName
              pattern={selected}
              ordinal={selectedOrdinal}
              multiple={selectedMultiple}
            />
          </span>
          <span className="text-muted-foreground text-xs" aria-hidden="true">
            ·
          </span>
          <span className="text-muted-foreground text-[11px] tabular-nums">
            {selected.bars} <span>bars</span> · {selectedNotes.length}{" "}
            <span>notes</span>
          </span>
          {chordList.length > 0 && (
            <>
              <span className="text-muted-foreground text-xs" aria-hidden="true">
                ·
              </span>
              <span className="text-muted-foreground font-mono text-[11px]">
                {chordList.join(" ")}
              </span>
            </>
          )}
          {selectedDirty && (
            <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
              Unsaved
            </span>
          )}
          <div className="ms-auto flex shrink-0 items-center gap-1">
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              title={
                auditioning
                  ? "Stop the preview"
                  : selectedNotes.length === 0
                    ? "No notes to preview."
                    : "Loop this pattern with the built-in keys"
              }
              disabled={readOnly || saving || selectedNotes.length === 0}
              onClick={toggleAudition}
            >
              {auditioning ? (
                <SquareIcon className="size-3.5" aria-hidden="true" />
              ) : (
                <PlayIcon className="size-3.5" aria-hidden="true" />
              )}
              {auditioning ? "Stop" : "Preview"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={!selectedDirty || saving || readOnly}
              onClick={() => usePatternStore.getState().resetPattern(sound.id, selected.id)}
            >
              Reset
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              title="Write the edited notes back to the score."
              disabled={!selectedDirty || saving || readOnly}
              onClick={() => void handleSave()}
            >
              {saving ? (
                <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {saving ? "Saving…" : "Save score"}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="h-7 px-2 text-xs"
              title="Save the score, then open Generate to re-render the song."
              disabled={saving || readOnly}
              onClick={() => void handleRegenerate()}
            >
              Regenerate
            </Button>
          </div>
        </div>
        <PatternRoll
          key={`${sound.id}:${selected.id}`}
          soundId={sound.id}
          pattern={selected}
          notes={selectedNotes}
          bpm={doc.bpm}
          beatsPerBar={doc.beatsPerBar}
          readOnly={readOnly}
          playheadS={auditioning ? auditionS : null}
        />
      </div>
    </section>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      {children}
    </div>
  );
}
