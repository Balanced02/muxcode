// Where a click lands (docs/ARCHITECTURE.md §5.21, plan §5.2 "Coordinates"). The model's (x, y) are pixels of the session's LATEST
// screenshot, which the helper took of a crop of one display at some scale; these map them to CoreGraphics global points (origin at the
// top-left of the main display, so a display left of or above it has negative coordinates) and say whether that picture still stands.
// Pure: the unit tests cover several displays, Retina and fitted scales, crops and negative origins.
//
//   global = origin + (x, y) / scale        origin: the global point of the image's top-left pixel; scale: image pixels per point
//
// A picture stands while every window it showed is still on screen where it was (±0.5 pt, the helper's own tolerance): a window that
// moved, resized or closed means some of what the model saw is somewhere else now, and a click read against it could land on anything —
// but for a passing window (`passing`: small, or above the normal layer — a completion list, a tooltip, a pop-up, a panel — at none of
// the action's points), which changes nothing at the points the click is checked at (TF 5.17, 2026-09-29). What changed is said
// (`ShotChange`: the app, and how; never a title).

import type { Pt, Rect } from './wire';

/** What main keeps of a screenshot to read coordinates against: the helper's answer (origin, scale, size, the windows it showed). */
export interface ShotGeometry {
  origin: Pt;
  /** Image pixels per point: the display's backing scale, or less when the crop was fitted into the model's box. */
  scale: number;
  width: number;
  height: number;
  /** The windows in the picture, front to back, in global points; `layer` their window layer (absent from an older helper: normal). */
  windows: readonly { id: number; bundleId: string; frame: Rect; layer?: number }[];
}

/**
 * What made a picture stale, as the audit and the model name it (the app, and how; never a window's title or anything in it):
 * `closed` (not on screen any more: closed, minimised, hidden, on another Space), `moved`, `resized` (moved or not) — a window of the
 * picture —; `appeared` (at the point, a window of an app the picture showed that it didn't: a new window, a sheet, a menu, a pop-up),
 * `raised` (at the point, another of the picture's windows has come in front of the one it showed there: `over` is that one's app),
 * `left` (at the point, only the desktop where the picture showed a window) — at an action's point —; and the helper's own `changing`
 * (what is there changed while it read a menu or a page there) and `slow` (its look took too long). `atPoint`: the window was (or is)
 * at one of the action's points; `size`: its size in points, as the picture showed it (as it is now for `appeared` and `raised`).
 */
export interface ShotChange {
  kind: 'closed' | 'moved' | 'resized' | 'appeared' | 'raised' | 'left' | 'changing' | 'slow';
  bundleId: string | null;
  size?: { w: number; h: number };
  layer?: number;
  atPoint: boolean;
  /** `raised`: the app of the window the picture showed in front there. */
  over?: string;
}

/** A window of at most this many points a side, at none of an action's points, is a passing one (`passing`). */
export const PASSING_MAX_SIDE_PT = 400;
/** A window within this many points of an action's point counts as at it (a rounding either way never makes it passing). */
export const AT_POINT_MARGIN_PT = 1;

/**
 * What a picture costs a Claude model: one visual token per 28 × 28 px patch, ⌈w / 28⌉ · ⌈h / 28⌉ (the API's vision docs). Over the
 * model's budget the API shrinks the picture before the model sees it, and the model answers in the shrunk picture's pixels — which
 * main would map back at the full picture's scale, short of the target (the review's finding 6).
 */
export function visualTokens(width: number, height: number): number {
  return Math.ceil(Math.max(width, 0) / 28) * Math.ceil(Math.max(height, 0) / 28);
}

/** A window counts as where the picture saw it within this many points (Targeting.swift's tolerance for `expect.windows`). */
export const FRAME_TOLERANCE_PT = 0.5;

/** Global points are kept to a hundredth: finer than any display, and the same number in every log. */
const round2 = (v: number): number => Math.round(v * 100) / 100;

/** (x, y), pixels of the shot, as a global point; undefined when the pixel is not in the picture. */
export function shotToGlobal(shot: ShotGeometry, x: number, y: number): Pt | undefined {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(shot.scale > 0)) return undefined;
  if (x < 0 || y < 0 || x >= shot.width || y >= shot.height) return undefined;
  return { x: round2(shot.origin.x + x / shot.scale), y: round2(shot.origin.y + y / shot.scale) };
}

export function sameFrame(a: Rect, b: Rect, tolerance: number = FRAME_TOLERANCE_PT): boolean {
  return Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance && Math.abs(a.w - b.w) <= tolerance && Math.abs(a.h - b.h) <= tolerance;
}

export const inRect = (p: Pt, r: Rect): boolean => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;

/** The frontmost window of the picture holding a global point (what the model saw there), if any. */
export function shotWindowAt(shot: Pick<ShotGeometry, 'windows'>, p: Pt): ShotGeometry['windows'][number] | undefined {
  return shot.windows.find((w) => inRect(p, w.frame));
}

/** Whether a rect holds one of `points`, grown by AT_POINT_MARGIN_PT. */
export function atAnyPoint(r: Rect, points: readonly Pt[]): boolean {
  const m = AT_POINT_MARGIN_PT;
  return points.some((p) => p.x >= r.x - m && p.x < r.x + r.w + m && p.y >= r.y - m && p.y < r.y + r.h + m);
}

/**
 * A window of the picture whose change doesn't make it stale for an action at `points` (TF 5.17, the owner's Mac, 2026-09-29: a click
 * right after the owner typed into TextEdit was refused STALE_SHOT, nothing visibly moved — a completion list, a correction bubble or a
 * tooltip of TextEdit's had come and gone): at none of the points, where the picture showed it or where it is now, and small (each side
 * at most PASSING_MAX_SIDE_PT) or above the normal window layer (a floating panel, a utility window, a pop-up menu at 101). Every check
 * AT the points stands: main's hit test (`judgePoint`: the very window the picture showed in front there, where it showed it) and the
 * helper's (`expect.windows`, `expect.front`) are made whatever this says, so such a window cannot take the click, nor lie over the
 * point unseen. With no points (none known) nothing is passing.
 */
export function passing(w: { frame: Rect; layer?: number }, now: { frame: Rect } | undefined, points: readonly Pt[]): boolean {
  if (!points.length || atAnyPoint(w.frame, points) || (now && atAnyPoint(now.frame, points))) return false;
  return (w.layer ?? 0) > 0 || (w.frame.w <= PASSING_MAX_SIDE_PT && w.frame.h <= PASSING_MAX_SIDE_PT);
}

const sameSize = (a: Rect, b: Rect): boolean => Math.abs(a.w - b.w) <= FRAME_TOLERANCE_PT && Math.abs(a.h - b.h) <= FRAME_TOLERANCE_PT;

/**
 * What no longer stands of the picture for an action at `points`, or undefined: the first window it showed (front to back) that is not
 * on screen now (closed, minimised, on another Space), or moved, or resized — but a passing one (`passing`). `now` is the helper's
 * `windows` answer for the picture's apps; a window it lists that the picture did not show is not staleness by itself (the hit test
 * catches one that lies over the point).
 */
export function shotChange(shot: Pick<ShotGeometry, 'windows'>, now: readonly { id: number; frame: Rect; onScreen?: boolean }[],
  points: readonly Pt[] = []): ShotChange | undefined {
  for (const w of shot.windows) {
    const current = now.find((n) => n.id === w.id && n.onScreen !== false);
    if (current && sameFrame(current.frame, w.frame)) continue;
    if (passing(w, current, points)) continue;
    const kind = !current ? 'closed' : sameSize(current.frame, w.frame) ? 'moved' : 'resized';
    return {
      kind, bundleId: w.bundleId, size: { w: w.frame.w, h: w.frame.h }, ...(w.layer !== undefined ? { layer: w.layer } : {}),
      atPoint: atAnyPoint(w.frame, points) || (!!current && atAnyPoint(current.frame, points)),
    };
  }
  return undefined;
}

/** Whether the picture no longer stands for an action at `points` (`shotChange`). */
export function shotStale(shot: Pick<ShotGeometry, 'windows'>, now: readonly { id: number; frame: Rect; onScreen?: boolean }[],
  points: readonly Pt[] = []): boolean {
  return shotChange(shot, now, points) !== undefined;
}
