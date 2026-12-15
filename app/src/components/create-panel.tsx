/**
 * One Create panel for every kind of sound, as a panel of its own.
 *
 * Shaped after a music app's create page: a narrow column between the
 * sidebar and the page, with the form for the kind under it, while the page
 * beside it is that kind's list. Switching kinds is the sidebar's Create
 * group; this panel no longer repeats it as tabs.
 * It is a shell panel (same margins and 4px gutter as the sidebar and the
 * page), shown on the three kind pages and only from md up; on a phone the
 * pages keep their own in-page composer.
 *
 * Both forms read and write the shared `useGenerateSession`, so moving them
 * here changes nothing about what they do: pending and failed rows still
 * appear in the list, and the Generate page sees the same session.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";

import { GenerateComposer } from "@/components/generate-composer";
import { MusicRequestForm } from "@/components/music-request-form";
import { PLAYER_DOCK_HEIGHT_PX } from "@/components/player-dock";
import { WINDOW_TITLE_BAR_HEIGHT_PX } from "@/components/window-title-bar";
import { useGenerateSession } from "@/hooks/use-generate-session";
import { useModels } from "@/lib/queries";
import {
  clampDuration,
  defaultEngine,
  preferredModel,
  useSessionStore,
} from "@/lib/session-store";
import type { ComposerSettings } from "@/lib/session-store";
import { isDesktop } from "@/lib/desktop";
import { usePlayerStore } from "@/lib/player-store";
import { usePanelWidth } from "@/hooks/use-panel-width";
import type { Model } from "@/lib/api";

type Kind = "music" | "sfx" | "voice";

const KINDS: { to: string; label: string; kind: Kind }[] = [
  { to: "/create/music", label: "Music", kind: "music" },
  { to: "/create/sfx", label: "SFX", kind: "sfx" },
  { to: "/create/speech", label: "Speech", kind: "voice" },
];

/** Which kind page this is, if any: the panel shows only on those. */
export function createKindFor(pathname: string): Kind | null {
  return KINDS.find((k) => pathname === k.to || pathname.startsWith(`${k.to}/`))?.kind ?? null;
}

/** What a workbench can actually run: weights on disk (installed or loaded),
 *  or an endpoint that answers. Anything else — not downloaded, half
 *  downloaded, weights without a runtime — renders nothing, so offering it in
 *  the picker only produces a failure after the user has typed a prompt. */
function runnable(m: Model): boolean {
  return m.status === "installed" || m.status === "loaded" || m.provider === "endpoint";
}

/** Every workbench keeps its own model. One shared `modelId` meant switching
 *  to another kind forced the new kind's default into it, and switching back
 *  found the old choice already overwritten — the picker silently reset. The
 *  choice is remembered per kind (`settings.modelByKind`), so coming back
 *  lands where you left; only a model that is gone (deleted, uninstalled)
 *  falls back to that kind's default. */
function useModelForKind(kind: Kind) {
  const session = useGenerateSession();
  const { models, model, patch, modelsLoading, settings } = session;
  const kindModels = useMemo(
    () =>
      (models ?? []).filter(
        (m) => m.category === kind && runnable(m) && !m.download_only,
      ),
    [models, kind],
  );
  const remembered = settings.modelByKind;
  useEffect(() => {
    // A prefill (Replay/Regenerate/Reuse) rewrites the store in an effect that
    // runs before this one, while this render's `model` and `remembered` are
    // still the old values. Read the live store so this effect does not undo
    // the requested model/duration/replay a frame later.
    const live = useSessionStore.getState().settings;
    const memory = live.modelByKind ?? {};
    const liveModel = models?.find((m) => m.id === live.modelId);
    // Leaving or entering a kind is an automatic model switch; it is not an
    // edit to the Music request, so it must not drop a primed replay.
    const switchingKind = liveModel !== undefined && liveModel.category !== kind;
    // Nothing runnable for this kind: clear the selection instead of leaving
    // the previous kind's model in place. Keeping it let this page say "a
    // music model" while sitting on Speech, and Create then rendered music —
    // a valid request, so nothing failed; the page simply did not do what it
    // said it would. With the id cleared, the composer states the real
    // blocker ("no model chosen") and points at the model page.
    if (!kindModels.length) {
      if (!modelsLoading && liveModel && liveModel.category !== kind) {
        patch(
          { modelId: "", modelByKind: { ...memory, [liveModel.category]: liveModel.id } },
          { keepReplay: switchingKind },
        );
      }
      return;
    }
    if (
      liveModel &&
      liveModel.category === kind &&
      kindModels.some((m) => m.id === liveModel.id)
    ) {
      // Keep the per-kind memory in step with an explicit choice, so the next
      // switch away can still bring this kind back to it.
      if (memory[kind] !== liveModel.id) {
        patch({ modelByKind: { ...memory, [kind]: liveModel.id } });
      }
      return;
    }
    // What this kind was last left on, if it is still runnable here.
    const kept = memory[kind] ? kindModels.find((m) => m.id === memory[kind]) : undefined;
    const target = kept ?? preferredModel(kindModels)!;
    // Returning to Music with a primed replay must restore the saved take's
    // length, not the model's default: the server checks duration before it
    // reuses the codes.
    const targetDuration =
      kind === "music" && live.replaySourceId && live.replaySourceDurationS != null
        ? clampDuration(live.replaySourceDurationS, target)
        : clampDuration(target.defaults.duration_s, target);
    // Remember the model we are leaving, so its own workbench gets it back.
    const next = { ...memory };
    if (liveModel && liveModel.category !== kind) next[liveModel.category] = liveModel.id;
    patch(
      {
        modelId: target.id,
        modelByKind: { ...next, [kind]: target.id },
        duration: targetDuration,
        steps: target.defaults.steps ?? null,
        cfg: target.defaults.cfg ?? null,
        engine: defaultEngine(target),
      },
      { keepReplay: switchingKind },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the model list or the selected model should retrigger this
  }, [kindModels, model, kind, remembered, modelsLoading, models, patch]);
  /** Remember the choice the moment it is made, keyed by this workbench — not
   *  only from the effect above, which runs a render later and can lose the
   *  race with an immediate switch to another kind. */
  const selectAwarePatch = useCallback(
    (p: Partial<ComposerSettings>) => {
      if (!p.modelId) {
        patch(p);
        return;
      }
      patch({ ...p, modelByKind: { ...(remembered ?? {}), [kind]: p.modelId } });
    },
    [patch, remembered, kind],
  );
  return { ...session, kindModels, patch: selectAwarePatch };
}

function MusicForm() {
  const s = useModelForKind("music");
  const { data: models } = useModels();
  return (
    <MusicRequestForm
      settings={s.settings}
      patch={s.patch}
      model={s.model}
      models={s.kindModels}
      modelsLoading={s.modelsLoading}
      llmEnabled={s.llmEnabled}
      enhance={s.enhance}
      enhancing={s.enhancing}
      enhanceError={s.enhanceError}
      writeLyrics={s.writeLyrics}
      writingLyrics={s.writingLyrics}
      lyricsError={s.lyricsError}
      running={s.running}
      canSubmit={s.canSubmit}
      submit={s.submit}
      cancelCurrent={s.cancelCurrent}
      estimateS={s.estimateS}
      estimateNote={s.estimateNote}
      projects={s.projects}
      projectId={s.projectId}
      onChangeProject={s.changeProject}
      canSeparate={Boolean(models?.some((m) => m.task === "sep"))}
    />
  );
}

function SoundForm({ kind }: { kind: "sfx" | "voice" }) {
  const s = useModelForKind(kind);
  return (
    <GenerateComposer
      panel
      settings={s.settings}
      onChange={s.patch}
      models={s.kindModels}
      modelsLoading={s.modelsLoading}
      model={s.model}
      running={s.running}
      job={s.job}
      blocker={s.blocker}
      onSubmit={s.submit}
      onCancel={s.cancelCurrent}
      estimateS={s.estimateS}
      estimateNote={s.estimateNote}
      projects={s.projects}
      projectId={s.projectId}
      onChangeProject={s.changeProject}
      voices={s.voices}
      voiceId={s.voiceId}
      onChangeVoice={s.setVoiceId}
      enhance={{
        enabled: s.llmEnabled,
        pending: s.enhancing,
        error: s.enhanceError,
        variations: s.enhanceVariations,
        canUndo: s.canUndoEnhance,
        run: s.enhance,
        apply: s.applyVariation,
        undo: s.undoEnhance,
      }}
      lyricsAssist={{
        enabled: s.llmEnabled,
        pending: s.writingLyrics,
        error: s.lyricsError,
        write: s.writeLyrics,
      }}
    />
  );
}

const LAST_KIND_KEY = "audream.create.kind";

/** `/create`: the kind page you used last, Music the first time. */
export function CreateRedirect() {
  let to = "/library/music";
  try {
    const saved = localStorage.getItem(LAST_KIND_KEY);
    if (saved && KINDS.some((k) => k.to === saved)) to = saved;
  } catch {
    /* storage blocked: the default is fine */
  }
  return <Navigate to={to} replace />;
}

export function CreatePanel() {
  const { pathname } = useLocation();
  const kind = createKindFor(pathname);
  useEffect(() => {
    const k = KINDS.find((x) => x.kind === kind);
    if (!k) return;
    try {
      localStorage.setItem(LAST_KIND_KEY, k.to);
    } catch {
      /* storage blocked */
    }
  }, [kind]);
  if (!kind) return null;
  return <CreatePanelBody kind={kind} />;
}

function CreatePanelBody({ kind }: { kind: Kind }) {
  const panel = usePanelWidth({ id: "create", initial: 352, min: 288, max: 560, edge: "right" });
  // The panel is sized from the *window*, minus what sits above and below it.
  // `--panel-h` alone was not enough: in the desktop shell the panel ended up
  // ~80px taller than the space it had, so its bottom edge (where the submit
  // bar lives) ran under the window's bottom edge and under the player dock.
  // Measuring here keeps the bar on screen and keeps the form clear of the
  // dock; the dock's own height joins the sum while a sound is playing.
  const nowPlaying = usePlayerStore((s) => s.sound !== null);
  const top = isDesktop() ? WINDOW_TITLE_BAR_HEIGHT_PX : 0;
  const dock = nowPlaying ? PLAYER_DOCK_HEIGHT_PX : 0;
  const [viewport, setViewport] = useState<number | null>(null);
  useEffect(() => {
    const measure = () => setViewport(window.innerHeight);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const height = viewport === null ? null : Math.max(320, viewport - top - dock - 16);
  return (
    <aside
      aria-label="Create"
      style={{ ...panel.style, ...(height ? { height: `${height}px` } : {}) }}
      className="bg-background ring-border relative my-2 mr-2 hidden h-(--panel-h) max-h-[calc(100svh-1rem)] w-(--panel-w) shrink-0 flex-col rounded-xl ring-1 expanded:flex"
    >
      {panel.handle}
      {/* No kind tabs: the sidebar's Create group already switches between
          music, effects and speech, and a second switcher an inch away was
          just a smaller copy of it. */}
      {/* No bottom padding here: each form's Create bar carries the gap itself,
          so nothing shows under it. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pt-3">
        {kind === "music" ? <MusicForm /> : <SoundForm kind={kind} />}
      </div>
    </aside>
  );
}
