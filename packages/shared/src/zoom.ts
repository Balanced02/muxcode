// App-wide UI scale (DESIGN §0 R4, §3, §7). ⌘+ / ⌘− / ⌘0 step it; main applies it as the window's Chromium page-zoom factor
// (ARCHITECTURE §5.10), which is why this is a plain number and not a CSS variable: the renderer states its sizes in px
// (`text-[12px]`, --mux-titlebar-height, icon `size={14}`), so page zoom is the only thing that moves all of them together.
//
// Pure TS, no node/electron imports: main, the renderer and the phone all read it.

/**
 * The ladder, in order. 1 is the size DESIGN §3 is drawn at.
 * Floor 0.9: `type-meta` is 11 px, so 0.8 would render the app's smallest text at 8.8 px.
 * Ceiling 1.5: a minimum-size window (MIN_WINDOW_SIZE.width 1002) measures 1002 / 1.5 = 668 CSS px, which is still wide enough
 * for the main pane's own minimum; the layout sheds the sidebar and right panel there exactly as it does when dragged narrow.
 */
export const ZOOM_STEPS = [0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5] as const;

export const DEFAULT_UI_SCALE = 1;
export const MIN_UI_SCALE = ZOOM_STEPS[0];
export const MAX_UI_SCALE = ZOOM_STEPS[ZOOM_STEPS.length - 1];

/**
 * Snap anything to the nearest step: a hand-edited settings.json, a value from an older build, a NaN. Nothing downstream ever
 * sees a scale that is not on the ladder, so "spamming the shortcut" cannot reach a size nothing was designed for.
 */
export function nearestZoomStep(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_UI_SCALE;
  let best: number = ZOOM_STEPS[0];
  for (const step of ZOOM_STEPS) {
    if (Math.abs(step - value) < Math.abs(best - value)) best = step;
  }
  return best;
}

/** One step in (+1) or out (−1). At either end it returns the value unchanged, which is how callers know to grey the menu item. */
export function stepZoom(current: number, delta: 1 | -1): number {
  const snapped = nearestZoomStep(current);
  const i = ZOOM_STEPS.indexOf(snapped as (typeof ZOOM_STEPS)[number]);
  const next = Math.min(ZOOM_STEPS.length - 1, Math.max(0, i + delta));
  return ZOOM_STEPS[next];
}

/** "120%" — the Settings row and the palette's meta line. */
export function zoomPercent(value: number): string {
  return `${Math.round(nearestZoomStep(value) * 100)}%`;
}
