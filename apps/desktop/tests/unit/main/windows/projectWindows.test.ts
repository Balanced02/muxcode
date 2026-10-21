// Project windows (main/windows/manager.ts, ARCHITECTURE §5.10, DESIGN §6.21) against fake windows, fake services and a hand-driven
// clock: a whole project out of the main window with its sessions (but one already out in a window of its own), where a session of it is
// held, its page going (a close gives the project back, a reload keeps it and releases its stashes), Move back, a session window of
// one of its sessions coming home to it, its removal while out, the menu, and a quit called off.
import { describe, expect, it } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import type { SessionCarry } from '@shared/sessionWindows';
import type { PageGoneReason } from '../../../../src/main/pageLifecycle';
import type { QuitPhase } from '../../../../src/main/quitSequence';
import type { ProjectWindowRecord, Rect, SessionWindowRecord } from '../../../../src/main/windowState';
import type { AppWindowHooks } from '../../../../src/main/windows/appWindow';
import {
  createWindowManager, LOAD_WATCHDOG_MS, menuRoute, MISSION_CONTROL_HASH, type ManagedWindow, type WindowManager, type WindowSpec,
} from '../../../../src/main/windows/manager';

const DISPLAY: Rect = { x: 0, y: 25, width: 1728, height: 1080 };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

class FakeWin implements ManagedWindow {
  static next = 500;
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

function world(o: { projectRecords?: ProjectWindowRecord[] } = {}) {
  const made: FakeWin[] = [];
  const log: string[] = [];
  const saved = { projects: [] as ProjectWindowRecord[], sessions: [] as SessionWindowRecord[] };
  const projectRecords = new Map((o.projectRecords ?? []).map((r) => [r.projectId, r]));
  let phase: QuitPhase = 'idle';
  let clock = 1_000;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let timerId = 0;
  const state = { menuChanges: 0 };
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
        ? { x: 60, y: 80, width: 1360, height: 860 }
        : { x: spec.bounds.x ?? 100, y: spec.bounds.y ?? 100, width: spec.bounds.width, height: spec.bounds.height };
      const win = new FakeWin(spec, hooks, bounds);
      log.push(`make ${spec.kind}${spec.kind === 'session' ? ` ${spec.conversationId}` : spec.kind === 'project' ? ` ${spec.projectId}` : ''} ${spec.show}`);
      made.push(win);
      if (spec.show === 'inactive') win.showInactive();
      else win.show();
      return win;
    },
    neverActivate: false,
    menuChanged: () => void state.menuChanges++,
    quitPhase: () => phase,
    services: () => services,
    describe: (id) => (PROJECT_OF[id] ? { title: `Session ${id}`, project: NAMES[PROJECT_OF[id]!] } : undefined),
    describeProject: (id) => (NAMES[id] ? { name: NAMES[id]! } : undefined),
    projectOf: (id) => PROJECT_OF[id],
    sessionsOf: (projectId) => Object.keys(PROJECT_OF).filter((id) => PROJECT_OF[id] === projectId),
    cursor: () => ({ x: 900, y: 500 }),
    workAreas: () => [DISPLAY],
    records: {
      session: () => undefined,
      lastSize: () => undefined,
      saveSession: (r) => void saved.sessions.push(r),
      saveMain: () => {},
      project: (id) => projectRecords.get(id),
      lastProjectSize: () => undefined,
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
  const project = (id: string) => made.find((w) => w.spec.kind === 'project' && w.spec.projectId === id && !w.destroyed)!;
  const session = (id: string) => made.find((w) => w.spec.kind === 'session' && w.spec.conversationId === id && !w.destroyed)!;
  return { m, made, log, saved, advance, main, project, session, state, setPhase: (p: QuitPhase) => (phase = p) };
}

const carry = (draft: string, hash?: string): SessionCarry => ({ v: 1, draft, attachments: [], ...(hash ? { hash } : {}) });
const changed = (w: FakeWin) => w.sent.filter((e) => e.type === 'windows.changed');
const navigated = (w: FakeWin) => w.sent.filter((e) => e.type === 'window.navigate').at(-1);

describe('a project out in a window of its own', () => {
  it('holds its sessions’ carries, makes the window, names it their host, parks their terminals, saves its frame, then tells every window', async () => {
    const w = world();
    const main = w.main();
    w.log.length = 0;
    const r = await w.m.binding.popOutProject(main.owner, 'proj-h', {
      hash: '#/s/conv-2/git', carries: { 'conv-2': carry('half a thought'), 'conv-9': carry('not Harbor’s') },
    });
    expect(r).toEqual({ opened: true });
    const win = w.project('proj-h');
    expect(w.log).toEqual([
      'make project proj-h active', 'registry changed',
      `park conv-1 (host: ${win.owner})`, `park conv-2 (host: ${win.owner})`, `park conv-3 (host: ${win.owner})`, 'record proj-h',
    ]);
    expect(win.spec).toMatchObject({ kind: 'project', projectId: 'proj-h', hash: '#/s/conv-2/git', title: 'Harbor', show: 'active' });
    // Cascaded 28 right and down from the main window, at a project window's first size.
    expect(win.bounds).toEqual({ x: 88, y: 108, width: 1280, height: 820 });
    expect(w.m.registry.hostOwner('conv-1')).toBe(win.owner);
    expect(w.m.registry.hostOwner('conv-9')).toBe(main.owner);
    // Only its own session's carry was held; another project's never.
    expect(w.m.binding.list()).toEqual({ popped: [], handover: ['conv-2'], projects: ['proj-h'] });
    await tick();
    expect(changed(main)).toEqual([{ type: 'windows.changed', popped: [], handover: ['conv-2'], projects: ['proj-h'] }]);
    expect(w.m.binding.takeCarry('conv-2')).toEqual(carry('half a thought'));
    expect(w.m.binding.takeCarry('conv-9')).toBeNull();
  });

  it('leaves a session already out in a window of its own where it is: not parked, not carried, still its own window’s', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-3', { hash: '#/s/conv-3' });
    const own = w.session('conv-3');
    w.log.length = 0;
    await w.m.binding.popOutProject(main.owner, 'proj-h', { carries: { 'conv-3': carry('mine') } });
    const win = w.project('proj-h');
    expect(w.log.filter((l) => l.startsWith('park'))).toEqual([`park conv-1 (host: ${win.owner})`, `park conv-2 (host: ${win.owner})`]);
    expect(w.m.registry.hostOwner('conv-3')).toBe(own.owner);
    expect(w.m.binding.takeCarry('conv-3')).toBeNull();
    // A route of a session out on its own is not the project window's to show: it opens on the project's page.
    expect(win.spec).toMatchObject({ hash: '#/w/proj-h' });
  });

  it('opens on the project’s page for anything that is not a route of its own sessions', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', { hash: '#/s/conv-9' });
    expect(w.project('proj-h').spec).toMatchObject({ hash: '#/w/proj-h' });
  });

  it('opens where its window last was', async () => {
    const w = world({ projectRecords: [{ projectId: 'proj-h', bounds: { x: 300, y: 200, width: 1000, height: 700 }, at: 5 }] });
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    expect(w.project('proj-h').bounds).toEqual({ x: 300, y: 200, width: 1000, height: 700 });
  });

  it('a project already out is raised, never opened twice, and shown the route asked for', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const win = w.project('proj-h');
    win.load();
    win.calls.length = 0;
    expect(await w.m.binding.popOutProject(main.owner, 'proj-h', { hash: '#/s/conv-1/files' })).toEqual({ opened: false, focused: true });
    expect(w.made.filter((x) => x.spec.kind === 'project')).toHaveLength(1);
    expect(win.calls).toEqual(['focus']);
    expect(win.sent.at(-1)).toEqual({ type: 'window.navigate', hash: '#/s/conv-1/files' });
  });

  it('is refused while a quit is under way', async () => {
    const w = world();
    const main = w.main();
    w.setPhase('asking');
    await expect(w.m.binding.popOutProject(main.owner, 'proj-h', {})).rejects.toThrow('MuxCode is quitting');
  });
});

describe('a project window’s page going', () => {
  it('a close gives the project back: terminals parked before the registry lets go, its stashes wait for main, main not raised', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const win = w.project('proj-h');
    win.load();
    w.m.binding.stash('conv-1', carry('typing'));
    // A stash is the window's own while it holds the session: it waits for nobody.
    expect(w.m.binding.list().handover).toEqual([]);
    main.calls.length = 0;
    w.log.length = 0;
    win.close();
    expect(w.log).toEqual(['record proj-h', `release ${win.owner} park (registry: project)`, 'registry changed']);
    expect(w.m.registry.hostOwner('conv-1')).toBe(main.owner);
    expect(w.m.binding.list()).toEqual({ popped: [], handover: ['conv-1'], projects: [] });
    await tick();
    expect(changed(main).at(-1)).toEqual({ type: 'windows.changed', popped: [], handover: ['conv-1'], projects: [] });
    expect(main.calls).toEqual([]);
  });

  it('a reload keeps the window and its project: its terminals are parked and its stashes released for its fresh page', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const win = w.project('proj-h');
    win.load();
    w.m.binding.stash('conv-2', carry('mid-reload'));
    w.log.length = 0;
    win.page('navigate');
    expect(w.log).toEqual([`release ${win.owner} park (registry: project)`]);
    expect(w.m.registry.hostOwner('conv-2')).toBe(win.owner);
    expect(w.m.binding.list()).toEqual({ popped: [], handover: ['conv-2'], projects: ['proj-h'] });
    await tick();
    win.load();
    expect(changed(win).at(-1)).toEqual({ type: 'windows.changed', popped: [], handover: ['conv-2'], projects: ['proj-h'] });
  });

  it('a crash gives the project back with a warning in main; a window that never loads is given up with an error', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const win = w.project('proj-h');
    win.load();
    win.page('crash');
    expect(win.destroyed).toBe(true);
    expect(w.m.registry.projects()).toEqual([]);
    expect(main.sent).toContainEqual({ type: 'notice', level: 'warn', message: 'The window for “Harbor” stopped. Its sessions are back in the main window.' });

    await w.m.binding.popOutProject(main.owner, 'proj-t', {});
    w.advance(LOAD_WATCHDOG_MS);
    expect(w.m.registry.projects()).toEqual([]);
    expect(main.sent).toContainEqual({ type: 'notice', level: 'error', message: 'Couldn’t open “Tempo” in its own window.' });
    expect(main.calls).not.toContain('focus');
  });

  it('a close with no main window makes one here, at the project’s page', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const win = w.project('proj-h');
    win.load();
    main.close();
    expect(w.m.main()).toBeNull();
    win.close();
    const fresh = w.m.main() as FakeWin;
    expect(fresh).not.toBeNull();
    expect(fresh.spec).toMatchObject({ kind: 'main', show: 'active' });
    fresh.load();
    expect(fresh.sent).toContainEqual({ type: 'window.navigate', hash: '#/w/proj-h' });
  });
});

describe('Move back', () => {
  it('dockProject with show closes the window the guarded way, then brings main forward at the route it was given', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const win = w.project('proj-h');
    win.load();
    main.calls.length = 0;
    expect(await w.m.binding.dockProject('proj-h', { show: true, hash: '#/s/conv-1/git' })).toEqual({});
    expect(win.destroyed).toBe(true);
    expect(main.calls).toContain('focus');
    expect(navigated(main)).toEqual({ type: 'window.navigate', hash: '#/s/conv-1/git' });
  });

  it('Window › Move Back to Main Window lands main on the session that window showed (its carry’s route), else the project’s page', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    let win = w.project('proj-h');
    win.load();
    w.m.binding.stash('conv-1', carry('', '#/s/conv-1/terminal'));
    w.m.binding.stash('conv-2', carry('a draft, not on screen'));
    w.m.moveBack(win.owner);
    await tick();
    expect(navigated(main)).toEqual({ type: 'window.navigate', hash: '#/s/conv-1/terminal' });

    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    win = w.project('proj-h');
    win.load();
    w.m.moveBack(win.owner);
    await tick();
    expect(navigated(main)).toEqual({ type: 'window.navigate', hash: '#/w/proj-h' });
  });

  it('a window that asks about unsaved edits answers refused; Cancel calls the move off, Save All finishes it with main forward', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const win = w.project('proj-h');
    win.load();
    win.refuse = true;
    expect(await w.m.binding.dockProject('proj-h', { show: false })).toEqual({ refused: true });
    // Cancel: a later close is a plain one, quiet.
    w.m.binding.keepOpen(win.owner);
    win.refuse = false;
    main.calls.length = 0;
    win.close();
    expect(main.calls).toEqual([]);

    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const again = w.project('proj-h');
    again.load();
    again.refuse = true;
    expect(await w.m.binding.dockProject('proj-h', { show: false })).toEqual({ refused: true });
    // Save All: the page closes the window itself; the Move back here it kept waiting finishes, main forward at the project.
    again.refuse = false;
    again.close();
    expect(main.calls).toContain('focus');
    expect(main.sent.at(-1)).toEqual({ type: 'window.navigate', hash: '#/w/proj-h' });
  });
});

describe('the sessions of a project that is out', () => {
  it('a session window of one of them closes back into the project’s window, quietly; main is never made or raised for it', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    await w.m.binding.popOut(pw.owner, 'conv-1', { hash: '#/s/conv-1' });
    const own = w.session('conv-1');
    // Cascaded from the project window that asked, not from main.
    expect(own.bounds).toEqual({ x: pw.bounds.x + 28, y: pw.bounds.y + 28, width: 1100, height: 760 });
    expect(w.m.menuMoveBackTo(own.owner)).toBe('project');
    own.load();
    main.calls.length = 0;
    pw.calls.length = 0;
    own.close();
    expect(w.m.registry.hostOwner('conv-1')).toBe(pw.owner);
    expect(main.calls).toEqual([]);
    expect(pw.calls).toEqual([]);
  });

  it('a session window of one of them that crashes says so in the project’s window', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    await w.m.binding.popOut(pw.owner, 'conv-2', { hash: '#/s/conv-2' });
    const own = w.session('conv-2');
    own.load();
    own.page('crash');
    expect(pw.sent).toContainEqual({ type: 'notice', level: 'warn', message: 'The window for “Session conv-2” stopped. The session is back in Harbor’s window.' });
    expect(main.sent.some((e) => e.type === 'notice')).toBe(false);
  });

  it('focusHost raises the project window at the session (session.open for its chat, window.navigate for a tab)', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    pw.calls.length = 0;
    main.calls.length = 0;
    expect(w.m.focusHost('conv-2')).toBe(true);
    expect(pw.calls).toEqual(['focus']);
    expect(pw.sent.at(-1)).toEqual({ type: 'session.open', conversationId: 'conv-2' });
    expect(w.m.focusHost('conv-2', '#/s/conv-2/git')).toBe(true);
    expect(pw.sent.at(-1)).toEqual({ type: 'window.navigate', hash: '#/s/conv-2/git' });
    expect(main.calls).toEqual([]);
    // A notification for one of them: the same window.
    w.m.openTarget({ kind: 'session', conversationId: 'conv-1' });
    expect(pw.sent.at(-1)).toEqual({ type: 'session.open', conversationId: 'conv-1' });
  });

  it('focusProject raises the window at a route of its own; a project that is not out opens at its page in main', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    expect(await w.m.binding.focusProject('proj-h', { hash: '#/s/conv-9' })).toBe(true);
    expect(pw.sent.at(-1)).toEqual({ type: 'window.navigate', hash: '#/w/proj-h' });
    expect(await w.m.binding.focusProject('proj-t', {})).toBe(true);
    expect(main.sent.at(-1)).toEqual({ type: 'window.navigate', hash: '#/w/proj-t' });
  });
});

describe('a project removed while out', () => {
  it('its window closes and nothing comes back: its stashes are dropped, main is left alone', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    w.m.binding.stash('conv-1', carry('gone with it'));
    main.calls.length = 0;
    w.m.binding.closeForProject('proj-h');
    expect(pw.destroyed).toBe(true);
    expect(w.m.binding.list()).toEqual({ popped: [], handover: [], projects: [] });
    expect(main.calls).toEqual([]);
  });

  it('a window that keeps itself open for its unsaved edits stays, its menu greys Move back, and dockProject leaves it', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    pw.refuse = true;
    const before = w.state.menuChanges;
    w.m.binding.closeForProject('proj-h');
    expect(pw.destroyed).toBe(false);
    expect(w.state.menuChanges).toBe(before + 1);
    expect(w.m.menuSessionGone(pw.owner)).toBe(true);
    pw.calls.length = 0;
    expect(await w.m.binding.dockProject('proj-h', { show: true })).toEqual({});
    w.m.moveBack(pw.owner);
    expect(pw.calls).toEqual([]);
  });
});

describe('the menu in a project window', () => {
  it('runs everything there but the app’s own pages, which go to main', () => {
    expect(menuRoute('settings', 'project')).toBe('main');
    expect(menuRoute('missionControl', 'project')).toBe('main');
    expect(menuRoute('newProject', 'project')).toBe('main');
    expect(menuRoute('toggleSidebar', 'project')).toBe('focused');
    expect(menuRoute('toggleSessionWindow', 'project')).toBe('focused');
    expect(menuRoute('newSession', 'project')).toBe('focused');
  });

  it('Mission Control from a project window opens it in main, never toggles it; the kind is project', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    expect(w.m.menuKind(pw.owner)).toBe('project');
    expect(w.m.menuMoveBackTo(pw.owner)).toBe('main');
    w.m.runMenuAction('missionControl', pw.owner);
    expect(main.sent.at(-1)).toEqual({ type: 'window.navigate', hash: MISSION_CONTROL_HASH });
    w.m.runMenuAction('toggleSidebar', pw.owner);
    expect(pw.sent.at(-1)).toEqual({ type: 'menu', action: 'toggleSidebar' });
  });

  it('lists project windows after main and before session windows, and a second launch raises the one used last', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOut(main.owner, 'conv-9', { hash: '#/s/conv-9' });
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    expect(w.m.windows().map((x) => x.owner)).toEqual([main.owner, pw.owner, w.session('conv-9').owner]);
    pw.hooks.focused();
    pw.calls.length = 0;
    w.m.secondInstance();
    expect(pw.calls).toContain('focus');
  });
});

describe('a quit and a project window', () => {
  it('a project window the quit closed, called off with main closed by the owner meanwhile, opens main again without the focus', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    w.setPhase('asking');
    w.m.quitAsked();
    pw.close();
    expect(w.m.registry.projects()).toEqual([]);
    main.close();
    w.setPhase('idle');
    w.m.quitCalledOff();
    const fresh = w.m.main() as FakeWin;
    expect(fresh).not.toBeNull();
    expect(fresh.spec).toMatchObject({ kind: 'main', show: 'inactive' });
  });

  it('a project window that refuses a quit asked elsewhere has main say so, naming the project', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const pw = w.project('proj-h');
    pw.load();
    pw.refuse = true;
    w.setPhase('asking');
    w.m.quitAsked();
    pw.close();
    expect(main.sent.at(-1)).toEqual({ type: 'window.quitRefused', projectId: 'proj-h' });
  });

  it('saves every project window’s frame before a quit asks', async () => {
    const w = world();
    const main = w.main();
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    const before = w.saved.projects.length;
    w.m.saveFrames();
    expect(w.saved.projects.length).toBe(before + 1);
  });
});

describe('the review’s fixes (§9.74)', () => {
  it('a stash main has no room for is refused to its window, never another window’s stash dropped', async () => {
    const w = world();
    const main = w.main();
    // 64 session windows, each holding its session and its stash: main's store is full of carries windows still hold.
    for (let i = 0; i < 64; i++) {
      await w.m.binding.popOut(main.owner, `conv-x${i}`, { hash: `#/s/conv-x${i}` });
      w.m.binding.stash(`conv-x${i}`, carry(`draft ${i}`));
    }
    await w.m.binding.popOut(main.owner, 'conv-x64', { hash: '#/s/conv-x64' });
    expect(() => w.m.binding.stash('conv-x64', carry('one too many'))).toThrow('Too many carries are waiting between windows');
    // Not one of theirs was dropped for it.
    for (let i = 0; i < 64; i++) expect(w.m.binding.takeCarry(`conv-x${i}`)).toEqual(carry(`draft ${i}`));
    // With room again, the refused window's next stash is held.
    w.m.binding.stash('conv-x64', carry('one too many'));
    expect(w.m.binding.takeCarry('conv-x64')).toEqual(carry('one too many'));
  });

  it('a pop-out main has no room for does not open: a session’s, or a project’s (none of its carries held)', async () => {
    const w = world();
    const main = w.main();
    for (let i = 0; i < 64; i++) {
      await w.m.binding.popOut(main.owner, `conv-x${i}`, { hash: `#/s/conv-x${i}` });
      w.m.binding.stash(`conv-x${i}`, carry(`draft ${i}`));
    }
    const made = w.made.length;
    await expect(w.m.binding.popOut(main.owner, 'conv-9', { hash: '#/s/conv-9', carry: carry('mine') })).rejects.toThrow('Too many carries');
    await expect(w.m.binding.popOutProject(main.owner, 'proj-h', { carries: { 'conv-1': carry('one'), 'conv-2': carry('two') } }))
      .rejects.toThrow('Too many carries');
    expect(w.made.length).toBe(made);
    expect(w.m.registry.popped()).not.toContain('conv-9');
    expect(w.m.registry.projects()).toEqual([]);
    expect(w.m.binding.list().handover).toEqual([]);
    // Without a carry it still opens: there is nothing to lose.
    expect(await w.m.binding.popOut(main.owner, 'conv-9', { hash: '#/s/conv-9' })).toEqual({ opened: true });
  });

  it('the menu is rebuilt when a project window opens and when it goes (a session window of it moves back elsewhere)', async () => {
    const w = world();
    const main = w.main();
    const before = w.state.menuChanges;
    await w.m.binding.popOutProject(main.owner, 'proj-h', {});
    expect(w.state.menuChanges).toBe(before + 1);
    const pw = w.project('proj-h');
    pw.load();
    pw.close();
    expect(w.state.menuChanges).toBe(before + 2);
  });
});
