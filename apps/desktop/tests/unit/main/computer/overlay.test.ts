// The overlay (ARCHITECTURE §5.21, plan §6.1): one window per display, created with the options that keep it transparent, click-through,
// content-protected, on every Space and never focused; the model pushed to each with its own display; click-through except over the Stop
// bar; rebuilt when displays change; the bar 30 pt above the work area's bottom; the menu-bar item while it shows. And the source scan
// that keeps every focus-taking call out of src/main/computer (noFocusTheft, like the agent browser's).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ComputerRect, OverlayDisplay, OverlayView } from '@shared/computer';
import { isOverlayUrl, overlayUrl, overlayWindowOptions, windowNumberOf } from '../../../../src/main/computer/electronOverlay';
import {
  OFF_INPUT, OverlayManager, STOP_BAR_H, TRAY_TITLE, stopBarRect, type ComputerUiBindings, type OverlayInput, type OverlayWindowHandle,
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
    expect(first!.model).toMatchObject({ phase: 'viewing', barDisplayId: 1, stopBar: stopBarRect(MAIN), esc: false, conversationId: 'c1' });
    expect(first!.theme).toBe('dark');
    expect(b.tray.title).toBe(TRAY_TITLE.viewing);
    expect(layouts.at(-1)).toEqual({ windowIds: [100, 101], stopBar: stopBarRect(MAIN) });
    m.update(OFF_INPUT);
    expect(b.windows.every((w) => w.hidden === 1)).toBe(true);
    expect(b.tray.hidden).toBe(1);
    expect(layouts.at(-1)).toEqual({ windowIds: [100, 101], stopBar: null });
  });

  it('the Stop bar sits on the target display, centred, 30 pt above the work area, clear of the Dock', () => {
    const bar = stopBarRect(SIDE);
    expect(bar).toEqual({ x: 1512 + (1920 - 820) / 2, y: 25 + 1055 - 30 - STOP_BAR_H, w: 820, h: STOP_BAR_H });
    const b = bindings([MAIN, SIDE]);
    const m = new OverlayManager({ ui: b.ui, onStop: vi.fn() });
    m.update({ ...VIEWING, targetDisplayId: 2 });
    expect(b.windows[0]!.views.at(-1)!.model).toMatchObject({ barDisplayId: 2, stopBar: bar });
  });

  it('click-through everywhere but the bar: only the bar display’s window takes clicks, only while the pointer is over it', () => {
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

  it('Stop from the bar and from the tray; "Show session…" names the session', () => {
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

  it('rebuilds on a display change: a window for the new display, the gone one destroyed, the bar re-placed', () => {
    const displays = [MAIN, SIDE];
    const b = bindings(displays);
    const m = new OverlayManager({ ui: b.ui, onStop: vi.fn() });
    m.update({ ...VIEWING, targetDisplayId: 2 });
    displays.splice(1, 1);
    b.fire();
    expect(b.windows[1]!.destroyed).toBe(true);
    expect(b.windows[0]!.views.at(-1)!.model).toMatchObject({ barDisplayId: 1, stopBar: stopBarRect(MAIN) });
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
