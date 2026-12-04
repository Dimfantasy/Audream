/**
 * Bridge to the Tauri desktop shell.
 *
 * The web build runs standalone (no Tauri, no `window.__TAURI_INTERNALS__`),
 * so every call here is guarded by {@link isDesktop} first — invoking on the
 * plain web build would just reject, but callers should never get that far.
 */

import { isTauri, invoke } from "@tauri-apps/api/core";

export function isDesktop(): boolean {
  return isTauri();
}

/** Is the backend answering right now — asked through the desktop shell.
 *
 *  Not what the Activity page uses. That page asks `/api/health` itself,
 *  because a rejected `invoke` (a bridge that is not there, an origin the
 *  capability does not cover) looks exactly like a dead server: the status
 *  read "not responding" in red while the request that drew the page had just
 *  come back fine. Keep this for shell-side callers; the page needs the truth
 *  about the server, not about the bridge. */
export function getBackendHealth(): Promise<boolean> {
  return invoke<boolean>("backend_health");
}

/**
 * Send every external link to the browser, for the whole app.
 *
 * A `target="_blank"` anchor in the desktop window asked WebView2 for a second
 * webview and got nothing back: clicking "B 站 · cy_catme" or a model's source
 * link did absolutely nothing. The shell answers that request itself (see
 * `popout_handler` in src-tauri): a URL that is not ours goes to the system
 * browser. So the click is turned into exactly that request, in the capture
 * phase, for every link on the page — same origin and modified clicks are left
 * alone.
 *
 * One listener on the document rather than a prop on every link component: the
 * app has forty external anchors across a dozen files, and the next one
 * somebody adds should work without knowing about this.
 */
export function installExternalLinkHandler(): void {
  if (!isDesktop()) return;
  document.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (!href) return;
      let url: URL;
      try {
        url = new URL(href, location.href);
      } catch {
        return;
      }
      if (!["http:", "https:", "mailto:"].includes(url.protocol)) return;
      if (url.origin === location.origin) return;
      event.preventDefault();
      // The request the shell's `popout_handler` turns into "open in the
      // browser". `noopener` because nothing on the other side should get a
      // handle on this window.
      window.open(url.href, "_blank", "noopener");
    },
    true,
  );
}

/** Stop whatever backend we own (if any) and start a fresh one. */
export function restartBackend(): Promise<void> {
  return invoke<void>("restart_backend");
}

/**
 * The close button is ours now.
 *
 * The shell intercepts a close request and asks this page what to do (see
 * `CloseGuard` in src-tauri/src/lib.rs) — but only after the page has said it
 * is listening, so a window whose UI never loaded still closes normally.
 */
export function announceCloseGuard(): Promise<void> {
  return invoke<void>("close_guard_ready");
}

/** Run `handler` when the shell gets a close request for the app window.
 *  Returns the unsubscribe function. */
export async function onCloseRequested(handler: () => void): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen("close-requested", () => handler());
}

/** `minimize` keeps the app (and the server) running; `quit` stops everything. */
export function windowAction(action: "minimize" | "quit"): Promise<void> {
  return invoke<void>("window_action", { action });
}

/** Which window frame the desktop shell gave us. Decides the title bar's
 *  layout: Windows and Linux windows have no native frame, so the bar draws
 *  its own window buttons on the right; macOS keeps its traffic lights, laid
 *  over the bar's left end. */
export type DesktopPlatform = "windows" | "macos" | "linux";

export function desktopPlatform(): DesktopPlatform {
  const ua = navigator.userAgent;
  if (/Mac/i.test(ua)) return "macos";
  if (/Windows/i.test(ua)) return "windows";
  return "linux";
}

/**
 * The window this page is in, for the title bar's buttons and drag region.
 * Loaded on demand so the web build never pulls the window module in.
 * Every call needs a permission in src-tauri/capabilities/app-window.json.
 */
export async function appWindow() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}
