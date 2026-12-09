/**
 * Settings: grouped by what a person is trying to do, searchable, saved on
 * change. The groups, labels and search words live in
 * `components/settings-index.ts`; this file only wires each row to its
 * control and its default.
 */

import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { AlertTriangleIcon, CheckCircle2Icon, CheckIcon, CopyIcon, EyeOffIcon, FolderOpenIcon } from "@/lib/icons";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";

import { closeChoice, setCloseChoice, type CloseChoice } from "@/components/close-confirm";
import { ArtworkSettingsCard } from "@/components/artwork-settings";
import { AboutPage } from "@/components/about-page";
import { AppearancePage } from "@/components/appearance-page";
import { LlmModelsPanel } from "@/components/llm-models-panel";
import { PluginsPage } from "@/components/plugins-page";
import { DownloadsPage } from "@/components/downloads-indicator";
import { EndpointSettingsCard } from "@/components/endpoint-settings";
import { FeedbackCard } from "@/components/feedback-card";
import { ModelsManager } from "@/components/models-manager";
import { FolderPickerDialog } from "@/components/folder-picker";
import { LocalModelsCard } from "@/components/local-models-card";
import {
  ConfirmAction,
  Embedded,
  SettingRow,
  SettingsGroup,
  SettingsLayout,
  useMarkSaved,
  useSettingSave,
} from "@/components/settings-layout";
import { SETTINGS_PAGES } from "@/components/settings-index";
import { OutputDeviceCard } from "@/components/output-device-card";
import { UpdateCheckDetails, UpdateCheckSwitch } from "@/components/update-settings";
import { AgentsPage } from "@/routes/agents";
import { useOutputStore } from "@/lib/audio-output";
import { applyLanguage, useUiPrefs } from "@/lib/ui-prefs";
import {
  useAudioCppRuntime,
  useCacheUsage,
  useClearCache,
  useHealth,
  useLlmStatus,
  useMcpStatus,
  useSettings,
  useUpdateStatus,
} from "@/lib/queries";
import { formatBytes } from "@/lib/format";
import type { Settings } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The server's defaults (server/src/config.ts `DEFAULT_SETTINGS`). */
const DEFAULTS = {
  output_format: "wav",
  normalize_lufs: -16,
  trim_silence: true,
  auto_unload_minutes: 10,
  device: "auto",
  audiocpp_mode: "managed",
  score_engine: "audiocpp",
  llm_mode: "off",
  otel_endpoint: "",
  update_check: false,
} as const;

export function SettingsPage() {
  const { page } = useParams<{ page?: string }>();
  const active = SETTINGS_PAGES.some((p) => p.id === page) ? (page as string) : SETTINGS_PAGES[0]!.id;
  const { data: settings, isLoading, isError, error } = useSettings();

  if (isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (isError || !settings) {
    return (
      <div className="border-border rounded-xl border border-dashed px-6 py-10 text-center">
        <p className="text-sm font-medium">Could not load settings</p>
        <p className="text-muted-foreground mt-1 text-sm">
          {error instanceof Error ? error.message : "Unknown error"}
        </p>
      </div>
    );
  }

  return (
    <SettingsLayout page={active}>
      <SettingsBody page={active} settings={settings} />
    </SettingsLayout>
  );
}

/**
 * One page's worth of rows. Every group is rendered and each one hides itself
 * unless it belongs to the open page — that way search still reaches across
 * pages, and adding a group never means touching this function.
 */
function SettingsBody({ page, settings }: { page: string; settings: Settings }) {
  return (
    <>
      {page === "agents" && <AgentsPage bare />}
      {/* 模型与引擎 is a manager, not a list of rows: the download source and
          the four tabs come first, and the settings that describe the engine
          itself follow underneath. */}
      {page === "models" && <ModelsManager />}
      {/* 下载 is its own page: one list of every transfer, whichever feature
          started it, with the pause/cancel controls. */}
      {page === "downloads" && (
        <div className="mt-8">
          <DownloadsPage />
        </div>
      )}
      <div className={cn("space-y-8", (page === "agents" || page === "models") && "mt-8")}>
        <SoundGroup settings={settings} />
        <PerformanceGroup settings={settings} />
        <StorageGroup settings={settings} />
        <InterfaceGroup />
        <ModelsGroup settings={settings} />
        <HelpersGroup settings={settings} />
        <McpGroup settings={settings} />
        <UpdatesGroup settings={settings} />
        <FeedbackGroup />
        <DangerGroup settings={settings} />
        {/* 外观 draws its own groups: the visual controls are a segmented
            picker and swatch rows, not the one-line rows the rest of this
            file wires up — but it wants the same rhythm between cards. */}
        {page === "appearance" && <AppearancePage />}
      </div>
      {page === "plugins" && (
        <div className="mt-8">
          <PluginsPage />
        </div>
      )}
      {/* 关于 is prose, not rows: it renders all of its own content. */}
      {page === "about" && (
        <div className="mt-8">
          <AboutPage />
        </div>
      )}
    </>
  );
}

/** A text field that saves on blur or Enter, and follows the server value. */
function useDraft(server: string) {
  const [value, setValue] = useState(server);
  useEffect(() => setValue(server), [server]);
  return [value, setValue] as const;
}

// --------------------------------------------------------------- sound

function SoundGroup({ settings }: { settings: Settings }) {
  const { save } = useSettingSave();
  const sinkId = useOutputStore((s) => s.sinkId);
  const setSinkId = useOutputStore((s) => s.setSinkId);
  const markSaved = useMarkSaved();
  const [lufs, setLufs] = useDraft(
    settings.normalize_lufs === null ? "-16" : String(settings.normalize_lufs),
  );
  const normalizeOn = settings.normalize_lufs !== null;

  return (
    <SettingsGroup id="sound">
      <SettingRow
        id="output-device"
        stack
        modified={sinkId !== ""}
        onReset={() => {
          setSinkId("");
          markSaved("output-device");
        }}
      >
        <Embedded>
          <OutputDeviceCard />
        </Embedded>
      </SettingRow>

      <SettingRow
        id="output-format"
        htmlFor="output-format"
        modified={settings.output_format !== DEFAULTS.output_format}
        onReset={() => save("output-format", { output_format: DEFAULTS.output_format })}
        control={
          <Select
            value={settings.output_format}
            onValueChange={(v) =>
              save("output-format", { output_format: v as "wav" | "mp3" | "flac" })
            }
          >
            <SelectTrigger id="output-format" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="wav">WAV</SelectItem>
              <SelectItem value="mp3">MP3</SelectItem>
              <SelectItem value="flac">FLAC</SelectItem>
            </SelectContent>
          </Select>
        }
      />

      <SettingRow
        id="normalize"
        htmlFor="normalize"
        modified={settings.normalize_lufs !== DEFAULTS.normalize_lufs}
        onReset={() => save("normalize", { normalize_lufs: DEFAULTS.normalize_lufs })}
        control={
          <div className="flex items-center gap-3">
            {normalizeOn && (
              <div className="flex items-center gap-1.5">
                <Input
                  id="lufs"
                  aria-label="Target loudness in LUFS"
                  value={lufs}
                  inputMode="decimal"
                  className="w-20 font-mono"
                  onChange={(e) => setLufs(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  onBlur={() => {
                    const n = Number(lufs);
                    if (Number.isFinite(n) && n !== settings.normalize_lufs)
                      save("normalize", { normalize_lufs: n });
                  }}
                />
                <span className="readout text-muted-foreground">LUFS</span>
              </div>
            )}
            <Switch
              id="normalize"
              checked={normalizeOn}
              onCheckedChange={(on) =>
                save("normalize", { normalize_lufs: on ? Number(lufs) || -16 : null })
              }
            />
          </div>
        }
      />

      <SettingRow
        id="trim-silence"
        htmlFor="trim"
        modified={settings.trim_silence !== DEFAULTS.trim_silence}
        onReset={() => save("trim-silence", { trim_silence: DEFAULTS.trim_silence })}
        control={
          <Switch
            id="trim"
            checked={settings.trim_silence}
            onCheckedChange={(on) => save("trim-silence", { trim_silence: on })}
          />
        }
      />

      {/* Reading a score is a sound question, not a model one: it is about
          what happens to a take you already have, which is this group. */}
      <SettingRow
        id="score-engine"
        htmlFor="score-engine"
        modified={settings.score_engine !== DEFAULTS.score_engine}
        onReset={() => save("score-engine", { score_engine: DEFAULTS.score_engine })}
        control={
          <Select
            value={settings.score_engine}
            onValueChange={(v) =>
              save("score-engine", { score_engine: v as "audiocpp" | "yue2" })
            }
          >
            <SelectTrigger id="score-engine" className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="audiocpp">用 audio.cpp 读（SheetSage2）</SelectItem>
              <SelectItem value="yue2">用 YuE2 转谱读（谱能拿去生成）</SelectItem>
            </SelectContent>
          </Select>
        }
      >
        <p className="readout text-muted-foreground">
          作品库点谱子图标时用哪个引擎读。两个引擎读出来的谱都能看，只有 YuE2 那份能填进创作页当参考谱。
        </p>
      </SettingRow>
    </SettingsGroup>
  );
}

// --------------------------------------------------------- performance

function PerformanceGroup({ settings }: { settings: Settings }) {
  const { save } = useSettingSave();
  const { data: health } = useHealth();
  const [autoUnload, setAutoUnload] = useDraft(String(settings.auto_unload_minutes));

  return (
    <SettingsGroup id="performance">
      <SettingRow
        id="device"
        htmlFor="device"
        modified={settings.device !== DEFAULTS.device}
        onReset={() => save("device", { device: DEFAULTS.device })}
        control={
          <Select
            value={settings.device}
            onValueChange={(v) => save("device", { device: v as Settings["device"] })}
          >
            <SelectTrigger id="device" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Auto</SelectItem>
              <SelectItem value="cuda">GPU (CUDA)</SelectItem>
              <SelectItem value="mps">GPU (MPS)</SelectItem>
              <SelectItem value="cpu">CPU</SelectItem>
            </SelectContent>
          </Select>
        }
      >
        <p className="readout text-muted-foreground">
          {health?.gpu_name ? `GPU detected: ${health.gpu_name}` : "No GPU detected — falling back to CPU."}
          {health && (
            <>
              {" "}
              Running on <span className="text-foreground">{health.device}</span>
              {(settings.device === "cuda" || settings.device === "mps") && health.device === "cpu"
                ? ` — ${settings.device.toUpperCase()} was requested but isn't available, so this fell back to CPU.`
                : "."}
            </>
          )}
        </p>
      </SettingRow>

      <SettingRow
        id="auto-unload"
        htmlFor="auto-unload"
        modified={settings.auto_unload_minutes !== DEFAULTS.auto_unload_minutes}
        onReset={() => save("auto-unload", { auto_unload_minutes: DEFAULTS.auto_unload_minutes })}
        control={
          <div className="flex items-center gap-1.5">
            <Input
              id="auto-unload"
              value={autoUnload}
              inputMode="numeric"
              className="w-20 font-mono"
              onChange={(e) => setAutoUnload(e.target.value.replace(/\D/g, ""))}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              onBlur={() => {
                const n = Number(autoUnload);
                if (autoUnload !== "" && Number.isFinite(n) && n !== settings.auto_unload_minutes)
                  save("auto-unload", { auto_unload_minutes: n });
              }}
            />
            <span className="readout text-muted-foreground">min</span>
          </div>
        }
      />
    </SettingsGroup>
  );
}

// -------------------------------------------------------------- models

function ModelsGroup({ settings }: { settings: Settings }) {
  const { save, pending } = useSettingSave();
  const { data: runtime } = useAudioCppRuntime();
  const [token, setToken] = useState("");

  return (
    <SettingsGroup id="models">
      <p className="text-muted-foreground px-4 py-3 text-xs">
        跑这些模型的是 audio.cpp 运行库（{runtime?.engine.backend ?? "cpu"} 后端），装在安装目录的 <code className="readout">tools\audiocpp</code> 下；装哪个版本、要更新到哪个，在「引擎模型」页签里。
      </p>

      <SettingRow id="engine-workbench" stack>
        <p className="text-muted-foreground text-xs">
          本软件支持自定义工作台打造，深度适配 dsh：界面、参数面板和生成流程都能改。想用某个模型自带的专用引擎（yue2.cpp 之外的那些），可以把 dsh
          接进来，让它按那个引擎的接口重做工作台。这里只给方法，不预置任何专用引擎的适配——接哪种引擎、工作台改成什么样，由你（或你的智能体）决定。通用的
          audio.cpp 已经覆盖现有模型，专用引擎属于要自己造的情况。
        </p>
      </SettingRow>

      <LocalModelsCard settings={settings} />

      <SettingRow id="endpoints" stack>
        <Embedded>
          <EndpointSettingsCard />
        </Embedded>
      </SettingRow>

      <SettingRow
        id="hf-token"
        stack
        htmlFor="hf-token"
        control={
          <div className="space-y-2">
            <p className="readout text-muted-foreground flex items-center gap-1.5">
              <EyeOffIcon className="size-3.5" aria-hidden="true" />
              <span className={settings.hf_token_set ? "text-foreground" : undefined}>
                {settings.hf_token_set ? "A token is saved." : "No token saved."}
              </span>
            </p>
            <div className="flex gap-2">
              <Input
                id="hf-token"
                type="password"
                value={token}
                autoComplete="off"
                placeholder={settings.hf_token_set ? "Replace saved token" : "hf_…"}
                onChange={(e) => setToken(e.target.value)}
              />
              <Button
                disabled={!token.trim() || pending}
                onClick={() => save("hf-token", { hf_token: token.trim() }, { onSuccess: () => setToken("") })}
              >
                Save token
              </Button>
            </div>
          </div>
        }
      />
    </SettingsGroup>
  );
}

function cn_path(readOnly: boolean): string {
  return readOnly ? "text-muted-foreground font-mono text-xs" : "font-mono text-xs";
}

// ------------------------------------------------------------- helpers

function HelpersGroup({ settings }: { settings: Settings }) {
  const { save, pending } = useSettingSave();
  const { data: llmStatus } = useLlmStatus();
  const [baseUrl, setBaseUrl] = useDraft(settings.llm_external_base_url);
  const [model, setModel] = useDraft(settings.llm_external_model);
  const [apiKey, setApiKey] = useState("");

  return (
    <SettingsGroup id="helpers">
      <SettingRow
        id="llm-mode"
        htmlFor="llm-mode"
        modified={settings.llm_mode !== DEFAULTS.llm_mode}
        onReset={() => save("llm-mode", { llm_mode: DEFAULTS.llm_mode })}
        control={
          <Select
            value={settings.llm_mode}
            onValueChange={(v) => save("llm-mode", { llm_mode: v as Settings["llm_mode"] })}
          >
            <SelectTrigger id="llm-mode" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="off">Off</SelectItem>
              <SelectItem value="managed">Local</SelectItem>
              <SelectItem value="external">External</SelectItem>
            </SelectContent>
          </Select>
        }
      >
        <p className="text-muted-foreground text-xs">
          Local runs a small model Audream manages; External points at your own OpenAI-compatible
          server (Ollama, LM Studio, …).
        </p>

        {(llmStatus?.detected ?? [])
          .filter((d) => !(settings.llm_mode === "external" && settings.llm_external_base_url === d.base_url))
          .map((d) => (
            <div
              key={d.base_url}
              className="border-border flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2"
            >
              <p className="text-xs">
                <span className="font-medium">{d.label}</span> is already running at{" "}
                <span className="font-mono">{d.base_url}</span>
                {d.models.length > 0 && ` with ${d.models.length} model(s) loaded`}.
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  const first = d.models[0] ?? "";
                  setBaseUrl(d.base_url);
                  setModel(first);
                  save("llm-mode", {
                    llm_mode: "external",
                    llm_external_base_url: d.base_url,
                    llm_external_model: first,
                  });
                }}
              >
                Use it
              </Button>
            </div>
          ))}

        {settings.llm_mode === "managed" && llmStatus && <LlmModelsPanel status={llmStatus} />}

        {settings.llm_mode === "external" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="llm-base-url">Base URL</Label>
              <Input
                id="llm-base-url"
                value={baseUrl}
                placeholder="http://localhost:11434"
                className="font-mono text-xs"
                onChange={(e) => setBaseUrl(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                onBlur={() => {
                  if (baseUrl !== settings.llm_external_base_url)
                    save("llm-mode", { llm_external_base_url: baseUrl.trim() });
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="llm-model-name">Model name</Label>
              <Input
                id="llm-model-name"
                value={model}
                placeholder="qwen3:1.7b"
                className="font-mono text-xs"
                onChange={(e) => setModel(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                onBlur={() => {
                  if (model !== settings.llm_external_model)
                    save("llm-mode", { llm_external_model: model.trim() });
                }}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="llm-api-key">
                API key (optional) ·{" "}
                <span className="text-muted-foreground font-normal">
                  {settings.llm_external_api_key_set ? "a key is saved" : "no key saved"}
                </span>
              </Label>
              <div className="flex gap-2">
                <Input
                  id="llm-api-key"
                  type="password"
                  value={apiKey}
                  autoComplete="off"
                  placeholder={
                    settings.llm_external_api_key_set ? "Replace saved key" : "Most local servers don't need one"
                  }
                  onChange={(e) => setApiKey(e.target.value)}
                />
                <Button
                  variant="outline"
                  disabled={!apiKey.trim() || pending}
                  onClick={() =>
                    save("llm-mode", { llm_external_api_key: apiKey.trim() }, { onSuccess: () => setApiKey("") })
                  }
                >
                  Save
                </Button>
              </div>
            </div>
          </div>
        )}
      </SettingRow>

      <SettingRow id="artwork" stack>
        <Embedded>
          <ArtworkSettingsCard settings={settings} />
        </Embedded>
      </SettingRow>
    </SettingsGroup>
  );
}

// ------------------------------------------------------------- storage

function StorageGroup({ settings }: { settings: Settings }) {
  const { save } = useSettingSave();
  const { data: runtime } = useAudioCppRuntime();
  const [copied, setCopied] = useState(false);
  const [soundsDir, setSoundsDir] = useDraft(settings.sounds_dir);
  const [picking, setPicking] = useState(false);
  // The server hands back native paths, so the default follows its platform.
  const sep = settings.data_dir.includes("\\") ? "\\" : "/";
  const soundsDefault = `${settings.data_dir}${sep}sounds`;
  // Model weights answered the same way: the server knows what a managed
  // install would use, so the empty field can show that instead of a guess.
  const weightsDefault =
    runtime?.models_dir_default ?? `${settings.data_dir}${sep}models${sep}audiocpp`;
  const [weightsDir, setWeightsDir] = useDraft(settings.audiocpp_models_dir);
  const [weightsPicking, setWeightsPicking] = useState(false);
  // Sizes only, read once: the row says how much there is to clear before the
  // button is pressed, so the choice is made with the number in view.
  const { data: cache } = useCacheUsage();
  const clearCache = useClearCache();

  function saveSounds(next: string) {
    if (next === settings.sounds_dir) return;
    // Put the field back if the server refused the path.
    save("sounds-dir", { sounds_dir: next }, { onError: () => setSoundsDir(settings.sounds_dir) });
  }

  function saveWeights(next: string) {
    if (next === settings.audiocpp_models_dir) return;
    save(
      "weights-dir",
      { audiocpp_models_dir: next },
      { onError: () => setWeightsDir(settings.audiocpp_models_dir) },
    );
  }

  return (
    <SettingsGroup id="storage">
      <SettingRow
        id="data-dir"
        stack
        htmlFor="data-dir"
        control={
          <div className="flex gap-2">
            <Input id="data-dir" value={settings.data_dir} readOnly className={cn_path(true)} />
            <Button
              variant="outline"
              size="icon"
              aria-label="Copy data directory path"
              onClick={() => {
                void navigator.clipboard
                  .writeText(settings.data_dir)
                  .then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  })
                  .catch(() => toast.error("Could not copy to the clipboard"));
              }}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </Button>
          </div>
        }
      >
        <p className="text-muted-foreground text-xs">
          数据库、缓存和作品都在这个目录里，模型权重默认也在它下面（models\audiocpp），可以在下面改成别的盘——已经下载的不会自己搬过去。
          桌面版默认跟着安装目录走：装在 D:\Audream 就是 D:\Audream\data，三个位置都在这里，卸载不会删它。引擎运行时随安装包放在安装目录的
          tools\ 下。
        </p>
      </SettingRow>

      <SettingRow
        id="sounds-dir"
        stack
        htmlFor="sounds-dir"
        modified={settings.sounds_dir !== soundsDefault}
        onReset={() => save("sounds-dir", { sounds_dir: "" })}
        control={
          <div className="flex gap-2">
            <Input
              id="sounds-dir"
              value={soundsDir}
              placeholder={soundsDefault}
              className="font-mono text-xs"
              onChange={(e) => setSoundsDir(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              onBlur={() => saveSounds(soundsDir)}
            />
            <Button variant="outline" onClick={() => setPicking(true)}>
              <FolderOpenIcon />
              Browse
            </Button>
            <FolderPickerDialog
              open={picking}
              onOpenChange={setPicking}
              initialPath={settings.sounds_dir}
              title="Sounds folder"
              description="Folders on the machine running Audream — that is where the audio is written. Anything you pick is created if it does not exist yet."
              onSelect={(path) => {
                setSoundsDir(path);
                saveSounds(path);
              }}
            />
          </div>
        }
      />

      <SettingRow
        id="weights-dir"
        stack
        htmlFor="weights-dir"
        modified={settings.audiocpp_models_dir !== weightsDefault}
        onReset={() => save("weights-dir", { audiocpp_models_dir: "" })}
        control={
          <div className="flex gap-2">
            <Input
              id="weights-dir"
              value={weightsDir}
              placeholder={weightsDefault}
              className="font-mono text-xs"
              onChange={(e) => setWeightsDir(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              onBlur={() => saveWeights(weightsDir)}
            />
            <Button variant="outline" onClick={() => setWeightsPicking(true)}>
              <FolderOpenIcon />
              浏览
            </Button>
            <FolderPickerDialog
              open={weightsPicking}
              onOpenChange={setWeightsPicking}
              initialPath={settings.audiocpp_models_dir}
              title="模型权重目录"
              description="选一个放权重的目录。填你自己 audio.cpp 的 models 目录，两个程序就共用同一份下载。"
              onSelect={(path) => {
                setWeightsDir(path);
                saveWeights(path);
              }}
            />
          </div>
        }
      >
        <p className="text-muted-foreground text-xs">
          下载的模型权重放哪。空着就用 Audream 自己的目录；填你在别的 audio.cpp 里那个 models 目录，两个程序共用同一份下载。
        </p>
      </SettingRow>

      <SettingRow
        id="clear-cache"
        control={
          <div className="flex items-center gap-2">
            {cache && cache.total_bytes > 0 ? (
              <span className="readout text-muted-foreground">{formatBytes(cache.total_bytes)}</span>
            ) : null}
            <ConfirmAction
              label="清除缓存"
              title="清除缓存？"
              description="删除波形与试听缓存，以及已经装完的更新包。波形会在下次用到时重新测量；作品、模型和设置都不会动。"
              confirmLabel="清除"
              disabled={clearCache.isPending || !cache || cache.total_bytes === 0}
              onConfirm={() =>
                clearCache.mutate(undefined, { onSuccess: () => toast.success("缓存已清空") })
              }
            />
          </div>
        }
      />
    </SettingsGroup>
  );
}

// ----------------------------------------------------------- interface

function InterfaceGroup() {
  const keep = useUiPrefs((s) => s.sidebarKeepExpanded);
  const set = useUiPrefs((s) => s.set);
  const markSaved = useMarkSaved();
  const change = (on: boolean) => {
    set({ sidebarKeepExpanded: on });
    markSaved("sidebar-keep");
  };
  const lang = useUiPrefs((s) => s.lang);
  const [closeMode, setCloseMode] = useState<CloseChoice>(() => closeChoice());
  return (
    <SettingsGroup id="interface">
      <SettingRow
        id="language"
        htmlFor="language"
        modified={lang !== "zh"}
        onReset={() => applyLanguage("zh")}
        control={
          <Select value={lang} onValueChange={(v) => applyLanguage(v as "zh" | "en")}>
            <SelectTrigger id="language" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="zh">中文</SelectItem>
              <SelectItem value="en">English</SelectItem>
            </SelectContent>
          </Select>
        }
      />
      <SettingRow
        id="close-window"
        htmlFor="close-window"
        control={
          <Select
            value={closeMode}
            onValueChange={(value) => {
              const picked = value as CloseChoice;
              setCloseMode(picked);
              setCloseChoice(picked);
              markSaved("close-window");
            }}
          >
            <SelectTrigger id="close-window" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ask">每次询问</SelectItem>
              <SelectItem value="minimize">最小化（不退出）</SelectItem>
              <SelectItem value="quit">直接退出</SelectItem>
            </SelectContent>
          </Select>
        }
      />
      <SettingRow
        id="sidebar-keep"
        htmlFor="sidebar-keep"
        modified={keep}
        onReset={() => change(false)}
        control={<Switch id="sidebar-keep" checked={keep} onCheckedChange={change} />}
      />
      {/* 配色 / 背景 used to live here as two dropdowns and a switch. They are
          a page of their own now (设置 → 外观): a look is something you
          compare, and a dropdown cannot be compared. */}
    </SettingsGroup>
  );
}

// ------------------------------------------------------------- privacy

function McpGroup({ settings }: { settings: Settings }) {
  const { save } = useSettingSave();
  const { data: mcpStatus } = useMcpStatus();
  const [otel, setOtel] = useDraft(settings.otel_endpoint);

  return (
    <SettingsGroup id="mcp">
      <SettingRow
        id="otel-endpoint"
        stack
        htmlFor="otel-endpoint"
        modified={settings.otel_endpoint !== DEFAULTS.otel_endpoint}
        onReset={() => save("otel-endpoint", { otel_endpoint: "" })}
        control={
          <div className="space-y-1.5">
            <Label htmlFor="otel-endpoint" className="text-muted-foreground text-xs font-normal">
              OTLP/HTTP 收集器地址
            </Label>
            <Input
              id="otel-endpoint"
              value={otel}
              placeholder="http://localhost:4318"
              className="font-mono text-xs"
              onChange={(e) => setOtel(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              onBlur={() => {
                if (otel !== settings.otel_endpoint) save("otel-endpoint", { otel_endpoint: otel.trim() });
              }}
            />
            <p className="text-muted-foreground text-xs">
              轨迹发到 <span className="font-mono">/v1/traces</span>，指标发到{" "}
              <span className="font-mono">/v1/metrics</span>（Jaeger、Tempo、Honeycomb、OTel Collector 都是这套）。上面的调用记录始终留在本机。
            </p>
          </div>
        }
      >
        {mcpStatus && (
          <div className="flex items-start gap-2 text-xs">
            {mcpStatus.otel.enabled ? (
              <CheckCircle2Icon className="text-ok mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangleIcon className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            )}
            <div className="text-muted-foreground space-y-0.5">
              {mcpStatus.otel.enabled ? (
                <p>
                  正在导出到 <span className="font-mono">{mcpStatus.otel.endpoint}</span>
                  {mcpStatus.otel.source === "env" && "（来自 OTEL_EXPORTER_OTLP_ENDPOINT）"}
                </p>
              ) : (
                <p>未导出——填一个地址就会打开。</p>
              )}
              {mcpStatus.otel.source === "env" && (
                <p>服务器环境里设了 OTEL_EXPORTER_OTLP_ENDPOINT，它比这里的字段优先。</p>
              )}
              {mcpStatus.otel.error && <p className="text-danger">{mcpStatus.otel.error}</p>}
            </div>
          </div>
        )}
      </SettingRow>
    </SettingsGroup>
  );
}

function UpdatesGroup({ settings }: { settings: Settings }) {
  const { save } = useSettingSave();
  const { data: updateStatus } = useUpdateStatus();
  const forcedOff = updateStatus?.disabled_by === "env";

  return (
    <SettingsGroup id="updates">
      <SettingRow
        id="update-check"
        htmlFor="update-check"
        modified={!forcedOff && settings.update_check !== DEFAULTS.update_check}
        onReset={() => save("update-check", { update_check: DEFAULTS.update_check })}
        control={<UpdateCheckSwitch />}
      >
        <UpdateCheckDetails />
      </SettingRow>
    </SettingsGroup>
  );
}
function FeedbackGroup() {
  return (
    <SettingsGroup id="feedback">
      <SettingRow id="feedback-send" stack control={<FeedbackCard />} />
    </SettingsGroup>
  );
}

// -------------------------------------------------------------- danger

function DangerGroup({ settings }: { settings: Settings }) {
  const { save, pending } = useSettingSave();
  return (
    <SettingsGroup id="danger">
      <SettingRow
        id="clear-hf-token"
        control={
          <ConfirmAction
            label="Clear token"
            title="Clear the Hugging Face token?"
            description="The saved token is deleted. Downloads from gated repositories fail until you save a token again."
            confirmLabel="Clear token"
            disabled={!settings.hf_token_set || pending}
            onConfirm={() => save("clear-hf-token", { hf_token: "" })}
          />
        }
      />
      <SettingRow
        id="rerun-setup"
        control={
          <ConfirmAction
            label="Run setup again"
            title="Run first-run setup again?"
            description="The setup wizard is marked as not done. It opens by itself only when no models are installed; with models already on disk, nothing will appear."
            confirmLabel="Run setup again"
            disabled={pending || !settings.onboarded_at}
            onConfirm={() => save("rerun-setup", { onboarded_at: "" })}
          />
        }
      >
        <p className="readout text-muted-foreground">
          {settings.onboarded_at
            ? `Completed ${new Date(settings.onboarded_at).toLocaleDateString()}.`
            : "Not completed yet."}
        </p>
      </SettingRow>
    </SettingsGroup>
  );
}

