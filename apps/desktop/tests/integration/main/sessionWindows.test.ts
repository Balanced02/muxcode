// Session windows end to end in node (ARCHITECTURE §5.10): the real window manager (windows/manager.ts) wired to the real service graph
// the way index.ts wires them — the manager is ElectronBindings.windows, the services are the manager's — with fake windows standing in
// for the BrowserWindows. The shell and the fake Claude TUI run on a child-process pty (never node-pty), with the fake CLI and a temp
// HOME. What this pins: a session's terminals follow it out and back through a close, a crash, and a close while the main window was
// closed, with the one-live-writer lock never moving; a quit called off after it closed a session window and the main window puts both
// back; and an archived session's window gives nothing back.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MuxEvent, MuxHandlers } from '@shared/ipc';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import type { PageGoneReason } from '../../../src/main/pageLifecycle';
import type { QuitPhase } from '../../../src/main/quitSequence';
import { createServices, type ElectronBindings, type Services } from '../../../src/main/services';
import type { Rect } from '../../../src/main/windowState';
import type { AppWindowHooks } from '../../../src/main/windows/appWindow';
import { createWindowManager, type ManagedWindow, type WindowManager, type WindowSpec } from '../../../src/main/windows/manager';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import { FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, makeUsage, writeDefaultProfile, type TempHome } from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';
import { childPtyFactory, type ChildPtyFactory } from '../../unit/main/terminal/childPty';

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const savedMuxHome = process.env.MUXCODE_HOME;

let nextOwner = 500;
class FakeWin implements ManagedWindow {
  readonly owner = String(nextOwner++);
  destroyed = false;
  readonly sent: MuxEvent[] = [];
  readonly calls: string[] = [];
  constructor(readonly spec: WindowSpec, readonly hooks: AppWindowHooks) {}
  isDestroyed() { return this.destroyed; }
  isVisible() { return !this.destroyed; }
  isMinimized() { return false; }
  isFocused() { return false; }
  isMaximized() { return false; }
  isFullScreen() { return false; }
  show() { this.calls.push('show'); }
  showInactive() { this.calls.push('showInactive'); }
  focus() { this.calls.push('focus'); }
  restore() {}
  getBounds(): Rect { return { x: 40, y: 60, width: 1100, height: 760 }; }
  getNormalBounds(): Rect { return this.getBounds(); }
  setDocumentEdited() {}
  reload() { this.calls.push('reload'); }
  setFocusable() {}
  send(e: MuxEvent) { this.sent.push(e); }
  close() {
    this.hooks.closing();
    this.gone();
  }
  destroy() { this.gone(); }
  page(reason: PageGoneReason) { this.hooks.pageGone(reason); }
  private gone() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.hooks.pageGone('destroyed');
    this.hooks.destroyed();
    this.hooks.closed();
  }
}

let h: TempHome;
let outside: string;
let gitFx: GitFixture;
let repo: string;
let pty: ChildPtyFactory;
let s: Services | undefined;
let m: WindowManager;
let made: FakeWin[];
let events: MuxEvent[];
let phase: QuitPhase;

async function start(): Promise<void> {
  made = [];
  phase = 'idle';
  m = createWindowManager({
    createWindow: (spec, hooks) => {
      const win = new FakeWin(spec, hooks);
      made.push(win);
      return win;
    },
    neverActivate: true,
    quitPhase: () => phase,
    services: () => s,
    describe: (id) => {
      const c = s?.store.getConversation(id);
      return c ? { title: c.title } : undefined;
    },
    cursor: () => ({ x: 0, y: 0 }),
    workAreas: () => [{ x: 0, y: 25, width: 1728, height: 1080 }],
    records: { session: () => undefined, lastSize: () => undefined, saveSession: () => {}, saveMain: () => {} },
  });
  const userData = path.join(outside, 'userData');
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  const electron: ElectronBindings = {
    appVersion: '0.1.0-test', platform: 'darwin',
    openExternal: async () => {}, pickDirectory: async () => repo, revealPath: () => {}, copyText: () => {},
    trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
    windows: m.binding,
  };
  s = await createServices({
    home: h.home, userData, user: 'alex', electron, keychain,
    baseEnv: { ...fakeClaudeEnv(h.home), SHELL: '/bin/sh', GIT_CONFIG_GLOBAL: gitFx.gitconfig, GIT_CONFIG_NOSYSTEM: '1' },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, storeDebounceMs: 5, ptySpawn: pty.spawn,
  });
  events = [];
  s.onEvent((e) => events.push(e));
}

/** The main window's handlers, onboarded, with one session. */
async function session(api: MuxHandlers): Promise<string> {
  const scan = await api.setup.scan();
  const def = scan.candidates.find((c) => c.configDir === null)!;
  const [personal] = await api.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }]);
  await api.setup.completeOnboarding();
  const project = await api.projects.add(repo);
  return (await api.conversations.create(project.id, { accountId: personal!.id })).id;
}

async function waitFor<T>(fn: () => T | undefined | null | false, what: string, timeoutMs = 10_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const output = (terminalId: string) =>
  events.filter((e): e is Extract<MuxEvent, { type: 'terminal.data' }> => e.type === 'terminal.data' && e.terminalId === terminalId).map((e) => e.data).join('');

/** The session's own window, made by the manager for the last pop-out, loaded. */
function sessionWindow(): FakeWin {
  const win = made.filter((w) => w.spec.kind === 'session' && !w.destroyed).at(-1)!;
  win.hooks.loaded();
  return win;
}

/** The main window the manager holds now, loaded (a new one after the old closed). */
function mainWindow(): FakeWin {
  const win = m.main() as FakeWin;
  win.hooks.loaded();
  return win;
}

beforeEach(() => {
  h = makeTempHome({ prefix: 'muxcode-sessionwin-' });
  outside = makeTempDir('muxcode-sessionwin-out-');
  process.env.MUXCODE_HOME = h.home;
  writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 12, sevenDay: 40 }) });
  gitFx = makeGitFixture('muxcode-sessionwin-git-');
  repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n' });
  pty = childPtyFactory();
});

afterEach(async () => {
  await s?.dispose();
  s = undefined;
  await pty?.killAll();
  gitFx?.cleanup();
  h?.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
});

describe('a session in a window of its own, through the real service graph', () => {
  it('its shell and its Claude TUI go out and come back through a close, a crash and a close while main was closed; the lock never moves', async () => {
    await start();
    m.createMain();
    let main = mainWindow();
    let mainApi = s!.handlersFor(main.owner);
    const id = await session(mainApi);
    const shell = (await mainApi.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    const tui = (await mainApi.terminal.open(id, { cols: 80, rows: 24, kind: 'claude' })).terminalId;
    const sid = s!.terminals.info(tui)!.sessionId!;
    const locked = () => expect(s!.sessions.lock.holder(sid)).toBe(`terminal:${tui}`);
    expect(pty.calls).toHaveLength(2);
    locked();

    const takeOver = async (api: MuxHandlers, how: string) => {
      expect((await api.terminal.adopt(id)).map((a) => a.terminalId).sort(), how).toEqual([shell, tui].sort());
      locked();
    };
    const answers = async (api: MuxHandlers, word: string) => {
      await api.terminal.write(shell, `echo ${word}\n`);
      await waitFor(() => output(shell).includes(word), word);
    };

    for (const how of ['a close', 'a crash']) {
      expect(await mainApi.windows.popOut(id), how).toEqual({ opened: true });
      locked();
      const win = sessionWindow();
      const winApi = s!.handlersFor(win.owner);
      await expect(mainApi.terminal.open(id, { cols: 80, rows: 24 })).rejects.toThrow('This session is in another window');
      await takeOver(winApi, how);
      await answers(winApi, `out-${how === 'a close' ? 'closed' : 'crashed'}`);
      if (how === 'a close') win.close();
      else win.page('crash');
      expect(win.destroyed).toBe(true);
      locked();
      await takeOver(mainApi, how);
      await answers(mainApi, `back-${how === 'a close' ? 'closed' : 'crashed'}`);
    }
    expect(main.sent).toContainEqual(expect.objectContaining({ type: 'notice', level: 'warn' }));

    // Out once more; then the main window is closed, and the session window after it: a main window is made here, showing the session,
    // and it takes both terminals over.
    await mainApi.windows.popOut(id);
    const last = sessionWindow();
    await takeOver(s!.handlersFor(last.owner), 'before main closed');
    main.close();
    expect(m.main()).toBeNull();
    locked();
    last.close();
    main = mainWindow();
    expect(main.sent).toContainEqual({ type: 'session.open', conversationId: id });
    mainApi = s!.handlersFor(main.owner);
    await takeOver(mainApi, 'the new main window');
    await answers(mainApi, 'same-shell');
    // Nothing was ever started again: the same shell and the same TUI throughout.
    expect(pty.calls).toHaveLength(2);
    await mainApi.terminal.close(tui);
    expect(s!.sessions.lock.holder(sid)).toBeUndefined();
  });

  it('a quit called off after it closed a session window and main: main opens again inactive and takes the same shell and TUI', async () => {
    await start();
    m.createMain();
    const main = mainWindow();
    const mainApi = s!.handlersFor(main.owner);
    const id = await session(mainApi);
    const shell = (await mainApi.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    const tui = (await mainApi.terminal.open(id, { cols: 80, rows: 24, kind: 'claude' })).terminalId;
    const sid = s!.terminals.info(tui)!.sessionId!;
    const locked = () => expect(s!.sessions.lock.holder(sid)).toBe(`terminal:${tui}`);
    await mainApi.windows.popOut(id);
    const win = sessionWindow();
    expect((await s!.handlersFor(win.owner).terminal.adopt(id)).length).toBe(2);
    // A second session out, whose page will say no (unsaved edits).
    const c = s!.store.getConversation(id)!;
    const other = (await mainApi.conversations.create(c.projectId, { accountId: c.initialAccountId! })).id;
    await mainApi.windows.popOut(other);
    const dirty = sessionWindow();

    m.quitAsked();
    phase = 'asking';
    win.close();
    main.close();
    expect(m.main()).toBeNull();                 // nothing is made while the quit asks
    expect(s!.terminals.info(shell)).toBeDefined();
    locked();                                     // parked, still holding the session
    dirty.hooks.closing();
    dirty.hooks.refused();
    phase = 'idle';
    m.quitCalledOff();

    const again = mainWindow();
    expect(again).not.toBe(main);
    expect(again.spec).toEqual({ kind: 'main', show: 'inactive' });
    expect(again.calls).not.toContain('focus');
    expect(again.sent).toContainEqual({ type: 'session.open', conversationId: id });
    expect(m.registry.popped()).toEqual([other]);
    const api = s!.handlersFor(again.owner);
    expect((await api.terminal.adopt(id)).map((a) => a.terminalId).sort()).toEqual([shell, tui].sort());
    locked();
    await api.terminal.write(shell, 'echo after-called-off\n');
    await waitFor(() => output(shell).includes('after-called-off'), 'the same shell');
    expect(pty.calls).toHaveLength(2);
  });

  it("a quit a session window calls off after main agreed: main's own shell and TUI, and those it had just taken back, wait for the main window made again", async () => {
    await start();
    m.createMain();
    const main = mainWindow();
    const mainApi = s!.handlersFor(main.owner);
    const id = await session(mainApi);
    const project = s!.store.getConversation(id)!;
    // Session Y stays in main: a dev-server shell and a Claude TUI in the middle of its turn.
    const shell = (await mainApi.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    const tui = (await mainApi.terminal.open(id, { cols: 80, rows: 24, kind: 'claude' })).terminalId;
    const sid = s!.terminals.info(tui)!.sessionId!;
    const locked = () => expect(s!.sessions.lock.holder(sid)).toBe(`terminal:${tui}`);
    // Session Z is out in a clean window with a shell of its own; session D is out in a window with unsaved edits.
    const z = (await mainApi.conversations.create(project.projectId, { accountId: project.initialAccountId! })).id;
    const zShell = (await mainApi.terminal.open(z, { cols: 80, rows: 24 })).terminalId;
    await mainApi.windows.popOut(z);
    const clean = sessionWindow();
    expect((await s!.handlersFor(clean.owner).terminal.adopt(z)).map((a) => a.terminalId)).toEqual([zShell]);
    const d = (await mainApi.conversations.create(project.projectId, { accountId: project.initialAccountId! })).id;
    await mainApi.windows.popOut(d);
    const dirty = sessionWindow();

    m.quitAsked();
    phase = 'asking';
    clean.close();                                   // agrees first: Z is back in main, whose page takes its shell over
    expect((await mainApi.terminal.adopt(z)).map((a) => a.terminalId)).toEqual([zShell]);
    main.close();                                    // main agrees: nothing stops, the quit may still be called off
    expect(m.main()).toBeNull();
    for (const t of [shell, tui, zShell]) expect(s!.terminals.info(t), t).toBeDefined();
    locked();
    dirty.hooks.closing();                           // unsaved edits: Cancel
    dirty.hooks.refused();
    phase = 'idle';
    m.quitCalledOff();

    const again = mainWindow();
    expect(again).not.toBe(main);
    expect(again.spec).toEqual({ kind: 'main', show: 'inactive' });
    const api = s!.handlersFor(again.owner);
    expect((await api.terminal.adopt(id)).map((a) => a.terminalId).sort()).toEqual([shell, tui].sort());
    expect((await api.terminal.adopt(z)).map((a) => a.terminalId)).toEqual([zShell]);
    locked();
    await api.terminal.write(shell, 'echo still-here\n');
    await waitFor(() => output(shell).includes('still-here'), 'the same shell');
    await api.terminal.write(zShell, 'echo z-still-here\n');
    await waitFor(() => output(zShell).includes('z-still-here'), "Z's same shell");
    expect(pty.calls).toHaveLength(3);               // nothing was started again
  });

  it('a quit that goes on after main agreed kills what main parked, with the rest', async () => {
    await start();
    m.createMain();
    const main = mainWindow();
    const mainApi = s!.handlersFor(main.owner);
    const id = await session(mainApi);
    const shell = (await mainApi.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    m.quitAsked();
    phase = 'asking';
    main.close();
    expect(s!.terminals.info(shell)).toBeDefined();
    expect(s!.handover()).toEqual([id]);            // parked, not closed
    phase = 'stopping';
    await s!.dispose();
    expect(s!.terminals.info(shell)).toBeUndefined();
    s = undefined;
  });

  it('an archived session: its terminals close, its window closes, and the main window is left where it is', async () => {
    await start();
    m.createMain();
    const main = mainWindow();
    const mainApi = s!.handlersFor(main.owner);
    const id = await session(mainApi);
    const shell = (await mainApi.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    await mainApi.windows.popOut(id);
    const win = sessionWindow();
    await s!.handlersFor(win.owner).terminal.adopt(id);
    main.sent.length = 0;
    main.calls.length = 0;
    await mainApi.conversations.archive(id);
    expect(win.destroyed).toBe(true);
    expect(s!.terminals.info(shell)).toBeUndefined();
    expect(m.registry.popped()).toEqual([]);
    expect(main.sent.filter((e) => e.type === 'session.open' || e.type === 'notice')).toEqual([]);
    expect(main.calls).toEqual([]);
    expect(await mainApi.terminal.adopt(id)).toEqual([]);
  });
});
