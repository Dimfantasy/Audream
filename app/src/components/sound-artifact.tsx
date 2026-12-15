/**
 * The selected clip's sample details, as a panel in the studio's stack.
 *
 * The same material as `/sounds/:id` — the waveform editor, the stems, and the
 * generation provenance — without leaving the arrangement to see it. Going to
 * the detail page in another tab to check what seed made a line, then coming
 * back to the timeline, is the trip this exists to remove.
 *
 * It reuses `SoundEditor` rather than drawing a second, smaller waveform:
 * every tool in it is non-destructive and writes a new derived clip, which is
 * exactly as true here as it is on the detail page. The provenance is laid out
 * two-up instead of as a full-width list, because a panel is wider than it is
 * tall and a single column of twelve facts would need scrolling that a grid
 * does not.
 */

import { Link } from "react-router-dom";
import { CheckIcon, ClipboardCopyIcon, ExternalLinkIcon, Trash2Icon, XIcon } from "@/lib/icons";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { MAX_SECTION_SCORES, SoundScores } from "@/components/sound-scores";
import { SoundEditor } from "@/components/sound-editor";
import { UnderstandDialog } from "@/components/understand-dialog";
import { StemGroup } from "@/components/stem-group";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useJobStream } from "@/hooks/use-job-stream";
import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { formatBytes, formatDuration, formatHz, formatRelative, modelLabel } from "@/lib/format";
import { promptText } from "@/lib/recipe";
import { qk, useModels, useSound, useUpdateSound } from "@/lib/queries";
import { isMusicSound } from "@/lib/sound-kind";
import { useQueryClient } from "@tanstack/react-query";
import type { Sound, SoundScore } from "@/lib/api";

/**
 * The take's own tags, under the generation facts.
 *
 * They are written by whatever made the take — a request's tag list, an
 * agent's `tags` argument — and they are also what the Library's tag menu
 * counts, so they are editable here rather than only at generation time. A tag
 * is stored lower-cased, which is also what the library's own filter matches
 * against.
 */
function TagRow({ sound }: { sound: Sound }) {
  const update = useUpdateSound();
  const [draft, setDraft] = useState("");
  /**
   * The list being saved, until the take comes back with it.
   *
   * The row used to draw only what the take it was handed carried, and a save
   * is one round trip: nothing told the row about its own edit, so the new tag
   * stayed invisible until the panel was closed and reopened (or the page was
   * left and re-entered). The panel is handed a copy of the list row, which no
   * refetch reaches at all.
   *
   * `base` is the take this list was written against: once a refetch hands the
   * component a new one, the server's own tags win and the optimistic list is
   * dropped — no effect needed to notice it.
   */
  const [draftTags, setDraftTags] = useState<{ base: string[]; tags: string[] } | null>(null);
  const tags = draftTags && draftTags.base === sound.tags ? draftTags.tags : sound.tags;
  const save = (next: string[]) => {
    setDraftTags({ base: sound.tags, tags: next });
    update.mutate(
      { id: sound.id, patch: { tags: next } },
      {
        onSuccess: (saved) => setDraftTags({ base: saved.tags, tags: saved.tags }),
        onError: () => setDraftTags(null),
      },
    );
  };
  const add = () => {
    const tag = draft.trim().toLowerCase();
    setDraft("");
    if (!tag || tags.includes(tag)) return;
    save([...tags, tag]);
  };
  return (
    <div className="border-border/60 mt-1 flex flex-wrap items-center gap-1.5 border-t py-1.5 text-xs">
      <span className="text-muted-foreground shrink-0">Tags</span>
      {tags.map((tag) => (
        <span
          key={tag}
          className="bg-muted inline-flex items-center gap-1 rounded-full py-0.5 ps-2 pe-1"
        >
          <span data-i18n-skip="">{tag}</span>
          <button
            type="button"
            aria-label={`Remove ${tag}`}
            className="text-muted-foreground hover:text-foreground rounded-full p-0.5"
            onClick={() => save(tags.filter((t) => t !== tag))}
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
        className="inline-flex"
      >
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={add}
          placeholder="Add tag"
          aria-label="Add tag"
          className="border-border focus:border-ring h-6 w-24 rounded-full border border-dashed bg-transparent px-2 text-[11px] outline-none"
        />
      </form>
    </div>
  );
}

function Fact({
  label,
  value,
  data,
}: {
  label: string;
  value: React.ReactNode;
  /** 用户自己写的内容（提示词之类）：不参与界面文案的替换，否则会被模板吃掉。 */
  data?: boolean;
}) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="border-border/60 flex items-baseline justify-between gap-3 border-b py-1.5 text-xs last:border-0">
      <dt className="text-muted-foreground shrink-0">{label}</dt>
      <dd
        data-i18n-skip={data ? "" : undefined}
        className="min-w-0 truncate text-right font-medium tabular-nums"
      >
        {value}
      </dd>
    </div>
  );
}

/**
 * What was sung, laid out for reading rather than as one block of text: the
 * `[chorus]`-style tags the models take become headings, and the words stay
 * one line per sung line. Long lyrics scroll rather than pushing the
 * generation details off the panel.
 */
function Lyrics({ lyrics, scroll }: { lyrics: string; scroll: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const clip = navigator.clipboard;
    if (!clip) {
      toast.error("Could not copy the lyrics");
      return;
    }
    void clip.writeText(lyrics).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => toast.error("Could not copy the lyrics"),
    );
  };
  return (
    <section className="border-border/60 mt-4 border-t pt-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-medium">Lyrics</h4>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Copy the lyrics"
          onClick={copy}
        >
          {copied ? <CheckIcon /> : <ClipboardCopyIcon />}
        </Button>
      </div>
      <div
        data-i18n-skip
        className={cn(
          "mt-1 pr-1 text-xs leading-relaxed",
          // A panel is a column of fixed height, so long lyrics scroll inside
          // it; a page is the expansion of that panel and has room to let the
          // whole song read straight down.
          scroll && "max-h-64 overflow-y-auto overscroll-contain",
        )}
      >
        {lyrics.split("\n").map((line, i) => {
          const trimmed = line.trim();
          if (!trimmed) return <div key={i} className="h-2" />;
          const tag = /^[[(](.+)[\])]$/.exec(trimmed);
          if (tag) {
            return (
              <p key={i} className="text-muted-foreground label-caps mt-2 first:mt-0">
                {tag[1]}
              </p>
            );
          }
          return (
            <p key={i} className="text-muted-foreground/90">
              {trimmed}
            </p>
          );
        })}
      </div>
    </section>
  );
}

/** The arrangement plan the engine wrote, with a copy button. */
function ArrangementPlan({ plan }: { plan: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const clip = navigator.clipboard;
    if (!clip) {
      toast.error("Could not copy the arrangement plan");
      return;
    }
    void clip.writeText(plan).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => toast.error("Could not copy the arrangement plan"),
    );
  };
  return (
    <section className="border-border/60 mt-4 border-t pt-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-medium">Arrangement plan</h4>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 text-xs"
          aria-label="Copy the arrangement plan"
          onClick={copy}
        >
          {copied ? <CheckIcon className="size-3" /> : <ClipboardCopyIcon className="size-3" />}
          Copy plan
        </Button>
      </div>
      <pre
        data-i18n-skip
        className="border-border/60 bg-muted/30 mt-1 max-h-64 overflow-auto rounded-lg border p-2 font-mono text-xs leading-relaxed whitespace-pre-wrap"
      >
        {plan}
      </pre>
    </section>
  );
}

export function SoundArtifact({
  sound,
  surface = "panel",
}: {
  sound: Sound | null;
  /** `panel` scrolls inside the docked details panel and offers "Full page";
   *  `page` is the same body on its own page, which already scrolls and has no
   *  page to expand into. One component so the two cannot disagree about what
   *  a take's details are. */
  surface?: "panel" | "page";
}) {
  const { data: models } = useModels();
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  // The list row the panel was opened from carries no section scores (a list
  // page would not want every take's notation), so the detail read is what the
  // score area below counts its slots from.
  const { data: detail } = useSound(sound?.id ?? null);
  const [scoreJobId, setScoreJobId] = useState<string | null>(null);
  /** The whole-clip score a second read would replace, when one exists. */
  const [wholeScoreOpen, setWholeScoreOpen] = useState<SoundScore | null>(null);
  /** True when the three read-from-audio slots are full and a read was asked
   *  for: the dialog lists them so one can be dropped and the read continue. */
  const [fullScoreOpen, setFullScoreOpen] = useState(false);
  /** The read waiting behind that dialog — a range, or null for the whole clip. */
  const [pendingRange, setPendingRange] = useState<{ start_s: number; end_s: number } | null>(null);
  const [understandOpen, setUnderstandOpen] = useState(false);
  /** The stretch marked in the editor when the ear was clicked. */
  const [understandRange, setUnderstandRange] = useState<{ start: number; end: number } | null>(null);
  const { job: scoreJob, error: scoreJobError } = useJobStream(scoreJobId);
  const qc = useQueryClient();

  // A read that has been asked for but whose job has not arrived yet counts as
  // running too, so the toolbar cannot start a second one in that window.
  const scoring = scoreJobId !== null;

  useEffect(() => {
    if (!scoreJob) return;
    if (scoreJob.status === "done") {
      setScoreJobId(null);
      if (sound) {
        void qc.invalidateQueries({ queryKey: qk.sound(sound.id) });
        void qc.invalidateQueries({ queryKey: ["sounds"] });
      }
      const part = (scoreJob.request as { start_s?: number | null } | null)?.start_s;
      toast.success("The score is saved on this take", {
        description:
          part === null || part === undefined
            ? "The whole clip was read; it is in the score area below."
            : "The stretch you highlighted is in the score area below.",
      });
    } else if (scoreJob.status === "error") {
      setScoreJobId(null);
      toast.error(scoreJob.error || "Could not read a score from this take");
    } else if (scoreJob.status === "cancelled") {
      setScoreJobId(null);
    }
  }, [scoreJob, sound, qc]);

  // The stream itself failed (the job may still finish server-side): stop
  // showing progress rather than leaving the tool disabled forever.
  useEffect(() => {
    if (!scoreJobError) return;
    setScoreJobId(null);
    toast.error(scoreJobError);
  }, [scoreJobError]);

  if (sound === null) {
    return (
      <div className="text-muted-foreground flex flex-1 items-center justify-center p-6 text-center text-sm">
        Select a clip on the timeline to see the sample behind it — its waveform, its stems,
        and the prompt that made it.
      </div>
    );
  }

  const fresh = detail ?? sound;

  /** Hand the highlighted range (or the whole clip) to the score model. */
  const submitScore = (range: { start_s: number; end_s: number } | null) => {
    void api.transcribeScore(fresh.id, range).then(
      (ref) => setScoreJobId(ref.job_id),
      (error) => toast.error(errorMessage(error)),
    );
  };

  /**
   * A whole-clip read replaces the one the panel already shows rather than
   * piling up beside it: reading the same clip twice produces a different
   * score, so the second one is usually "read it again", not "keep both" — and
   * a take only holds three. Ask first, because the old score cannot be
   * brought back once it is replaced.
   *
   * With all three slots taken, the read does not start at all: the dialog
   * below lists what is there so one can be dropped and the read continue. That
   * is the same gate from either entrance — the panel's button and the
   * waveform's tool — because both come through here.
   */
  const startScore = (range: { start_s: number; end_s: number } | null) => {
    if ((fresh.scores ?? []).length >= MAX_SECTION_SCORES) {
      setPendingRange(range);
      setFullScoreOpen(true);
      return;
    }
    if (range !== null) {
      submitScore(range);
      return;
    }
    const whole = (fresh.scores ?? []).find(
      (score) => score.start_s < 0.01 && score.end_s >= fresh.duration_s - 0.05,
    );
    if (whole) setWholeScoreOpen(whole);
    else submitScore(null);
  };

  /** Drop the score the person picked, then read what they asked for. */
  const dropScoreAndRead = (score: SoundScore) => {
    void api.deleteSoundScore(fresh.id, score.id).then(
      () => {
        setFullScoreOpen(false);
        void qc.invalidateQueries({ queryKey: qk.sound(fresh.id) });
        submitScore(pendingRange);
        setPendingRange(null);
      },
      (error) => toast.error(errorMessage(error)),
    );
  };

  const replaceWholeScore = () => {
    const target = wholeScoreOpen;
    setWholeScoreOpen(null);
    if (!target) return;
    void api.deleteSoundScore(fresh.id, target.id).then(
      () => {
        void qc.invalidateQueries({ queryKey: qk.sound(fresh.id) });
        submitScore(null);
      },
      (error) => toast.error(errorMessage(error)),
    );
  };

  const modelName = modelLabel(sound.model, models?.find((m) => m.id === sound.model)?.name);
  // A score and a music listener are tools about music. A voice take has no
  // melody to read and a footstep has nothing MOSS-Music can describe, so
  // neither is offered there — "compose a score from this" on a speech clip
  // produced a staff nobody could play.
  const music = isMusicSound(fresh, models);

  const copyPrompt = () => {
    const clip = navigator.clipboard;
    if (!clip) {
      toast.error("Could not copy the prompt");
      return;
    }
    void clip.writeText(promptText(sound)).then(
      () => {
        setCopiedPrompt(true);
        window.setTimeout(() => setCopiedPrompt(false), 1600);
      },
      () => toast.error("Could not copy the prompt"),
    );
  };

  return (
    <div
      className={cn(
        "min-h-0 flex-1",
        surface === "panel" ? "overflow-y-auto overscroll-contain p-3" : "py-3",
      )}
    >
      {/* Keyed on the clip: the editor holds a WaveSurfer instance and a
          selection, and both belong to the sound that was on screen when they
          were made. */}
      <SoundEditor
        key={sound.id}
        sound={fresh}
        onScore={music ? startScore : undefined}
        scoring={scoring}
        scoreProgress={scoreJob?.progress ?? 0}
        onUnderstand={
          music
            ? (range) => {
                // Whatever was marked when the ear was clicked is what the
                // dialog opens on.
                setUnderstandRange(range);
                setUnderstandOpen(true);
              }
            : undefined
        }
      />

      <StemGroup sourceId={sound.id} className="mt-3" />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">Generation details</h3>
        {modelName && (
          <Badge variant="secondary" className="text-[11px] font-normal">
            {modelName}
          </Badge>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 text-xs"
            aria-label="Copy the styles"
            onClick={copyPrompt}
          >
            {copiedPrompt ? <CheckIcon className="size-3" /> : <ClipboardCopyIcon className="size-3" />}
            Copy prompt
          </Button>
          {surface === "panel" && (
            <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs" asChild>
              <Link to={`/sounds/${sound.id}`}>
                Full page
                <ExternalLinkIcon className="size-3" />
              </Link>
            </Button>
          )}
        </div>
      </div>

      <dl className="mt-1 grid gap-x-6 sm:grid-cols-2">
        <Fact label="Prompt" value={sound.prompt} data />
        <Fact label="Negative" value={sound.negative_prompt} data />
        <Fact label="Seed" value={sound.seed} />
        <Fact label="CFG" value={sound.cfg} />
        <Fact label="Duration" value={formatDuration(sound.duration_s)} />
        <Fact
          label="Sample rate"
          value={`${formatHz(sound.sample_rate)} ${sound.channels === 2 ? "stereo" : "mono"}`}
        />
        <Fact label="File" value={formatBytes(sound.size_bytes)} />
        <Fact label="Created" value={formatRelative(sound.created_at)} />
        <Fact
          label="Source"
          value={sound.source === "mcp" ? (sound.client ?? "agent") : sound.source}
        />
        {/* 步数 sits where the engine used to. Which engine ran the take is a
            property of the model badge above and of nothing the user compares
            takes by; the step count is a render setting they do. A dash rather
            than nothing when the take never recorded one: the row then reads
            as "not recorded" instead of as a cell that is missing. */}
        <Fact label="Steps" value={sound.steps ?? "—"} />
      </dl>

      {/* The fresher of the two: the page's copy and the panel's are the same
          query underneath, but the panel is handed a list row that never
          updates. */}
      <TagRow sound={fresh} />

      {/* What was sung, and the composition behind it. Both are part of what
          the render is: rerendering the same words is a different request
          without them, and the score is the only handle on the take's melody. */}
      {sound.lyrics && <Lyrics lyrics={sound.lyrics} scroll={surface === "panel"} />}

      {/* The arrangement acemusic.cpp wrote before it sang. Kept with the take
          because it is what "reuse this arrangement" means; other engines have
          no plan to show. */}
      {fresh.plan && <ArrangementPlan plan={fresh.plan} />}

      {/* The take's own score, and the ones read off parts of it: one place,
          whether this is the docked panel or the page it expands into. Only a
          music take offers to read one — see `music` above. */}
      <SoundScores sound={fresh} job={scoreJob} onRead={music ? () => startScore(null) : undefined} />

      <Dialog
        open={fullScoreOpen}
        onOpenChange={(open) => {
          if (open) return;
          setFullScoreOpen(false);
          setPendingRange(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>This take keeps three scores</DialogTitle>
            <DialogDescription>
              A take holds three scores read from its audio. Drop one of these and the read
              continues where you left it; the take's own score stays.
            </DialogDescription>
          </DialogHeader>
          <div className="border-border/60 divide-border/60 divide-y rounded-lg border">
            {(fresh.scores ?? []).map((score) => (
              <div key={score.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                <span className="text-xs tabular-nums">
                  {formatDuration(score.start_s)} – {formatDuration(score.end_s)}
                  <span className="text-muted-foreground ms-1.5">
                    ({formatDuration(score.end_s - score.start_s)})
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Delete this score and read"
                  title="Delete this score and read"
                  onClick={() => dropScoreAndRead(score)}
                >
                  <Trash2Icon />
                </Button>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setFullScoreOpen(false);
                setPendingRange(null);
              }}
            >
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <UnderstandDialog
        sound={fresh}
        open={understandOpen}
        onOpenChange={setUnderstandOpen}
        initialRange={understandRange}
      />

      <Dialog open={wholeScoreOpen !== null} onOpenChange={(open) => !open && setWholeScoreOpen(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>This take already has a whole-clip score</DialogTitle>
            <DialogDescription>
              Reading the whole clip again replaces it — the new score goes in its place, and the
              old one is gone. Section scores are untouched.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setWholeScoreOpen(null)}>
              Keep the old one
            </Button>
            <Button onClick={replaceWholeScore}>Replace and read again</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
