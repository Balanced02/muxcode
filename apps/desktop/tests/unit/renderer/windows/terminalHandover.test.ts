// @vitest-environment jsdom
// Terminals follow a session between windows (ARCHITECTURE §5.10 session windows, §6.2; plan §4.2.1–4.2.4): the window it leaves
// forgets them without closing anything, the window that holds it next takes them over (terminal.adopt) with their screens, and the new
// xterm never answers what it only replayed. Exited tabs come back exited, a limit banner comes back unless dismissed, a failed tab
// comes back from the carry, a pty that lands after the session left drops its tab here, and closing an exited tab drops main's
// tombstone of it. Against the mock backend's api (spied), with a real headless xterm where the parser matters.
import { Terminal as HeadlessTerminal } from '@xterm/headless';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdoptedTerminal } from '@shared/sessionWindows';
import type { LimitBlock } from '@shared/models';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { followWindows, resetSessionHandoverForTests, startSessionHandover } from '../../../../src/renderer/src/lib/sessionHandover';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import {
  attachScreen, exitLine, resetTerminalStoreForTests, selectGroupSessions, useTerminalStore,
} from '../../../../src/renderer/src/state/terminalStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';

const CONV = 'conv-carer-home';
const OTHER = 'conv-routine-editor';
const store = useTerminalStore.getState;

/** A stand-in for the xterm instance that parses when told to (`parse()` runs the write callbacks in order). */
function fakeScreen() {
  const writes: string[] = [];
  const parsed: (() => void)[] = [];
  return {
    writes, text: () => writes.join(''),
    write: vi.fn((d: string, cb?: () => void) => {
      writes.push(d);
      if (cb) parsed.push(cb);
    }),
    parse: () => { for (const cb of parsed.splice(0)) cb(); },
    dispose: vi.fn(),
  };
}

const adopted = (o: Partial<AdoptedTerminal> & { terminalId: string }): AdoptedTerminal =>
  ({ kind: 'shell', cols: 120, rows: 30, snapshot: 'SCREEN', offset: 0, ...o });

let ids = 0;
let adoptSpy: ReturnType<typeof vi.spyOn>;
let openSpy: ReturnType<typeof vi.spyOn>;
let closeSpy: ReturnType<typeof vi.spyOn>;
let writeSpy: ReturnType<typeof vi.spyOn>;
let resizeSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetTerminalStoreForTests();
  resetSessionHandoverForTests();
  resetWindowsStoreForTests();
  setWindowModeForTests({ kind: 'main' });
  ids = 0;
  adoptSpy = vi.spyOn(api.terminal, 'adopt').mockResolvedValue([]);
  openSpy = vi.spyOn(api.terminal, 'open').mockImplementation(async () => ({ terminalId: `pty-${++ids}` }));
  closeSpy = vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
  writeSpy = vi.spyOn(api.terminal, 'write').mockResolvedValue(undefined);
  resizeSpy = vi.spyOn(api.terminal, 'resize').mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  resetTerminalStoreForTests();
  setWindowModeForTests(undefined);
});

describe('taking a terminal over (adopt)', () => {
  it('writes its screen first, then only the output after it (cut where a chunk straddles it), then sends its size once, even unchanged', async () => {
    let answer!: (v: AdoptedTerminal[]) => void;
    adoptSpy.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const adopting = store().adopt(CONV);
    // Output main sent after the handover, before the reply: held, then filtered by offset (end offsets, in UTF-16 units).
    emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-9', data: 'old', offset: 90 });
    emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-9', data: 'ABCDEFGHIJ', offset: 105 });
    answer([adopted({ terminalId: 'pty-9', snapshot: 'SCREEN', offset: 100 })]);
    const [key] = await adopting;
    expect(store().sessions[key!]).toMatchObject({ status: 'running', terminalId: 'pty-9', lastTerminalId: 'pty-9', kind: 'shell', label: 'zsh' });
    emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-9', data: 'KLMNO', offset: 110 });
    const screen = fakeScreen();
    attachScreen(key!, screen);
    expect(screen.writes).toEqual(['SCREEN', 'FGHIJ', 'KLMNO']);

    store().resize(key!, 120, 30);   // the size main already has: sent anyway, main nudges the program to repaint
    store().resize(key!, 120, 30);
    expect(resizeSpy).toHaveBeenCalledTimes(1);
    expect(resizeSpy).toHaveBeenCalledWith('pty-9', 120, 30);
  });

  it('drops what the new xterm answers while it parses the snapshot, and passes what it answers afterwards (a real xterm)', async () => {
    // The snapshot holds a Device Attributes query (ESC [ c) the program sent long ago; xterm answers it while parsing.
    adoptSpy.mockResolvedValueOnce([adopted({ terminalId: 'pty-9', snapshot: 'prompt $ \x1b[c', offset: 12 })]);
    const [key] = await store().adopt(CONV);
    const term = new HeadlessTerminal({ cols: 120, rows: 30, allowProposedApi: true });
    term.onData((d) => store().write(key!, d));   // xtermScreens wires onData the same way
    attachScreen(key!, { write: (d, parsed) => term.write(d, parsed), dispose: () => term.dispose() });
    await new Promise<void>((r) => term.write('', r));
    expect(writeSpy).not.toHaveBeenCalled();
    // A query in live output after the snapshot is the program's own now: its answer reaches the pty.
    emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-9', data: '\x1b[c', offset: 15 });
    await new Promise<void>((r) => term.write('', r));
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy.mock.calls[0]![0]).toBe('pty-9');
    // And typing goes through.
    store().write(key!, 'ls\r');
    expect(writeSpy).toHaveBeenLastCalledWith('pty-9', 'ls\r');
    term.dispose();
  });

  it('keeps input from the screen away from the pty until the snapshot is parsed (fake screen)', async () => {
    adoptSpy.mockResolvedValueOnce([adopted({ terminalId: 'pty-9' })]);
    const [key] = await store().adopt(CONV);
    const screen = fakeScreen();
    attachScreen(key!, screen);
    store().write(key!, '\x1b[?1;2c');
    expect(writeSpy).not.toHaveBeenCalled();
    screen.parse();
    store().write(key!, 'x');
    expect(writeSpy).toHaveBeenCalledWith('pty-9', 'x');
  });

  it('is idempotent: one call at a time per session, and a terminal already here is never added twice', async () => {
    adoptSpy.mockResolvedValue([adopted({ terminalId: 'pty-9' })]);
    const [a, b] = await Promise.all([store().adopt(CONV), store().adopt(CONV)]);
    expect(adoptSpy).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(await store().adopt(CONV)).toEqual([]);
    expect(selectGroupSessions(store(), CONV)).toHaveLength(1);
  });

  it('brings an exited tab back exited, with its last screen and exit line, and a limit banner unless it was dismissed', async () => {
    const block = { kind: 'session', resetsAt: 1, observedAt: 0 } as unknown as LimitBlock;
    adoptSpy.mockResolvedValueOnce([
      adopted({ terminalId: 'pty-1', exited: { exitCode: 1 }, snapshot: 'npm ERR!' }),
      adopted({ terminalId: 'pty-2', kind: 'claude', limit: block }),
      adopted({ terminalId: 'pty-3', kind: 'claude', limit: block }),
    ]);
    const keys = await store().adopt(CONV, { tabs: [
      { ref: { terminalId: 'pty-1' } }, { ref: { terminalId: 'pty-2' } }, { ref: { terminalId: 'pty-3' }, limitDismissed: true },
    ] });
    const [exited, limited, dismissed] = keys.map((k) => store().sessions[k]!);
    expect(exited).toMatchObject({ status: 'exited', exitCode: 1, lastTerminalId: 'pty-1' });
    expect(exited!.terminalId).toBeUndefined();
    expect(limited!.limit).toEqual(block);
    expect(dismissed!.limit).toBeUndefined();
    expect(dismissed!.limitDismissed).toBe(true);
    const screen = fakeScreen();
    attachScreen(exited!.key, screen);
    expect(screen.text()).toBe(`npm ERR!${exitLine(1)}`);
    // A stray exit event for it (already buffered in main) is nothing more to show.
    emitLocalMuxEvent({ type: 'terminal.exit', terminalId: 'pty-1', exitCode: 1 });
    expect(screen.writes).toHaveLength(1);
  });

  it('puts the tabs back as the carry names them: order, labels, a failed tab, the active and split tab', async () => {
    adoptSpy.mockResolvedValueOnce([adopted({ terminalId: 'pty-1' }), adopted({ terminalId: 'pty-2', kind: 'claude' })]);
    await store().adopt(CONV, {
      tabs: [
        { ref: { terminalId: 'pty-2' }, label: 'claude' },
        { ref: { local: { label: 'zsh 2', error: 'posix_spawnp failed' } } },
        { ref: { terminalId: 'pty-gone' } },
        { ref: { terminalId: 'pty-1' }, label: 'server' },
      ],
      active: 3, split: 0,
    });
    const tabs = selectGroupSessions(store(), CONV);
    expect(tabs.map((t) => [t.label, t.status, t.lastTerminalId])).toEqual([
      ['claude', 'running', 'pty-2'], ['zsh 2', 'error', undefined], ['server', 'running', 'pty-1'],
    ]);
    expect(tabs[1]!.error).toBe('posix_spawnp failed');
    const g = store().groups[CONV]!;
    expect(g.active).toBe(tabs[2]!.key);
    expect(g.split).toBe(tabs[0]!.key);
    // …and the carry that leaves this window names them the same way.
    expect(store().layoutOf(CONV)).toEqual({
      tabs: [
        { ref: { terminalId: 'pty-2' }, label: 'claude' },
        { ref: { local: { label: 'zsh 2', error: 'posix_spawnp failed' } }, label: 'zsh 2' },
        { ref: { terminalId: 'pty-1' }, label: 'server' },
      ],
      active: 2, split: 0,
    });
  });

  it('returns nothing, and adds nothing, when another window holds the session', async () => {
    adoptSpy.mockRejectedValueOnce(new Error('This session is in another window'));
    expect(await store().adopt(CONV)).toEqual([]);
    expect(store().groups[CONV]).toBeUndefined();
  });
});

describe('leaving a window', () => {
  it('forget drops the tabs and screens and closes nothing', async () => {
    const a = await store().open(CONV);
    await store().open(CONV, 'claude');
    const keep = await store().open(OTHER);
    const screen = fakeScreen();
    attachScreen(a, screen);
    store().forget(CONV);
    expect(store().groups[CONV]).toBeUndefined();
    expect(Object.values(store().sessions).map((s) => s.key)).toEqual([keep]);
    expect(screen.dispose).toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();
    // Its output no longer lands anywhere here, and coming back takes it over again.
    adoptSpy.mockResolvedValueOnce([adopted({ terminalId: 'pty-1', offset: 5 })]);
    const [back] = await store().adopt(CONV);
    expect(store().sessions[back!]).toMatchObject({ terminalId: 'pty-1', status: 'running' });
  });

  it('a pty that lands after the session left (moved) drops its tab here and closes nothing', async () => {
    openSpy.mockResolvedValueOnce({ terminalId: 'pty-1', moved: true });
    await store().open(CONV);
    expect(store().groups[CONV]).toBeUndefined();
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('pagehide closes nothing in either kind of window: main closes or parks what the page held (§5.10), the page cannot tell which', async () => {
    await store().open(CONV);
    setWindowModeForTests({ kind: 'session', conversationId: CONV });
    window.dispatchEvent(new Event('pagehide'));
    expect(closeSpy).not.toHaveBeenCalled();
    setWindowModeForTests({ kind: 'main' });
    window.dispatchEvent(new Event('pagehide'));
    expect(closeSpy).not.toHaveBeenCalled();
  });
});

describe('exited tabs and main\'s tombstones', () => {
  it('an exited tab keeps its pty id, and closing it (or reopening it) drops main\'s tombstone', async () => {
    const key = await store().open(CONV);
    emitLocalMuxEvent({ type: 'terminal.exit', terminalId: 'pty-1', exitCode: 2 });
    expect(store().sessions[key]).toMatchObject({ status: 'exited', terminalId: undefined, lastTerminalId: 'pty-1' });
    await store().reopen(key);
    expect(closeSpy).toHaveBeenCalledWith('pty-1');
    expect(store().sessions[key]).toMatchObject({ status: 'running', terminalId: 'pty-2', lastTerminalId: 'pty-2' });
    emitLocalMuxEvent({ type: 'terminal.exit', terminalId: 'pty-2', exitCode: 0 });
    await store().close(key);
    expect(closeSpy).toHaveBeenLastCalledWith('pty-2');
  });
});

describe('following main\'s lists (lib/sessionHandover)', () => {
  it('the main window forgets a session that left and takes over one that came back; never one held elsewhere', async () => {
    await store().open(CONV);
    followWindows({ popped: [CONV], handover: [], projects: [] });
    expect(store().groups[CONV]).toBeUndefined();
    expect(closeSpy).not.toHaveBeenCalled();
    adoptSpy.mockResolvedValue([adopted({ terminalId: 'pty-1' })]);
    followWindows({ popped: [OTHER], handover: [CONV, OTHER], projects: [] });
    await vi.waitFor(() => expect(store().groups[CONV]?.tabs).toHaveLength(1));
    expect(adoptSpy.mock.calls.map((c: unknown[]) => c[0])).toEqual([CONV]);
  });

  it('a session window takes its own session over at boot, listed or not (a reload), and nothing else', async () => {
    setWindowModeForTests({ kind: 'session', conversationId: CONV });
    adoptSpy.mockResolvedValue([adopted({ terminalId: 'pty-7' })]);
    // Nothing is taken over before the session list is in (a carry needs its session's folder).
    useProjectsStore.setState({ status: { ...useProjectsStore.getState().status, summaries: 'ready' } });
    const stop = startSessionHandover();
    useWindowsStore.getState().apply({ popped: [CONV], handover: [OTHER] });
    await vi.waitFor(() => expect(store().groups[CONV]?.tabs).toHaveLength(1));
    expect(adoptSpy.mock.calls.map((c: unknown[]) => c[0])).toEqual([CONV]);
    stop();
  });
});
