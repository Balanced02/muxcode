// Wheel, trackpad and pinch input for the Agents graph (DESIGN §6.1 "Live graph", Zoom; ARCHITECTURE §6). Pure: a wheel event's
// fields in, a pan or a zoom out, and the zoom maths the viewport's buttons, keys and double-click share. The viewport gathers one
// animation frame's events into a WheelFrame and applies it once.
//
// The rules (the owner's Z1–Z3):
//   - ⌘ or Ctrl + wheel zooms about the pointer, for a mouse and a trackpad alike. A pinch arrives as a Ctrl + wheel, so it is the same
//     gesture. Shift does not turn a zoom into a pan.
//   - Shift + wheel pans sideways, whatever the setting.
//   - A plain mouse-wheel notch zooms about the pointer (Settings › Mouse wheel "Zooms", the default) or pans ("Scrolls"). A trackpad's
//     two-finger scroll always pans.
//   - A notch is exactly one ZOOM_STEP (× 1.15 in, ÷ 1.15 out), however far the OS accelerated it. Continuous deltas (a pinch, ⌘ + a
//     trackpad scroll) zoom by exp(−deltaY × page zoom / 100), the inverse of Chromium's pinch, so the graph follows the fingers at
//     any UI scale. Each event is clamped to MAX_EVENT_PX so no single event can leap across the range.
//
// Which device sent the event: the DOM does not say, so it is inferred, and conservatively. A wheel taken for a trackpad pans a step,
// which is what it always did; a trackpad taken for a wheel would jump the zoom in the middle of a scroll.
//
// Measured in Electron 44.4.1 (Chromium 152) with tools/wheel-probe.mjs: WebMouseWheelEvents sent through webContents.sendInputEvent
// at page zooms 1, 1.1 and 1.5, read back from the DOM, plus headless Chrome at a real device scale factor of 2. (The unit tests carry
// the numbers.) What Blink puts on the event:
//   - deltaMode is PIXEL (PAGE only for "scroll a page at a time"; Firefox reports a wheel in LINEs). LINE and PAGE are a wheel, and
//     become pixels for panning (LINE_PX, the viewport's size).
//   - wheelDeltaY is the event's wheel ticks × 120; deltaY is its pixel delta. Blink divides BOTH by the page zoom (MuxCode's UI scale)
//     and truncates wheelDelta to an integer: one tick reads 120 at 100 %, 109 at 110 %, 80 at 150 %. The device scale factor
//     scales neither: a Retina screen still reads 120. (Playwright's emulated scale factor does halve both, which a real screen does not.)
//     wheelDelta points the other way from delta.
// What the device puts in the event is not measured here, because there is no physical wheel or trackpad to measure. It comes from
// Chromium's macOS event builder (content's web_input_event_builders_mac.mm):
//   - A mouse-wheel notch (a non-continuous device) is whole ticks — one for a slow notch, more when the OS accelerates it —
//     with a delta of the OS's accelerated line count × 40 px: about 4 px for a slow notch (0.1 line) and far more for a fast spin.
//     So its size says nothing, and it has no sideways part.
//   - A trackpad is continuous (so are a Magic Mouse and a wheel an app smooths): its delta is the pixel delta, often with sideways
//     drift, and its ticks are delta / 40. That makes wheelDeltaY 3 × deltaY at every page zoom (measured: 6 px reads −18 at 100 %,
//     5.45 px reads −16 at 110 %): small, and usually not a whole number of ticks. A fast flick can land on 40 px, which is one whole
//     tick, but the 3 × deltaY relation still gives it away.
//   - A pinch is a Ctrl + wheel with deltaY = −100 · ln(scale) and no ticks, so it is continuous. It is a wheel event like the others,
//     so Blink divides its deltaY by the page zoom too, and continuous zoom multiplies it back.
// So a pixel-mode event's own fields (wheelEvidence) make it a notch only when all of these hold, on the one axis that moved (a notch
// moves one: vertical, or sideways alone for Shift + a wheel, which macOS turns into deltaX, or a tilt wheel):
//   - its wheelDelta × the page zoom is a whole, non-zero number of ticks, of the opposite sign to its delta;
//   - a vertical event has no sideways part;
//   - |wheelDelta| is not 3 × |delta|.
// Fractional ticks, drift, the wrong sign or no ticks at all (a pinch) are continuous. Whole ticks that are also 3 × the delta are
// unsure: a trackpad flick that landed on a whole tick, or a notch the OS accelerated to exactly whole lines (40 px, one tick).
// History then decides (classifyWheel, trackWheel):
//   - within TRACKPAD_HOLD_MS of an event that was continuous by its own fields, every event is the trackpad (a flick's momentum tail);
//   - an unsure event within TRACKPAD_HOLD_MS of a notch is the wheel (the middle of a spin), and on its own it is the trackpad;
//   - only an event continuous by its own fields starts or extends the hold. A held or unsure event never does, or one notch misread in
//     the middle of a spin would hold the next, and the next, and pan the whole rest of the spin. A trackpad's stream keeps the hold
//     alive by itself: its ticks are delta / 40, almost never whole.
// Outside Chromium there is no wheelDeltaY, so a pixel event there is continuous. A lone unsure notch pans with a plain wheel, and
// zooms smoothly with ⌘.

import type { GraphMouseWheel } from '@shared/models';
import { clampZoom } from './graphLayout';

/** One zoom step: a wheel notch, + / −, the buttons and a double-click. In and out are exact inverses. */
export const ZOOM_STEP = 1.15;
const LN_STEP = Math.log(ZOOM_STEP);
/** Pixels per wheel LINE (deltaMode 1): Chromium's own line on macOS (kScrollbarPixelsPerCocoaTick). */
export const LINE_PX = 40;
/** Continuous zoom: the factor is exp(−deltaY × ZOOM_PER_PX), the inverse of Chromium's pinch (deltaY = −100 · ln scale). */
export const ZOOM_PER_PX = 0.01;
/** The most one continuous event may zoom, in deltaY pixels (× 1.35 at most): a stray large delta cannot leap across the range. */
export const MAX_EVENT_PX = 30;
/**
 * For this long after an event continuous by its own fields every event is still the trackpad (a flick's momentum tail); for this long
 * after a notch an unsure event is still the wheel (the middle of a spin).
 */
export const TRACKPAD_HOLD_MS = 250;
/** Chromium's wheel ticks: one notch is 120 of wheelDeltaY. */
const TICK = 120;
/** How far |wheelDeltaY| × page zoom may sit from a whole tick (Blink truncates wheelDelta after dividing it by the zoom, ≤ 1.5 × 1). */
const TICK_SLACK = 2;
/** How far |wheelDeltaY| may sit from 3 × |deltaY| and still be a trackpad (wheelDelta is truncated to an integer). */
const TRACKPAD_SLACK = 1.5;

const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;

/** The fields of a WheelEvent this module reads (a real WheelEvent is one). */
export interface WheelSample {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  /** Chromium's non-standard wheelDeltaX / wheelDeltaY (wheel ticks × 120); absent outside Chromium. */
  wheelDeltaX?: number;
  wheelDeltaY?: number;
}

export type WheelDevice = 'notch' | 'continuous';
/** What one event's own fields say, before any history. 'unsure': whole ticks that are also 3 × the delta (the header). */
export type WheelEvidence = WheelDevice | 'unsure';

export interface WheelContext {
  /** The page zoom Blink divided the deltas by: MuxCode's UI scale (AppSettings.uiScale, the window's Chromium zoom factor). */
  pageZoom?: number;
  /** Milliseconds since the last event continuous by its own fields (wheelEvidence); absent or Infinity when there was none. */
  sinceContinuousMs?: number;
  /** Milliseconds since the last event taken as a notch; absent or Infinity when there was none. */
  sinceNotchMs?: number;
}

const zoomOf = (z: number | undefined) => (z && z > 0 && Number.isFinite(z) ? z : 1);

/** What an event's own fields say about its device, with no history (the header's rules). */
export function wheelEvidence(e: WheelSample, pageZoom?: number): WheelEvidence {
  if (e.deltaMode === DOM_DELTA_LINE || e.deltaMode === DOM_DELTA_PAGE) return 'notch';
  const wy = e.wheelDeltaY;
  if (wy === undefined || !Number.isFinite(wy)) return 'continuous';
  const wx = e.wheelDeltaX ?? 0;
  // A vertical notch has no sideways part: that is a trackpad's drift.
  if (e.deltaY !== 0 && (e.deltaX !== 0 || wx !== 0)) return 'continuous';
  // The one axis that moved: vertical, or sideways alone (Shift + a wheel, which macOS turns into deltaX; a tilt wheel).
  const [d, w] = e.deltaY !== 0 ? [e.deltaY, wy] : [e.deltaX, wx];
  // wheelDelta points the other way from delta (up is positive); anything else is not what Chromium sends for a notch. No ticks at
  // all is a pinch.
  if (d === 0 || !Number.isFinite(w) || w === 0 || Math.sign(w) === Math.sign(d)) return 'continuous';
  // Whole ticks, once the page zoom Blink divided by is put back (109 at 110 % is one tick; 80 at 150 % is one tick).
  const ticks = (Math.abs(w) * zoomOf(pageZoom)) / TICK;
  const whole = Math.round(ticks);
  if (whole < 1 || Math.abs(ticks - whole) * TICK > TICK_SLACK) return 'continuous';
  // The trackpad relation, at every page zoom: wheelDelta = 3 × delta. With whole ticks it could be either device.
  if (Math.abs(Math.abs(w) - 3 * Math.abs(d)) <= TRACKPAD_SLACK) return 'unsure';
  return 'notch';
}

/** A mouse-wheel notch, or continuous input (a trackpad, a pinch, a smooth wheel), from the event and what came before it. */
export function classifyWheel(e: WheelSample, ctx: WheelContext = {}): WheelDevice {
  // A LINE or a PAGE is never a trackpad, whatever came before.
  if (e.deltaMode === DOM_DELTA_LINE || e.deltaMode === DOM_DELTA_PAGE) return 'notch';
  const evidence = wheelEvidence(e, ctx.pageZoom);
  if (evidence === 'continuous' || (ctx.sinceContinuousMs ?? Infinity) < TRACKPAD_HOLD_MS) return 'continuous';
  if (evidence === 'notch') return 'notch';
  // Unsure: in the middle of a spin it is the wheel; on its own, the trackpad.
  return (ctx.sinceNotchMs ?? Infinity) < TRACKPAD_HOLD_MS ? 'notch' : 'continuous';
}

/** What the viewport remembers between wheel events: when (the events' timeStamps, ms) the last of each kind came. */
export interface WheelMemory {
  /** The last event continuous by its own fields: it holds the next TRACKPAD_HOLD_MS as the trackpad. */
  continuousAt: number;
  /** The last event taken as a notch. */
  notchAt: number;
}

export const emptyWheelMemory = (): WheelMemory => ({ continuousAt: -Infinity, notchAt: -Infinity });

/**
 * Classify an event at time `t` against `memory`, and what to remember for the next one. Only an event continuous by its own fields
 * starts or extends the trackpad hold: a held or an unsure event does not, so one notch misread mid-spin cannot pan the rest of it.
 */
export function trackWheel(e: WheelSample, t: number, memory: WheelMemory, pageZoom?: number): { device: WheelDevice; memory: WheelMemory } {
  const device = classifyWheel(e, { pageZoom, sinceContinuousMs: t - memory.continuousAt, sinceNotchMs: t - memory.notchAt });
  const evidence = wheelEvidence(e, pageZoom);
  return {
    device,
    memory: {
      continuousAt: evidence === 'continuous' ? t : memory.continuousAt,
      notchAt: device === 'notch' ? t : memory.notchAt,
    },
  };
}

/** A wheel event's deltas in CSS pixels: LINEs × LINE_PX, PAGEs × the viewport's width or height. */
export function wheelPixels(e: WheelSample, page: { w: number; h: number }): { x: number; y: number } {
  const kx = e.deltaMode === DOM_DELTA_LINE ? LINE_PX : e.deltaMode === DOM_DELTA_PAGE ? page.w : 1;
  const ky = e.deltaMode === DOM_DELTA_LINE ? LINE_PX : e.deltaMode === DOM_DELTA_PAGE ? page.h : 1;
  return { x: e.deltaX * kx, y: e.deltaY * ky };
}

/** What one wheel event does: zoom by e^log about the pointer, pan by (dx, dy) (the view moves by −dx, −dy), or nothing. */
export type WheelAction = { kind: 'zoom'; log: number } | { kind: 'pan'; dx: number; dy: number } | { kind: 'none' };

export interface WheelOptions {
  /** Settings › Mouse wheel: what a plain notch does. */
  mouseWheel: GraphMouseWheel;
  /** The viewport's size, for PAGE deltas. */
  page: { w: number; h: number };
  /** The UI scale Blink divided the deltas by: continuous zoom multiplies it back, so a pinch keeps pace with the fingers at any scale. */
  pageZoom?: number;
}

const NONE: WheelAction = { kind: 'none' };
const notchZoom = (y: number): WheelAction => ({ kind: 'zoom', log: y < 0 ? LN_STEP : -LN_STEP });

export function wheelAction(e: WheelSample, device: WheelDevice, opts: WheelOptions): WheelAction {
  const { x, y } = wheelPixels(e, opts.page);
  if (e.ctrlKey || e.metaKey) {
    if (y === 0) return NONE;
    if (device === 'notch') return notchZoom(y);
    const px = y * zoomOf(opts.pageZoom);
    return { kind: 'zoom', log: -Math.max(-MAX_EVENT_PX, Math.min(MAX_EVENT_PX, px)) * ZOOM_PER_PX };
  }
  if (e.shiftKey) {
    // Sideways, from whichever axis carries the scroll: macOS turns Shift + a wheel into deltaX, while a trackpad keeps deltaY.
    const dx = Math.abs(x) >= Math.abs(y) ? x : y;
    return dx === 0 ? NONE : { kind: 'pan', dx, dy: 0 };
  }
  if (device === 'notch' && opts.mouseWheel === 'zoom' && y !== 0) return notchZoom(y);
  if (x === 0 && y === 0) return NONE;
  return { kind: 'pan', dx: x, dy: y };
}

// ---- one animation frame's worth ------------------------------------------------------------------------------------------------

/** The wheel events of one animation frame, summed: zooms multiply (their logs add) about the latest pointer, and pans add. */
export interface WheelFrame {
  log: number;
  dx: number;
  dy: number;
  /** Where the latest zoom was aimed, in viewport pixels. */
  at: { x: number; y: number } | null;
}

export const emptyWheelFrame = (): WheelFrame => ({ log: 0, dx: 0, dy: 0, at: null });

export function addToFrame(f: WheelFrame, a: WheelAction, at: { x: number; y: number }): WheelFrame {
  if (a.kind === 'zoom') return { ...f, log: f.log + a.log, at };
  if (a.kind === 'pan') return { ...f, dx: f.dx + a.dx, dy: f.dy + a.dy };
  return f;
}

// ---- the view ---------------------------------------------------------------------------------------------------------------------

/** The world's translate (x, y) and scale (z) in the viewport. */
export interface ViewState {
  x: number;
  y: number;
  z: number;
}

/** Six decimals, so a step in and a step out land back on exactly the zoom they started from. */
const roundZoom = (z: number) => Math.round(z * 1e6) / 1e6;

/**
 * Zoom by `factor` about the viewport point (px, py), so the world point under it stays under it, within the user range (clampZoom).
 * Returns `v` itself when the zoom does not change (already at a limit).
 */
export function zoomAbout(v: ViewState, factor: number, px: number, py: number): ViewState {
  const z = roundZoom(clampZoom(v.z * factor));
  if (z === v.z) return v;
  return { z, x: px - ((px - v.x) * z) / v.z, y: py - ((py - v.y) * z) / v.z };
}

/** `n` zoom steps (negative: out) about (px, py). */
export function zoomSteps(v: ViewState, n: number, px: number, py: number): ViewState {
  return zoomAbout(v, Math.exp(n * LN_STEP), px, py);
}

/** A frame's zoom about its pointer, then its pan. Returns `v` itself when nothing changes. */
export function applyWheelFrame(v: ViewState, f: WheelFrame): ViewState {
  let next = f.log !== 0 && f.at ? zoomAbout(v, Math.exp(f.log), f.at.x, f.at.y) : v;
  if (f.dx !== 0 || f.dy !== 0) next = { ...next, x: next.x - f.dx, y: next.y - f.dy };
  return next;
}
