/**
 * The score as patterns, with edits kept until they are saved.
 *
 * The Pattern editor is a second way of editing a song's composition: the ABC
 * score is split into blocks (one `V:` block per pattern), each block gets its
 * own note list, and saving writes only the blocks that changed back into the
 * ABC. That is the important promise — editing the intro's piano roll must not
 * rewrite the chorus, and must not touch the header, the section comments or
 * the chords.
 *
 * A draft lives here rather than in the panel because the panel unmounts every
 * time the dock switches tabs, and unsaved notes vanishing on the way to the
 * mixer would make the editor untrustworthy. Drafts are keyed by sound, so
 * moving between clips and back keeps each one's unsaved edits.
 *
 * Nothing here persists to the server: `commit` is called only after a save
 * succeeded, and rebuilds the note lists from the score the server accepted so
 * the roll shows exactly what was stored.
 */

import { create } from "zustand";

import type { MidiNote } from "@/lib/midi";
import type { RollNote } from "@/lib/midi-store";
import { parseScorePatterns } from "@/lib/score-patterns";
import type { ScorePatternDoc } from "@/lib/score-patterns";

export interface PatternDraft {
  /** The score the draft was loaded from (or last saved as). */
  baseScore: string;
  /** The unedited score, split into voices, sections and blocks. */
  doc: ScorePatternDoc;
  /** Every pattern's notes, relative to its own start, keyed by pattern id. */
  notes: Record<string, RollNote[]>;
  /** Patterns changed since `baseScore`. */
  dirty: string[];
  selectedPatternId: string | null;
}

interface PatternState {
  drafts: Record<string, PatternDraft>;
  /** Load a sound's score into a draft the first time it is opened. A draft
   *  that already exists is kept, unsaved edits included. */
  ensure: (soundId: string, score: string) => void;
  selectPattern: (soundId: string, patternId: string) => void;
  addNotes: (soundId: string, patternId: string, notes: MidiNote[]) => RollNote[];
  updateNote: (
    soundId: string,
    patternId: string,
    id: string,
    patch: Partial<MidiNote>,
  ) => void;
  removeNote: (soundId: string, patternId: string, id: string) => void;
  /** Put one pattern back to the score it was loaded from. */
  resetPattern: (soundId: string, patternId: string) => void;
  /** Rebuild a draft from the score the server accepted. */
  commit: (soundId: string, score: string) => void;
}

let counter = 0;

/** Notes from a pattern become the roll's draggable notes. */
function withIds(notes: MidiNote[]): RollNote[] {
  return notes.map((note) => {
    counter += 1;
    return { ...note, id: `p${counter}` };
  });
}

function buildDraft(score: string, selectedPatternId: string | null): PatternDraft {
  const doc = parseScorePatterns(score);
  const notes: Record<string, RollNote[]> = {};
  for (const pattern of doc.patterns) notes[pattern.id] = withIds(pattern.notes);
  // Open on a pattern that has something to edit: the first Vocal block of a
  // generated song is usually rests, and an empty roll is a poor first view of
  // a score that does have notes. A selected pattern that still exists wins,
  // so saving or switching voices does not jump the editor somewhere else.
  const withNotes = doc.patterns.find((pattern) => pattern.notes.length > 0);
  const selected =
    selectedPatternId !== null && doc.patterns.some((p) => p.id === selectedPatternId)
      ? selectedPatternId
      : (withNotes?.id ?? doc.patterns[0]?.id ?? null);
  return { baseScore: score, doc, notes, dirty: [], selectedPatternId: selected };
}

function markDirty(draft: PatternDraft, patternId: string): string[] {
  return draft.dirty.includes(patternId) ? draft.dirty : [...draft.dirty, patternId];
}

function updateDraft(
  state: PatternState,
  soundId: string,
  update: (draft: PatternDraft) => PatternDraft,
): PatternState {
  const draft = state.drafts[soundId];
  if (!draft) return state;
  return { ...state, drafts: { ...state.drafts, [soundId]: update(draft) } };
}

export const usePatternStore = create<PatternState>((set) => ({
  drafts: {},

  ensure: (soundId, score) =>
    set((state) => {
      if (state.drafts[soundId]) return state;
      return {
        ...state,
        drafts: { ...state.drafts, [soundId]: buildDraft(score, null) },
      };
    }),

  selectPattern: (soundId, patternId) =>
    set((state) =>
      updateDraft(state, soundId, (draft) =>
        draft.doc.patterns.some((p) => p.id === patternId)
          ? { ...draft, selectedPatternId: patternId }
          : draft,
      ),
    ),

  addNotes: (soundId, patternId, notes) => {
    const added = withIds(notes);
    set((state) =>
      updateDraft(state, soundId, (draft) => ({
        ...draft,
        notes: { ...draft.notes, [patternId]: [...(draft.notes[patternId] ?? []), ...added] },
        dirty: markDirty(draft, patternId),
      })),
    );
    return added;
  },

  updateNote: (soundId, patternId, id, patch) =>
    set((state) =>
      updateDraft(state, soundId, (draft) => ({
        ...draft,
        notes: {
          ...draft.notes,
          [patternId]: (draft.notes[patternId] ?? []).map((note) =>
            note.id === id ? { ...note, ...patch } : note,
          ),
        },
        dirty: markDirty(draft, patternId),
      })),
    ),

  removeNote: (soundId, patternId, id) =>
    set((state) =>
      updateDraft(state, soundId, (draft) => ({
        ...draft,
        notes: {
          ...draft.notes,
          [patternId]: (draft.notes[patternId] ?? []).filter((note) => note.id !== id),
        },
        dirty: markDirty(draft, patternId),
      })),
    ),

  resetPattern: (soundId, patternId) =>
    set((state) =>
      updateDraft(state, soundId, (draft) => {
        const baseline = draft.doc.patterns.find((p) => p.id === patternId);
        if (!baseline) return draft;
        return {
          ...draft,
          notes: { ...draft.notes, [patternId]: withIds(baseline.notes) },
          dirty: draft.dirty.filter((id) => id !== patternId),
        };
      }),
    ),

  commit: (soundId, score) =>
    set((state) => {
      const previous = state.drafts[soundId];
      try {
        return {
          ...state,
          drafts: {
            ...state.drafts,
            [soundId]: buildDraft(score, previous?.selectedPatternId ?? null),
          },
        };
      } catch {
        return state;
      }
    }),
}));

/** The note lists for the patterns that changed, without the roll's ids. */
export function dirtyNotes(draft: PatternDraft): Record<string, MidiNote[]> {
  const out: Record<string, MidiNote[]> = {};
  for (const patternId of draft.dirty) {
    out[patternId] = (draft.notes[patternId] ?? []).map(
      ({ note, velocity, start_s, duration_s }) => ({ note, velocity, start_s, duration_s }),
    );
  }
  return out;
}
