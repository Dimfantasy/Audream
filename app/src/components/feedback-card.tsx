/**
 * 设置 → 更新 → 反馈与建议.
 *
 * One form, two kinds of message: 反馈 (something is wrong) and 建议 (something
 * could be better). Submit posts it to whatever endpoint this build is
 * configured with — the server does the posting, so the endpoint's key never
 * reaches the page — and the copy button is the fallback for a machine with no
 * network, or a build with no endpoint.
 *
 * The block that travels is shown before it goes and is what gets copied, so
 * "include diagnostics" is a choice the person can actually read and check.
 * The log's account paths are masked here as well as on the server: a username
 * is not part of the bug.
 */

import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ClipboardCopyIcon, ExternalLinkIcon, SendIcon } from "@/lib/icons";
import { api, type FeedbackReport } from "@/lib/api";
import { useHealth, useModels, useSettings, useUpdateSettings } from "@/lib/queries";
import { cn } from "@/lib/utils";

/** How many log lines travel with a report. Enough for a failed render and the
 *  load before it, short enough to paste. */
const LOG_LINES = 60;

/** `C:\Users\name\…` and its Unix twins, left as `%USERPROFILE%`: the report
 *  needs the shape of the path, never whose it is. */
function redact(line: string): string {
  return line
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, "%USERPROFILE%")
    .replace(/\/Users\/[^\s/"']+/g, "/Users/<user>")
    .replace(/\/home\/[^\s/"']+/g, "/home/<user>");
}

type Kind = "feedback" | "suggestion";

export function FeedbackCard() {
  const { data: health } = useHealth();
  const { data: settings } = useSettings();
  const { data: models } = useModels();
  const save = useUpdateSettings();
  const [kind, setKind] = useState<Kind>("feedback");
  const [text, setText] = useState("");
  const [contact, setContact] = useState("");
  const [include, setInclude] = useState(true);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<false | "build" | "send">(false);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);

  const ready = (models ?? []).filter((m) => m.status === "installed" || m.status === "loaded");
  const address = (settings?.feedback_endpoint ?? "").trim();
  const hasEndpoint = address !== "";

  /** The machine half: what the report says about this computer rather than
   *  about the bug. Sent separately from the person's words so the server can
   *  put them together once, without the heading appearing twice. */
  const collectDiagnostics = async (): Promise<string> => {
    const parts: string[] = [];
    parts.push(`version: ${health?.version ?? "?"}`);
    parts.push(`when: ${new Date().toLocaleString(undefined, { hour12: false })}`);
    parts.push(
      `device: ${[
        health?.device,
        health?.gpu_name,
        health?.vram_total_mb ? `${(health.vram_total_mb / 1024).toFixed(1)} GB VRAM` : null,
      ]
        .filter(Boolean)
        .join(" · ") || "?"}`,
    );
    parts.push(`system: ${navigator.userAgent}`);
    parts.push(`models: ${ready.length} ready / ${(models ?? []).length} installed`);
    if (ready.length) parts.push(`  ${ready.map((m) => m.id).join(", ")}`);
    if (settings) {
      parts.push(
        `settings: device ${settings.device ?? "auto"} · engine ${settings.audiocpp_mode ?? "?"} · ` +
          `assistant ${settings.llm_mode ?? "?"} · score ${settings.score_engine ?? "?"}`,
      );
    }
    if (include) {
      parts.push("", `--- last ${LOG_LINES} log lines ---`);
      try {
        const { lines } = await api.getLogs(LOG_LINES);
        parts.push(...lines.map(redact));
      } catch {
        parts.push("(the log could not be read)");
      }
    }
    return parts.join("\n");
  };

  /** What the person sees and what is copied: their words, how to answer, then
   *  the machine. The same text the server builds when it posts. */
  const build = async (): Promise<string> => {
    const parts = [
      `[Audream ${kind === "suggestion" ? "suggestion" : "feedback"}]`,
      text.trim() || "(no description)",
    ];
    if (contact.trim()) parts.push("", `contact: ${contact.trim()}`);
    parts.push("", await collectDiagnostics());
    return parts.join("\n");
  };

  const prepare = async (): Promise<string | null> => {
    setBusy("build");
    try {
      const block = await build();
      setPreview(block);
      return block;
    } catch {
      toast.error("Could not build the report");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    const block = preview ?? (await prepare());
    if (!block) return;
    try {
      await navigator.clipboard.writeText(block);
      toast.success("Copied. Paste it wherever you like.");
    } catch {
      /* clipboard refused (permissions, insecure context): the preview below
         is selectable, so the text is still reachable. */
      toast.error("Could not copy to the clipboard");
    }
  };

  const send = async () => {
    if (!text.trim()) {
      toast.error("Write what happened first");
      return;
    }
    setBusy("send");
    try {
      const report: FeedbackReport = {
        kind,
        text,
        contact: contact.trim() || undefined,
        include_diagnostics: include,
        diagnostics: include ? await collectDiagnostics() : undefined,
      };
      await api.submitFeedback(report);
      toast.success("Sent. Thank you.");
      setText("");
      setPreview(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send the report");
    } finally {
      setBusy(false);
    }
  };

  const commitEndpoint = () => {
    if (endpoint === null) return;
    if (endpoint.trim() === address) return;
    save.mutate({ feedback_endpoint: endpoint.trim() });
  };
  const commitKey = () => {
    if (key === null) return;
    if (key.trim() === (settings?.feedback_key ?? "")) return;
    save.mutate({ feedback_key: key.trim() });
  };

  const pill = (value: Kind, label: string) => (
    <button
      type="button"
      aria-pressed={kind === value}
      onClick={() => {
        setKind(value);
        setPreview(null);
      }}
      className={cn(
        "h-7 rounded-full border px-3 text-xs font-medium transition-colors",
        kind === value
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border text-muted-foreground hover:text-foreground hover:bg-muted",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        {pill("feedback", "反馈")}
        {pill("suggestion", "建议")}
        <span className="text-muted-foreground ms-1 text-xs">
          {kind === "feedback" ? "哪里不对、怎么复现" : "你希望它变成什么样"}
        </span>
      </div>

      <Textarea
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setPreview(null);
        }}
        placeholder={
          kind === "feedback"
            ? "发生了什么？当时在做什么、用的哪个模型、你期望的结果是什么。"
            : "你希望多一个什么功能，或者哪里用起来别扭？说说你的场景。"
        }
        rows={3}
        className="text-sm"
      />

      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="feedback-contact" className="text-muted-foreground text-xs">
          联系方式（可选）
        </Label>
        <Input
          id="feedback-contact"
          value={contact}
          onChange={(event) => setContact(event.target.value)}
          placeholder="邮箱 / QQ / 微信，方便回复你"
          className="h-7 w-56 text-xs"
        />
      </div>

      <label className="text-muted-foreground flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={include}
          onChange={(event) => {
            setInclude(event.target.checked);
            setPreview(null);
          }}
          className="accent-(--accent-strong) size-3.5"
        />
        附带诊断信息（版本、显卡、模型、最近的日志）
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          className="h-8 gap-1.5"
          disabled={!hasEndpoint || busy !== false}
          onClick={() => void send()}
        >
          <SendIcon className="size-3.5" />
          {busy === "send" ? "发送中…" : "提交"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1.5"
          disabled={busy !== false}
          onClick={() => void copy()}
        >
          <ClipboardCopyIcon className="size-3.5" />
          复制内容
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-8"
          disabled={busy !== false}
          onClick={() => {
            if (preview) setPreview(null);
            else void prepare();
          }}
        >
          {preview ? "收起内容" : "查看将发送的内容"}
        </Button>
      </div>

      {!hasEndpoint && (
        <p className="text-muted-foreground text-xs">
          这个版本还没有配置提交地址，所以「提交」是灰的——先把下面的地址填上，或者用「复制内容」自己发。
        </p>
      )}

      {preview !== null && (
        <pre className="border-border bg-muted/40 max-h-56 overflow-auto rounded-lg border p-2 text-[11px] leading-relaxed whitespace-pre-wrap">
          {preview}
        </pre>
      )}

      <details className="border-border/60 rounded-lg border px-3 py-2">
        <summary className="text-muted-foreground cursor-pointer text-xs">提交地址（维护者设置）</summary>
        <div className="mt-2 space-y-2">
          <div className="space-y-1">
            <Label htmlFor="feedback-endpoint" className="text-muted-foreground text-xs">
              提交地址
            </Label>
            <Input
              id="feedback-endpoint"
              value={endpoint ?? address}
              onChange={(event) => setEndpoint(event.target.value)}
              onBlur={commitEndpoint}
              placeholder="https://api.web3forms.com/submit"
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="feedback-key" className="text-muted-foreground text-xs">
              密钥（可选）
            </Label>
            <Input
              id="feedback-key"
              value={key ?? settings?.feedback_key ?? ""}
              onChange={(event) => setKey(event.target.value)}
              onBlur={commitKey}
              placeholder="服务要求的 access_key，没有就留空"
              className="h-8 text-xs"
            />
          </div>
          <p className="text-muted-foreground text-[11px]">
            提交时这台机器会直接 POST 到这个地址；密钥只存在本地设置里，网页拿不到。留空则只能用「复制内容」。
          </p>
          <a
            href="https://web3forms.com/"
            target="_blank"
            rel="noreferrer noopener"
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[11px] underline underline-offset-2"
          >
            <ExternalLinkIcon className="size-3" />
            web3forms.com（免费额度，邮件直接进邮箱）
          </a>
        </div>
      </details>
    </div>
  );
}
