/**
 * 设置 → 模型与引擎 → 本地模型.
 *
 * A model can live somewhere Audream does not manage: inside another
 * audio.cpp install, or in a folder the user assembled by hand. Connecting it
 * here makes Audream run the model in place — no second copy, nothing deleted
 * from a folder that isn't ours (see `AudioCppModel.localDir`).
 *
 * Two things this card deliberately does NOT do:
 *
 *   - it does not ask which model the folder is. The server recognises it and
 *     says so; guessing on the client would let the two disagree.
 *   - it does not offer a download for a connected model. When the folder
 *     stops working, the answer is 重连 (re-read it and say why), not "fetch it
 *     again into a place the user did not choose".
 */

import { useState } from "react";
import {
  FolderOpenIcon,
  Link2Icon,
  RefreshCwIcon,
  StethoscopeIcon,
  UnlinkIcon,
  WandSparklesIcon,
} from "@/lib/icons";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";

import { FolderPickerDialog } from "@/components/folder-picker";
import { SettingRow, useSettingSave } from "@/components/settings-layout";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { localModelPrompt } from "@/lib/local-model-prompt";
import { useModels, useProbeLocalModels, useReconnectLocalModel } from "@/lib/queries";
import type { LocalProbe, Settings } from "@/lib/api";

export function LocalModelsCard({ settings }: { settings: Settings }) {
  const { save, pending } = useSettingSave();
  const { data: models } = useModels();
  const probe = useProbeLocalModels();
  const reconnect = useReconnectLocalModel();

  const [picking, setPicking] = useState(false);
  const [probeResult, setProbeResult] = useState<LocalProbe | null>(null);
  const [note, setNote] = useState<{ ok: boolean; detail: string } | null>(null);
  /** Per-model result of the capability check. Kept apart from `note`, which
   *  reports the last reconnect: they answer different questions. */
  const [checks, setChecks] = useState<Record<string, { ok: boolean; detail: string }>>({});
  const [promptOpen, setPromptOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const check = useMutation({
    mutationFn: (id: string) => api.selfTestModel(id),
    onSuccess: (result, id) => {
      setChecks((prev) => ({
        ...prev,
        [id]: result.ok
          ? { ok: true, detail: `${result.elapsed_s.toFixed(1)} 秒` }
          : { ok: false, detail: result.error ?? "" },
      }));
    },
    onError: (error: Error, id) => {
      setChecks((prev) => ({ ...prev, [id]: { ok: false, detail: error.message } }));
    },
  });

  const links = Object.entries(settings.local_model_dirs ?? {});
  const byId = new Map((models ?? []).map((model) => [model.id, model]));

  const connect = (modelId: string, dir: string) => {
    save(
      "local-models",
      { local_model_dirs: { ...settings.local_model_dirs, [modelId]: dir } },
      { onSuccess: () => setProbeResult(null) },
    );
  };

  const disconnect = (modelId: string) => {
    const next = { ...settings.local_model_dirs };
    delete next[modelId];
    save("local-models", { local_model_dirs: next });
  };

  const runReconnect = (modelId: string) => {
    reconnect.mutate(modelId, {
      onSuccess: (result) => setNote(result),
      onError: (error) => setNote({ ok: false, detail: error.message }),
    });
  };

  const prompt = localModelPrompt({
    dataDir: settings.data_dir,
    modelsDir: settings.audiocpp_models_dir,
    // The browser's own port: that is the server this page is talking to,
    // whatever it was started with.
    port: Number(window.location.port) || 17495,
  });

  return (
    <>
      <SettingRow
        id="local-models"
        stack
        control={
          <div className="space-y-2">
            {links.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                还没有连接。已经装在其他地方（另一个 audio.cpp、手工放好的包目录）的模型可以在这里接进来，直接用，不再下一份。
              </p>
            ) : (
              <ul className="divide-border border-border divide-y rounded-lg border">
                {links.map(([modelId, dir]) => {
                  const model = byId.get(modelId);
                  const broken = model?.local_error != null;
                  const working = model?.status === "installed" || model?.status === "loaded";
                  return (
                    <li key={modelId} className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex items-center gap-1.5 text-sm">
                          <Link2Icon className="size-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{model?.name ?? modelId}</span>
                          <span className="readout text-muted-foreground rounded bg-muted px-1 text-[10px]">
                            本地
                          </span>
                          {broken && <span className="text-danger text-[11px]">连接有问题</span>}
                          {!broken && working && <span className="text-ok text-[11px]">已连接</span>}
                        </span>
                        <span className="readout text-muted-foreground truncate text-xs" title={dir}>
                          {dir}
                        </span>
                        {checks[modelId] && (
                          <span className={checks[modelId].ok ? "text-ok text-xs" : "text-danger text-xs"}>
                            {checks[modelId].ok
                              ? `检查通过 · ${checks[modelId].detail}`
                              : `检查失败：${checks[modelId].detail}`}
                          </span>
                        )}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={check.isPending}
                        onClick={() => check.mutate(modelId)}
                      >
                        <StethoscopeIcon />
                        检查
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={reconnect.isPending}
                        onClick={() => runReconnect(modelId)}
                      >
                        <RefreshCwIcon />
                        重连
                      </Button>
                      <Button size="sm" variant="ghost" disabled={pending} onClick={() => disconnect(modelId)}>
                        <UnlinkIcon />
                        断开
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}

            {note !== null && (
              <p className={note.ok ? "text-ok text-xs" : "text-danger text-xs"}>{note.detail}</p>
            )}

            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setPicking(true)}>
                <FolderOpenIcon />
                添加连接
              </Button>
              <Button variant="ghost" onClick={() => setPromptOpen(true)}>
                <WandSparklesIcon />
                让智能体帮我接
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">
              选整个 models 目录或某个包目录都行——Audream 会认出是哪个模型。连接后不会下载，也不会删那个目录里的任何文件。
            </p>
          </div>
        }
      />

      <FolderPickerDialog
        open={picking}
        onOpenChange={setPicking}
        initialPath={settings.audiocpp_models_dir}
        title="连接本地模型"
        description="选一个放着模型权重的目录：可以是整个 models 目录，也可以直接是某个包目录。"
        onSelect={(path) => {
          setNote(null);
          probe.mutate(path, {
            onSuccess: (result) => {
              // Nothing recognised: say so where the user is looking. The dialog
              // would open with an empty list and a 取消 button, which reads as
              // "stuck" — the explanation went to the card behind it.
              if (result.candidates.length === 0) {
                const detail = result.note ?? "这个文件夹里没有认出来的模型。";
                setNote({ ok: false, detail });
                toast.error("没有认出可以连接的模型", { description: detail });
                return;
              }
              setProbeResult(result);
            },
            onError: (error) => {
              setNote({ ok: false, detail: error.message });
              toast.error("读取这个文件夹失败", { description: error.message });
            },
          });
        }}
      />

      <Dialog open={probeResult !== null} onOpenChange={(open) => !open && setProbeResult(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>认出这些模型</DialogTitle>
            <DialogDescription className="readout break-all">{probeResult?.dir}</DialogDescription>
          </DialogHeader>
          <ul className="divide-border border-border max-h-72 divide-y overflow-auto rounded-lg border">
            {(probeResult?.candidates ?? []).map((candidate) => (
              <li key={`${candidate.model_id}-${candidate.dir}`} className="flex items-center gap-2 px-3 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-sm">{candidate.name}</span>
                    {candidate.kind === "file" && (
                      <span className="text-muted-foreground shrink-0 rounded bg-muted px-1 text-[10px]">
                        单个文件
                      </span>
                    )}
                  </span>
                  <span className="readout text-muted-foreground truncate text-xs" title={candidate.dir}>
                    {candidate.dir}
                  </span>
                </span>
                {candidate.relation === "own" && (
                  <span className="text-muted-foreground shrink-0 text-[11px]">软件自己那份</span>
                )}
                {candidate.relation === "same" && (
                  <span className="text-muted-foreground shrink-0 text-[11px]">和已下载的相同</span>
                )}
                {!candidate.complete && (
                  <span className="text-danger shrink-0 text-[11px]">文件不全</span>
                )}
                <Button
                  size="sm"
                  variant={candidate.complete ? "default" : "outline"}
                  disabled={pending || candidate.relation === "own"}
                  title={
                    candidate.relation === "own"
                      ? "这就是软件自己下载的那份，不需要连接"
                      : undefined
                  }
                  onClick={() => connect(candidate.model_id, candidate.dir)}
                >
                  {candidate.relation === "own" ? "已在用" : "连接"}
                </Button>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setProbeResult(null)}>
              取消
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={promptOpen} onOpenChange={setPromptOpen}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>让智能体帮你接</DialogTitle>
            <DialogDescription>
              把这段粘到 DSH 里。它已经带上了这台机器的数据目录、模型目录和端口，智能体会先读 Audream 的接入说明，再自己探目录、建连接、验证能不能生成。
            </DialogDescription>
          </DialogHeader>
          {/* Fixed height, scrolls inside: the prompt is long by design, and
              with the component's default `field-sizing-content` it would grow
              the dialog past the window instead of scrolling. */}
          <Textarea
            readOnly
            value={prompt}
            rows={12}
            className="readout field-sizing-fixed h-64 resize-none overflow-y-auto text-xs"
          />
          <DialogFooter>
            <Button
              onClick={() => {
                void navigator.clipboard
                  .writeText(prompt)
                  .then(() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1500);
                  })
                  .catch(() => toast.error("复制失败：剪贴板不可用"));
              }}
            >
              {copied ? "已复制" : "复制提示词"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
