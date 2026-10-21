// Terminals across windows, through the real service graph (ARCHITECTURE §5.9, §5.10 "Per window"): the shell and the fake Claude TUI
// run on a child-process pty (never node-pty), with the fake CLI, a temp HOME and a recording windows binding standing in for index.ts.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MuxEvent, MuxHandlers } from '@shared/ipc';
import type { SessionCarry } from '@shared/sessionWindows';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { createServices, type CreateServicesOptions, type ElectronBindings, type Services, type WindowsBinding } from '../../../src/main/services';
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
    dock: async () => ({}),
    focus: async () => true,
    showMain: async () => {},
    list: () => ({ popped: [...hosts.keys()], handover: [...carries.keys()], projects: [] }),
    stash: (id, carry) => void carries.set(id, carry),
    takeCarry: (id) => {
      const c = carries.get(id) ?? null;
      carries.delete(id);
      return c;
    },
    setEdited: () => {},
    keepOpen: () => {},
    hostOwner: (id) => hosts.get(id) ?? main,
    closeFor: () => {},
    restored: () => {},
    popOutProject: async () => ({ opened: true }),
    dockProject: async () => ({}),
    focusProject: async () => true,
    closeForProject: () => {},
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
/** Extra createServices options for the next start() (test seams). */
let startOptions: Partial<CreateServicesOptions> = {};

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
    ...startOptions,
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
  startOptions = {};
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

// ---- parking and adoption (§5.10) -------------------------------------------------------------------------------------------------

const POPPED = 'window-7';
const changes = () => events.filter((e): e is Extract<MuxEvent, { type: 'windows.changed' }> => e.type === 'windows.changed');
const lastOffset = (terminalId: string) =>
  events.filter((e): e is Extract<MuxEvent, { type: 'terminal.data' }> => e.type === 'terminal.data' && e.terminalId === terminalId).at(-1)?.offset;
/** The session goes out to POPPED, as index.ts does it: the registry first, then the main window's terminals park. */
const popOut = (id: string) => {
  w.hosts.set(id, POPPED);
  return s.parkTerminals(id);
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('parking (§5.10): a terminal outlives its window and goes to the window that next shows its session', () => {
  it('a pop-out parks the session\'s shells and exited tabs at once; only its new window takes them, once, with their screens', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    const shell = (await main.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    await main.terminal.write(shell, 'echo marker-before-the-move\n');
    await waitFor(() => output(shell).includes('marker-before-the-move'), 'output');
    const ended = await endedShell(main, id, 'it failed like this');
    const child = pty.calls.find((c) => c.pty.writes.includes('echo marker-before-the-move\n'))!.pty;

    expect(popOut(id).sort()).toEqual([shell, ended].sort());
    expect(s.handover()).toEqual([id]);
    await tick();
    expect(changes().at(-1)).toEqual({ type: 'windows.changed', popped: [id], handover: [id], projects: [] });
    expect(await main.windows.list()).toEqual({ popped: [id], handover: [id], projects: [] });

    // The main window may no longer drive, open or take them.
    await main.terminal.write(shell, 'echo from-main\n');
    await expect(main.terminal.open(id, { cols: 80, rows: 24 })).rejects.toThrow('This session is in another window');
    await expect(main.terminal.adopt(id)).rejects.toThrow('This session is in another window');

    const popped = s.handlersFor(POPPED);
    const adopted = await popped.terminal.adopt(id);
    expect(adopted.map((a) => a.terminalId).sort()).toEqual([shell, ended].sort());
    const live = adopted.find((a) => a.terminalId === shell)!;
    expect(live).toMatchObject({ kind: 'shell', cols: 80, rows: 24, offset: lastOffset(shell) });
    expect(live.exited).toBeUndefined();
    expect(live.snapshot).toContain('marker-before-the-move');
    const exitedTab = adopted.find((a) => a.terminalId === ended)!;
    expect(exitedTab).toMatchObject({ kind: 'shell', exited: { exitCode: 3 } });
    expect(exitedTab.snapshot).toContain('it failed like this');
    expect(await popped.terminal.adopt(id)).toEqual([]);   // idempotent
    expect(s.handover()).toEqual([]);
    await tick();
    expect(changes().at(-1)).toEqual({ type: 'windows.changed', popped: [id], handover: [], projects: [] });

    // The same process, now the new window's: its first resize at the same size nudges a repaint, its input goes through.
    await popped.terminal.resize(shell, 80, 24);
    expect(child.resizes).toEqual([[80, 23]]);
    await waitFor(() => child.resizes.length === 2, 'the repaint restore');
    await popped.terminal.resize(shell, 80, 24);
    expect(child.resizes).toEqual([[80, 23], [80, 24], [80, 24]]);   // only the first one nudges
    await popped.terminal.write(shell, 'echo marker-after-the-move\n');
    await waitFor(() => output(shell).includes('marker-after-the-move'), 'output after the move');
    expect(output(shell)).not.toContain('from-main');
    expect(child.writes).toEqual(['echo marker-before-the-move\n', 'echo marker-after-the-move\n']);
    // The exited tab is the new window's to close.
    await main.terminal.close(ended);
    expect(s.terminals.tombstone(ended)).toBeDefined();
    await popped.terminal.close(ended);
    expect(s.terminals.tombstone(ended)).toBeUndefined();
  });

  it('a session window\'s page goes: its terminals park before anything else, and the main window takes them back', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    popOut(id);
    const popped = s.handlersFor(POPPED);
    const shell = (await popped.terminal.open(id, { cols: 90, rows: 30 })).terminalId;
    await popped.terminal.write(shell, 'echo made-in-its-own-window\n');
    await waitFor(() => output(shell).includes('made-in-its-own-window'), 'output');
    // The window also watched the session's browser; letting go of it takes half a second.
    await popped.browser.watch(id);
    const slowUnwatch = new Promise<void>((resolve) => setTimeout(resolve, 500));
    const unwatch = s.agentBrowser.unwatch.bind(s.agentBrowser);
    s.agentBrowser.unwatch = async (conversationId: string) => {
      await slowUnwatch;
      return unwatch(conversationId);
    };

    const releasing = s.releaseOwner(POPPED, { parkTerminals: true });
    w.hosts.delete(id);   // index.ts drops the window from its registry right after
    expect(s.handover()).toEqual([id]);   // parked before the release's first await
    const adopted = await main.terminal.adopt(id);
    expect(adopted.map((a) => a.terminalId)).toEqual([shell]);
    expect(adopted[0]!.snapshot).toContain('made-in-its-own-window');
    await releasing;
    expect(s.terminals.info(shell)).toBeDefined();   // never closed
    await main.terminal.write(shell, 'echo back-in-main\n');
    await waitFor(() => output(shell).includes('back-in-main'), 'the main window drives it');
  });

  it('a terminal.open in flight when its session moves is parked for the new window (moved), for a shell and for a Claude TUI', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    const opening = main.terminal.open(id, { cols: 80, rows: 24 });
    const tui = main.terminal.open(id, { cols: 80, rows: 24, kind: 'claude' });   // its slot is PENDING across the chat's release
    popOut(id);
    const shellResult = await opening;
    const tuiResult = await tui;
    expect(shellResult).toMatchObject({ moved: true });
    expect(tuiResult).toMatchObject({ moved: true });
    expect(s.handover()).toEqual([id]);
    const sid = s.terminals.info(tuiResult.terminalId)!.sessionId!;
    expect(s.sessions.lock.holder(sid)).toBe(`terminal:${tuiResult.terminalId}`);
    // The window that asked never holds them.
    await main.terminal.write(shellResult.terminalId, 'echo nope\n');
    await main.terminal.resize(tuiResult.terminalId, 10, 10);

    const popped = s.handlersFor(POPPED);
    const adopted = await popped.terminal.adopt(id);
    expect(adopted.map((a) => [a.terminalId, a.kind]).sort()).toEqual([[shellResult.terminalId, 'shell'], [tuiResult.terminalId, 'claude']].sort());
    expect(s.sessions.lock.holder(sid)).toBe(`terminal:${tuiResult.terminalId}`);
    // The host drives the TUI, and once it closes it, a new one opens there: nothing was left pending.
    await expect(popped.terminal.open(id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow('already open');
    await popped.terminal.close(tuiResult.terminalId);
    expect(s.sessions.lock.holder(sid)).toBeUndefined();
    const next = await popped.terminal.open(id, { cols: 80, rows: 24, kind: 'claude' });
    expect(next.moved).toBeUndefined();
    expect(s.sessions.lock.holder(sid)).toBe(`terminal:${next.terminalId}`);
    await popped.terminal.close(next.terminalId);
    await popped.terminal.close(shellResult.terminalId);
  });

  it('an open that resolves after its window went: a session window\'s is parked, the main window\'s is closed as before', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    popOut(id);
    const popped = s.handlersFor(POPPED);
    const opening = popped.terminal.open(id, { cols: 80, rows: 24 });
    void s.releaseOwner(POPPED, { parkTerminals: true });
    w.hosts.delete(id);
    const parked = await opening;
    expect(parked.moved).toBe(true);
    expect(s.handover()).toEqual([id]);
    expect((await main.terminal.adopt(id)).map((a) => a.terminalId)).toEqual([parked.terminalId]);

    const other = await session(main);   // a second session, all in the main window
    const late = main.terminal.open(other, { cols: 80, rows: 24 });
    void s.releaseOwner(MAIN);
    const closed = await late;
    await waitFor(() => exited(closed.terminalId), 'the late terminal closes');
    expect(s.handover()).toEqual([]);
  });

  it('refuses terminal.open for a session that is in another window; a phone keeps its own rules', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    popOut(id);
    await expect(main.terminal.open(id, { cols: 80, rows: 24 })).rejects.toThrow('This session is in another window');
    await expect(s.handlersFor('window-9').terminal.open(id, { cols: 80, rows: 24 })).rejects.toThrow('This session is in another window');
    const phone = s.handlersFor('remote:device-1');
    const own = await phone.terminal.open(id, { cols: 80, rows: 24 });
    expect(own.moved).toBeUndefined();
    // A phone's terminal is never parked or taken over: not at a pop-out, not when it goes.
    w.hosts.delete(id);
    expect(s.parkTerminals(id)).toEqual([]);
    await s.releaseOwner('remote:device-1', { parkTerminals: true });
    await waitFor(() => exited(own.terminalId), 'the phone\'s terminal closes with it');
    expect(s.handover()).toEqual([]);
  });

  it('a parked terminal that exits comes back as an exited tab with its last screen and exit code', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    const shell = (await main.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    popOut(id);
    s.terminals.write(shell, 'echo "said while nobody watched"; exit 5\n');   // what the shell does on its own, parked
    await waitFor(() => exited(shell), 'the parked shell exits');
    expect(s.handover()).toEqual([id]);
    const [adopted] = await s.handlersFor(POPPED).terminal.adopt(id);
    expect(adopted).toMatchObject({ terminalId: shell, exited: { exitCode: 5 } });
    expect(adopted!.snapshot).toContain('said while nobody watched');
  });

  it('a close that crossed the move still lands: the window it was parked from may close it while it waits; nobody else', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    const a = (await main.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    const b = (await main.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    popOut(id);
    await s.handlersFor('window-9').terminal.close(a);
    expect(exited(a)).toBe(false);
    await main.terminal.close(a);   // sent before main heard of the move
    expect(exited(a)).toBe(true);
    expect(s.terminals.tombstone(a)).toBeUndefined();   // closed on purpose: nothing to bring back
    // Once the new window has it, the old one's close is a no-op again.
    expect((await s.handlersFor(POPPED).terminal.adopt(id)).map((t) => t.terminalId)).toEqual([b]);
    await main.terminal.close(b);
    expect(exited(b)).toBe(false);
  });

  it('archiving a session closes its parked terminals and lets its parked tombstones go', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    const shell = (await main.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    const ended = await endedShell(main, id);
    popOut(id);
    await main.conversations.archive(id);
    expect(exited(shell)).toBe(true);
    expect(s.terminals.tombstone(ended)).toBeUndefined();
    expect(s.handover()).toEqual([]);
  });

  it('a pasted two lines reach a moved shell as one bracketed paste, its mode set long before the mirror\'s scrollback', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    const shell = (await main.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    // Bracketed paste on, then more output than the mirror keeps, then a reader that shows the next 24 bytes it gets.
    await main.terminal.write(shell, "printf '\\033[?2004h'; i=0; while [ $i -lt 2200 ]; do echo \"line $i\"; i=$((i+1)); done; echo reading; head -c 24 | od -c | head -3\n");
    await waitFor(() => output(shell).includes('reading'), 'the reader waits');
    popOut(id);
    const [adopted] = await s.handlersFor(POPPED).terminal.adopt(id);
    expect(adopted!.snapshot).not.toContain('line 0\r');   // long gone from the scrollback
    const req = (await import('node:module')).createRequire(import.meta.url);
    const { Terminal } = req('@xterm/headless') as typeof import('@xterm/headless');
    const xterm = new Terminal({ cols: adopted!.cols, rows: adopted!.rows, allowProposedApi: true, logLevel: 'off' });
    await new Promise<void>((resolve) => xterm.write(adopted!.snapshot, resolve));
    expect(xterm.modes.bracketedPasteMode).toBe(true);
    // What @xterm/xterm's paste() sends (headless has none): newlines as CR, bracketed when the program asked for it.
    const pasted = 'first\nsecond'.replace(/\r?\n/g, '\r');
    const data = xterm.modes.bracketedPasteMode ? `\x1b[200~${pasted}\x1b[201~` : pasted;
    await s.handlersFor(POPPED).terminal.write(adopted!.terminalId, data);
    await waitFor(() => /033\s+\[\s+2\s+0\s+0\s+~\s+f\s+i\s+r\s+s\s+t\s+\\r\s+s\s+e\s+c/.test(output(shell)), 'one bracketed paste');
    xterm.dispose();
  });
});

describe('the one-live-writer lock (§0 rule 6) never moves with a window', () => {
  it('a Claude TUI keeps its session\'s lock across a pop-out, a dock, a crash, a called-off quit and a dock while the main window was closed', async () => {
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    const { terminalId } = await main.terminal.open(id, { cols: 80, rows: 24, kind: 'claude' });
    const sid = s.terminals.info(terminalId)!.sessionId!;
    const holder = `terminal:${terminalId}`;
    const locked = () => expect(s.sessions.lock.holder(sid)).toBe(holder);
    locked();
    // Refused while it runs: the chat cannot be the second writer.
    const refused = 'This session is open in a terminal. Close it first.';
    await expect(main.conversations.send(id, 'hello from the chat')).rejects.toThrow(refused);
    locked();

    popOut(id);                                             // pop-out
    locked();
    expect((await s.handlersFor(POPPED).terminal.adopt(id)).map((a) => a.terminalId)).toEqual([terminalId]);
    locked();

    for (const how of ['dock', 'crash', 'called-off quit']) {
      void s.releaseOwner(POPPED, { parkTerminals: true });   // the window closed / its renderer crashed / it closed during a quit that was called off
      w.hosts.delete(id);
      locked();
      expect((await main.terminal.adopt(id)).map((a) => a.terminalId), how).toEqual([terminalId]);
      locked();
      popOut(id);
      expect((await s.handlersFor(POPPED).terminal.adopt(id)).map((a) => a.terminalId), how).toEqual([terminalId]);
      locked();
    }

    // The main window was closed; then the session window closes too: nobody may take it until a main window exists again.
    void s.releaseOwner(MAIN);
    w.setMain(null);
    void s.releaseOwner(POPPED, { parkTerminals: true });
    w.hosts.delete(id);
    locked();
    await expect(s.handlersFor('window-9').terminal.adopt(id)).rejects.toThrow('This session is in another window');
    await expect(s.handlersFor('window-9').conversations.send(id, 'still one writer')).rejects.toThrow(refused);
    w.setMain('window-20');                                  // the re-created main window: a new webContents
    const fresh = s.handlersFor('window-20');
    expect((await fresh.terminal.adopt(id)).map((a) => a.terminalId)).toEqual([terminalId]);
    locked();
    await fresh.terminal.close(terminalId);
    expect(s.sessions.lock.holder(sid)).toBeUndefined();
  });
});

describe('the parked-shell sweep', () => {
  it('closes a parked shell nobody used for the idle time, and never a parked Claude TUI', async () => {
    const idleMs = 400;
    startOptions = { parkedSweep: { everyMs: 50, idleMs } };
    await start();
    const main = s.handlersFor(MAIN);
    const id = await session(main);
    const shell = (await main.terminal.open(id, { cols: 80, rows: 24 })).terminalId;
    const tui = (await main.terminal.open(id, { cols: 80, rows: 24, kind: 'claude' })).terminalId;
    const held = await session(main);
    const heldShell = (await main.terminal.open(held, { cols: 80, rows: 24 })).terminalId;   // a window holds it: not the sweep's
    popOut(id);
    await waitFor(() => exited(shell), 'the idle parked shell is closed', 5_000);
    await new Promise((r) => setTimeout(r, idleMs * 2));
    expect(exited(tui)).toBe(false);
    expect(exited(heldShell)).toBe(false);
    expect(s.handover()).toEqual([id]);   // the TUI still waits
  });
});
