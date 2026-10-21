// Where a session window opens (docs/ARCHITECTURE.md §5.10 session windows, DESIGN §6.20), and a project window (DESIGN §6.21, the same
// rules with its own minimum and first size). Pure, in DIP (Electron's screen coordinates: the primary display's top-left is 0,0; a
// display to its left or above has negative coordinates).
//
// - A tear-off opens with its title bar centred under the pointer, on the pointer's display, and never past that display's work area.
// - A session that was out before opens at its last frame (windowState's record), while that frame's title bar is still on a display.
// - Anything else cascades CASCADE_STEP right and down from the window that asked, kept on that window's display.
// The size is the session's own last size, else the size of the session window saved last, else DEFAULT_SESSION_WINDOW_SIZE, and never
// below MIN_SESSION_WINDOW_SIZE.

import {
  DEFAULT_SESSION_WINDOW_SIZE, MIN_SESSION_WINDOW_SIZE, restoreBounds, type Rect, type SessionWindowRecord, type Size,
} from '../windowState';

export interface Point { x: number; y: number }

/** The title bar's height (DESIGN §0 R1): a tear-off puts its middle under the pointer. */
export const TITLE_BAR_HEIGHT = 40;
/** How far right and down a new session window opens from the window that opened it. */
export const CASCADE_STEP = 28;

const contains = (r: Rect, p: Point): boolean => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

/** Clamp v into [lo, hi]; lo wins when the range is empty (a window larger than the area keeps its top-left on it). */
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, hi));

/** The work area holding `p`, else the nearest one; undefined with no display at all. */
export function workAreaAt(p: Point, workAreas: readonly Rect[]): Rect | undefined {
  const inside = workAreas.find((a) => contains(a, p));
  if (inside) return inside;
  let best: Rect | undefined;
  let bestDistance = Infinity;
  for (const a of workAreas) {
    const dx = Math.max(a.x - p.x, 0, p.x - (a.x + a.width));
    const dy = Math.max(a.y - p.y, 0, p.y - (a.y + a.height));
    const d = dx * dx + dy * dy;
    if (d < bestDistance) {
      best = a;
      bestDistance = d;
    }
  }
  return best;
}

/** `r` moved (and shrunk only when it must) into `area`: at least `min`, at most the area, its top-left always on it. */
export function clampInto(r: Rect, area: Rect, min: Size = MIN_SESSION_WINDOW_SIZE): Rect {
  const width = Math.round(Math.max(min.width, Math.min(r.width, area.width)));
  const height = Math.round(Math.max(min.height, Math.min(r.height, area.height)));
  return {
    x: Math.round(clamp(r.x, area.x, area.x + area.width - width)),
    y: Math.round(clamp(r.y, area.y, area.y + area.height - height)),
    width, height,
  };
}

/** A tear-off: a window of `size` (at least the minimum) with its title bar centred under the pointer, kept on the pointer's display. */
export function placeAtCursor(cursor: Point, size: Size, workAreas: readonly Rect[], min: Size = MIN_SESSION_WINDOW_SIZE): Rect {
  const width = Math.max(min.width, size.width);
  const height = Math.max(min.height, size.height);
  const r: Rect = { x: cursor.x - width / 2, y: cursor.y - TITLE_BAR_HEIGHT / 2, width, height };
  const area = workAreaAt(cursor, workAreas);
  return area ? clampInto(r, area, min) : { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
}

/** CASCADE_STEP right and down from `from`, on the display holding `from`'s title bar. */
export function cascadeFrom(from: Rect, size: Size, workAreas: readonly Rect[], min: Size = MIN_SESSION_WINDOW_SIZE): Rect {
  const r: Rect = { x: from.x + CASCADE_STEP, y: from.y + CASCADE_STEP, width: size.width, height: size.height };
  const area = workAreaAt({ x: from.x + from.width / 2, y: from.y + TITLE_BAR_HEIGHT / 2 }, workAreas);
  return area ? clampInto(r, area, min) : r;
}

/**
 * A drag let go outside the window it started in: the pointer is outside that window's bounds. Only the source window counts —
 * never another window, which may be on another desktop or minimised and still report its bounds.
 */
export function pointerOutside(cursor: Point, source: Rect): boolean {
  return !contains(source, cursor);
}

export interface SessionWindowPlacement {
  /** The session's (or project's) own last frame, if it was out before. */
  record?: Pick<SessionWindowRecord, 'bounds' | 'maximized'>;
  /** The size of the session window saved last (windowState.lastSessionWindowSize). */
  lastSize?: Size;
  /** A tear-off: under `cursor`. */
  at?: 'cursor';
  cursor?: Point;
  /** The window that asked (a cascade starts from it). */
  from?: Rect;
  workAreas: readonly Rect[];
  /** The kind of window's floor and first size: a session window's unless given (a project window's, DESIGN §6.21). */
  min?: Size;
  fallback?: Size;
}

/**
 * Where a session window opens, and whether zoomed. Without a record, a tear-off or a window to cascade from, only the size (Electron
 * centres the window on the primary display).
 */
export function sessionWindowBounds(o: SessionWindowPlacement): { bounds: Partial<Rect> & Size; maximized: boolean } {
  const min = o.min ?? MIN_SESSION_WINDOW_SIZE;
  const fallback = o.fallback ?? DEFAULT_SESSION_WINDOW_SIZE;
  const wanted = o.record ? { width: o.record.bounds.width, height: o.record.bounds.height } : o.lastSize ?? fallback;
  const size = { width: Math.max(min.width, wanted.width), height: Math.max(min.height, wanted.height) };
  if (o.at === 'cursor' && o.cursor) return { bounds: placeAtCursor(o.cursor, size, o.workAreas, min), maximized: false };
  if (o.record) {
    const restored = restoreBounds(o.record.bounds, [...o.workAreas], { min, fallback });
    if (restored.x !== undefined && restored.y !== undefined) return { bounds: restored, maximized: o.record.maximized === true };
    // Its display is gone: its size, placed as a new window.
    size.width = restored.width;
    size.height = restored.height;
  }
  if (o.from) return { bounds: cascadeFrom(o.from, size, o.workAreas, min), maximized: false };
  return { bounds: size, maximized: false };
}
