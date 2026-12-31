/**
 * `/sounds/:id` — one take's details, on their own page.
 *
 * The page is the docked details panel, expanded: the same body
 * (`SoundArtifact` — waveform editor, stems, generation details, lyrics,
 * score), with a header that stays put. It used to be a second, older layout
 * with its own idea of what a take's details were, which is how it ended up
 * with a provenance list but no lyrics and no score — the two things a sung
 * take is made of. One component, two frames.
 *
 * The header is pinned because this is the page you scroll: the name, the way
 * back and the actions on the take used to leave the top of the window as soon
 * as you reached the lyrics, so the only way out was the browser's own back
 * button.
 */

import { useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeftIcon,
  CheckIcon,
  ClipboardCopyIcon,
  DownloadIcon,
  FolderInputIcon,
  ImageIcon,
  Loader2Icon,
  PaintbrushIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  StarIcon,
  Trash2Icon,
} from "@/lib/icons";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SoundArtifact } from "@/components/sound-artifact";
import { useSoundDownload } from "@/components/download-sound";
import {
  formatBytes,
  formatDuration,
  formatRelative,
  modelLabel,
} from "@/lib/format";
import {
  useDeleteSound,
  useImageStatus,
  useModels,
  useProjects,
  useSettings,
  useSound,
  useStoryFromSound,
  useUpdateSound,
  useSoundArtwork,
} from "@/lib/queries";
import { api } from "@/lib/api";
import { editSettings, modelSupportsEdit, styleEditSettings, styleKindForModel } from "@/lib/edit-entry";
import { promptText } from "@/lib/recipe";
import { useSessionStore } from "@/lib/session-store";
import { cn } from "@/lib/utils";

export function SoundDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data: sound, isLoading, isError } = useSound(id ?? null);
  const { data: models } = useModels();
  const { data: projects } = useProjects();
  const { data: settings } = useSettings();
  const update = useUpdateSound();
  const artwork = useSoundArtwork();
  const imageReady = useImageStatus().data?.ready ?? false;
  const remove = useDeleteSound();
  const download = useSoundDownload({ sound: sound ?? null, format: settings?.output_format });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [copied, setCopied] = useState(false);
  const openInStudio = useStoryFromSound();
  // Separation is only offered when something can actually do it; without a
  // separator installed, "open in the studio" still works, just as one track.
  const sepModel = models?.find((m) => m.task === "sep");
  // A derived sound — a stem, a split half, an edit — has already been
  // taken apart as far as it goes, so it only ever opens whole.
  const splittable = Boolean(sepModel) && sound?.parent_id == null;

  if (!id) return <Navigate to="/library" replace />;
  if (isError) return <Navigate to="/library" replace />;

  if (isLoading || !sound) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  const modelName = modelLabel(
    sound.model,
    models?.find((e) => e.id === sound.model)?.name,
  );
  const currentProject = projects?.find((p) => p.id === sound.effective_project_id);
  const isOverride = sound.project_id != null;

  /** Which audio-to-audio routes this take can be edited with. Only music
   *  models have them, and only when one is installed, so the entry point is
   *  absent rather than present-and-failing. */
  const editKinds = (
    [
      { kind: "style", label: "换风格重做", hint: "ACE-Step 用原曲音频翻唱，ACE Music 用音乐码重渲染；在模型选择里切换" },
      { kind: "extend", label: "再延长 30 秒", hint: "接在结尾继续往下写" },
    ] as const
  ).filter(({ kind }) =>
    (models ?? []).some((m) =>
      kind === "style" ? styleKindForModel(m) !== null : modelSupportsEdit(m, kind),
    ),
  );

  /** Hand this take to the composer in edit mode — the same entry the library
   *  rows use, so the model/length/defaults decision cannot drift. */
  const beginEdit = (kind: "style" | "extend") => {
    const store = useSessionStore.getState();
    const started =
      kind === "style"
        ? styleEditSettings(sound, store.settings, models ?? [])
        : editSettings("extend", sound, store.settings, models ?? []);
    if (!started) return;
    store.setSettings(started.settings);
    navigate("/create/music");
  };

  /** There is a page behind this one only if the user arrived from somewhere;
   *  a bookmark or a deep link has to fall back to the library. */
  const back = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate("/library");
  };

  /** Load this take's request into the composer — the same thing "Use this
   *  score" does for the score, extended to the words and the styles. Keeping
   *  the composition and changing the performance is the point of a score. */
  const reuse = () => {
    const known = models?.some((m) => m.id === sound.model);
    if (!known) {
      toast.error("That model is not in this build's catalogue", {
        description: "This take was made with a model that is not listed here now.",
      });
      return;
    }
    useSessionStore.getState().patchSettings({
      modelId: sound.model,
      // This request is for the Music workbench; mark the prompt as such so
      // entering from Speech/SFX keeps these words instead of swapping in the
      // old Music draft.
      promptKind: "music",
      prompt: sound.prompt,
      lyrics: sound.lyrics ?? "",
      trackName: sound.name,
      // ACE Music's plan and arrangement seed are part of the composition,
      // like a score. Leaving the previous take's values behind would load A's
      // words into B's arrangement. A reuse is also never a replay: only the
      // Replay action is allowed to ask for B's saved music codes.
      plan: sound.plan ?? "",
      engine: sound.engine ?? null,
      melodySeed: sound.melody_seed ?? null,
      melodySeedLocked: sound.melody_seed != null,
      replaySourceId: null,
      replaySourceName: null,
      replaySourceDurationS: null,
      requestOptions: sound.sampler ? { sampler: sound.sampler } : {},
      score: sound.score ?? "",
      cot: sound.score ? "full" : "off",
      negativePrompt: sound.negative_prompt ?? "",
    });
    toast.success("Loaded into the composer", {
      description: "The styles, the words and the score are back in the request.",
    });
    navigate("/create/music");
  };

  const copyPrompt = () => {
    const clip = navigator.clipboard;
    if (!clip) {
      toast.error("Could not copy the prompt");
      return;
    }
    void clip.writeText(promptText(sound)).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => toast.error("Could not copy the prompt"),
    );
  };

  return (
    <div className="mx-auto w-full max-w-3xl">
      {/* Pinned: the way back, the name and the actions on the take stay in
          reach however far the lyrics run. Page-coloured with a blur so the
          content slides under it rather than through it. */}
      <header className="bg-background/85 sticky top-0 z-20 flex flex-wrap items-start gap-3 border-b pt-1 pb-3 backdrop-blur-sm">
        <Button
          variant="ghost"
          size="icon-sm"
          className="mt-1 shrink-0"
          aria-label="Back"
          title="Back"
          onClick={back}
        >
          <ArrowLeftIcon />
        </Button>

        <div className="grid min-w-0 flex-1 gap-0.5">
          <h1
            className="font-heading truncate text-xl leading-tight font-semibold tracking-tight"
            title={sound.prompt || sound.name}
          >
            {sound.name}
          </h1>
          <p className="readout text-muted-foreground truncate">
            {sound.seed != null ? `No. ${sound.seed} · ` : ""}
            {formatDuration(sound.duration_s)} · {formatBytes(sound.size_bytes)} ·{" "}
            {formatRelative(sound.created_at)} · {modelName}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1">
          <Button variant="outline" size="sm" className="gap-1.5" onClick={copyPrompt}>
            {copied ? <CheckIcon className="size-3.5" /> : <ClipboardCopyIcon className="size-3.5" />}
            {copied ? "Copied" : "Copy prompt"}
          </Button>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={sound.favorite ? "Remove from favourites" : "Add to favourites"}
                aria-pressed={sound.favorite}
                onClick={() =>
                  update.mutate({ id: sound.id, patch: { favorite: !sound.favorite } })
                }
              >
                <StarIcon className={cn(sound.favorite && "fill-foreground text-foreground")} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Favourite</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Load this request into the composer"
                onClick={reuse}
              >
                <RotateCcwIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Reuse this request</TooltipContent>
          </Tooltip>

          {editKinds.length > 0 && (
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Edit this take" title="编辑这首">
                  <PaintbrushIcon />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-64 p-1.5">
                <p className="text-foreground mb-2 px-1.5 text-xs font-semibold tracking-tight">
                  编辑这首
                </p>
                <ul className="space-y-0.5">
                  {editKinds.map(({ kind, label, hint }) => (
                    <li key={kind}>
                      <button
                        type="button"
                        onClick={() => beginEdit(kind)}
                        className="hover:bg-accent w-full rounded-md px-1.5 py-1.5 text-left"
                      >
                        <span className="block text-sm">{label}</span>
                        <span className="text-muted-foreground block text-xs">{hint}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </PopoverContent>
            </Popover>
          )}

          {/* Shown only when artwork is configured and this is a track worth
              covering. `ready` is the server's own verdict on whether a render
              could succeed, so the button never appears just to fail. */}
          {imageReady && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={sound.artwork ? "Redraw cover art" : "Draw cover art"}
                  disabled={artwork.isPending}
                  onClick={() => artwork.mutate(sound.id)}
                >
                  {artwork.isPending ? (
                    <Loader2Icon className="animate-spin" />
                  ) : (
                    <ImageIcon />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{sound.artwork ? "Redraw cover" : "Draw cover"}</TooltipContent>
            </Tooltip>
          )}

          <Popover open={projectMenuOpen} onOpenChange={setProjectMenuOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={currentProject ? `In project ${currentProject.name}. Move sound.` : "Move to a project"}
                aria-pressed={Boolean(currentProject)}
                title={currentProject ? `In ${currentProject.name}` : "Move to a project"}
              >
                <FolderInputIcon className={cn(currentProject && "text-foreground")} />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-56 p-1.5">
              <p className="text-foreground mb-2 px-1.5 text-xs font-semibold tracking-tight">
                Project
              </p>
              <ul className="max-h-64 space-y-0.5 overflow-y-auto">
                <li>
                  <button
                    type="button"
                    aria-current={!currentProject}
                    onClick={() => {
                      update.mutate({ id: sound.id, patch: { project_id: null } });
                      setProjectMenuOpen(false);
                    }}
                    className={cn(
                      "hover:bg-muted focus-visible:ring-ring/50 w-full rounded-lg px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-3",
                      !currentProject && "bg-muted font-medium",
                    )}
                  >
                    No project
                  </button>
                </li>
                {(projects ?? []).map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      aria-current={p.id === sound.effective_project_id}
                      onClick={() => {
                        update.mutate({ id: sound.id, patch: { project_id: p.id } });
                        setProjectMenuOpen(false);
                      }}
                      className={cn(
                        "hover:bg-muted focus-visible:ring-ring/50 w-full rounded-lg px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-3",
                        p.id === sound.effective_project_id && "bg-muted font-medium",
                      )}
                    >
                      <span className="truncate">{p.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {!isOverride && currentProject && (
                <p className="text-muted-foreground mt-1.5 px-1.5 text-xs leading-relaxed">
                  Inherited from its session. Moving it here sets a direct override.
                </p>
              )}
            </PopoverContent>
          </Popover>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Download ${sound.name}`}
                disabled={download.busy}
                onClick={download.start}
              >
                <DownloadIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Download</TooltipContent>
          </Tooltip>
          {download.dialog}

          {/* Open in the studio, the same action the library card offers —
              this is the page you land on when you want to *do* something with
              a sound, so it has to be here too. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={
                  splittable
                    ? `Split ${sound.name} into tracks and open in the studio`
                    : `Open ${sound.name} in the studio`
                }
                disabled={opening}
                onClick={() => {
                  setOpening(true);
                  openInStudio.mutate(
                    { soundId: sound.id, separate: splittable },
                    {
                      onSuccess: ({ job_id }) => {
                        const stop = api.subscribeJob(job_id, (job) => {
                          if (job.status === "done") {
                            stop();
                            setOpening(false);
                            const storyId = job.result?.story_id;
                            // Stems on lanes with nothing written: the Music Builder's
                            // shape, and what the server files it as.
                            if (storyId) navigate(`/studio/music/${storyId}`);
                          } else if (job.status === "error" || job.status === "cancelled") {
                            stop();
                            setOpening(false);
                            toast.error(job.error || "Could not open this in the studio");
                          }
                        });
                      },
                      onError: () => setOpening(false),
                    },
                  );
                }}
              >
                <SlidersHorizontalIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {splittable ? "Split into tracks and open in the studio" : "Open in the studio"}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Delete ${sound.name}`}
                onClick={() => setConfirmOpen(true)}
              >
                <Trash2Icon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Delete</TooltipContent>
          </Tooltip>
        </div>
      </header>

      {/* The docked panel's own body, unwrapped: waveform editor, stems,
          generation details, lyrics and score, in the order the panel shows
          them. */}
      <SoundArtifact sound={sound} surface="page" />

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete this sound?</DialogTitle>
            <DialogDescription>
              &ldquo;{sound.name}&rdquo; and its audio file will be removed from disk. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                remove.mutate(sound.id);
                setConfirmOpen(false);
                navigate("/library");
              }}
            >
              Delete sound
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
