/** Library — everything Audream has generated, searchable and filterable.
 *
 *  Rendered twice under two different nav items (SFX and Text to Speech — see
 *  routes/sfx-library.tsx and speech-library.tsx; Music has a studio of its
 *  own, routes/music-studio.tsx, which carries its own shelf of takes)
 *  rather than once as a flat catch-all: each `category` keeps its own sounds
 *  out of the others' lists entirely, not just out of the model dropdown, so
 *  a music generation never shows up while browsing SFX. */

import { useEffect, useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  BotIcon,
  CheckIcon,
  FolderInputIcon,
  SearchIcon,
  StarIcon,
  Trash2Icon,
  XIcon,
} from "@/lib/icons";

import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { FilterMenu, TogglePill } from "@/components/filter-pills";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";

import { GenerateComposer } from "@/components/generate-composer";
import { FailureCard } from "@/components/failure-card";
import { PendingSoundRow } from "@/components/pending-sound-row";
import { PLAYER_DOCK_HEIGHT_PX } from "@/components/player-dock";
import { SoundCard } from "@/components/sound-card";
import {
  CollectionHeader,
  LibraryKindChips,
  type KindFilter,
} from "@/components/library-shelves";
import { useGenerateSession } from "@/hooks/use-generate-session";
import { usePlayerStore } from "@/lib/player-store";
import { useSizeClass } from "@/hooks/use-size-class";
import { useDeleteProject, useModels, useProjects, useTags, qk } from "@/lib/queries";
import { shortTakeName } from "@/lib/format";
import { useDraft } from "@/lib/draft";
import { MergeSoundsDialog } from "@/components/merge-sounds-dialog";
import { ImportSoundsDialog } from "@/components/import-sounds-dialog";
import {
  clampDuration,
  preferredModel,
  useSessionStore,
} from "@/lib/session-store";
import { api, type Model, type Project, type SoundQuery } from "@/lib/api";

const ALL = "__all__";

/** The Model menu's own entry for sounds no model made: an imported file or a
 *  recording. The server takes this as `local`, a flag that narrows a category
 *  shelf rather than being one more model id in an OR. */
const LOCAL = "__local__";

/** Length buckets, in seconds — the unit the server filters on. A bucket may
 *  name only one end: "under 30 seconds" says nothing about where it starts. */
type DurationKey = "short" | "minute" | "long" | "epic";
const DURATIONS: Record<DurationKey, { min?: number; max?: number }> = {
  short: { max: 30 },
  minute: { min: 30, max: 60 },
  long: { min: 60, max: 180 },
  epic: { min: 180 },
};

/** How many rows one request returns. `GET /api/sounds` itself caps a request
 *  at 500; the list does not cap what it shows — the next page starts loading
 *  by itself as the bottom comes into view (see the sentinel below), so a
 *  library of any size reads as one continuous list. The header reports the
 *  server's own total. */
const PAGE = 200;

/** Matches `Model.category` — "voice" covers both the "tts" and "vc" models
 *  behind the Voice studio, which is why the nav label for it reads "Text to
 *  Speech" rather than "Voice". "story" is the exception: it is not a model
 *  category at all but the studio's own mixdown, saved with the model id
 *  "story" (see `Service.exportStory`) — a shelf for what the studio produced,
 *  not for a kind of model. */
export type LibraryCategory = "sfx" | "music" | "voice" | "story";

const CATEGORY_LABEL: Record<LibraryCategory, string> = {
  sfx: "SFX",
  music: "Music",
  story: "故事",
  voice: "Text to Speech",
};

const CATEGORY_EMPTY_HINT: Record<LibraryCategory, string> = {
  sfx: "Generated sound effects are saved automatically — start one in the Music Builder.",
  music: "Generated tracks are saved automatically — start one in the Music Builder.",
  story: "工作室里导出的成片会落在这里：打开一个故事，走「导出 → 音频」。视频加音频的成片不进库。",
  voice: "Spoken reads are saved automatically — write one in the Script Builder.",
};

export function LibraryPage({ category }: { category?: LibraryCategory }) {
  const { pathname } = useLocation();
  // The "now playing" dock pins to the same viewport-bottom spot the
  // category composer does — see the matching hook in routes/generate.tsx.
  const nowPlaying = usePlayerStore((s) => s.sound !== null);
  const isDesktop = useSizeClass() === "expanded";
  const [searchParams, setSearchParams] = useSearchParams();
  const projectId = searchParams.get("project");
  // The combined Library filters by kind in place; a kind page is one kind.
  const [kindFilter, setKindFilter] = useState<KindFilter>(() => {
    const k = searchParams.get("kind");
    return k === "music" || k === "sfx" || k === "voice" || k === "story" ? k : "all";
  });
  const listCategory: LibraryCategory | undefined =
    category ?? (kindFilter === "all" ? undefined : kindFilter);

  const [q, setQ] = useDraft("library.query", "");
  const [tag, setTag] = useState<string>(() => searchParams.get("tag") ?? ALL);
  const [modelId, setModelId] = useState<string>(ALL);
  const [duration, setDuration] = useState<DurationKey | typeof ALL>(ALL);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [agentsOnly, setAgentsOnly] = useState(false);

  const { data: models } = useModels();
  const { data: projects } = useProjects();
  const deleteProject = useDeleteProject();
  const [projectToDelete, setProjectToDelete] = useState<Project | null>(null);
  const project = projectId ? projects?.find((p) => p.id === projectId) : undefined;

  // The model dropdown only offers models in this category — there's no
  // sense letting an SFX page filter down to a music model, since it would
  // always come back empty.
  const categoryModels = useMemo(
    () => (listCategory ? (models ?? []).filter((m) => m.category === listCategory) : models ?? []),
    [models, listCategory],
  );
  const categoryModelIds = useMemo(
    () => categoryModels.map((m) => m.id),
    [categoryModels],
  );

  const modelNames = useMemo(
    () => new Map((models ?? []).map((e) => [e.id, e.name])),
    [models],
  );

  const query: SoundQuery = useMemo(() => {
    const localOnly = modelId === LOCAL;
    const span = duration === ALL ? null : DURATIONS[duration];
    return {
      limit: PAGE,
      offset: 0,
      q: q.trim() || undefined,
      tag: tag === ALL ? undefined : tag,
      // `SoundQuery` has no category field of its own (a sound only carries
      // its model id), so a category page asks the server to match any model
      // in the category instead of filtering the page client-side — doing it
      // client-side silently dropped a category's sounds once they fell past
      // the first page of the *unfiltered* list.
      model: modelId === ALL || localOnly ? undefined : modelId,
      // "Local files" is a flag, not a model list: the server ANDs it with the
      // category, where a model list would be OR'd and drag every generated
      // sound of the shelf straight back in.
      models: modelId === ALL && !localOnly && listCategory ? categoryModelIds : undefined,
      local: localOnly || undefined,
      // Category pages also match the sound's own stated shelf, so an imported
      // file (no model) still lands on the right page.
      category: modelId === ALL || localOnly ? listCategory : undefined,
      favorite: favoritesOnly || undefined,
      min_duration: span?.min,
      max_duration: span?.max,
      project_id: projectId ?? undefined,
      source: agentsOnly ? "mcp" : undefined,
    };
  }, [q, tag, modelId, duration, favoritesOnly, agentsOnly, projectId, listCategory, categoryModelIds]);

  // While `models` (the catalogue) hasn't loaded yet, `categoryModelIds` is
  // empty — querying with an empty `models` list would ask the server for
  // nothing instead of everything, flashing an empty state before the real
  // one loads. Wait for the catalogue on a category page.
  const modelsReady = !listCategory || Boolean(models);

  // Paged, not capped — and the paging is automatic. The library used to ask
  // for 100 and stop, so everything past the hundredth take simply was not
  // there, and the header counted the page, calling 100 the size of a library
  // of 189. Each page is its own query (the server takes limit/offset), the
  // next one starts on its own when the bottom of the list gets near, and the
  // total comes from the server.
  // The tag menu counts inside this page's own scope — the shelf, the project,
  // the favourites — with the tag filter itself left out, because its counts
  // are what you are choosing from. It used to count the whole library, which
  // offered "sweep · 11" on a shelf holding none of them: selecting it emptied
  // the page, and the number above it was never about this page.
  const tagScope: SoundQuery = useMemo(
    () => ({ ...query, tag: undefined, limit: undefined, offset: undefined }),
    [query],
  );
  const { data: tags } = useTags(tagScope);

  const [pageCount, setPageCount] = useState(1);
  const pages = useQueries({
    queries: Array.from({ length: pageCount }, (_, i) => {
      const paged: SoundQuery = { ...query, limit: PAGE, offset: i * PAGE };
      return {
        queryKey: qk.sounds(paged),
        queryFn: () => api.listSounds(paged),
        enabled: modelsReady,
      };
    }),
  });
  // `pages` is a fresh array on every render; the stamp changes only when a
  // page's data does, which is what the merged list actually depends on.
  const stamp = pages.map((p) => p.dataUpdatedAt).join("|");
  const items = useMemo(
    () => pages.flatMap((p) => p.data?.items ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see `stamp`
    [stamp],
  );
  const total = pages[0]?.data?.total ?? 0;
  // The first page decides the state of the page. A later page that is still
  // loading must not swap the list for skeletons — that is the jump a "load
  // more" used to cause — so only the first page's own flags are read here.
  const isLoading = pages[0]?.isLoading ?? false;
  const isError = pages[0]?.isError ?? false;
  const error = pages[0]?.error;
  const hasMore = items.length < total;

  // The bottom of the list is a trigger, not a button: when it comes within
  // about a page of the viewport the next page is fetched on its own, so a
  // library bigger than one request keeps going as you scroll — nothing to
  // press, and nothing appearing under the pointer. The node is state rather
  // than a ref so the observer is wired the moment the row mounts, after the
  // first page's skeleton is gone.
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  const lastPage = pages[pageCount - 1];
  const fetchingPage = lastPage?.isFetching ?? false;
  // A page that came back empty means the list cannot grow, whatever the
  // cached total says (a delete just shrank it, say) — stop rather than ask
  // for page after page of nothing.
  const pageCameBackEmpty = (lastPage?.data?.items.length ?? -1) === 0;
  // A page that failed keeps the list as it is and offers a retry instead of
  // replacing everything with an error: the rows already loaded are still
  // perfectly good.
  const failedPage = pages.findIndex((p, i) => i > 0 && p.isError);
  const retryPage = () => {
    if (failedPage > 0) void pages[failedPage]?.refetch();
  };
  useEffect(() => {
    if (!sentinel || !hasMore || pageCameBackEmpty || fetchingPage || failedPage > 0) return;
    if (typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setPageCount((n) => n + 1);
        }
      },
      // Ahead of the scroll, so the next page is already in by the time the
      // last row is on screen.
      { rootMargin: "800px 0px" },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [sentinel, hasMore, pageCameBackEmpty, fetchingPage, failedPage, pageCount]);

  // Batch mode: pick rows, then act on all of them. The selection is by id, so
  // it survives a re-render and a page load; a filter change clears it.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const qc = useQueryClient();

  // A new filter set is a new list: back to one page, and nothing selected
  // that may not be on screen any more.
  useEffect(() => {
    setPageCount(1);
    setSelected(new Set());
  }, [query]);

  const toggleSelected = (id: string, next: boolean) =>
    setSelected((prev) => {
      const out = new Set(prev);
      if (next) out.add(id);
      else out.delete(id);
      return out;
    });
  const allLoadedSelected = items.length > 0 && items.every((s) => selected.has(s.id));
  const selectableEvery = items.length > 0;
  const selectedSounds = items.filter((s) => selected.has(s.id));
  const everySelectedFavourite = selectedSounds.length > 0 && selectedSounds.every((s) => s.favorite);
  const exitSelection = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  /** One request per sound, then one refresh: the library, the tag counts and
   *  the project counts all move when a batch lands. */
  const runBulk = async (done: string, fn: (id: string) => Promise<unknown>) => {
    const ids = [...selected];
    if (!ids.length) return;
    setBulkBusy(true);
    try {
      await Promise.all(ids.map((id) => fn(id)));
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["sounds"] }),
        qc.invalidateQueries({ queryKey: ["tags"] }),
        qc.invalidateQueries({ queryKey: qk.projects }),
      ]);
      toast.success(done);
      setSelected(new Set());
    } catch (exc) {
      toast.error(exc instanceof Error ? exc.message : "That batch did not finish");
    } finally {
      setBulkBusy(false);
    }
  };

  // Previous / next in the bottom player walk the list on screen.
  const setQueue = usePlayerStore((s) => s.setQueue);
  useEffect(() => {
    if (items.length) setQueue(items);
  }, [items, setQueue]);

  // The composer that lets a category page create directly from the list
  // view, instead of a trip to Generate — shares the same session Generate
  // and Console already share, so anything made here shows up wherever a
  // session is rendered next, exactly the way Console's did.
  const {
    models: sessionModels,
    modelsLoading: sessionModelsLoading,
    model: sessionModel,
    settings,
    patch,
    running,
    job,
    turns,
    jobs,
    cancelTurn,
    retryTurn,
    dismissTurn,
    blocker,
    submit,
    cancelCurrent,
    estimateS,
    estimateNote,
    projects: sessionProjects,
    projectId: sessionProjectId,
    changeProject,
    voices,
    voiceId,
    setVoiceId,
    llmEnabled,
    enhance,
    enhancing,
    enhanceError,
    enhanceVariations,
    applyVariation,
    canUndoEnhance,
    undoEnhance,
    writeLyrics,
    writingLyrics,
    lyricsError,
    startEdit,
  } = useGenerateSession({
    // On /create/* the shell mounts `CreatePanel`'s composer and only *this*
    // one is the hidden fallback; both hooks were registering the Ctrl+Enter and
    // palette listeners, so one keystroke queued the same render twice. The
    // visible composer owns the shortcut on each route.
    hotkey: !pathname.startsWith("/create"),
  });

  // The renders still in flight, as rows at the top of the list they are
  // about to join — the same pattern the Music studio uses, for the same
  // reason: the sound you just asked for is the one you are watching, and a
  // list that shows nothing until it lands reads as a page that ignored you.
  //
  // Filtered by the *turn's own* model rather than by the composer's current
  // one. The session is shared with Generate, the Console and the other
  // category pages, so a music render can perfectly well be in flight while
  // you are on the SFX page — and it belongs in the music list, not this one.
  const modelCategories = useMemo(
    () => new Map((models ?? []).map((m) => [m.id, m.category])),
    [models],
  );
  const pending = useMemo(
    () =>
      category
        ? turns.filter(
            (t) =>
              t.status === "pending" &&
              modelCategories.get(t.request.model) === category,
          )
        : [],
    [turns, modelCategories, category],
  );
  // A turn that failed used to vanish from this page with its pending row
  // — the only trace was a status pill elsewhere. It stays here as a card
  // until it is retried or dismissed.
  const failed = useMemo(
    () =>
      category
        ? turns.filter(
            (t) =>
              t.status === "error" &&
              modelCategories.get(t.request.model) === category,
          )
        : [],
    [turns, modelCategories, category],
  );

  // Scoped to this category alone — passing the full model list would let a
  // Music page's picker offer an SFX model, which is the exact mixing this
  // split was meant to end.
  const composerModels = useMemo(
    () => (category ? (sessionModels ?? []).filter((m) => m.category === category) : sessionModels),
    [sessionModels, category],
  );

  // If the shared session's current model belongs to a different category
  // (carried over from Generate, or from visiting another category page),
  // jump it to this category's own remembered model — not blindly to the
  // default, or a switch to another workbench and back would silently forget
  // the model you picked. With nothing at all in this category there is
  // nowhere to jump to, so the selection is cleared: keeping the other
  // category's model would let this page submit a request that is perfectly
  // valid — and renders the wrong kind of audio — rather than show the one
  // thing that is actually true, that nothing of this kind is installed.
  useEffect(() => {
    if (!category || sessionModelsLoading) return;
    // Read the live store: a prefill or the Create panel's model switch may
    // have just run in the same commit, and this page's effect must not undo
    // it (or drop the replay the switch exists to keep).
    const live = useSessionStore.getState().settings;
    const memory = live.modelByKind ?? {};
    const liveModel = sessionModels?.find((m) => m.id === live.modelId);
    if (!composerModels?.length) {
      if (liveModel) patch({ modelId: "" });
      return;
    }
    if (liveModel && liveModel.category === category) {
      // Remember an explicit choice made on this page too.
      if (memory[category] !== liveModel.id) {
        patch({ modelByKind: { ...memory, [category]: liveModel.id } });
      }
      return;
    }
    const kept = memory[category]
      ? composerModels.find((m) => m.id === memory[category])
      : undefined;
    const preferred = kept ?? preferredModel(composerModels)!;
    const switchingKind = liveModel !== undefined && liveModel.category !== category;
    // Entering Music with a primed replay restores the saved take's length,
    // not the model's default; the server checks duration before replaying.
    const targetDuration =
      category === "music" && live.replaySourceId && live.replaySourceDurationS != null
        ? clampDuration(live.replaySourceDurationS, preferred)
        : clampDuration(preferred.defaults.duration_s, preferred);
    patch(
      {
        modelId: preferred.id,
        modelByKind: { ...memory, [category]: preferred.id },
        duration: targetDuration,
        steps: preferred.defaults.steps ?? null,
        cfg: preferred.defaults.cfg ?? null,
      },
      { keepReplay: switchingKind },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run when the category or its model list changes, not on every settings patch
  }, [category, composerModels, sessionModel, sessionModelsLoading, settings.modelByKind]);

  // The project is not counted as a filter: picking one is how you *enter* a
  // project (it retitles the page and shows the project's own header), so
  // "clear the filters" must not be a second, hidden way out of it — that read
  // as the button throwing you out of the project you were working in. The way
  // out is the project pill, which says "Project · Name" and offers "Any
  // project".
  const filtered =
    Boolean(q) ||
    tag !== ALL ||
    modelId !== ALL ||
    duration !== ALL ||
    favoritesOnly ||
    agentsOnly;

  const clear = () => {
    setQ("");
    setTag(ALL);
    setModelId(ALL);
    setDuration(ALL);
    setFavoritesOnly(false);
    setAgentsOnly(false);
  };

  const title = project ? project.name : category ? CATEGORY_LABEL[category] : "Library";

  return (
    /*
     * At least a viewport tall, as a flex column, so the composer below is
     * pinned to the bottom of the screen rather than to the bottom of the
     * results.
     *
     * `sticky bottom-0` alone could not do that. Sticky only holds an element
     * against the scrollport while it *would otherwise* have scrolled past —
     * and the composer is the last child, so on a short page (one result, an
     * empty search, a category you have not used yet) its natural position is
     * already on screen and it simply sits there, floating in the middle with
     * dead space under it. Giving the column a viewport-height floor puts that
     * natural position at the bottom of the screen, and the sticky behaviour
     * still does its job once the list is long enough to scroll.
     *
     * The subtraction is the shell's header (h-12) plus `main`'s own py-6.
     */
    <div className="flex min-h-[calc(100svh-6rem)] flex-col gap-5">
      {/* ------------------------------------------------ header, pinned */}
      {/* The title, the filters and the batch bar are one block, and the block
          stays at the top while the list scrolls. Pinning the batch bar alone
          was worse than not pinning it: you could reach the actions, but not
          the filters that decide what "all" means, so a batch had to be picked
          from the top of the page anyway. `-mt-6 pt-4` pulls it over `main`'s
          own padding, so it sits flush against the panel's top edge instead of
          jumping up 24px the moment it sticks. */}
      <div className="bg-background border-border/50 sticky top-0 z-30 -mx-6 flex flex-col gap-3 border-b px-6 pt-4 pb-3">
      {project ? (
        <CollectionHeader
          project={project}
          sounds={items}
          onDelete={() => setProjectToDelete(project)}
        />
      ) : (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-heading text-2xl font-semibold tracking-tight">{title}</h1>
            {/* The server's own count, not the page's: a library of 189 used to
                read "100 sounds" because that was the size of the request. The
                "load more" button carries the loaded/total pair, so this line
                stays one phrase in either language. */}
            <p className="text-muted-foreground text-sm">
              {`${total} sound${total === 1 ? "" : "s"}`}
            </p>
          </div>
        </div>
      )}

      {/* Kinds as tabs, the way a music app's library splits Songs from the
          rest; the filter row below narrows within the tab. */}
      {!category && !project && (
        <LibraryKindChips
          value={kindFilter}
          onChange={(k) => {
            setKindFilter(k);
            setModelId(ALL);
          }}
        />
      )}

      {/* ------------------------------------------------------------ filters */}
      {/* One row: search, then each filter as a small pill. A dropdown pill
          names its choice once one is made ("Tag · door"); a toggle pill is
          filled when on. No panel to open first. */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="relative min-w-56 flex-1">
          <SearchIcon
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
            aria-hidden="true"
          />
          <Label htmlFor="library-search" className="sr-only">
            Search
          </Label>
          <Input
            id="library-search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search names, prompts and tags"
            className="h-9 pl-8"
          />
        </div>
        <FilterMenu
          label="Tag"
          value={tag === ALL ? null : tag}
          anyLabel="Any tag"
          options={(tags ?? []).map((t) => ({ value: t.tag, label: t.tag, hint: String(t.count) }))}
          onChange={(v) => setTag(v ?? ALL)}
        />
        <FilterMenu
          label="Model"
          value={modelId === ALL ? null : modelId}
          valueLabel={
            modelId === LOCAL
              ? "Local files"
              : categoryModels.find((m: Model) => m.id === modelId)?.name
          }
          anyLabel="Any model"
          options={[
            // Imports and recordings have no model, so a category's model
            // list could never reach them — this entry is the only way to ask
            // for "the ones no model made".
            { value: LOCAL, label: "Local files (imported or recorded)" },
            ...categoryModels.map((m: Model) => ({ value: m.id, label: m.name })),
          ]}
          onChange={(v) => setModelId(v ?? ALL)}
        />
        {/* Length is the other thing a batch is picked by: an agent deleting
            its own short test takes, say. Sent to the server as a seconds
            window so the count in the header and "select all" both mean the
            same set. */}
        <FilterMenu
          label="Duration"
          value={duration === ALL ? null : duration}
          anyLabel="Any length"
          options={[
            { value: "short", label: "Under 30 seconds" },
            { value: "minute", label: "30 seconds to 1 minute" },
            { value: "long", label: "1 to 3 minutes" },
            { value: "epic", label: "Over 3 minutes" },
          ]}
          onChange={(v) => setDuration((v ?? ALL) as DurationKey | typeof ALL)}
        />
        {/* Projects are a filter here rather than a page of their own: the
            point of a project is the sounds inside it, and this is where the
            sounds are. Deleting one lives on the project header, past the
            "are you sure" the dialog asks. */}
        {(projects?.length ?? 0) > 0 && (
          <FilterMenu
            label="Project"
            value={projectId}
            valueLabel={project?.name}
            anyLabel="Any project"
            options={(projects ?? []).map((p) => ({
              value: p.id,
              label: p.name,
              hint: String(p.sound_count),
            }))}
            onChange={(v) =>
              setSearchParams(v ? { project: v } : {}, { replace: true })
            }
          />
        )}
        <TogglePill
          pressed={favoritesOnly}
          onToggle={() => setFavoritesOnly((f) => !f)}
          icon={<StarIcon className={favoritesOnly ? "fill-current" : ""} />}
          label="Favourites"
        />
        <TogglePill
          pressed={agentsOnly}
          onToggle={() => setAgentsOnly((a) => !a)}
          icon={<BotIcon />}
          label="By agents"
        />
        {/* Batch mode: the row checkboxes and the bar below only exist while
            this is on, so an ordinary browse is untouched. */}
        {selectableEvery && (
          <TogglePill
            pressed={selecting}
            onToggle={() => (selecting ? exitSelection() : setSelecting(true))}
            icon={<CheckIcon />}
            label="Select"
          />
        )}
        {/* No import button on 故事: an imported file is filed onto a shelf it
            states, and "the studio's mixdowns" is not one a file can claim. */}
        {listCategory !== "story" && <ImportSoundsDialog category={listCategory ?? "music"} />}
        <MergeSoundsDialog projectId={projectId} projectName={project?.name} />
        {/* The project pill two rows up already says which project you are in
            and can switch to "Any project", so a chip repeating it was a third
            control for the same thing. */}
        {filtered && (
          <Button
            variant="ghost"
            size="sm"
            onClick={clear}
            aria-label="Clear all filters"
            title="Clear the search, tag, model and favourite filters. The project stays."
            className="h-8"
          >
            Clear filters
          </Button>
        )}
      </div>

      {/* ------------------------------------------------------ batch actions */}
      {selecting && (
        // Inside the pinned header, so it is on screen wherever the list is
        // scrolled to. Opaque rather than the old translucent tint, or the
        // rows pass underneath and the counts stop being readable.
        <div className="border-border/60 bg-muted flex flex-wrap items-center gap-1.5 rounded-lg border px-2 py-1.5 shadow-sm">
          {/* One text node, not "3" + " selected": the Chinese layer matches
              whole phrases, so a number split off from its noun would come out
              as "3 已选条". */}
          <span className="px-1 text-sm font-medium tabular-nums">
            {`${selected.size} selected`}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7"
            onClick={() =>
              allLoadedSelected ? setSelected(new Set()) : setSelected(new Set(items.map((s) => s.id)))
            }
          >
            {allLoadedSelected ? "Clear" : `Select all ${items.length}`}
          </Button>
          <span className="flex-1" />
          <Button
            variant="outline"
            size="sm"
            className="h-7"
            disabled={!selected.size || bulkBusy}
            onClick={() =>
              void runBulk(
                everySelectedFavourite ? "Removed from favourites" : "Added to favourites",
                (id) => api.updateSound(id, { favorite: !everySelectedFavourite }),
              )
            }
          >
            <StarIcon className={everySelectedFavourite ? "fill-current" : undefined} />
            {everySelectedFavourite ? "Unfavourite" : "Favourite"}
          </Button>
          {(projects?.length ?? 0) > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="h-7" disabled={!selected.size || bulkBusy}>
                  <FolderInputIcon />
                  Move
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
                <DropdownMenuLabel>{`Move ${selected.size} to a project`}</DropdownMenuLabel>
                {(projects ?? []).map((p) => (
                  <DropdownMenuItem
                    key={p.id}
                    onClick={() =>
                      void runBulk(`Moved to “${p.name}”`, (id) =>
                        api.updateSound(id, { project_id: p.id }),
                      )
                    }
                  >
                    {p.name}
                    <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                      {p.sound_count}
                    </span>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() =>
                    void runBulk("Removed from its project", (id) =>
                      api.updateSound(id, { project_id: null }),
                    )
                  }
                >
                  No project
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button
            variant="outline"
            size="sm"
            className="text-destructive h-7"
            disabled={!selected.size || bulkBusy}
            onClick={() => setConfirmBulkDelete(true)}
          >
            <Trash2Icon />
            Delete
          </Button>
          <Button variant="ghost" size="sm" className="h-7" onClick={exitSelection}>
            <XIcon />
            Done
          </Button>
        </div>
      )}
      </div>

      {/* -------------------------------------------------------------- list */}
      {isLoading || !modelsReady ? (
        <div className="grid gap-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-28 w-full" />
          ))}
        </div>
      ) : isError ? (
        <EmptyState tone="error" title="Could not load the library">
          {error instanceof Error ? error.message : "Unknown error"}
        </EmptyState>
      ) : !items.length && !pending.length ? (
        <EmptyState>
          {filtered ? (
            <p className="text-sm">
              No sounds match these filters.{" "}
              <button
                type="button"
                onClick={clear}
                className="text-foreground underline underline-offset-4"
              >
                Clear them
              </button>
              .
            </p>
          ) : (
            <>
              <p className="text-foreground text-sm font-medium">Nothing here yet</p>
              <p className="max-w-xs text-sm">
                {category
                  ? CATEGORY_EMPTY_HINT[category]
                  : "Generated sounds are saved automatically — head to Generate and describe something."}
              </p>
            </>
          )}
        </EmptyState>
      ) : (
        <div className="grid gap-2">
          {failed.map((turn) => (
            <FailureCard
              key={turn.id}
              failure={turn.failure}
              error={turn.error}
              context={`${turn.request.prompt.trim() || "New sound"} · ${modelNames.get(turn.request.model) ?? turn.request.model}`}
              onRetry={turn.request.edit ? undefined : () => retryTurn(turn)}
              onDismiss={() => dismissTurn(turn.id)}
            />
          ))}
          {pending.map((turn) => (
            <PendingSoundRow
              key={turn.id}
              // The name it will keep, not the prompt it was asked with: a row
              // that changes its own name the moment the render lands reads as
              // a different take arriving.
              label={turn.request.track_name?.trim() || shortTakeName(turn.request.prompt)}
              sublabel={modelNames.get(turn.request.model) ?? turn.request.model}
              job={turn.jobId ? (jobs[turn.jobId] ?? null) : null}
              onCancel={() => cancelTurn(turn)}
            />
          ))}
          {items.length > 0 && (
            <ul aria-label="Sounds" className="@container grid gap-1.5">
          {items.map((sound, i) => (
            <SoundCard
              key={sound.id}
              track
              // Music keeps Extend / Cover in the row's menu, as the old
              // Music studio list had them.
              onEdit={listCategory === "music" ? startEdit : undefined}
              sound={sound}
              modelName={modelNames.get(sound.model)}
              selectable={selecting}
              selected={selected.has(sound.id)}
              onSelect={(next) => toggleSelected(sound.id, next)}
              className="animate-in fade-in-0 slide-in-from-bottom-1 duration-300 fill-mode-both"
              style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}
            />
          ))}
            </ul>
          )}
          {/* The end of what is loaded. It loads itself as it comes into
              view (see the observer above); the count says how far in we are,
              and a page that failed leaves the list alone and offers a retry
              rather than an error where the rows should be. */}
          {hasMore && (
            <div
              ref={setSentinel}
              className="text-muted-foreground flex items-center justify-center gap-2 py-3 text-xs"
            >
              {failedPage > 0 ? (
                <Button variant="outline" size="sm" onClick={retryPage}>
                  Retry
                </Button>
              ) : (
                <>
                  <span
                    aria-hidden="true"
                    className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent"
                  />
                  <span>Loading…</span>
                  <span className="tabular-nums">
                    {items.length} / {total}
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* ---------------------------------------------------------- composer */}
      {/* Only on a category page — the unfiltered library (a project's view
          across every category) has no one category to default the model
          picker to, so it stays a browse-only page. See the sticky/clip
          comment on this same composer in routes/generate.tsx; it applies
          unchanged here. 故事 has no composer either: nothing generates one
          from this page — a story is made in the studio and exported. */}
      {category && category !== "story" && (
        <div
          // `mt-auto` is what actually pushes it down in the column above:
          // whichever branch rendered the results (a grid, an empty state, a
          // skeleton) does not have to remember to grow.
          // `-mb-6 pb-6` is the vertical twin of the `-mx-3 px-3` bleed
          // beside it: `main` has 24px of bottom padding, and without pulling
          // through it the composer would rest 24px above the window edge on a
          // short page while sitting flush against it on a long one.
          className="from-background via-background sticky z-20 mt-auto expanded:hidden -mx-3 -mb-6 overflow-x-clip [overflow-clip-margin:12px] bg-gradient-to-t via-75% to-transparent px-3 pt-6 pb-6 transition-[bottom]"
          // Desktop scrolls inside the panel, which already ends above the
          // player; only the narrow, window-scrolled layout needs the offset.
          // On a phone it also clears the tab bar, which sits under the player.
          style={{
            bottom: isDesktop
              ? 0
              : `calc(${nowPlaying ? PLAYER_DOCK_HEIGHT_PX : 0}px + var(--tabbar-h, 0px))`,
          }}
        >
          {/* Capped and centred: a prompt box the full width of the list is
              a long line to read and a long way to the Generate button. */}
          <div className="mx-auto w-full max-w-3xl">
          <GenerateComposer
            settings={settings}
            onChange={patch}
            models={composerModels}
            modelsLoading={sessionModelsLoading}
            model={sessionModel}
            running={running}
            job={job}
            blocker={blocker}
            onSubmit={submit}
            onCancel={cancelCurrent}
            estimateS={estimateS}
            estimateNote={estimateNote}
            projects={sessionProjects}
            projectId={sessionProjectId}
            onChangeProject={changeProject}
            voices={voices}
            voiceId={voiceId}
            onChangeVoice={setVoiceId}
            enhance={{
              enabled: llmEnabled,
              pending: enhancing,
              error: enhanceError,
              variations: enhanceVariations,
              canUndo: canUndoEnhance,
              run: enhance,
              apply: applyVariation,
              undo: undoEnhance,
            }}
            lyricsAssist={{
              enabled: llmEnabled,
              pending: writingLyrics,
              error: lyricsError,
              write: writeLyrics,
            }}
          />
          </div>
        </div>
      )}

      {/* Deleting a project only unfiles its sounds — the same promise the
          project page used to make before it moved in here. */}
      <Dialog
        open={projectToDelete !== null}
        onOpenChange={(open) => !open && setProjectToDelete(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this project?</DialogTitle>
            <DialogDescription>
              {projectToDelete && (
                <>
                  &ldquo;{projectToDelete.name}&rdquo; will be removed. Its sounds stay in the
                  library, just unfiled.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setProjectToDelete(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleteProject.isPending}
              onClick={() => {
                if (!projectToDelete) return;
                deleteProject.mutate(projectToDelete.id, {
                  onSuccess: () => {
                    setProjectToDelete(null);
                    setSearchParams({}, { replace: true });
                  },
                });
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Deleting a batch asks once, and says what actually goes: the row and
          the audio file, in every case. */}
      <Dialog open={confirmBulkDelete} onOpenChange={setConfirmBulkDelete}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{`Delete ${selected.size} sounds?`}</DialogTitle>
            <DialogDescription>
              Their audio files are removed from disk too. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmBulkDelete(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={bulkBusy}
              onClick={() => {
                setConfirmBulkDelete(false);
                void runBulk(
                  `Deleted ${selected.size} sounds`,
                  (id) => api.deleteSound(id),
                );
              }}
            >
              {`Delete ${selected.size}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
