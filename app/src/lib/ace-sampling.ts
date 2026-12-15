/**
 * ACE Music's three language-model sampling stages.
 *
 * The engine takes one object per stage (`plan_sampling`, `abc_sampling`,
 * `music_sampling`) with five numbers. The workbench keeps them in the same
 * `requestOptions` bag as the family's other real fields, serialised as JSON
 * under those three keys. Empty boxes are left out of the object so the
 * engine's own release defaults apply — the same contract as the YuE2 audio
 * codes controls, with the engine's ranges shown beside the inputs.
 */

export type AceSamplingField =
  | "temperature"
  | "top_p"
  | "top_k"
  | "repetition_penalty"
  | "penalty_window";

export type AceSamplingStageId = "plan_sampling" | "abc_sampling" | "music_sampling";

export type AceSamplingValues = Partial<Record<AceSamplingField, number>>;

export const ACE_SAMPLING_FIELDS: readonly {
  id: AceSamplingField;
  label: string;
}[] = [
  { id: "temperature", label: "Temperature" },
  { id: "top_p", label: "Top P" },
  { id: "top_k", label: "Top K" },
  { id: "repetition_penalty", label: "Repetition penalty" },
  { id: "penalty_window", label: "Penalty window" },
];

/** Defaults from the engine's release recipe (`sampling.h`), indexed by stage. */
export const ACE_SAMPLING_STAGES: readonly {
  id: AceSamplingStageId;
  label: string;
  defaults: Record<AceSamplingField, number>;
}[] = [
  {
    id: "plan_sampling",
    label: "Plan stage",
    defaults: {
      temperature: 1.0,
      top_p: 0.9,
      top_k: 30,
      repetition_penalty: 1.0,
      penalty_window: 0,
    },
  },
  {
    id: "abc_sampling",
    label: "Score stage",
    defaults: {
      temperature: 0.7,
      top_p: 0.9,
      top_k: 30,
      repetition_penalty: 1.005,
      penalty_window: 100,
    },
  },
  {
    id: "music_sampling",
    label: "Music codes stage",
    defaults: {
      temperature: 1.0,
      top_p: 0.95,
      top_k: 100,
      repetition_penalty: 1.2,
      penalty_window: 50,
    },
  },
];

const FIELDS = new Set<string>(ACE_SAMPLING_FIELDS.map((field) => field.id));

/** Read one stage's overrides out of the JSON kept in `request_options`. */
export function readAceSampling(raw: string | null | undefined): AceSamplingValues {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const source = parsed as Record<string, unknown>;
    const values: AceSamplingValues = {};
    for (const [key, value] of Object.entries(source)) {
      if (!FIELDS.has(key) || typeof value !== "number" || !Number.isFinite(value)) continue;
      values[key as AceSamplingField] = value;
    }
    return values;
  } catch {
    return {};
  }
}

/** Put one value back, keeping the other overrides of that stage. */
export function setAceSamplingField(
  options: Record<string, string>,
  stage: AceSamplingStageId,
  field: AceSamplingField,
  value: number | null,
): Record<string, string> {
  const values = readAceSampling(options[stage]);
  if (value === null) delete values[field];
  else values[field] = value;
  const next = { ...options };
  if (Object.keys(values).length === 0) delete next[stage];
  else next[stage] = JSON.stringify(values);
  return next;
}

/** Drop every stage override, leaving the family's other request options alone. */
export function clearAceSampling(options: Record<string, string>): Record<string, string> {
  const next = { ...options };
  for (const stage of ACE_SAMPLING_STAGES) delete next[stage.id];
  return next;
}

/** How many overrides are currently set, across the three stages. */
export function aceSamplingCount(options: Record<string, string>): number {
  return ACE_SAMPLING_STAGES.reduce(
    (count, stage) => count + Object.keys(readAceSampling(options[stage.id])).length,
    0,
  );
}
