/**
 * What this server lets its user do, reported at `GET /api/capabilities`.
 *
 * The app reads this instead of guessing from the deployment ("is this a
 * desktop?", "is this behind a proxy?"), and the server's own guards are built
 * from the same object, so what the UI offers and what the server allows
 * cannot drift apart.
 *
 * On a desktop everything is on. `AUDREAM_SANDBOXED=1` is for running Audream on a
 * machine the person using it doesn't own (a shared server, a NAS, a container
 * behind a signing-in proxy): nothing in the UI may touch the host, so folder
 * browsing, revealing files, downloads and engine installs, local models,
 * custom endpoints (a server must not fetch whatever URL a page hands it), the
 * update check and installing agent skills are all off, and the settings that
 * name things on the host are locked. `AUDREAM_DISABLE` turns off single
 * capabilities on top of either, e.g. `AUDREAM_DISABLE=reveal,updates`.
 */

import type { FastifyInstance } from "fastify";

import { envVar } from "./env.js";

/** The switchable capabilities, each a yes/no the UI and the guards share. */
export const CAPABILITY_KEYS = [
  /** Browse folders, set folder paths, see where a profile's data lives, and
   *  make or remove profiles (each is a directory on this machine). */
  "filesystem",
  /** Show a sound's file in the system file manager. */
  "reveal",
  /** Download model weights, engines and sample packs. */
  "downloads",
  /** Run models on this machine (audio.cpp). Off: only models from elsewhere. */
  "local_models",
  /** Add and edit custom endpoints. */
  "custom_endpoints",
  /** The daily update check and the update notice. */
  "updates",
  /** Show this machine's GPU and memory. */
  "gpu_status",
  /** Hand out an MCP endpoint and stdio command for agents to connect with. */
  "agent_connect",
  /** Install the bundled agent skills into a client's folder on this machine. */
  "skills_install",
  /** Read the server's log, which names paths and hardware on this machine. */
  "logs",
  /** The first-run setup dialog (which models to download). */
  "setup_wizard",
] as const;

export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

export type Capabilities = Record<CapabilityKey, boolean> & {
  /** Set by `AUDREAM_SANDBOXED=1`; the UI uses it only for wording. */
  sandboxed: boolean;
  /** Settings keys that PATCH /api/settings ignores. */
  settings_locked: string[];
  /**
   * Which of the two paths is in force. "full": models on this machine, plus
   * any from elsewhere the user added. "simple": only models that run
   * elsewhere. The profile chooses (setting `setup`) unless the server can't
   * run models itself, which makes it "simple" and `setup_locked`.
   */
  setup: "full" | "simple";
  setup_locked: boolean;
};

/** Off when sandboxed: each touches the machine underneath. */
const HOST_CAPABILITIES: readonly CapabilityKey[] = [
  "filesystem",
  "reveal",
  "downloads",
  "local_models",
  "custom_endpoints",
  "updates",
  "gpu_status",
  "agent_connect",
  "skills_install",
  "logs",
  "setup_wizard",
];

/**
 * Settings that only make sense with a capability, ignored on PATCH without
 * it: a path on the host, a local engine, or a URL the server would fetch.
 */
const SETTINGS_NEEDING: Partial<Record<CapabilityKey, readonly string[]>> = {
  filesystem: ["sounds_dir", "audiocpp_models_dir"],
  downloads: ["hf_token"],
  local_models: ["audiocpp_mode", "enabled_audiocpp_models", "device", "llm_mode", "llm_model", "image_mode", "image_model"],
  custom_endpoints: [
    "audio_endpoints",
    "otel_endpoint",
    "llm_external_base_url",
    "llm_external_model",
    "llm_external_api_key",
    "image_external_kind",
    "image_external_base_url",
    "image_external_model",
    "image_external_api_key",
  ],
};

function truthy(value: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes((value ?? "").trim().toLowerCase());
}

export function capabilitiesFromEnv(env: NodeJS.ProcessEnv = process.env): Capabilities {
  const sandboxed = truthy(envVar("AUDREAM_SANDBOXED", env));
  const disabled = new Set(
    (envVar("AUDREAM_DISABLE", env) ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const caps = {
    sandboxed,
    settings_locked: [] as string[],
    setup: "full",
    setup_locked: false,
  } as Capabilities;
  for (const key of CAPABILITY_KEYS) {
    caps[key] = !(sandboxed && HOST_CAPABILITIES.includes(key)) && !disabled.has(key);
    if (!caps[key]) caps.settings_locked.push(...(SETTINGS_NEEDING[key] ?? []));
  }
  if (!caps.local_models) {
    caps.setup = "simple";
    caps.setup_locked = true;
  }
  return caps;
}

/**
 * The server's capabilities narrowed by the profile's chosen path.
 *
 * The simple setup is the same app with the local half switched off: no
 * downloads, no GPU readout, and no local models unless the profile asked to
 * keep the ones already installed. What the server allows is the ceiling; the
 * setup can only take away.
 */
export function withSetup(
  server: Capabilities,
  settings: { setup: "full" | "simple"; setup_include_local: boolean },
): Capabilities {
  if (server.setup_locked || settings.setup !== "simple") return server;
  return {
    ...server,
    setup: "simple",
    downloads: false,
    gpu_status: false,
    local_models: server.local_models && settings.setup_include_local,
  };
}

/**
 * Routes refused when a capability is off, keyed by method and the route
 * pattern Fastify matched (`request.routeOptions.url`), never the raw URL: the
 * router decodes the path before matching, so `/api/%66s/dirs` reaches the
 * `/api/fs/dirs` handler, and a regex on `request.url` would let it through.
 *
 * Every registered route is either here or in `UNGUARDED_ROUTES`; a test fails
 * when a new route is in neither, so adding one means deciding which it is.
 */
export const GUARDED_ROUTES: Record<string, CapabilityKey> = {
  "GET /api/fs/dirs": "filesystem",
  "POST /api/profiles": "filesystem",
  "DELETE /api/profiles/:id": "filesystem",
  "GET /api/endpoints": "custom_endpoints",
  "POST /api/endpoints/test": "custom_endpoints",
  "PUT /api/endpoints/:id": "custom_endpoints",
  "DELETE /api/endpoints/:id": "custom_endpoints",
  "POST /api/models/:model_id/download": "downloads",
  "POST /api/downloads/:download_id/:mode": "downloads",
  // Retrying and forgetting a row in the queue. Both are about a transfer, not
  // about the weights on disk, so they sit behind the same switch.
  "POST /api/downloads/:download_id/retry": "downloads",
  "DELETE /api/downloads/:download_id": "downloads",
  "DELETE /api/downloads": "downloads",
  "POST /api/models/:model_id/download/abort": "downloads",
  "DELETE /api/models/:model_id/weights": "downloads",
  "DELETE /api/models/:model_id/download-failure": "downloads",
  "POST /api/models/audiocpp/engine/install": "downloads",
  // The native YuE2 weight package: same "download into this data directory"
  // shape as any model, so the same capability.
  "POST /api/models/yue2/native-package/download": "downloads",
  "POST /api/models/yue2/native-package/download/abort": "downloads",
  "DELETE /api/models/yue2/native-package": "downloads",
  "POST /api/models/yue2/engine/install": "downloads",
  "POST /api/models/acemusic/engine/install": "downloads",
  "POST /api/models/lora/install": "downloads",
  "POST /api/models/lora/import": "downloads",
  // Connecting a weights directory that already exists means naming and
  // reading a path on this machine.
  "POST /api/models/local-links/probe": "filesystem",
  "POST /api/models/local-links/:model_id/reconnect": "filesystem",
  // Plugin weights share audio.cpp's model directory, so installing and
  // removing one is a download.
  "POST /api/plugins/:plugin_id/download": "downloads",
  "POST /api/plugins/:plugin_id/download/abort": "downloads",
  "DELETE /api/plugins/:plugin_id": "downloads",
  // Opening the file manager is a filesystem read of a path the user picked:
  // it is the same trust boundary as the sound panel's "show in folder".
  "POST /api/plugins/:plugin_id/reveal": "filesystem",
  "POST /api/llm/engine/install": "downloads",
  "DELETE /api/llm/engine": "downloads",
  "POST /api/llm/models/:model_id/download": "downloads",
  "DELETE /api/llm/models/:model_id": "downloads",
  "POST /api/image/engine/install": "downloads",
  "DELETE /api/image/engine": "downloads",
  "POST /api/image/models/:model_id/download": "downloads",
  "DELETE /api/image/models/:model_id": "downloads",
  "POST /api/instruments/:id/download": "downloads",
  "DELETE /api/instruments/:id": "downloads",
  "POST /api/models/:model_id/load": "local_models",
  "POST /api/models/:model_id/unload": "local_models",
  "POST /api/models/:model_id/selftest": "local_models",
  // A live call runs on the live voice worker on this machine (live/voice).
  "POST /api/calls": "local_models",
  "POST /api/mcp/skills/install": "skills_install",
  "POST /api/sounds/:sound_id/reveal": "reveal",
  "POST /api/update/check": "updates",
  // Downloading, installing and rolling back all happen under the same switch:
  // turning updates off must not leave a route that installs one anyway.
  "POST /api/update/download": "updates",
  "POST /api/update/download/pause": "updates",
  "POST /api/update/install": "updates",
  "POST /api/update/rollback": "updates",
  "GET /api/logs": "logs",
};

/**
 * Routes that stay open whatever the capabilities, because they touch only the
 * library and the server's own data directory. Some still trim what they say:
 * `/api/health` leaves out the GPU without `gpu_status`, and PATCH
 * `/api/settings` ignores the keys in `settings_locked`. The web UI's own
 * static files (served when the server hosts the app) are open too.
 */
export const UNGUARDED_ROUTES: readonly string[] = [
  "GET /api/auth/status",
  "POST /api/auth/login",
  "POST /api/auth/logout",
  "POST /api/assistant/chat",
  "POST /api/assistant/openers",
  "GET /api/health",
  "GET /api/system",
  // One JSON POST to whatever endpoint the settings name. No capability gates
  // it — the card is on the Updates page in every setup — and a build with no
  // endpoint answers 409 instead of sending anything anywhere.
  "POST /api/feedback",
  "GET /api/models",
  "GET /api/models/audiocpp/catalog",
  "GET /api/models/audiocpp/release",
  "GET /api/models/audiocpp/runtime",
  "GET /api/models/audiocpp/engine/update",
  "GET /api/models/yue2/native-package",
  "GET /api/models/yue2/engine",
  "GET /api/models/acemusic/engine",
  "GET /api/models/lora",
  "DELETE /api/models/lora/:family/:lora_id",
  "GET /api/models/:model_id",
  "GET /api/models/:model_id/mix",
  "PUT /api/models/:model_id/mix",
  "DELETE /api/models/:model_id/mix",
  "POST /api/models/:model_id/mix/download",
  "GET /api/mcp/status",
  "GET /api/mcp/calls",
  "POST /api/mcp/calls",
  "GET /api/mcp/calls/events",
  "PATCH /api/mcp/calls/:call_id",
  "GET /api/instruments",
  "GET /api/plugins",
  "GET /api/downloads",
  "GET /api/instruments/:id",
  "GET /api/instruments/:id/files/*",
  "GET /api/image/status",
  "POST /api/generate",
  "POST /api/separate",
  "GET /api/sessions",
  "POST /api/sessions",
  "GET /api/sessions/:session_id",
  "PATCH /api/sessions/:session_id",
  "DELETE /api/sessions/:session_id",
  "GET /api/settings",
  "PATCH /api/settings",
  // Clearing the waveform/preview caches and finished installers: files in this
  // data directory, like deleting a take, so no host access is implied.
  "GET /api/cache",
  "POST /api/cache/clear",
  "POST /api/speak",
  "POST /api/speak/stream",
  "GET /api/sounds",
  "POST /api/sounds/upload",
  "POST /api/sounds/merge",
  "GET /api/sounds/:sound_id",
  // The drawn waveform is a summary of the sound the caller can already fetch,
  // so it opens with the rest of the library read.
  "GET /api/sounds/:sound_id/waveform",
  "PATCH /api/sounds/:sound_id",
  "DELETE /api/sounds/:sound_id",
  "POST /api/sounds/:sound_id/edit",
  // One processing pass renders a preview file that has no library row; saving
  // promotes the bytes that were auditioned. Both are library work.
  "POST /api/sounds/:sound_id/process",
  "POST /api/sounds/:sound_id/process/:token/save",
  "DELETE /api/previews/:token",
  // The preview is played by an <audio> element, which cannot send a header.
  "GET /previews/:filename",
  "POST /api/sounds/:sound_id/score",
  "POST /api/sounds/:sound_id/understand",
  "GET /api/sounds/understand/capability",
  "DELETE /api/sounds/:sound_id/scores/:score_id",
  "POST /api/sounds/:sound_id/artwork",
  "DELETE /api/sounds/:sound_id/artwork",
  "GET /api/stories",
  "POST /api/stories",
  "POST /api/stories/from-sound",
  "GET /api/stories/:story_id",
  "PATCH /api/stories/:story_id",
  "DELETE /api/stories/:story_id",
  "GET /api/stories/:story_id/events",
  "POST /api/stories/:story_id/studio/replies/:request_id",
  "POST /api/stories/:story_id/export",
  "GET /api/stories/:story_id/tracks",
  "PATCH /api/stories/:story_id/tracks/:track_index",
  "DELETE /api/stories/:story_id/tracks/:track_index",
  // The reference video: one story's own file in the data directory, imported
  // and served by the same server. No host path, no download, no model.
  "POST /api/stories/:story_id/video",
  "GET /api/stories/:story_id/video",
  "PATCH /api/stories/:story_id/video",
  "DELETE /api/stories/:story_id/video",
  "POST /api/stories/:story_id/video/sprite",
  "GET /api/stories/:story_id/video/sprite",
  "POST /api/stories/:story_id/video/export",
  "GET /api/stories/:story_id/video/export",
  "GET /api/stories/:story_id/segments",
  "POST /api/stories/:story_id/segments",
  "PUT /api/stories/:story_id/segments/reorder",
  "PATCH /api/stories/:story_id/segments/:segment_id",
  "DELETE /api/stories/:story_id/segments/:segment_id",
  "POST /api/stories/:story_id/segments/:segment_id/generate",
  "POST /api/stories/:story_id/segments/:segment_id/split",
  "POST /api/studio/command",
  "POST /api/repaint",
  "POST /api/render",
  "POST /api/music/plan",
  "POST /api/music/score",
  "POST /api/music/score/from-audio",
  "POST /api/convert",
  "GET /api/conversations",
  "POST /api/conversations",
  "GET /api/conversations/:conversation_id",
  "PATCH /api/conversations/:conversation_id",
  "DELETE /api/conversations/:conversation_id",
  "GET /api/conversations/:conversation_id/entries",
  "POST /api/conversations/:conversation_id/entries",
  "GET /api/capabilities",
  "GET /api/jobs",
  "GET /api/jobs/:job_id",
  "POST /api/jobs/:job_id/cancel",
  "GET /api/jobs/:job_id/events",
  "GET /api/tags",
  "POST /api/transcribe",
  "GET /api/calls/status",
  "GET /api/calls/voices",
  "GET /api/calls/history",
  "POST /api/calls/:id/heartbeat",
  "POST /api/calls/:id/character",
  "DELETE /api/calls/:id",
  "GET /api/characters",
  "POST /api/characters",
  "GET /api/characters/:id",
  "PATCH /api/characters/:id",
  "DELETE /api/characters/:id",
  "GET /api/characters/:id/portrait",
  "GET /api/voices",
  "POST /api/voices",
  "POST /api/voices/upload",
  "POST /api/voices/import",
  "POST /api/voices/import-builtin",
  // Designing a voice from words runs a local model but writes nothing
  // outside the library; like /api/speak it stays open.
  "POST /api/voices/design/preview",
  "GET /api/voices/design/preview/:preview_id",
  "POST /api/voices/design",
  "GET /api/voices/:voice_id",
  "PATCH /api/voices/:voice_id",
  "DELETE /api/voices/:voice_id",
  "POST /api/voices/:voice_id/samples",
  "DELETE /api/voices/:voice_id/samples/:sample_id",
  "GET /api/voices/:voice_id/export",
  "POST /api/voices/:voice_id/artwork",
  "DELETE /api/voices/:voice_id/artwork",
  "GET /api/projects",
  "POST /api/projects",
  "PATCH /api/projects/:project_id",
  "DELETE /api/projects/:project_id",
  "GET /api/profiles",
  "PATCH /api/profiles/:id",
  "POST /api/profiles/:id/activate",
  "GET /api/update",
  "GET /api/update/versions",
  "GET /api/llm/status",
  "POST /api/enhance",
  "POST /api/enhance/lyrics",
  "GET /artwork/:filename",
  "GET /files/:filename",
  "POST /v1/audio/speech",
  "POST /v1/audio/transcriptions",
  "GET /v1/models",
  "GET /v1/audio/voices",
  "POST /mcp",
  "GET /mcp",
  "DELETE /mcp",
  "POST /mcp/",
  "GET /mcp/",
  "DELETE /mcp/",
];

/**
 * The capability a request needs that this server has turned off, or null.
 * `route` is the matched pattern, not the URL. HEAD is checked as GET.
 */
export function refusedBy(caps: Capabilities, method: string, route: string | undefined): CapabilityKey | null {
  if (route === undefined) return null;
  const cap = GUARDED_ROUTES[`${method === "HEAD" ? "GET" : method} ${route}`];
  return cap && !caps[cap] ? cap : null;
}

/** `caps` is read per request: switching setup changes what is allowed. */
export function registerCapabilityGuards(app: FastifyInstance, caps: () => Capabilities): void {
  // onRequest runs after routing, so the matched pattern is already known and
  // nothing (body parsing included) happens for a refused request.
  app.addHook("onRequest", async (request, reply) => {
    if (refusedBy(caps(), request.method, request.routeOptions.url)) {
      return reply.code(403).send({ detail: "This server doesn't allow that." });
    }
  });
}
