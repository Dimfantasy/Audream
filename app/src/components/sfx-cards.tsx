/**
 * Functional cards for the sound-effect workbench.
 *
 * Same contract as `voice-cards.tsx`: a card appears only when the model
 * declares the capability, and what it writes is a real request option that
 * `wireRequestOptions` lets through. Today that is Stable Audio 3's sampler
 * choice — measured on the Small SFX checkpoint, same seed and prompt, 3 s,
 * 8 steps: the default `pingpong` and an explicit `pingpong` come out byte for
 * byte identical, while `euler` is a different take (rms 0.0231 → 0.0326).
 * MOSS-SoundEffect v2 has no card of its own beyond the negative prompt the
 * composer already offers, and MiDashengLM-Gen's stop controls measured as
 * no-ops, so neither gets one.
 */

import { Button } from "@/components/ui/button";
import { Card } from "@/components/voice-cards";
import type { Model } from "@/lib/api";
import type { ComposerSettings } from "@/lib/session-store";

interface CardProps {
  model: Model;
  options: Record<string, string>;
  onChange: (patch: Partial<ComposerSettings>) => void;
  disabled?: boolean;
}

/** Write options, or remove them when the value is null — an absent key is
 *  what the engine treats as its own default. */
function put(
  options: Record<string, string>,
  onChange: CardProps["onChange"],
  patch: Record<string, string | null>,
): void {
  const next = { ...options };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === "") delete next[key];
    else next[key] = value;
  }
  onChange({ requestOptions: next });
}

/** The two samplers Stable Audio 3 declares. `pingpong` is the engine's own
 *  default, so picking it clears the key instead of sending a redundant value. */
const SAMPLERS = [
  { value: "pingpong", label: "乒乓（默认）" },
  { value: "euler", label: "欧拉" },
];

export function SfxCards({ model, options, onChange, disabled }: CardProps) {
  const sampler = model.supports.sampler_control === true;
  if (!sampler) return null;
  const current = options.sampler_mode ?? "pingpong";
  return (
    <div className="space-y-2">
      <Card title="采样器">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="采样器">
          {SAMPLERS.map((choice) => (
            <Button
              key={choice.value}
              type="button"
              size="sm"
              variant={current === choice.value ? "secondary" : "outline"}
              aria-pressed={current === choice.value}
              disabled={disabled}
              className="h-7 px-2 text-xs"
              onClick={() =>
                put(options, onChange, {
                  sampler_mode: choice.value === "pingpong" ? null : choice.value,
                })
              }
            >
              {choice.label}
            </Button>
          ))}
        </div>
        <p className="text-muted-foreground/80 text-[11px] leading-snug">
          同一个种子和提示词，换采样器会出另一条声音；两个都是模型自己的采样器。
        </p>
      </Card>
    </div>
  );
}
