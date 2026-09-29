// Where a click lands (docs/ARCHITECTURE.md §5.21, plan §5.2 "Coordinates"). The model's (x, y) are pixels of the session's LATEST
// screenshot, which the helper took of a crop of one display at some scale; these map them to CoreGraphics global points (origin at the
// top-left of the main display, so a display left of or above it has negative coordinates) and say whether that picture still stands.
// Pure: the unit tests cover several displays, Retina and fitted scales, crops and negative origins.
//
//   global = origin + (x, y) / scale        origin: the global point of the image's top-left pixel; scale: image pixels per point
//
// A picture stands while every window it showed is still on screen where it was (±0.5 pt, the helper's own tolerance): a window that
// moved, resized or closed means some of what the model saw is somewhere else now, and a click read against it could land on anything.

import type { Pt, Rect } from './wire';

/** What main keeps of a screenshot to read coordinates against: the helper's answer (origin, scale, size, the windows it showed). */
export interface ShotGeometry {
  origin: Pt;
  /** Image pixels per point: the display's backing scale, or less when the crop was fitted into the model's box. */
  scale: number;
  width: number;
  height: number;
  /** The windows in the picture, front to back, in global points. */
  windows: readonly { id: number; bundleId: string; frame: Rect }[];
}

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

/**
 * Whether the picture no longer stands: a window it showed is not on screen now (closed, minimised, on another Space), or it moved or
 * resized. `now` is the helper's `windows` answer for the picture's apps; a window it lists that the picture did not show is not staleness
 * by itself (the hit test catches one that lies over the point).
 */
export function shotStale(shot: Pick<ShotGeometry, 'windows'>, now: readonly { id: number; frame: Rect; onScreen?: boolean }[]): boolean {
  return shot.windows.some((w) => {
    const current = now.find((n) => n.id === w.id && n.onScreen !== false);
    return !current || !sameFrame(current.frame, w.frame);
  });
}
