// The session windows' handlers through the real service graph (ARCHITECTURE §4 `windows`, `terminal.adopt`; §5.10). The handlers check
// what needs no Electron — the session, onboarding, the arguments, the carry's guard, which window may take what — and hand the rest to
// ElectronBindings.windows. Without a binding (a headless graph) the acts refuse and the reads answer that nothing is out.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MuxHandlers } from '@shared/ipc';
import type { SessionCarry } from '@shared/sessionWindows';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { createServices, type ElectronBindings, type Services, type WindowsBinding } from '../../../src/main/services';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import { FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, makeUsage, writeDefaultProfile, type TempHome } from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const savedMuxHome = process.env.MUXCODE_HOME;

/** A binding that records every call and says which window holds a session (`hosts`, else the main window, `window-main`). */
function recordingWindows() {
  const calls: { method: string; args: unknown[] }[] = [];
  const hosts = new Map<string, string>();
  const carries = new Map<string, SessionCarry>();
  const projectsOut = new Set<string>();
  const answers: { dock: { refused?: true } } = { dock: {} };
  const record = (method: string, ...args: unknown[]) => void calls.push({ method, args });
  const binding: WindowsBinding = {
    popOut: async (...a) => (record('popOut', ...a), { opened: true }),
    dock: async (...a) => (record('dock', ...a), answers.dock),
    focus: async (...a) => (record('focus', ...a), true),
    showMain: async (...a) => record('showMain', ...a),
    list: () => ({ popped: [...hosts.keys()], handover: [...carries.keys()], projects: [...projectsOut] }),
    stash: (id, carry) => (record('stash', id, carry), void carries.set(id, carry)),
    takeCarry: (id) => {
      const c = carries.get(id) ?? null;
      carries.delete(id);
      return c;
    },
    setEdited: (...a) => record('setEdited', ...a),
    setInterruptible: (...a) => record('setInterruptible', ...a),
    keepOpen: (...a) => record('keepOpen', ...a),
    hostOwner: (id) => hosts.get(id) ?? 'window-main',
    closeFor: (...a) => record('closeFor', ...a),
    restored: (...a) => record('restored', ...a),
    popOutProject: async (...a) => (record('popOutProject', ...a), { opened: true }),
    dockProject: async (...a) => (record('dockProject', ...a), answers.dock),
    focusProject: async (...a) => (record('focusProject', ...a), true),
    closeForProject: (...a) => record('closeForProject', ...a),
  };
  return { binding, calls, hosts, carries, answers, projectsOut };
}

let h: TempHome;
let outside: string;
let gitFx: GitFixture;
let repo: string;
let s: Services;
let windows: ReturnType<typeof recordingWindows> | undefined;

function electron(): ElectronBindings {
  return {
    appVersion: '0.1.0-test', platform: 'darwin',
    openExternal: async () => {}, pickDirectory: async () => repo, revealPath: () => {}, copyText: () => {},
    trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
    ...(windows ? { windows: windows.binding } : {}),
  };
}

async function start(withWindows: boolean): Promise<void> {
  windows = withWindows ? recordingWindows() : undefined;
  const userData = path.join(outside, 'userData');
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  s = await createServices({
    home: h.home, userData, user: 'alex', electron: electron(), keychain,
    baseEnv: { ...fakeClaudeEnv(h.home), SHELL: '/bin/sh', GIT_CONFIG_GLOBAL: gitFx.gitconfig, GIT_CONFIG_NOSYSTEM: '1' },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, storeDebounceMs: 5,
  });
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

const carry = (draft = 'Look at the token refresh'): SessionCarry => ({
  v: 1, draft, attachments: [{ path: 'src/auth/session.ts', kind: 'file' }], commitMessage: 'Wait for the form',
  terminal: { tabs: [{ ref: { terminalId: 'term-1' }, label: 'zsh' }], active: 0, dockOpen: true },
});

beforeEach(() => {
  h = makeTempHome({ prefix: 'muxcode-windows-' });
  outside = makeTempDir('muxcode-windows-out-');
  process.env.MUXCODE_HOME = h.home;
  writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 12, sevenDay: 40 }) });
  gitFx = makeGitFixture('muxcode-windows-git-');
  repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n' });
});

afterEach(async () => {
  await s?.dispose();
  gitFx?.cleanup();
  h?.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
});

describe('without a windows binding (a headless graph)', () => {
  it('refuses every act, and says nothing is out and nothing waits', async () => {
    await start(false);
    const api = s.handlersFor('window-main');
    const id = await session(api);
    await expect(api.windows.popOut(id)).rejects.toThrow('Not available');
    await expect(api.windows.dock(id)).rejects.toThrow('Not available');
    await expect(api.windows.focus(id)).rejects.toThrow('Not available');
    await expect(api.windows.showMain({ hash: '#/settings' })).rejects.toThrow('Not available');
    await expect(api.windows.stash(id, carry())).rejects.toThrow('Not available');
    await expect(api.windows.setEdited(true)).rejects.toThrow('Not available');
    await expect(api.windows.setInterruptible(true)).rejects.toThrow('Not available');
    await expect(api.windows.keepOpen()).rejects.toThrow('Not available');
    const project = s.store.getConversation(id)!.projectId;
    await expect(api.windows.popOutProject(project)).rejects.toThrow('Not available');
    await expect(api.windows.dockProject(project)).rejects.toThrow('Not available');
    await expect(api.windows.focusProject(project)).rejects.toThrow('Not available');
    expect(await api.windows.list()).toEqual({ popped: [], handover: [], projects: [] });
    expect(await api.windows.takeCarry(id)).toBeNull();
    // Nothing is parked, so there is nothing to take over; an unknown session is still refused.
    expect(await api.terminal.adopt(id)).toEqual([]);
    await expect(api.terminal.adopt('conv-nope')).rejects.toThrow('Unknown session: conv-nope');
  });
});

describe('with a windows binding', () => {
  it('popOut: the session, onboarding and an archive are checked here; the route, the options and the carry are cleaned', async () => {
    await start(true);
    const api = s.handlersFor('window-main');
    const id = await session(api);
    const w = windows!;

    await expect(api.windows.popOut('conv-nope')).rejects.toThrow('Unknown session: conv-nope');
    await expect(api.windows.popOut(id, { carry: { v: 1, draft: 7 } as never })).rejects.toThrow('Bad session carry');
    await expect(api.windows.popOut(id, { carry: { ...carry(), draft: 'x'.repeat(300_000) } })).rejects.toThrow('Bad session carry');
    expect(w.calls).toEqual([]);

    expect(await api.windows.popOut(id, {
      hash: `#/s/${id}/git`, at: 'cursor', outside: true, near: 'self', carry: { ...carry(), extra: true } as SessionCarry,
    })).toEqual({ opened: true });
    expect(w.calls.at(-1)).toEqual({
      method: 'popOut', args: ['window-main', id, { hash: `#/s/${id}/git`, at: 'cursor', outside: true, near: 'self', carry: carry() }],
    });

    // Another session's route, an app page, junk: the window opens on the session's chat. Unknown option values are dropped.
    for (const hash of ['#/s/conv-other/git', '#/settings', 42]) {
      await api.windows.popOut(id, { hash, at: 'somewhere', outside: 'yes', near: 'far' } as never);
      expect(w.calls.at(-1)).toEqual({ method: 'popOut', args: ['window-main', id, { hash: `#/s/${id}` }] });
    }
    await api.windows.popOut(id, { hash: `#/s/${id}/handoff/acc-tempo` });
    expect(w.calls.at(-1)!.args[2]).toEqual({ hash: `#/s/${id}/handoff/acc-tempo` });

    await api.conversations.archive(id);
    const before = w.calls.length;
    await expect(api.windows.popOut(id)).rejects.toThrow('An archived session cannot open in a window of its own');
    await api.conversations.unarchive(id);
    expect(w.calls.at(-1)).toEqual({ method: 'restored', args: [id] });
    const restoredAt = w.calls.length;
    await api.app.updateSettings({ onboardingComplete: false });
    await expect(api.windows.popOut(id)).rejects.toThrow('Finish setting up MuxCode first');
    expect(w.calls.length).toBe(restoredAt);
    expect(w.calls.slice(before, -1)).toEqual([]);
  });

  it('archiving, deleting or removing the project closes a session window of it, from a window or a phone (§5.10)', async () => {
    await start(true);
    const api = s.handlersFor('window-main');
    const id = await session(api);
    const w = windows!;
    const closed = () => w.calls.filter((c) => c.method === 'closeFor').map((c) => c.args[0]);

    await api.conversations.archive(id);
    expect(closed()).toEqual([id]);
    await api.conversations.unarchive(id);
    // Restored: a window of it that stayed open (its page refused the close) is its session's window again.
    expect(w.calls.filter((c) => c.method === 'restored').map((c) => c.args[0])).toEqual([id]);
    // A phone's archive is `allow` (REMOTE_POLICY); the handler is the same.
    await s.handlersFor('remote:device-1').conversations.archive(id);
    expect(closed()).toEqual([id, id]);
    await api.conversations.unarchive(id);

    const project = s.store.getConversation(id)!.projectId;
    const second = (await api.conversations.create(project, { accountId: s.store.currentAccountId(id)! })).id;
    await api.conversations.remove(second, { transcripts: false });
    expect(closed()).toEqual([id, id, second]);
    await api.projects.remove(project);
    expect(closed()).toEqual([id, id, second, id]);
  });

  it('dock, focus and showMain pass only clean arguments', async () => {
    await start(true);
    const api = s.handlersFor('window-main');
    const id = await session(api);
    const w = windows!;

    await api.windows.dock(id, { show: 'yes' } as never);
    await api.windows.dock(id, { show: true });
    await api.windows.dock(id);
    expect(w.calls.map((c) => c.args)).toEqual([[id, { show: false }], [id, { show: true }], [id, { show: false }]]);
    await expect(api.windows.dock('conv-nope')).rejects.toThrow('Unknown session');
    // Its answer goes back to the window that asked: closed, or refused by the window's page (unsaved edits).
    expect(await api.windows.dock(id)).toEqual({});
    w.answers.dock = { refused: true };
    expect(await api.windows.dock(id)).toEqual({ refused: true });

    w.calls.length = 0;
    expect(await api.windows.focus(id, { hash: `#/s/${id}/terminal` })).toBe(true);
    await api.windows.focus(id, { hash: '#/mission' });
    await api.windows.focus(id);
    // A route that is not the session's becomes its chat; no route at all leaves the window where it is ("Show window").
    expect(w.calls.map((c) => c.args)).toEqual([[id, { hash: `#/s/${id}/terminal` }], [id, { hash: `#/s/${id}` }], [id, {}]]);

    w.calls.length = 0;
    await api.windows.showMain({ hash: '#/settings/computer-control', action: 'missionControl' });
    await api.windows.showMain();
    expect(w.calls.map((c) => c.args)).toEqual([[{ hash: '#/settings/computer-control', action: 'missionControl' }], [{}]]);
    for (const hash of ['settings', '#/a\nb', `#/${'x'.repeat(3000)}`, 7]) {
      await expect(api.windows.showMain({ hash } as never), String(hash)).rejects.toThrow('Bad route');
    }
    await expect(api.windows.showMain({ action: 'formatDisk' } as never)).rejects.toThrow('Unknown menu action');
    expect(w.calls).toHaveLength(2);
  });

  it('only the window that holds a session stashes its carry, takes it (once) or takes over its terminals', async () => {
    await start(true);
    const main = s.handlersFor('window-main');
    const id = await session(main);
    const popped = s.handlersFor('window-7');
    const w = windows!;

    // In the main window: main is its host, a session window is not.
    await main.windows.stash(id, carry('from main'));
    await expect(popped.windows.stash(id, carry('from elsewhere'))).rejects.toThrow('This session is in another window');
    await expect(popped.windows.takeCarry(id)).rejects.toThrow('This session is in another window');
    await expect(popped.terminal.adopt(id)).rejects.toThrow('This session is in another window');

    // Out in window-7: the tables turn, and main may no longer take what waits for it.
    w.hosts.set(id, 'window-7');
    await expect(main.windows.takeCarry(id)).rejects.toThrow('This session is in another window');
    await expect(main.terminal.adopt(id)).rejects.toThrow('This session is in another window');
    await expect(main.windows.stash(id, carry())).rejects.toThrow('This session is in another window');
    expect(await popped.windows.takeCarry(id)).toEqual(carry('from main'));
    expect(await popped.windows.takeCarry(id)).toBeNull();
    expect(await popped.terminal.adopt(id)).toEqual([]);

    // The carry goes through the guard: junk is refused, unknown fields are dropped.
    await expect(popped.windows.stash(id, { v: 1, draft: '', attachments: 'x' } as never)).rejects.toThrow('Bad session carry');
    await popped.windows.stash(id, { ...carry(), extra: 1 } as SessionCarry);
    expect(w.calls.filter((c) => c.method === 'stash').map((c) => c.args)).toEqual([[id, carry('from main')], [id, carry()]]);
    expect(await main.windows.list()).toEqual({ popped: [id], handover: [id], projects: [] });

    // Archived while out (its window kept open for unsaved edits): nothing of it comes back, so its window stashes nothing.
    await main.conversations.archive(id);
    await expect(popped.windows.stash(id, carry('saved on the way out'))).rejects.toThrow('This session was archived');
    expect(w.calls.filter((c) => c.method === 'stash')).toHaveLength(2);
    await main.conversations.unarchive(id);
    await popped.windows.stash(id, carry('restored'));
    expect(w.calls.filter((c) => c.method === 'stash')).toHaveLength(3);
  });

  it('setEdited names the calling window', async () => {
    await start(true);
    await s.handlersFor('window-7').windows.setEdited(true);
    await s.handlersFor('window-main').windows.setEdited('yes' as never);
    expect(windows!.calls).toEqual([{ method: 'setEdited', args: ['window-7', true] }, { method: 'setEdited', args: ['window-main', false] }]);
  });

  it('setInterruptible names the calling window (Session › Interrupt follows the focused window, §5.10)', async () => {
    await start(true);
    await s.handlersFor('window-7').windows.setInterruptible(true);
    await s.handlersFor('window-main').windows.setInterruptible('yes' as never);
    expect(windows!.calls).toEqual([{ method: 'setInterruptible', args: ['window-7', true] }, { method: 'setInterruptible', args: ['window-main', false] }]);
  });

  it('keepOpen (Cancel in the unsaved-edits question) names the calling window', async () => {
    await start(true);
    await s.handlersFor('window-7').windows.keepOpen();
    expect(windows!.calls).toEqual([{ method: 'keepOpen', args: ['window-7'] }]);
  });

  it('popOutProject: the project, onboarding and each carry are checked here; the route and the options are cleaned (§2d)', async () => {
    await start(true);
    const api = s.handlersFor('window-main');
    const id = await session(api);
    const project = s.store.getConversation(id)!.projectId;
    const w = windows!;

    await expect(api.windows.popOutProject('proj-nope')).rejects.toThrow('Unknown project: proj-nope');
    await expect(api.windows.popOutProject(project, { carries: { [id]: { v: 1, draft: 7 } } as never })).rejects.toThrow('Bad project carries');
    await expect(api.windows.popOutProject(project, { carries: { 'conv-nope': carry() } })).rejects.toThrow('Bad project carries');
    await expect(api.windows.popOutProject(project, { hash: 'settings' })).rejects.toThrow('Bad route');
    expect(w.calls).toEqual([]);

    expect(await api.windows.popOutProject(project, {
      hash: `#/s/${id}/git`, at: 'cursor', outside: true, carries: { [id]: { ...carry(), extra: true } as SessionCarry },
    })).toEqual({ opened: true });
    expect(w.calls.at(-1)).toEqual({
      method: 'popOutProject', args: ['window-main', project, { hash: `#/s/${id}/git`, at: 'cursor', outside: true, carries: { [id]: carry() } }],
    });
    await api.windows.popOutProject(project, { at: 'somewhere', outside: 'yes' } as never);
    expect(w.calls.at(-1)).toEqual({ method: 'popOutProject', args: ['window-main', project, {}] });

    // A carry is its session's, from the window that holds it: another window's is refused.
    w.hosts.set(id, 'window-7');
    await expect(api.windows.popOutProject(project, { carries: { [id]: carry() } })).rejects.toThrow('This session is in another window');
    w.hosts.delete(id);

    // Another project's session is not this project's to carry.
    const other = await api.projects.add(gitFx.initRepo('tempo', { 'README.md': '# Tempo\n' }));
    const tempo = (await api.conversations.create(other.id, { accountId: s.store.currentAccountId(id)! })).id;
    await expect(api.windows.popOutProject(project, { carries: { [tempo]: carry() } })).rejects.toThrow('Bad project carries');

    await api.app.updateSettings({ onboardingComplete: false });
    await expect(api.windows.popOutProject(project)).rejects.toThrow('Finish setting up MuxCode first');
  });

  it('dockProject and focusProject pass only clean arguments; removing the project closes its window (§2d)', async () => {
    await start(true);
    const api = s.handlersFor('window-main');
    const id = await session(api);
    const project = s.store.getConversation(id)!.projectId;
    const w = windows!;

    await api.windows.dockProject(project, { show: 'yes' } as never);
    await api.windows.dockProject(project, { show: true, hash: `#/s/${id}` });
    expect(w.calls.map((c) => c.args)).toEqual([[project, { show: false }], [project, { show: true, hash: `#/s/${id}` }]]);
    await expect(api.windows.dockProject('proj-nope')).rejects.toThrow('Unknown project');
    await expect(api.windows.dockProject(project, { hash: 'nope' })).rejects.toThrow('Bad route');
    w.answers.dock = { refused: true };
    expect(await api.windows.dockProject(project)).toEqual({ refused: true });

    w.calls.length = 0;
    expect(await api.windows.focusProject(project, { hash: `#/s/${id}/terminal` })).toBe(true);
    await api.windows.focusProject(project);
    expect(w.calls.map((c) => c.args)).toEqual([[project, { hash: `#/s/${id}/terminal` }], [project, {}]]);

    w.calls.length = 0;
    await api.projects.remove(project);
    expect(w.calls.filter((c) => c.method === 'closeForProject').map((c) => c.args)).toEqual([[project]]);

    // Removed while its window stays open (its page asks about unsaved edits): still out, so its window can be raised and asked again;
    // the binding answers for it. Once it is not out either, it is unknown.
    w.projectsOut.add(project);
    w.calls.length = 0;
    expect(await api.windows.focusProject(project)).toBe(true);
    await api.windows.dockProject(project, { show: true });
    expect(w.calls.map((c) => [c.method, c.args[0]])).toEqual([['focusProject', project], ['dockProject', project]]);
    await expect(api.windows.popOutProject(project)).rejects.toThrow(`Unknown project: ${project}`);
    w.projectsOut.delete(project);
    await expect(api.windows.focusProject(project)).rejects.toThrow(`Unknown project: ${project}`);
  });
});
