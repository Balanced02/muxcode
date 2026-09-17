// Main window bounds, persisted in <userData>/window-state.json (docs/ARCHITECTURE.md §5.10). Pure helpers, no electron import.

export interface Rect { x: number; y: number; width: number; height: number }
export interface WindowStateFile { version: 1; bounds?: Rect; maximized?: boolean; fullScreen?: boolean }

export const DEFAULT_WINDOW_SIZE = { width: 1360, height: 860 } as const;
/** R2: sidebar min 200 + right panel min 280 + main min 520 + two 1 px handles = 1002. */
export const MIN_WINDOW_SIZE = { width: 1002, height: 640 } as const;
/** A restored window must show at least this much of its title bar on some display, or it opens at the default position. */
const MIN_VISIBLE = { width: 120, height: 40 } as const;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function isRect(v: unknown): v is Rect {
  const r = v as Partial<Rect> | null;
  return !!r && typeof r === 'object' && finite(r.x) && finite(r.y) && finite(r.width) && finite(r.height) && r.width > 0 && r.height > 0;
}

export function migrateWindowState(raw: unknown): WindowStateFile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: WindowStateFile = { version: 1 };
  if (isRect(r.bounds)) out.bounds = { x: r.bounds.x, y: r.bounds.y, width: r.bounds.width, height: r.bounds.height };
  if (r.maximized === true) out.maximized = true;
  if (r.fullScreen === true) out.fullScreen = true;
  return out;
}

/**
 * Bounds to open the window with: the saved bounds, at least MIN_WINDOW_SIZE and at most the display holding them, when its title bar
 * is visible on one of `workAreas` (a display may have been disconnected since). Otherwise only the saved size (centred by Electron).
 */
export function restoreBounds(saved: Rect | undefined, workAreas: Rect[]): Partial<Rect> & { width: number; height: number } {
  if (!saved) return { ...DEFAULT_WINDOW_SIZE };
  const titleBar: Rect = { x: saved.x, y: saved.y, width: saved.width, height: Math.min(saved.height, MIN_VISIBLE.height) };
  const area = workAreas.find((a) => overlap(titleBar, a).width >= Math.min(MIN_VISIBLE.width, saved.width) && overlap(titleBar, a).height >= Math.min(MIN_VISIBLE.height, titleBar.height));
  const clampSize = (w: number, h: number, a?: Rect) => ({
    width: Math.round(Math.max(MIN_WINDOW_SIZE.width, a ? Math.min(w, a.width) : w)),
    height: Math.round(Math.max(MIN_WINDOW_SIZE.height, a ? Math.min(h, a.height) : h)),
  });
  if (!area) return clampSize(saved.width, saved.height, workAreas[0]);
  return { x: Math.round(saved.x), y: Math.round(saved.y), ...clampSize(saved.width, saved.height, area) };
}

function overlap(a: Rect, b: Rect): { width: number; height: number } {
  return {
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)),
  };
}
