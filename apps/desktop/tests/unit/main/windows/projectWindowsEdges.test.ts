// Project windows' edges (main/windows/manager.ts, ARCHITECTURE §5.10 "Project windows", DESIGN §6.21) against fake windows, fake
// services and a hand-driven clock, the harness of projectWindows.test.ts: a tear-off let go outside the calling window or under the
// pointer, a project window's frame saved into its own record after it moves, Window › Move Back that its page refuses and Cancel, the
// main window crashing while a project is out, two projects out at once, a session of an out project popped out by the main window,
// and a quit called off that closed only a project window.
import { describe, expect, it } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import type { SessionCarry } from '@shared/sessionWindows';
import type { PageGoneReason } from '../../../../src/main/pageLifecycle';
import type { QuitPhase } from '../../../../src/main/quitSequence';
import type { MainWindowFrame, ProjectWindowRecord, Rect, SessionWindowRecord, Size } from '../../../../src/main/windowState';
import type { AppWindowHooks } from '../../../../src/main/windows/appWindow';
import type { Point } from '../../../../src/main/windows/geometry';
import {
  createWindowManager, MAIN_RELOAD_DELAY_MS, RECORD_SAVE_DEBOUNCE_MS, type ManagedWindow, type WindowManager, type WindowSpec,
} from '../../../../src/main/windows/manager';

const DISPLAY: Rect = { x: 0, y: 25, width: 1728, height: 1080 };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

class FakeWin implements ManagedWindow {
  static next = 700;
  readonly owner = String(FakeWin.next++);
  destroyed = false;
  visible = false;
  minimized = false;
  refuse = false;
  focused = false;
  readonly calls: string[] = [];
  readonly sent: MuxEvent[] = [];
  constructor(readonly spec: WindowSpec, readonly hooks: AppWindowHooks, public bounds: Rect) {}
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  isMinimized() { return this.minimized; }
  isFocused() { return this.focused; }
  isMaximized() { return false; }
  isFullScreen() { return false; }
  show() { this.calls.push('show'); this.visible = true; }
  showInactive() { this.calls.push('showInactive'); this.visible = true; }
  focus() { this.calls.push('focus'); }
  restore() { this.calls.push('restore'); }
  getBounds() { return { ...this.bounds }; }
  getNormalBounds() { return { ...this.bounds }; }
  setDocumentEdited(edited: boolean) { this.calls.push(`edited:${edited}`); }
  reload() { this.calls.push('reload'); }
  setFocusable(focusable: boolean) { this.calls.push(`focusable:${focusable}`); }
  send(e: MuxEvent) { this.sent.push(e); }
  close() {
    this.calls.push('close');
    this.hooks.closing();
    if (this.refuse) {
      this.hooks.refused();
      return;
    }
    this.gone();
  }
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

/** Harbor (proj-h) has conv-1, conv-2 and conv-3; Tempo (proj-t) has conv-9. */
const PROJECT_OF: Record<string, string> = { 'conv-1': 'proj-h', 'conv-2': 'proj-h', 'conv-3': 'proj-h', 'conv-9': 'proj-t' };
const NAMES: Record<string, string> = { 'proj-h': 'Harbor', 'proj-t': 'Tempo' };
/** The main window's frame in this world: x 60–1420, y 80–940. */
const MAIN_BOUNDS: Rect = { x: 60, y: 80, width: 1360, height: 860 };

function world(o: { projectRecords?: ProjectWindowRecord[]; lastProjectSize?: Size } = {}) {
  const made: FakeWin[] = [];
  const log: string[] = [];
  const saved = { projects: [] as ProjectWindowRecord[], sessions: [] as SessionWindowRecord[], main: [] as MainWindowFrame[] };
  const projectRecords = new Map((o.projectRecords ?? []).map((r) => [r.projectId, r]));
  let phase: QuitPhase = 'idle';
  let clock = 1_000;
  const pointer: Point = { x: 900, y: 500 };
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let timerId = 0;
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
      const bounds = spec.kind === 'main'
        ? { ...MAIN_BOUNDS }
        : { x: spec.bounds.x ?? 100, y: spec.bounds.y ?? 100, width: spec.bounds.width, height: spec.bounds.height };
      const win = new FakeWin(spec, hooks, bounds);
      log.push(`make ${spec.kind}${spec.kind === 'session' ? ` ${spec.conversationId}` : spec.kind === 'project' ? ` ${spec.projectId}` : ''} ${spec.show}`);
      made.push(win);
      if (spec.show === 'inactive') win.showInactive();
      else win.show();
      return win;
    },
    neverActivate: false,
    quitPhase: () => phase,
    services: () => services,
    describe: (id) => (PROJECT_OF[id] ? { title: `Session ${id}`, project: NAMES[PROJECT_OF[id]!] } : undefined),
    describeProject: (id) => (NAMES[id] ? { name: NAMES[id]! } : undefined),
    projectOf: (id) => PROJECT_OF[id],
    sessionsOf: (projectId) => Object.keys(PROJECT_OF).filter((id) => PROJECT_OF[id] === projectId),
    cursor: () => ({ ...pointer }),
    workAreas: () => [DISPLAY],
    records: {
      session: () => undefined,
      lastSize: () => undefined,
      saveSession: (r) => void saved.sessions.push(r),
      saveMain: (f) => void saved.main.push(f),
      project: (id) => projectRecords.get(id),
      lastProjectSize: () => o.lastProjectSize,
      saveProject: (r) => {
        saved.projects.push(r);
        projectRecords.set(r.projectId, r);
        log.push(`record ${r.projectId}`);
      },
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
  const project = (id: string) => made.find((w) => w.spec.kind === 'project' && w.spec.projectId === id && !w.destroyed)!;
  const session = (id: string) => made.find((w) => w.spec.kind === 'session' && w.spec.conversationId === id && !w.destroyed)!;
  const mains = () => made.filter((w) => w.spec.kind === 'main');
  return {
    m, made, log, saved, advance, main, project, session, mains, now: () => clock,
    pointAt: (x: number, y: number) => void Object.assign(pointer, { x, y }),
    setPhase: (p: QuitPhase) => (phase = p),
  };
}

const carry = (draft: string, hash?: string): SessionCarry => ({ v: 1, draft, attachments: [], ...(hash ? { hash } : {}) });
const changed = (w: FakeWin) => w.sent.filter((e) => e.type === 'windows.changed');
const navigated = (w: FakeWin) => w.sent.filter((e) => e.type === 'window.navigate');

describe('a project torn off the main window', () => {
  it('with outside, opens nothing while the pointer is inside the calling window: no window, no carry held, no record', async () => {
    const w = world();
    const main = w.main();
    w.pointAt(900, 500);   // over the main window
    w.log.length = 0;
    const r = await w.m.binding.popOutProject(main.owner, 'proj-h', {
      at: 'cursor', outside: true, carries: { 'conv-1': carry('half a thought') },
    });
    expect(r).toEqual({ opened: false });
    expect(w.made.filter((x) => x.spec.kind === 'project')).toEqual([]);
    expect(w.m.registry.projects()).toEqual([]);
    expect(w.m.registry.hostOwner('conv-1')).toBe(main.owner);
    expect(w.m.binding.list()).toEqual({ popped: [], handover: [], projects: [] });
    expect(w.saved.projects).toEqual([]);
    expect(w.log).toEqual([]);
  });

  it('with outside, opens once the pointer is outside the calling window, even over another of MuxCode’s windows', async () => {
    const w = world();
    const main = w.main();
    // A session window of Tempo's sits right of the main window; the pointer is over it, outside main.
    await w.m.binding.popOut(main.owner, 'conv-9', { hash: '#/s/conv-9' });
    const tempo = w.session('conv-9');
    tempo.bounds = { x: 1440, y: 100, width: 280, height: 600 };
    w.pointAt(1500, 300);
    const r = await w.m.binding.popOutProject(main.owner, 'proj-h', { at: 'cursor', outside: true });
    expect(r).toEqual({ opened: true });
    expect(w.m.registry.projects()).toEqual(['proj-h']);
    expect(w.m.registry.hostOwner('conv-1')).toBe(w.project('proj-h').owner);
  });

  it('at the cursor, opens with its title bar centred under the pointer, at a project window’s first size', async () => {
    const w = world();
    const main = w.main();
    w.pointAt(900, 300);
    await w.m.binding.popOutProject(main.owner, 'proj-h', { at: 'cursor' });
    const b = w.project('proj-h').bounds;
    expect(b).toEqual({ x: 260, y: 280, width: 1280, height: 820 });
    // The middle of its 40 px title bar is the pointer.
    expect({ x: b.x + b.width / 2, y: b.y + 20 }).toEqual({ x: 900, y: 300 });
  });

  it('at the cursor near the display’s corner, is kept on the display', async () => {
    const w = world();
    const main = w.main();
    w.pointAt(1700, 1000);
    await w.m.binding.popOutProject(main.owner, 'proj-h', { at: 'cursor' });
    expect(w.project('proj-h').bounds).toEqual({ x: DISPLAY.width - 1280, y: DISPLAY.y + DISPLAY.height - 820, width: 1280, height: 820 });
  });

  it('at the cursor, is never smaller than 760 × 520, whatever its record or the last project window’s size says', async () => {
    const small = world({ projectRecords: [{ projectId: 'proj-h', bounds: { x: 300, y: 200, width: 500, height: 400 }, at: 5 }] });
    small.pointAt(900, 300);
    await small.m.binding.popOutProject(small.main().owner, 'proj-h', { at: 'cursor' });
    expect(small.project('proj-h').bounds).toEqual({ x: 900 - 380, y: 280, width: 760, height: 520 });

    const last = world({ lastProjectSize: { width: 600, height: 300 } });
    last.pointAt(900, 300);
    await last.m.binding.popOutProject(last.main().owner, 'proj-t', { at: 'cursor' });
    expect(last.project('proj-t').bounds).toEqual({ x: 900 - 380, y: 280, width: 760, height: 520 });
  });
});

describe('a project window’s frame', () => {
  it('is saved 500 ms after it last moved, into its own record, never main’s or a session’s', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-9', { hash: '#/s/conv-9' });
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    w.saved.projects.length = 0;
    w.saved.sessions.length = 0;
    w.saved.main.length = 0;
    pw.bounds = { x: 200, y: 150, width: 1100, height: 700 };
    pw.hooks.frameChanged();
    w.advance(RECORD_SAVE_DEBOUNCE_MS - 1);
    // Moved again before the wait was up: it waits from the last move.
    pw.bounds = { x: 220, y: 160, width: 1100, height: 700 };
    pw.hooks.frameChanged();
    w.advance(RECORD_SAVE_DEBOUNCE_MS - 1);
    expect(w.saved.projects).toEqual([]);
    w.advance(1);
    expect(w.saved.projects).toEqual([{ projectId: 'proj-h', bounds: { x: 220, y: 160, width: 1100, height: 700 }, at: w.now() }]);
    expect(w.saved.main).toEqual([]);
    expect(w.saved.sessions).toEqual([]);
  });
});

describe('Window › Move Back from a project window that asks about unsaved edits', () => {
  it('Cancel leaves the window and its project where they are, and a later close is quiet', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    pw.refuse = true;
    main.calls.length = 0;
    main.sent.length = 0;
    w.m.moveBack(pw.owner);
    await tick();
    // Its page kept it open to ask: still out, nothing moved.
    expect(pw.destroyed).toBe(false);
    expect(w.m.registry.projects()).toEqual(['proj-h']);
    expect(w.m.registry.hostOwner('conv-1')).toBe(pw.owner);
    expect(main.calls).toEqual([]);
    // Cancel: the Move back is called off.
    w.m.binding.keepOpen(pw.owner);
    pw.refuse = false;
    pw.close();
    await tick();
    expect(w.m.registry.hostOwner('conv-1')).toBe(main.owner);
    expect(main.calls).toEqual([]);
    expect(navigated(main)).toEqual([]);
    expect(w.mains()).toHaveLength(1);
  });
});

describe('the main window crashing while a project is out', () => {
  it('main reloads; the project window and its registry entry are untouched; main’s fresh page hears windows.changed with the project', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    await tick();
    pw.calls.length = 0;
    pw.sent.length = 0;
    w.log.length = 0;
    main.page('crash');
    expect(w.log).toEqual([`release ${main.owner} (registry: main)`]);
    w.advance(MAIN_RELOAD_DELAY_MS);
    expect(main.calls).toContain('reload');
    // The project window: not closed, not reloaded, not released, still loaded, still the project's host and its sessions'.
    expect(pw.destroyed).toBe(false);
    expect(pw.calls).toEqual([]);
    expect(pw.sent).toEqual([]);
    expect(w.m.isLoaded(pw)).toBe(true);
    expect(w.m.registry.projects()).toEqual(['proj-h']);
    expect(w.m.registry.projectHostOf('proj-h')).toBe(pw.owner);
    for (const id of ['conv-1', 'conv-2', 'conv-3']) expect(w.m.registry.hostOwner(id)).toBe(pw.owner);
    expect(w.m.windows().map((x) => x.owner)).toEqual([main.owner, pw.owner]);
    // Main's fresh page pulls the list as its script runs: the project is out.
    main.sent.length = 0;
    expect(w.m.binding.list()).toEqual({ popped: [], handover: [], projects: ['proj-h'] });
    // A change while it loads (the project window pops a session out) reaches it once loaded, with the project still listed.
    await w.m.binding.popOut(pw.owner, 'conv-1', { hash: '#/s/conv-1' });
    await tick();
    expect(main.sent).toEqual([]);
    main.load();
    expect(changed(main)).toEqual([{ type: 'windows.changed', popped: ['conv-1'], handover: [], projects: ['proj-h'] }]);
    expect(main.sent).toContainEqual({ type: 'notice', level: 'warn', message: 'The main window stopped and was reloaded.' });
  });
});

describe('two projects out at once', () => {
  it('both are listed, each session is held by its own project’s window, and closing one leaves the other', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    await w.m.binding.popOutProject(main.owner, 'proj-t', {});
    const harbor = w.project('proj-h');
    const tempo = w.project('proj-t');
    harbor.load();
    tempo.load();
    await tick();
    expect(w.m.binding.list()).toEqual({ popped: [], handover: [], projects: ['proj-h', 'proj-t'] });
    expect(changed(main).at(-1)).toEqual({ type: 'windows.changed', popped: [], handover: [], projects: ['proj-h', 'proj-t'] });
    expect(w.m.windows().map((x) => x.owner)).toEqual([main.owner, harbor.owner, tempo.owner]);
    for (const id of ['conv-1', 'conv-2', 'conv-3']) expect(w.m.registry.hostOwner(id)).toBe(harbor.owner);
    expect(w.m.registry.hostOwner('conv-9')).toBe(tempo.owner);
    // Raising a session raises its own project's window, never the other.
    harbor.calls.length = 0;
    tempo.calls.length = 0;
    w.m.focusHost('conv-9');
    expect(tempo.calls).toEqual(['focus']);
    expect(harbor.calls).toEqual([]);

    main.calls.length = 0;
    harbor.calls.length = 0;
    tempo.close();
    await tick();
    expect(w.m.registry.hostOwner('conv-9')).toBe(main.owner);
    expect(harbor.destroyed).toBe(false);
    expect(harbor.calls).toEqual([]);
    for (const id of ['conv-1', 'conv-2', 'conv-3']) expect(w.m.registry.hostOwner(id)).toBe(harbor.owner);
    expect(w.m.binding.list()).toEqual({ popped: [], handover: [], projects: ['proj-h'] });
    expect(changed(harbor).at(-1)).toEqual({ type: 'windows.changed', popped: [], handover: [], projects: ['proj-h'] });
    expect(w.m.windows().map((x) => x.owner)).toEqual([main.owner, harbor.owner]);
    expect(main.calls).toEqual([]);
  });
});

describe('a session of an out project popped out by the main window', () => {
  // §4 checks only the session, onboarding, the options and the carry for windows.popOut (never the caller: a session window's new
  // session pops out from a window that does not hold it), and §5.10 has a session window of an out project's session cascade from the
  // project window "when that window opened it". So the main window may open one: it is allowed, and cascades from main.
  it('opens, cascaded from main; the session is its own window’s, the project keeps the rest, and its close goes back to the project window, never to main', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    expect(await w.m.binding.popOut(main.owner, 'conv-1', { hash: '#/s/conv-1' })).toEqual({ opened: true });
    const own = w.session('conv-1');
    expect(own.bounds).toEqual({ x: MAIN_BOUNDS.x + 28, y: MAIN_BOUNDS.y + 28, width: 1100, height: 760 });
    expect(w.m.registry.hostOwner('conv-1')).toBe(own.owner);
    expect(w.m.registry.hostOwner('conv-2')).toBe(pw.owner);
    await tick();
    expect(changed(pw).at(-1)).toEqual({ type: 'windows.changed', popped: ['conv-1'], handover: [], projects: ['proj-h'] });
    expect(w.m.menuMoveBackTo(own.owner)).toBe('project');
    own.load();
    // The owner closes the main window meanwhile: the session still has a window to go back to, so none is made for it.
    main.close();
    pw.calls.length = 0;
    own.close();
    expect(w.m.registry.hostOwner('conv-1')).toBe(pw.owner);
    expect(w.m.main()).toBeNull();
    expect(w.mains()).toEqual([main]);
    expect(pw.calls).toEqual([]);
  });
});

describe('a quit called off that closed only a project window', () => {
  it('with main still open, makes no second main window and raises nothing', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    w.setPhase('asking');
    w.m.quitAsked();
    pw.close();
    expect(w.m.registry.projects()).toEqual([]);
    main.calls.length = 0;
    w.setPhase('idle');
    w.m.quitCalledOff();
    expect(w.mains()).toEqual([main]);
    expect(w.m.main()).toBe(main);
    expect(main.calls).toEqual([]);
    expect(w.m.registry.hostOwner('conv-1')).toBe(main.owner);
  });
});
