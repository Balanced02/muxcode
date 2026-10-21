// MuxCode's windows (main/windows/manager.ts, ARCHITECTURE §5.10 session windows) against fake windows, fake services and a hand-driven
// clock: what a pop-out does and in which order, where the window opens, the load watchdog, a session window's page going (a reload keeps
// it, a close gives the session back), the carries, events for one window, and raising a window only for an act of the owner.
import { describe, expect, it } from 'vitest';
import { MENU_ACTIONS, type MuxEvent } from '@shared/ipc';
import type { SessionCarry } from '@shared/sessionWindows';
import type { PageGoneReason } from '../../../../src/main/pageLifecycle';
import type { QuitPhase } from '../../../../src/main/quitSequence';
import type { MainWindowFrame, Rect, SessionWindowRecord } from '../../../../src/main/windowState';
import type { AppWindowHooks } from '../../../../src/main/windows/appWindow';
import {
  CLOSE_REFOCUS_DELAY_MS, createWindowManager, DOCK_ANSWER_TIMEOUT_MS, dockClickShowsMain, LOAD_WATCHDOG_MS, MAIN_WINDOW_ACTIONS, menuRoute,
  MISSION_CONTROL_HASH, RECORD_SAVE_DEBOUNCE_MS,
  type ManagedWindow, type WindowManager, type WindowSpec,
} from '../../../../src/main/windows/manager';

const DISPLAY: Rect = { x: 0, y: 25, width: 1728, height: 1080 };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

class FakeWin implements ManagedWindow {
  static next = 10;
  readonly owner = String(FakeWin.next++);
  destroyed = false;
  visible = false;
  minimized = false;
  maximized = false;
  fullScreen = false;
  /** The page refuses to close (unsaved edits). */
  refuse = false;
  readonly calls: string[] = [];
  readonly sent: MuxEvent[] = [];
  constructor(readonly spec: WindowSpec, readonly hooks: AppWindowHooks, public bounds: Rect) {}
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  isMinimized() { return this.minimized; }
  /** The key window. */
  focused = false;
  isFocused() { return this.focused; }
  isMaximized() { return this.maximized; }
  isFullScreen() { return this.fullScreen; }
  show() { this.calls.push('show'); this.visible = true; }
  showInactive() { this.calls.push('showInactive'); this.visible = true; }
  focus() { this.calls.push('focus'); }
  restore() { this.calls.push('restore'); this.minimized = false; }
  getBounds() { return { ...this.bounds }; }
  getNormalBounds() { return { ...this.bounds }; }
  setDocumentEdited(edited: boolean) { this.calls.push(`edited:${edited}`); }
  reload() { this.calls.push('reload'); }
  focusable = true;
  setFocusable(focusable: boolean) { this.calls.push(`focusable:${focusable}`); this.focusable = focusable; }
  send(e: MuxEvent) { this.sent.push(e); }
  /** The red button: close, then the page's beforeunload, then (unless it refuses) the window goes. */
  close() {
    this.calls.push('close');
    this.hooks.closing();
    if (this.refuse) {
      this.hooks.refused();
      return;
    }
    this.gone();
  }
  /** Forced: no close event, no beforeunload. */
  destroy() {
    this.calls.push('destroy');
    this.gone();
  }
  private gone() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.visible = false;
    this.hooks.pageGone('destroyed');
    this.hooks.destroyed();
    this.hooks.closed();
  }
  load() { this.hooks.loaded(); }
  page(reason: PageGoneReason) { this.hooks.pageGone(reason); }
}

function world(o: { neverActivate?: boolean; records?: SessionWindowRecord[]; cursor?: { x: number; y: number }; keepDesktopOnClose?: boolean } = {}) {
  const made: FakeWin[] = [];
  const log: string[] = [];
  const saved: { main: MainWindowFrame[]; sessions: SessionWindowRecord[] } = { main: [], sessions: [] };
  const records = new Map((o.records ?? []).map((r) => [r.conversationId, r]));
  let phase: QuitPhase = 'idle';
  let clock = 1_000;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let timerId = 0;
  const state = { cursor: o.cursor ?? { x: 900, y: 500 }, services: true, menuChanges: 0 };
  let m!: WindowManager;
  const services = {
    releaseOwner: async (owner: string, r?: { parkTerminals?: boolean }) => {
      const role = m.registry.roleOf(owner);
      log.push(`release ${owner}${r?.parkTerminals ? ' park' : ''} (registry: ${role ? role.kind : 'none'})`);
    },
    parkTerminals: (id: string) => {
      log.push(`park ${id} (host: ${m.registry.hostOwner(id)})`);
      return [];
    },
    windowsList: () => m.binding.list(),
  };
  m = createWindowManager({
    createWindow(spec, hooks) {
      const bounds = spec.kind === 'session'
        ? { x: spec.bounds.x ?? 100, y: spec.bounds.y ?? 100, width: spec.bounds.width, height: spec.bounds.height }
        : { x: 60, y: 80, width: 1360, height: 860 };
      const win = new FakeWin(spec, hooks, bounds);
      log.push(`make ${spec.kind}${spec.kind === 'session' ? ` ${spec.conversationId}` : ''} ${spec.show}`);
      made.push(win);
      // ready-to-show, as appWindow.ts does it
      if (o.neverActivate || spec.show === 'inactive') win.showInactive();
      else win.show();
      return win;
    },
    neverActivate: o.neverActivate ?? false,
    ...(o.keepDesktopOnClose ? { keepDesktopOnClose: true } : {}),
    menuChanged: () => void state.menuChanges++,
    quitPhase: () => phase,
    services: () => (state.services ? services : undefined),
    describe: (id) => (id === 'conv-1' ? { title: 'Fix flaky login test', project: 'Harbor' } : id === 'conv-2' ? { title: 'Berth booking' } : undefined),
    cursor: () => state.cursor,
    workAreas: () => [DISPLAY],
    records: {
      session: (id) => records.get(id),
      lastSize: () => undefined,
      saveSession: (r) => {
        saved.sessions.push(r);
        records.set(r.conversationId, r);
        log.push(`record ${r.conversationId}`);
      },
      saveMain: (f) => void saved.main.push(f),
    },
    now: () => clock,
    timers: {
      set: (fn, ms) => {
        const id = ++timerId;
        timers.push({ at: clock + ms, fn, id });
        return id;
      },
      clear: (id) => {
        const i = timers.findIndex((t) => t.id === id);
        if (i >= 0) timers.splice(i, 1);
      },
    },
  });
  m.registry.onChange(() => log.push('registry changed'));
  const advance = (ms: number) => {
    clock += ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= clock).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      due.fn();
    }
  };
  const main = () => {
    const w = m.createMain() as FakeWin;
    w.load();
    return w;
  };
  const session = (id: string) => made.find((w) => w.spec.kind === 'session' && w.spec.conversationId === id && !w.destroyed)!;
  return { m, made, log, saved, records, advance, main, session, state, setPhase: (p: QuitPhase) => (phase = p) };
}

const carry = (draft: string): SessionCarry => ({ v: 1, draft, attachments: [] });
const changed = (w: FakeWin) => w.sent.filter((e) => e.type === 'windows.changed');

describe('pop out', () => {
  it('holds the carry, makes the window, names it the host, parks the terminals, saves its frame, then tells every window', async () => {
    const w = world();
    const main = w.main();
    w.log.length = 0;
    const r = await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1/terminal', carry: carry('half a thought') });
    expect(r).toEqual({ opened: true });
    const win = w.session('conv-1');
    expect(w.log).toEqual(['make session conv-1 active', 'registry changed', `park conv-1 (host: ${win.owner})`, 'record conv-1']);
    expect(win.spec).toMatchObject({ kind: 'session', hash: '#/s/conv-1/terminal', title: 'Fix flaky login test · Harbor', show: 'active' });
    // Cascaded 28 right and down from the main window, the default size.
    expect(win.bounds).toEqual({ x: 88, y: 108, width: 1100, height: 760 });
    expect(w.m.registry.hostOwner('conv-1')).toBe(win.owner);
    expect(w.m.binding.list()).toEqual({ popped: ['conv-1'], handover: ['conv-1'], projects: [] });
    await tick();
    expect(changed(main)).toEqual([{ type: 'windows.changed', popped: ['conv-1'], handover: ['conv-1'], projects: [] }]);
    // The new window's page has not loaded: it reads the list itself at boot, then hears every change.
    expect(win.sent).toEqual([]);
    // Its carry, once, and only for it (the handlers check the caller).
    expect(w.m.binding.takeCarry('conv-1')).toEqual(carry('half a thought'));
    expect(w.m.binding.takeCarry('conv-1')).toBeNull();
  });

  it('a session already out is raised, never opened twice', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.calls.length = 0;
    expect(await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1/git' })).toEqual({ opened: false, focused: true });
    expect(w.made.filter((x) => x.spec.kind === 'session')).toHaveLength(1);
    expect(win.calls).toEqual(['focus']);
  });

  it('is refused while a quit is under way', async () => {
    const w = world();
    const main = w.main();
    w.setPhase('asking');
    await expect(w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' })).rejects.toThrow('MuxCode is quitting');
    expect(w.made).toHaveLength(1);
  });

  it('a drag let go where nothing took it opens a window only with the pointer outside the window it started in, under the pointer', async () => {
    const w = world({ cursor: { x: 300, y: 300 } });   // inside main (60,80 1360×860)
    const main = w.main();
    expect(await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1', at: 'cursor', outside: true })).toEqual({ opened: false });
    expect(w.made).toHaveLength(1);
    expect(w.m.registry.popped()).toEqual([]);
    w.state.cursor = { x: 1600, y: 400 };
    expect(await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1', at: 'cursor', outside: true })).toEqual({ opened: true });
    // Its title bar centred under the pointer, kept on the display (here: its bottom edge on the display's).
    expect(w.session('conv-1').bounds).toEqual({ x: 628, y: 345, width: 1100, height: 760 });
    // A drop on the in-window zone skips the check: under the pointer, wherever it is.
    w.state.cursor = { x: 700, y: 200 };
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2', at: 'cursor' });
    expect(w.session('conv-2').bounds).toEqual({ x: 150, y: 180, width: 1100, height: 760 });
  });

  it('opens where the session’s window last was; a new session beside the window that asked', async () => {
    const w = world({ records: [{ conversationId: 'conv-1', bounds: { x: 200, y: 150, width: 900, height: 700 }, at: 5 }] });
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const first = w.session('conv-1');
    expect(first.bounds).toEqual({ x: 200, y: 150, width: 900, height: 700 });
    await w.m.binding.popOut(first.owner, 'conv-2', { hash: '#/s/conv-2', near: 'self' });
    expect(w.session('conv-2').bounds).toEqual({ x: 228, y: 178, width: 1100, height: 760 });
  });
});

describe('the load watchdog', () => {
  it('gives up a window that has not loaded in 15 s: destroyed, its terminals parked, its session back in main with a notice', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1', carry: carry('kept') });
    const win = w.session('conv-1');
    w.log.length = 0;
    w.advance(LOAD_WATCHDOG_MS - 1);
    expect(win.destroyed).toBe(false);
    w.advance(1);
    expect(win.calls).toContain('destroy');
    expect(w.log.slice(0, 2)).toEqual([`release ${win.owner} park (registry: session)`, 'registry changed']);
    expect(w.m.registry.hostOwner('conv-1')).toBe(main.owner);
    expect(main.sent).toContainEqual({ type: 'notice', level: 'error', message: 'Couldn’t open “Fix flaky login test” in its own window.' });
    // Its carry waits for main now: the session never left.
    expect(w.m.binding.list()).toEqual({ popped: [], handover: ['conv-1'], projects: [] });
    expect(main.calls).not.toContain('focus');
  });

  it('gives up a window whose first load fails, and keeps one that loaded (a later failed load is a reload)', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    w.session('conv-1').page('failLoad');
    expect(w.m.registry.popped()).toEqual([]);

    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    const loaded = w.session('conv-2');
    loaded.load();
    w.advance(LOAD_WATCHDOG_MS * 2);
    loaded.page('failLoad');
    expect(loaded.destroyed).toBe(false);
    expect(w.m.registry.popped()).toEqual(['conv-2']);
  });
});

describe("a session window's page going", () => {
  it('a close gives the session back: terminals parked before the registry lets go, the frame saved, main not raised', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    win.bounds = { x: 400, y: 300, width: 800, height: 600 };
    main.calls.length = 0;
    main.sent.length = 0;
    w.log.length = 0;
    win.close();
    expect(w.log).toEqual(['record conv-1', `release ${win.owner} park (registry: session)`, 'registry changed']);
    expect(w.saved.sessions.at(-1)).toMatchObject({ conversationId: 'conv-1', bounds: { x: 400, y: 300, width: 800, height: 600 } });
    expect(w.m.registry.hostOwner('conv-1')).toBe(main.owner);
    await tick();
    expect(changed(main)).toEqual([{ type: 'windows.changed', popped: [], handover: [], projects: [] }]);
    // A plain close is quiet: you stay where you are.
    expect(main.calls).toEqual([]);
  });

  it('a reload keeps the window and its session: its terminals are parked, and it takes them back at boot', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    w.log.length = 0;
    win.page('navigate');
    expect(w.log).toEqual([`release ${win.owner} park (registry: session)`]);
    expect(w.m.registry.hostOwner('conv-1')).toBe(win.owner);
    // Until its page loads again, an event for it waits.
    win.sent.length = 0;
    w.m.deliver(win, { type: 'window.navigate', hash: '#/s/conv-1/git' });
    expect(win.sent).toEqual([]);
    win.load();
    expect(win.sent).toEqual([{ type: 'window.navigate', hash: '#/s/conv-1/git' }]);
  });

  it('windows.changed reaches a page that was loading when it changed, once it has loaded, with the latest list only', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    w.session('conv-1').load();
    w.session('conv-2').load();
    await tick();
    // Main's page reloads (a crash, or ⌘R in a dev build); its script pulls windows.list() before did-finish-load…
    main.page('navigate');
    main.sent.length = 0;
    expect(w.m.binding.list().popped).toEqual(['conv-1', 'conv-2']);
    // …and meanwhile both session windows close: the page must still hear it, or it keeps the sessions popped (their cards).
    w.session('conv-1').close();
    await tick();
    w.session('conv-2').close();
    await tick();
    expect(main.sent).toEqual([]);
    main.load();
    expect(changed(main)).toEqual([{ type: 'windows.changed', popped: [], handover: [], projects: [] }]);
  });

  it("saves a session window's frame 500 ms after it last moved, into its own record, never main's", () => {
    const w = world();
    const main = w.main();
    void w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    const before = w.saved.sessions.length;
    win.bounds = { x: 10, y: 40, width: 700, height: 500 };
    win.hooks.frameChanged();
    w.advance(RECORD_SAVE_DEBOUNCE_MS - 1);
    win.hooks.frameChanged();
    w.advance(RECORD_SAVE_DEBOUNCE_MS - 1);
    expect(w.saved.sessions.length).toBe(before);
    w.advance(1);
    expect(w.saved.sessions.length).toBe(before + 1);
    expect(w.saved.sessions.at(-1)).toMatchObject({ conversationId: 'conv-1', bounds: { x: 10, y: 40, width: 700, height: 500 } });
    expect(w.saved.main).toEqual([]);
    // Main's frame is saved on every change, into main's part.
    main.hooks.frameChanged();
    expect(w.saved.main).toEqual([{ bounds: { x: 60, y: 80, width: 1360, height: 860 }, maximized: false, fullScreen: false }]);
  });
});

describe('how the session comes back', () => {
  it('"Move back to main window": the window closes and main comes forward at the session', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    main.calls.length = 0;
    main.sent.length = 0;
    await w.m.binding.dock('conv-1', { show: true });
    expect(win.destroyed).toBe(true);
    expect(main.calls).toEqual(['focus']);
    expect(main.sent).toContainEqual({ type: 'session.open', conversationId: 'conv-1' });
  });

  it('a move back the page refuses (unsaved edits) waits for the answer: Save All or Don\'t Save moves it back with main forward', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    win.refuse = true;
    main.calls.length = 0;
    await w.m.binding.dock('conv-1', { show: true });
    expect(win.destroyed).toBe(false);
    expect(w.m.registry.popped()).toEqual(['conv-1']);
    expect(main.calls).toEqual([]);
    // The owner answers Save All (or Don't Save): the page closes the window itself, and the move back goes on.
    win.refuse = false;
    win.close();
    expect(win.destroyed).toBe(true);
    expect(main.calls).toEqual(['focus']);
    expect(main.sent).toContainEqual({ type: 'session.open', conversationId: 'conv-1' });
  });

  it('dock answers once the window has gone, or with refused when its page kept it open (the window that asked says where to answer)', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    win.refuse = true;
    expect(await w.m.binding.dock('conv-1', { show: false })).toEqual({ refused: true });   // [Move back here] on main's card
    expect(win.destroyed).toBe(false);
    win.refuse = false;
    expect(await w.m.binding.dock('conv-1', { show: false })).toEqual({});
    expect(win.destroyed).toBe(true);
    expect(await w.m.binding.dock('conv-1', { show: false })).toEqual({});                   // not out: nothing to close

    // A page that neither closes nor refuses (hung) is answered as closing after DOCK_ANSWER_TIMEOUT_MS.
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    const hung = w.session('conv-2');
    hung.close = () => void hung.hooks.closing();
    let answer: unknown;
    void w.m.binding.dock('conv-2', { show: false }).then((a) => (answer = a));
    w.advance(DOCK_ANSWER_TIMEOUT_MS - 1);
    await tick();
    expect(answer).toBeUndefined();
    w.advance(1);
    await tick();
    expect(answer).toEqual({});
  });

  it("[Move back here] that its window asks about, answered Save All or Don't Save there, brings main forward at the session; Cancel does not", async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    win.refuse = true;
    main.calls.length = 0;
    expect(await w.m.binding.dock('conv-1', { show: false })).toEqual({ refused: true });   // the card's [Move back here]
    expect(main.calls).toEqual([]);        // nothing moves while the question waits (the notice's Show window takes the owner there)
    // Answered there: the page closes the window itself, and the owner is brought to the session, in main.
    win.refuse = false;
    win.close();
    expect(win.destroyed).toBe(true);
    expect(main.calls).toEqual(['focus']);
    expect(main.sent).toContainEqual({ type: 'session.open', conversationId: 'conv-1' });

    // Cancel there calls it off: a later close stays quiet.
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const again = w.session('conv-1');
    again.load();
    again.refuse = true;
    await w.m.binding.dock('conv-1', { show: false });
    w.m.binding.keepOpen(again.owner);
    again.refuse = false;
    main.calls.length = 0;
    main.sent.length = 0;
    again.close();
    expect(main.calls).toEqual([]);
    expect(main.sent.filter((e) => e.type === 'session.open')).toEqual([]);

    // A red-button close that asks (no move back waiting), then Don't Save: quiet, as every plain close.
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const plain = w.session('conv-1');
    plain.load();
    plain.refuse = true;
    plain.close();
    plain.refuse = false;
    plain.close();
    expect(plain.destroyed).toBe(true);
    expect(main.calls).toEqual([]);
  });

  it('a move back the page refuses and the owner cancels moves nothing, and a later plain close stays quiet', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    win.refuse = true;
    main.calls.length = 0;
    await w.m.binding.dock('conv-1', { show: true });
    w.m.binding.keepOpen(win.owner);       // Cancel
    expect(win.destroyed).toBe(false);
    win.refuse = false;
    win.close();                           // saved later, then the red button: an ordinary close
    expect(main.calls).toEqual([]);
    expect(main.sent.filter((e) => e.type === 'session.open')).toEqual([]);
    // keepOpen from the main window, or a window that asked for nothing, changes nothing.
    w.m.binding.keepOpen(main.owner);
    w.m.binding.keepOpen('999');
  });

  it("a crashed session window: parked first, its frame saved, destroyed, and main says so without coming forward", async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    win.bounds = { x: 300, y: 200, width: 900, height: 640 };
    main.calls.length = 0;
    w.log.length = 0;
    win.page('crash');
    expect(w.log).toEqual([`release ${win.owner} park (registry: session)`, 'record conv-1', 'registry changed']);
    expect(w.saved.sessions.at(-1)).toMatchObject({ bounds: { x: 300, y: 200, width: 900, height: 640 } });
    expect(win.calls).toContain('destroy');
    expect(w.m.registry.hostOwner('conv-1')).toBe(main.owner);
    expect(main.sent).toContainEqual({
      type: 'notice', level: 'warn', message: 'The window for “Fix flaky login test” stopped. The session is back in the main window.',
    });
    expect(main.calls).toEqual([]);
    // Its destroyed webContents afterwards changes nothing more.
    expect(w.log.filter((l) => l.startsWith('release'))).toHaveLength(1);
  });

  it('with the main window closed: a closed session window makes one here, showing the session; a crash makes one without the focus', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    main.close();
    expect(w.m.main()).toBeNull();
    w.session('conv-1').close();
    const again = w.m.main() as FakeWin;
    expect(again.spec).toEqual({ kind: 'main', show: 'active' });
    expect(again.sent).toEqual([]);
    again.load();
    expect(again.sent).toContainEqual({ type: 'session.open', conversationId: 'conv-1' });
    again.close();
    w.session('conv-2').page('crash');
    const third = w.m.main() as FakeWin;
    expect(third.spec).toEqual({ kind: 'main', show: 'inactive' });
    expect(third.calls).toEqual(['showInactive']);
    third.load();
    expect(third.sent.filter((e) => e.type !== 'windows.changed')).toEqual([
      { type: 'session.open', conversationId: 'conv-2' },
      { type: 'notice', level: 'warn', message: 'The window for “Berth booking” stopped. The session is back in the main window.' },
    ]);
  });

  it('an archived or deleted session: its window closes, its carry goes, and nothing comes back to main', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1', carry: carry('never delivered') });
    const win = w.session('conv-1');
    win.load();
    main.close();
    w.m.binding.closeFor('conv-1');
    expect(win.destroyed).toBe(true);
    expect(w.m.registry.popped()).toEqual([]);
    expect(w.m.main()).toBeNull();                       // no main window made for a session that is gone
    expect(w.m.binding.list().handover).toEqual([]);
    expect(w.log.filter((l) => l.startsWith('release'))).toEqual([`release ${main.owner} (registry: main)`, `release ${win.owner} park (registry: session)`]);
  });

  it('an archived session whose window keeps its unsaved edits stays out, and gives nothing back when it finally closes', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    win.refuse = true;
    w.m.binding.closeFor('conv-1');
    expect(win.destroyed).toBe(false);
    win.refuse = false;
    main.sent.length = 0;
    main.calls.length = 0;
    win.close();
    expect(main.sent.filter((e) => e.type !== 'windows.changed')).toEqual([]);
    expect(main.calls).toEqual([]);
    // closeFor for a session that is not out drops its carry and does nothing else.
    w.m.binding.closeFor('conv-2');
  });

  it('an archived session whose window stashes on its way out (Save All) still gives nothing back: no carry waits, none is taken', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    w.m.binding.stash('conv-1', carry('typed while out'));
    win.refuse = true;
    w.m.binding.closeFor('conv-1');        // archived; its page keeps it (unsaved edits)
    expect(w.m.binding.list().handover).toEqual([]);
    // The owner answers Save All: the saved files change its carry, and its beforeunload flush stashes it again.
    w.m.binding.stash('conv-1', carry('saved on the way out'));
    win.refuse = false;
    main.sent.length = 0;
    win.close();
    expect(w.m.binding.list()).toEqual({ popped: [], handover: [], projects: [] });
    expect(w.m.binding.takeCarry('conv-1')).toBeNull();
    await tick();
    expect(changed(main).at(-1)).toEqual({ type: 'windows.changed', popped: [], handover: [], projects: [] });
  });

  it("a gone session's window offers no Move back: the menu greys it (menuSessionGone) and moveBack closes nothing; restored, it does again", async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    expect(w.m.menuSessionGone(win.owner)).toBe(false);
    win.refuse = true;
    w.m.binding.closeFor('conv-1');        // archived; its page keeps it (unsaved edits)
    expect(w.m.menuKind(win.owner)).toBe('session');
    expect(w.m.menuSessionGone(win.owner)).toBe(true);
    expect(w.m.menuSessionGone(main.owner)).toBe(false);
    expect(w.m.menuSessionGone(null)).toBe(false);
    expect(w.state.menuChanges).toBe(1);   // the menu is rebuilt although the focus did not move
    win.calls.length = 0;
    w.m.moveBack(win.owner);
    w.m.runMenuAction('toggleSessionWindow', win.owner);   // Session › Move Back, routed to moveBack
    expect(win.calls).toEqual([]);          // no close, no second unsaved-edits question
    w.m.binding.restored('conv-1');
    expect(w.m.menuSessionGone(win.owner)).toBe(false);
    expect(w.state.menuChanges).toBe(2);
    w.m.binding.restored('conv-1');        // not gone: nothing to rebuild
    expect(w.state.menuChanges).toBe(2);
    w.m.moveBack(win.owner);
    expect(win.calls).toEqual(['close']);
    // A gone session whose window closes at once needs no menu change.
    win.refuse = false;
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    w.session('conv-2').load();
    w.m.binding.closeFor('conv-2');
    expect(w.state.menuChanges).toBe(2);
  });

  it("windows.dock on a gone session (the main window's [Move back here]) closes nothing, asks nothing again and promises nothing", async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    win.refuse = true;
    w.m.binding.closeFor('conv-1');        // archived from a phone; its page keeps it (unsaved edits)
    win.calls.length = 0;
    // Answered at once and plainly: no close, so no second unsaved-edits question, and no `refused` for the card to word as a return.
    expect(await w.m.binding.dock('conv-1', { show: false })).toEqual({});
    expect(await w.m.binding.dock('conv-1', { show: true })).toEqual({});
    expect(win.calls).toEqual([]);
    // Nothing was marked either: its later close (Save All there) gives nothing back and leaves main where it is.
    win.refuse = false;
    main.calls.length = 0;
    main.sent.length = 0;
    win.close();
    expect(win.destroyed).toBe(true);
    expect(main.calls).toEqual([]);
    expect(main.sent.filter((e) => e.type !== 'windows.changed')).toEqual([]);
  });

  it('an archived session restored while its window stayed open is out again: its close makes main, and Move back brings main forward', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    win.refuse = true;
    w.m.binding.closeFor('conv-1');        // archived; its page keeps it (unsaved edits)
    expect(win.destroyed).toBe(false);
    w.m.binding.restored('conv-1');        // restored from Settings › Storage › Archived
    win.refuse = false;
    main.close();                          // the owner closed main meanwhile
    expect(w.m.main()).toBeNull();
    win.close();
    const again = w.m.main() as FakeWin;
    expect(again).not.toBeNull();          // made here, at the session: it is never left with no window
    expect(again.spec).toEqual({ kind: 'main', show: 'active' });
    again.load();
    expect(again.sent).toContainEqual({ type: 'session.open', conversationId: 'conv-1' });

    // Move back after a restore brings main forward at the session.
    await w.m.binding.popOut(again.owner, 'conv-1', { hash: '#/s/conv-1' });
    const out = w.session('conv-1');
    out.load();
    out.refuse = true;
    w.m.binding.closeFor('conv-1');
    w.m.binding.restored('conv-1');
    out.refuse = false;
    again.calls.length = 0;
    again.sent.length = 0;
    await w.m.binding.dock('conv-1', { show: true });
    expect(out.destroyed).toBe(true);
    expect(again.calls).toEqual(['focus']);
    expect(again.sent).toContainEqual({ type: 'session.open', conversationId: 'conv-1' });
    // restored for a session that was never gone changes nothing.
    w.m.binding.restored('conv-2');
  });

  it('a crashed main window reloads after 500 ms and says so, at most three times a minute; then it is closed', () => {
    const w = world();
    const main = w.main();
    for (let i = 0; i < 3; i++) {
      main.page('crash');
      expect(main.calls.filter((c) => c === 'reload')).toHaveLength(i);
      w.advance(499);
      expect(main.calls.filter((c) => c === 'reload')).toHaveLength(i);
      w.advance(1);
      expect(main.calls.filter((c) => c === 'reload')).toHaveLength(i + 1);
      main.load();
      expect(main.sent.at(-1)).toEqual({ type: 'notice', level: 'warn', message: 'The main window stopped and was reloaded.' });
      w.advance(10_000);
    }
    main.page('crash');
    expect(main.destroyed).toBe(true);
    expect(w.m.main()).toBeNull();
    // A new main window after a minute has its own budget again.
    const again = w.m.showMainWindow() as FakeWin;
    again.load();
    w.advance(60_000);
    again.page('crash');
    w.advance(500);
    expect(again.calls).toContain('reload');
  });

  it('a main window that crashes while a quit is under way is not reloaded', () => {
    const w = world();
    const main = w.main();
    w.setPhase('asking');
    main.page('crash');
    w.advance(1_000);
    expect(main.calls).not.toContain('reload');
  });
});

describe('the Dock, a second launch and a notification click (never pulling you to another desktop for nothing)', () => {
  it('a Dock click makes the main window when it does not exist, shows it when no MuxCode window is on screen, and else does nothing', async () => {
    const vis = (visible: boolean, minimized = false) => ({ isVisible: () => visible, isMinimized: () => minimized });
    expect(dockClickShowsMain(false, [vis(true)])).toBe(true);
    expect(dockClickShowsMain(true, [vis(false), vis(true, true)])).toBe(true);
    expect(dockClickShowsMain(true, [vis(false), vis(true)])).toBe(false);

    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    main.calls.length = 0;
    win.calls.length = 0;
    // A session window on screen (on another desktop, maybe): a Dock click leaves every window where it is.
    main.visible = false;
    w.m.activate();
    expect([...main.calls, ...win.calls]).toEqual([]);
    // Nothing on screen: main is shown.
    win.minimized = true;
    w.m.activate();
    expect(main.calls).toEqual(['show', 'focus']);
    // No main window at all: one is made, even with a session window on screen.
    main.close();
    win.minimized = false;
    w.m.activate();
    expect(w.m.main()).not.toBeNull();
  });

  it('a second launch raises the window used last, else the main window', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    main.calls.length = 0;
    win.calls.length = 0;
    w.m.secondInstance();
    expect(main.calls).toEqual(['focus']);   // nothing focused yet: main
    win.hooks.focused();
    main.calls.length = 0;
    w.m.secondInstance();
    expect(win.calls).toEqual(['focus']);
    expect(main.calls).toEqual([]);
    win.close();
    w.m.secondInstance();
    expect(main.calls).toEqual(['focus']);
  });

  it('a notification click (or the tray) raises the window that holds its session, and a routine’s opens Runs in main', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    main.calls.length = 0;
    main.sent.length = 0;
    w.m.openTarget({ kind: 'session', conversationId: 'conv-1' });
    expect(win.calls).toContain('focus');
    expect(main.calls).toEqual([]);                 // never opened a second time in main
    expect(main.sent.filter((e) => e.type === 'session.open')).toEqual([]);
    w.m.openTarget({ kind: 'session', conversationId: 'conv-2' });
    expect(main.calls).toEqual(['focus']);
    expect(main.sent).toContainEqual({ type: 'session.open', conversationId: 'conv-2' });
    w.m.openTarget({ kind: 'routines', routineId: 'routine-pr' });
    w.m.openTarget({ kind: 'routines' });
    expect(main.sent.filter((e) => e.type === 'routines.open')).toEqual([{ type: 'routines.open', routineId: 'routine-pr' }, { type: 'routines.open' }]);
    expect(win.sent.filter((e) => e.type === 'routines.open')).toEqual([]);
  });

  it('keepDesktopOnClose (off unless asked for): no other window may become key while a session window closes', async () => {
    const off = world();
    const main0 = off.main();
    await off.m.binding.popOut(main0.owner, 'conv-1', { hash: '#/s/conv-1' });
    off.session('conv-1').close();
    off.advance(1_000);
    expect(off.made.flatMap((x) => x.calls).filter((c) => c.startsWith('focusable'))).toEqual([]);

    const w = world({ keepDesktopOnClose: true });
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    const one = w.session('conv-1');
    const two = w.session('conv-2');
    one.close();
    expect([main.focusable, two.focusable]).toEqual([false, false]);
    w.advance(CLOSE_REFOCUS_DELAY_MS - 1);
    expect(main.focusable).toBe(false);
    w.advance(1);
    expect([main.focusable, two.focusable]).toEqual([true, true]);
    // A close its page refuses gives the focus back at once.
    two.refuse = true;
    two.close();
    expect(main.focusable).toBe(true);
    expect(main.calls.filter((c) => c.startsWith('focusable'))).toEqual(['focusable:false', 'focusable:true', 'focusable:false', 'focusable:true']);
    // Never during a quit.
    w.setPhase('asking');
    two.refuse = false;
    two.close();
    expect(main.calls.filter((c) => c.startsWith('focusable'))).toHaveLength(4);
  });
});

describe('the native menu knows which window it is in (plan §4.7)', () => {
  it('menuRoute: the focused window runs an action, except the app’s own pages from a session window, which go to main', () => {
    expect([...MAIN_WINDOW_ACTIONS].sort()).toEqual(['addProject', 'missionControl', 'newProject', 'settings']);
    for (const action of MENU_ACTIONS) {
      expect(menuRoute(action, null)).toBe('main');         // nothing of MuxCode's focused (always so under NEVER_ACTIVATE)
      expect(menuRoute(action, 'main')).toBe('focused');
      const inSession = menuRoute(action, 'session');
      if (MAIN_WINDOW_ACTIONS.has(action)) expect(inSession).toBe('main');
      else if (action === 'toggleSidebar') expect(inSession).toBe('none');
      else if (action === 'toggleSessionWindow') expect(inSession).toBe('moveBack');
      else expect(inSession).toBe('focused');
    }
    // A new session, the palette, zoom, closing a tab and the session's own actions stay in the session window.
    for (const action of ['newSession', 'commandPalette', 'zoomIn', 'closeTab', 'interruptSession', 'renameSession', 'switchAccount'] as const) {
      expect(menuRoute(action, 'session')).toBe('focused');
    }
  });

  it('runs an action in the focused window; a session window hands Settings to main, brought forward', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    main.calls.length = 0;
    const menus = (x: FakeWin) => x.sent.filter((e) => e.type === 'menu');

    w.m.runMenuAction('toggleTerminal', win.owner);
    expect(menus(win)).toEqual([{ type: 'menu', action: 'toggleTerminal' }]);
    expect(menus(main)).toEqual([]);
    expect(main.calls).toEqual([]);

    w.m.runMenuAction('settings', win.owner);
    expect(menus(main)).toEqual([{ type: 'menu', action: 'settings' }]);
    expect(main.calls).toEqual(['focus']);
    expect(menus(win)).toHaveLength(1);

    w.m.runMenuAction('toggleSidebar', win.owner);
    expect([...menus(main), ...menus(win)]).toHaveLength(2);   // nothing: a session window has no sidebar

    // The main window focused: its own page, not raised again. Nothing focused: main, shown.
    main.calls.length = 0;
    w.m.runMenuAction('toggleSidebar', main.owner);
    expect(menus(main).at(-1)).toEqual({ type: 'menu', action: 'toggleSidebar' });
    expect(main.calls).toEqual([]);
    w.m.runMenuAction('commandPalette', null);
    expect(menus(main).at(-1)).toEqual({ type: 'menu', action: 'commandPalette' });
    expect(main.calls).toEqual(['focus']);
    // An owner that is not one of the windows (a snapshot window, a window gone) counts as nothing focused.
    w.m.runMenuAction('toggleTheme', '9999');
    expect(menus(main).at(-1)).toEqual({ type: 'menu', action: 'toggleTheme' });
  });

  it('Mission Control from a session window opens it in main (its route, never main\'s ⌘O toggle); from main or nothing it toggles', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    main.sent.length = 0;
    main.calls.length = 0;
    // Main may be on Mission Control already: a toggle would take it off; the route keeps it there.
    w.m.runMenuAction('missionControl', win.owner);
    expect(main.sent.filter((e) => e.type === 'menu' || e.type === 'window.navigate')).toEqual([{ type: 'window.navigate', hash: MISSION_CONTROL_HASH }]);
    expect(main.calls).toEqual(['focus']);
    main.sent.length = 0;
    w.m.runMenuAction('missionControl', main.owner);   // main's own ⌘O: its toggle (R3)
    w.m.runMenuAction('missionControl', null);
    expect(main.sent.filter((e) => e.type === 'menu' || e.type === 'window.navigate')).toEqual([
      { type: 'menu', action: 'missionControl' }, { type: 'menu', action: 'missionControl' },
    ]);
  });

  it('Move Back to Main Window (Session’s item in a session window, or Window’s): the window closes and main comes forward at it', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    const one = w.session('conv-1');
    const two = w.session('conv-2');
    main.calls.length = 0;
    main.sent.length = 0;
    w.m.runMenuAction('toggleSessionWindow', one.owner);
    await tick();
    expect(one.destroyed).toBe(true);
    expect(two.destroyed).toBe(false);
    expect(w.m.registry.popped()).toEqual(['conv-2']);
    expect(main.calls).toContain('focus');
    expect(main.sent).toContainEqual({ type: 'session.open', conversationId: 'conv-1' });
    // No page saw the action: main did it.
    expect([...main.sent, ...two.sent].filter((e) => e.type === 'menu')).toEqual([]);

    w.m.moveBack(two.owner);
    await tick();
    expect(two.destroyed).toBe(true);
    // The main window focused, or nothing: Move Back does nothing (never a pop-out, whatever the label said a moment ago).
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    w.m.moveBack(main.owner);
    w.m.moveBack(null);
    await tick();
    expect(w.m.registry.popped()).toEqual(['conv-1']);
    // In the main window, Open in New Window goes to its page (which hands its session over with its draft).
    w.m.runMenuAction('toggleSessionWindow', main.owner);
    expect(main.sent.filter((e) => e.type === 'menu')).toEqual([{ type: 'menu', action: 'toggleSessionWindow' }]);
  });

  it('menuKind: the focused window’s kind, main when none of the windows has the focus', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    expect(w.m.menuKind(main.owner)).toBe('main');
    expect(w.m.menuKind(win.owner)).toBe('session');
    expect(w.m.menuKind(null)).toBe('main');
    expect(w.m.menuKind('9999')).toBe('main');
    win.close();
    expect(w.m.menuKind(win.owner)).toBe('main');
  });
});

describe('a quit (§5.10: nothing reopens at launch; a quit called off puts back what it closed)', () => {
  const opened = (x: FakeWin) => x.sent.filter((e) => e.type === 'session.open');

  it('called off with main open: the sessions whose windows it closed are in main, which neither moves nor comes forward', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    const one = w.session('conv-1');
    const two = w.session('conv-2');
    main.calls.length = 0;
    w.saved.main.length = 0;
    w.saved.sessions.length = 0;
    w.log.length = 0;
    w.m.quitAsked();
    // Every window's frame, each kind into its own part.
    expect(w.saved.main).toHaveLength(1);
    expect(w.saved.sessions.map((r) => r.conversationId)).toEqual(['conv-1', 'conv-2']);
    w.setPhase('asking');
    one.close();                 // agreed: its session goes back without a word, its terminals parked first
    expect(w.log).toContain(`release ${one.owner} park (registry: session)`);
    two.refuse = true;
    two.close();                 // unsaved edits: the quit is called off
    main.refuse = true;
    main.close();
    w.setPhase('idle');
    w.m.quitCalledOff();
    expect(w.m.registry.popped()).toEqual(['conv-2']);
    expect(w.m.registry.hostOwner('conv-1')).toBe(main.owner);
    expect(w.made.filter((x) => x.spec.kind === 'main')).toEqual([main]);
    expect(main.calls.filter((c) => c !== 'close')).toEqual([]);   // not shown, not focused
    expect(opened(main)).toEqual([]);
    // The pages that said no are the owner's again: a later close is an ordinary one (quiet, main left alone; main gone for good).
    two.refuse = false;
    two.close();
    expect(main.calls.filter((c) => c !== 'close')).toEqual([]);
    main.refuse = false;
    w.log.length = 0;
    main.close();
    expect(w.m.main()).toBeNull();
    expect(w.log).toContain(`release ${main.owner} (registry: main)`);   // the owner's own close: main's terminals close with it
  });

  // Main closed while the quit asks: with the quit's two passes (quitSequence firstPass) only the owner's own close does that, while a
  // session window of the first pass still asks; the manager puts it back whoever closed it.
  it('called off with main closed while it asked: main opens again without the focus, showing the last session it closed', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    const one = w.session('conv-1');
    const two = w.session('conv-2');
    w.m.quitAsked();
    w.setPhase('asking');
    one.close();
    main.close();
    expect(w.m.main()).toBeNull();          // nothing is made while the quit asks
    two.refuse = true;
    two.close();
    w.setPhase('idle');
    w.m.quitCalledOff();
    const again = w.m.main() as FakeWin;
    expect(again).not.toBe(main);
    expect(again.spec).toEqual({ kind: 'main', show: 'inactive' });
    expect(again.calls).toEqual(['showInactive']);
    again.load();
    expect(opened(again)).toEqual([{ type: 'session.open', conversationId: 'conv-1' }]);
    expect(w.m.registry.hostOwner('conv-1')).toBe(again.owner);
    expect(w.m.registry.popped()).toEqual(['conv-2']);
    // A second call-off with nothing closed puts nothing back.
    w.m.quitAsked();
    w.setPhase('asking');
    two.close();
    w.setPhase('idle');
    w.m.quitCalledOff();
    expect(w.made.filter((x) => x.spec.kind === 'main')).toHaveLength(2);
  });

  it('a window the quit asked that goes after the call-off (it agreed later than the refusal) is put back the same way, never with the focus', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    const one = w.session('conv-1');
    const two = w.session('conv-2');
    w.m.quitAsked();
    w.setPhase('asking');
    main.hooks.closing();        // asked; their pages answer later
    one.hooks.closing();
    two.refuse = true;
    two.close();
    w.setPhase('idle');
    w.m.quitCalledOff();         // nothing had closed yet
    expect(w.m.main()).toBe(main);
    main.destroy();              // main agrees now: made again, inactive
    const again = w.m.main() as FakeWin;
    expect(again).not.toBe(main);
    expect(again.spec).toEqual({ kind: 'main', show: 'inactive' });
    one.destroy();               // and the session window: back in the new main, which does not move
    expect(w.m.registry.hostOwner('conv-1')).toBe(again.owner);
    expect(again.calls).toEqual(['showInactive']);
    expect(w.made.filter((x) => x.spec.kind === 'main')).toHaveLength(2);

    // With no main at all when a late session window goes: one is made for it, inactive, showing it.
    const v = world();
    const vMain = v.main();
    await v.m.binding.popOut(vMain.owner, 'conv-1', { hash: '#/s/conv-1' });
    await v.m.binding.popOut(vMain.owner, 'conv-2', { hash: '#/s/conv-2' });
    vMain.close();               // the owner closed main before quitting
    v.m.quitAsked();
    v.setPhase('asking');
    v.session('conv-1').hooks.closing();
    const vTwo = v.session('conv-2');
    vTwo.refuse = true;
    vTwo.close();
    v.setPhase('idle');
    v.m.quitCalledOff();
    expect(v.m.main()).toBeNull();   // nothing the quit closed needs one yet
    v.session('conv-1').destroy();
    const made = v.m.main() as FakeWin;
    expect(made.spec).toEqual({ kind: 'main', show: 'inactive' });
    made.load();
    expect(opened(made)).toEqual([{ type: 'session.open', conversationId: 'conv-1' }]);
  });

  it('called off with only main closed while it asked (a session window said no): main opens again without the focus, at no session', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const one = w.session('conv-1');
    w.m.quitAsked();
    w.setPhase('asking');
    w.log.length = 0;
    main.close();
    // Nothing stops while the quit may still be called off: main's own terminals are parked, not closed.
    expect(w.log).toContain(`release ${main.owner} park (registry: main)`);
    one.refuse = true;
    one.close();
    w.setPhase('idle');
    w.m.quitCalledOff();
    const again = w.m.main() as FakeWin;
    expect(again).not.toBe(main);
    expect(again.spec).toEqual({ kind: 'main', show: 'inactive' });
    again.load();
    expect(opened(again)).toEqual([]);
    expect(w.m.registry.popped()).toEqual(['conv-1']);
  });

  it('a main window the quit asked that goes after the call-off parks its terminals too, whatever order Electron tells it in', async () => {
    for (const order of ['destroyed first', 'closed first'] as const) {
      const w = world();
      const main = w.main();
      await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
      const one = w.session('conv-1');
      w.m.quitAsked();
      w.setPhase('asking');
      main.hooks.closing();      // asked; its page answers later
      one.refuse = true;
      one.close();
      w.setPhase('idle');
      w.m.quitCalledOff();
      w.log.length = 0;
      main.destroyed = true;     // main agrees now
      if (order === 'destroyed first') {
        main.hooks.pageGone('destroyed');
        main.hooks.closed();
      } else {
        main.hooks.closed();
        main.hooks.pageGone('destroyed');
      }
      expect(w.log.filter((l) => l.startsWith(`release ${main.owner}`)), order).toEqual([expect.stringMatching(/ park /)]);
      const again = w.m.main() as FakeWin;
      expect(again.spec, order).toEqual({ kind: 'main', show: 'inactive' });
    }
  });

  it('a session window that calls a quit off where the owner is not says so in main (window.quitRefused), raising nothing', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    await w.m.binding.popOut(main.owner, 'conv-2', { hash: '#/s/conv-2' });
    const one = w.session('conv-1');
    const two = w.session('conv-2');
    one.load();
    two.load();
    const told = () => main.sent.filter((e) => e.type === 'window.quitRefused');
    // ⌘Q in main; conv-1's window (on another desktop, say) asks about its unsaved edits and calls the quit off.
    main.focused = true;
    main.calls.length = 0;
    one.calls.length = 0;
    w.m.quitAsked();
    w.setPhase('asking');
    one.refuse = true;
    one.close();
    w.setPhase('idle');
    w.m.quitCalledOff();
    expect(told()).toEqual([{ type: 'window.quitRefused', conversationId: 'conv-1' }]);
    expect([...main.calls, ...one.calls].filter((c) => c === 'focus' || c === 'show' || c === 'restore')).toEqual([]);
    // ⌘Q pressed in that window itself: its question is in front of the owner, and main says nothing.
    main.focused = false;
    one.focused = true;
    w.m.quitAsked();
    w.setPhase('asking');
    one.close();
    w.setPhase('idle');
    w.m.quitCalledOff();
    expect(told()).toHaveLength(1);
    // Two windows asking (neither focused): one word each. A refusal outside a quit (its red button, a Move back) is not a quit's.
    one.focused = false;
    two.refuse = true;
    w.m.quitAsked();
    w.setPhase('asking');
    one.close();
    two.close();
    w.setPhase('idle');
    w.m.quitCalledOff();
    expect(told().slice(1)).toEqual([
      { type: 'window.quitRefused', conversationId: 'conv-1' }, { type: 'window.quitRefused', conversationId: 'conv-2' }]);
    one.close();
    void w.m.binding.dock('conv-2', { show: false });
    expect(told()).toHaveLength(3);
    // With no main window open there is nobody to tell, and none is made for it.
    main.refuse = false;
    main.close();
    w.m.quitAsked();
    w.setPhase('asking');
    one.close();
    w.setPhase('idle');
    w.m.quitCalledOff();
    expect(w.m.main()).toBeNull();
  });

  it('the window that said no is the owner’s again: closing it later is an ordinary close (main made active, at the session)', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const one = w.session('conv-1');
    main.close();                // the owner closed main before quitting
    w.m.quitAsked();
    w.setPhase('asking');
    one.refuse = true;
    one.close();
    w.setPhase('idle');
    w.m.quitCalledOff();
    expect(w.m.main()).toBeNull();   // the quit closed nothing
    one.refuse = false;
    one.close();
    const made = w.m.main() as FakeWin;
    expect(made.spec).toEqual({ kind: 'main', show: 'active' });
  });

  it('a quit that goes on puts nothing back and makes no window', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    w.m.quitAsked();
    w.setPhase('asking');
    w.session('conv-1').close();
    main.close();
    w.setPhase('stopping');
    expect(w.m.main()).toBeNull();
    expect(w.made.filter((x) => x.spec.kind === 'main')).toHaveLength(1);
    expect(w.m.registry.popped()).toEqual([]);
  });
});

describe('carries', () => {
  it("a session window's own stash waits for nobody until its window goes; then main takes it", async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    await tick();
    win.sent.length = 0;
    w.m.binding.stash('conv-1', carry('typing'));
    expect(w.m.binding.list().handover).toEqual([]);
    await tick();
    expect(changed(win)).toEqual([]);   // nothing waits for anyone: nothing to hear
    win.close();
    expect(w.m.binding.list()).toEqual({ popped: [], handover: ['conv-1'], projects: [] });
    expect(w.m.binding.takeCarry('conv-1')).toEqual(carry('typing'));
    await tick();
    expect(changed(main).at(-1)).toEqual({ type: 'windows.changed', popped: [], handover: [], projects: [] });
  });
});

describe('raising a window: only for an act of the owner', () => {
  it('raises the session’s own window, and moves it only when a route was asked for', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    win.minimized = true;
    win.calls.length = 0;
    win.sent.length = 0;
    expect(await w.m.binding.focus('conv-1', {})).toBe(true);
    expect(win.calls).toEqual(['restore', 'focus']);
    expect(win.sent).toEqual([]);
    await w.m.binding.focus('conv-1', { hash: '#/s/conv-1/handoff/acct-work' });
    expect(win.sent).toEqual([{ type: 'window.navigate', hash: '#/s/conv-1/handoff/acct-work' }]);
    expect(main.calls).not.toContain('focus');
  });

  it('a session in the main window: main comes forward at it (its chat as session.open, any other route as window.navigate)', async () => {
    const w = world();
    const main = w.main();
    main.calls.length = 0;
    expect(w.m.focusHost('conv-2')).toBe(true);
    expect(main.calls).toEqual(['focus']);
    await w.m.binding.focus('conv-2', { hash: '#/s/conv-2/git' });
    expect(main.sent.filter((e) => e.type !== 'windows.changed')).toEqual([
      { type: 'session.open', conversationId: 'conv-2' }, { type: 'window.navigate', hash: '#/s/conv-2/git' },
    ]);
  });

  it('NEVER_ACTIVATE: shown inactive, never focused, never activating', async () => {
    const w = world({ neverActivate: true });
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    expect(win.calls).toEqual(['showInactive']);
    win.visible = false;
    await w.m.binding.focus('conv-1', {});
    await w.m.binding.showMain({});
    for (const x of w.made) {
      expect(x.calls.every((c) => c === 'showInactive')).toBe(true);
    }
  });

  it('showMain brings main forward and hands it the route and the menu action, held until its page loads', async () => {
    const w = world();
    const main = w.m.createMain() as FakeWin;
    await w.m.binding.showMain({ hash: '#/settings', action: 'missionControl' });
    expect(main.sent).toEqual([]);
    main.load();
    expect(main.sent.filter((e) => e.type !== 'windows.changed')).toEqual([{ type: 'window.navigate', hash: '#/settings' }, { type: 'menu', action: 'missionControl' }]);
  });

  it('a closed main window is made again (active) for an act of the owner; none once a quit is committed', () => {
    const w = world();
    const main = w.main();
    main.close();
    expect(w.m.main()).toBeNull();
    expect(w.m.registry.mainOwner()).toBeNull();
    const again = w.m.showMainWindow() as FakeWin;
    expect(again).not.toBe(main);
    expect(again.spec).toEqual({ kind: 'main', show: 'active' });
    expect(w.m.registry.mainOwner()).toBe(again.owner);
    again.close();
    w.setPhase('stopping');
    expect(w.m.showMainWindow()).toBeUndefined();
  });
});

describe('everything else', () => {
  it('Session › Interrupt follows what the focused window says of its session (setInterruptible); main\'s counts with no focus', async () => {
    const w = world();
    const main = w.main();
    main.load();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    const before = w.state.menuChanges;
    w.m.binding.setInterruptible!(win.owner, true);
    expect(w.m.menuInterruptible(win.owner)).toBe(true);
    expect(w.m.menuInterruptible(main.owner)).toBe(false);
    expect(w.m.menuInterruptible(null)).toBe(false);
    expect(w.state.menuChanges).toBe(before + 1);
    w.m.binding.setInterruptible!(win.owner, true);    // no change: no rebuild
    w.m.binding.setInterruptible!('999', true);         // no such window
    expect(w.state.menuChanges).toBe(before + 1);
    w.m.binding.setInterruptible!(main.owner, true);
    expect(w.m.menuInterruptible(null)).toBe(true);
    // A page that goes takes what it said with it.
    win.page('navigate');
    expect(w.m.menuInterruptible(win.owner)).toBe(false);
    expect(w.state.menuChanges).toBe(before + 3);
  });

  it('marks unsaved edits on the window that asked', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    w.m.binding.setEdited(win.owner, true);
    w.m.binding.setEdited('999', true);
    expect(win.calls).toContain('edited:true');
    expect(main.calls).not.toContain('edited:true');
  });

  it('the edited dot goes with the page that set it: a reload, a crash or a navigation clears it, in either kind of window', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = w.session('conv-1');
    win.load();
    const dots = (x: FakeWin) => x.calls.filter((c) => c.startsWith('edited:'));

    // A session window's page reloads (dev ⌘R, a failed load after the first): the page that comes next has nothing unsaved.
    w.m.binding.setEdited(win.owner, true);
    win.page('navigate');
    expect(dots(win)).toEqual(['edited:true', 'edited:false']);
    win.load();
    win.page('navigate');   // cleared once: a page that never marked it leaves it alone
    expect(dots(win)).toEqual(['edited:true', 'edited:false']);
    w.m.binding.setEdited(win.owner, true);
    win.page('failLoad');
    expect(dots(win)).toEqual(['edited:true', 'edited:false', 'edited:true', 'edited:false']);

    // The main window's page crashes with unsaved edits: they are lost, and so is the dot, before its page is reloaded. The session
    // window's own dot is its own.
    w.m.binding.setEdited(win.owner, true);
    w.m.binding.setEdited(main.owner, true);
    main.page('crash');
    expect(dots(main)).toEqual(['edited:true', 'edited:false']);
    expect(dots(win)).toEqual(['edited:true', 'edited:false', 'edited:true', 'edited:false', 'edited:true']);
    w.advance(500);
    main.load();
    main.page('navigate');
    expect(dots(main)).toEqual(['edited:true', 'edited:false']);

    // The page said so itself: nothing left to clear.
    w.m.binding.setEdited(main.owner, true);
    w.m.binding.setEdited(main.owner, false);
    main.page('navigate');
    expect(dots(main)).toEqual(['edited:true', 'edited:false', 'edited:true', 'edited:false']);

    // A window that goes is never touched again.
    const before = dots(win).length;
    win.close();
    expect(win.destroyed).toBe(true);
    expect(dots(win)).toHaveLength(before);
  });

  it('saves each kind of window into its own part before a quit asks', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    w.session('conv-1').maximized = true;
    const before = w.saved.sessions.length;
    w.m.saveFrames();
    expect(w.saved.main).toEqual([{ bounds: { x: 60, y: 80, width: 1360, height: 860 }, maximized: false, fullScreen: false }]);
    expect(w.saved.sessions.slice(before)).toEqual([{ conversationId: 'conv-1', bounds: { x: 88, y: 108, width: 1100, height: 760 }, maximized: true, at: 1_000 }]);
  });

  it("tells index.ts of the main window's loads only (the startup notices), never a session window's", async () => {
    const loads: string[] = [];
    const w = world();
    // world() has no mainLoaded; a manager of its own with one.
    const m = createWindowManager({
      createWindow: (spec, hooks) => new FakeWin(spec, hooks, { x: 0, y: 25, width: 1360, height: 860 }),
      neverActivate: false, quitPhase: () => 'idle', services: () => undefined, describe: () => undefined, cursor: () => ({ x: 0, y: 0 }),
      workAreas: () => [DISPLAY], records: { session: () => undefined, lastSize: () => undefined, saveSession: () => {}, saveMain: () => {} },
      mainLoaded: (win) => void loads.push(win.owner),
    });
    void w;
    const main = m.createMain() as FakeWin;
    main.load();
    await m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' });
    const win = m.windows().find((x) => x !== main) as FakeWin;
    win.load();
    main.page('navigate');
    main.load();
    expect(loads).toEqual([main.owner, main.owner]);
  });

  it('events for one window wait for its page, and die with it', () => {
    const w = world();
    const main = w.m.createMain() as FakeWin;
    w.m.deliver(main, { type: 'menu', action: 'settings' });
    expect(main.sent).toEqual([]);
    expect(w.m.isLoaded(main)).toBe(false);
    main.load();
    expect(w.m.isLoaded(main)).toBe(true);
    expect(main.sent).toEqual([{ type: 'menu', action: 'settings' }]);
    main.page('navigate');
    w.m.deliver(main, { type: 'menu', action: 'settings' });
    main.close();
    expect(main.sent).toHaveLength(1);
  });
});
