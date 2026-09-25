// The Agents graph's wheel, trackpad and pinch input (graph/wheelZoom.ts; DESIGN §6.1 "Live graph", Zoom): which device an event came
// from, what it does under each modifier and setting, one animation frame's events summed, and the zoom maths the buttons, keys and
// double-click share. The DOM side of each event (what Blink reports for a given number of ticks and pixels, at a UI scale) is what
// Electron 44.4.1 measured through webContents.sendInputEvent; the device side (a notch is whole ticks with a ~4 px delta, a trackpad
// is ticks = delta / 40) is Chromium's macOS event builder, from its source (wheelZoom.ts's header).
import { describe, expect, it } from 'vitest';
import { COMPACT, FULL, FULL_MIN_SCALE, MIN_FIT_SCALE, STANDARD, STANDARD_MIN_SCALE, ZOOM_MAX, ZOOM_MIN, clampZoom } from '../../../../../src/renderer/src/components/session/agents/graph/graphLayout';
import { zoomKey } from '../../../../../src/renderer/src/components/session/agents/graph/useGraphKeyboard';
import {
  addToFrame,
  applyWheelFrame,
  classifyWheel,
  emptyWheelFrame,
  emptyWheelMemory,
  LINE_PX,
  MAX_EVENT_PX,
  TRACKPAD_HOLD_MS,
  trackWheel,
  wheelAction,
  wheelEvidence,
  wheelPixels,
  ZOOM_STEP,
  zoomAbout,
  zoomSteps,
  type WheelSample,
} from '../../../../../src/renderer/src/components/session/agents/graph/wheelZoom';

const ev = (p: Partial<WheelSample>): WheelSample => ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...p });
/** A slow mouse-wheel notch on macOS Chromium: 0.1 line (16.16 fixed point) × 40 px, one tick. Measured at 100 % in Electron 44.4.1. */
const MAC_NOTCH_DOWN = ev({ deltaY: 4.000244140625, wheelDeltaY: -120 });
const MAC_NOTCH_UP = ev({ deltaY: -4.000244140625, wheelDeltaY: 120 });
/** A trackpad's two-finger scroll: 6 px with 1 px of drift, ticks = delta / 40. Measured at 100 %: wheelDelta 3 × the delta. */
const TRACKPAD = ev({ deltaX: 1, deltaY: 6, wheelDeltaX: -3, wheelDeltaY: -18 });
/** The same three, measured at a 110 % and a 150 % UI scale: Blink divides deltaY and wheelDeltaY by the zoom (and truncates wheelDelta). */
const AT_110 = {
  notch: ev({ deltaY: -3.6365855035654957, wheelDeltaY: 109 }),
  fastNotch: ev({ deltaY: -36.36363557547579, wheelDeltaY: 109 }),
  trackpad: ev({ deltaX: 0.9090908893868948, deltaY: 5.4545453363213685, wheelDeltaX: -2, wheelDeltaY: -16 }),
  flick: ev({ deltaY: 36.36363557547579, wheelDeltaY: -109 }),
};
const AT_150 = {
  notch: ev({ deltaY: 2.6668294270833335, wheelDeltaY: -80 }),
  trackpad: ev({ deltaX: 0.6666666666666666, deltaY: 4, wheelDeltaX: -2, wheelDeltaY: -12 }),
  flick: ev({ deltaY: 26.666666666666668, wheelDeltaY: -80 }),
};
const PAGE = { w: 1000, h: 600 };
const LN = Math.log(ZOOM_STEP);

describe('classifyWheel: a mouse-wheel notch or continuous input, conservatively', () => {
  it('a LINE or PAGE delta is a wheel (Firefox; Chromium with "scroll a page at a time")', () => {
    expect(classifyWheel(ev({ deltaMode: 1, deltaY: 3 }))).toBe('notch');
    expect(classifyWheel(ev({ deltaMode: 2, deltaY: -1 }))).toBe('notch');
    // Even straight after trackpad input: a LINE is never a trackpad.
    expect(classifyWheel(ev({ deltaMode: 1, deltaY: 3 }), { sinceContinuousMs: 10 })).toBe('notch');
  });

  it('a Chromium notch: wheelDeltaY a multiple of 120 against deltaY, whatever size the OS made deltaY', () => {
    expect(classifyWheel(MAC_NOTCH_DOWN)).toBe('notch');
    expect(classifyWheel(MAC_NOTCH_UP)).toBe('notch');
    // A fast spin on macOS (0.3 line, two ticks), and Windows' 100 px notch.
    expect(classifyWheel(ev({ deltaY: 12.0007, wheelDeltaY: -240 }))).toBe('notch');
    expect(classifyWheel(ev({ deltaY: 100, wheelDeltaY: -120 }))).toBe('notch');
  });

  it('at a 110 % or 150 % UI scale a notch reads 109 or 80, still one tick once the page zoom is put back', () => {
    expect(classifyWheel(AT_110.notch, { pageZoom: 1.1 })).toBe('notch');
    expect(classifyWheel(AT_150.notch, { pageZoom: 1.5 })).toBe('notch');
    // Without the UI scale it is not a whole tick: unsure, so continuous (it pans, as before).
    expect(classifyWheel(AT_110.notch, { pageZoom: 1 })).toBe('continuous');
    expect(classifyWheel(AT_150.notch)).toBe('continuous');
    // The trackpad stays a trackpad at every scale.
    expect(classifyWheel(AT_110.trackpad, { pageZoom: 1.1 })).toBe('continuous');
    expect(classifyWheel(AT_150.trackpad, { pageZoom: 1.5 })).toBe('continuous');
  });

  it('a trackpad is continuous: small deltas, drift, wheelDelta 3 × the delta, no ticks for a pinch', () => {
    expect(classifyWheel(TRACKPAD)).toBe('continuous');
    expect(classifyWheel(ev({ deltaY: 2.5, wheelDeltaY: -7 }))).toBe('continuous');
    expect(classifyWheel(ev({ deltaY: -3, wheelDeltaY: 9 }))).toBe('continuous');
    // A pinch: Ctrl, a fractional deltaY, no wheel ticks.
    expect(classifyWheel(ev({ ctrlKey: true, deltaY: -2.37, wheelDeltaY: 0 }))).toBe('continuous');
  });

  it('a fast flick that lands on 40 px (one whole tick) is still the trackpad: |wheelDeltaY| = 3 × |deltaY|, at every scale', () => {
    expect(classifyWheel(ev({ deltaY: 40, wheelDeltaY: -120 }))).toBe('continuous');
    expect(classifyWheel(ev({ deltaY: -80, wheelDeltaY: 240 }))).toBe('continuous');
    expect(classifyWheel(AT_110.flick, { pageZoom: 1.1 })).toBe('continuous');
    expect(classifyWheel(AT_150.flick, { pageZoom: 1.5 })).toBe('continuous');
    // The price of being conservative: on its own (no notch just before it), a notch the OS accelerated to exactly one line looks the
    // same, and pans. Mid-spin it stays a notch (below).
    expect(classifyWheel(AT_110.fastNotch, { pageZoom: 1.1 })).toBe('continuous');
  });

  it('anything sideways, the wrong sign, or no wheelDeltaY at all (not Chromium) is continuous', () => {
    expect(classifyWheel(ev({ deltaX: 0.5, deltaY: 4.000244140625, wheelDeltaY: -120 }))).toBe('continuous');
    expect(classifyWheel(ev({ deltaY: 4.000244140625, wheelDeltaX: -120, wheelDeltaY: -120 }))).toBe('continuous');
    expect(classifyWheel(ev({ deltaY: 4.000244140625, wheelDeltaY: 120 }))).toBe('continuous');
    expect(classifyWheel(ev({ deltaY: 0, wheelDeltaY: -120 }))).toBe('continuous');
    expect(classifyWheel(ev({ deltaY: 100 }))).toBe('continuous');
    expect(classifyWheel(ev({ deltaY: 4.000244140625, wheelDeltaY: -100 }))).toBe('continuous');
  });

  it(`within ${TRACKPAD_HOLD_MS} ms of continuous input a notch-shaped event is still the trackpad (a momentum tail)`, () => {
    expect(classifyWheel(MAC_NOTCH_DOWN, { sinceContinuousMs: 16 })).toBe('continuous');
    expect(classifyWheel(MAC_NOTCH_DOWN, { sinceContinuousMs: TRACKPAD_HOLD_MS - 1 })).toBe('continuous');
    expect(classifyWheel(MAC_NOTCH_DOWN, { sinceContinuousMs: TRACKPAD_HOLD_MS })).toBe('notch');
    expect(classifyWheel(MAC_NOTCH_DOWN, { sinceContinuousMs: Infinity })).toBe('notch');
  });

  it(`an unsure event (whole ticks that are also 3 × the delta) is the wheel within ${TRACKPAD_HOLD_MS} ms of a notch, else the trackpad`, () => {
    const WHOLE_LINE = ev({ deltaY: 40, wheelDeltaY: -120 });
    expect(wheelEvidence(WHOLE_LINE)).toBe('unsure');
    expect(wheelEvidence(AT_110.fastNotch, 1.1)).toBe('unsure');
    expect(classifyWheel(WHOLE_LINE)).toBe('continuous');
    expect(classifyWheel(WHOLE_LINE, { sinceNotchMs: 30 })).toBe('notch');
    expect(classifyWheel(AT_110.fastNotch, { pageZoom: 1.1, sinceNotchMs: 30 })).toBe('notch');
    expect(classifyWheel(WHOLE_LINE, { sinceNotchMs: TRACKPAD_HOLD_MS })).toBe('continuous');
    // Trackpad evidence wins over a recent notch.
    expect(classifyWheel(WHOLE_LINE, { sinceNotchMs: 30, sinceContinuousMs: 20 })).toBe('continuous');
    // A trackpad's ordinary events are continuous by their own fields, recent notch or not.
    expect(classifyWheel(TRACKPAD, { sinceNotchMs: 30 })).toBe('continuous');
  });

  it('a sideways-only event is judged on its own axis: Shift + a notch (macOS moves it to deltaX) is a notch, a sideways swipe is not', () => {
    expect(wheelEvidence(ev({ shiftKey: true, deltaX: 4.000244140625, wheelDeltaX: -120, wheelDeltaY: 0 }))).toBe('notch');
    expect(wheelEvidence(ev({ deltaX: 6, wheelDeltaX: -18, wheelDeltaY: 0 }))).toBe('continuous');
    expect(wheelEvidence(ev({ deltaX: 40, wheelDeltaX: -120, wheelDeltaY: 0 }))).toBe('unsure');
    // Nothing moved at all, or a pinch (no ticks): continuous.
    expect(wheelEvidence(ev({ wheelDeltaY: 0 }))).toBe('continuous');
    expect(wheelEvidence(ev({ ctrlKey: true, deltaY: -2.37, wheelDeltaY: 0 }))).toBe('continuous');
  });
});

describe('trackWheel: what the viewport remembers between events', () => {
  const WHOLE_LINE_UP = ev({ deltaY: -40, wheelDeltaY: 120 });
  /** Run events `gap` ms apart; the devices they were taken for. */
  const run = (events: WheelSample[], gap = 30, memory = emptyWheelMemory()) => {
    const out: string[] = [];
    events.forEach((e, i) => {
      const r = trackWheel(e, 1000 + i * gap, memory);
      memory = r.memory;
      out.push(r.device);
    });
    return out;
  };

  it('a spin stays a spin through a notch macOS accelerated to whole lines', () => {
    expect(run([MAC_NOTCH_UP, MAC_NOTCH_UP, WHOLE_LINE_UP, MAC_NOTCH_UP, MAC_NOTCH_UP])).toEqual(['notch', 'notch', 'notch', 'notch', 'notch']);
  });

  it('only continuous evidence holds: a held or an unsure event never extends the hold', () => {
    // A lone unsure event is the trackpad, but it holds nothing: the notch straight after it is a notch.
    expect(run([WHOLE_LINE_UP, MAC_NOTCH_UP])).toEqual(['continuous', 'notch']);
    // A trackpad event holds the next 250 ms; a notch-shaped event in that window is held, and does not extend it (150 + 150 ms).
    expect(run([TRACKPAD, MAC_NOTCH_UP, MAC_NOTCH_UP], 150)).toEqual(['continuous', 'continuous', 'notch']);
    // A trackpad's own stream keeps the hold alive, flick on a whole tick included.
    expect(run([TRACKPAD, TRACKPAD, ev({ deltaY: 40, wheelDeltaY: -120 }), TRACKPAD, MAC_NOTCH_DOWN], 100)).toEqual([
      'continuous', 'continuous', 'continuous', 'continuous', 'continuous',
    ]);
    // Shift + a notch holds nothing either.
    expect(run([ev({ shiftKey: true, deltaX: 4.000244140625, wheelDeltaX: -120, wheelDeltaY: 0 }), MAC_NOTCH_UP])).toEqual(['notch', 'notch']);
  });
});

describe('wheelPixels', () => {
  it('pixels pass through; LINEs are 40 px (Chromium on macOS); PAGEs are the viewport', () => {
    expect(wheelPixels(ev({ deltaX: 1.5, deltaY: -2.25 }), PAGE)).toEqual({ x: 1.5, y: -2.25 });
    expect(wheelPixels(ev({ deltaMode: 1, deltaX: -1, deltaY: 3 }), PAGE)).toEqual({ x: -LINE_PX, y: 3 * LINE_PX });
    expect(wheelPixels(ev({ deltaMode: 2, deltaX: 1, deltaY: -1 }), PAGE)).toEqual({ x: 1000, y: -600 });
  });
});

describe('wheelAction', () => {
  const zoomIn = { kind: 'zoom', log: LN };
  const zoomOut = { kind: 'zoom', log: -LN };
  const act = (e: WheelSample, mouseWheel: 'zoom' | 'scroll' = 'zoom') => wheelAction(e, classifyWheel(e), { mouseWheel, page: PAGE });

  it('⌘ or Ctrl + a notch is exactly one step, both ways, however large the notch', () => {
    for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
      expect(act({ ...MAC_NOTCH_UP, ...mod })).toEqual(zoomIn);
      expect(act({ ...MAC_NOTCH_DOWN, ...mod })).toEqual(zoomOut);
      expect(act(ev({ deltaY: 400, wheelDeltaY: -600, ...mod }))).toEqual(zoomOut);
      expect(act(ev({ deltaMode: 1, deltaY: -3, ...mod }))).toEqual(zoomIn);
    }
    // ...and the setting does not matter.
    expect(act({ ...MAC_NOTCH_UP, metaKey: true }, 'scroll')).toEqual(zoomIn);
  });

  it('a pinch and ⌘ + a trackpad scroll zoom exponentially (e^(−deltaY / 100)), each event clamped', () => {
    expect(act(ev({ ctrlKey: true, deltaY: -2.5, wheelDeltaY: 0 }))).toEqual({ kind: 'zoom', log: 0.025 });
    expect(act({ ...TRACKPAD, metaKey: true })).toEqual({ kind: 'zoom', log: -0.06 });
    // Blink divided the pinch's deltaY by the UI scale; zoom multiplies it back, so the pinch keeps pace with the fingers.
    const pinch150 = wheelAction(ev({ ctrlKey: true, deltaY: -2.5 / 1.5, wheelDeltaY: 0 }), 'continuous', { mouseWheel: 'zoom', page: PAGE, pageZoom: 1.5 });
    expect(pinch150.kind === 'zoom' && pinch150.log).toBeCloseTo(0.025, 12);
    expect(act(ev({ ctrlKey: true, deltaY: 500, wheelDeltaY: 0 }))).toEqual({ kind: 'zoom', log: -MAX_EVENT_PX * 0.01 });
    expect(act(ev({ ctrlKey: true, deltaY: -500, wheelDeltaY: 0 }))).toEqual({ kind: 'zoom', log: MAX_EVENT_PX * 0.01 });
    // A zoom modifier wins over Shift: a pinch never pans.
    expect(act(ev({ ctrlKey: true, shiftKey: true, deltaY: -2.5, wheelDeltaY: 0 }))).toEqual({ kind: 'zoom', log: 0.025 });
    // Nothing vertical to zoom by.
    expect(act(ev({ metaKey: true, deltaX: 5, wheelDeltaX: -15 }))).toEqual({ kind: 'none' });
  });

  it('Shift pans sideways from whichever axis carries it, whatever the setting', () => {
    // macOS turns Shift + a wheel into deltaX; a trackpad keeps deltaY.
    expect(act(ev({ shiftKey: true, deltaX: 4.000244140625, wheelDeltaX: -120 }))).toEqual({ kind: 'pan', dx: 4.000244140625, dy: 0 });
    expect(act(ev({ shiftKey: true, deltaX: 0.5, deltaY: 6, wheelDeltaY: -18 }))).toEqual({ kind: 'pan', dx: 6, dy: 0 });
    expect(act({ ...MAC_NOTCH_DOWN, shiftKey: true }, 'zoom')).toEqual({ kind: 'pan', dx: 4.000244140625, dy: 0 });
    expect(act(ev({ shiftKey: true, deltaMode: 1, deltaY: 3 }))).toEqual({ kind: 'pan', dx: 120, dy: 0 });
  });

  it('a plain notch zooms with "Zooms" and pans with "Scrolls"; a trackpad scroll always pans', () => {
    expect(act(MAC_NOTCH_UP, 'zoom')).toEqual(zoomIn);
    expect(act(MAC_NOTCH_DOWN, 'zoom')).toEqual(zoomOut);
    expect(act(MAC_NOTCH_DOWN, 'scroll')).toEqual({ kind: 'pan', dx: 0, dy: 4.000244140625 });
    expect(act(ev({ deltaMode: 1, deltaY: 3 }), 'scroll')).toEqual({ kind: 'pan', dx: 0, dy: 120 });
    for (const mode of ['zoom', 'scroll'] as const) expect(act(TRACKPAD, mode)).toEqual({ kind: 'pan', dx: 1, dy: 6 });
    // A tilt wheel's sideways notch has nothing vertical to zoom by: it pans.
    expect(act(ev({ deltaMode: 1, deltaX: 2 }), 'zoom')).toEqual({ kind: 'pan', dx: 80, dy: 0 });
    expect(act(ev({}), 'zoom')).toEqual({ kind: 'none' });
  });
});

describe('a frame of wheel events, and the view', () => {
  it('sums a frame: zooms multiply about the latest pointer, pans add, nothing is nothing', () => {
    let f = emptyWheelFrame();
    f = addToFrame(f, { kind: 'zoom', log: LN }, { x: 10, y: 20 });
    f = addToFrame(f, { kind: 'zoom', log: LN }, { x: 30, y: 40 });
    f = addToFrame(f, { kind: 'pan', dx: 3, dy: -4 }, { x: 0, y: 0 });
    f = addToFrame(f, { kind: 'pan', dx: 1, dy: 1 }, { x: 0, y: 0 });
    f = addToFrame(f, { kind: 'none' }, { x: 99, y: 99 });
    expect(f).toEqual({ log: 2 * LN, dx: 4, dy: -3, at: { x: 30, y: 40 } });
    const v = { x: 0, y: 0, z: 1 };
    const next = applyWheelFrame(v, f);
    expect(next.z).toBeCloseTo(ZOOM_STEP ** 2, 6);
    // Zoomed about (30, 40), then panned by (−4, +3).
    expect(next.x).toBeCloseTo(30 - 30 * next.z - 4, 6);
    expect(next.y).toBeCloseTo(40 - 40 * next.z + 3, 6);
    expect(applyWheelFrame(v, emptyWheelFrame())).toBe(v);
  });

  it('zoomAbout keeps the world point under the pointer where it was', () => {
    const v = { x: 120, y: -40, z: 0.85 };
    const px = 400;
    const py = 260;
    const next = zoomAbout(v, 1.7, px, py);
    expect((px - next.x) / next.z).toBeCloseTo((px - v.x) / v.z, 9);
    expect((py - next.y) / next.z).toBeCloseTo((py - v.y) / v.z, 9);
  });

  it('a step in and a step out land back exactly; the user range is 25–200 % and a limit changes nothing', () => {
    const v = { x: 0, y: 0, z: 1 };
    const inOnce = zoomSteps(v, 1, 500, 300);
    expect(inOnce.z).toBe(1.15);
    expect(zoomSteps(inOnce, -1, 500, 300).z).toBe(1);
    expect(zoomSteps({ x: 0, y: 0, z: 0.855 }, 1, 0, 0).z).toBe(0.98325);
    // Three steps at once (one frame of three notches) are three steps one at a time, to the readout's precision and well beyond.
    expect(zoomSteps({ ...v, z: 0.855 }, 3, 0, 0).z).toBeCloseTo(zoomSteps(zoomSteps(zoomSteps({ ...v, z: 0.855 }, 1, 0, 0), 1, 0, 0), 1, 0, 0).z, 5);
    expect(zoomSteps(v, 40, 0, 0).z).toBe(2);
    expect(zoomSteps(v, -40, 0, 0).z).toBe(0.25);
    const top = { x: 5, y: 5, z: 2 };
    expect(zoomSteps(top, 1, 100, 100)).toBe(top);
  });
});

describe('the user zoom range stays apart from the density thresholds (Z6)', () => {
  it('25–200 % for the user; Fit keeps full ≥ 85 %, standard ≥ 80 %, compact held at 75 %', () => {
    expect([ZOOM_MIN, ZOOM_MAX]).toEqual([0.25, 2]);
    expect(clampZoom(0.1)).toBe(0.25);
    expect(clampZoom(3)).toBe(2);
    expect(clampZoom(1.7)).toBe(1.7);
    expect([FULL_MIN_SCALE, STANDARD_MIN_SCALE, MIN_FIT_SCALE]).toEqual([0.85, 0.8, 0.75]);
    expect([FULL.cardW, STANDARD.cardW, COMPACT.cardW]).toEqual([280, 248, 220]);
  });
});

describe('zoomKey: + = - 0, unmodified only', () => {
  const k = (key: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; defaultPrevented: boolean }> = {}) =>
    zoomKey({ key, metaKey: false, ctrlKey: false, altKey: false, target: null, ...mods });

  it('maps the keys', () => {
    expect(k('+')).toBe('in');
    expect(k('+', { shiftKey: true })).toBe('in');
    expect(k('=')).toBe('in');
    expect(k('-')).toBe('out');
    expect(k('0')).toBe('fit');
    for (const other of ['1', '_', 'a', 'ArrowUp', 'Enter', ' ']) expect(k(other)).toBeUndefined();
  });

  it('leaves ⌘+ / ⌘− / ⌘0 (the app text size), Ctrl, ⌥ and a key already handled alone', () => {
    for (const key of ['+', '=', '-', '0']) {
      expect(k(key, { metaKey: true })).toBeUndefined();
      expect(k(key, { ctrlKey: true })).toBeUndefined();
      expect(k(key, { altKey: true })).toBeUndefined();
      expect(k(key, { defaultPrevented: true })).toBeUndefined();
    }
  });
});
