import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, type ModelMixState } from "@/lib/api";
import { Trash2Icon } from "@/lib/icons";
import { qk } from "@/lib/queries";

/**
 * Which part of a package model to delete.
 *
 * A mix adds files of its own (one per part per precision); deleting the whole
 * model just to drop one 9 GB transformer is the wrong unit. Parts borrowed
 * from an installed precision are listed but not deletable here — those belong
 * to the precision folder, and go with it.
 */
export function ModelMixDeleteDialog({
  modelId,
  modelName,
  open,
  onOpenChange,
}: {
  modelId: string;
  modelName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const [state, setState] = useState<ModelMixState | null>(null);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setError(null);
    void api
      .getModelMix(modelId)
      .then((next) => {
        if (live) setState(next);
      })
      .catch((exc: unknown) => {
        if (live) setError(exc instanceof Error ? exc.message : String(exc));
      });
    return () => {
      live = false;
    };
  }, [open, modelId]);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: qk.models });
    setState(await api.getModelMix(modelId));
  };

  const removePart = async (key: string, option: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteMixComponent(modelId, key, option);
      await refresh();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setBusy(false);
    }
  };

  const own = (state?.components ?? []).flatMap((component) =>
    component.options
      .filter((option) => option.available)
      .map((option) => ({ key: component.key, option: option.id, label: component.label, name: option.label, size: option.size_bytes, own: option.own === true })),
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="grid max-w-md grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>{modelName}</DialogTitle>
          <DialogDescription>删掉哪个部分？只删这一份文件，别的精度不动。</DialogDescription>
        </DialogHeader>

        {error !== null && <p className="text-danger text-sm">{error}</p>}
        {state === null && error === null && <p className="text-muted-foreground text-sm">读取中…</p>}

        <div className="flex flex-col gap-1">
          {own.map((part) => (
            <div key={`${part.key}-${part.option}`} className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate">
                {part.label} <span className="readout">{part.name}</span>
                {part.size ? <span className="text-muted-foreground"> · {Math.round(part.size / 1e9)} GB</span> : null}
                {!part.own && <span className="text-muted-foreground"> · 整档</span>}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs"
                disabled={busy}
                onClick={() => void removePart(part.key, part.option)}
              >
                删除
              </Button>
            </div>
          ))}
          {state !== null && own.length === 0 && (
            <p className="text-muted-foreground text-xs">
              没有单独下载的部件——它们都在整档精度里，整档删掉才会一起删。
            </p>
          )}
        </div>

        <DialogFooter className="sm:justify-between">
          <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              if (!armed) {
                setArmed(true);
                return;
              }
              setBusy(true);
              try {
                await api.deleteModelWeights(modelId);
                await qc.invalidateQueries({ queryKey: qk.models });
                onOpenChange(false);
              } catch (exc) {
                setError(exc instanceof Error ? exc.message : String(exc));
              } finally {
                setBusy(false);
                setArmed(false);
              }
            }}
          >
            <Trash2Icon className="size-3" /> {armed ? "再点一次确认" : "全部删除"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
