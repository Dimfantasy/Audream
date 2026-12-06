/**
 * Left sidebar — the app's primary navigation, in the shape of the AI-chatbot
 * pattern: a "new" action at the top, primary nav, a list of recent items you
 * can jump back into, and utility controls in the footer. Collapses to an icon
 * rail (Ctrl/Cmd+B, or the trigger in the header).
 */

import { BrandMark, Wordmark } from "@/components/brand-mark";
import { useEffect, useRef, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  ActivityIcon,
  ChevronDownIcon,
  LayersIcon,
  LibraryIcon,
  MessagesSquareIcon,
  MusicIcon,
  Volume2Icon,
  MicIcon,
  SearchIcon,
  SettingsIcon,
  Trash2Icon,
  XIcon,
} from "@/lib/icons";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  useDeleteSession,
  useModels,
  useSessions,
  useUpdateStatus,
} from "@/lib/queries";
import { useUiPrefs, wantsRail } from "@/lib/ui-prefs";
import { formatRelative, shortGpuName } from "@/lib/format";
import { useSessionStore } from "@/lib/session-store";
import { api, type Model, type Session, type Sound } from "@/lib/api";
import { useDetailStore } from "@/lib/detail-store";
import { cn } from "@/lib/utils";
import { prefetchRoute } from "@/lib/route-prefetch";
import { isDesktop } from "@/lib/desktop";
import { SidebarButton } from "@/components/sidebar-peek";
import { hidesSidebar, useSidebarPeek } from "@/components/sidebar-peek";

/**
 * `Recent` is a dynamic group, not a nav link, and reads as content you're
 * working *in* — so it sits between what you'd check before generating
 * (Library, Models) and what's app-level rather than content (Settings,
 * API & MCP, Activity). "Generate" is deliberately not here: `New sound` in
 * the header already covers that entry point and starts a clean session,
 * which a plain nav link to "/chat" would not — see its own comment below.
 */
/**
 * Studio: the places you build something, over one sitting or many. The
 * Studio entry is the shelf both builders share — there is one link rather
 * than two because you go there to find a piece of work, and which builder it
 * opens in is the piece's own answer; starting a *new* one is the "New sound"
 * button above, which is where the choice belongs.
 *
 * The Lab is beside it rather than under it because making a voice and using
 * one are different sittings: the Lab is where a voice is cloned, recorded and
 * auditioned once, and what comes out of it is an input to the Script Builder.
 * Models and Agents sit alongside them because they are also things you
 * operate rather than things you browse.
 *
 * "/studio" owns every story under it and "/voice/lab" belongs to a sibling —
 * `end: true` would go dark the moment you opened a story, so `end: false`
 * with an `except` is what lights exactly one of them.
 */
const NAV_CREATE: NavItem[] = [
  { to: "/create/speech", label: "语音生成", icon: MicIcon, end: false, hue: "voice" },
  { to: "/create/music", label: "音乐生成", icon: MusicIcon, end: false, hue: "music" },
  { to: "/create/sfx", label: "音效生成", icon: Volume2Icon, end: false, hue: "sfx" },
];

/** The three top-level surfaces: 作品库, 工作室, 音色库 (创作 is its own group),
 *  plus Lora beside them — it belongs to the music side the way 音色库
 *  belongs to the voice side, and it is a place you go to *find* an adapter
 *  you already have, which is what this group is for.
 *  Projects are a filter inside 作品库 now, not a surface of their own — the
 *  sidebar row was one more place to look for something that belongs beside
 *  the sounds it groups. */
const NAV_MAIN: NavItem[] = [
  { to: "/library", label: "作品库", icon: LibraryIcon, end: true, hue: "sfx" },
  { to: "/studio", label: "工作室", icon: MessagesSquareIcon, end: false, hue: "studio" },
  { to: "/voice/lab", label: "音色库", icon: MicIcon, end: false, hue: "voice" },
  { to: "/lora", label: "Lora", icon: LayersIcon, end: false, hue: "music" },
];

/** App-level nav — not content you're working in, so it lives in the sticky
 *  footer rather than the scrollable content area, where it would otherwise
 *  drift out of view under a long Recent list. Read top to bottom as an
 *  escalation: the page-level switch (活动), then the app itself (设置), which
 *  is the biggest row and the last thing in the sidebar. */
const NAV_FOOTER: NavItem[] = [
  { to: "/activity", label: "活动", icon: ActivityIcon, end: false },
  { to: "/settings", label: "设置", icon: SettingsIcon, end: false, size: "lg" },
];

/** Groups only bother with a search box once a list is long enough that
 *  scanning it beats scrolling it — below this, a filter input is just
 *  clutter over a couple of items. */
const SEARCH_THRESHOLD = 6;

/** A session created (or freshly queued) this recently still shows in Recent
 *  even with zero sounds — see the comment on `ensure_session` in
 *  service.py: a session appears in the sidebar the moment a job is queued,
 *  before the first sound has landed. Older zero-sound sessions are treated
 *  as orphaned/empty and hidden. */
const RECENTLY_CREATED_MS = 60_000;

/** Small filter input matching the sizing/feel of the inline "New project"
 *  create field (`h-7 text-sm`). Hidden behind a search icon in the group
 *  header until clicked — Escape or the trailing "x" closes it again (and
 *  clears whatever was typed) rather than just emptying the field. */
function SidebarSearchInput({
  value,
  onChange,
  placeholder,
  autoFocus,
  onClose,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  onClose: () => void;
}) {
  return (
    <div className="relative px-2 pb-1">
      <SearchIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-4.5 size-3.5 -translate-y-1/2" />
      <Input
        autoFocus={autoFocus}
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-7 pr-6 pl-7 text-sm"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
        onBlur={() => {
          if (!value) onClose();
        }}
      />
      <button
        type="button"
        aria-label="Close search"
        className="text-muted-foreground hover:text-foreground absolute top-1/2 right-3.5 -translate-y-1/2"
        onClick={onClose}
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}

/** The library page a sound of this model category is browsed on. */
function libraryPathFor(category: Model["category"] | undefined): string {
  switch (category) {
    case "music":
      return "/library/music";
    case "sfx":
      return "/library/sfx";
    case "voice":
      return "/library/speech";
    default:
      return "/library";
  }
}

function RecentSessions() {
  const { data: sessions, isLoading } = useSessions(12);
  const activeId = useSessionStore((s) => s.sessionId);
  const navigate = useNavigate();
  const { setOpenMobile } = useSidebar();
  const deleteSession = useDeleteSession();
  const { data: models } = useModels();
  const openDetails = useDetailStore((s) => s.open);
  const [pendingDelete, setPendingDelete] = useState<Session | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [sectionOpen, setSectionOpen] = useState(true);

  // Hide empty, non-active, stale sessions — e.g. left behind by a job that
  // errored right after creation — while still showing one that was just
  // queued (by design, per `ensure_session`/`submit_generate` in service.py,
  // a session shows up the instant a job is queued, before any sound lands).
  const nonEmpty = (sessions ?? []).filter((s) => {
    if (s.sound_count > 0) return true;
    if (s.id === activeId) return true;
    const createdMs = Date.parse(s.created_at);
    return Number.isFinite(createdMs) && Date.now() - createdMs < RECENTLY_CREATED_MS;
  });
  const items =
    search.trim().length > 0
      ? nonEmpty.filter((s) => s.title.toLowerCase().includes(search.trim().toLowerCase()))
      : nonEmpty;
  if (!isLoading && nonEmpty.length === 0) return null;

  const open = async (session: Session) => {
    // A session is a thread of generations. Its sounds live in the Library,
    // so opening one lands on the newest sound's own library page (Music,
    // SFX or Speech) with its details open, rather than replaying the thread
    // as a chat. The thread is still loaded into the session store, so the
    // entry stays highlighted and the page's composer keeps adding to it.
    const page = await api.listSounds({ session_id: session.id, limit: 500 });
    useSessionStore.getState().loadSession(session.id, page.items, session.project_id ?? null);
    setOpenMobile(false);
    const newest = page.items.reduce<Sound | null>(
      (best, s) => (!best || s.created_at > best.created_at ? s : best),
      null,
    );
    if (!newest) {
      navigate("/library");
      return;
    }
    const to = libraryPathFor(models?.find((m) => m.id === newest.model)?.category);
    navigate(to);
    openDetails(newest);
  };

  return (
    <SidebarGroup className="group-data-[collapsible=icon]:hidden">
      <Collapsible open={sectionOpen} onOpenChange={setSectionOpen}>
        <div className="flex items-center justify-between px-2">
          <CollapsibleTrigger className="focus-visible:ring-ring/50 -ml-2 flex items-center gap-1 rounded px-2 py-1 outline-none focus-visible:ring-3">
            <ChevronDownIcon
              className={cn(
                "text-muted-foreground size-3.5 transition-transform",
                !sectionOpen && "-rotate-90",
              )}
              aria-hidden="true"
            />
            <SidebarGroupLabel className="px-0">Recent</SidebarGroupLabel>
          </CollapsibleTrigger>
          {!isLoading && nonEmpty.length > SEARCH_THRESHOLD && !searchOpen && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-5"
                  aria-label="Search recent"
                  onClick={() => setSearchOpen(true)}
                >
                  <SearchIcon />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">Search recent</TooltipContent>
            </Tooltip>
          )}
        </div>
        {searchOpen && (
          <SidebarSearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search recent"
            autoFocus
            onClose={() => {
              setSearchOpen(false);
              setSearch("");
            }}
          />
        )}
        <CollapsibleContent>
          <SidebarGroupContent>
            <SidebarMenu>
              {isLoading
                ? Array.from({ length: 4 }).map((_, i) => <SidebarMenuSkeleton key={i} />)
                : items.map((s) => (
                    <SidebarMenuItem key={s.id}>
                      <SidebarMenuButton
                        isActive={s.id === activeId}
                        title={`${s.title}
${s.sound_count} sound${s.sound_count === 1 ? "" : "s"} · ${formatRelative(s.updated_at)}`}
                        onClick={() => void open(s)}
                      >
                        <span data-i18n-skip className="truncate">{s.title}</span>
                      </SidebarMenuButton>
                      <SidebarMenuAction
                        showOnHover
                        aria-label={`Delete session ${s.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setPendingDelete(s);
                        }}
                      >
                        <Trash2Icon />
                      </SidebarMenuAction>
                    </SidebarMenuItem>
                  ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </Collapsible>

      <Dialog open={pendingDelete !== null} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this session?</DialogTitle>
            <DialogDescription>
              {pendingDelete && (
                <>
                  &ldquo;{pendingDelete.title}&rdquo; and the{" "}
                  {pendingDelete.sound_count} sound
                  {pendingDelete.sound_count === 1 ? "" : "s"} generated in it will be
                  deleted, audio files included. This cannot be undone.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingDelete(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleteSession.isPending}
              onClick={() => {
                if (!pendingDelete) return;
                const id = pendingDelete.id;
                deleteSession.mutate(id, {
                  onSuccess: () => {
                    // If the thread on screen was this one, clear it rather
                    // than leaving turns whose sounds no longer exist.
                    if (useSessionStore.getState().sessionId === id) {
                      useSessionStore.getState().reset();
                    }
                    setPendingDelete(null);
                  },
                });
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SidebarGroup>
  );
}

/**
 * The rail is monochrome apart from the colour theme's own accent: places are
 * told apart by their glyphs, not by a colour per area. What colour there is
 * comes from the theme (设置 → 外观 → 配色) — the active glyph takes it — so a
 * window in 青岸 is teal and one in 玫瑰 is rose, without every nav row
 * becoming a different colour.
 */
type NavHue = "studio" | "voice" | "projects" | "models" | "agents" | "sfx" | "music";

const NAV_INK = "[&_svg]:text-foreground/80 [&[data-active=true]_svg]:text-(--accent-ink)";
const HUE_CLASS: Record<NavHue, string> = {
  studio: NAV_INK,
  voice: NAV_INK,
  projects: NAV_INK,
  models: NAV_INK,
  agents: NAV_INK,
  sfx: NAV_INK,
  music: NAV_INK,
};

interface NavItem {
  to: string;
  label: string;
  icon: typeof LibraryIcon;
  end: boolean;
  /** A child path that belongs to a *different* nav item, and so must not
   *  light this one up. See "/voice" vs "/voice/lab". */
  except?: string;
  /** Area tint for the icon. Omitted for the neutral footer utilities. */
  hue?: NavHue;
  /** Lit by any path this matches, for an item that stands for several
   *  routes (Create covers the three kind pages). */
  match?: RegExp;
  /** A taller row with a bigger glyph: only 设置 uses it, so the way out of
   *  every page is the easiest thing in the footer to hit. */
  size?: "default" | "lg";
}

/**
 * Fold to the rail on a `wantsRail` page and unfold again on the way out,
 * restoring whatever the user had before. A choice made *on* such a page
 * (Ctrl/Cmd+B, the rail) is theirs and is left alone until the next
 * navigation. The preference turns the whole behaviour off.
 */
function useRailOnImmersivePages() {
  const { pathname } = useLocation();
  const { open, setOpen, isMobile } = useSidebar();
  const keepExpanded = useUiPrefs((s) => s.sidebarKeepExpanded);
  const rail = wantsRail(pathname);
  /** The open state to go back to once a rail page is left; null when we
   *  did not fold it ourselves. */
  const restore = useRef<boolean | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    if (isMobile) return;
    if (rail && !keepExpanded) {
      if (restore.current === null) {
        restore.current = openRef.current;
        if (openRef.current) setOpen(false);
      }
    } else if (restore.current !== null) {
      const back = restore.current;
      restore.current = null;
      if (back) setOpen(true);
    }
  }, [rail, keepExpanded, isMobile, setOpen]);
}

/** True when `path` falls under an item's carved-out exception, so a parent
 *  link stays dark while a sibling owns the page. */
function matchesExcept(item: NavItem, path: string): boolean {
  if (!item.except) return false;
  return path === item.except || path.startsWith(`${item.except}/`);
}

/** Shared renderer for NAV_TOP/NAV_BOTTOM — was duplicated inline for each,
 *  which is how they'd have drifted in styling the moment one changed. */
function NavGroup({
  items,
  onNavigate,
  className,
  label,
}: {
  items: NavItem[];
  onNavigate: () => void;
  className?: string;
  /** Omitted for the footer group, which sits under its own divider and needs
   *  no heading to say what it is. */
  label?: string;
}) {
  const { pathname } = useLocation();
  return (
    <SidebarGroup className={className}>
      {label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}
      <SidebarGroupContent>
        <SidebarMenu className="gap-2">
          {items.map((item) => (
            <SidebarMenuItem key={item.to}>
              <NavLink to={item.to} end={item.end} onClick={onNavigate} className="block">
                {({ isActive }) => (
                  <SidebarMenuButton
                    isActive={item.match ? item.match.test(pathname) : isActive && !matchesExcept(item, pathname)}
                    tooltip={item.label}
                    className={cn(
                      "transition-colors duration-(--duration-fast)",
                      item.hue
                        ? cn(HUE_CLASS[item.hue], "[&_svg]:opacity-70 [&[data-active=true]_svg]:opacity-100")
                        : "[&[data-active=true]_svg]:text-(--accent-ink)",
                    )}
                    asChild
                  >
                    <span>
                      <item.icon />
                      <span>{item.label}</span>
                    </span>
                  </SidebarMenuButton>
                )}
              </NavLink>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/**
 * 创作: three generation surfaces folded under one heading, expanded by default.
 * Each child is a kind page (create panel + that kind's list), which is also
 * where the composer lives; 作品库 is the all-kinds view of the same data.
 */
function CreateNavGroup({ onNavigate }: { onNavigate: () => void }) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(true);
  const active = /^\/library\/(music|sfx|speech)(\/|$)/.test(pathname);
  return (
    <SidebarGroup className="mt-3">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center justify-between px-2">
          <CollapsibleTrigger className="focus-visible:ring-ring/50 -ml-2 flex items-center gap-1 rounded px-2 py-1 outline-none focus-visible:ring-3">
            <ChevronDownIcon
              className={cn(
                "text-muted-foreground size-3.5 transition-transform",
                !open && "-rotate-90",
              )}
              aria-hidden="true"
            />
            <SidebarGroupLabel className={cn("px-0", active && "text-sidebar-foreground")}>
              创作
            </SidebarGroupLabel>
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <SidebarGroupContent>
            <SidebarMenu className="gap-2">
              {NAV_CREATE.map((item) => (
                <SidebarMenuItem key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.end}
                    onClick={onNavigate}
                    // Start the page's chunk while the pointer is on the item:
                    // by the time it is clicked the page is already here, and
                    // the navigation cannot be left waiting for a download.
                    onPointerEnter={() => prefetchRoute(item.to)}
                    onFocus={() => prefetchRoute(item.to)}
                    className="block"
                  >
                    {({ isActive }) => (
                      <SidebarMenuButton
                        isActive={isActive && !matchesExcept(item, pathname)}
                        tooltip={item.label}
                        className={cn(
                          "transition-colors duration-(--duration-fast)",
                          item.hue && cn(HUE_CLASS[item.hue], "[&_svg]:opacity-70 [&[data-active=true]_svg]:opacity-100"),
                        )}
                        asChild
                      >
                        <span>
                          <item.icon />
                          <span>{item.label}</span>
                        </span>
                      </SidebarMenuButton>
                    )}
                  </NavLink>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </Collapsible>
    </SidebarGroup>
  );
}

/**
 * "A newer version is out" is a dot on 设置 (see NAV_FOOTER below), not a row.
 */

interface SystemStats {
  gpu: {
    name: string | null;
    util_percent: number | null;
    vram_used_mb: number | null;
    vram_total_mb: number | null;
    power_w: number | null;
    power_limit_w: number | null;
    /** Absent on a server that predates the temperature row. */
    temp_c?: number | null;
  };
  cpu_percent: number | null;
  ram: { used_mb: number; total_mb: number };
  /** How old the GPU numbers are: nvidia-smi is asked every poll, and a poll
   *  that timed out hands back the last good read. Absent on an older server. */
  gpu_age_ms?: number;
}

function PerfBar({ fraction }: { fraction: number | null }) {
  const pct = fraction === null ? 0 : Math.max(0, Math.min(100, fraction * 100));
  // Green below 60%, yellow to 80%, red past it. A bar that is always the same
  // colour just makes you read the number beside it; this one answers "am I
  // about to run out" without reading anything. Yellow rather than the warn
  // orange: at this size the two oranges were hard to tell apart.
  const tone = pct >= 80 ? "bg-danger" : pct >= 60 ? "bg-caution" : "bg-ok";
  return (
    <div className="bg-sidebar-accent h-1 w-full overflow-hidden rounded-full">
      <div
        className={cn("h-full rounded-full transition-[width,background-color] duration-500", tone)}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/**
 * Live machine stats, in the footer above 主题/活动/设置: GPU name,
 * utilisation, VRAM, power, then RAM and CPU. Reads GET /api/system every
 * three seconds. Folded to the rail it keeps the numbers only (label + value
 * per line), because a name, a total and a bar cannot survive 50px — but
 * "is the GPU busy" still reads without unfolding the sidebar.
 */
function PerfCard() {
  const [stats, setStats] = useState<SystemStats | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const response = await fetch("/api/system", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as SystemStats;
        if (alive) setStats(data);
      } catch {
        // A failed poll keeps the last numbers; the next one may succeed.
      }
    };
    void load();
    // Two seconds: nvidia-smi answers in well under a second on a desktop card,
    // and the server reuses one answer for 1.2 s, so this is the fastest the
    // numbers can move without spawning the process twice as often as needed.
    const timer = window.setInterval(load, 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const gpu = stats?.gpu;
  // "NVIDIA GeForce RTX 5070 Ti" cut back to "RTX 5070 Ti": in 171px the
  // vendor half is the part that never changes between cards, and the model
  // number is the part you are looking for. The full string stays in the
  // tooltip — see `shortGpuName`.
  const fullName = gpu?.name ?? null;
  const name = shortGpuName(fullName);
  const vramUsed = gpu?.vram_used_mb;
  const vramTotal = gpu?.vram_total_mb;
  const ram = stats?.ram;
  const rows: { label: string; value: string; fraction: number | null }[] = [
    { label: "GPU", value: gpu?.util_percent == null ? "--" : `${gpu.util_percent}%`, fraction: gpu?.util_percent == null ? null : gpu.util_percent / 100 },
    {
      label: "VRAM",
      value: vramUsed == null || vramTotal == null ? "--" : `${(vramUsed / 1024).toFixed(1)} / ${(vramTotal / 1024).toFixed(1)} GB`,
      fraction: vramUsed == null || !vramTotal ? null : vramUsed / vramTotal,
    },
    {
      label: "功耗",
      // Laptop dGPUs (MX150 and friends) report no power draw through
      // nvidia-smi at all. "--" reads as "still loading"; saying so is the
      // honest answer, and the temperature below is the number that does move.
      value:
        gpu?.power_w == null
          ? gpu?.name
            ? "不支持"
            : "--"
          : `${Math.round(gpu.power_w)} / ${gpu.power_limit_w == null ? "--" : Math.round(gpu.power_limit_w)} W`,
      fraction: gpu?.power_w == null || !gpu.power_limit_w ? null : gpu.power_w / gpu.power_limit_w,
    },
    ...(gpu?.temp_c == null
      ? []
      : [
          {
            label: "温度",
            value: `${Math.round(gpu.temp_c)}°C`,
            // 90 °C is where a laptop GPU starts throttling; that is the only
            // scale this bar needs.
            fraction: Math.min(1, Math.max(0, gpu.temp_c / 90)),
          },
        ]),
    {
      label: "RAM",
      value: ram ? `${(ram.used_mb / 1024).toFixed(1)} / ${(ram.total_mb / 1024).toFixed(1)} GB` : "--",
      fraction: ram && ram.total_mb ? ram.used_mb / ram.total_mb : null,
    },
    {
      label: "CPU",
      value: stats?.cpu_percent == null ? "--" : `${stats.cpu_percent}%`,
      fraction: stats?.cpu_percent == null ? null : stats.cpu_percent / 100,
    },
  ];

  /** The rail's version of the same numbers: label over value, no totals and
   *  no bars. The unit is a smaller span beside the number rather than part
   *  of it, which is what lets "1.4 GB" stay on one line in a 56px rail. */
  const compact: { label: string; value: string; unit?: string }[] = [
    { label: "GPU", value: gpu?.util_percent == null ? "--" : `${gpu.util_percent}%` },
    {
      label: "显存",
      value: vramUsed == null ? "--" : `${(vramUsed / 1024).toFixed(1)}`,
      unit: "G",
    },
    {
      label: "功耗",
      value: gpu?.power_w == null ? (gpu?.name ? "—" : "--") : `${Math.round(gpu.power_w)}`,
      unit: gpu?.power_w == null ? undefined : "W",
    },
    ...(gpu?.temp_c == null
      ? []
      : [{ label: "温度", value: `${Math.round(gpu.temp_c)}`, unit: "°C" }]),
    {
      label: "内存",
      value: ram ? `${(ram.used_mb / 1024).toFixed(1)}` : "--",
      unit: "G",
    },
    { label: "CPU", value: stats?.cpu_percent == null ? "--" : `${stats.cpu_percent}%` },
  ];

  const gpuAge = stats?.gpu_age_ms ?? 0;
  // Five seconds is two missed polls: by then the numbers are history, and
  // showing them at full strength is what made a stalled read look live.
  const stale = gpuAge > 5_000;

  return (
    <>
      <div
        className={cn(
          "mb-2 rounded-lg border border-sidebar-border px-2.5 py-1.5 text-[11px] leading-tight group-data-[collapsible=icon]:hidden",
          stale && "opacity-60",
        )}
        title={stale ? `GPU 读数停在 ${Math.round(gpuAge / 1000)} 秒前（nvidia-smi 没有应答）` : undefined}
      >
        <div className="mb-1.5 flex items-center gap-1.5">
          <span className={cn("sb-led", gpu?.name ? "text-ok" : "text-muted-foreground")} aria-hidden="true" />
          <span className="truncate font-medium">{name}</span>
        </div>
        <div className="grid gap-1">
          {rows.map((row) => (
            <div key={row.label} className="grid gap-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-muted-foreground">{row.label}</span>
                <span className="readout tabular-nums">{row.value}</span>
              </div>
              <PerfBar fraction={row.fraction} />
            </div>
          ))}
        </div>
      </div>

      {/* Rail: the same five readouts, each a label over its number — two
          short lines read far better than one squeezed line in a narrow
          column. Negative margins on the rail cancel the footer's padding so
          the numbers get every pixel of the rail; the full figures and the
          GPU's name stay one hover away. */}
      <div
        className="mb-2 hidden rounded-lg border border-sidebar-border px-0.5 py-2 group-data-[collapsible=icon]:-mx-2 group-data-[collapsible=icon]:block"
        title={`${fullName ?? name} · GPU ${rows[0].value} · VRAM ${rows[1].value} · 功耗 ${rows[2].value} · RAM ${rows[3].value} · CPU ${rows[4].value}`}
      >
        <div className="flex flex-col gap-2">
          {compact.map((row) => (
            <div key={row.label} className="flex flex-col items-center leading-none">
              <span className="text-muted-foreground text-[10px]">{row.label}</span>
              <span className="readout mt-1 text-[13px] font-medium whitespace-nowrap tabular-nums">
                {row.value}
                {row.unit && (
                  <span className="text-muted-foreground ml-0.5 text-[9px] font-normal">
                    {row.unit}
                  </span>
                )}
              </span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

/**
 * The logo in the sidebar's top slot (desktop only).
 *
 * That slot used to hold a second sidebar toggle, duplicating the one in the
 * window's own top bar. A logo is worth the space and the click: it goes home,
 * which is the one thing the sidebar's top row can usefully do when folding
 * already has a home a few pixels above.
 */
function SidebarBrandLink({ onNavigate }: { onNavigate: () => void }) {
  return (
    <NavLink
      to="/"
      end
      onClick={onNavigate}
      title="Audream 主页"
      aria-label="Audream 主页"
      className="hover:bg-sidebar-accent focus-visible:ring-ring flex items-center gap-2 rounded-lg p-1.5 transition-colors focus-visible:ring-2 focus-visible:outline-none group-data-[collapsible=icon]:justify-center"
    >
      <BrandMark className="size-8 shrink-0 drop-shadow-[0_1px_2px_rgb(60_50_30/0.22)]" />
      <Wordmark className="truncate text-lg leading-none font-extrabold group-data-[collapsible=icon]:hidden" />
    </NavLink>
  );
}

export function AppSidebar() {
  const { setOpenMobile } = useSidebar();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  /** The working page 活动 / 设置 came from, so pressing the same row again
   *  goes back to *that* page rather than wherever history happens to point
   *  (history could be empty after a reload, or point out of the app). */
  const returnTo = useRef<string | null>(null);
  const peek = useSidebarPeek((s) => s.peek);
  const updateAvailable = Boolean(useUpdateStatus().data?.available);
  useRailOnImmersivePages();

  return (
    <>
      {/* pr-2.5: panels sit 8px apart, the same as their margin from the
          window edges. */}
      {/* A studio hides the sidebar outright ("offcanvas") rather than
          folding it to the rail; it comes back as a peek over the page.
          See sidebar-peek.tsx. */}
      <Sidebar
        collapsible={hidesSidebar(pathname) ? "offcanvas" : "icon"}
        variant="inset"
        className={cn(
          "pr-2.5",
          // Peeking: on screen, over the page rather than beside it, so it
          // needs a fill of its own and a shadow to lift it off the timeline.
          peek && "bg-sidebar left-0! rounded-r-xl shadow-2xl",
        )}
      >
        {/* The logo, top left, on the same line as the header bar beside it.
            Not in the desktop app: whoever is looking at that window already
            installed it, and the window's own title bar sits right above. */}
        {!isDesktop() && (
        <SidebarHeader className="h-14 justify-center">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                size="lg"
                asChild
                tooltip="Audream home"
                className="group-data-[collapsible=icon]:justify-center"
              >
                <NavLink to="/" end onClick={() => setOpenMobile(false)}>
                  {/* The icon paints its own white tile; the shadow keeps a
                      white tile from dissolving into the paper ground. On the
                      rail the name is dropped rather than clipped: 56px cannot
                      hold "Audream", and an "A" hanging off the icon reads as a
                      rendering fault. */}
                  <BrandMark className="size-8 shrink-0 drop-shadow-[0_1px_2px_rgb(60_50_30/0.22)]" />
                  <Wordmark className="truncate text-lg leading-none font-extrabold group-data-[collapsible=icon]:hidden" />
                </NavLink>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        )}
        {/* The duplicate the user asked to drop: the desktop window's top bar
            already carries the sidebar toggle, so this slot shows the logo
            instead of a second button that does the same thing. In a browser
            there is no top bar, so the toggle stays here. */}
        <div className="px-2 pb-2 group-data-[collapsible=icon]:flex group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
          {isDesktop() ? (
            <SidebarBrandLink onNavigate={() => setOpenMobile(false)} />
          ) : (
            <div className="group-data-[collapsible=icon]:[&>button]:size-9 group-data-[collapsible=icon]:[&>button_svg]:size-[1.25rem]">
              <SidebarButton />
            </div>
          )}
        </div>

        <SidebarContent>
          {/* Create and Library first: making a sound and finding one are
              the two things you open the app to do. */}
          <CreateNavGroup onNavigate={() => setOpenMobile(false)} />
          <NavGroup items={NAV_MAIN} onNavigate={() => setOpenMobile(false)} className="mt-3" />

          <RecentSessions />

          {/* Still page navigation (it gets the active-route highlight
              Recent entries don't), just app-level rather than content
              you're working in. */}
        </SidebarContent>

        <SidebarFooter>
          <PerfCard />
          {/* One stack, top to bottom: 活动, 设置 — the last one the tallest
              row in the sidebar, because leaving the page you're on is the
              move you make most. Both share a single SidebarMenu so they (and
              their icons on the rail) line up exactly. 主题 used to sit above
              them; it is 设置 → 外观 now, because a look is something you
              compare on a page, not a switch you flip on the way past. */}
          <SidebarMenu className="gap-2">
            {NAV_FOOTER.map((item) => {
              // 活动 / 设置 are toggles: they take you in, and pressing the
              // same row again comes back to whatever you were doing before.
              const active = item.end
                ? pathname === item.to
                : pathname === item.to || pathname.startsWith(`${item.to}/`);
              return (
                <SidebarMenuItem key={item.to}>
                  <SidebarMenuButton
                    isActive={active}
                    tooltip={active ? `${item.label} · 再点一次返回` : item.label}
                    size={item.size}
                    className={cn(
                      "[&[data-active=true]_svg]:text-(--accent-ink)",
                      item.size === "lg" &&
                        "bg-sidebar-accent/70 text-base font-medium hover:bg-sidebar-accent group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:p-0 group-data-[collapsible=icon]:[&>span:last-child]:hidden [&_svg]:size-[1.35rem]",
                    )}
                    onClick={() => {
                      setOpenMobile(false);
                      if (active) {
                        navigate(returnTo.current ?? "/create/speech");
                        return;
                      }
                      // Coming from 活动 to 设置 (or the other way round) keeps
                      // the work page from before either of them.
                      if (pathname !== "/activity" && pathname !== "/settings") {
                        returnTo.current = pathname;
                      }
                      void navigate(item.to);
                    }}
                  >
                    <item.icon />
                    <span>{item.label}</span>
                    {/* A new version is a dot on 设置, not a row of its own: the
                        update lives inside the page, and an extra row here came
                        and went without saying why. */}
                    {item.to === "/settings" && updateAvailable && (
                      <span
                        aria-label="有可用更新"
                        className="bg-signal ml-auto size-1.5 shrink-0 rounded-full group-data-[collapsible=icon]:hidden"
                      />
                    )}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
    </>
  );
}
