/**
 * The picture background: one fixed, pointer-transparent image under every
 * panel, with a black wash over it and the user's fit choice.
 *
 * It sits where the ambient field's canvas sits (`-z-10`, so above the page
 * ground and under the shell), which is what lets the gaps around the panels
 * and the frosted panels themselves show it. See `index.css` for the frost:
 * the picture itself is not blurred by the panel, only its own `blur`
 * setting applies.
 *
 * Mounted only while 背景 is 图片 — `ambient-background.tsx` switches to it.
 */

import { useEffect } from "react";

import { useUiPrefs } from "@/lib/ui-prefs";
import { useWallpaper } from "@/lib/wallpaper";

export function WallpaperLayer() {
  const url = useWallpaper((s) => s.url);
  const load = useWallpaper((s) => s.load);
  const fit = useUiPrefs((s) => s.wallpaperFit);
  const dim = useUiPrefs((s) => s.wallpaperDim);
  const blur = useUiPrefs((s) => s.wallpaperBlur);

  useEffect(() => {
    void load();
  }, [load]);

  // While the stored picture is still being read there is nothing to draw;
  // the palette's own ground is underneath, so the window is never blank.
  if (!url) return null;

  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true">
      <img
        src={url}
        alt=""
        draggable={false}
        className={fit === "cover" ? "size-full object-cover" : "size-full object-contain"}
        style={{
          filter: blur > 0 ? `blur(${blur}px)` : undefined,
          // A blurred edge samples transparency, so the picture is scaled
          // just past the window before the blur is applied.
          transform: blur > 0 ? `scale(${1 + blur / 120})` : undefined,
        }}
      />
      {dim > 0 && (
        <div
          className="absolute inset-0 bg-black"
          style={{ opacity: dim / 100 }}
        />
      )}
    </div>
  );
}
