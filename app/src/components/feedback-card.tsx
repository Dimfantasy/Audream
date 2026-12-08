/**
 * 设置 → 关于 → 反馈.
 *
 * The smallest feedback channel that still reaches someone: the person writes
 * what happened, this copies a fixed-format block — their words, the version,
 * the machine, the models, the tail of the log — and opens the address the
 * maintainer configured. Nothing is posted from here; there is no endpoint to
 * post to and no queue that would send it later. The clipboard is the channel,
 * and the person decides what to paste into the form.
 *
 * That is also why the block is shown before it is copied: "include
 * diagnostics" is a real choice only if it is possible to read what those
 * diagnostics are. The log's own account paths are masked on the way out — a
 * username is not part of the bug.
 */

import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CheckIcon, ClipboardCopyIcon, ExternalLinkIcon } from "@/lib/icons";
import { api } from "@/lib/api";
import { useHealth, useModels, useSettings, useUpdateSettings } from "@/lib/queries";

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

export function FeedbackCard() {
  const { data: health } = useHealth();
  const { data: settings } = useSettings();
  const { data: models } = useModels();
  const save = useUpdateSettings();
  const [note, setNote] = useState("");
  const [include, setInclude] = useState(true);
  const [draftUrl, setDraftUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const url = (draftUrl ?? settings?.feedback_url ?? "").trim();
  const usable = (models ?? []).filter((m) => m.status === "installed" || m.status === "loaded");

  /** The block that gets pasted. Plain text on purpose: a form field, an
   *  issue body and a chat message all take it without formatting. */
  const build = async (): Promise<string> => {
    const parts: string[] = [];
    parts.push("[Audream feedback]");
    parts.push(note.trim() || "(no description)");
    parts.push("");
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
    parts.push(`models: ${usable.length} ready / ${(models ?? []).length} installed`);
    if (usable.length) parts.push(`  ${usable.map((m) => m.id).join(", ")}`);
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

  const prepare = async (): Promise<string | null> => {
    setBusy(true);
    try {
      const text = await build();
      setPreview(text);
      return text;
    } catch {
      toast.error("Could not build the report");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    const text = preview ?? (await prepare());
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied. Paste it into the form.");
    } catch {
      /* clipboard refused (permissions, insecure context): the preview below
         is selectable, so the text is still reachable. */
      toast.error("Could not copy to the clipboard");
    }
  };

  /** Opening the form is a click on an anchor, so the copy has to happen on
   *  the way out rather than after: the page is about to change window. */
  const copyOnWayOut = () => {
    void copy();
  };

  const commitUrl = () => {
    if (draftUrl === null) return;
    const next = draftUrl.trim();
    if (next === (settings?.feedback_url ?? "")) return;
    save.mutate({ feedback_url: next });
  };

  return (
    <div className="space-y-3">
      <p className="text-muted-foreground text-sm">
        Say what happened. The button copies your words with a description of this machine and opens
        the feedback form — nothing is sent from here, and you paste it in yourself.
      </p>

      <Textarea
        value={note}
        onChange={(event) => setNote(event.target.value)}
        placeholder="What happened? What you were doing, which model, and what you expected."
        rows={3}
        className="text-sm"
      />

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
        Include diagnostics (version, GPU, models, the last log lines)
      </label>

      <div className="flex flex-wrap items-center gap-2">
        {url ? (
          <Button asChild size="sm" className="h-8 gap-1.5">
            <a href={url} target="_blank" rel="noreferrer noopener" onClick={copyOnWayOut}>
              <ExternalLinkIcon className="size-3.5" />
              Open the feedback form
            </a>
          </Button>
        ) : (
          <Button size="sm" className="h-8 gap-1.5" disabled>
            <ExternalLinkIcon className="size-3.5" />
            Open the feedback form
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1.5"
          disabled={busy}
          onClick={() => void copy()}
        >
          <ClipboardCopyIcon className="size-3.5" />
          Copy the details
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-8"
          disabled={busy}
          onClick={() => {
            if (preview) setPreview(null);
            else void prepare();
          }}
        >
          {preview ? "Hide what will be sent" : "Show what will be sent"}
        </Button>
      </div>

      {!url && (
        <p className="text-muted-foreground text-xs">
          No feedback address is set, so only copying is available. Put a form, an issue tracker or
          a mailto: link in the field below.
        </p>
      )}

      {preview !== null && (
        <pre className="border-border bg-muted/40 max-h-56 overflow-auto rounded-lg border p-2 text-[11px] leading-relaxed whitespace-pre-wrap">
          {preview}
        </pre>
      )}

      <div className="space-y-1">
        <Label htmlFor="feedback-url" className="text-muted-foreground text-xs">
          Feedback address
        </Label>
        <Input
          id="feedback-url"
          value={url}
          onChange={(event) => setDraftUrl(event.target.value)}
          onBlur={commitUrl}
          placeholder="https://…"
          className="h-8 text-xs"
        />
        <p className="text-muted-foreground text-[11px]">
          Where the button sends people: a form, a tracker, or mailto:.
          Saved when you leave the field.
        </p>
      </div>

      {save.isPending && (
        <p className="text-muted-foreground flex items-center gap-1 text-[11px]">
          <CheckIcon className="size-3" />
          Saving…
        </p>
      )}
    </div>
  );
}
