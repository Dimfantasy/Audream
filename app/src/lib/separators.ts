/**
 * Which stem separators this machine can actually run, and what each of them
 * writes.
 *
 * Shared by everything that can start a split — the picker dialog, the
 * composer's inline "split this" chips, and the generate request that names a
 * separator — because all three have to agree on two things the model list
 * alone does not spell out:
 *
 *  - **only installed ones count.** Listing a 240 MB model that is not on disk
 *    and failing at load time is the same mistake as listing an audio model
 *    nobody downloaded.
 *  - **each one has its own stems.** HTDemucs writes four, HTDemucs 6-stem
 *    writes six, and both RoFormers write two (a vocal and everything else).
 *    A picker offering "guitar" to a 4-stem model, or four names to a 2-stem
 *    one, is describing a different model than the one that will run.
 */

import { COMMON_STEM_NAMES, type Model } from "@/lib/api";

export interface Separator {
  id: string;
  /** Display name without the "(audio.cpp)" every row shares. */
  name: string;
  stems: string[];
}

/** The installed separators, in the order the model list gives them. */
export function separators(models: Model[] | undefined): Separator[] {
  return (models ?? [])
    .filter((m) => m.task === "sep" && (m.status === "installed" || m.status === "loaded"))
    .map((m) => ({
      id: m.id,
      name: m.name.replace(/\s*\(audio\.cpp\)\s*$/i, ""),
      stems: m.stem_names?.length ? m.stem_names : [...COMMON_STEM_NAMES],
    }));
}
