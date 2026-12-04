/**
 * The LoRA rack inside the music composer.
 *
 * A LoRA belongs where the song is written, not on a page of its own: it is a
 * property of this render ("this one with the chanson adapter, at 0.8"), the
 * same way the score and the length are. So the composer carries the mounted
 * adapters as cards — one strength each, an × to take it off — and the add
 * panel lists only what is already on disk. Downloads live on the Lora page:
 * three catalogue entries are a list, thirty are a directory, and a render
 * does not need to know about an adapter nobody has.
 *
 * The two engines differ in what is possible, so the same rack is told which
 * one it is:
 *
 *   yue2  any number stacked (up to four), each merged into the half of the
 *         backbone its own tensor names address — hence 作曲 / 音色 labels
 *   ace   exactly one adapter, merged into the DiT decoder as its weights load,
 *         at one strength; no halves to label, and mounting a second replaces
 *         the first because the session cannot hold two
 */

import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import type { InstalledLora, LoraMount } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { ChevronDownIcon, LayersIcon, PlusIcon, XIcon } from "@/lib/icons";
import { qk, useLora, useUpdateSettings } from "@/lib/queries";
import { cn } from "@/lib/utils";

/** How many adapters one YuE2 render may stack — mirrors the server's cap. */
const MAX_MOUNTS = 4;

/** What a strength dial is actually turning, in the composer's words. */
export function halfLabel(half: "ar" | "nar" | "both"): string {
  if (half === "ar") return "作曲";
  if (half === "nar") return "音色";
  return "作曲 + 音色";
}

export function LoraSection({ family = "yue2" }: { family?: "yue2" | "ace" }) {
  const ace = family === "ace";
  const qc = useQueryClient();
  const { data } = useLora();
  const update = useUpdateSettings();
  const [open, setOpen] = useState(true);
  const [addOpen, setAddOpen] = useState(false);

  if (!data) return null;

  const installed = data.installed[family];
  const mounts = data.mounts[family];
  const mounted = new Set(mounts.map((mount) => mount.id));
  const available = installed.filter((lora) => !mounted.has(lora.id));
  const cap = ace ? 1 : MAX_MOUNTS;

  const patch = (next: LoraMount[]) =>
    update.mutate(
      ace ? { lora_ace: next } : { lora_yue2: next },
      { onSuccess: () => void qc.invalidateQueries({ queryKey: qk.lora }) },
    );

  const mountPeer = (lora: InstalledLora) => {
    if (!lora.loadable) {
      toast.error("这个文件引擎读不了，换一个适配器。");
      return;
    }
    // ACE-Step holds one adapter per session, so choosing another swaps it
    // rather than refusing: that is what the user meant by picking it.
    if (ace) {
      patch([{ id: lora.id, scale: 1 }]);
      setAddOpen(false);
      return;
    }
    if (mounts.length >= cap) {
      toast.error(`最多同时挂 ${cap} 个 LoRA。`);
      return;
    }
    patch([...mounts, { id: lora.id, scale: 1 }]);
    setAddOpen(false);
  };

  return (
    <div className="border-border/60 bg-card rounded-2xl border p-4">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="flex items-center gap-2 text-sm font-medium">
          <LayersIcon className="text-muted-foreground size-4" aria-hidden="true" />
          {ace ? "LoRA（ACE-Step）" : "LoRA"}
          {mounts.length > 0 && (
            <span className="readout text-muted-foreground text-xs">{mounts.length} 个在挂</span>
          )}
        </span>
        <ChevronDownIcon
          className={cn("text-muted-foreground size-4 transition-transform", !open && "-rotate-90")}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="mt-3 space-y-2">
          {mounts.length === 0 && (
            <p className="text-muted-foreground text-xs leading-relaxed">
              {ace
                ? "挂一个适配器：一种风格、一件乐器、一个人的声音。ACE-Step 一次只能挂一个。"
                : "挂一层适配器：一种风格、一件乐器、一个声音倾向。可以叠几个，各自有强度。"}
            </p>
          )}

          {mounts.map((mount) => (
            <MountCard
              key={mount.id}
              mount={mount}
              lora={installed.find((lora) => lora.id === mount.id) ?? null}
              ace={ace}
              onScale={(scale) =>
                patch(mounts.map((item) => (item.id === mount.id ? { id: item.id, scale } : item)))
              }
              onRemove={() => patch(mounts.filter((item) => item.id !== mount.id))}
              pending={update.isPending}
            />
          ))}

          <Button
            variant="outline"
            className="w-full border-dashed"
            onClick={() => setAddOpen((value) => !value)}
          >
            <PlusIcon />
            添加 LoRA
          </Button>

          {addOpen && (
            <div className="border-border/70 overflow-hidden rounded-lg border">
              {available.length === 0 ? (
                <p className="text-muted-foreground px-3 py-4 text-xs">
                  没有别的可以挂了。去{" "}
                  <Link className="text-foreground underline underline-offset-2" to="/lora">
                    LoRA 页
                  </Link>{" "}
                  下几个。
                </p>
              ) : (
                <ul className="divide-border/60 max-h-64 divide-y overflow-auto">
                  {available.map((lora) => (
                    <li key={lora.id}>
                      <button
                        type="button"
                        className="hover:bg-accent/60 flex w-full items-center gap-2 px-3 py-2 text-left disabled:pointer-events-none disabled:opacity-50"
                        disabled={!lora.loadable}
                        onClick={() => mountPeer(lora)}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm">{lora.name}</span>
                          <span className="text-muted-foreground block truncate text-[11px]">
                            {lora.loadable ? (
                              <>
                                {lora.author ? `${lora.author} · ` : ""}
                                {formatBytes(lora.bytes)}
                              </>
                            ) : (
                              "引擎读不了这个文件"
                            )}
                          </span>
                        </span>
                        {!ace && <HalfTag half={lora.half} />}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {ace && mounts.length > 0 && (
            <p className="text-muted-foreground text-[11px] leading-relaxed">
              每次生成都会把适配器合进解码器，多花十几秒；换一个就在下次生成时重来。
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** One mounted adapter: on/off, a strength, and ×. */
function MountCard({
  mount,
  lora,
  ace,
  onScale,
  onRemove,
  pending,
}: {
  mount: LoraMount;
  lora: InstalledLora | null;
  ace: boolean;
  onScale: (scale: number) => void;
  onRemove: () => void;
  pending: boolean;
}) {
  const [scale, setScale] = useState(mount.scale);

  useEffect(() => setScale(mount.scale), [mount.scale]);

  const on = scale > 0;

  return (
    <div className="border-border/70 bg-background/40 rounded-xl border p-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          role="checkbox"
          aria-checked={on}
          aria-label={on ? "停用这个 LoRA" : "启用这个 LoRA"}
          disabled={pending}
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
            on ? "bg-primary border-primary text-primary-foreground" : "border-input bg-background",
          )}
          onClick={() => {
            const next = on ? 0 : 1;
            setScale(next);
            onScale(next);
          }}
        >
          {on && (
            <svg viewBox="0 0 12 12" className="size-3" aria-hidden="true">
              <path
                d="M2.5 6.2 4.8 8.5 9.5 3.7"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{lora?.name ?? mount.id}</span>
        <button
          type="button"
          aria-label="不使用这个 LoRA"
          className="text-muted-foreground hover:text-foreground rounded p-0.5"
          onClick={onRemove}
        >
          <XIcon className="size-4" />
        </button>
      </div>

      <div className="mt-2 flex items-center gap-2">
        <span className="text-muted-foreground w-16 shrink-0 text-xs">
          {ace ? "强度" : halfLabel(lora?.half ?? "both")}
        </span>
        <Slider
          className="flex-1"
          min={0}
          max={ace ? 2 : 2}
          step={0.05}
          value={[scale]}
          disabled={pending}
          onValueChange={(next) => setScale(next[0] ?? 0)}
          onValueCommit={(next) => {
            const value = next[0] ?? 0;
            setScale(value);
            if (value !== mount.scale) onScale(value);
          }}
        />
        <span className="readout text-muted-foreground w-9 shrink-0 text-right text-xs tabular-nums">
          {scale.toFixed(2)}
        </span>
      </div>

      {lora && !lora.loadable && (
        <p className="text-danger mt-1.5 text-[11px]">引擎读不了这个文件，生成会被拒绝。</p>
      )}
    </div>
  );
}

function HalfTag({ half }: { half: "ar" | "nar" | "both" }) {
  return (
    <span className="border-border/70 text-muted-foreground shrink-0 rounded border px-1.5 py-0.5 text-[10px]">
      {halfLabel(half)}
    </span>
  );
}
