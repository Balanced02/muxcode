// Who hears which event, through the real service graph (ARCHITECTURE §5.10 Who hears what): Services.eventAudience adds what the scopes
// know (who holds a terminal, who watches a session's browser or agents) to what index.ts knows about its windows (who is main, focused,
// which window a session is out in). The shell runs on a child-process pty (never node-pty), with the fake CLI and a temp HOME.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MuxEvent, MuxHandlers } from '@shared/ipc';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { createServices, type ElectronBindings, type Services, type WindowsAudience, type WindowsBinding } from '../../../src/main/services';
import type { Audience } from '../../../src/main/windows/audience';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import { FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, makeUsage, writeDefaultProfile, type TempHome } from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';
import { childPtyFactory, type ChildPtyFactory } from '../../unit/main/terminal/childPty';

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const savedMuxHome = process.env.MUXCODE_HOME;
const MAIN = 'window-main';
const OUT = 'window-7';

let h: TempHome;
let outside: string;
let gitFx: GitFixture;
let repo: string;
let pty: ChildPtyFactory;
let s: Services;
/** Which session is out in which window (index.ts's registry), and the focused window. */
const hosts = new Map<string, string>();
let focused: string | null = null;
let focusReads = 0;
const windows: WindowsAudience = {
  main: MAIN,
  get focused() {
    focusReads++;
    return focused;
  },
  sessionWindowOf: (conversationId) => hosts.get(conversationId),
  projectWindowOf: () => undefined,
};
/** Every event, with the audience it had at the moment it was sent (as index.ts's sender asks). */
let heard: { e: MuxEvent; to: Audience }[];

const binding: WindowsBinding = {
  popOut: async () => ({ opened: true }), dock: async () => ({}), focus: async () => true, showMain: async () => {},
  list: () => ({ popped: [...hosts.keys()], handover: [], projects: [] }), stash: () => {}, takeCarry: () => null, setEdited: () => {}, keepOpen: () => {},
  hostOwner: (id) => hosts.get(id) ?? MAIN, closeFor: () => {}, restored: () => {},
  popOutProject: async () => ({ opened: true }), dockProject: async () => ({}), focusProject: async () => true, closeForProject: () => {},
};

async function start(): Promise<void> {
  const userData = path.join(outside, 'userData');
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  const electron: ElectronBindings = {
    appVersion: '0.1.0-test', platform: 'darwin',
    openExternal: async () => {}, pickDirectory: async () => repo, revealPath: () => {}, copyText: () => {},
    trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
    windows: binding,
  };
  s = await createServices({
    home: h.home, userData, user: 'alex', electron, keychain,
    baseEnv: { ...fakeClaudeEnv(h.home), SHELL: '/bin/sh', GIT_CONFIG_GLOBAL: gitFx.gitconfig, GIT_CONFIG_NOSYSTEM: '1' },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, storeDebounceMs: 5, ptySpawn: pty.spawn,
  });
  heard = [];
  s.onEvent((e) => heard.push({ e, to: s.eventAudience(e, windows) }));
}

/** The main window's handlers, onboarded, with two sessions of one project. */
async function sessions(api: MuxHandlers): Promise<[string, string, { projectId: string; accountId: string }]> {
  const scan = await api.setup.scan();
  const def = scan.candidates.find((c) => c.configDir === null)!;
  const [personal] = await api.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }]);
  await api.setup.completeOnboarding();
  const project = await api.projects.add(repo);
  const a = await api.conversations.create(project.id, { accountId: personal!.id });
  const b = await api.conversations.create(project.id, { accountId: personal!.id });
  return [a.id, b.id, { projectId: project.id, accountId: personal!.id }];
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

const who = (a: Audience) => (a === 'all' ? 'all' : [...a].sort());
const of = (terminalId: string, type: MuxEvent['type']) =>
  heard.filter((x) => x.e.type === type && 'terminalId' in x.e && x.e.terminalId === terminalId);

beforeEach(() => {
  h = makeTempHome({ prefix: 'muxcode-audience-' });
  outside = makeTempDir('muxcode-audience-out-');
  process.env.MUXCODE_HOME = h.home;
  writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 12, sevenDay: 40 }) });
  gitFx = makeGitFixture('muxcode-audience-git-');
  repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n' });
  pty = childPtyFactory();
  hosts.clear();
  focused = null;
  focusReads = 0;
});

afterEach(async () => {
  await s?.dispose();
  await pty?.killAll();
  gitFx?.cleanup();
  h?.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
});

describe('who hears a terminal (§5.10 Who hears what)', () => {
  it('its bytes and its exit go to the window that holds it, nothing while it is parked, and every window for an id nobody knows', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const [id] = await sessions(main);

    // Held by main: its output, and the exit of a tab main closes (no tombstone: the exit is sent before the terminal is forgotten).
    const { terminalId: held } = await main.terminal.open(id, { cols: 80, rows: 24 });
    await main.terminal.write(held, 'echo held-by-main\n');
    await waitFor(() => of(held, 'terminal.data').some((x) => (x.e as { data: string }).data.includes('held-by-main')), 'the output');
    await main.terminal.close(held);
    expect(of(held, 'terminal.data').length).toBeGreaterThan(0);
    for (const x of of(held, 'terminal.data')) expect(who(x.to)).toEqual([MAIN]);
    expect(of(held, 'terminal.exit').map((x) => who(x.to))).toEqual([[MAIN]]);

    // One that ends by itself keeps its window (its tombstone): the exit goes there too.
    const { terminalId: ended } = await main.terminal.open(id, { cols: 80, rows: 24 });
    await main.terminal.write(ended, 'exit 3\n');
    await waitFor(() => of(ended, 'terminal.exit').length, 'the exit');
    expect(of(ended, 'terminal.exit').map((x) => who(x.to))).toEqual([[MAIN]]);

    // Parked (the session left for a window of its own): its output reaches no window; the mirror keeps it for the one that takes it.
    const { terminalId: parked } = await main.terminal.open(id, { cols: 80, rows: 24 });
    await main.terminal.write(parked, 'sleep 0.3; echo while-parked\n');
    hosts.set(id, OUT);
    expect(s.parkTerminals(id)).toContain(parked);
    const parkedAt = heard.length;
    const sinceParked = () => of(parked, 'terminal.data').filter((x) => heard.indexOf(x) >= parkedAt);
    await waitFor(() => sinceParked().some((x) => (x.e as { data: string }).data.includes('while-parked')), 'the parked output');
    for (const x of sinceParked()) expect(who(x.to)).toEqual([]);
    // Taken over by the session's window: from then on, that window alone.
    const out = s.handlersFor(OUT);
    expect((await out.terminal.adopt(id)).map((t) => t.terminalId)).toContain(parked);
    await out.terminal.write(parked, 'echo now-out\n');
    await waitFor(() => of(parked, 'terminal.data').some((x) => (x.e as { data: string }).data.includes('now-out')), 'the output in its new window');
    expect(who(of(parked, 'terminal.data').at(-1)!.to)).toEqual([OUT]);

    expect(s.eventAudience({ type: 'terminal.data', terminalId: 'term-nobody', data: 'x', offset: 1 }, windows)).toBe('all');
    expect(focusReads).toBe(0);   // the focus is read only for the events that ask for it
  });
});

describe('who hears a session (§5.10 Who hears what)', () => {
  it('its transcript goes to main and its own window; browser frames and agent activity to their watchers; a notice to its window', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const [id, other, { projectId, accountId }] = await sessions(main);
    const out = s.handlersFor(OUT);
    hosts.set(id, OUT);

    expect(who(s.eventAudience({ type: 'session.items', conversationId: id, items: [] }, windows))).toEqual([OUT, MAIN].sort());
    expect(who(s.eventAudience({ type: 'session.background', conversationId: other, tasks: [] }, windows))).toEqual([MAIN]);

    // The in-app browser's frames: the windows watching the session, every window when none does.
    const frame = (conversationId: string): MuxEvent => ({ type: 'browser.frame', frame: { conversationId } as never });
    expect(s.eventAudience(frame(id), windows)).toBe('all');
    await out.browser.watch(id);
    expect(who(s.eventAudience(frame(id), windows))).toEqual([OUT]);
    await main.browser.watch(id);
    expect(who(s.eventAudience(frame(id), windows))).toEqual([OUT, MAIN].sort());
    await out.browser.unwatch(id);
    await main.browser.unwatch(id);
    expect(s.eventAudience(frame(id), windows)).toBe('all');

    // Agent activity: its watchers, a phone's included (a phone hears it through its own session, never as a window).
    const agents: MuxEvent = { type: 'session.agentActivity', conversationId: id, agents: [] };
    expect(s.eventAudience(agents, windows)).toBe('all');
    await out.conversations.watchAgents(id);
    await s.handlersFor('remote:device-1').conversations.watchAgents(id);
    expect(who(s.eventAudience(agents, windows))).toEqual(['remote:device-1', OUT].sort());
    await out.conversations.unwatchAgents(id);
    expect(who(s.eventAudience(agents, windows))).toEqual(['remote:device-1']);
    await s.releaseOwner('remote:device-1');
    expect(s.eventAudience(agents, windows)).toBe('all');

    // Notices: one about a session goes to the window that holds it; one about MuxCode to the focused window, else main.
    const about = (conversationId?: string): MuxEvent => ({ type: 'notice', level: 'warn', message: 'x', ...(conversationId ? { conversationId } : {}) });
    expect(who(s.eventAudience(about(id), windows))).toEqual([OUT]);
    expect(who(s.eventAudience(about(other), windows))).toEqual([MAIN]);
    expect(who(s.eventAudience(about(), windows))).toEqual([MAIN]);
    focused = OUT;
    expect(who(s.eventAudience(about(), windows))).toEqual([OUT]);
    expect(who(s.eventAudience(about(other), windows))).toEqual([MAIN]);   // its window, whoever has the focus

    // A real one, from SessionManager: the drop to Ask names its session, so it goes to that session's window.
    const bypass = await main.conversations.create(projectId, { accountId, permissionMode: 'bypassPermissions' });
    hosts.set(bypass.id, OUT);
    heard.length = 0;
    await main.conversations.send(bypass.id, 'Plan the routine editor');
    const dropped = await waitFor(() => heard.find((x) => x.e.type === 'notice' && /dropped to Ask/.test(x.e.message)), 'the notice');
    expect(who(dropped.to)).toEqual([OUT]);

    // Everything else, every window.
    expect(s.eventAudience({ type: 'git.changed', cwd: repo }, windows)).toBe('all');
  });
});
