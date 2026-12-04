/**
 * The Settings page's chrome: search, a sticky section nav, group cards and
 * the one row shape every setting uses.
 *
 * One scrolling page of grouped cards (the Vercel/GitHub shape) rather than
 * one pane per group: half the groups are two or three rows, and the ones
 * people set together are related. The search box filters rows in place, so
 * a match is always shown inside its group card, with the group as context.
 *
 * Each row answers the same four questions in the same places: what is this
 * (label, one line), what is it set to (control, right), did my change take
 * ("Saved", quietly, next to the control), and is it still the default
 * ("Changed", with a reset beside it).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, RotateCcwIcon } from "@/lib/icons";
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
import { api, errorMessage, type SettingsPatch } from "@/lib/api";
import { afterSettingsSaved, qk, useCan } from "@/lib/queries";
import { cn } from "@/lib/utils";

import {
  SETTINGS,
  SETTINGS_GROUPS,
  SETTINGS_PAGES,
  groupPage,
  pageMeta,
  settingAllowed,
  settingMeta,
  settingPage,
} from "@/components/settings-index";

// ------------------------------------------------------------------ context

interface SettingsUi {
  /** False for a row this server doesn't let its user change. */
  allowed: (id: string) => boolean;
  saved: ReadonlySet<string>;
  markSaved: (id: string) => void;
  flash: string | null;
  /** The page on screen — groups belonging to another page stay hidden. */
  page: string;
}

const Ctx = createContext<SettingsUi | null>(null);

function useSettingsUi(): SettingsUi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("Settings rows must sit inside <SettingsLayout>");
  return ctx;
}

/** Shows a row's "Saved" for this long after its change lands. */
const SAVED_MS = 2000;

/**
 * Save a settings patch on behalf of one row.
 *
 * Its own mutation rather than `useUpdateSettings`: that one toasts "Settings
 * saved" for the whole app, and a toast per toggle is noise when the row can
 * say it right where you clicked. Failures still toast — a failure is worth
 * interrupting for.
 */
export function useSettingSave() {
  const qc = useQueryClient();
  const { markSaved } = useSettingsUi();
  const m = useMutation({
    mutationFn: ({ patch }: { id: string; patch: SettingsPatch }) => api.updateSettings(patch),
    onSuccess: (next, { id, patch }) => {
      qc.setQueryData(qk.settings, next);
      afterSettingsSaved(qc, patch);
      markSaved(id);
    },
    onError: (err) => toast.error("Could not save settings", { description: errorMessage(err) }),
  });
  return {
    pending: m.isPending,
    save: (id: string, patch: SettingsPatch, opts?: { onSuccess?: () => void; onError?: () => void }) =>
      m.mutate({ id, patch }, opts),
  };
}

/** For settings stored in the browser: no round trip, but the same "Saved". */
export function useMarkSaved() {
  return useSettingsUi().markSaved;
}

// ------------------------------------------------------------------- layout

export function SettingsLayout({ page, children }: { page: string; children: ReactNode }) {
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set());
  const [flash, setFlash] = useState<string | null>(null);
  const timers = useRef(new Map<string, number>());
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const deepLink = params.get("s");
  const current = pageMeta(page);

  const markSaved = useCallback((id: string) => {
    setSaved((prev) => new Set(prev).add(id));
    const old = timers.current.get(id);
    if (old) window.clearTimeout(old);
    timers.current.set(
      id,
      window.setTimeout(() => {
        setSaved((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }, SAVED_MS),
    );
  }, []);

  // `#/settings/<page>?s=<id>`: a deep link to one row. If that row lives on
  // another page, go there first; either way, then scroll to it and mark it
  // for a moment. Waits a frame so cards that render after settings load are
  // in the DOM.
  useEffect(() => {
    if (!deepLink) return;
    const target = settingPage(deepLink);
    if (target && target !== page) {
      navigate(`/settings/${target}?s=${encodeURIComponent(deepLink)}`, { replace: true });
      return;
    }
    let tries = 0;
    let raf = 0;
    const find = () => {
      const el = document.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(deepLink)}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        setFlash(deepLink);
        window.setTimeout(() => setFlash(null), 2400);
      } else if (tries++ < 60) {
        raf = requestAnimationFrame(find);
      }
    };
    raf = requestAnimationFrame(find);
    return () => cancelAnimationFrame(raf);
  }, [deepLink, page, navigate]);

  const can = useCan();
  const allowed = useCallback((id: string) => settingAllowed(id, can), [can]);
  // Which pages this server has anything for — a page with every row switched
  // off is left out of the list rather than shown empty. Pages that carry
  // their own content (plugins, agents) are always here.
  const pages = SETTINGS_PAGES.filter(
    (p) =>
      // Pages that render their own content rather than rows: they have no
      // setting ids for the check below to find, so they are always listed.
      p.id === "plugins" ||
      p.id === "agents" ||
      p.id === "about" ||
      // The download queue is a live list, not a group of rows.
      p.id === "downloads" ||
      SETTINGS.some((s) => groupPage(s.group) === p.id && allowed(s.id)),
  );

  const ctx = useMemo<SettingsUi>(
    () => ({ allowed, saved, markSaved, flash, page }),
    [allowed, saved, markSaved, flash, page],
  );

  return (
    <Ctx.Provider value={ctx}>
      <div className="mx-auto flex w-full max-w-5xl justify-start gap-8">
        {/* 8rem, not 10: the page list is two words per row and the extra 2rem
            belongs to the cards beside it.

            `top-6` is the page's own `py-6`, so the list is already exactly
            where it pins: with `top-20` it was pushed 56px down the moment it
            could stick, and on a short page (下载, with an empty queue) the
            stretched column clamped it back up — the list visibly jumped when
            switching pages. A sticky offset that matches the resting place has
            no such jump. */}
        <nav aria-label="设置页面" className="hidden w-32 shrink-0 lg:block">
          <div className="sticky top-6 space-y-0.5">
            {pages.map((p) => (
              <Link
                key={p.id}
                to={`/settings/${p.id}`}
                aria-current={p.id === page ? "page" : undefined}
                className={cn(
                  "block rounded-md px-2.5 py-1.5 text-sm transition-colors",
                  p.id === page
                    ? "bg-muted text-foreground font-medium"
                    : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                )}
              >
                {p.title}
              </Link>
            ))}
          </div>
        </nav>

        <div className="w-full min-w-0 max-w-3xl space-y-6">
          {/* Narrow windows: the page list becomes one row of tabs across the
              top, the shape every settings window has. */}
          <div className="-mx-1 flex gap-1 overflow-x-auto pb-1 lg:hidden">
            {pages.map((p) => (
              <Link
                key={p.id}
                to={`/settings/${p.id}`}
                aria-current={p.id === page ? "page" : undefined}
                className={cn(
                  "shrink-0 rounded-full px-3 py-1.5 text-sm whitespace-nowrap transition-colors",
                  p.id === page
                    ? "bg-muted text-foreground font-medium"
                    : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                )}
              >
                {p.title}
              </Link>
            ))}
          </div>

          <header>
            <h1 className="font-display text-2xl">{current.title}</h1>
            <p className="text-muted-foreground text-sm">{current.description}</p>
          </header>

          {children}
        </div>
      </div>
    </Ctx.Provider>
  );
}

// ------------------------------------------------------------------- groups

/** One group card. Hidden on another page, and while searching when none of
 *  its rows match. */
export function SettingsGroup({ id, children }: { id: string; children: ReactNode }) {
  const { allowed, page } = useSettingsUi();
  const group = SETTINGS_GROUPS.find((g) => g.id === id);
  if (!group) throw new Error(`Unknown settings group: ${id}`);
  if (group.page !== page) return null;
  const any = SETTINGS.some((s) => s.group === id && allowed(s.id));
  if (!any) return null;
  return (
    <section id={`group-${id}`} aria-labelledby={`group-${id}-title`} className="scroll-mt-36">
      <div className="mb-2 px-1">
        {/* A short bar of the theme's colour beside each group title: the one
            place in Settings where the colour theme says which section you are
            looking at, without colouring any of the text. */}
        <h2
          id={`group-${id}-title`}
          className={cn(
            "font-display relative pl-3 text-lg uppercase",
            "before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:rounded-full",
            group.danger ? "text-danger before:bg-danger" : "before:bg-(--accent-ink)",
          )}
        >
          {group.title}
        </h2>
        <p className="text-muted-foreground text-xs">{group.description}</p>
      </div>
      <div
        className={cn(
          "bg-card divide-border divide-y overflow-hidden rounded-xl border",
          group.danger ? "border-danger/50" : "border-border",
        )}
      >
        {children}
      </div>
    </section>
  );
}

// --------------------------------------------------------------------- rows

export interface SettingRowProps {
  id: string;
  /** The control, on the right (or below, with `stack`). */
  control?: ReactNode;
  /** Anything under the label: status lines, sub-fields, notes. */
  children?: ReactNode;
  /** Put the control under the text at full width: paths, panels. */
  stack?: boolean;
  /** Differs from its default. Shows "Changed" and, with `onReset`, a reset. */
  modified?: boolean;
  onReset?: () => void;
  /** Label for the control (`htmlFor`). */
  htmlFor?: string;
}

export function SettingRow({ id, control, children, stack, modified, onReset, htmlFor }: SettingRowProps) {
  const { saved, flash, allowed } = useSettingsUi();
  const meta = settingMeta(id);
  if (!allowed(id)) return null;
  const isSaved = saved.has(id);

  const status = (
    <span className="flex min-h-7 items-center gap-1.5">
      {isSaved && (
        <span className="readout text-ok flex items-center gap-1" role="status">
          <CheckIcon className="size-3" aria-hidden="true" />
          Saved
        </span>
      )}
      {modified && !isSaved && (
        <span className="readout text-muted-foreground" title="Differs from the default">
          Changed
        </span>
      )}
      {modified && onReset && (
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          aria-label={`Reset ${meta.label} to default`}
          title="Reset to default"
          onClick={onReset}
        >
          <RotateCcwIcon className="size-3.5" />
        </Button>
      )}
    </span>
  );

  return (
    <div
      data-setting-id={id}
      id={`setting-${id}`}
      className={cn(
        "scroll-mt-40 px-4 py-3 transition-colors duration-700",
        flash === id && "bg-muted ring-ring ring-2 ring-inset",
      )}
    >
      <div
        className={cn(
          "flex min-h-10 flex-col gap-3",
          !stack && "sm:flex-row sm:items-center sm:justify-between",
        )}
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={htmlFor} className="text-sm font-medium">
              {meta.label}
            </label>
            {stack && status}
          </div>
          <p className="text-muted-foreground text-xs">
            {meta.description}
          </p>
        </div>
        {!stack && (
          <div className="flex shrink-0 items-center justify-end gap-2">
            {status}
            {control}
          </div>
        )}
        {stack && control && <div className="min-w-0">{control}</div>}
      </div>
      {children && <div className="mt-3 space-y-3">{children}</div>}
    </div>
  );
}

/**
 * Hosts one of the self-contained settings cards (artwork, endpoints, …)
 * inside a row: drops its card frame and its own header, since the row
 * already says what it is.
 */
export function Embedded({ children }: { children: ReactNode }) {
  return (
    <div className="[&>[data-slot=card]]:gap-3 [&>[data-slot=card]]:bg-transparent [&>[data-slot=card]]:py-0 [&>[data-slot=card]]:ring-0 [&>[data-slot=card]>[data-slot=card-content]]:px-0 [&>[data-slot=card]>[data-slot=card-header]]:hidden">
      {children}
    </div>
  );
}

// ------------------------------------------------------------------- danger

/** A button that asks first. For the Reset group. */
export function ConfirmAction({
  label,
  title,
  description,
  confirmLabel,
  disabled,
  onConfirm,
}: {
  label: string;
  title: string;
  description: string;
  confirmLabel: string;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              {confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
