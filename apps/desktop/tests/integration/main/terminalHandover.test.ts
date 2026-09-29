// Terminals across windows, through the real service graph (ARCHITECTURE §5.9, §5.10 "Per window"): the shell and the fake Claude TUI
// run on a child-process pty (never node-pty), with the fake CLI, a temp HOME and a recording windows binding standing in for index.ts.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MuxEvent, MuxHandlers } from '@shared/ipc';
import type { SessionCarry } from '@shared/sessionWindows';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { createServices, type ElectronBindings, type Services, type WindowsBinding } from '../../../src/main/services';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import { FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, makeUsage, writeDefaultProfile, type TempHome } from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';
import { childPtyFactory, type ChildPtyFactory } from '../../unit/main/terminal/childPty';

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const savedMuxHome = process.env.MUXCODE_HOME;
const MAIN = 'window-main';

/** index.ts's part: which window holds a session (`hosts`, else the main window while there is one) and the carries. */
function fakeWindows() {
  const hosts = new Map<string, string>();
  const carries = new Map<string, SessionCarry>();
  let main: string | null = MAIN;
  const binding: WindowsBinding = {
    popOut: async () => ({ opened: true }),
    dock: async () => {},
    focus: async () => true,
    showMain: async () => {},
    list: () => ({ popped: [...hosts.keys()], handover: [...carries.keys()] }),
    stash: (id, carry) => void carries.set(id, carry),
    takeCarry: (id) => {
      const c = carries.get(id) ?? null;
      carries.delete(id);
      return c;
    },
    setEdited: () => {},
    hostOwner: (id) => hosts.get(id) ?? main,
  };
  return {
    binding, hosts, carries,
    setMain(owner: string | null) {
      main = owner;
    },
  };
}

let h: TempHome;
let outside: string;
let gitFx: GitFixture;
let repo: string;
let pty: ChildPtyFactory;
let s: Services;
let w: ReturnType<typeof fakeWindows>;
let events: MuxEvent[];

async function start(): Promise<void> {
  w = fakeWindows();
  const userData = path.join(outside, 'userData');
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  const electron: ElectronBindings = {
    appVersion: '0.1.0-test', platform: 'darwin',
    openExternal: async () => {}, pickDirectory: async () => repo, revealPath: () => {}, copyText: () => {},
    trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
    windows: w.binding,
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
const exited = (terminalId: string) => events.some((e) => e.type === 'terminal.exit' && e.terminalId === terminalId);

/** A shell that ends by itself (exit 3), opened by `api`. */
async function endedShell(api: MuxHandlers, conversationId: string, words = 'the last words'): Promise<string> {
  const { terminalId } = await api.terminal.open(conversationId, { cols: 80, rows: 24 });
  await api.terminal.write(terminalId, `echo "${words}"; exit 3\n`);
  await waitFor(() => exited(terminalId), 'the shell exits');
  return terminalId;
}

beforeEach(() => {
  h = makeTempHome({ prefix: 'muxcode-handover-' });
  outside = makeTempDir('muxcode-handover-out-');
  process.env.MUXCODE_HOME = h.home;
  writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 12, sevenDay: 40 }) });
  gitFx = makeGitFixture('muxcode-handover-git-');
  repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n' });
  pty = childPtyFactory();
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

describe('tombstones (§5.9): a terminal that ended by itself stays its window\'s exited tab', () => {
  it('until its tab is closed, its window goes, or its session is archived', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);

    const a = await endedShell(main, id);
    expect(s.terminals.tombstone(a)).toMatchObject({ conversationId: id, exitCode: 3 });
    expect(s.terminals.tombstone(a)!.snapshot.snapshot).toContain('the last words');
    await main.terminal.close(a);   // the exited tab is closed
    expect(s.terminals.tombstone(a)).toBeUndefined();

    const b = await endedShell(main, id);
    await s.releaseOwner(MAIN);     // the window reloaded: its terminals close, and its exited tabs with them
    expect(s.terminals.tombstone(b)).toBeUndefined();

    const again = s.handlersFor(MAIN);
    const c = await endedShell(again, id);
    await again.conversations.archive(id);
    expect(s.terminals.tombstone(c)).toBeUndefined();
    expect(s.terminals.tombstones(id)).toEqual([]);
  });
});

describe('owners (§5.10 Per window): only the window that holds a terminal types into it, sizes it or closes it', () => {
  it('another window, or a phone, gets silent no-ops; the holder is obeyed', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    const other = s.handlersFor('window-7');
    const phone = s.handlersFor('remote:device-1');
    const { terminalId } = await main.terminal.open(id, { cols: 80, rows: 24 });
    const child = pty.calls.at(-1)!.pty;

    for (const api of [other, phone]) {
      await api.terminal.write(terminalId, 'echo intruder-was-here\n');
      await api.terminal.resize(terminalId, 33, 11);
      await api.terminal.close(terminalId);
    }
    await main.terminal.write(terminalId, 'echo holder-was-here\n');
    await waitFor(() => output(terminalId).includes('holder-was-here'), 'the holder\'s command');
    expect(output(terminalId)).not.toContain('intruder-was-here');
    expect(child.writes).toEqual(['echo holder-was-here\n']);
    expect(child.resizes).toEqual([]);
    expect(exited(terminalId)).toBe(false);
    await main.terminal.resize(terminalId, 120, 40);
    expect(child.resizes).toEqual([[120, 40]]);
    await main.terminal.close(terminalId);
    expect(exited(terminalId)).toBe(true);
    // An id nobody holds is a no-op for everyone.
    await main.terminal.write('term-nope', 'x');
    await main.terminal.close('term-nope');
  });

  it('the closing mark is set the moment a close starts', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    const { terminalId } = await main.terminal.open(id, { cols: 80, rows: 24 });
    expect(s.terminals.isClosing(terminalId)).toBe(false);
    const closing = main.terminal.close(terminalId);
    expect(s.terminals.isClosing(terminalId)).toBe(true);
    await closing;
    expect(s.terminals.isClosing(terminalId)).toBe(false);   // gone
  });
});
