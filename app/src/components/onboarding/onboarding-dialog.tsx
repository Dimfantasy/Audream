/**
 * First-run setup.
 *
 * A fresh install has none of the 46 models on disk, and until this existed
 * the app said "Welcome back" over three empty shelves and let you discover
 * that by clicking something that could not work. Four questions fix that:
 * what you want to make, whether you are selling it, which models we should
 * fetch, and whether you want the two optional engines.
 *
 * Three decisions worth keeping:
 *
 * 1. **It closes before the downloads finish.** A music checkpoint is
 *    minutes. Holding someone on a progress bar for their first minutes with
 *    the app is the worst use of those minutes; the installs continue in the
 *    background and the Models page is where progress lives, because it
 *    already has per-row progress that survives a reload.
 * 2. **Skip is a real answer.** It writes `onboarded_at` like Finish does, so
 *    the wizard never ambushes anyone twice. What carries a skipped setup
 *    forward is the dashboard's banner, not a second modal.
 * 3. **No folder questions.** The defaults are resolved and valid, and asking
 *    someone to choose two directories before they have made a sound is how
 *    you lose them. Storage lives on Settings, where it can be changed by
 *    someone who has a reason to.
 */

import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { StepExtras } from "@/components/onboarding/step-extras";
import { StepFeatures } from "@/components/onboarding/step-features";
import { StepIntent } from "@/components/onboarding/step-intent";
import {
  useAudioCppEngineInstall,
  useAudioCppRuntime,
  useHealth,
  useImageEngineInstall,
  useImageModelDownload,
  useImageStatus,
  useLlmEngineInstall,
  useLlmModelDownload,
  useLlmStatus,
  useModels,
  useSettings,
  useUpdateSettings,
  useCan,
} from "@/lib/queries";
import { useJobStream } from "@/hooks/use-job-stream";
import { shouldOnboard, type Intent } from "@/lib/onboarding";
import { api, type JobRef, type SetupMode } from "@/lib/api";
import { StepConnect } from "@/components/onboarding/step-connect";
import { StepWhere } from "@/components/onboarding/step-where";
import { cn } from "@/lib/utils";

/** The full setup's questions, after "Where it runs". The simple setup has
 *  nothing to download, so it asks only where renders should go. */
const LOCAL_STEPS = ["What you make", "Features", "Extras"] as const;
type StepName = "Where it runs" | "Engine" | "Connect" | (typeof LOCAL_STEPS)[number];

/** Resolve when a job reaches a terminal status, so the engine install can be
 *  sequenced ahead of the model download that needs it. Never rejects: a
 *  failed install is reported by the job itself, and the caller's fallback —
 *  try the download anyway — is the same either way. */
function awaitJob(jobId: string): Promise<void> {
  return new Promise((resolve) => {
    const stop = api.subscribeJob(
      jobId,
      (job) => {
        if (["done", "error", "cancelled"].includes(job.status)) {
          stop();
          resolve();
        }
      },
      () => {
        stop();
        resolve();
      },
    );
  });
}

export function OnboardingDialog() {
  const navigate = useNavigate();
  const { data: settings } = useSettings();
  const { data: models } = useModels();
  const { data: health } = useHealth();
  const can = useCan();
  const { data: llm } = useLlmStatus();
  const { data: image } = useImageStatus();
  const { data: runtime } = useAudioCppRuntime();

  const update = useUpdateSettings();
  const installLlmEngine = useLlmEngineInstall();
  const downloadLlmModel = useLlmModelDownload();
  const installImageEngine = useImageEngineInstall();
  const downloadImageModel = useImageModelDownload();
  const installEngine = useAudioCppEngineInstall();

  const [open, setOpen] = useState(false);
  /** The audio.cpp install this wizard started, so the step can show its bar. */
  const [engineJobId, setEngineJobId] = useState<string | null>(null);
  const { job: engineJob } = useJobStream(engineJobId);
  const [step, setStep] = useState(0);
  const [intents, setIntents] = useState<Intent[]>([]);
  const [assistant, setAssistant] = useState(false);
  const [artwork, setArtwork] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<SetupMode | null>(null);
  // A server that can't run models itself has already decided (setup_locked):
  // no fork, no model downloads, straight to connecting a source. Otherwise
  // this computer unless the person picks Elsewhere.
  const locked = can.setup_locked || !can.local_models;
  const path: SetupMode = locked ? "simple" : (mode ?? "full");
  // The model questions only lead to downloads, so a server that runs models
  // but doesn't allow fetching them (AUDREAM_DISABLE=downloads) skips them
  // rather than queue requests it would refuse.
  // A fresh install has no audio.cpp yet, and every local model needs it, so
  // the runtime is the first thing worth downloading — ahead of the model
  // questions rather than after three failed downloads.
  const needsEngine = runtime !== undefined && !runtime.engine.installed;
  const STEPS: readonly StepName[] = locked
    ? ["Connect"]
    : path === "simple"
      ? ["Where it runs", "Connect"]
      : [
          "Where it runs",
          ...(can.downloads && needsEngine ? (["Engine"] as StepName[]) : []),
          ...(can.downloads ? LOCAL_STEPS : []),
        ];
  const current = STEPS[Math.min(step, STEPS.length - 1)]!;

  // Opened from the queries rather than held open by them: once it is up, a
  // refetch that flips `shouldOnboard` (the first download landing, say) must
  // not yank the dialog out from under whoever is halfway through it.
  useEffect(() => {
    // A server with nothing to set up (no downloads, see capabilities) never asks.
    if (can.setup_wizard && shouldOnboard(settings, models)) setOpen(true);
  }, [settings, models, can.setup_wizard]);

  /** Queue the extras the answers asked for. Deliberately not awaited by the
   *  UI — see the note at the top about closing first.
   *
   *  No model weights here any more: which model to run is a decision worth
   *  making with the size, licence and disk state in front of you, and the
   *  Models page is where those are. The runtime still goes in, because a
   *  fresh install cannot run anything without it. */
  async function runInstalls(): Promise<void> {
    // The runtime first: every local model below needs it, so queuing the
    // weights before it exists just fails them one after another.
    if (needsEngine) {
      const job = await installEngine.mutateAsync(undefined).catch(() => null as JobRef | null);
      if (job) {
        setEngineJobId(job.job_id);
        await awaitJob(job.job_id);
      }
    }

    if (assistant && llm) {
      const pick = llm.catalog.find((m) => m.recommended) ?? llm.catalog[0];
      if (pick) {
        update.mutate({ llm_mode: "managed", llm_model: pick.id });
        if (!llm.engine.installed) {
          const job = await installLlmEngine
            .mutateAsync()
            .catch(() => null as JobRef | null);
          if (job) await awaitJob(job.job_id);
        }
        if (!pick.installed) downloadLlmModel.mutate(pick.id);
      }
    }

    if (artwork && image) {
      const pick = image.catalog.find((m) => m.id === "sd-turbo") ?? image.catalog[0];
      if (pick) {
        update.mutate({ image_mode: "managed", image_model: pick.id });
        if (!image.engine.installed) {
          const job = await installImageEngine
            .mutateAsync()
            .catch(() => null as JobRef | null);
          if (job) await awaitJob(job.job_id);
        }
        if (pick.size_bytes > 0) downloadImageModel.mutate(pick.id);
      }
    }
  }

  /** Both exits write the flag; only Finish saves the path and queues anything.
   *  `then` is where to go after: the endpoint settings, from the simple setup. */
  async function close(finish: boolean, then?: string) {
    setBusy(true);
    try {
      await update.mutateAsync({
        onboarded_at: new Date().toISOString(),
        ...(finish && !locked ? { setup: path } : {}),
      });
    } catch {
      // The flag failing to save is not a reason to trap someone in the
      // wizard — the worst case is that it opens once more.
    }
    setBusy(false);
    setOpen(false);
    // No runtime yet: land on the page that downloads it, so the first thing
    // after setup is the one thing everything waits for — not an empty library
    // over a model list that cannot run.
    if (needsEngine && !then) {
      navigate("/settings/models?tab=engine");
    }
    if (then) navigate(then);
    if (!finish || path === "simple" || !can.downloads) return;
    void runInstalls();
    if (assistant || artwork) {
      toast.success("Downloading in the background", {
        description: "Track progress on the Models page.",
        action: { label: "Models", onClick: () => navigate("/models") },
      });
    }
  }

  // Only the first step can block: every later one has a valid default, and
  // a disabled Next with nothing saying why is worse than a step someone
  // clicks straight through.
  const canAdvance = current !== "What you make" || intents.length > 0;

  return (
    <Dialog
      open={open}
      // No dismissal by escape or backdrop: the two ways out are Skip and
      // Finish, and both have to write the flag or this reopens on the next
      // navigation looking like a bug.
      onOpenChange={(next) => {
        if (!next) void close(false);
      }}
    >
      <DialogContent className="sm:max-w-2xl" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Set up Audream</DialogTitle>
          <DialogDescription>
            {path === "simple"
              ? "Nothing to download: choose where renders should go."
              : "A few questions about what you make. Nothing downloads until you pick a model."}
          </DialogDescription>
        </DialogHeader>

        {/* Step rail. A count ("2 of 4") would say the same thing in less
            space, but the labels are what make Back a safe-looking click. */}
        <div className="flex flex-wrap items-center gap-1.5">
          {STEPS.map((label, i) => (
            <span
              key={label}
              className={cn(
                "rounded-full px-2.5 py-0.5 text-xs",
                i === step
                  ? "bg-primary text-primary-foreground"
                  : i < step
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground",
              )}
            >
              {label}
            </span>
          ))}
        </div>

        <div className="min-h-64 py-1">
          {current === "Engine" && (
            <div className="space-y-3">
              <div className="border-border bg-card rounded-xl border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">audio.cpp 运行库</span>
                  <span className="readout text-muted-foreground text-xs">
                    约 300 MB · 走内置加速链接
                  </span>
                  {runtime?.engine.installed && (
                    <span className="text-muted-foreground text-xs">
                      已装好 {runtime.engine.version ?? ""}
                    </span>
                  )}
                </div>
                <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
                  所有本地模型都由它跑，所以它排在模型前面。现在不装也行——窗口关掉以后会停在这一页，什么时候装都来得及。
                </p>
                {engineJob && engineJob.status !== "done" && engineJob.status !== "error" && (
                  <div className="mt-2">
                    <div className="text-muted-foreground mb-1 flex items-center justify-between gap-2 text-xs">
                      <span className="truncate">{engineJob.message}</span>
                      <span className="readout shrink-0">{Math.round(engineJob.progress * 100)}%</span>
                    </div>
                    <Progress value={Math.round(engineJob.progress * 100)} />
                  </div>
                )}
                {engineJob?.status === "error" && (
                  <p className="text-danger mt-1 text-xs">
                    安装失败：{engineJob.error ?? engineJob.message}
                  </p>
                )}
                <div className="mt-2 flex items-center gap-2">
                  <Button
                    size="sm"
                    variant={runtime?.engine.installed ? "outline" : "default"}
                    disabled={
                      installEngine.isPending ||
                      (engineJob !== null && engineJob.status !== "done" && engineJob.status !== "error")
                    }
                    onClick={() =>
                      installEngine.mutate(undefined, {
                        onSuccess: (ref) => setEngineJobId(ref.job_id),
                      })
                    }
                  >
                    {installEngine.isPending || (engineJob && engineJob.status === "running")
                      ? "安装中…"
                      : runtime?.engine.installed
                        ? "重新下载"
                        : "下载运行库"}
                  </Button>
                  <span className="text-muted-foreground text-[11px]">
                    也可以稍后在 设置 → 模型与引擎 里装。
                  </span>
                </div>
              </div>
            </div>
          )}
          {current === "Where it runs" && <StepWhere value={path} onChange={setMode} health={health} />}
          {current === "Connect" && (
            <StepConnect onEndpoint={() => void close(true, "/settings/models?s=endpoints")} />
          )}
          {current === "What you make" && <StepIntent value={intents} onChange={setIntents} />}
          {current === "Features" && <StepFeatures />}
          {current === "Extras" && (
            <StepExtras
              llm={llm}
              image={image}
              assistant={assistant}
              artwork={artwork}
              onAssistant={setAssistant}
              onArtwork={setArtwork}
            />
          )}
        </div>

        <DialogFooter className="sm:justify-between">
          <Button variant="ghost" disabled={busy} onClick={() => void close(false)}>
            Skip setup
          </Button>
          <div className="flex gap-2">
            {step > 0 && (
              <Button variant="outline" disabled={busy} onClick={() => setStep(step - 1)}>
                Back
              </Button>
            )}
            {step < STEPS.length - 1 ? (
              <Button disabled={!canAdvance || busy} onClick={() => setStep(step + 1)}>
                Next
              </Button>
            ) : (
              <Button disabled={busy} onClick={() => void close(true)}>
                {path === "simple" ? "Start" : assistant || artwork ? "Install and start" : "Start"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
