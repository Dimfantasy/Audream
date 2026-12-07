import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { api, type ModelMixState } from "@/lib/api";
import { DownloadIcon } from "@/lib/icons";
import { qk } from "@/lib/queries";
import { cn } from "@/lib/utils";

const PRESETS = ["Q4_0", "Q8_0", "BF16"];
const NAMED = ["lm", "dit", "depth"];

/**
 * Per-component precision, inline in the model row.
 *
 * One download path for a package model: a *part at a precision*, never a whole
 * tier. The row itself only reads: which quantisation each part runs, and what
 * is missing. Expanding is for changing that; whatever is downloading keeps
 * going while it is folded, because the transfer is a server job and this
 * component re-reads it rather than owning it.
 */
export function ModelMixInline({ modelId }: { modelId: string }) {
  const qc = useQueryClient();
  const [state, setState] = useState<ModelMixState | null>(null);
  const [openList, setOpenList] = useState(() => localStorage.getItem(`audream.mix.open.${modelId}`) === "1");
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [preset, setPreset] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const read = async () => {
    const next = await api.getModelMix(modelId);
    setState(next);
    setChoice((prev) => {
      const picked = { ...prev };
      for (const component of next.components) {
        if (picked[component.key]) continue;
        picked[component.key] = component.choice ?? component.options.find((o) => o.available)?.id ?? "";
      }
      return picked;
    });
    return next;
  };

  useEffect(() => {
    void read().catch((exc: unknown) => setError(exc instanceof Error ? exc.message : String(exc)));
  }, [modelId]);

  const downloading = state?.components.some((c) => c.options.some((o) => o.active)) ?? false;
  useEffect(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = downloading
      ? setInterval(() => {
          void read().then((next) => {
            if (!next.components.some((c) => c.options.some((o) => o.active))) {
              void qc.invalidateQueries({ queryKey: qk.models });
            }
          });
        }, 2500)
      : null;
    return () => {
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
    };
  }, [downloading, modelId]);

  const missingFor = (picks: Record<string, string>) =>
    (state?.components ?? [])
      .filter((c) => {
        const option = c.options.find((o) => o.id === picks[c.key]);
        return option !== undefined && !option.available;
      })
      .map((c) => ({ key: c.key, option: picks[c.key]! }));

  const fetchFiles = async (files: { key: string; option: string }[]) => {
    if (!files.length) return;
    setBusy(true);
    setError(null);
    try {
      await api.downloadMixComponent(modelId, files);
      await read();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setBusy(false);
    }
  };

  const apply = async (next: Record<string, string>) => {
    setChoice(next);
    try {
      await api.setModelMix(modelId, next);
      await qc.invalidateQueries({ queryKey: qk.models });
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  };

  if (state === null) {
    // Never render nothing: with the row's own chips gone, an empty block reads
    // as "this model has no precision control at all". A placeholder keeps the
    // line in place while the first read lands, and says so when it failed.
    return (
      <div className="mt-1.5 flex items-center gap-1.5 text-xs">
        <span className="border-border text-muted-foreground rounded-md border px-1.5 py-0.5">
          混选精度选择
        </span>
        <span className={error ? "text-danger" : "text-muted-foreground"}>
          {error ?? "读取中…"}
        </span>
      </div>
    );
  }

  /**
   * What a preset means: every part that ships in that precision switches to
   * it, and a part that ships in only one precision keeps that one.
   *
   * Starting from the current picks is the point. The condition encoder and the
   * vocoder have no Q4_0/Q8_0/BF16 entry at all, so a preset that wrote only
   * the other three sent an incomplete choice — which silently turned the mix
   * off while the row still listed three parts and looked fine.
   */
  const picksForPreset = (label: string) => {
    const next: Record<string, string> = { ...choice };
    for (const component of state.components) {
      const hit =
        component.options.find((o) => o.label === label) ??
        (component.options.length === 1 ? component.options[0] : undefined);
      if (hit) next[component.key] = hit.id;
    }
    return next;
  };

  const isPreset = (label: string) => {
    const want = picksForPreset(label);
    return Object.entries(want).every(([key, id]) => choice[key] === id);
  };

  const presetComplete = (label: string) =>
    missingFor(picksForPreset(label)).length === 0 &&
    Object.keys(picksForPreset(label)).length === state.components.length;

  const summary = NAMED.flatMap((key) => {
    const component = state.components.find((c) => c.key === key);
    const option = component?.options.find((o) => o.id === choice[key]);
    if (!component || !option) return [];
    // Two spans, not one template string: the runtime translator replaces text
    // nodes wholesale, so "Language model" only translates while it is its own.
    return [
      <span key={key} className="inline-flex items-baseline gap-1">
        <span>{component.label}</span>
        <span className="readout">{option.label}</span>
      </span>,
    ];
  });

  const pending = missingFor(choice);
  const presetMissing = preset ? missingFor(picksForPreset(preset)) : [];

  return (
    <div className="mt-1.5">
      <button
        type="button"
        aria-expanded={openList}
        onClick={() => setOpenList((o) => { localStorage.setItem(`audream.mix.open.${modelId}`, o ? "0" : "1"); return !o; })}
        className={cn(
          "pointer-events-auto relative z-10 mt-0.5 inline-flex items-center gap-2 rounded-md border px-2 py-0.5 text-xs transition-colors",
          openList
            ? "border-foreground text-foreground"
            : "border-border text-muted-foreground hover:text-foreground",
        )}
      >
        <span className="readout">{openList ? "▾" : "▸"}</span>
        <span>混选精度选择</span>
        <span className="text-muted-foreground flex flex-wrap items-baseline gap-1">{summary}</span>
        {downloading && <span className="text-warn">· 下载中</span>}
        {!downloading && pending.length > 0 && (
          <span className="text-muted-foreground">· 缺 {pending.length}</span>
        )}
      </button>

      {openList && (
        <div className="border-border pointer-events-auto relative z-10 mt-1.5 flex flex-col gap-2 rounded-md border p-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground text-xs">预设</span>
            {PRESETS.map((label) => {
              const complete = presetComplete(label);
              return (
                <button
                  key={label}
                  type="button"
                  aria-checked={isPreset(label)}
                  role="radio"
                  onClick={() => {
                    setPreset(label);
                    void apply(picksForPreset(label));
                  }}
                  className={cn(
                    "readout rounded-md border px-1.5 py-0.5 text-xs transition-colors",
                    isPreset(label) && complete
                      ? "border-ok text-ok bg-ok/10"
                      : complete
                        ? "border-foreground/70 text-foreground hover:border-foreground"
                        : "border-border bg-background text-muted-foreground border-dashed hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              );
            })}
            <Button
              size="sm"
              variant="outline"
              className="ml-auto h-6 px-2 text-xs"
              disabled={busy || downloading || !preset || presetMissing.length === 0}
              onClick={() => {
                if (!preset) return;
                const next = picksForPreset(preset);
                void apply(next).then(() => fetchFiles(missingFor(next)));
              }}
            >
              <DownloadIcon className="size-3" />
              {preset && presetMissing.length > 0 ? `下载缺的 ${presetMissing.length} 件` : "下载"}
            </Button>
          </div>

          <div className="border-border/60 border-t" />

          {state.components.map((component) => {
            const current = component.options.find((o) => o.id === choice[component.key]);
            return (
              <div key={component.key} className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="w-20 shrink-0 text-xs">{component.label}</span>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  {component.options.map((option) => {
                    const selected = current?.id === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={option.active}
                        onClick={() =>
                          option.available
                            ? void apply({ ...choice, [component.key]: option.id })
                            : void fetchFiles([{ key: component.key, option: option.id }])
                        }
                        title={
                          option.active
                            ? `${option.label} — 下载中`
                            : option.available
                              ? `${option.label} — 已下载`
                              : `${option.label} — 未下载，点一下单独下载`
                        }
                        className={cn(
                          "pointer-events-auto relative z-10 mt-0.5 inline-flex items-center gap-2 rounded-md border px-2 py-0.5 text-xs transition-colors",
                          selected || (component.options.length === 1 && option.available)
                            ? "border-ok text-ok bg-ok/10"
                            : option.available
                              ? "border-foreground/70 text-foreground hover:border-foreground"
                              : "border-border bg-background text-muted-foreground border-dashed hover:text-foreground",
                          option.active && "opacity-70",
                        )}
                      >
                        <span className="readout">{option.label}</span>
                        {option.active ? (
                          <>
                            <span className="text-[10px]">下载中</span>
                            <span
                              className="border-current inline-block size-3 animate-spin rounded-full border-2 border-t-transparent"
                              aria-hidden="true"
                            />
                          </>
                        ) : (
                          !option.available && <DownloadIcon className="size-3" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {error !== null && <p className="text-danger text-xs">{error}</p>}

          <p className="text-muted-foreground text-[11px]">
            下载进度和暂停在 设置 → 下载 里管；折起来不影响正在下的东西。
          </p>
        </div>
      )}
    </div>
  );
}
