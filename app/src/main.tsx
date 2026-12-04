// First, before anything that reads persisted state: see legacy-storage.ts.
import "./lib/legacy-storage.ts";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App.tsx";
import { ErrorBoundary } from "./components/error-boundary.tsx";
import { installExternalLinkHandler } from "./lib/desktop";
import {
  applyAccent,
  applyPalette,
  applyStoredAccent,
  applyStoredPalette,
  applyStoredWallpaper,
  applyWallpaper,
  useUiPrefs,
} from "./lib/ui-prefs";
import "./index.css";

// Paint the colour theme before the first frame, then follow every change:
// the choice lives in a zustand store, not in React tree that could re-render
// late and flash the default ground first.
applyStoredPalette();
applyStoredAccent();
applyStoredWallpaper();
useUiPrefs.subscribe((state) => {
  applyPalette(state.palette, state.customHue);
  applyAccent(state.accent, state.accentHue, state.accentChroma);
  applyWallpaper(state.background, state.wallpaperPanel);
});

// Desktop only, and before the first click: a link is the browser's job. See
// `installExternalLinkHandler` for why this is one listener and not a prop.
installExternalLinkHandler();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
