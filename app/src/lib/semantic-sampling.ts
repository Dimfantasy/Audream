/**
 * The audio-codes stage's sampling, as the composer screen offers it.
 *
 * This is the stage that writes the codec stream the decoder turns into audio,
 * so its repetition penalty is the one that can quiet a looping instrumental —
 * the score stage's only wrecks the score. The screen shows the checkpoint's
 * own preset as a placeholder; a field left empty is not sent, and the engine
 * fills it from that preset.
 */

export interface SemanticSampling {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  repetition_penalty?: number;
  penalty_window?: number;
  min_tokens?: number;
}

/** The checkpoint's own preset, shown as the placeholder of each field. */
export const SEMANTIC_DEFAULTS = {
  temperature: 1.0,
  topP: 0.95,
  topK: 100,
  repetitionPenalty: 1.2,
  penaltyWindow: 50,
  minTokens: 200,
} as const;

export interface SemanticSettings {
  temperature: number | null;
  topP: number | null;
  topK: number | null;
  repetitionPenalty: number | null;
  penaltyWindow: number | null;
  minTokens: number | null;
}

/** The override to send, or null when every field is still on its default. */
export function buildSemanticSampling(settings: SemanticSettings): SemanticSampling | null {
  const out: SemanticSampling = {};
  if (settings.temperature != null) out.temperature = settings.temperature;
  if (settings.topP != null) out.top_p = settings.topP;
  if (settings.topK != null) out.top_k = settings.topK;
  if (settings.repetitionPenalty != null) out.repetition_penalty = settings.repetitionPenalty;
  if (settings.penaltyWindow != null) out.penalty_window = settings.penaltyWindow;
  if (settings.minTokens != null) out.min_tokens = settings.minTokens;
  return Object.keys(out).length ? out : null;
}
