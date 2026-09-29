// The overlay (ARCHITECTURE §5.21, plan §6.1): one window per display, created with the options that keep it transparent, click-through,
// content-protected, on every Space and never focused; the model pushed to each with its own display; click-through except over the Stop
// pill; rebuilt when displays change; the pill small, in the bottom-right corner of the target display's WORK AREA (16 pt in: never over
// the Dock or the menu bar), narrower without double Esc; the menu-bar item while it shows. And the source scan that keeps every
// focus-taking call out of src/main/computer (noFocusTheft, like the agent browser's).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { stopPillOpenRect, stopPillRect, type ComputerRect, type OverlayDisplay, type OverlayView } from '@shared/computer';
import { ZOOM_STEPS } from '@shared/zoom';
import { OVERLAY_PARTITION, isOverlayUrl, overlayUrl, overlayWindowOptions, windowNumberOf } from '../../../../src/main/computer/electronOverlay';
import {
  OFF_INPUT, OverlayManager, STOP_PILL, TRAY_TITLE, stopBarRect, type ComputerUiBindings, type OverlayInput, type OverlayWindowHandle,
} from '../../../../src/main/computer/overlay';

const MAIN: OverlayDisplay & { primary: boolean } = { id: 1, bounds: { x: 0, y: 0, w: 1512, h: 982 }, workArea: { x: 0, y: 33, w: 1512, h: 890 }, primary: true };
const SIDE: OverlayDisplay & { primary: boolean } = { id: 2, bounds: { x: 1512, y: 0, w: 1920, h: 1080 }, workArea: { x: 1512, y: 25, w: 1920, h: 1055 }, primary: false };

interface FakeWindow extends OverlayWindowHandle { display: OverlayDisplay; views: OverlayView[]; clickThrough: boolean[]; shown: number; hidden: number; destroyed: boolean }

function bindings(displays: (OverlayDisplay & { primary: boolean })[]) {
  const windows: FakeWindow[] = [];
  const tray: { title?: string; tooltip?: string; hidden: number; menu?: { stop: () => void; showSession?: () => void } } = { hidden: 0 };
  let changed: (() => void) | undefined;
  const shownSessions: string[] = [];
  let next = 100;
  const ui: ComputerUiBindings = {
    displays: () => displays,
    onDisplaysChanged: (cb) => {
      changed = cb;
      return () => { changed = undefined; };
    },
    createOverlay(display) {
      const id = next++;
      const w: FakeWindow = {
        display, views: [], clickThrough: [], shown: 0, hidden: 0, destroyed: false,
        windowNumber: () => id, send: (v) => void w.views.push(v), setClickThrough: (t) => void w.clickThrough.push(t),
        setBounds: (r: ComputerRect) => { w.display = { ...w.display, bounds: r }; }, showInactive: () => { w.shown++; }, hide: () => { w.hidden++; },
        destroy: () => { w.destroyed = true; }, contentsId: () => id + 1000,
      };
      windows.push(w);
      return w;
    },
    theme: () => 'dark',
    showTray: (title, tooltip, menu) => Object.assign(tray, { title, tooltip, menu }),
    hideTray: () => { tray.hidden++; },
    showSession: (id) => void shownSessions.push(id),
  };
  return { ui, windows, tray, shownSessions, fire: () => changed?.() };
}

const VIEWING: OverlayInput = {
  ...OFF_INPUT, phase: 'viewing', conversationId: 'c1', sessionTitle: 'Harbor report', accountAlias: 'claude', action: 'Taking a screenshot of Preview',
  scope: { click: [], type: [], see: [{ bundleId: 'com.apple.Preview', name: 'Preview' }] },
  windows: [{ frame: { x: 120, y: 90, w: 900, h: 640 }, level: 'see', app: 'Preview' }],
};

describe('OverlayManager', () => {
  it('one window per display, each told its own display; shown without focus; the tray while it shows; off hides all at once', () => {
    const b = bindings([MAIN, SIDE]);
    const layouts: unknown[] = [];
    const m = new OverlayManager({ ui: b.ui, onStop: vi.fn(), onLayout: (l) => layouts.push(l) });
    m.update(VIEWING);
    expect(b.windows.map((w) => w.display.id)).toEqual([1, 2]);
    expect(b.windows.every((w) => w.shown === 1)).toBe(true);
    expect(b.windows.every((w) => w.clickThrough[0] === true)).toBe(true);
    const [first, second] = b.windows.map((w) => w.views.at(-1)!);
    expect(first!.display.id).toBe(1);
    expect(second!.display.id).toBe(2);
    expect(first!.model).toMatchObject({ phase: 'viewing', barDisplayId: 1, stopBar: stopBarRect(MAIN, false), esc: false, conversationId: 'c1' });
    expect(first!.theme).toBe('dark');
    expect(b.tray.title).toBe(TRAY_TITLE.viewing);
    expect(layouts.at(-1)).toEqual({ windowIds: [100, 101], stopBar: stopBarRect(MAIN, false) });
    m.update(OFF_INPUT);
    expect(b.windows.every((w) => w.hidden === 1)).toBe(true);
    expect(b.tray.hidden).toBe(1);
    expect(layouts.at(-1)).toEqual({ windowIds: [100, 101], stopBar: null });
  });

  it('the menu-bar item says what Claude is doing: ✱ Claude while it clicks, ⏸ Paused while an action waits for the owner, 👁 while it looks', () => {
    const b = bindings([MAIN]);
    // Pushes are coalesced (at most 20 a second): each update below is flushed before it is read.
    let queued: (() => void) | undefined;
    const m = new OverlayManager({ ui: b.ui, onStop: vi.fn(), setTimeout: (fn) => { queued = fn; return 1; }, clearTimeout: () => { queued = undefined; } });
    const update = (input: OverlayInput) => {
      m.update(input);
      const fn = queued;
      queued = undefined;
      fn?.();
    };
    const controlling: OverlayInput = { ...VIEWING, phase: 'controlling', action: 'Clicking “Continue” in Preview', scope: { click: [{ bundleId: 'com.apple.Preview', name: 'Preview' }], type: [], see: [] } };
    update(controlling);
    expect([b.tray.title, b.tray.tooltip]).toEqual(['✱ Claude', 'Claude is using your Mac · Harbor report']);
    update({ ...controlling, phase: 'paused', pausedFront: 'Notes', held: { at: { x: 599.11, y: 430.65 }, label: 'Held: click “Continue”' } });
    expect([b.tray.title, b.tray.tooltip]).toEqual(['⏸ Paused', 'Claude is paused · Harbor report']);
    expect(b.windows[0]!.views.at(-1)!.model).toMatchObject({ phase: 'paused', pausedFront: 'Notes', held: { at: { x: 599.11, y: 430.65 }, label: 'Held: click “Continue”' } });
    update(controlling);
    expect(b.tray.title).toBe('✱ Claude');
    update(VIEWING);
    expect(b.tray.title).toBe('👁 Claude');
    expect(TRAY_TITLE).toEqual({ viewing: '👁 Claude', controlling: '✱ Claude', paused: '⏸ Paused', reconnecting: '✱ Claude' });
  });

  it('the Stop pill is small and sits in the bottom-right corner of the target display’s work area, 16 pt in, clear of the Dock', () => {
    const bar = stopBarRect(SIDE, false);
    // The work area's right edge is 1512 + 1920, its bottom 25 + 1055: the pill's right and bottom edges are 16 pt inside them.
    expect(bar).toEqual({ x: 1512 + 1920 - 16 - STOP_PILL.w, y: 25 + 1055 - 16 - 32, w: STOP_PILL.w, h: 32 });
    expect(bar.w).toBeLessThanOrEqual(180);
    // Not the old bar: nowhere near 820 wide, and not centred.
    expect(bar.w).toBeLessThan(820 / 4);
    expect(bar.x + bar.w / 2).toBeGreaterThan(SIDE.workArea.x + SIDE.workArea.w * 0.75);
    const b = bindings([MAIN, SIDE]);
    const m = new OverlayManager({ ui: b.ui, onStop: vi.fn() });
    m.update({ ...VIEWING, targetDisplayId: 2 });
    expect(b.windows[0]!.views.at(-1)!.model).toMatchObject({ barDisplayId: 2, stopBar: bar });
  });

  it('the pill keeps to the work area, never the Dock or the menu bar: a Dock on the right or the left moves it, the display’s bounds don’t', () => {
    // The Dock on the right: the work area is 70 pt narrower than the display.
    const dockRight: OverlayDisplay = { id: 3, bounds: { x: 0, y: 0, w: 1512, h: 982 }, workArea: { x: 0, y: 33, w: 1442, h: 949 } };
    const r = stopBarRect(dockRight, false);
    expect(r.x + r.w).toBe(1442 - 16);
    expect(r.x + r.w).toBeLessThan(dockRight.bounds.w - 70);   // not placed by the display's bounds (it would sit on the Dock)
    expect(r.y + r.h).toBe(33 + 949 - 16);
    // The Dock on the left: the work area starts 70 pt in; the pill is still at its right edge.
    const dockLeft: OverlayDisplay = { id: 4, bounds: { x: 0, y: 0, w: 1512, h: 982 }, workArea: { x: 70, y: 33, w: 1442, h: 949 } };
    expect(stopBarRect(dockLeft, false).x + STOP_PILL.w).toBe(70 + 1442 - 16);
    // A display left of the main one (negative x) and above it (negative y): the same corner of its own work area.
    const left: OverlayDisplay = { id: 5, bounds: { x: -1920, y: -200, w: 1920, h: 1080 }, workArea: { x: -1920, y: -175, w: 1920, h: 1000 } };
    expect(stopBarRect(left, true)).toEqual({ x: -16 - STOP_PILL.wEsc, y: -175 + 1000 - 16 - 32, w: STOP_PILL.wEsc, h: 32 });
    // Never wider than the work area allows.
    expect(stopPillRect({ x: 0, y: 0, w: 100, h: 60 }, true)).toEqual({ x: 16, y: 16, w: 68, h: 28 });
  });

  it('the pill is only as wide as it needs: wider with the esc esc caps (double Esc works), narrower without', () => {
    expect(stopBarRect(MAIN, true).w).toBe(STOP_PILL.wEsc);
    expect(stopBarRect(MAIN, false).w).toBe(STOP_PILL.w);
    expect(STOP_PILL.w).toBeLessThan(STOP_PILL.wEsc);
    expect(STOP_PILL.wEsc).toBeLessThanOrEqual(180);
    // Either way the right edge stays put: the pill grows to the left.
    expect(stopBarRect(MAIN, true).x + STOP_PILL.wEsc).toBe(stopBarRect(MAIN, false).x + STOP_PILL.w);
    // The hover card's limits (the page's): small too.
    expect(STOP_PILL.maxW).toBeLessThanOrEqual(360);
    expect(STOP_PILL.maxH).toBeLessThanOrEqual(64);
    // The model follows the input's esc.
    const b = bindings([MAIN]);
    const layouts: { stopBar: ComputerRect | null }[] = [];
    const m = new OverlayManager({ ui: b.ui, onStop: vi.fn(), onLayout: (l) => layouts.push(l) });
    m.update({ ...VIEWING, esc: true });
    expect(b.windows[0]!.views.at(-1)!.model.stopBar).toEqual(stopBarRect(MAIN, true));
    // …and the helper is told the pill's rect, the one Claude must never click.
    expect(layouts.at(-1)!.stopBar).toEqual(stopBarRect(MAIN, true));
  });

  it('click-through everywhere but the pill: only the pill display’s window takes clicks, only while the pointer is over it', () => {
    const b = bindings([MAIN, SIDE]);
    const m = new OverlayManager({ ui: b.ui, onStop: vi.fn() });
    m.update(VIEWING);
    const [main, side] = b.windows;
    m.request(side!.contentsId(), { type: 'pointer', overBar: true });
    expect(side!.clickThrough.at(-1)).toBe(true);
    m.request(main!.contentsId(), { type: 'pointer', overBar: true });
    expect(main!.clickThrough.at(-1)).toBe(false);
    m.request(main!.contentsId(), { type: 'pointer', overBar: false });
    expect(main!.clickThrough.at(-1)).toBe(true);
    m.request(main!.contentsId(), { type: 'pointer', overBar: 'yes' });
    expect(main!.clickThrough.at(-1)).toBe(true);
    expect(m.owns(main!.contentsId())).toBe(true);
    expect(m.owns(4242)).toBe(false);
  });

  it('the pointer on the pill: the helper is told the open card’s rect, and ComputerService reads it; the collapsed rect once it left (the review’s finding 7)', () => {
    const b = bindings([MAIN, SIDE]);
    const layouts: { stopBar: ComputerRect | null }[] = [];
    const m = new OverlayManager({ ui: b.ui, onStop: vi.fn(), onLayout: (l) => layouts.push(l) });
    m.update({ ...VIEWING, esc: true });
    const [main, side] = b.windows;
    const pill = stopBarRect(MAIN, true);
    const open = stopPillOpenRect(pill);
    // The card grows up and to the left from the pill's bottom-right corner, to its most.
    expect(open).toEqual({ x: pill.x + pill.w - STOP_PILL.maxW, y: pill.y + pill.h - STOP_PILL.maxH, w: STOP_PILL.maxW, h: STOP_PILL.maxH });
    expect(m.pointerOnPill()).toBe(false);
    m.request(main!.contentsId(), { type: 'pointer', overBar: true });
    expect(m.pointerOnPill()).toBe(true);
    expect(layouts.at(-1)!.stopBar).toEqual(open);
    // Another display's page saying the pointer left changes nothing for the pill's window.
    m.request(side!.contentsId(), { type: 'pointer', overBar: false });
    expect([m.pointerOnPill(), main!.clickThrough.at(-1)]).toEqual([true, false]);
    m.request(main!.contentsId(), { type: 'pointer', overBar: false });
    expect(m.pointerOnPill()).toBe(false);
    expect(layouts.at(-1)!.stopBar).toEqual(pill);
    // Off: nothing is on the pill.
    m.request(main!.contentsId(), { type: 'pointer', overBar: true });
    m.update(OFF_INPUT);
    expect(m.pointerOnPill()).toBe(false);
  });

  it('the pill moves to another display under the pointer: the window that took clicks for it goes back to click-through', () => {
    vi.useFakeTimers();
    try {
      const b = bindings([MAIN, SIDE]);
      const layouts: { stopBar: ComputerRect | null }[] = [];
      const m = new OverlayManager({ ui: b.ui, onStop: vi.fn(), onLayout: (l) => layouts.push(l) });
      m.update(VIEWING);
      const [main] = b.windows;
      m.request(main!.contentsId(), { type: 'pointer', overBar: true });
      expect(main!.clickThrough.at(-1)).toBe(false);
      // The next screenshot is of the side display: the pill goes there, and its page on the main display drops it with no "left".
      m.update({ ...VIEWING, targetDisplayId: 2 });
      vi.advanceTimersByTime(100);
      expect(main!.clickThrough.at(-1)).toBe(true);
      expect(m.pointerOnPill()).toBe(false);
      expect(layouts.at(-1)!.stopBar).toEqual(stopBarRect(SIDE, false));
    } finally {
      vi.useRealTimers();
    }
  });

  it('Stop from the pill and from the tray; "Show session…" names the session', () => {
    const b = bindings([MAIN]);
    const stop = vi.fn();
    const m = new OverlayManager({ ui: b.ui, onStop: stop });
    m.update(VIEWING);
    m.request(b.windows[0]!.contentsId(), { type: 'stop' });
    b.tray.menu!.stop();
    expect(stop).toHaveBeenCalledTimes(2);
    b.tray.menu!.showSession!();
    expect(b.shownSessions).toEqual(['c1']);
    m.request(b.windows[0]!.contentsId(), { type: 'rm -rf' });
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('rebuilds on a display change: a window for the new display, the gone one destroyed, the pill re-placed', () => {
    const displays = [MAIN, SIDE];
    const b = bindings(displays);
    const m = new OverlayManager({ ui: b.ui, onStop: vi.fn() });
    m.update({ ...VIEWING, targetDisplayId: 2 });
    displays.splice(1, 1);
    b.fire();
    expect(b.windows[1]!.destroyed).toBe(true);
    expect(b.windows[0]!.views.at(-1)!.model).toMatchObject({ barDisplayId: 1, stopBar: stopBarRect(MAIN, false) });
    m.dispose();
    expect(b.windows[0]!.destroyed).toBe(true);
  });
});

describe('the overlay windows (electronOverlay.ts)', () => {
  it('are non-activating, unfocusable, transparent, sandboxed panels that paint while hidden', () => {
    const o = overlayWindowOptions('/app/out/preload/overlay.js', { x: 0, y: 0, w: 1512, h: 982 });
    expect(o).toMatchObject({
      type: 'panel', transparent: true, frame: false, focusable: false, skipTaskbar: true, show: false, paintWhenInitiallyHidden: true,
      resizable: false, movable: false, minimizable: false, fullscreenable: false, hasShadow: false, backgroundColor: '#00000000',
      webPreferences: { preload: '/app/out/preload/overlay.js', sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
  });

  it('have a session of their own, so the main window’s UI scale never zooms them (the re-review; TF 5.17)', () => {
    // Chromium keeps page zoom per host within a session: in dev the overlay page shares the main window's host, so without its own
    // partition a UI scale of 110 % or more pushed the Stop pill towards the bottom-right, off screen, and 90 % drew it away from where
    // the helper refuses.
    const o = overlayWindowOptions('/app/out/preload/overlay.js', { x: 0, y: 0, w: 1512, h: 982 });
    expect(OVERLAY_PARTITION).toBe('muxcode-overlay');
    expect(o.webPreferences?.partition).toBe(OVERLAY_PARTITION);
    expect(OVERLAY_PARTITION.startsWith('persist:')).toBe(false);   // in memory: nothing written to disk
    // The zoom is the main window's alone (uiScale.ts): nothing in computer control sets one on an overlay.
    const src = fs.readFileSync(path.resolve(__dirname, '../../../../src/main/computer/electronOverlay.ts'), 'utf8');
    expect(src).not.toMatch(/setZoom(Factor|Level)\(/);
    // The scales its header names are ones the app can be set to (ZOOM_STEPS, 90 % to 150 % in tens; the final review: it named 125 %,
    // a raw zoom factor the checklist then asked the owner to set).
    const named = [...src.slice(0, src.indexOf('\nimport ')).matchAll(/(\d+) %/g)].map((m) => Number(m[1]) / 100).filter((v) => v >= 0.5);   // "10 % towards…" is no scale
    expect(named).toContain(0.9);
    for (const scale of named) expect(ZOOM_STEPS, `${scale * 100} %`).toContain(scale);
    // A new session grants a page's permission requests by default: the overlay's refuses them all.
    expect(src).toContain('win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));');
    expect(src).toContain('win.webContents.session.setPermissionCheckHandler(() => false);');
  });

  it('are set up on every Space, above full-screen apps, out of Mission Control, content-protected and click-through', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../../src/main/computer/electronOverlay.ts'), 'utf8');
    expect(src).toContain("win.setAlwaysOnTop(true, 'screen-saver', 1);");
    expect(src).toContain('win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });');
    expect(src).toContain('win.setHiddenInMissionControl(true);');
    expect(src).toContain('win.setContentProtection(true);');
    expect(src).toContain('win.setIgnoreMouseEvents(true, { forward: true });');
  });

  it('load the overlay page and nothing else, and read the CoreGraphics window number', () => {
    expect(overlayUrl({ rendererDir: '/app/out/renderer' })).toBe('file:///app/out/renderer/overlay.html');
    expect(overlayUrl({ devUrl: 'http://localhost:5173', rendererDir: '/x' })).toBe('http://localhost:5173/overlay.html');
    expect(isOverlayUrl('file:///app/out/renderer/overlay.html', { rendererDir: '/app/out/renderer' })).toBe(true);
    expect(isOverlayUrl('file:///app/out/renderer/index.html', { rendererDir: '/app/out/renderer' })).toBe(false);
    expect(isOverlayUrl('http://localhost:5173/overlay.html', { devUrl: 'http://localhost:5173', rendererDir: '/x' })).toBe(true);
    expect(isOverlayUrl('http://evil.example/overlay.html', { devUrl: 'http://localhost:5173', rendererDir: '/x' })).toBe(false);
    expect(windowNumberOf('window:4321:0')).toBe(4321);
    expect(windowNumberOf('screen:1:0')).toBeUndefined();
  });
});

describe('no focus theft in computer control (§5.21)', () => {
  const DIR = path.resolve(__dirname, '../../../../src/main/computer');
  it('never focuses, shows (only showInactive), moves to top or activates the app, and keeps windows off the Dock', () => {
    const hits: string[] = [];
    for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))) {
      fs.readFileSync(path.join(DIR, file), 'utf8').split('\n').forEach((raw, i) => {
        const code = raw.trim();
        if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
        const rules: [string, boolean][] = [
          ['.focus(', /\.focus\(/.test(code)],
          ['.show(', /\.show\(/.test(code)],
          ['app.focus', code.includes('app.focus')],
          ['moveTop(', code.includes('moveTop(')],
          ['app.show(', code.includes('app.show(')],
          ['steal', /steal/i.test(code)],
          ['setVisibleOnAllWorkspaces without skipTransformProcessType', code.includes('setVisibleOnAllWorkspaces(') && !code.includes('skipTransformProcessType: true')],
          ['globalShortcut (it would swallow every single Esc, owner decision 4)', code.includes('globalShortcut')],
        ];
        for (const [rule, hit] of rules) if (hit) hits.push(`${file}:${i + 1} ${rule}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
