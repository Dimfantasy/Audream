/** One saved sound: rename, play, tag, favourite, download, reuse, delete. */

import { useState, type CSSProperties } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  AudioLinesIcon,
  BotIcon,
  CheckIcon,
  ClipboardCopyIcon,
  DownloadIcon,
  ExpandIcon,
  RepeatIcon,
  FolderOpenIcon,
  FolderMinusIcon,
  Maximize2Icon,
  MicIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  RotateCcwIcon,
  ScissorsIcon,
  StarIcon,
  Trash2Icon,
  UserRoundIcon,
} from "@/lib/icons";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SoundProjectPicker } from "@/components/sound-project-picker";
import { StemPickerDialog } from "@/components/stem-picker";
import { separators } from "@/lib/separators";
import { useVoice } from "@/components/voice-avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PeakGlyph } from "@/components/peak-glyph";
import { WaveformPlayer } from "@/components/waveform-player";
import { useSoundDownload } from "@/components/download-sound";
import {
  formatBytes,
  formatDuration,
  formatRelative,
  modelLabel,
} from "@/lib/format";

import {
  useDeleteSound,
  useModels,
  useProjects,
  useRevealSound,
  useSeparateSound,
  useSettings,
  useUpdateSound,
  useCan,
} from "@/lib/queries";
import { api } from "@/lib/api";
import { DOCK_OWNER, usePlayerStore } from "@/lib/player-store";
import { useDetailStore } from "@/lib/detail-store";
import { prefillFromSound, replayFromSound, usePrefillStore } from "@/lib/generate-store";
import { styleKindForModel } from "@/lib/edit-entry";
import type { EditEntryKind } from "@/lib/edit-entry";
import { instrumentIcon } from "@/lib/instrument-icons";
import { recipeLine } from "@/lib/recipe";
import { cn } from "@/lib/utils";
import type { Model, Sound } from "@/lib/api";

interface SoundCardProps {
  sound: Sound;
  /** Display name of the model, if known. Falls back to the raw id. */
  modelName?: string;
  onReuse?: (sound: Sound) => void;
  /**
   * Quiet table-style row instead of a card: no border, no shadow, a divider
   * and a hover highlight. Used inside a Generate turn, where the prompt is
   * already stated by the turn itself and a stack of cards reads as noise.
   * The Library keeps the card, which is why this is a prop rather than a
   * change to the default.
   */
  dense?: boolean;
  /**
   * One line of a tracklist: number, tile, subject and log line, licence,
   * model, length, actions. No inline waveform; the row plays in the bottom
   * player, and the playing row is marked with the beak's 2px line. The
   * Library uses it; `dense` stays for the Generate turn.
   */
  track?: boolean;
  /** Offer "Extend" / "Restyle" on this sound. The surface that has a
   *  composer to put the edit into (the Music studio) passes this; the menu
   *  only shows each entry when some generation model can run it. */
  onEdit?: (kind: EditEntryKind, sound: Sound) => void;
  /** Told when this row deletes its sound. A list that was handed the rows by
   *  id (the conversion page keeps the results of a visit) has to drop the id
   *  as well, or it goes on asking for a sound that no longer exists. */
  onDeleted?: (id: string) => void;
  /** Whether the rail offers "copy prompt". Off where the prompt is not this
   *  row's own — a converted take carries its source's prompt, which the page
   *  it is listed on never asked for. */
  showCopyPrompt?: boolean;
  /** Put delete in the rail as its own button instead of behind the kebab.
   *  For a list whose whole point is the takes in it — one click to throw a
   *  result away beats opening a menu to find it. */
  inlineDelete?: boolean;
  /** Multi-select, as the Library's batch mode uses it: the row then shows a
   *  checkbox, and a click on the row selects instead of playing. Only the
   *  `track` layout draws the checkbox — that is the one a list of many uses. */
  selectable?: boolean;
  selected?: boolean;
  onSelect?: (next: boolean) => void;
  className?: string;
  style?: CSSProperties;
}

/** How recent a sound has to be, when its row first mounts, to count as one
 *  that has just arrived rather than one the page is merely listing. */
const FRESH_MS = 20_000;

export function SoundCard({
  sound,
  modelName,
  onReuse,
  dense,
  track,
  onEdit,
  onDeleted,
  showCopyPrompt = true,
  inlineDelete,
  selectable,
  selected,
  onSelect,
  className,
  style,
}: SoundCardProps) {
  const [editing, setEditing] = useState(false);
  // Made in the last few seconds: this row is a generation landing, and gets
  // the arrival treatment once (see `.sb-arrive` in index.css). Read at mount
  // only, so a re-render later never replays it.
  const [fresh] = useState(() => Date.now() - Date.parse(sound.created_at) < FRESH_MS);
  const [draftName, setDraftName] = useState(sound.name);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const update = useUpdateSound();
  const remove = useDeleteSound();
  const reveal = useRevealSound();
  const can = useCan();
  const { data: settings } = useSettings();
  const download = useSoundDownload({ sound, format: settings?.output_format });
  const { data: projects } = useProjects();
  const { data: models } = useModels();
  const separate = useSeparateSound();
  /** Which shelf this take lives on — its own stated category for an import,
   *  otherwise the category of the model that made it. It decides where "make a
   *  voice from this" goes: a song is cut up on the singing page, a read is
   *  cloned on the speech page, and an effect has no voice to make at all. */
  const shelf =
    sound.category ?? models?.find((m) => m.id === sound.model)?.category ?? null;
  /** Only a take made by a music model that is still here can go back to the
   *  workbench: the form fills the model and engine that made it. An imported
   *  local file has no such model (`import` is not in the list), so it gets no
   *  regenerate action at all. */
  const sourceModel = models?.find((m) => m.id === sound.model);
  const canRegenerate =
    sourceModel !== undefined &&
    sourceModel.category === "music" &&
    !sourceModel.download_only &&
    (sourceModel.status === "installed" ||
      sourceModel.status === "loaded" ||
      sourceModel.provider === "endpoint");
  /** A take with saved ACE music codes can be rendered again without its
   *  language model; local imports have no such state (and no model). */
  const canReplay = canRegenerate && sound.replayable === true;
  const playSound = usePlayerStore((s) => s.play);
  const setNowPlaying = usePlayerStore((s) => s.setSound);
  const playingId = usePlayerStore((s) => s.playingId);
  const sharedPlaying = usePlayerStore((s) => s.playing);
  /** The row says "playing" only while audio is really running — not merely
   *  because the take is the one loaded in the bottom player. A paused dock
   *  keeps its `sound`, and marking that row as playing made the beak and the
   *  play/pause affordance lie; it also made a second click look like it had
   *  something to pause when it did not. */
  const playing = playingId === sound.id && sharedPlaying;
  const openDetails = useDetailStore((s) => s.open);
  const setPrefill = usePrefillStore((s) => s.setPrefill);
  /** What a row click does to an already-open panel: follows the click. */
  const followDetails = useDetailStore((s) => s.follow);
  const navigate = useNavigate();
  const [separating, setSeparating] = useState(false);
  /** Whether the stem picker is open. It only ever splits into the library now
   *  — opening the result on a timeline is the studio's own job, from the
   *  panel that arranges it. */
  const [stemPicker, setStemPicker] = useState(false);
  const qc = useQueryClient();
  // Every separator that can actually run, not just the first in the list:
  // which weights are installed decides which stems exist, so the choice
  // belongs to the dialog instead of to the order of the model list.
  const seps = separators(models);
  // A derived sound — a stem, a split half, an edit — has already been
  // taken apart as far as it goes, so it only ever opens whole.
  const splittable = seps.length > 0 && sound.parent_id == null;
  const canExtend = Boolean(onEdit) && Boolean(models?.some((m) => m.task === "gen" && m.supports.extend));
  const canStyle = Boolean(onEdit) && Boolean(models?.some((m) => m.task === "gen" && styleKindForModel(m) !== null));
  /** The ··· menu, controlled so a right-click on a track row can open it. */
  const [moreOpen, setMoreOpen] = useState(false);
  /** The copy button's tick, while it is showing. */
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const currentProject = projects?.find((p) => p.id === sound.effective_project_id);
  // Whether the Library is showing one project's shelf. Unfiling a sound is the
  // thing you reach for most while looking at that shelf, so the row offers it
  // directly there instead of only behind the project menu.
  const [searchParams] = useSearchParams();
  const viewingProject = Boolean(searchParams.get("project"));
  // Either way of being filed reads the same — "what project is this in" — but
  // for an inherited one the project lives on the session, so the menu says so
  // rather than implying a direct filing. Unfiling works either way: the server
  // records it as an exclusion, not just a null (see `project_excluded`).

  const commitName = () => {
    const name = draftName.trim();
    setEditing(false);
    if (!name || name === sound.name) {
      setDraftName(sound.name);
      return;
    }
    update.mutate({ id: sound.id, patch: { name } });
  };

  /** Play this sound in the fixed bottom player — a click on the title or
   *  the cover tile means "play it and keep it on screen", not "play it
   *  inline here and lose it the moment I scroll away". The row's own
   *  compact waveform still has its own local play button for a quick
   *  in-place preview. */
  const playInBar = () => {
    // A second claim on a take the dock is already playing is not a new
    // playback: it would set the shared `playing` flag back to false while the
    // element kept running. Toggle handlers below pause first; this guard is
    // for the title path, which follows the take rather than toggling it.
    const state = usePlayerStore.getState();
    if (state.playingId === sound.id && state.owner === DOCK_OWNER && state.playing) return;
    // Claim it *as the dock*: the bar is the instance that will actually make
    // the sound, and claiming it under this row's identity meant the bar read
    // the clip as someone else's, paused itself, and a second click on the same
    // row never resumed it.
    playSound(sound.id, DOCK_OWNER);
    setNowPlaying(sound);
  };

  /** Pause this take if it is the one actually running, wherever it runs.
   *  `stop` releases the claim, and every element watching `playingId` pauses
   *  itself — the dock, the details waveform, or the row's inline player. */
  const pauseIfPlaying = (): boolean => {
    const state = usePlayerStore.getState();
    if (state.playingId === sound.id && state.playing) {
      state.stop(sound.id);
      return true;
    }
    return false;
  };

  /** What a play tile/name does: start or resume in the dock, or stop what is
   *  already playing. The stop half is what makes the same button a real
   *  toggle instead of a slightly different play button. */
  const toggleInBar = (): void => {
    if (pauseIfPlaying()) return;
    playInBar();
  };

  /** What a click on the row (or its tile) does: play/resume the take (or
   *  pause it when it is the one playing), and move an open details panel
   *  along when the click starts it. */
  const playAndFollow = () => {
    if (pauseIfPlaying()) return;
    playInBar();
    followDetails(sound);
  };

  /** Copy the prompt that made this take, and stay where you are.
   *
   *  This replaced a "Reuse prompt" button that navigated to a screen. That
   *  screen has no prompt box any more, so the text was handed to a store
   *  nothing on the page read: the jump landed on an empty box. The prompt is
   *  the reusable part of a take, and pasting it is the reuse — a copy that
   *  does not lose your place in the list. */
  const copyPrompt = () => {
    const clip = navigator.clipboard;
    if (!clip) {
      toast.error("Could not copy the prompt");
      return;
    }
    void clip.writeText(sound.prompt).then(
      () => {
        setCopiedPrompt(true);
        window.setTimeout(() => setCopiedPrompt(false), 1600);
      },
      () => toast.error("Could not copy the prompt"),
    );
  };

  // The fixed bottom player is a list-view idiom — "play it and keep it on
  // screen while I browse elsewhere". On the Generate/Console chat pages
  // (`dense`), the sound is already on screen as part of the conversation,
  // so title/cover stay inert there; the row's own inline waveform still has
  // its own play button for that case.
  const nameControl = dense ? (
    <span
      data-i18n-skip
      className="max-w-full truncate text-sm font-medium"
      title={sound.prompt || sound.name}
    >
      {sound.name}
    </span>
  ) : (
    <button
      type="button"
      onClick={toggleInBar}
      className="focus-visible:ring-ring/50 max-w-full rounded text-left outline-none focus-visible:ring-3"
      aria-label={playing ? `Pause ${sound.name}` : `Play ${sound.name}`}
      title={sound.prompt || sound.name}
    >
      <span data-i18n-skip className="hover:text-primary truncate text-sm font-medium underline-offset-4 hover:underline">
        {sound.name}
      </span>
    </button>
  );

  const renameDialog = (
    <Dialog
      open={editing}
      onOpenChange={(open) => {
        if (open) setDraftName(sound.name);
        setEditing(open);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rename this sound</DialogTitle>
        </DialogHeader>
        <Input
          autoFocus
          value={draftName}
          aria-label="Sound name"
          onChange={(e) => setDraftName(e.target.value)}
          onKeyDown={(e) => {
            // Enter that confirms an IME candidate is not "rename".
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") commitName();
          }}
        />
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button onClick={commitName}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  const confirmDialog = (
    <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete this sound?</DialogTitle>
          <DialogDescription>
            &ldquo;{sound.name}&rdquo; and its audio file will be removed from disk. This
            cannot be undone.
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
              onDeleted?.(sound.id);
              setConfirmOpen(false);
            }}
          >
            Delete sound
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  /**
   * The split, asked for from a library row.
   *
   * It only splits into the library: laying the stems out on lanes is the
   * studio's job now (its 音频分离 panel takes a library sound and puts the
   * pieces on new tracks), so there is one place where an arrangement is
   * started rather than two that had to be kept in step.
   */
  const stemDialog = splittable && (
    <StemPickerDialog
      open={stemPicker}
      onOpenChange={(o) => !o && setStemPicker(false)}
      busy={separating}
      separators={seps}
      confirmLabel="Split"
      description={`Each stem you keep becomes its own sound in the library, under “${sound.name}”.`}
      onConfirm={(stems, separatorId) => {
        setSeparating(true);
        separate.mutate(
          { modelId: separatorId, sourceSoundId: sound.id, stems },
          {
            onSuccess: ({ job_id }) => {
              const stop = api.subscribeJob(job_id, (job) => {
                if (job.status === "done") {
                  stop();
                  setSeparating(false);
                  setStemPicker(false);
                  void qc.invalidateQueries({ queryKey: ["sounds"] });
                  const n = (job.result?.sounds as string[] | undefined)?.length ?? 0;
                  toast.success(n ? `Split into ${n} stem${n === 1 ? "" : "s"}` : "Stems ready");
                } else if (job.status === "error" || job.status === "cancelled") {
                  stop();
                  setSeparating(false);
                  toast.error(job.error || "Stem separation failed");
                }
              });
            },
            onError: () => setSeparating(false),
          },
        );
      }}
    />
  );

  const stats = (
    <span className="readout flex items-center gap-2">
      {sound.seed !== null && sound.seed !== undefined && (
        <span title="Seed">seed {sound.seed}</span>
      )}
      <span>{formatBytes(sound.size_bytes)}</span>
      <span>{formatRelative(sound.created_at)}</span>
    </span>
  );

  /** Who asked for this — only worth a badge for MCP, since that's the case
   *  a human wouldn't otherwise be able to tell from looking at the sound. */
  const sourceBadge =
    sound.source === "mcp" ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="outline" className="gap-1 font-normal">
            <BotIcon className="size-3" aria-hidden="true" />
            {sound.client ?? "agent"}
          </Badge>
        </TooltipTrigger>
        <TooltipContent>Generated by an agent over MCP</TooltipContent>
      </Tooltip>
    ) : null;

  /** Whether this row draws the copy-prompt button — see `showCopyPrompt`. */
  const copyPromptButton = showCopyPrompt && Boolean(sound.prompt);

  /** Move-to-project and the kebab. Shared by every layout so the track
   *  row cannot drift from the card on what a sound can do. */
  const actions = (
    <>
          {/* The prompt, copied where you are. Every layout gets this one:
              the recipe line already shows the model and the settings, and
              the prompt is the part you take somewhere else — unless the row
              is showing a take whose prompt belongs to something else (a
              converted take inherits its source's), where it is a button that
              copies a sentence this page never asked for. */}
          {copyPromptButton && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Copy prompt"
                  disabled={!sound.prompt}
                  onClick={copyPrompt}
                >
                  {copiedPrompt ? <CheckIcon /> : <ClipboardCopyIcon />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{copiedPrompt ? "Copied" : "Copy prompt"}</TooltipContent>
            </Tooltip>
          )}
          {/* Removing a sound from the project you are looking at: it leaves
              this shelf and stays in the Library. Its own icon rather than an
              item in the project menu, because inside a project this is the
              edit you make most — and it is not "delete". */}
          {viewingProject && currentProject && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${sound.name} from project`}
                  title="Remove from project — the sound stays in the Library"
                  onClick={() => update.mutate({ id: sound.id, patch: { project_id: null } })}
                >
                  <FolderMinusIcon />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Remove from project</TooltipContent>
            </Tooltip>
          )}
          <SoundProjectPicker sound={sound} />

          {/* Download sits out here rather than behind the kebab: it is the
              thing a finished song is for, and it used to cost two clicks for
              no reason. The project button is beside it — both are about where
              this sound goes. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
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

          {/* Delete as its own button, where the list is the takes and getting
              rid of one should cost one click rather than two. It still asks
              first — the file leaves the disk. */}
          {inlineDelete && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete ${sound.name}`}
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => setConfirmOpen(true)}
                >
                  <Trash2Icon />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Delete</TooltipContent>
            </Tooltip>
          )}

          {/* Everything less frequent — open, favourite, studio, split,
              delete — folds behind one kebab instead of five more icons
              fighting the waveform for width. */}
          <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen}>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`More actions for ${sound.name}`}>
                <MoreHorizontalIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={() => openDetails(sound)}>
                <Maximize2Icon />
                Details
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to={`/sounds/${sound.id}`}>
                  <ExpandIcon />
                  Open full page
                </Link>
              </DropdownMenuItem>
              {canRegenerate && (
                <DropdownMenuItem
                  onClick={() => {
                    // The source take's whole musical identity, not only its
                    // prompt: plan and score ride along when it has them, and
                    // the model (and engine) it was made with is selected.
                    setPrefill(prefillFromSound(sound, true));
                    navigate("/create/music");
                  }}
                >
                  <RotateCcwIcon />
                  Regenerate
                </DropdownMenuItem>
              )}
              {canReplay && (
                <DropdownMenuItem
                  onClick={() => {
                    setPrefill(replayFromSound(sound));
                    navigate("/create/music");
                  }}
                >
                  <AudioLinesIcon />
                  Same arrangement, new performance
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() => {
                  setDraftName(sound.name);
                  setEditing(true);
                }}
              >
                <PencilIcon />
                Rename
              </DropdownMenuItem>
              {canExtend && (
                <DropdownMenuItem onClick={() => onEdit!("extend", sound)}>
                  <ExpandIcon />
                  Extend this track
                </DropdownMenuItem>
              )}
              {canStyle && (
                <DropdownMenuItem onClick={() => onEdit!("style", sound)}>
                  <RepeatIcon />
                  Restyle in a new style
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() => update.mutate({ id: sound.id, patch: { favorite: !sound.favorite } })}
              >
                <StarIcon className={cn(sound.favorite && "fill-foreground text-foreground")} />
                {sound.favorite ? "Remove from favourites" : "Add to favourites"}
              </DropdownMenuItem>
              {can.reveal && (
                <DropdownMenuItem onClick={() => reveal.mutate(sound.id)}>
                  <FolderOpenIcon />
                  Open in Finder
                </DropdownMenuItem>
              )}
              {/* Where a sound goes next used to be a "Send to" submenu — add to
                  a story, open in the studio, make a voice from this. The first
                  two are gone: the studio reaches for the library itself (its
                  own Library pane, its own 分离 panel), and a menu that lists
                  stories by name is one more place to pick the wrong one. What
                  was worth keeping is the one thing that is about *this* take,
                  so it sits here as itself. */}
              {shelf !== "sfx" && (
                <DropdownMenuItem
                  onClick={() =>
                    navigate(
                      shelf === "music"
                        ? `/voice/new/song?from=${sound.id}`
                        : `/voice/new/clone?from=${sound.id}`,
                    )
                  }
                >
                  <MicIcon />
                  Make a voice from this
                </DropdownMenuItem>
              )}
              {splittable && (
                <DropdownMenuItem disabled={separating} onClick={() => setStemPicker(true)}>
                  <ScissorsIcon />
                  Split into stems…
                </DropdownMenuItem>
              )}
              {!inlineDelete && (
                <DropdownMenuItem variant="destructive" onClick={() => setConfirmOpen(true)}>
                  <Trash2Icon />
                  Delete
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
    </>
  );

  /* ---------------------------------------------------------------- row */
  /* One row: a generated cover tile, name/model/tags, the waveform, and a
   *  compact action rail. Shared by the dense (Generate-turn) rendering and
   *  the Library's own row below it — the only difference between the two
   *  is the outer wrapper, a plain divider versus a `Card`. */
  const row = (
    <>
        {/* The square where album art goes. Three cases, best first: real
            generated cover art if this track has any; the instrument's own
            icon if this is a stem, which is a fact we know without generating
            anything; and otherwise the gradient tile that reads as "no art"
            rather than imitating one. In list view, clicking it plays the
            sound in the fixed bottom player, same as the title next to it
            (see the `dense` note on `nameControl` above). */}
        {dense ? (
          <div
            aria-hidden="true"
            className="order-1 flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-foreground/55 ring-1 ring-inset ring-border"
          >
            <SoundTileArt sound={sound} />
          </div>
        ) : (
          <button
            type="button"
            onClick={toggleInBar}
            aria-label={playing ? `Pause ${sound.name}` : `Play ${sound.name}`}
            className="focus-visible:ring-ring/50 order-1 flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-foreground/55 ring-1 ring-inset ring-border outline-none focus-visible:ring-3"
          >
            <SoundTileArt sound={sound} />
          </button>
        )}

        <div className="order-2 min-w-0 flex-1 basis-full sm:basis-48">
          {nameControl}
          {/* The recipe line: the model and the settings that made this, so a
              row can be told from its neighbour that was the same prompt with
              another seed. Tags follow, as before. */}
          <p
            className="text-muted-foreground mt-0.5 flex min-w-0 items-center gap-1 truncate text-xs"
            title={recipeLine(sound, modelName)}
          >
            <UserRoundIcon className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{recipeLine(sound, modelName)}</span>
            {sound.tags.length > 0 && (
              <>
                <span aria-hidden="true">|</span>
                <span className="truncate">{sound.tags.join(", ")}</span>
              </>
            )}
          </p>
          {sourceBadge && <div className="mt-1">{sourceBadge}</div>}
        </div>

        <WaveformPlayer
          sound={sound}
          compact
          className="order-4 min-w-0 basis-full sm:order-3 sm:flex-[2] sm:basis-0"
        />

        <div className="order-3 ml-auto flex shrink-0 items-center gap-1 sm:order-4 sm:ml-0">
          <span className="text-muted-foreground hidden text-xs lg:inline-flex">{stats}</span>

          {onReuse && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Reuse this prompt in Generate"
                  onClick={() => onReuse(sound)}
                >
                  <RotateCcwIcon />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Reuse prompt</TooltipContent>
            </Tooltip>
          )}

          {actions}
        </div>
    </>
  );


  /* ---------------------------------------------------------------- track */
  if (track) {
    const log = [
      sound.source === "mcp" ? `by ${sound.client ?? "agent"}` : null,
      formatRelative(sound.created_at),
      formatBytes(sound.size_bytes),
      ...sound.tags,
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <li
        data-sound-row
        onContextMenu={(e) => {
          // Right-click opens the row's ··· menu, as a context menu would.
          if ((e.target as Element).closest("input, textarea, [role=menu]")) return;
          e.preventDefault();
          setMoreOpen(true);
        }}
        onClick={(e) => {
          // Buttons, inputs and menus inside the row do their own thing.
          if ((e.target as Element).closest("button, a, input, [role=menu], [role=dialog]")) return;
          // In batch mode a click on the row picks it rather than playing it:
          // the thing being done to a row you clicked is the selection.
          if (selectable) {
            onSelect?.(!selected);
            return;
          }
          // A click on the row plays it in the bottom player, and moves an open
          // details panel onto it — the take you hear and the take you are
          // reading about are then the same one, whatever part of the row you
          // hit. See `follow` in detail-store.
          playAndFollow();
        }}
        className={cn(
          // Two lines rather than one: name and length on the first, the log
          // line and the actions on the second. The length used to live at the
          // end of the single line behind an `@2xl` breakpoint, so a narrow
          // list (the studio's columns, a half-width window) hid exactly the
          // number you wanted; and the actions squeezed it on their way past.
          "group relative grid cursor-pointer grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-x-3 rounded-lg border border-border/55 px-2.5 py-2 transition-colors duration-(--duration-fast) hover:border-border-strong/40 hover:bg-muted/40",
          selectable && "grid-cols-[1.1rem_2.5rem_minmax(0,1fr)]",
          selected && "border-border-strong/60 bg-muted/50",
          playing &&
            "bg-muted/40 before:bg-signal before:absolute before:inset-y-2.5 before:left-0 before:w-0.5 before:rounded-full",
          fresh && "sb-arrive",
          className,
        )}
        style={style}
      >
        {selectable && (
          <input
            type="checkbox"
            checked={Boolean(selected)}
            onChange={(e) => onSelect?.(e.target.checked)}
            aria-label={`Select sound ${sound.name}`}
            className="accent-(--accent-strong) mt-3 size-4 shrink-0 cursor-pointer"
          />
        )}
        <button
          type="button"
          onClick={playAndFollow}
          aria-label={playing ? `Pause ${sound.name}` : `Play ${sound.name}`}
          className="group/tile focus-visible:ring-ring/50 bg-muted text-foreground/55 ring-border relative mt-0.5 flex size-10 items-center justify-center overflow-hidden rounded-md ring-1 ring-inset outline-none focus-visible:ring-3"
        >
          <SoundTileArt sound={sound} />
          {/* On hover (or focus) the tile says what a click does: a play
              button over a dimmed tile. */}
          <span
            aria-hidden="true"
            className="bg-background/70 text-foreground absolute inset-0 flex items-center justify-center opacity-0 transition-opacity duration-(--duration-fast) group-hover/tile:opacity-100 group-focus-visible/tile:opacity-100"
          >
            {playing ? (
              <PauseIcon className="size-4 fill-current" />
            ) : (
              <PlayIcon className="size-4 fill-current" />
            )}
          </span>
        </button>

        <div className="min-w-0">
          {/* Line one: what it is, what made it, how long it is. */}
          <div className="flex min-w-0 items-baseline gap-2">
            <button
              type="button"
              onClick={() => {
                // The name is the way into the panel: open it, and play the
                // take it is opening.
                openDetails(sound);
                playInBar();
              }}
              aria-label={`Details for ${sound.name}`}
              title="Details"
              className="focus-visible:ring-ring/50 min-w-0 truncate rounded text-left text-sm font-medium outline-none hover:underline focus-visible:ring-3"
            >
              {sound.name}
            </button>
            <Badge
              variant="outline"
              className="text-muted-foreground shrink-0 px-1.5 py-0 font-normal"
              title={recipeLine(sound, modelName)}
            >
              {modelLabel(sound.model, modelName)}
            </Badge>
            {/* Pinned to the right of the first line, never collapsed: a
                take's length is the one number every row is compared by. */}
            <span className="readout text-muted-foreground ml-auto shrink-0 text-xs tabular-nums">
              {formatDuration(sound.duration_s)}
            </span>
          </div>

          {/* Line two: the log line, and everything you can do to the take. */}
          <div className="mt-0.5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
            <p className="readout text-muted-foreground truncate" title={log}>
              {log}
            </p>
            <div className="-mr-1 flex shrink-0 items-center gap-0.5">
              {onReuse && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Reuse this prompt in Generate"
                      onClick={() => onReuse(sound)}
                    >
                      <RotateCcwIcon />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Reuse prompt</TooltipContent>
                </Tooltip>
              )}
              {actions}
            </div>
          </div>
        </div>
        {renameDialog}
        {confirmDialog}
        {stemDialog}
      </li>
    );
  }

  if (dense) {
    return (
      <div
        className={cn(
          "border-border/60 flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-2 py-2.5 transition-colors last:border-b-0 hover:bg-muted/40",
          fresh && "sb-arrive",
          className,
        )}
        style={style}
      >
        {row}
        {renameDialog}
        {confirmDialog}
        {stemDialog}
      </div>
    );
  }

  /* ------------------------------------------------------------------ row (Library) */
  return (
    <Card
      className={cn(
        "flex-row flex-wrap items-center gap-x-4 gap-y-2 rounded-lg p-2.5 transition-[background-color,box-shadow] duration-(--duration-fast) hover:bg-muted/30 hover:ring-border-strong/40",
        fresh && "sb-arrive",
        className,
      )}
      style={style}
    >
      {row}
      {renameDialog}
      {confirmDialog}
      {stemDialog}
    </Card>
  );
}

/**
 * What goes inside a sound's 44px tile.
 *
 * Split out because the dense and card layouts wrap it in different elements
 * (a div and a play button) and duplicating the three-way choice between them
 * is how the two drift apart.
 *
 * The stem case leans on `instrumentIcon`'s `matched` flag rather than on
 * "the name ends in brackets": non-destructive edits also produce names like
 * "Kick (trim)", and giving those a random instrument icon would be worse than
 * giving them none.
 */
export function SoundTileArt({ sound }: { sound: Sound }) {
  const [failedArt, setFailedArt] = useState(false);
  const [failedPattern, setFailedPattern] = useState(false);
  const stem = instrumentIcon(stemSuffix(sound.name) ?? "");
  // A spoken sound has no cover of its own, but the voice that read it may
  // have an avatar — one shared query, so a page of rows costs one fetch.
  // The voice may since have been deleted, in which case this finds nothing
  // and the row falls through to the icon like any other art-less sound.
  // Unconditionally, not folded into the `??` chain below: short-circuiting
  // past it would make the hook conditional on the sound having its own cover.
  const voice = useVoice(sound.voice_id);
  const { data: models } = useModels();
  const art = sound.artwork ?? voice?.artwork ?? null;

  // A track that nobody has drawn art for wears the square the server draws
  // from the track itself — same idea as the pattern covers the music studios
  // this app's music side learned from use. It is one URL, needs no model and
  // no download, and every track has one from the first paint.
  if (!art || failedArt) {
    const pattern = !failedPattern ? patternCoverUrl(sound, models) : null;
    if (pattern) {
      return (
        <img
          src={pattern}
          alt=""
          loading="lazy"
          onError={() => setFailedPattern(true)}
          className="size-full object-cover"
        />
      );
    }
  }
  if (art && !failedArt) {
    return (
      <img
        src={art}
        alt=""
        loading="lazy"
        onError={() => setFailedArt(true)}
        className="size-full object-cover"
      />
    );
  }
  if (stem.matched) {
    const { Icon } = stem;
    return <Icon className="text-foreground/70 size-5" aria-hidden="true" />;
  }
  if (sound.peaks?.length) return <PeakGlyph peaks={sound.peaks} />;
  return <AudioLinesIcon className="text-foreground/70 size-5" aria-hidden="true" />;
}

/**
 * The built-in square a sound wears when it has no artwork, or null for one
 * that should keep its waveform glyph.
 *
 * Must answer exactly like `Service.coverStyle` on the server: the browser
 * asks for a URL, and a disagreement is a 404 per row that falls back to an
 * icon — which is how the studio's mixdowns used to look art-less. The order
 * is the same: the sound's stated shelf, then its model's category, then the
 * one model id that is not a category ("story", the studio mixdown).
 */
function patternCoverUrl(sound: Sound, models: Model[] | undefined): string | null {
  // `?? null` because a model that is gone is absent from the list, not
  // listed as null, and the check below has to see both the same way.
  const category = sound.category ?? models?.find((m) => m.id === sound.model)?.category ?? null;
  const style =
    category === "music" ? "bands"
    : category === "voice" ? "lines"
    : category === "sfx" ? "spokes"
    // The studio's mixdown: a model id that is a shelf of its own.
    : sound.model === "story" ? "pixels"
    // A model that is gone: the sound's own fields are the last word left.
    // Lyrics, a score and a track name are what a music generation carries
    // and nothing else does.
    : sound.lyrics || sound.score || sound.track_name ? "bands"
    : null;
  if (style === null) return null;
  return `/artwork/pattern-${encodeURIComponent(sound.id)}.png`;
}

/** The "(vocals)" out of "Cold Corner (vocals)", or null. */
function stemSuffix(name: string): string | null {
  const m = /\(([^()]+)\)\s*$/.exec(name);
  return m ? m[1]! : null;
}
