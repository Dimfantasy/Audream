/**
 * Cross-screen handoff for "reuse prompt": the Library drops a prefill here and
 * navigates to Generate, which applies it once and clears it.
 */

import { create } from "zustand";
import type { Sound } from "./api";

export interface GeneratePrefill {
  model: string;
  prompt: string;
  negative_prompt: string;
  lyrics: string;
  track_name: string;
  /** The engine the source take ran on, when its model has a choice. */
  engine?: string | null;
  /** The arrangement plan / score to put in the workbench, for "regenerate". */
  plan?: string;
  score?: string;
  /** Score mode to open with; a take with no score regenerates with none. */
  cot?: "full" | "melody" | "off";
  /** The arrangement seed and flow sampler ACE Music used, for a replay. */
  melody_seed?: number | null;
  sampler?: string | null;
  /** Set for "same arrangement, new performance": the workbench then asks
   *  the server to render from this take's saved music codes. */
  replay_sound_id?: string;
  replay_source_name?: string;
  duration_s: number;
  seed: number | null;
  steps: number | null;
  cfg: number | null;
  tags: string[];
}

interface PrefillState {
  prefill: GeneratePrefill | null;
  setPrefill: (p: GeneratePrefill | null) => void;
}

export const usePrefillStore = create<PrefillState>((set) => ({
  prefill: null,
  setPrefill: (prefill) => set({ prefill }),
}));

export function prefillFromSound(
  sound: Sound,
  /** Carry the take's plan and score as well as its words and knobs. */
  withComposition = false,
): GeneratePrefill {
  return {
    model: sound.model,
    prompt: sound.prompt,
    negative_prompt: sound.negative_prompt ?? "",
    lyrics: sound.lyrics ?? "",
    track_name: sound.track_name ?? "",
    engine: sound.engine ?? null,
    ...(withComposition
      ? {
          plan: sound.plan ?? "",
          score: sound.score ?? "",
          cot: sound.score?.trim() ? "full" : "off",
        }
      : {}),
    duration_s: sound.duration_s,
    seed: sound.seed ?? null,
    steps: sound.steps ?? null,
    cfg: sound.cfg ?? null,
    tags: sound.tags,
  };
}

/**
 * Prime the workbench to re-render a take from its saved ACE Music codes.
 *
 * The style, words, plan, score and seeds come along so the form shows what
 * is being replay, and so the server can confirm the arrangement is still the
 * one those codes were written under. The user's actual choices are seed,
 * steps and sampler; the store drops this tie as soon as anything that shaped
 * the codes changes.
 */
export function replayFromSound(sound: Sound): GeneratePrefill {
  return {
    ...prefillFromSound(sound, true),
    melody_seed: sound.melody_seed ?? null,
    sampler: sound.sampler ?? null,
    replay_sound_id: sound.id,
    replay_source_name: sound.name,
  };
}
