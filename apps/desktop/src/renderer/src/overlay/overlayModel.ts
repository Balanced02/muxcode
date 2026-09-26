// What main pushes to each overlay window (plan §6.1; ARCHITECTURE §5.21): the one model every display shares, the display this window
// covers and the app's theme — `@shared/computer`'s OverlayView. The overlay preload (`src/preload/overlay.ts`) exposes
// `window.muxOverlay`; the page never sees `window.mux`.
//
// Global points throughout (CoreGraphics, origin at the main display's top-left); the page subtracts its own display's origin.

import type { ComputerRect, MuxOverlayApi, OverlayDisplay } from '@shared/computer';

export type {
  ComputerPoint as OverlayPoint, ComputerRect as OverlayRect, MuxOverlayApi, OverlayAppChip as AppChip, OverlayDisplay, OverlayModel, OverlayView,
} from '@shared/computer';
export type OverlayPhase = import('@shared/computer').OverlayModel['phase'];

declare global {
  interface Window {
    /** Exposed by the overlay preload inside main's overlay windows. Absent in a plain browser (the page then shows its mock). */
    muxOverlay?: MuxOverlayApi;
  }
}

/** A rect in this display's own coordinates. */
export function localRect(r: ComputerRect, display: OverlayDisplay): ComputerRect {
  return { x: r.x - display.bounds.x, y: r.y - display.bounds.y, w: r.w, h: r.h };
}

/** Whether any part of a global rect falls on this display. */
export function onDisplay(r: ComputerRect, display: OverlayDisplay): boolean {
  const b = display.bounds;
  return r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y;
}
