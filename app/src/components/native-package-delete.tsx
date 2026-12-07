import { useState } from "react";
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
import { api, type Model } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import { Trash2Icon } from "@/lib/icons";
import { qk } from "@/lib/queries";

/**
 * Deleting the native engine's weight package (yue2.cpp's backbone + VAE).
 *
 * These are not audio.cpp weights: they live in their own folder and the
 * model's ordinary delete action never touched them, which left the only copy
 * of 7 GB with no way out except the file manager. The engine binary is not
 * part of the package and stays.
 */
export function NativePackageDeleteDialog({
  pkg,
  open,
  onOpenChange,
}: {
  pkg: NonNullable<Model["native_package"]>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bones = (pkg.backbones ?? []).filter((bone) => bone.present);
  const vae = pkg.files.find((file) => /Vae/i.test(file.name) && file.present) ?? null;

  const close = (next: boolean) => {
    if (!next) {
      setArmed(false);
      setError(null);
    }
    onOpenChange(next);
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteNativePackage();
      await qc.invalidateQueries({ queryKey: qk.models });
      close(false);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setBusy(false);
      setArmed(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="grid max-w-md grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>删除 yue2.cpp 的权重？</DialogTitle>
          <DialogDescription>
            只删专用引擎自己的权重，引擎本体（yue-server.exe）保留；以后要用再下载。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-1 text-xs">
          {bones.map((bone) => (
            <div key={bone.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">
                主干 <span className="readout">{bone.id.toUpperCase()}</span>
              </span>
              <span className="text-muted-foreground readout">{formatBytes(bone.bytes)}</span>
            </div>
          ))}
          {vae && (
            <div className="flex items-center gap-2">
              <span className="flex-1">VAE</span>
              <span className="text-muted-foreground readout">{formatBytes(vae.bytes)}</span>
            </div>
          )}
          {bones.length === 0 && vae === null && (
            <p className="text-muted-foreground">这个位置已经没有权重文件了。</p>
          )}
        </div>

        {error !== null && <p className="text-danger text-sm">{error}</p>}

        <DialogFooter className="sm:justify-between">
          <Button size="sm" variant="ghost" onClick={() => close(false)} disabled={busy}>
            取消
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy || (bones.length === 0 && vae === null)}
            onClick={() => void (armed ? remove() : setArmed(true))}
          >
            <Trash2Icon className="size-3" /> {armed ? "再点一次确认" : "删除权重"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
