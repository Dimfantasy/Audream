import { MobileTabBar } from "@/components/mobile-tab-bar";
import { NavRail } from "@/components/nav-rail";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { Suspense, lazy, useEffect, type CSSProperties } from "react";
import {
  Navigate,
  Route,
  HashRouter as Router,
  Routes,
  useLocation,
} from "react-router-dom";

import { AccessGate } from "@/components/access-gate";
import { AppCommandPalette } from "@/components/app-command-palette";
import { AppHeader } from "@/components/app-header";
import { WindowTitleBar, WINDOW_TITLE_BAR_HEIGHT_PX } from "@/components/window-title-bar";
import { isDesktop } from "@/lib/desktop";
import { prefetchCreateRoutes } from "@/lib/route-prefetch";
import { SidebarPeekEdge } from "@/components/sidebar-peek";
import { HeaderSlotProvider } from "@/components/header-slot";
import { AppSidebar } from "@/components/app-sidebar";
import { AmbientBackground } from "@/components/ambient-background";
import { BootScreen } from "@/components/boot-screen";
import { OnboardingDialog } from "@/components/onboarding/onboarding-dialog";
import { CloseConfirm } from "@/components/close-confirm";
import { NowPlayingBar } from "@/components/now-playing-bar";
import { CreatePanel, CreateRedirect } from "@/components/create-panel";
import { SoundDetailPanel } from "@/components/sound-detail-panel";
import { VoiceDetailPanel } from "@/components/voice-detail-panel";
import { ModelDetailPanel } from "@/components/model-detail-panel";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { PLAYER_DOCK_HEIGHT_PX } from "@/components/player-dock";
import { usePlayerStore } from "@/lib/player-store";
import { useCapabilities } from "@/lib/queries";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { CALLS_ENABLED } from "@/lib/features";

/*
 * Every page but the landing one loads on first visit. As one bundle the app
 * was 1.4 MB of JavaScript before the dashboard could draw — the studio alone
 * (timeline, MIDI, Tone.js, the device rack) is most of that, and plenty of
 * sessions never open it.
 */
const GeneratePage = lazy(() => import("@/routes/generate").then((m) => ({ default: m.GeneratePage })));
const ConsolePage = lazy(() => import("@/routes/console").then((m) => ({ default: m.ConsolePage })));
const LibraryPage = lazy(() => import("@/routes/library").then((m) => ({ default: m.LibraryPage })));
const SfxLibraryPage = lazy(() => import("@/routes/sfx-library").then((m) => ({ default: m.SfxLibraryPage })));
const SpeechLibraryPage = lazy(() => import("@/routes/speech-library").then((m) => ({ default: m.SpeechLibraryPage })));const StudioIndexPage = lazy(() => import("@/routes/studio-index").then((m) => ({ default: m.StudioIndexPage })));
const StudioPage = lazy(() => import("@/routes/studio").then((m) => ({ default: m.StudioPage })));
const VoiceCreatePage = lazy(() => import("@/routes/voice-create").then((m) => ({ default: m.VoiceCreatePage })));
const VoiceCloneCreatePage = lazy(() => import("@/routes/voice-create").then((m) => ({ default: m.VoiceCloneCreatePage })));
const VoiceDesignCreatePage = lazy(() => import("@/routes/voice-create").then((m) => ({ default: m.VoiceDesignCreatePage })));
const VoiceSingingCreatePage = lazy(() => import("@/routes/voice-create-singing").then((m) => ({ default: m.VoiceSingingCreatePage })));
const VoiceConvertPage = lazy(() => import("@/routes/voice-convert").then((m) => ({ default: m.VoiceConvertPage })));
const VoiceLabPage = lazy(() => import("@/routes/voice-lab").then((m) => ({ default: m.VoiceLabPage })));
const SettingsPage = lazy(() => import("@/routes/settings").then((m) => ({ default: m.SettingsPage })));
const ActivityPage = lazy(() => import("@/routes/activity").then((m) => ({ default: m.ActivityPage })));
const CallsHomePage = lazy(() => import("@/routes/calls/calls-home").then((m) => ({ default: m.CallsHomePage })));
const VoiceCallPage = lazy(() => import("@/routes/calls/voice-call").then((m) => ({ default: m.VoiceCallPage })));
const CharacterEditorPage = lazy(() => import("@/routes/calls/character-editor").then((m) => ({ default: m.CharacterEditorPage })));
const SoundDetailPage = lazy(() => import("@/routes/sound-detail").then((m) => ({ default: m.SoundDetailPage })));
const LoraPage = lazy(() => import("@/routes/lora").then((m) => ({ default: m.LoraPage })));
const LoraTrainingPage = lazy(() => import("@/routes/lora").then((m) => ({ default: m.LoraTrainingPage })));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

/** Every route change starts scrolled to the top, matching normal browser
 *  navigation — without this, switching pages (e.g. via the sidebar) kept
 *  whatever scroll position the previous, longer page had left behind. */
/** What a page shows while its chunk is still arriving.
 *
 *  The shell around it is already there — sidebar, header, the panel frame —
 *  so an empty fallback reads as a broken page rather than a slow one: the
 *  window looks like it loaded and has nothing in it. Three grey blocks say
 *  "this is loading" without pretending to know what the page will look like.
 *  Static, no layout measurement, so it costs nothing on the fast path. */
function PageFallback() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-3 pt-1" aria-busy="true">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
    // On desktop the page scrolls inside its panel, not the window.
    document.querySelector('[data-slot="sidebar-inset"]')?.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

/** Routes that want the whole width. The shell's `max-w-6xl` column is right
 *  for reading and for grids, but an editor with a timeline beside it wants
 *  every pixel — capping it at 1152px wastes half a wide monitor. */
function isFullBleed(pathname: string): boolean {
  // A call fills the window: the reply's big type wants every pixel.
  return pathname.startsWith("/studio/") || pathname.startsWith("/calls/voice");
}

/** The app shell: sidebar, header, and the routes that live inside them. */
function AppShell() {
  // What this server allows decides what the shell draws: wait for it (one
  // small request) rather than flash controls that are about to disappear.
  // See `components/boot-screen.tsx` for what that wait looks like now.
  const capabilities = useCapabilities();
  if (capabilities.isPending || capabilities.isError) {
    return (
      <BootScreen
        error={capabilities.isError ? capabilities.error : null}
        onRetry={() => void capabilities.refetch()}
      />
    );
  }
  return <AppShellReady />;
}

function AppShellReady() {
  const { pathname } = useLocation();
  // Warm the Create pages' chunks once the shell is idle. They are one click
  // away in the sidebar, and a navigation that has to wait for its chunk is a
  // navigation that can be left pending (see route-prefetch).
  useEffect(() => {
    const warm = window.requestIdleCallback?.(() => prefetchCreateRoutes(), {
      timeout: 3000,
    });
    return () => {
      if (warm !== undefined) window.cancelIdleCallback?.(warm);
    };
  }, []);
  const fullBleed = isFullBleed(pathname);
  const nowPlaying = usePlayerStore((s) => s.sound !== null);
  // The desktop app has no native title bar: it draws its own across the top
  // of the window, and every panel starts below it.
  const desktop = isDesktop();
  const topPx = desktop ? WINDOW_TITLE_BAR_HEIGHT_PX : 0;
  return (
    // Floating shell: the sidebar and the page are two panels on the
    // sidebar's ground (the `inset` variant), and the player runs full width
    // along the bottom under both, outside either panel. `--dock-h` is how
    // much room that strip takes, so both panels stop above it.
    <SidebarProvider
      defaultOpen={true}
      // --top-h: the slim header bar above every panel. --panel-h: what is
      // left for a panel between that bar and the player, less the panels'
      // own 8px margins. Every panel's height reads it.
      // The ground is see-through so the ambient field behind it shows in
      // the gaps between panels; the panels keep their own fills.
      // At shell widths the height is fixed to the viewport and the ground
      // does not scroll: every panel already scrolls inside its own frame,
      // and a window-level scrollbar only meant that a drag on a panel's own
      // edge moved the whole workbench instead of the list under the pointer.
      className="pt-(--top-h) pl-(--rail-w,0px) pb-[calc(var(--dock-h)+var(--tabbar-h,0px))] has-data-[variant=inset]:bg-transparent expanded:h-svh expanded:overflow-hidden"
      style={
        {
          "--dock-h": nowPlaying ? `${PLAYER_DOCK_HEIGHT_PX}px` : "0px",
          "--top-h": `${topPx}px`,
          "--panel-h": `calc(100svh - 1rem - ${topPx + (nowPlaying ? PLAYER_DOCK_HEIGHT_PX : 0)}px)`,
        } as CSSProperties
      }
    >
      {/* The header and the page share a provider so a page can render its
          own controls into the bar above it — see `header-slot`. The bar is a
          slim strip across the window, above the panels, not inside one. */}
      <HeaderSlotProvider>
      {/* The moving ground, behind every panel: see ambient-background.tsx. */}
      <AmbientBackground />
      {desktop && <WindowTitleBar />}
      <AppSidebar />
      <SidebarPeekEdge />
      {/* Between the sidebar and the page on the kind pages: see create-panel.tsx. */}
      <CreatePanel />
      {/* Capped at the viewport for full-bleed pages, and only for them.
          The wrapper above is `min-h-svh` — a floor, not a ceiling — so
          without this nothing stops a studio frame from growing with its
          own content: the document picks up a scrollbar and the panels
          that were supposed to scroll internally push the composer off
          the bottom instead. `svh` rather than `vh` so a mobile browser
          collapsing its toolbar does not crop the last row. Ordinary
          pages keep their natural height and the document scroll they
          have always had. */}
      <SidebarInset
        // On desktop the panel is exactly the window less its 8px margins and
        // the player strip, and the page scrolls inside it, so the panel's
        // rounded bottom edge always sits just above the player.
        className={`bg-background text-foreground min-w-0 expanded:h-(--panel-h)${
          fullBleed
            ? // The Studio's own panels are the shell's panels here: the page
              // panel has no fill, frame or padding of its own around them.
              " max-expanded:h-[calc(100svh-var(--dock-h,0px)-var(--tabbar-h,0px))] overflow-hidden expanded:bg-transparent! expanded:ring-0!" : " expanded:overflow-y-auto"
        }`}
      >
        {!desktop && <AppHeader />}
        {/* The full-bleed column is a flex column with `min-h-0`, which is
            what lets a studio page fill the window: `h-full` cannot do it,
            because this element's own height comes from `flex-1` rather than
            from a height, and a percentage against that resolves to the
            page's own content height instead. A page that asks for `flex-1`
            here gets the free space under the header and above the dock, and
            a page that does not is laid out exactly as before. */}
        <main
          className={
            fullBleed
              ? "flex w-full min-h-0 min-w-0 flex-1 flex-col px-4 py-6 expanded:p-0"
              : "w-full flex-1 px-6 py-6 [&_p]:max-w-prose"
          }
        >
          <Suspense fallback={<PageFallback />}>
          <Routes>
            {/* The default landing page — a dashboard of quick actions,
                recent sounds and projects — rather than dropping straight
                into the chat composer. */}
            <Route path="/dashboard" element={<Navigate to="/create/speech" replace />} />
            {/* The conversation/chat composer. */}
            <Route path="/chat" element={<GeneratePage />} />
            {/* Same session as /chat, hardware front panel. Shares the store
                and job stream via useGenerateSession, so it is a view switch,
                not a fork. */}
            <Route path="/console" element={<ConsolePage />} />
            {/* The two builders, and the shelf they share.

                They are one component with a `builder` prop rather than two
                pages, because the timeline, the library, the chat, the device
                rack and every keyboard shortcut are the same in both — see
                routes/studio.tsx. What differs is what you start from: words
                in the Script Builder, a prompt in the Music Builder. Mounting
                them as two routes is what makes the choice a real one: the
                URL says which tool you are in, a link opens the right one, and
                neither has to guess from the story's contents. */}
            <Route path="/studio" element={<StudioIndexPage />} />
            <Route
              path="/studio/script/:storyId"
              element={<StudioPage builder="script" />}
            />
            <Route path="/studio/music/:storyId" element={<StudioPage builder="music" />} />
            {/* The Lab is a third thing and stays where it was: cloning,
                recording and auditioning a voice is a sitting of its own, and
                what comes out of it is an input to the Script Builder rather
                than a piece of work in it. */}
            <Route path="/voice/lab" element={<VoiceLabPage />} />
            {/* Lora: the shelf of music adapters, and the flow that makes
                one. Framework only so far — see routes/lora.tsx. */}
            <Route path="/lora" element={<LoraPage />} />
            <Route path="/lora/train" element={<LoraTrainingPage />} />
            <Route path="/voice/new" element={<VoiceCreatePage />} />
            <Route path="/voice/new/clone" element={<VoiceCloneCreatePage />} />
            <Route path="/voice/new/design" element={<VoiceDesignCreatePage />} />
            <Route path="/voice/new/song" element={<VoiceSingingCreatePage />} />
            <Route path="/voice/convert" element={<VoiceConvertPage />} />
            {/* Calls: real-time voice calls with characters. Pulled from
                releases until they are ready (lib/features.ts); without the
                flag an old /calls link lands on the home page. */}
            {CALLS_ENABLED ? (
              <>
              <Route path="/calls" element={<CallsHomePage />} />
              <Route path="/calls/new" element={<CharacterEditorPage />} />
              <Route path="/calls/characters/:characterId" element={<CharacterEditorPage />} />
              <Route path="/calls/voice" element={<VoiceCallPage />} />
              <Route path="/calls/voice/:characterId" element={<VoiceCallPage />} />
              </>
            ) : (
              <Route path="/calls/*" element={<Navigate to="/" replace />} />
            )}
            {/* The unfiltered library still exists, unlinked from the nav —
                it's where a Projects sidebar/list entry deep-links to
                (`/library?project=…`), spanning every category rather than
                just one. */}
            <Route path="/create" element={<CreateRedirect />} />
            <Route path="/create/speech" element={<SpeechLibraryPage />} />
            <Route path="/create/music" element={<LibraryPage category="music" />} />
            <Route path="/create/sfx" element={<SfxLibraryPage />} />
            <Route path="/library" element={<LibraryPage />} />
            <Route path="/library/sfx" element={<SfxLibraryPage />} />
            <Route path="/library/music" element={<LibraryPage category="music" />} />
            <Route path="/library/speech" element={<SpeechLibraryPage />} />
            {/* 故事 is the studio's own shelf — the mixdowns `exportStory`
                writes, not a model category. No composer on that page. */}
            <Route path="/library/story" element={<LibraryPage category="story" />} />
            <Route path="/sounds/:id" element={<SoundDetailPage />} />
            <Route path="/models" element={<Navigate to="/settings/models" replace />} />
            <Route path="/agents" element={<Navigate to="/settings/agents" replace />} />
            <Route path="/activity" element={<ActivityPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/:page" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/create/speech" replace />} />
          </Routes>
          </Suspense>
        </main>
      </SidebarInset>
      {/* A sibling of `SidebarInset`, not a child of it.
          The dock is viewport-`fixed`, and `backdrop-filter` — which the
          wallpaper makes the inset wear (see the glass block in `index.css`) —
          creates a containing block for fixed descendants. Inside the inset
          the dock was therefore laid out against that box instead of the
          window: 80px up from the panel's bottom edge, over a list row, and it
          scrolled with the page. The shell already reserves its height
          (`--dock-h`, the `pb-` on the wrapper), so nothing else moves. */}
      <NowPlayingBar />
      {/* Phones only: the five places you go most, always one tap away.
          Everything else stays in the menu behind the header's button. See
          docs/device-nav/DESIGN.md, model A. */}
      <MobileTabBar />
      <NavRail />
      {/* Docked beside the page, in the shell's row: see sound-detail-panel.tsx. */}
      <SoundDetailPanel />
      <VoiceDetailPanel />
      <ModelDetailPanel />
      {/* Inside the shell, not the app root: it offers the shell's pages and
          reads the route to know when to stand down. */}
      <AppCommandPalette />
      {/* Same reasoning, and one more: it reads settings and models through
          react-query, so it cannot live above the provider. */}
      <OnboardingDialog />
      <CloseConfirm />
      </HeaderSlotProvider>
    </SidebarProvider>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      {/* `enableSystem`: 设置 → 外观 offers 跟随系统 beside 浅色 and 深色.
          The shipped default stays 深色 — nobody's window changes colour
          because a new option appeared. */}
      <ThemeProvider attribute="class" defaultTheme="light" enableSystem={true}>
        <TooltipProvider>
          <AccessGate>
          <Router>
            <ScrollToTop />
            {/* Every route here is the app. The marketing surface — the
                landing page, the /sfx and /music collections and the model
                write-ups — lives only in `site/` now (see site/src/routes.tsx),
                so this router no longer has a "beside the shell" tier at all.
                The API & MCP reference is not here either: it is a component
                rendered by the site's /docs/reference, not a second in-app
                copy to drift (see components/api-mcp-reference.tsx). */}
            <Routes>
              <Route path="*" element={<AppShell />} />
            </Routes>
          </Router>
          </AccessGate>
          <Toaster position="bottom-right" closeButton />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
