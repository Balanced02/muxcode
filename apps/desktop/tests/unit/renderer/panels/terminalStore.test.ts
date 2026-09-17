// @vitest-environment jsdom
// terminalStore lifecycle against a mocked backend and a mocked xterm screen: open, output (buffered before the screen), resize,
// exit + reopen, close (in flight and after), terminal.limit, tabs / split, and which mounted view owns the terminals.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LimitBlock } from '@shared/models';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import {
  attachScreen, exitLine, resetTerminalStoreForTests, selectGroupSessions, selectHostOwner, terminalSize, useTerminalStore,
  type TerminalHost,
} from '../../../../src/renderer/src/state/terminalStore';

const CONV = 'conv-carer-home';
const store = useTerminalStore.getState;

/** A stand-in for the xterm instance. */
function fakeScreen() {
  const writes: string[] = [];
  return { writes, text: () => writes.join(''), write: vi.fn((d: string) => void writes.push(d)), dispose: vi.fn() };
}

let ids = 0;
let openSpy: ReturnType<typeof vi.spyOn>;
let closeSpy: ReturnType<typeof vi.spyOn>;
let writeSpy: ReturnType<typeof vi.spyOn>;
let resizeSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetTerminalStoreForTests();
  ids = 0;
  openSpy = vi.spyOn(api.terminal, 'open').mockImplementation(async () => ({ terminalId: `pty-${++ids}` }));
  closeSpy = vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
  writeSpy = vi.spyOn(api.terminal, 'write').mockResolvedValue(undefined);
  resizeSpy = vi.spyOn(api.terminal, 'resize').mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  resetTerminalStoreForTests();
});

describe('terminal lifecycle', () => {
  it('opens a shell with the requested size, becomes running and routes output to its screen', async () => {
    const key = await store().open(CONV, 'shell', { cols: 100, rows: 30 });
    expect(openSpy).toHaveBeenCalledWith(CONV, { cols: 100, rows: 30, kind: 'shell' });
    expect(store().sessions[key]).toMatchObject({ status: 'running', terminalId: 'pty-1', kind: 'shell', label: 'zsh' });
    expect(store().groups[CONV]).toMatchObject({ tabs: [key], active: key });

    // Output before a screen is attached is buffered, then flushed in order.
    emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-1', data: 'hello ' });
    emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-1', data: 'world' });
    const screen = fakeScreen();
    attachScreen(key, screen);
    expect(screen.text()).toBe('hello world');
    emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-1', data: '!' });
    expect(screen.writes.at(-1)).toBe('!');

    store().write(key, 'ls\r');
    expect(writeSpy).toHaveBeenCalledWith('pty-1', 'ls\r');
  });

  it('shows opening until terminal.open resolves and replays events that arrived before the id was known', async () => {
    let resolve!: (v: { terminalId: string }) => void;
    openSpy.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const opening = store().open(CONV);
    const key = store().groups[CONV]!.active!;
    expect(store().sessions[key]?.status).toBe('opening');
    const screen = fakeScreen();
    attachScreen(key, screen);
    emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-early', data: 'prompt ❯ ' });
    expect(screen.writes).toEqual([]);
    resolve({ terminalId: 'pty-early' });
    await opening;
    expect(store().sessions[key]?.status).toBe('running');
    expect(screen.text()).toBe('prompt ❯ ');
  });

  it('marks a failed open as error and reopen retries it', async () => {
    openSpy.mockRejectedValueOnce(new Error("Error invoking remote method 'terminal:open': Error: session is busy in another process"));
    const key = await store().open(CONV, 'claude');
    expect(store().sessions[key]).toMatchObject({ status: 'error', error: 'session is busy in another process', terminalId: undefined });
    await store().reopen(key);
    expect(store().sessions[key]).toMatchObject({ status: 'running', terminalId: 'pty-1', error: undefined });
  });

  it('handles terminal.exit: exited state with the code, an exit line on the screen, input ignored; reopen starts a new pty', async () => {
    const key = await store().open(CONV);
    const screen = fakeScreen();
    attachScreen(key, screen);
    emitLocalMuxEvent({ type: 'terminal.exit', terminalId: 'pty-1', exitCode: 0 });
    expect(store().sessions[key]).toMatchObject({ status: 'exited', exitCode: 0, terminalId: undefined });
    expect(screen.text()).toContain(exitLine(0));
    expect(screen.text()).toContain('Process exited with code 0');

    store().write(key, 'x');
    expect(writeSpy).not.toHaveBeenCalled();
    // Late output from the dead pty is dropped.
    emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-1', data: 'late' });
    expect(screen.text()).not.toContain('late');

    await store().reopen(key);
    expect(openSpy).toHaveBeenCalledTimes(2);
    expect(store().sessions[key]).toMatchObject({ status: 'running', terminalId: 'pty-2', exitCode: undefined });
    expect(store().groups[CONV]?.tabs).toEqual([key]);   // same tab, same scrollback
    expect(screen.dispose).not.toHaveBeenCalled();
  });

  it('reports a signal death as terminated (exitCode null)', async () => {
    const key = await store().open(CONV);
    emitLocalMuxEvent({ type: 'terminal.exit', terminalId: 'pty-1', exitCode: null });
    expect(store().sessions[key]).toMatchObject({ status: 'exited', exitCode: null });
    expect(exitLine(null)).toContain('Process terminated');
  });

  it('close kills the pty, disposes the screen and drops the tab', async () => {
    const a = await store().open(CONV);
    const b = await store().open(CONV);
    const screen = fakeScreen();
    attachScreen(a, screen);
    expect(store().groups[CONV]).toMatchObject({ tabs: [a, b], active: b });
    store().setActive(CONV, a);
    await store().close(a);
    expect(closeSpy).toHaveBeenCalledWith('pty-1');
    expect(screen.dispose).toHaveBeenCalledTimes(1);
    expect(store().sessions[a]).toBeUndefined();
    expect(store().groups[CONV]).toMatchObject({ tabs: [b], active: b });
    // The exit event that follows a close is ignored.
    emitLocalMuxEvent({ type: 'terminal.exit', terminalId: 'pty-1', exitCode: null });
    expect(store().sessions[b]?.status).toBe('running');
    await store().close(b);
    expect(store().groups[CONV]).toBeUndefined();
  });

  it('a close while terminal.open is in flight closes the pty when it arrives', async () => {
    let resolve!: (v: { terminalId: string }) => void;
    openSpy.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const opening = store().open(CONV);
    const key = store().groups[CONV]!.active!;
    await store().close(key);
    expect(closeSpy).not.toHaveBeenCalled();
    resolve({ terminalId: 'pty-orphan' });
    await opening;
    expect(closeSpy).toHaveBeenCalledWith('pty-orphan');
    expect(store().sessions[key]).toBeUndefined();
  });

  it('resize is deduped, remembered while opening and sent once the pty exists', async () => {
    let resolve!: (v: { terminalId: string }) => void;
    openSpy.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const opening = store().open(CONV, 'shell', { cols: 80, rows: 24 });
    const key = store().groups[CONV]!.active!;
    store().resize(key, 120, 40);
    expect(resizeSpy).not.toHaveBeenCalled();
    resolve({ terminalId: 'pty-9' });
    await opening;
    expect(resizeSpy).toHaveBeenCalledWith('pty-9', 120, 40);
    store().resize(key, 120, 40);
    expect(resizeSpy).toHaveBeenCalledTimes(1);
    store().resize(key, 5000, 0);
    expect(terminalSize(key)).toEqual({ cols: 2000, rows: 1 });
    expect(resizeSpy).toHaveBeenLastCalledWith('pty-9', 2000, 1);
  });

  it('terminal.limit sets the banner state until dismissed', async () => {
    const key = await store().open(CONV, 'claude');
    const block: LimitBlock = { accountId: 'acc-claude-work', kind: 'five_hour', scope: 'account', resetsAt: 1_900_000_000_000, observedAt: 1 };
    emitLocalMuxEvent({ type: 'terminal.limit', terminalId: 'pty-1', conversationId: CONV, block });
    expect(store().sessions[key]?.limit).toEqual(block);
    store().dismissLimit(key);
    expect(store().sessions[key]?.limit).toBeUndefined();
  });

  it('keeps one claude terminal per conversation: asking again activates it (reopening after an exit)', async () => {
    const shell = await store().open(CONV);
    const claude = await store().open(CONV, 'claude');
    expect(store().sessions[claude]).toMatchObject({ kind: 'claude', label: 'claude' });
    store().setActive(CONV, shell);
    expect(await store().open(CONV, 'claude')).toBe(claude);
    expect(store().groups[CONV]?.active).toBe(claude);
    expect(openSpy).toHaveBeenCalledTimes(2);
    emitLocalMuxEvent({ type: 'terminal.exit', terminalId: 'pty-2', exitCode: 1 });
    expect(await store().open(CONV, 'claude')).toBe(claude);
    expect(store().sessions[claude]?.status).toBe('running');
    expect(openSpy).toHaveBeenCalledTimes(3);
    // A second shell gets a numbered label.
    const shell2 = await store().open(CONV);
    expect(store().sessions[shell2]?.label).toBe('zsh 2');
    expect(selectGroupSessions(store(), CONV).map((s) => s.label)).toEqual(['zsh', 'claude', 'zsh 2']);
  });

  it('split shows a second terminal (opening one when needed); picking the partner swaps; closing clears it', async () => {
    const a = await store().open(CONV);
    await store().toggleSplit(CONV);
    const g = store().groups[CONV]!;
    expect(g.tabs).toHaveLength(2);
    expect(g.active).toBe(a);
    const b = g.split!;
    expect(b).not.toBe(a);
    expect(store().sessions[b]?.status).toBe('running');

    store().setActive(CONV, b);
    expect(store().groups[CONV]).toMatchObject({ active: b, split: a });

    await store().toggleSplit(CONV);
    expect(store().groups[CONV]?.split).toBeUndefined();
    await store().toggleSplit(CONV);   // reuses the existing other tab
    expect(store().groups[CONV]).toMatchObject({ active: b, split: a, tabs: [a, b] });
    expect(openSpy).toHaveBeenCalledTimes(2);

    await store().close(b);
    expect(store().groups[CONV]).toMatchObject({ active: a, split: undefined, tabs: [a] });
  });
});

describe('views: which mounted TerminalView renders the terminals', () => {
  const host = (o: Partial<TerminalHost>): TerminalHost => ({ id: 'h', variant: 'dock', seq: 1, pinned: 0, ...o });

  it('prefers a "Show here" claim, then the Terminal tab over the dock, then the newest mount', () => {
    expect(selectHostOwner(undefined)).toBeUndefined();
    expect(selectHostOwner([host({ id: 'dock', seq: 1 }), host({ id: 'tab', variant: 'tab', seq: 2 })])?.id).toBe('tab');
    expect(selectHostOwner([host({ id: 'tab', variant: 'tab', seq: 1 }), host({ id: 'dock', seq: 2 })])?.id).toBe('tab');
    expect(selectHostOwner([host({ id: 'tab', variant: 'tab', seq: 1 }), host({ id: 'dock', seq: 2, pinned: 5 })])?.id).toBe('dock');
    expect(selectHostOwner([host({ id: 'd1', seq: 1 }), host({ id: 'd2', seq: 3 })])?.id).toBe('d2');
  });

  it('registers, claims and unregisters hosts', () => {
    const dock = store().registerHost(CONV, 'dock');
    const tab = store().registerHost(CONV, 'tab');
    expect(selectHostOwner(store().hosts[CONV])?.id).toBe(tab);
    store().claimHost(CONV, dock);
    expect(selectHostOwner(store().hosts[CONV])?.id).toBe(dock);
    store().unregisterHost(CONV, dock);
    expect(selectHostOwner(store().hosts[CONV])?.id).toBe(tab);
    store().unregisterHost(CONV, tab);
    expect(store().hosts[CONV]).toBeUndefined();
  });
});
