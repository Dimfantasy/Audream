/**
 * Settings → Updates: the one page where a build's own release feed, its
 * installer and the copies of older versions meet.
 *
 * Three things are deliberately *not* here:
 *
 *   - Nothing is scanned. The app does not go looking through its own program
 *     files to guess what the user changed; that is their business, and a
 *     program that inventories its own installation to compare it against a
 *     manifest reads as spyware even when it is only being helpful.
 *   - Nothing updates by itself. A new version is a dot on 设置 and a page;
 *     downloading takes a click, and the click says what will be replaced.
 *   - Nothing is decided for the user. The prompt offers the honest choices —
 *     download it, let an agent migrate a customised install, or stay put —
 *     and says the consequence of each in one line.
 *
 * What it *does* do is make a slow, mirrored download visible (percentage,
 * speed, time left, pause), and keep the way back: the installer copies the
 * old `app\` into `data/versions/` before replacing it, and this page lists
 * those copies with a Restore button.
 */

import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatRelative } from "@/lib/format";
import { ChevronDownIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";
import {
  useCheckForUpdate,
  useDownloadUpdate,
  useInstallUpdate,
  useInstalledVersions,
  usePauseUpdateDownload,
  useRollbackUpdate,
  useSettings,
  useUpdateSettings,
  useUpdateStatus,
} from "@/lib/queries";
import type { ChangelogEntry, UpdateStatus } from "@/lib/api";
import { useUiPrefs } from "@/lib/ui-prefs";

/** The switch itself: what the setting is, and the one thing that turns it off. */
export function UpdateCheckSwitch() {
  const { data: settings } = useSettings();
  const { data: status } = useUpdateStatus();
  const update = useUpdateSettings();
  if (!settings) return null;
  const forcedOff = status?.disabled_by === "env";
  const unavailable = status?.disabled_by === "repo";
  return (
    <Switch
      id="update-check"
      checked={settings.update_check && !forcedOff && !unavailable}
      disabled={forcedOff || unavailable}
      onCheckedChange={(checked) => update.mutate({ update_check: checked })}
    />
  );
}

function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function fmtLeft(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** What the page tells an agent to read: the diff, the two folders, the check. */
export function migrationText(status: UpdateStatus, installDir: string | null): string {
  const root = installDir ?? "<install folder>";
  const lines = [
    `You are migrating a customised Audream install in ${root}.`,
    `Version: ${status.current} → ${status.latest ?? "newest"}. Program folder: ${root}\\app; data folder: ${root}\\data.`,
    "",
    "The update already replaced the program folder. `data` was not touched, and the previous",
    `program folder was kept as a full copy under ${root}\\data\\versions\\.`,
  ];
  if (status.compare_url) {
    lines.push(
      "",
      "What this release changed (read this, do not guess from the release notes):",
      status.compare_url,
    );
  }
  if (status.repo) lines.push(`Source repository: https://github.com/${status.repo}`);
  lines.push(
    "",
    "The person using this install may have edited files inside the program folder",
    "(interface text in `app\\server\\web\\i18n`, compiled server code in `app\\server\\dist`,",
    "sources in `app\\server\\src`, …). Compare the copy under `data\\versions\\` with the",
    "same files in the new version to find those edits, then apply them again on top of the",
    "new version: keep the new version's behaviour, and do not undo its changes.",
    "",
    "Verify when you are done: restart the app, then",
    `  curl -H "X-Audream: 1" http://127.0.0.1:17495/api/health`,
    "must answer 200, the window must open, and the version on this page must still be",
    `${status.latest ?? "the new one"}.`,
  );
  if (status.notes) {
    lines.push("", "Release notes, as published:", status.notes.trim());
  }
  return lines.join("\n");
}

export function UpdateCheckDetails() {
  const { data: status } = useUpdateStatus();
  const { data: settings } = useSettings();
  const check = useCheckForUpdate();
  const download = useDownloadUpdate();
  const pause = usePauseUpdateDownload();
  const install = useInstallUpdate();
  const rollback = useRollbackUpdate();
  const versions = useInstalledVersions(Boolean(status));
  const saveSettings = useUpdateSettings();

  const [noticeOpen, setNoticeOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [repo, setRepo] = useState<string | null>(null);

  const installer = status?.installer;
  const prompt = useMemo(() => (status ? migrationText(status, status.install_dir) : ""), [status]);

  if (!status) return null;

  const busy = installer?.phase === "downloading" || installer?.phase === "installing";
  const pct = installer && installer.total > 0 ? Math.min(100, (installer.done / installer.total) * 100) : 0;
  const left =
    installer && installer.bytesPerSecond > 0 && installer.total > installer.done
      ? (installer.total - installer.done) / installer.bytesPerSecond
      : null;

  const repoValue = repo ?? settings?.update_repo ?? status.repo ?? "";

  return (
    <div className="space-y-3">
      {status.disabled_by === "env" && (
        <p className="text-muted-foreground text-xs">
          Turned off by AUDREAM_UPDATE_CHECK=0 in this server's environment.
        </p>
      )}

      {/* Where the feed comes from. A build ships with this filled in; it is a
          field rather than a constant so a fork or a mirror can point it
          somewhere else without code. */}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Update source"
          className="h-8 w-64 font-mono text-xs"
          placeholder="owner/repo"
          value={repoValue}
          onChange={(event) => setRepo(event.target.value)}
          onBlur={() => {
            if (repo === null) return;
            const next = repo.trim();
            setRepo(null);
            saveSettings.mutate({ update_repo: next });
          }}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={check.isPending || !status.enabled}
          onClick={() => check.mutate()}
        >
          {check.isPending ? "Checking…" : "Check now"}
        </Button>
        {status.checked_at && (
          <span className="text-muted-foreground text-xs">Checked {formatRelative(status.checked_at)}.</span>
        )}
      </div>

      {status.disabled_by === "repo" && (
        <p className="text-muted-foreground text-xs">
          This build has no update source yet. Fill in the GitHub repository above (owner/repo) to
          let it look for releases.
        </p>
      )}

      {status.enabled && (
        <div className="space-y-2">
          <p className="text-sm">
            {status.available ? (
              <>
                Audream <span className="font-medium">{status.latest}</span> is available. You have{" "}
                {status.current}.
              </>
            ) : status.latest ? (
              <>{`You are on the latest version (${status.current}).`}</>
            ) : (
              <span className="text-muted-foreground">
                {status.error ? "The last check did not go through." : "Not checked yet."}
              </span>
            )}
          </p>

          <Changelog
            pending={status.available ? status.notes : null}
            pendingZh={status.available ? status.notes_zh : null}
            pendingVersion={status.latest}
            history={status.changelog ?? []}
          />

          {installer && installer.phase !== "idle" && (
            <div className="space-y-1.5">
              <Progress value={pct} className="h-1.5" />
              <div className="text-muted-foreground flex items-center justify-between text-xs">
                <span>
                  {installer.phase === "downloading" &&
                    `${Math.round(pct)}% · ${fmtBytes(installer.bytesPerSecond)}/s${left ? ` · ${fmtLeft(left)} left` : ""}`}
                  {installer.phase === "paused" && "Paused — pick up where it stopped."}
                  {installer.phase === "ready" && "Downloaded and verified."}
                  {installer.phase === "installing" && "Installing — the app will close and reopen."}
                  {installer.phase === "failed" && (installer.error ?? "The download failed.")}
                </span>
                <span>{installer.total > 0 ? fmtBytes(installer.total) : ""}</span>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {status.available && installer?.phase !== "ready" && installer?.phase !== "installing" && (
              <Button
                size="sm"
                disabled={busy || !installer?.supported}
                onClick={() => setNoticeOpen(true)}
              >
                {installer?.phase === "paused" ? "Resume download" : "Download and install"}
              </Button>
            )}
            {installer?.phase === "downloading" && (
              <Button variant="outline" size="sm" onClick={() => pause.mutate()}>
                Pause
              </Button>
            )}
            {installer?.phase === "ready" && (
              <Button
                size="sm"
                onClick={() =>
                  install.mutate(undefined, {
                    onSuccess: (result) => {
                      if (!result.started) toast.error("The installer could not start.");
                    },
                  })
                }
              >
                Restart and install
              </Button>
            )}
            {installer?.phase === "failed" && (
              <Button variant="outline" size="sm" onClick={() => download.mutate()}>
                Try again
              </Button>
            )}
            {installer && !installer.supported && (
              <span className="text-muted-foreground text-xs">
                This build cannot install itself; use the release page.
              </span>
            )}
            {status.url && (
              <a
                href={status.url}
                target="_blank"
                rel="noreferrer noopener"
                className="text-xs underline underline-offset-4"
              >
                Release page
              </a>
            )}
          </div>
        </div>
      )}

      {/* The way back: full copies the installer kept before each update. */}
      {versions.data && versions.data.versions.length > 0 && (
        <div className="space-y-1.5 border-t pt-3">
          <p className="text-xs font-medium">Previous versions</p>
          <ul className="space-y-1">
            {versions.data.versions.map((entry) => (
              <li key={entry.stamp} className="flex items-center justify-between gap-3 text-xs">
                <span className="text-muted-foreground">
                  {entry.version ?? entry.stamp}
                  {entry.created_at ? ` · ${formatRelative(entry.created_at)}` : ""} · {fmtBytes(entry.bytes)}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => setRestoring(entry.stamp)}
                >
                  Restore
                </Button>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-[11px] leading-relaxed">
            Restoring puts the old program back and restarts. Your sounds, settings and models are
            not touched.
          </p>
        </div>
      )}

      <div className="text-muted-foreground space-y-2 border-t pt-3 text-xs leading-relaxed">
        <p>
          <span className="text-foreground font-medium">What it sends.</span> One request for a small
          JSON file that names the newest version
          {status.endpoint ? (
            <>
              , through <span className="font-mono">{hostOf(status.endpoint)}</span>
            </>
          ) : null}
          . No account, no install ID, no cookies, and nothing about your sounds, prompts or files.
        </p>
      </div>

      {/* The three-way choice. Nothing here is automatic; every button says
          what it will do in its own label. */}
      <Dialog open={noticeOpen} onOpenChange={setNoticeOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Install Audream {status.latest}?</DialogTitle>
            <DialogDescription>
              Updating replaces the whole program folder (
              <code className="font-mono text-[11px]">
                {`${status.install_dir ?? "the app folder"}\\app`}
              </code>
              ), so anything you changed in there — interface text, patched files, edited sources —
              is reset. Your sounds, settings and models live in the data folder and are kept.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Button
              variant="outline"
              className="justify-start"
              onClick={() => {
                setNoticeOpen(false);
                setCopyOpen(true);
              }}
            >
              Let an agent migrate my changes
            </Button>
            <p className="text-muted-foreground -mt-1 pl-1 text-[11px] leading-relaxed">
              Copies a prompt that tells an agent what this release changed and where your old
              program files were kept, so it can put your edits back afterwards.
            </p>
            <Button
              className="justify-start"
              onClick={() => {
                setNoticeOpen(false);
                download.mutate();
              }}
            >
              Update
            </Button>
            <Button variant="ghost" className="justify-start" onClick={() => setNoticeOpen(false)}>
              Cancel
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={copyOpen} onOpenChange={setCopyOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Prompt for an agent</DialogTitle>
            <DialogDescription>
              Copy this into the agent of your choice. It will read what the release changed and put
              your edits back on top of the new version.
            </DialogDescription>
          </DialogHeader>
          <Textarea readOnly value={prompt} rows={14} className="font-mono text-[11px]" />
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setCopyOpen(false)}>
              Close
            </Button>
            <Button
              onClick={() => {
                void navigator.clipboard
                  .writeText(prompt)
                  .then(() => toast.success("Prompt copied"))
                  .catch(() => toast.error("Could not copy — select the text instead."));
              }}
            >
              Copy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={restoring !== null} onOpenChange={(open) => !open && setRestoring(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Restore this version?</DialogTitle>
            <DialogDescription>
              The app closes, the old program folder is put back, and the app reopens. Data is not
              rolled back — if a newer version changed the database, the old one may not read it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setRestoring(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                const stamp = restoring;
                setRestoring(null);
                if (!stamp) return;
                rollback.mutate(stamp, {
                  onSuccess: (result) => {
                    if (result.started) toast.success("Restoring — the app will reopen.");
                    else toast.error("That backup is not there any more.");
                  },
                });
              }}
            >
              Restore
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <p className="text-muted-foreground hidden text-[11px]">Keep the app open while it downloads.</p>
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}


/**
 * The release history, as rows rather than as prose.
 *
 * A version that is available but not installed is one more row at the top,
 * tinted — not a separate panel, not a second scroll box. Every row is a line
 * until you open it, and only one row is open at a time: five versions read as
 * a list of names, and the one you care about takes up the space.
 */
function Changelog({
  pending,
  pendingZh,
  pendingVersion,
  history,
}: {
  pending: string | null;
  pendingZh: string | null;
  pendingVersion: string | null;
  history: ChangelogEntry[];
}) {
  // The notes are prose, not interface strings, so the Chinese layer skips them
  // (see `data-i18n-skip` below) and the language is picked here instead: the
  // Chinese changelog when the interface is Chinese and the release has one.
  const chinese = useUiPrefs((state) => state.lang) === "zh";
  const pendingText = (chinese && pendingZh) || pending;
  const pendingNotes = pendingText ? splitNotes(pendingText) : [];
  const [openVersion, setOpenVersion] = useState<string | null>(
    pendingNotes.length > 0 ? pendingVersion : null,
  );
  if (pendingNotes.length === 0 && history.length === 0) return null;
  const toggle = (version: string) =>
    setOpenVersion((current) => (current === version ? null : version));
  // The available version is shown as its own row above; once the release's
  // changelog has been fetched it is in `history` too, so drop it there or the
  // page lists 0.6.9 twice ("new" and dated). Only while that row is actually
  // drawn: when the build is already current there is no row above, and
  // filtering unconditionally hid the version this install is running.
  const past =
    pendingNotes.length > 0 && pendingVersion
      ? history.filter((entry) => entry.version !== pendingVersion)
      : history;
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground text-xs font-medium">Changelog</p>
      <div className="border-border/60 rounded-lg border">
        {pendingNotes.length > 0 && (
          <VersionRow
            version={pendingVersion ?? ""}
            date={null}
            notes={pendingNotes}
            pending
            open={openVersion === pendingVersion}
            onToggle={() => toggle(pendingVersion ?? "")}
          />
        )}
        {past.map((entry) => (
          <VersionRow
            key={entry.version}
            version={entry.version}
            date={entry.date}
            notes={chinese && entry.notes_zh ? entry.notes_zh : entry.notes}
            open={openVersion === entry.version}
            onToggle={() => toggle(entry.version)}
          />
        ))}
      </div>
    </div>
  );
}

function VersionRow({
  version,
  date,
  notes,
  pending = false,
  open,
  onToggle,
}: {
  version: string;
  date: string | null;
  notes: string[];
  /** A version this build does not have yet: the row the page is about. */
  pending?: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      className={cn(
        "border-border/60 border-t first:border-t-0",
        pending && "bg-accent/30",
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left"
      >
        <span className="text-xs font-medium tabular-nums">{version}</span>
        {pending && (
          <span className="bg-(--accent-strong) text-(--accent-on) rounded-full px-1.5 py-0.5 text-[10px] leading-none">
            New
          </span>
        )}
        {date && <span className="text-muted-foreground text-[11px] tabular-nums">{date}</span>}
        <ChevronDownIcon
          className={cn(
            "text-muted-foreground ms-auto size-3.5 shrink-0 transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <ul data-i18n-skip className="space-y-1.5 px-2.5 pb-2.5">
          {notes.map((note, index) => (
            <li key={index} className="text-muted-foreground text-xs leading-relaxed">
              {withBold(plainMarkdown(note))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** "**Fixed.** The thing." → a bold run and a plain one. */
function withBold(text: string) {
  return text.split("**").map((part, index) =>
    index % 2 === 1 ? (
      <strong key={index} className="text-foreground font-medium">
        {part}
      </strong>
    ) : (
      <span key={index}>{part}</span>
    ),
  );
}

/** A link in a release note reads as its text: the page already has one link. */
function plainMarkdown(text: string): string {
  return text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

/** One note per line, bullets and group headings ("### Fixed") stripped. */
function splitNotes(text: string): string[] {
  return text
    .split(/\r?\n+/)
    .map((line) => line.replace(/^[-*]\s+/, "").trim())
    .filter((line) => line !== "" && !/^#{1,6}\s/.test(line));
}
