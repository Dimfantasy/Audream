/** react-query wiring: keys, reads, and mutations with toast-on-error. */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import { toast } from "sonner";

import { forgetStoryDevices } from "@/hooks/use-track-devices";
import { useModelDetailStore } from "@/lib/model-detail-store";
import { useSessionStore } from "@/lib/session-store";
import { followPlacement } from "@/lib/reading-order";
import {
  api,
  NO_CAPABILITIES,
  errorMessage,
  type Capabilities,
  type AssistantChatRequest,
  type AssistantChatResponse,
  type AssistantOpenersRequest,
  type AssistantOpenersResponse,
  type AudioCppCatalogEntry,
  type AudioEndpoint,
  type AudioEndpointInput,
  type EndpointList,
  type EndpointTestResult,
  type HistoryEntry,
  type NewHistoryEntry,
  type AudioCppRuntimeStatus,
  type AudioCppRelease,
  type Yue2EngineState,
  type AcemusicEngineState,
  type LoraState,
  type LocalProbe,
  type EnhanceLyricsRequest,
  type EnhanceLyricsResponse,
  type EnhanceRequest,
  type EnhanceResponse,
  type Model,
  type GenerateRequest,
  type HealthStatus,
  type UpdateStatus,
  type InstallerState,
  type Job,
  type JobRef,
  type ImageStatus,
  type InstrumentInfo,
  type LlmStatus,
  type PluginStatus,
  type DownloadItem,
  type DownloadKind,
  type DownloadsSnapshot,
  type McpCallQuery,
  type McpStatus,
  type Profile,
  type ProfileList,
  type Project,
  type RepaintRequest,
  type SegmentCreate,
  type SegmentGenerate,
  type SegmentPatch,
  type Session,
  type Story,
  type StoryBuilder,
  type StorySegment,
  type StoryTrack,
  type StoryVideoPatch,
  type TrackPatch,
  type DirectoryListing,
  type Settings,
  type SettingsPatch,
  type SkillInstallRequest,
  type Sound,
  type SoundEditRequest,
  type SoundProcessPreview,
  type SoundPatch,
  type SoundQuery,
  type SoundWaveform,
  type SoundsPage,
  type SpeakRequest,
  type StemSelection,
  type CacheClearResult,
  type CacheUsage,
  type ConvertRequest,
  type TagCount,
  type Voice,
  type VoiceCreate,
  type VoiceDesignPreview,
  type VoiceDesignRequest,
  type VoicePatch,
} from "./api";

export const qk = {
  health: ["health"] as const,
  update: ["update"] as const,
  updateVersions: ["update", "versions"] as const,
  cache: ["cache"] as const,
  jobs: ["jobs"] as const,
  models: ["models"] as const,
  audiocppCatalog: ["audiocpp-catalog"] as const,
  audiocppRuntime: ["audiocpp-runtime"] as const,
  audiocppRelease: ["audiocpp-release"] as const,
  yue2Engine: ["yue2-engine"] as const,
  acemusicEngine: ["acemusic-engine"] as const,
  lora: ["lora"] as const,
  sounds: (query: SoundQuery) => ["sounds", query] as const,
  sound: (id: string) => ["sound", id] as const,
  /** Separate from `sound`: a list row already carries the coarse peaks, and
   *  this is the heavier picture only the detail view asks for. */
  soundWaveform: (id: string) => ["sound", id, "waveform"] as const,
  tags: (scope?: SoundQuery) => ["tags", scope ?? null] as const,
  sessions: ["sessions"] as const,
  session: (id: string) => ["session", id] as const,
  projects: ["projects"] as const,
  stories: ["stories"] as const,
  story: (id: string) => ["story", id] as const,
  segments: (storyId: string) => ["story", storyId, "segments"] as const,
  tracks: (storyId: string) => ["story", storyId, "tracks"] as const,
  voices: ["voices"] as const,
  settings: ["settings"] as const,
  capabilities: ["capabilities"] as const,
  fsDirs: (path: string | null) => ["fs-dirs", path] as const,
  profiles: ["profiles"] as const,
  llmStatus: ["llm-status"] as const,
  plugins: ["plugins"] as const,
  downloads: ["downloads"] as const,
  conversations: ["conversations"] as const,
  storyConversation: (storyId: string) => ["conversation", "story", storyId] as const,
  historyEntries: (id: string) => ["conversation", id, "entries"] as const,
  imageStatus: ["image-status"] as const,
  instruments: ["instruments"] as const,
  endpoints: ["endpoints"] as const,
  mcpStatus: ["mcp-status"] as const,
  mcpCalls: (query: McpCallQuery) => ["mcp-calls", query] as const,
  assistantOpeners: (key: string) => ["assistant-openers", key] as const,
  /** Not a query: the key every write to one story's arrangement shares, so
   *  the cache can tell whether any of them are still in flight. */
  storyEdits: (storyId: string) => ["story-edit", storyId] as const,
};

/**
 * Refetch a story once, after the last of its in-flight edits settles.
 *
 * A group drag is five PATCHes and a reorder. Invalidating after each one
 * meant a refetch that started after the first write could land after it and
 * before the rest — and overwrite their optimistic positions, so clips
 * snapped back and then jumped forward again. Only the last edit to settle
 * refetches; the ones before it leave the optimistic cache alone. (During
 * `onSettled` the settling mutation still counts as in flight, hence 1.)
 */
function settleStory(qc: QueryClient, storyId: string, extra: readonly QueryKey[] = []): void {
  if (qc.isMutating({ mutationKey: qk.storyEdits(storyId) }) > 1) return;
  void qc.invalidateQueries({ queryKey: qk.story(storyId) });
  for (const key of extra) void qc.invalidateQueries({ queryKey: key });
}

export function useHealth(): UseQueryResult<HealthStatus> {
  return useQuery({
    queryKey: qk.health,
    queryFn: () => api.getHealth(),
    refetchInterval: 5000,
    retry: false,
  });
}

/**
 * What the daily update check last learned. Read, never triggered: the server
 * does the asking on its own schedule, so this polls only its answer, and
 * rarely.
 */
export function useUpdateStatus(): UseQueryResult<UpdateStatus> {
  return useQuery({
    queryKey: qk.update,
    queryFn: () => api.getUpdateStatus(),
    // While an installer is coming down the page needs a live percentage;
    // otherwise this is a once-a-day question and the polling is only there so
    // an answer that arrives on the server's own schedule reaches the page.
    refetchInterval: (query) => {
      const phase = query.state.data?.installer?.phase;
      return phase === "downloading" || phase === "installing" ? 800 : 30 * 60 * 1000;
    },
    retry: false,
  });
}

/** The "Check now" button. */
export function useCheckForUpdate() {
  const qc = useQueryClient();
  return useMutation<UpdateStatus, Error, void>({
    mutationFn: () => api.checkForUpdate(),
    onError: fail("Could not check for updates"),
    // Merge, do not replace: the check answers with the status fields only, and
    // `changelog` (the version list) comes from the page's own GET. Replacing
    // wiped it, so the list vanished from the moment you pressed the button.
    onSuccess: (next) =>
      qc.setQueryData(qk.update, (prev: UpdateStatus | undefined) => ({ ...(prev ?? {}), ...next })),
  });
}

/** Start (or resume) fetching the installer. Progress comes from the same
 *  status query, so this only has to kick it off. */
export function useDownloadUpdate() {
  const qc = useQueryClient();
  return useMutation<UpdateStatus, Error, void>({
    mutationFn: () => api.downloadUpdate(),
    onError: fail("Could not download the update"),
    onSuccess: (next) => qc.setQueryData(qk.update, next),
  });
}

export function usePauseUpdateDownload() {
  const qc = useQueryClient();
  return useMutation<InstallerState, Error, void>({
    mutationFn: () => api.pauseUpdateDownload(),
    onError: fail("Could not pause the download"),
    onSuccess: (installer) =>
      qc.setQueryData<UpdateStatus>(qk.update, (prev) => (prev ? { ...prev, installer } : prev)),
  });
}

export function useInstallUpdate() {
  const qc = useQueryClient();
  return useMutation<{ started: boolean; script: string | null }, Error, void>({
    mutationFn: () => api.installUpdate(),
    onError: fail("Could not start the installer"),
    onSuccess: () =>
      qc.setQueryData<UpdateStatus>(qk.update, (prev) =>
        prev ? { ...prev, installer: { ...prev.installer, phase: "installing" } } : prev,
      ),
  });
}

export function useInstalledVersions(enabled: boolean) {
  return useQuery({
    queryKey: qk.updateVersions,
    queryFn: () => api.listInstalledVersions(),
    enabled,
    retry: false,
  });
}

export function useRollbackUpdate() {
  const qc = useQueryClient();
  return useMutation<{ started: boolean; script: string | null }, Error, string>({
    mutationFn: (stamp) => api.rollbackUpdate(stamp),
    onError: fail("Could not start the rollback"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.updateVersions }),
  });
}

/** Sizes only — the row shows how much 清除缓存 would free before it is pressed. */
export function useCacheUsage(): UseQueryResult<CacheUsage> {
  return useQuery({ queryKey: qk.cache, queryFn: () => api.getCacheUsage(), retry: false });
}

export function useClearCache() {
  const qc = useQueryClient();
  return useMutation<CacheClearResult, Error, void>({
    mutationFn: () => api.clearCache(),
    onError: fail("Could not clear the cache"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.cache }),
  });
}

export function useModels(): UseQueryResult<Model[]> {
  return useQuery({
    queryKey: qk.models,
    queryFn: () => api.listModels(),
    // A per-row SSE subscription drives live progress while its component
    // stays mounted, but that subscription (and the jobId that starts it) is
    // lost on remount — e.g. switching tabs and back. Polling while anything
    // is downloading is the fallback that catches the row back up instead of
    // leaving it stuck showing "Not installed" until some other query
    // invalidates.
    refetchInterval: (query) =>
      query.state.data?.some((e) => e.status === "downloading") ? 2000 : false,
  });
}

/** Every model the audio.cpp adapter could run, verified or not — the
 *  Models page's "Enable more models" section reads this. */
export function useAudioCppCatalog(): UseQueryResult<AudioCppCatalogEntry[]> {
  return useQuery({
    queryKey: qk.audiocppCatalog,
    queryFn: () => api.listAudioCppCatalog(),
  });
}

/** Which audio.cpp binary resolved, how, and where its weights live. */
export function useAudioCppRuntime(): UseQueryResult<AudioCppRuntimeStatus> {
  return useQuery({
    queryKey: qk.audiocppRuntime,
    queryFn: () => api.getAudioCppRuntime(),
  });
}

/** Toggles one audio.cpp catalog id on or off. Takes the *current* catalog so
 *  it can compute the full enabled-ids list to send — the backend replaces
 *  the whole list on PATCH, it doesn't diff. */
export function useSetAudioCppEnabled() {
  const qc = useQueryClient();
  return useMutation<
    Settings,
    Error,
    { entry: AudioCppCatalogEntry; enabled: boolean; catalog: AudioCppCatalogEntry[] }
  >({
    mutationFn: ({ entry, enabled, catalog }) => {
      const current = new Set(
        catalog.filter((e) => !e.always_on && e.enabled).map((e) => e.id),
      );
      if (enabled) current.add(entry.id);
      else current.delete(entry.id);
      return api.updateSettings({ enabled_audiocpp_models: [...current] });
    },
    onError: fail("Could not update the model"),
    onSuccess: (next, { entry, enabled }) => {
      qc.setQueryData(qk.settings, next);
      void qc.invalidateQueries({ queryKey: qk.audiocppCatalog });
      void qc.invalidateQueries({ queryKey: qk.models });
      toast.success(enabled ? `${entry.name} enabled` : `${entry.name} disabled`);
    },
  });
}

/** Engine/model install state and the current mode. Per-row install progress
 *  comes from `useJobStream` the same way the Models page tracks audio.cpp
 *  downloads — the row invalidates this on job completion rather than this
 *  query polling. */
export function useLlmStatus(refetchInterval: number | false = false): UseQueryResult<LlmStatus> {
  return useQuery({ queryKey: qk.llmStatus, queryFn: () => api.getLlmStatus(), refetchInterval });
}

/**
 * The download queue — every transfer in flight, whichever page started it.
 *
 * Polls while something is running (1.5 s: fast enough to watch bytes move,
 * slow enough not to hammer the server) and stops as soon as the queue is
 * empty, so an idle app is not asking once a second forever.
 */
export function useDownloads(options: { poll?: boolean } = {}): UseQueryResult<DownloadsSnapshot> {
  const poll = options.poll ?? true;
  return useQuery({
    queryKey: qk.downloads,
    queryFn: () => api.getDownloads(),
    // The chip lives in the header, so a failure has to keep the last list
    // rather than blank the UI on one dropped poll.
    retry: false,
    refetchInterval: (query) => {
      if (!poll) return false;
      // A download can be started from any page, so an idle chip still has to
      // notice one appearing: slow poll when the queue is empty, fast while
      // bytes are moving.
      const active = query.state.data?.active ?? [];
      return active.length > 0 ? 1500 : 4000;
    },
  });
}

/**
 * One transfer out of the shared queue, looked up by what it is rather than by
 * the job id a component happened to get when it started it.
 *
 * The prompt-assistant and artwork panels each held that id in their own
 * `useState`, so leaving the page and coming back dropped it: the bytes kept
 * arriving, and the row went back to offering "Download" with no progress and
 * no pause. The queue is the server's own record of the transfer, so a
 * remounted panel can rejoin it — the same source the header chip reads.
 *
 * `running` is a transfer in flight (`active`), `settled` is the one row kept
 * for a paused or failed attempt (`recent`), which is what turns into
 * 继续 / 重试.
 */
export function useDownloadRow(
  kind: DownloadKind,
  subject: string | null,
): { running: DownloadItem | null; settled: DownloadItem | null } {
  const { data } = useDownloads();
  const matches = (item: DownloadItem) => item.kind === kind && item.subject === subject;
  return {
    running: data?.active.find(matches) ?? null,
    settled: data?.recent.find(matches) ?? null,
  };
}

/** Stop one download: pause keeps the `.part`, cancel deletes it. */
export function useStopDownload() {
  const qc = useQueryClient();
  return useMutation<void, Error, { id: string; mode: "pause" | "cancel" }>({
    mutationFn: ({ id, mode }) => api.stopDownload(id, mode),
    onError: fail("没能停下这个下载"),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.downloads });
      void qc.invalidateQueries({ queryKey: qk.plugins });
      void qc.invalidateQueries({ queryKey: qk.models });
    },
  });
}

/** Try a failed transfer again. The old row is replaced, not added to: the
 *  server keeps one failure per thing, and the freshest attempt wins. */
export function useRetryDownload() {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: (id) => api.retryDownload(id),
    onError: fail("没能重新开始这个下载"),
    onSettled: () => {
      // The panel keeps its own copy of "the last attempt failed"; a retry
      // answers it, and that copy has no way to know.
      useModelDetailStore.getState().clearFailures();
      void qc.invalidateQueries({ queryKey: qk.downloads });
      void qc.invalidateQueries({ queryKey: qk.plugins });
      void qc.invalidateQueries({ queryKey: qk.models });
    },
  });
}

/** Forget a finished row. Both stores have to be refreshed: the model page
 *  keeps its own copy of the last failure. */
export function useForgetDownload() {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: (id) => api.forgetDownload(id),
    onError: fail("没能删掉这条记录"),
    onSettled: () => {
      useModelDetailStore.getState().clearFailures();
      void qc.invalidateQueries({ queryKey: qk.downloads });
      void qc.invalidateQueries({ queryKey: qk.plugins });
      void qc.invalidateQueries({ queryKey: qk.models });
    },
  });
}

/** Clear every finished row at once. */
export function useClearDownloadHistory() {
  const qc = useQueryClient();
  return useMutation<{ cleared: number }, Error, void>({
    mutationFn: () => api.clearDownloadHistory(),
    onError: fail("没能清空下载记录"),
    onSettled: () => {
      useModelDetailStore.getState().clearFailures();
      void qc.invalidateQueries({ queryKey: qk.downloads });
      void qc.invalidateQueries({ queryKey: qk.plugins });
      void qc.invalidateQueries({ queryKey: qk.models });
    },
  });
}

/** 插件权重：下载时每秒轮询一次进度，停下来就不轮询。 */
export function usePlugins(): UseQueryResult<{ plugins: PluginStatus[] }> {
  return useQuery({
    queryKey: qk.plugins,
    queryFn: () => api.listPlugins(),
    refetchInterval: (query) =>
      (query.state.data?.plugins ?? []).some(
        (p) => p.state === "downloading" || p.state === "installing",
      )
        ? 1000
        : false,
  });
}

export function usePluginDownload() {
  const qc = useQueryClient();
  return useMutation<{ ok: boolean }, Error, { id: string; variant?: string | null }>({
    mutationFn: ({ id, variant }) => api.downloadPlugin(id, variant),
    onError: fail("Download failed to start"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.plugins }),
  });
}

/** Show the plugin's folder in the file manager. */
export function usePluginReveal() {
  return useMutation<void, Error, string>({
    mutationFn: (id) => api.revealPlugin(id),
    onError: fail("Could not open the folder"),
  });
}

export function usePluginAbort() {
  const qc = useQueryClient();
  return useMutation<void, Error, { id: string; removePartial: boolean }>({
    mutationFn: ({ id, removePartial }) => api.abortPluginDownload(id, removePartial),
    onError: fail("Could not stop the download"),
    onSettled: () => void qc.invalidateQueries({ queryKey: qk.plugins }),
  });
}

export function usePluginRemove() {
  const qc = useQueryClient();
  // `variant` narrows it to one precision; a plugin with a single build simply
  // passes nothing.
  return useMutation<void, Error, { id: string; variant?: string | null }>({
    mutationFn: ({ id, variant }) => api.removePlugin(id, variant ?? null),
    onError: fail("Could not delete the weights"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.plugins }),
  });
}

/** Install or update the audio.cpp runtime. The job stream carries the
 *  progress; the engine tab refetches the runtime status when it ends. */
export function useAudioCppEngineInstall() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, string | undefined>({
    mutationFn: (version) => api.installAudioCppEngine(version),
    onError: fail("Could not start the audio.cpp install"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.audiocppRuntime }),
  });
}

/**
 * The newest audio.cpp release and its assets, scored for this machine — the
 * link the user copies into their accelerator.
 *
 * `retry: 0` and a one-hour stale time: it needs api.github.com, which either
 * answers or doesn't; retrying a blocked host just makes the panel sit on
 * "loading" twice as long, and the answer is the same for the rest of the
 * session when it does work.
 */
export function useAudioCppRelease(): UseQueryResult<AudioCppRelease> {
  return useQuery({
    queryKey: qk.audiocppRelease,
    queryFn: () => api.getAudioCppRelease(),
    retry: 0,
    staleTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/** Install the runtime from links the user pasted (an accelerator in front of
 *  the GitHub release assets). Same job stream as a direct install. */
export function useAudioCppEngineInstallFromUrls() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, string[]>({
    mutationFn: (urls) => api.installAudioCppEngineFromUrls(urls),
    onError: fail("Could not start the install from those links"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.audiocppRuntime }),
  });
}

/**
 * The yue2.cpp engine and its newest release.
 *
 * Same shape as the audio.cpp update check: one GitHub call, `retry: 0`, and a
 * long stale time — a blocked api.github.com should answer "can't check"
 * quickly, not sit on loading for a minute.
 */
export function useYue2Engine(): UseQueryResult<Yue2EngineState> {
  return useQuery({
    queryKey: qk.yue2Engine,
    queryFn: () => api.getYue2Engine(),
    retry: 0,
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/** Install or update the yue2.cpp engine; the job stream carries the progress. */
export function useYue2EngineInstall() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, { version?: string; backend?: string } | undefined>({
    mutationFn: (body) => api.installYue2Engine(body),
    onError: fail("Could not start the yue2.cpp engine install"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.yue2Engine }),
  });
}

/** The acemusic.cpp engine and its newest release. */
export function useAcemusicEngine(): UseQueryResult<AcemusicEngineState> {
  return useQuery({
    queryKey: qk.acemusicEngine,
    queryFn: () => api.getAcemusicEngine(),
    retry: 0,
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/** Install or update one acemusic.cpp build; the job stream carries the progress. */
export function useAcemusicEngineInstall() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, { version?: string; backend?: string } | undefined>({
    mutationFn: (body) => api.installAcemusicEngine(body),
    onError: fail("Could not start the acemusic.cpp engine install"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.acemusicEngine });
      void qc.invalidateQueries({ queryKey: qk.models });
    },
  });
}

/** The Lora shelf. Short stale time: installing one changes what is on it, and
 *  the row that starts the install invalidates it anyway. */
export function useLora(): UseQueryResult<LoraState> {
  return useQuery({
    queryKey: qk.lora,
    queryFn: () => api.getLora(),
    staleTime: 30 * 1000,
  });
}

/** Download one catalogue adapter; the job stream carries the progress. */
export function useLoraInstall() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, string>({
    mutationFn: (id) => api.installLora(id),
    onError: fail("Could not start the LoRA download"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.lora }),
  });
}

export function useLoraRemove() {
  const qc = useQueryClient();
  return useMutation<void, Error, { family: "yue2" | "ace"; id: string }>({
    mutationFn: ({ family, id }) => api.removeLora(family, id),
    onError: fail("Could not remove that LoRA"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.lora });
      void qc.invalidateQueries({ queryKey: qk.settings });
    },
  });
}

/** Copy another folder's adapters into the shelf; the job stream carries the
 *  progress, and the shelf has to be re-read when it finishes. */
export function useLoraImport() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, { from?: string; family?: "yue2" | "ace" }>({
    mutationFn: ({ from, family }) => api.importStudioLoras(from, family),
    onError: fail("Could not start the import"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.lora }),
  });
}

/** Which known models a folder outside Audream looks like. Read-only: the
 *  dialog shows what came back and the settings save does the connecting. */
export function useProbeLocalModels() {
  return useMutation<LocalProbe, Error, string>({
    mutationFn: (dir) => api.probeLocalModels(dir),
  });
}

/** 重连 a connected folder: re-read it, and report why it is unusable when it
 *  is. Invalidates the model list so the row's 本地/连接有问题 badge follows. */
export function useReconnectLocalModel() {
  const qc = useQueryClient();
  return useMutation<{ ok: boolean; detail: string }, Error, string>({
    mutationFn: (id) => api.reconnectLocalModel(id),
    onError: fail("Could not re-check that folder"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.models }),
  });
}

/**
 * Whether the assistant can answer at all.
 *
 * Everything it does — a reply, a rewritten prompt, a plan for the timeline —
 * goes through the same endpoint, and with the mode off the server refuses
 * before it reads the question ("Prompt enhancement is off…"). So this is
 * the switch a chat surface asks before offering itself: a thread whose every
 * turn is the same error is worse than no thread.
 *
 * Optimistic while the status is still loading. Guessing "off" first would
 * take the panel off the screen and then put it back a moment later, and of
 * the two wrong guesses this is the one nobody sees.
 */
export function useAssistantEnabled(): boolean {
  const status = useLlmStatus();
  return status.data === undefined || status.data.mode !== "off";
}

/** No toast on error — the composer shows the failure inline (the message is
 *  almost always actionable: "off", "not downloaded yet", endpoint down). */
/**
 * What happened in this studio, and who caused it.
 *
 * Two queries rather than one: the conversation is found by story, then its
 * entries are fetched by id. Keeping them apart means appending an entry
 * invalidates the list without refetching the lookup, and a studio that has
 * never been talked to costs one request that returns null.
 */
export function useStoryConversation(storyId: string | null) {
  return useQuery({
    queryKey: qk.storyConversation(storyId ?? ""),
    queryFn: () => api.conversationForStory(storyId as string),
    enabled: Boolean(storyId),
  });
}

export function useHistoryEntries(conversationId: string | null) {
  return useQuery({
    queryKey: qk.historyEntries(conversationId ?? ""),
    queryFn: () => api.conversationEntries(conversationId as string),
    enabled: Boolean(conversationId),
  });
}

/**
 * Append to a studio's history, creating the conversation on first write.
 *
 * Lazy on purpose: a studio nobody has spoken in should not carry an empty
 * thread, and the first thing said is what names it. The caller does not have
 * to know whether one exists yet.
 */
export function useAppendHistory(storyId: string | null) {
  const qc = useQueryClient();
  return useMutation<HistoryEntry[], Error, NewHistoryEntry[]>({
    mutationFn: async (entries) => {
      if (!storyId) return [];
      let convo = await api.conversationForStory(storyId);
      if (!convo) convo = await api.createConversation(null, storyId);
      return api.appendHistory(convo.id, entries);
    },
    onSuccess: (_entries) => {
      void qc.invalidateQueries({ queryKey: qk.storyConversation(storyId ?? "") });
      void qc.invalidateQueries({ queryKey: qk.conversations });
      void qc.invalidateQueries({ queryKey: ["conversation"] });
    },
    // History is a record, not the work. A failed write must never surface as
    // a toast over the thing the person was actually doing.
    onError: () => {},
  });
}

export function useEnhance() {
  return useMutation<EnhanceResponse, Error, EnhanceRequest>({
    mutationFn: (req) => api.enhancePrompt(req),
  });
}

/** Writes a full lyric sheet — a different skill from `useEnhance` above, see
 *  `llm/enhance.ts`'s `buildLyricsMessages`. No toast, same reasoning as
 *  `useEnhance`: the failure is shown inline where the user is already looking. */
/** One assistant turn. No toast, same as `useEnhance`: the thread shows the
 *  failure where the reply would have been. */
export function useAssistantChat() {
  return useMutation<AssistantChatResponse, Error, AssistantChatRequest>({
    mutationFn: (req) => api.assistantChat(req),
  });
}

/** Fingerprint the arrangement, not the playhead — that ticks constantly. */
function openerStudioKey(studio: AssistantOpenersRequest["studio"]): string {
  if (!studio) return "";
  const tracks = studio.tracks
    .map((t) => `${t.track_index}:${t.name ?? ""}:${t.muted ? 1 : 0}:${t.soloed ? 1 : 0}`)
    .join("|");
  const labels = studio.clips.map((c) => c.label);
  return `${tracks}#${labels.length}:${labels.join("|")}`;
}

/** Empty-thread chips. No toast: the chat falls back to static openers. */
export function useAssistantOpeners(studio: AssistantOpenersRequest["studio"]) {
  return useQuery<AssistantOpenersResponse, Error>({
    queryKey: qk.assistantOpeners(openerStudioKey(studio)),
    queryFn: () => api.assistantOpeners({ studio: studio ?? null }),
    retry: 1,
    staleTime: 5 * 60 * 1000,
  });
}

export function useEnhanceLyrics() {
  return useMutation<EnhanceLyricsResponse, Error, EnhanceLyricsRequest>({
    mutationFn: (req) => api.enhanceLyrics(req),
  });
}

export function useLlmEngineInstall() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, void>({
    mutationFn: () => api.installLlmEngine(),
    onError: fail("Could not start the install"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.llmStatus });
      // The queue is what the panel reads its progress and pause button from.
      void qc.invalidateQueries({ queryKey: qk.downloads });
    },
  });
}

export function useLlmModelDownload() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, string>({
    mutationFn: (id) => api.downloadLlmModel(id),
    onError: fail("Download failed to start"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.llmStatus });
      void qc.invalidateQueries({ queryKey: qk.downloads });
    },
  });
}

/** Remove the managed llama-server. Weights stay on disk. */
export function useLlmEngineUninstall() {
  const qc = useQueryClient();
  return useMutation<void, Error, void>({
    mutationFn: () => api.uninstallLlmEngine(),
    onError: fail("卸载引擎失败"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.llmStatus });
      void qc.invalidateQueries({ queryKey: qk.downloads });
    },
  });
}

export function useLlmModelDelete() {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: (id) => api.deleteLlmModel(id),
    onError: fail("Could not delete the weights"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.llmStatus }),
  });
}

/* ---------------------------------------------------- sampled instruments */

/** The VSCO 2 CE instruments and which are installed. Download progress comes
 *  from `useJobStream`; the row invalidates this when its job finishes. */
export function useInstruments(): UseQueryResult<InstrumentInfo[]> {
  return useQuery({ queryKey: qk.instruments, queryFn: () => api.listInstruments() });
}

export function useInstrumentDownload() {
  return useMutation<JobRef, Error, string>({
    mutationFn: (id) => api.downloadInstrument(id),
    onError: fail("Download failed to start"),
  });
}

export function useInstrumentDelete() {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: (id) => api.deleteInstrument(id),
    onError: fail("Could not delete the samples"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.instruments }),
  });
}

/* ------------------------------------------------------------------ artwork */

export function useImageStatus(refetchInterval: number | false = false): UseQueryResult<ImageStatus> {
  return useQuery({ queryKey: qk.imageStatus, queryFn: () => api.getImageStatus(), refetchInterval });
}

/* ---------------------------------------------------- custom endpoints */

export function useEndpoints(): UseQueryResult<EndpointList> {
  return useQuery({ queryKey: qk.endpoints, queryFn: () => api.listEndpoints() });
}

/** Saving or deleting an endpoint changes the model list too — each endpoint
 *  is a model — so both are refetched. */
export function useSaveEndpoint() {
  const qc = useQueryClient();
  return useMutation<AudioEndpoint, Error, { id: string; input: AudioEndpointInput }>({
    mutationFn: ({ id, input }) => api.saveEndpoint(id, input),
    onError: fail("Could not save the endpoint"),
    onSuccess: (saved) => {
      toast.success(`Saved ${saved.name}`);
      void qc.invalidateQueries({ queryKey: qk.endpoints });
      void qc.invalidateQueries({ queryKey: qk.models });
    },
  });
}

export function useDeleteEndpoint() {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: (id) => api.deleteEndpoint(id),
    onError: fail("Could not delete the endpoint"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.endpoints });
      void qc.invalidateQueries({ queryKey: qk.models });
    },
  });
}

/** No toast on error: the form shows the failure inline, next to the button
 *  that caused it, since reading it is the point of testing. */
export function useTestEndpoint() {
  return useMutation<
    EndpointTestResult,
    Error,
    AudioEndpointInput & { id?: string | null; prompt?: string | null }
  >({
    mutationFn: (input) => api.testEndpoint(input),
  });
}

export function useImageEngineInstall() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, void>({
    mutationFn: () => api.installImageEngine(),
    onError: fail("Could not start the install"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.imageStatus });
      // The queue is what the panel reads its progress and pause button from.
      void qc.invalidateQueries({ queryKey: qk.downloads });
    },
  });
}

export function useImageModelDownload() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, string>({
    mutationFn: (id) => api.downloadImageModel(id),
    onError: fail("Download failed to start"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.imageStatus });
      void qc.invalidateQueries({ queryKey: qk.downloads });
    },
  });
}

export function useImageModelDelete() {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: (id) => api.deleteImageModel(id),
    onError: fail("Could not delete the weights"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.imageStatus }),
  });
}

/** Remove the managed sd-server. Checkpoints stay on disk. */
export function useImageEngineUninstall() {
  const qc = useQueryClient();
  return useMutation<void, Error, void>({
    mutationFn: () => api.uninstallImageEngine(),
    onError: fail("卸载引擎失败"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.imageStatus });
      void qc.invalidateQueries({ queryKey: qk.downloads });
    },
  });
}

/**
 * Draw or clear a sound's cover art.
 *
 * Every sound list is invalidated on success rather than the one row patched:
 * a sound appears in the library, its detail page and any stem group, and a
 * cover that updated in one of those but not the others would look like a bug.
 */
export function useSoundArtwork() {
  const qc = useQueryClient();
  return useMutation<Sound, Error, string>({
    mutationFn: (id) => api.generateSoundArtwork(id),
    onError: fail("Could not draw the cover"),
    onSuccess: (sound) => {
      qc.setQueryData(qk.sound(sound.id), sound);
      void qc.invalidateQueries({ queryKey: ["sounds"] });
    },
  });
}

export function useVoiceArtwork() {
  const qc = useQueryClient();
  return useMutation<Voice, Error, string>({
    mutationFn: (id) => api.generateVoiceArtwork(id),
    onError: fail("Could not draw the avatar"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.voices }),
  });
}

export function useSounds(query: SoundQuery, enabled = true): UseQueryResult<SoundsPage> {
  return useQuery({
    queryKey: qk.sounds(query),
    queryFn: () => api.listSounds(query),
    enabled,
  });
}

export function useSound(id: string | null): UseQueryResult<Sound> {
  return useQuery({
    queryKey: qk.sound(id ?? ""),
    queryFn: () => api.getSound(id as string),
    enabled: Boolean(id),
  });
}

/**
 * The take's waveform at drawing resolution.
 *
 * A picture never changes once the audio exists, so it is cached for as long as
 * the tab lives and never refetched on focus: the server keeps the expensive
 * half (decoding the file) and this keeps the answer. `retry: false` because a
 * failure here is not worth a second request — the caller draws the row's own
 * peaks instead.
 */
export function useSoundWaveform(id: string | null): UseQueryResult<SoundWaveform> {
  return useQuery({
    queryKey: qk.soundWaveform(id ?? ""),
    queryFn: () => api.getSoundWaveform(id as string),
    enabled: Boolean(id),
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: false,
  });
}

/** Tag counts for a scope — pass the filters the list under the menu is using
 *  (a shelf, a project, the favourites) and the counts match what selecting a
 *  tag would show. No argument counts the whole library. */
export function useTags(scope?: SoundQuery): UseQueryResult<TagCount[]> {
  return useQuery({ queryKey: qk.tags(scope), queryFn: () => api.listTags(scope) });
}

/** What this server allows. Fixed for the server's lifetime, so fetched once.
 *  The shell waits for it (see App.tsx), so `useCan()` below never guesses. */
export function useCapabilities(): UseQueryResult<Capabilities> {
  return useQuery({
    queryKey: qk.capabilities,
    queryFn: () => api.getCapabilities(),
    staleTime: Infinity,
    // No automatic retry: the request already carries its own ten-second
    // ceiling (api.ts `probeSignal`), so one retry doubles the time the window
    // sits on the boot card. The card has a "Try again" button for the case
    // retrying actually helps — the server came up a moment late.
    retry: 0,
  });
}

/**
 * The capabilities, for gating UI: `const can = useCan(); can.reveal && …`.
 *
 * Fails closed: until the server has answered, and if it never does, nothing
 * that touches the host is offered. (An older server without the route
 * answers 404, which `getCapabilities` turns into the desktop defaults.)
 */
export function useCan(): Capabilities {
  return useCapabilities().data ?? NO_CAPABILITIES;
}

export function useSettings(): UseQueryResult<Settings> {
  return useQuery({ queryKey: qk.settings, queryFn: () => api.getSettings() });
}

/**
 * One folder's subfolders, for the "Browse…" pickers in Settings.
 *
 * `path` of null means "wherever the server calls home". Kept fresh for only a
 * moment — a folder listing is the sort of thing that changes underneath you,
 * and the picker is open for seconds at a time.
 */
export function useBrowseDirectories(
  path: string | null,
  enabled: boolean,
): UseQueryResult<DirectoryListing> {
  return useQuery({
    queryKey: qk.fsDirs(path),
    queryFn: () => api.browseDirectories(path),
    enabled,
    staleTime: 5_000,
  });
}

/** Connection details, connected agents and totals — the Agents page's main
 *  fetch. Polled: this is "who's active right now", not a one-shot read. */
export function useMcpStatus(): UseQueryResult<McpStatus> {
  return useQuery({
    queryKey: qk.mcpStatus,
    queryFn: () => api.getMcpStatus(),
    refetchInterval: 4000,
  });
}

export function useMcpCalls(query: McpCallQuery = {}) {
  return useQuery({
    queryKey: qk.mcpCalls(query),
    queryFn: () => api.listMcpCalls(query),
    refetchInterval: 3000,
  });
}

export function useInstallSkills() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: SkillInstallRequest) => api.installSkills(req),
    onError: fail("Could not install skills"),
    onSuccess: (result) => {
      toast.success(`Installed ${result.installed.length} skill(s)`, {
        description: result.dest,
      });
      void qc.invalidateQueries({ queryKey: qk.mcpStatus });
    },
  });
}

/** Nothing fails silently — every mutation surfaces its error as a toast. */
function fail(action: string) {
  return (err: unknown) => toast.error(action, { description: errorMessage(err) });
}

export function useGenerate() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, GenerateRequest>({
    // Stamped here, once, rather than at every call site — the app is the
    // one caller that always knows what it is.
    mutationFn: (req) => api.generate({ origin: { source: "app" }, ...req }),
    onError: fail("Generation failed to start"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.health });
      // Wakes the queue indicator. `useJobs` only polls while it can see
      // something in flight, so without this the first submission after an
      // idle spell never shows up in it at all.
      void qc.invalidateQueries({ queryKey: qk.jobs });
      // A first generation creates a session server-side; Recent should show
      // it as soon as the job is queued, not once the audio lands minutes later.
      void qc.invalidateQueries({ queryKey: qk.sessions });
    },
  });
}

/**
 * The job list, for the queue indicator.
 *
 * Polled rather than streamed: the per-job SSE in `useJobStream` follows one
 * job someone is watching, and the queue needs to know when a job it has never
 * seen appears — including ones queued from another surface, another window or
 * an MCP agent. Two seconds while anything is in flight, off entirely when the
 * queue is empty, so an idle app makes no requests for this at all.
 */
export function useJobs(limit = 50): UseQueryResult<Job[]> {
  return useQuery({
    queryKey: qk.jobs,
    queryFn: () => api.listJobs(limit),
    refetchInterval: (query) =>
      query.state.data?.some((j) => j.status === "queued" || j.status === "running")
        ? 2000
        : false,
  });
}

export function useCancelJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.cancelJob(id),
    onError: fail("Could not cancel the job"),
    // The queue list is polled, so without this a removed item sits there for
    // up to two seconds looking like the click missed.
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.jobs }),
  });
}

export function useModelAction() {
  const qc = useQueryClient();
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: qk.models });
    void qc.invalidateQueries({ queryKey: qk.health });
  };

  const download = useMutation({
    mutationFn: ({ id, variant }: { id: string; variant?: string }) =>
      api.downloadModel(id, variant),
    onError: fail("Download failed to start"),
    onSuccess: invalidate,
  });
  const abort = useMutation({
    mutationFn: ({ id, removePartial }: { id: string; removePartial: boolean }) =>
      api.abortModelDownload(id, removePartial),
    onError: fail("Could not stop the download"),
    onSuccess: (_data, { id, removePartial }) => {
      // The row derives "downloading" from the list's status, which the server
      // clears only on the next fetch — and that fetch can race the job's final
      // event. Clear both here so pause/cancel lands immediately instead of
      // leaving the row spinning until a reload.
      useModelDetailStore.getState().setJob(id, null);
      qc.setQueryData<Model[]>(qk.models, (prev) =>
        prev?.map((m) => {
          if (m.id !== id) return m;
          const onDisk = m.variants?.some((v) => v.on_disk) ?? false;
          return {
            ...m,
            status: removePartial
              ? onDisk
                ? "installed"
                : "not_installed"
              : onDisk
                ? "installed"
                : "incomplete",
            active_job_id: null,
            download_failure: removePartial ? null : m.download_failure,
          };
        }),
      );
      // The job ending refetches the list; this also picks up the file size and
      // the "incomplete" status a pause leaves behind.
      invalidate();
    },
  });
  const load = useMutation({
    mutationFn: (id: string) => api.loadModel(id),
    onError: fail("Could not load the model"),
    onSuccess: (model) => {
      toast.success(`${model.name} loaded`);
      invalidate();
    },
  });
  const unload = useMutation({
    mutationFn: (id: string) => api.unloadModel(id),
    onError: fail("Could not unload the model"),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: ({ id, variant }: { id: string; variant?: string }) =>
      api.deleteModelWeights(id, variant),
    onError: fail("Could not delete the weights"),
    onSuccess: (_data, { variant }) => {
      // Deleting one of several versions is announced once by the panel; a
      // whole-model delete keeps the plain toast.
      if (!variant) toast.success("Weights deleted");
      void qc.invalidateQueries({ queryKey: qk.settings });
      invalidate();
    },
  });

  const dismissFailure = useMutation({
    mutationFn: (id: string) => api.clearModelDownloadFailure(id),
    onSuccess: invalidate,
  });

  return { download, abort, load, unload, remove, dismissFailure };
}

export function useUpdateSound() {
  const qc = useQueryClient();
  return useMutation<Sound, Error, { id: string; patch: SoundPatch }>({
    mutationFn: ({ id, patch }) => api.updateSound(id, patch),
    onError: fail("Could not save the sound"),
    onSuccess: (sound, { patch }) => {
      void qc.invalidateQueries({ queryKey: ["sounds"] });
      void qc.invalidateQueries({ queryKey: qk.sound(sound.id) });
      void qc.invalidateQueries({ queryKey: ["tags"] });
      // Moving a sound in/out of a project changes project sound_counts too.
      if ("project_id" in patch) void qc.invalidateQueries({ queryKey: qk.projects });
      // A finished turn holds its own copy of the row it produced; without
      // this, renaming or favouriting a result made the library row update
      // while the card in the thread kept showing the old name/star.
      useSessionStore.getState().replaceSound(sound);
    },
  });
}

/** Applies one non-destructive edit and returns the newly created derived
 *  sound — the source sound is never modified. */
export function useEditSound() {
  const qc = useQueryClient();
  return useMutation<Sound, Error, { id: string; req: SoundEditRequest }>({
    mutationFn: ({ id, req }) => api.editSound(id, req),
    onError: fail("Could not apply the edit"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sounds"] });
    },
  });
}

/** 音频处理: render the ticked ops into a preview (nothing is kept yet). */
export function useProcessSound() {
  return useMutation<SoundProcessPreview, Error, { id: string; ops: SoundEditRequest[] }>({
    mutationFn: ({ id, ops }) => api.processSound(id, ops),
    onError: fail("Could not process this take"),
  });
}

/** Keep the preview as a new take. Same invalidation as an edit: the library
 *  and every list showing this take's family have changed. */
export function useSaveProcessedSound() {
  const qc = useQueryClient();
  return useMutation<Sound, Error, { id: string; token: string }>({
    mutationFn: ({ id, token }) => api.saveProcessedSound(id, token),
    onError: fail("Could not keep the processed take"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sounds"] });
    },
  });
}

/**
 * Split a sound into stems. Async, unlike editSound — separation runs the
 * same audio.cpp subprocess path as generation, so it returns a job to poll
 * or subscribe to rather than the stems directly. The caller is responsible
 * for tracking the returned job and invalidating `["sounds"]` once it's done.
 */

/** Drop one section score of a take; the detail read carries the rest. */
export function useDeleteSoundScore() {
  const qc = useQueryClient();
  return useMutation<void, Error, { id: string; scoreId: string }>({
    mutationFn: ({ id, scoreId }) => api.deleteSoundScore(id, scoreId),
    onError: fail("Could not delete the score"),
    onSuccess: (_data, { id }) => {
      void qc.invalidateQueries({ queryKey: qk.sound(id) });
      void qc.invalidateQueries({ queryKey: ["sounds"] });
    },
  });
}
/* ------------------------------------------------------------------ voices */

export function useVoices(): UseQueryResult<Voice[]> {
  return useQuery({ queryKey: qk.voices, queryFn: () => api.listVoices() });
}

export function useCreateVoice() {
  const qc = useQueryClient();
  return useMutation<Voice, Error, VoiceCreate>({
    mutationFn: (req) => api.createVoice(req),
    onError: fail("Could not save the voice"),
    onSuccess: (voice) => {
      toast.success(`Saved “${voice.name}”`);
      void qc.invalidateQueries({ queryKey: qk.voices });
    },
  });
}

/**
 * Design a voice from words.
 *
 * A preview, not a saved voice: the server renders the sample and parks it in
 * the cache, so nothing in the library changes and there is nothing to
 * invalidate here. Saving is `useSaveDesignedVoice`.
 */
export function useDesignVoice() {
  return useMutation<VoiceDesignPreview, Error, VoiceDesignRequest>({
    mutationFn: (req) => api.designVoice(req),
    onError: fail("Could not design the voice"),
  });
}

/** Keep a design: its preview becomes a clone voice with the sample as the
 *  reference clip. */
export function useSaveDesignedVoice() {
  const qc = useQueryClient();
  return useMutation<
    Voice,
    Error,
    { preview_id: string; name: string; notes?: string | null }
  >({
    mutationFn: (req) => api.saveDesignedVoice(req),
    onError: fail("Could not save the voice"),
    onSuccess: (voice) => {
      toast.success(`Saved “${voice.name}”`);
      void qc.invalidateQueries({ queryKey: qk.voices });
    },
  });
}

/** Copy a model's preset voices into the library in one press — the "some
 *  default voices" a fresh library otherwise cannot have, since a model's
 *  `--voice-id` list is only visible inside the New voice dialog. */
export function useImportBuiltinVoices() {
  const qc = useQueryClient();
  return useMutation<{ created: Voice[]; skipped: number }, Error, string>({
    mutationFn: (modelId) => api.importBuiltinVoices(modelId),
    onError: fail("Could not import the model's voices"),
    onSuccess: ({ created }) => {
      toast.success(
        created.length
          ? `Imported ${created.length} voice${created.length === 1 ? "" : "s"}`
          : "Those voices were already in the library",
      );
      void qc.invalidateQueries({ queryKey: qk.voices });
    },
  });
}

export function useUploadVoice() {
  const qc = useQueryClient();
  return useMutation<
    Voice,
    Error,
    {
      name: string;
      file: Blob;
      notes?: string | null;
      modelId?: string | null;
      tidy?: boolean;
      referenceText?: string | null;
      purpose?: "speech" | "singing";
    }
  >({
    mutationFn: ({ name, file, notes, modelId, tidy, referenceText, purpose }) =>
      api.uploadVoice(name, file, notes, modelId, tidy, referenceText, purpose),
    onError: fail("Could not upload the reference clip"),
    onSuccess: (voice) => {
      toast.success(`Saved “${voice.name}”`);
      void qc.invalidateQueries({ queryKey: qk.voices });
    },
  });
}

export function useUpdateVoice() {
  const qc = useQueryClient();
  return useMutation<Voice, Error, { id: string; patch: VoicePatch }>({
    mutationFn: ({ id, patch }) => api.updateVoice(id, patch),
    onError: fail("Could not update the voice"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.voices });
    },
  });
}

export function useDeleteVoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteVoice(id),
    onError: fail("Could not delete the voice"),
    onSuccess: () => {
      toast.success("Voice deleted");
      void qc.invalidateQueries({ queryKey: qk.voices });
    },
  });
}

export function useAddVoiceSample() {
  const qc = useQueryClient();
  return useMutation<
    Voice,
    Error,
    {
      voiceId: string;
      source: { file: Blob } | { sourceSoundId: string };
      tidy?: boolean;
      referenceText?: string | null;
    }
  >({
    mutationFn: ({ voiceId, source, tidy, referenceText }) =>
      api.addVoiceSample(voiceId, source, tidy, referenceText),
    onError: fail("Could not add the clip"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.voices }),
  });
}

export function useDeleteVoiceSample() {
  const qc = useQueryClient();
  return useMutation<Voice, Error, { voiceId: string; sampleId: string }>({
    mutationFn: ({ voiceId, sampleId }) => api.deleteVoiceSample(voiceId, sampleId),
    onError: fail("Could not remove the clip"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.voices }),
  });
}

/** Fetches the export and hands it to the browser as a file download — the
 *  same anchor trick `downloadSound` uses, since the JSON has to come through
 *  `request` (and the mock) rather than a bare link. */
export function useExportVoice() {
  return useMutation<void, Error, Voice>({
    mutationFn: async (voice) => {
      const file = await api.exportVoice(voice.id);
      const blob = new Blob([JSON.stringify(file)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      try {
        const a = document.createElement("a");
        a.href = url;
        a.download = `${voice.name.replace(/[\\/:*?"<>|]+/g, "").trim() || "voice"}.audream-voice.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    onError: fail("Could not export the voice"),
  });
}

export function useImportVoice() {
  const qc = useQueryClient();
  return useMutation<Voice, Error, File>({
    mutationFn: async (file) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        throw new Error("That file isn't an Audream voice file.");
      }
      return api.importVoice(parsed);
    },
    onError: fail("Could not import the voice"),
    onSuccess: (voice) => {
      toast.success(`Imported “${voice.name}”`);
      void qc.invalidateQueries({ queryKey: qk.voices });
    },
  });
}

export function useSpeak() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, SpeakRequest>({
    mutationFn: (req) => api.speak({ origin: { source: "app" }, ...req }),
    onError: fail("Could not start the read"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.health });
      void qc.invalidateQueries({ queryKey: qk.jobs });
      void qc.invalidateQueries({ queryKey: qk.sessions });
    },
  });
}

export function useConvertVoice() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, ConvertRequest>({
    mutationFn: (req) => api.convert({ origin: { source: "app" }, ...req }),
    onError: fail("Could not start the conversion"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.health });
      void qc.invalidateQueries({ queryKey: qk.jobs });
    },
  });
}

/** 合轨：叠成一条新声音，成功后刷新作品库。 */
export function useMergeSounds() {
  const qc = useQueryClient();
  return useMutation<Sound, Error, { ids: string[]; name: string | null; projectId?: string | null }>({
    mutationFn: ({ ids, name, projectId }) => api.mergeSounds(ids, name, projectId),
    onError: fail("Could not merge the sounds"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sounds"] });
      toast.success("Merged");
    },
  });
}

export function useSeparateSound() {
  const qc = useQueryClient();
  return useMutation<
    JobRef,
    Error,
    { modelId: string; sourceSoundId: string; stems?: StemSelection | null }
  >({
    mutationFn: ({ modelId, sourceSoundId, stems }) =>
      api.separateSound(modelId, sourceSoundId, stems ?? null),
    onError: fail("Could not start stem separation"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.jobs }),
  });
}

export function useRepaintSound() {
  const qc = useQueryClient();
  return useMutation<JobRef, Error, RepaintRequest>({
    mutationFn: (req) => api.repaintSound({ origin: { source: "app" }, ...req }),
    onError: fail("Could not start the repaint"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.health });
    },
  });
}

export function useRevealSound() {
  return useMutation({
    mutationFn: (id: string) => api.revealSound(id),
    onError: fail("Could not open the file manager"),
  });
}

export function useSessions(limit = 50): UseQueryResult<Session[]> {
  return useQuery({ queryKey: qk.sessions, queryFn: () => api.listSessions(limit) });
}

export function useSetSessionProject() {
  const qc = useQueryClient();
  return useMutation<Session, Error, { id: string; projectId: string | null }>({
    mutationFn: ({ id, projectId }) => api.setSessionProject(id, projectId),
    onError: fail("Could not update the session's project"),
    onSuccess: (session) => {
      void qc.invalidateQueries({ queryKey: qk.sessions });
      void qc.invalidateQueries({ queryKey: qk.session(session.id) });
      void qc.invalidateQueries({ queryKey: qk.projects });
      // Every sound still inheriting from this session just changed project.
      void qc.invalidateQueries({ queryKey: ["sounds"] });
    },
  });
}

export function useDeleteSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteSession(id),
    onError: fail("Could not delete the session"),
    onSuccess: () => {
      toast.success("Session deleted");
      // Its sounds went with it, so every sound-shaped view is stale too.
      void qc.invalidateQueries({ queryKey: qk.sessions });
      void qc.invalidateQueries({ queryKey: ["sounds"] });
      void qc.invalidateQueries({ queryKey: ["tags"] });
    },
  });
}

/* ----------------------------------------------------------------- stories */

export function useStories(limit = 50): UseQueryResult<Story[]> {
  return useQuery({ queryKey: qk.stories, queryFn: () => api.listStories(limit) });
}

export function useStory(id: string | null): UseQueryResult<Story> {
  return useQuery({
    queryKey: qk.story(id ?? ""),
    queryFn: () => api.getStory(id as string),
    enabled: Boolean(id),
  });
}

export function useCreateStory() {
  const qc = useQueryClient();
  return useMutation<
    Story,
    Error,
    { title?: string | null; projectId?: string | null; builder?: StoryBuilder } | void
  >({
    mutationFn: (args) =>
      api.createStory(args?.title ?? null, args?.projectId ?? null, args?.builder ?? "script"),
    onError: fail("Could not create the story"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.stories }),
  });
}

export function useRenameStory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => api.renameStory(id, title),
    onError: fail("Could not rename the story"),
    onSuccess: (story) => {
      void qc.invalidateQueries({ queryKey: qk.stories });
      void qc.invalidateQueries({ queryKey: qk.story(story.id) });
    },
  });
}

/**
 * The story's default delivery.
 *
 * Optimistic on the story cache rather than waiting for the round trip: these
 * are sliders, and a slider that snaps back for 80ms on every drag reads as
 * broken. The invalidate that follows is what makes a rejected write visible.
 */
export function useSetStoryOptions() {
  const qc = useQueryClient();
  return useMutation<
    Story,
    Error,
    { id: string; options: Record<string, string> },
    { before?: Record<string, string> }
  >({
    mutationFn: ({ id, options }) => api.setStoryOptions(id, options),
    onMutate: async ({ id, options }) => {
      await qc.cancelQueries({ queryKey: qk.story(id), exact: true });
      const before = qc.getQueryData<Story>(qk.story(id))?.request_options;
      qc.setQueryData<Story>(qk.story(id), (prev) =>
        prev ? { ...prev, request_options: options } : prev,
      );
      return { before };
    },
    onError: (err, { id }, context) => {
      // A rejected write has to stop showing; the old value goes back.
      if (context?.before) {
        const before = context.before;
        qc.setQueryData<Story>(qk.story(id), (prev) =>
          prev ? { ...prev, request_options: before } : prev,
        );
      }
      fail("Could not save the delivery")(err);
    },
    onSettled: (_story, _err, { id }) => {
      void qc.invalidateQueries({ queryKey: qk.story(id), exact: true });
    },
  });
}

export function useDeleteStory() {
  const qc = useQueryClient();
  return useMutation<void, Error, { id: string; deleteSounds?: boolean }>({
    mutationFn: ({ id, deleteSounds }) => api.deleteStory(id, deleteSounds),
    onError: fail("Could not delete the story"),
    onSuccess: (_data, { id, deleteSounds }) => {
      toast.success("Story deleted");
      forgetStoryDevices(id);
      void qc.invalidateQueries({ queryKey: qk.stories });
      // Only the library-shaped views need refreshing when the audio went too.
      if (deleteSounds) {
        void qc.invalidateQueries({ queryKey: ["sounds"] });
        void qc.invalidateQueries({ queryKey: ["tags"] });
      }
    },
  });
}

/* ---------------------------------------------------------------- segments */

export function useSegments(storyId: string | null): UseQueryResult<StorySegment[]> {
  return useQuery({
    queryKey: qk.segments(storyId ?? ""),
    queryFn: () => api.listSegments(storyId as string),
    enabled: Boolean(storyId),
  });
}

export function useCreateSegment(storyId: string) {
  const qc = useQueryClient();
  return useMutation<StorySegment, Error, SegmentCreate | void>({
    mutationKey: qk.storyEdits(storyId),
    mutationFn: (req) => api.createSegment(storyId, req ?? {}),
    onError: fail("Could not add the line"),
    onSettled: () => settleStory(qc, storyId, [qk.stories]),
  });
}

/**
 * Edit a line, script side or timeline side.
 *
 * Optimistic because this is what dragging a clip commits: waiting for a round
 * trip before the clip moves would make the timeline feel like it is fighting
 * the pointer. The cache is patched in place and only reconciled on error.
 */
export function useUpdateSegment(storyId: string) {
  const qc = useQueryClient();
  const key = qk.segments(storyId);
  return useMutation<
    StorySegment,
    Error,
    { id: string; patch: SegmentPatch },
    { before?: Partial<StorySegment> }
  >({
    mutationKey: qk.storyEdits(storyId),
    mutationFn: ({ id, patch }) => api.updateSegment(storyId, id, patch),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: key });
      // Only the fields this edit touched, on only this clip: restoring a
      // whole-list snapshot on failure would also undo every other edit that
      // started after it.
      const current = qc.getQueryData<StorySegment[]>(key)?.find((s) => s.id === id);
      const before = current
        ? (Object.fromEntries(
            Object.keys(patch).map((field) => [field, current[field as keyof StorySegment]]),
          ) as Partial<StorySegment>)
        : undefined;
      // A move re-reads the script, as the server is about to: the line
      // follows its clip in this frame rather than on the refetch.
      const moves =
        current !== undefined &&
        ((patch.start_s !== undefined && patch.start_s !== current.start_s) ||
          (patch.track_index !== undefined && patch.track_index !== current.track_index));
      qc.setQueryData<StorySegment[]>(key, (old) => {
        const next = old?.map((s) => (s.id === id ? { ...s, ...patch } : s));
        return next && moves ? followPlacement(next, id) : next;
      });
      return { before };
    },
    onError: (err, { id }, context) => {
      if (context?.before) {
        const before = context.before;
        qc.setQueryData<StorySegment[]>(key, (old) =>
          old?.map((s) => (s.id === id ? { ...s, ...before } : s)),
        );
      }
      fail("Could not update the line")(err);
    },
    onSettled: () => settleStory(qc, storyId),
  });
}

export function useDeleteSegment(storyId: string) {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationKey: qk.storyEdits(storyId),
    mutationFn: (segmentId) => api.deleteSegment(storyId, segmentId),
    onError: fail("Could not delete the line"),
    onSettled: () => settleStory(qc, storyId, [qk.stories]),
  });
}

/** Speak one line. Returns a job — the caller watches it with `useJobStream`
 *  and refreshes the segment list when it lands, same as the composer does. */
export function useGenerateSegment(storyId: string) {
  return useMutation<JobRef, Error, { id: string; req: SegmentGenerate }>({
    mutationFn: ({ id, req }) => api.generateSegment(storyId, id, req),
    onError: fail("Could not start the read"),
  });
}

export function useSplitSegment(storyId: string) {
  const qc = useQueryClient();
  return useMutation<StorySegment[], Error, { id: string; atS: number }>({
    mutationKey: qk.storyEdits(storyId),
    mutationFn: ({ id, atS }) => api.splitSegment(storyId, id, atS),
    onError: fail("Could not split the clip"),
    // A split adds a line, so the story's own count moved too.
    onSettled: () => settleStory(qc, storyId, [qk.stories, ["sounds"]]),
  });
}

/** Open a library sound in the studio, optionally splitting it into stems
 *  first. The job's result carries the new story's id. */
export function useStoryFromSound() {
  const qc = useQueryClient();
  return useMutation<
    JobRef,
    Error,
    { soundId: string; separate?: boolean; stems?: StemSelection | null; model?: string | null }
  >({
    mutationFn: ({ soundId, separate, stems, model }) =>
      api.storyFromSound(soundId, separate, stems ?? null, model ?? null),
    onError: fail("Could not open this in the studio"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.stories }),
  });
}

export function useTracks(storyId: string | null): UseQueryResult<StoryTrack[]> {
  return useQuery({
    queryKey: qk.tracks(storyId ?? ""),
    queryFn: () => api.listTracks(storyId as string),
    enabled: Boolean(storyId),
  });
}

/** Optimistic, like the segment edits: a mute button that waits for a round
 *  trip before it looks pressed reads as a broken button. */
export function useUpdateTrack(storyId: string) {
  const qc = useQueryClient();
  const key = qk.tracks(storyId);
  return useMutation<
    StoryTrack,
    Error,
    { trackIndex: number; patch: TrackPatch },
    { prev?: StoryTrack[] }
  >({
    mutationKey: qk.storyEdits(storyId),
    mutationFn: ({ trackIndex, patch }) => api.updateTrack(storyId, trackIndex, patch),
    onMutate: async ({ trackIndex, patch }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<StoryTrack[]>(key);
      qc.setQueryData<StoryTrack[]>(key, (old) => {
        const rows = old ?? [];
        const found = rows.find((t) => t.track_index === trackIndex);
        if (found) return rows.map((t) => (t.track_index === trackIndex ? { ...t, ...patch } : t));
        // A track with no row yet is at defaults — the optimistic row has to
        // stand in for one that does not exist server-side either.
        return [
          ...rows,
          {
            story_id: storyId, track_index: trackIndex,
            name: null, muted: false, soloed: false, gain_db: 0, devices: [],
            ...patch,
          },
        ];
      });
      return { prev };
    },
    onError: (err, _vars, context) => {
      if (context?.prev) qc.setQueryData(key, context.prev);
      fail("Could not update the track")(err);
    },
    onSettled: () => settleStory(qc, storyId),
  });
}

/** Removing a lane takes its clips, so both queries go stale. */
export function useDeleteTrack(storyId: string) {
  const qc = useQueryClient();
  return useMutation<{ removed_clips: number }, Error, number>({
    mutationKey: qk.storyEdits(storyId),
    mutationFn: (trackIndex) => api.deleteTrack(storyId, trackIndex),
    onError: fail("Could not remove the track"),
    onSuccess: ({ removed_clips }) => {
      if (removed_clips > 0) {
        toast.success(
          `Track removed with ${removed_clips} clip${removed_clips === 1 ? "" : "s"}`,
        );
      }
    },
    onSettled: () => settleStory(qc, storyId, [qk.stories]),
  });
}

export function useExportStory(storyId: string) {
  return useMutation<JobRef, Error, void>({
    mutationFn: () => api.exportStory(storyId),
    onError: fail("Could not start the export"),
  });
}

/**
 * Retrim or move the reference video's band.
 *
 * The server clamps whatever a drag asks for and answers with the story, so
 * the cache takes its answer rather than the requested numbers — a band drawn
 * from what was asked for would sit past the end of the file until the next
 * refetch.
 */
export function useUpdateStoryVideo(storyId: string) {
  const qc = useQueryClient();
  return useMutation<Story, Error, StoryVideoPatch>({
    mutationKey: qk.storyEdits(storyId),
    mutationFn: (patch) => api.updateStoryVideo(storyId, patch),
    onError: fail("Could not trim the video"),
    onSuccess: (story) => qc.setQueryData(qk.story(storyId), story),
    onSettled: () => settleStory(qc, storyId),
  });
}

export function useDeleteStoryVideo(storyId: string) {
  const qc = useQueryClient();
  return useMutation<void, Error, void>({
    mutationKey: qk.storyEdits(storyId),
    mutationFn: () => api.deleteStoryVideo(storyId),
    onError: fail("Could not remove the video"),
    onSuccess: () => toast.success("Video removed"),
    onSettled: () => settleStory(qc, storyId),
  });
}

/** Lay the story's mixdown onto the reference video. A job — the film is
 *  fetched from `api.storyFilmUrl` when it finishes. */
export function useExportStoryVideo(storyId: string) {
  return useMutation<JobRef, Error, void>({
    mutationFn: () => api.exportStoryVideo(storyId),
    onError: fail("Could not start the film export"),
  });
}

export function useDeleteSound() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteSound(id),
    onError: fail("Could not delete the sound"),
    onSuccess: (_result, id) => {
      toast.success("Sound deleted");
      void qc.invalidateQueries({ queryKey: ["sounds"] });
      void qc.invalidateQueries({ queryKey: ["tags"] });
      // The thread's finished card points at a row that no longer exists;
      // drop it rather than leaving a card that 404s when played.
      useSessionStore.getState().dropSound(id);
    },
  });
}

export function useProjects(): UseQueryResult<Project[]> {
  return useQuery({ queryKey: qk.projects, queryFn: () => api.listProjects() });
}

export function useCreateProject() {
  const qc = useQueryClient();
  return useMutation<Project, Error, string>({
    mutationFn: (name) => api.createProject(name),
    onError: fail("Could not create the project"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.projects });
    },
  });
}

/** Rename a project and/or replace its note. Both screens that name a project
 *  (this list and every sound row filed in it) read the same cache entry. */
export function useUpdateProject() {
  const qc = useQueryClient();
  return useMutation<Project, Error, { id: string; name?: string; notes?: string | null }>({
    mutationFn: ({ id, name, notes }) => api.updateProject(id, { name, notes }),
    onError: fail("Could not save the project"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.projects });
      void qc.invalidateQueries({ queryKey: ["sounds"] });
    },
  });
}

export function useDeleteProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteProject(id),
    onError: fail("Could not delete the project"),
    onSuccess: () => {
      toast.success("Project deleted");
      // Its sounds are only unfiled, not gone — but any view scoped to this
      // project (or showing project membership) is stale either way.
      void qc.invalidateQueries({ queryKey: qk.projects });
      void qc.invalidateQueries({ queryKey: ["sounds"] });
    },
  });
}

/* --------------------------------------------------------------- profiles */

export function useProfiles(): UseQueryResult<ProfileList> {
  return useQuery({ queryKey: qk.profiles, queryFn: () => api.listProfiles() });
}

export function useCreateProfile() {
  const qc = useQueryClient();
  return useMutation<Profile, Error, string>({
    mutationFn: (name) => api.createProfile(name),
    onError: fail("Could not create the profile"),
    onSuccess: (profile) => {
      void qc.invalidateQueries({ queryKey: qk.profiles });
      // Deliberately not a switch — see `createProfile` in the API client.
      toast.success(`Created ${profile.name}`);
    },
  });
}

export function useRenameProfile() {
  const qc = useQueryClient();
  return useMutation<Profile, Error, { id: string; name: string }>({
    mutationFn: ({ id, name }) => api.renameProfile(id, name),
    onError: fail("Could not rename the profile"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.profiles });
    },
  });
}

export function useDeleteProfile() {
  const qc = useQueryClient();
  return useMutation<void, Error, { id: string; deleteData: boolean }>({
    mutationFn: ({ id, deleteData }) => api.deleteProfile(id, deleteData),
    onError: fail("Could not delete the profile"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.profiles });
      toast.success("Profile deleted");
    },
  });
}

/**
 * Switch the server to another profile, then reload the page.
 *
 * A reload rather than a cache invalidation on purpose. Every library id in
 * the app — the open session, the story being edited, the sound in the player,
 * the SSE streams watching all three — belongs to the profile that was open,
 * and none of them exist in the new one. Clearing the query cache would leave
 * the Zustand stores and the audio element holding them anyway; a reload is
 * the one move that drops the lot, and on a local server it costs a blink.
 */
export function useActivateProfile() {
  return useMutation<ProfileList, Error, string>({
    mutationFn: (id) => api.activateProfile(id),
    onError: fail("Could not switch profile"),
    onSuccess: () => {
      // Land on the dashboard rather than reloading into, say, a story that
      // only existed in the profile we just left.
      window.location.hash = "#/dashboard";
      window.location.reload();
    },
  });
}

/** After a settings save: the setup decides capabilities and which models list. */
export function afterSettingsSaved(qc: ReturnType<typeof useQueryClient>, patch: SettingsPatch): void {
  void qc.invalidateQueries({ queryKey: qk.update });
  if ("setup" in patch || "setup_include_local" in patch) {
    void qc.invalidateQueries({ queryKey: qk.capabilities });
    void qc.invalidateQueries({ queryKey: qk.models });
  }
  // Every row's "下载源" chip is the server's per-entry answer, which depends
  // on this preference — refetch it rather than leave the chips disagreeing
  // with the picker above them.
  if ("weights_source" in patch) {
    void qc.invalidateQueries({ queryKey: qk.audiocppCatalog });
  }
  // Picking a variant changes which file is "the" model — the list's status
  // and the selected chip both come from /api/models.
  if ("model_variants" in patch) {
    void qc.invalidateQueries({ queryKey: qk.models });
  }
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation<Settings, Error, SettingsPatch>({
    mutationFn: (patch) => api.updateSettings(patch),
    onError: fail("Could not save settings"),
    onSuccess: (next, patch) => {
      qc.setQueryData(qk.settings, next);
      // Turning the check on or off changes what the update row may show.
      afterSettingsSaved(qc, patch);
      toast.success("Settings saved");
    },
  });
}
