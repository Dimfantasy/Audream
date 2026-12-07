/**
 * One failure taxonomy for everything that can go wrong on the way to a
 * sound: a generation, a model load, a download, a runtime that will not
 * start.
 *
 * `classify()` turns the text of an error into a stable topic, and
 * `buildFailure()` turns an error into the structured `Failure` the UI
 * renders as a card: a title that says what happened, a hint that says why,
 * what to do and what is kept, up to two fixes that link into the app, and
 * the raw text under Details. Rules are ordered most-specific first, and
 * each matches on the message rather than the exception type, because the
 * same cause reaches us as a `ModelError`, a `DownloadError`, a Node errno
 * or an audio.cpp stderr tail depending on where it surfaced.
 *
 * The hints are written for a person, with the wrong diagnosis ruled out
 * where it is common ("this is VRAM, not system RAM"), and never promise
 * more than the server knows.
 */

import type { Failure, FailureFix, FailureTopic } from "./schemas.js";

export type { Failure, FailureFix, FailureTopic };

/** Fixes reused by several topics. The `to` is an app route. */
const FIX = {
  models: { label: "Open Models", to: "/models" },
  smallerModel: { label: "Pick a smaller model", to: "/models" },
  downloadModel: { label: "Download it in Models", to: "/models" },
  installRuntime: { label: "Install the runtime in Models", to: "/models" },
  storage: { label: "Check storage in Settings", to: "/settings" },
  hfToken: { label: "Add a Hugging Face token in Settings", to: "/settings" },
  activity: { label: "See the server log", to: "/activity" },
} satisfies Record<string, FailureFix>;

interface Rule {
  topic: FailureTopic;
  /** Every pattern must match (an AND), so a rule can require both "out of
   *  memory" and a GPU word without one swallowing the host-memory case. */
  all: RegExp[];
  /**
   * Which half of the work this rule describes, when the same text can come
   * from either. `"download"` is the server talking to the internet;
   * `"run"` is the server talking to the engine on this machine.
   *
   * `fetch failed` is the reason this exists: undici says exactly that when a
   * download cannot reach Hugging Face **and** when the local audio.cpp server
   * accepts a request and never answers. The first is a network problem and
   * the second is usually a model too big for the card, so telling them apart
   * is the difference between "check your VPN" and "pick Q8_0".
   */
  stage?: "download" | "run";
  title: string;
  hint: string;
  fixes: FailureFix[];
  /** A retry with nothing changed would fail the same way. */
  terminal: boolean;
}

/** Job phases that are about a transfer, and the ones that are about a render.
 *  `downloading` contains `load`, so the download test runs first and a
 *  transfer is never read as a render that died while loading weights. */
const DOWNLOAD_STAGE = /download|status|install|fetch/i;
const RUN_STAGE = /generat|load|transcrib|listen|encod|separat|render|score|mix|preview/i;

const RULES: Rule[] = [
  {
    topic: "paging_file",
    all: [/(?:error|winerror|os error)\s*1455|paging file/i],
    title: "Windows could not map the model into memory",
    hint:
      "Windows error 1455: the paging file is too small to map a model this size, " +
      "even with RAM to spare. Let Windows manage the paging file size, or set it " +
      "to a few GB more than the model, then try again. Nothing on disk changed.",
    fixes: [FIX.smallerModel],
    terminal: true,
  },
  {
    topic: "gpu_oom",
    all: [
      /out of memory|OutOfMemory|cudaMalloc|CUDA_ERROR_OUT_OF_MEMORY|OutOfDeviceMemory|alloc_buffer/i,
      /cuda|gpu|vram|vk::|vulkan|device|ggml/i,
    ],
    title: "The GPU ran out of memory",
    hint:
      "This is video memory, not system RAM. A shorter duration, fewer steps or " +
      "variations, or a smaller model fits; closing other programs that use the GPU " +
      "frees some. Everything already in the library is kept.",
    fixes: [FIX.smallerModel],
    terminal: false,
  },
  {
    topic: "host_memory",
    all: [
      /bad_alloc|ERR_MEMORY_ALLOCATION_FAILED|Cannot allocate memory|ENOMEM|not enough memory|WinError 8\b|out of memory/i,
    ],
    title: "The machine ran out of system memory",
    hint:
      "This is RAM, not the GPU. Close other programs or pick a smaller model; on " +
      "Windows a larger paging file also helps. The request itself was fine.",
    fixes: [FIX.smallerModel],
    terminal: false,
  },
  {
    topic: "backend_mismatch",
    all: [/insufficient driver|cudaErrorInsufficientDriver|no CUDA-capable device|driver version is insufficient/i],
    title: "The CUDA runtime cannot use this GPU driver",
    hint:
      "The CUDA build of audio.cpp needs a newer NVIDIA driver than the one installed. " +
      "Update the driver, or install the CPU or Vulkan runtime instead. Models and " +
      "sounds are untouched.",
    fixes: [FIX.installRuntime],
    terminal: true,
  },
  {
    topic: "runtime_missing",
    all: [
      /audiocpp_cli (disappeared|not found|is missing)|Could not run audio\.cpp|spawn .*ENOENT|runtime (is )?(missing|not installed)|no audio\.cpp runtime/i,
    ],
    title: "The audio.cpp runtime is missing or cannot start",
    hint:
      "Every model runs through audio.cpp, and this server has no working copy of it. " +
      "Install it from Models (it is a one-off download). Your sounds and settings " +
      "are not affected.",
    fixes: [FIX.installRuntime],
    terminal: true,
  },
  {
    topic: "disk_full",
    all: [/ENOSPC|no space left|not enough space on the disk|not enough disk space|WinError 112\b|disk (is )?full/i],
    title: "There is not enough disk space",
    hint:
      "There is not enough room for the file on the drive it is written to. Free " +
      "space there, or move the models folder to another drive, then try again. " +
      "The sizes involved are under Details.",
    fixes: [FIX.storage],
    terminal: true,
  },
  {
    topic: "hf_gated",
    all: [/gated|awaiting a review|\b40[13]\b/i, /hugging ?face|hf_repo|huggingface\.co|licence|license|token/i],
    title: "Hugging Face refused the download",
    hint:
      "This model is gated, or the request carried no token for it. Accept the " +
      "licence on the model's Hugging Face page with your account, add an access token " +
      "in Settings, then download again. Nothing was written.",
    fixes: [FIX.hfToken, FIX.models],
    terminal: true,
  },
  {
    topic: "download_stalled",
    all: [/stalled|no data for \d+s/i],
    title: "The download stopped receiving data",
    hint:
      "The connection went quiet for too long, more than once. What arrived is " +
      "kept, so a retry continues from there. Check the network, a VPN or a proxy " +
      "first.",
    fixes: [FIX.models],
    terminal: false,
  },
  {
    topic: "download_truncated",
    all: [/ended early|cut short|bytes, expected|got \d+ of \d+ bytes|download is incomplete/i],
    title: "The download ended before the whole file arrived",
    hint:
      "Fewer bytes came back than the server declared, or the size did not match. " +
      "A retry continues from what arrived where it can; if it keeps happening the " +
      "file upstream may have changed and the catalog entry needs a look.",
    fixes: [FIX.models],
    terminal: false,
  },
  {
    topic: "engine_unresponsive",
    // A generation talks to the audio.cpp server on this machine, not to the
    // internet. Undici reports a dead local request as `fetch failed` after its
    // five-minute header timeout, which is the same text a download gets when
    // Hugging Face is unreachable 鈥?and the two need opposite advice. Measured
    // on this machine: MiniMax Music 3 selected at BF16 (28.5 GB of weights on
    // a 16 GB card) produced exactly this, twice, at 5 min 03 s.
    stage: "run",
    all: [/fetch failed|headers timeout|socket hang up|other side closed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|no response/i],
    title: "The engine stopped answering",
    hint:
      "The request reached the engine and nothing came back before the five-minute " +
      "limit, so this is not a take that failed to render 鈥?it is one that never " +
      "started. The usual cause is a model bigger than the card: MiniMax Music 3 at " +
      "BF16 is about 29 GB of weights, and on a 16 GB card the engine never finishes " +
      "loading. Pick a smaller precision in Models (Q8_0 or Q4_0 for MiniMax), then " +
      "try again. If the model fits, the log under Activity has what the engine said " +
      "before it went quiet.",
    fixes: [FIX.models, FIX.activity],
    terminal: false,
  },
  {
    topic: "hf_unreachable",
    all: [/Could not reach|fetch failed|socket hang up|other side closed|headers timeout|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|certificate|TLS|SSL/i],
    title: "The server could not reach huggingface.co",
    hint:
      "No bytes were downloaded. Check the network, a VPN or a proxy, then try " +
      "again. Models already on disk keep working offline.",
    fixes: [FIX.models],
    terminal: false,
  },
  {
    topic: "model_not_installed",
    all: [/not downloaded|isn'?t installed|Download the weights first|no file matching|has no weights/i],
    title: "The model's weights are not on this machine",
    hint:
      "The request was fine, but there is nothing to run it with yet. Download the " +
      "model from Models and try again.",
    fixes: [FIX.downloadModel],
    terminal: true,
  },
  {
    topic: "model_file_corrupt",
    all: [/gguf|model file|tensor|magic|header/i, /invalid|corrupt|bad|failed to (read|load|open)|unexpected end|truncated/i],
    title: "The model file could not be read",
    hint:
      "audio.cpp opened the weights and could not make sense of them, which usually " +
      "means the download was cut short. Delete the model in Models and download it " +
      "again; sounds made with it before are kept.",
    fixes: [FIX.models],
    terminal: true,
  },
  {
    topic: "timeout",
    all: [/did not finish within|timed out/i],
    title: "audio.cpp did not finish in time",
    hint:
      "A long duration, many steps or rendering on the CPU can take longer than the " +
      "limit. Try a shorter duration or fewer steps, or a lighter model.",
    fixes: [FIX.smallerModel],
    terminal: false,
  },
  {
    topic: "no_audio",
    all: [/wrote no audio|produced no stems|wrote no stems|exited with code/i],
    title: "audio.cpp ran but produced nothing",
    hint:
      "The runtime exited without writing a file. The tail of its output is under " +
      "Details and usually names the cause: a prompt this model cannot take, a " +
      "weights file that did not finish downloading, or a runtime built for other " +
      "hardware.",
    fixes: [FIX.activity, FIX.models],
    terminal: false,
  },
  {
    topic: "no_source_stream",
    // Raised by the native extend (see `renderNativeExtend`): the take was
    // never sung from a stream this install kept, so there is nothing to go on
    // singing from. Matched on the message because the remedy is not a retry 鈥?
    // it is "make a take that has one".
    all: [/has no stream to continue from/i],
    title: "This take cannot be continued",
    hint:
      "A continuation goes on from the stream the take was sung from, and only " +
      "yue2.cpp keeps one 鈥?for takes it rendered itself. Render this take again " +
      "on yue2.cpp, then extend the new one. Extending on ACE-Step works on any " +
      "take: it writes new music past the end instead of continuing the same one.",
    fixes: [],
    terminal: true,
  },
  {
    topic: "queue_full",
    all: [/queue is full|too many jobs/i],
    title: "The queue is full",
    hint: "Nothing was wrong with the request; there is no room for it this second. Wait for a job to finish and try again.",
    fixes: [FIX.activity],
    terminal: false,
  },
  {
    topic: "voice_transcript_missing",
    // Fish Audio, BreezeTTS, FireRedTTS3 and OmniVoice all refuse 鈥?or quietly
    // degrade 鈥?when a cloned voice's reference clip arrives without its
    // transcript. The remedy is not a retry: the words have to be entered once.
    all: [/requires reference_text|needs a Reference Transcript/i],
    title: "This voice has no reference transcript",
    hint:
      "A cloned voice is read from its reference clip, and these models also need " +
      "the words spoken in that clip 鈥?without them the engine refuses the read. " +
      "Open the voice in the voice library, edit it, and type exactly what the " +
      "reference clip says. Nothing else about the voice changes.",
    fixes: [],
    terminal: true,
  },
  {
    topic: "instruct_rejected",
    // audio.cpp parses `instruct` against a per-family list and names every word
    // it did not know: OmniVoice's is a closed vocabulary, so a sentence written
    // for another family fails here.
    all: [/unsupported .{0,40}instruct items|conflicting .{0,40}instruct items/i],
    title: "The model does not take this delivery instruction",
    hint:
      "This family reads the delivery instruction as words from its own list, " +
      "not as a sentence. Pick from the card's own choices instead of typing a " +
      "phrase written for another model.",
    fixes: [],
    terminal: true,
  },
  {
    topic: "engine_refused",
    all: [/could not run this request/i],
    title: "audio.cpp refused this request",
    hint:
      "The engine read the request and said no, naming what it did not accept. " +
      "Its own words are under Details 鈥?usually a value a model does not take, or " +
      "a file it expects that is not there.",
    fixes: [],
    terminal: false,
  },
];

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/** The text of anything thrown, with terminal colour codes removed. */
export function failureText(exc: unknown): string {
  const raw =
    exc instanceof Error
      ? exc.message
      : typeof exc === "string"
        ? exc
        : exc === undefined || exc === null
          ? ""
          : String(exc);
  return raw.replace(ANSI, "").trim();
}

/** The topic for an error or its text, or null when nothing matches. */
export function classify(exc: unknown, stage?: string | null): FailureTopic | null {
  const text = failureText(exc);
  if (!text) return null;
  const downloading = stage != null && DOWNLOAD_STAGE.test(stage);
  // Not "also a run stage": a download is never a render, whatever its name.
  const running = !downloading && stage != null && RUN_STAGE.test(stage);
  for (const rule of RULES) {
    // A stage-tagged rule only applies in its own half of the work; see the
    // note on `Rule.stage`. Untagged rules are about the error text alone.
    if (rule.stage === "download" && !downloading) continue;
    if (rule.stage === "run" && !running) continue;
    if (rule.all.every((re) => re.test(text))) return rule.topic;
  }
  return null;
}

/** The structured failure for anything thrown. Unclassified errors still get
 *  a card, but not the raw engine text as its title: the engine answers in
 *  English, and a Chinese interface that opens with a paragraph of it reads as
 *  broken. The title says what happened in words the interface can translate,
 *  and the engine's own sentence stays under Details, where it is still one
 *  click away. */
export function buildFailure(exc: unknown, opts: { stage?: string | null } = {}): Failure {
  const detail = failureText(exc) || (exc instanceof Error ? exc.name : "Unknown error");
  const topic = classify(detail, opts.stage);
  const rule = topic ? RULES.find((r) => r.topic === topic)! : null;
  return {
    topic,
    title: rule ? rule.title : "Something went wrong",
    hint: rule
      ? rule.hint
      : "The engine's own words are under Details. They are not translated, so a " +
        "report can be read by whoever fixes it.",
    fixes: rule ? rule.fixes.slice(0, 2) : [],
    terminal: rule ? rule.terminal : false,
    stage: opts.stage ?? null,
    detail,
  };
}

