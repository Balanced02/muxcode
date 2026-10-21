// One factory for both kinds of window (main/windows/appWindow.ts, ARCHITECTURE §5.10): a session window has every piece of the main
// window's hardening — the sandboxed preload, the link and navigation guards, the quit's unload refusal, the page lifecycle — and both
// honour NEVER_ACTIVATE (shown inactive, never activating MuxCode), which is what keeps an E2E run from taking the owner's keyboard.
import { EventEmitter } from 'node:events';
import type { BrowserWindowConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { APP_TITLE, createAppWindow, pageSearch, type AppWindowEnv, type AppWindowHooks, type AppWindowSpec } from '../../../../src/main/windows/appWindow';
import { MIN_SESSION_WINDOW_SIZE, MIN_WINDOW_SIZE } from '../../../../src/main/windowState';

class FakeContents extends EventEmitter {
  static next = 1;
  readonly id = FakeContents.next++;
  url = '';
  openHandler: ((d: { url: string }) => { action: string }) | undefined;
  setWindowOpenHandler(h: (d: { url: string }) => { action: string }) {
    this.openHandler = h;
  }
  getURL() {
    return this.url;
  }
}

class FakeWindow extends EventEmitter {
  static made: FakeWindow[] = [];
  readonly webContents = new FakeContents();
  readonly calls: string[] = [];
  loaded: { file?: string; options?: { search?: string; hash?: string }; url?: string } = {};
  constructor(readonly options: BrowserWindowConstructorOptions) {
    super();
    FakeWindow.made.push(this);
  }
  show() { this.calls.push('show'); }
  showInactive() { this.calls.push('showInactive'); }
  focus() { this.calls.push('focus'); }
  maximize() { this.calls.push('maximize'); }
  setVisibleOnAllWorkspaces() { this.calls.push('setVisibleOnAllWorkspaces'); }
  setParentWindow() { this.calls.push('setParentWindow'); }
  loadFile(file: string, options?: { search?: string; hash?: string }) {
    this.loaded = { file, options };
    return Promise.resolve();
  }
  loadURL(url: string) {
    this.loaded = { url };
    return Promise.resolve();
  }
}

function hooks(): AppWindowHooks & { log: string[] } {
  const log: string[] = [];
  const h = (name: string) => (...args: unknown[]) => void log.push(args.length ? `${name}:${String(args[0])}` : name);
  return {
    log, loaded: h('loaded'), pageGone: h('pageGone'), destroyed: h('destroyed'), closing: h('closing'), closed: h('closed'),
    refused: h('refused'), focused: h('focused'), frameChanged: h('frameChanged'),
  };
}

function env(o: Partial<AppWindowEnv> = {}): AppWindowEnv & { opened: string[]; refusals: unknown[]; scaled: unknown[] } {
  const opened: string[] = [];
  const refusals: unknown[] = [];
  const scaled: unknown[] = [];
  return {
    BrowserWindow: FakeWindow as never,
    preload: '/app/out/preload/index.js',
    rendererIndex: '/app/out/renderer/index.html',
    neverActivate: false,
    background: () => '#16181C',
    holdUiScale: (win) => void scaled.push(win),
    openLink: (url) => void opened.push(url),
    pageRefused: (e) => void refusals.push(e),
    opened, refusals, scaled,
    ...o,
  };
}

const MAIN: AppWindowSpec = { kind: 'main', bounds: { width: 1360, height: 860 }, show: 'active' };
const SESSION: AppWindowSpec = {
  kind: 'session', conversationId: 'conv-1', hash: '#/s/conv-1/terminal', bounds: { x: 40, y: 60, width: 1100, height: 760 },
  title: 'Fix flaky login test · Harbor', show: 'active',
};

function make(spec: AppWindowSpec, e = env()) {
  const h = hooks();
  const win = createAppWindow(e, spec, h) as unknown as FakeWindow;
  return { win, h, e };
}

describe('createAppWindow', () => {
  it('gives both kinds the same hardening: sandboxed preload, hidden-inset title bar, no parent, never on every desktop', () => {
    for (const spec of [MAIN, SESSION]) {
      const { win, e } = make(spec);
      const o = win.options;
      expect(o.webPreferences).toEqual({ preload: '/app/out/preload/index.js', contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false });
      expect(o).toMatchObject({ show: false, titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 }, backgroundColor: '#16181C' });
      // A child window follows its parent's desktop, and a tabbing identifier would let "Prefer tabs" merge windows (§5.10).
      expect(o.parent).toBeUndefined();
      expect('tabbingIdentifier' in o).toBe(false);
      expect(win.calls).not.toContain('setVisibleOnAllWorkspaces');
      expect(win.calls).not.toContain('setParentWindow');
      expect(e.scaled).toEqual([win]);   // the UI scale before the page loads
    }
  });

  it('sizes each kind: the main window at its minimum 1002×640, a session window at 560×480 and its own title', () => {
    const main = make(MAIN).win.options;
    expect(main).toMatchObject({ title: APP_TITLE, width: 1360, height: 860, minWidth: MIN_WINDOW_SIZE.width, minHeight: MIN_WINDOW_SIZE.height });
    const session = make(SESSION).win.options;
    expect(session).toMatchObject({
      title: 'Fix flaky login test · Harbor', x: 40, y: 60, width: 1100, height: 760, minWidth: 560, minHeight: 480,
    });
    expect(MIN_SESSION_WINDOW_SIZE).toEqual({ width: 560, height: 480 });
  });

  it('NEVER_ACTIVATE shows every kind inactive; otherwise an active window is shown and an inactive one is not activated', () => {
    for (const spec of [MAIN, SESSION]) {
      const never = make(spec, env({ neverActivate: true })).win;
      never.emit('ready-to-show');
      expect(never.calls, spec.kind).toEqual(['showInactive']);
      const normal = make(spec).win;
      normal.emit('ready-to-show');
      expect(normal.calls, spec.kind).toEqual(['show']);
      const quiet = make({ ...spec, show: 'inactive' }).win;
      quiet.emit('ready-to-show');
      expect(quiet.calls, spec.kind).toEqual(['showInactive']);
    }
    const zoomed = make({ ...SESSION, maximized: true }, env({ neverActivate: true })).win;
    zoomed.emit('ready-to-show');
    expect(zoomed.calls).toEqual(['maximize', 'showInactive']);
  });

  it('opens links outside and never navigates away, in both kinds', () => {
    for (const spec of [MAIN, SESSION]) {
      const { win, e } = make(spec);
      expect(win.webContents.openHandler!({ url: 'https://example.com/docs' })).toEqual({ action: 'deny' });
      expect(e.opened).toEqual(['https://example.com/docs']);
      win.webContents.url = 'file:///app/out/renderer/index.html?popout=conv-1#/s/conv-1';
      const away = { preventDefault: vi.fn() };
      win.webContents.emit('will-navigate', away, 'file:///Users/alex/Desktop/notes.txt');
      expect(away.preventDefault).toHaveBeenCalled();
      const same = { preventDefault: vi.fn() };
      win.webContents.emit('will-navigate', same, win.webContents.url);
      expect(same.preventDefault).not.toHaveBeenCalled();
    }
  });

  it("hands a page's refusal to close to the quit sequence, and says when it stands", async () => {
    for (const spec of [MAIN, SESSION]) {
      const { win, e, h } = make(spec);
      const standing = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      win.webContents.emit('will-prevent-unload', standing);
      const overridden = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      win.webContents.emit('will-prevent-unload', overridden);
      overridden.preventDefault();   // a later listener lets the page go
      await Promise.resolve();
      expect(e.refusals).toEqual([standing, overridden]);
      expect(h.log.filter((l) => l === 'refused')).toHaveLength(1);
    }
  });

  it('wires the page lifecycle and the window events to the hooks', () => {
    const { win, h } = make(SESSION);
    win.emit('focus');
    win.emit('move');
    win.emit('enter-full-screen');
    win.emit('close');
    win.webContents.emit('did-navigate');
    win.webContents.emit('did-finish-load');
    win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    win.webContents.emit('destroyed');
    win.emit('closed');
    expect(h.log).toEqual([
      'focused', 'frameChanged', 'frameChanged', 'closing', 'pageGone:navigate', 'loaded', 'pageGone:crash', 'pageGone:destroyed', 'destroyed', 'closed',
    ]);
  });

  it("keeps a session window's name when its page shows the app's static title, and takes the page's own", () => {
    const { win } = make(SESSION);
    const generic = { preventDefault: vi.fn() };
    win.emit('page-title-updated', generic, APP_TITLE);
    expect(generic.preventDefault).toHaveBeenCalled();
    const own = { preventDefault: vi.fn() };
    win.emit('page-title-updated', own, 'Fix flaky login test · Harbor');
    expect(own.preventDefault).not.toHaveBeenCalled();
    // The main window keeps whatever its page says.
    const main = make(MAIN).win;
    expect(main.listenerCount('page-title-updated')).toBe(0);
  });

  it('loads the page: a session window with popout=<id> and its route, the main window plain', () => {
    expect(make(MAIN).win.loaded).toEqual({ file: '/app/out/renderer/index.html', options: {} });
    expect(make(SESSION).win.loaded).toEqual({ file: '/app/out/renderer/index.html', options: { search: 'popout=conv-1', hash: '#/s/conv-1/terminal' } });
    const dev = env({ devUrl: 'http://localhost:5173/' });
    expect(make(SESSION, dev).win.loaded).toEqual({ url: 'http://localhost:5173/?popout=conv-1#/s/conv-1/terminal' });
    expect(make(MAIN, dev).win.loaded).toEqual({ url: 'http://localhost:5173/' });
    expect(make(MAIN, env({ previewMock: 'running' })).win.loaded).toEqual({ file: '/app/out/renderer/index.html', options: { search: 'mock=running' } });
    expect(pageSearch({ kind: 'session', conversationId: 'conv a&b' })).toBe('popout=conv+a%26b');
  });

  it('loads a project window with project=<id> and its route, keeps its title, and floors it at its own minimum', () => {
    const spec: AppWindowSpec = { kind: 'project', projectId: 'proj-h', hash: '#/w/proj-h', bounds: { width: 1280, height: 820 }, title: 'Harbor', show: 'active' };
    const made = make(spec);
    expect(made.win.loaded).toEqual({ file: '/app/out/renderer/index.html', options: { search: 'project=proj-h', hash: '#/w/proj-h' } });
    expect(made.win.options).toMatchObject({ title: 'Harbor', minWidth: 760, minHeight: 520 });
    expect(made.win.listenerCount('page-title-updated')).toBe(1);
    expect(pageSearch({ kind: 'project', projectId: 'a b' }, 'running')).toBe('project=a+b&mock=running');
  });
});
