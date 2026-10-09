// @vitest-environment jsdom
// A command typed into a new terminal tab for the owner (terminalStore `typed`; DESIGN §6.1 background time limit): main types it in
// (terminal.open `initialInput`) and says so (terminal.typedIn), the store never writes a newline of its own, the tab's info line stays
// until its first ↵ — which counts only once the command is on the prompt, and never inside a bracketed paste — and that ↵ waits — in
// order with what follows it, at most FIRST_RUN_HOLD_MS — for the tab's beforeRun (stop the background copy). A shell that never got
// ready gets nothing typed, and the line offers the command to copy. Only that tab, only its first run. Placeholder data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import {
  FIRST_RUN_HOLD_MS, TYPING_HOLD_MS, resetTerminalStoreForTests, runKeyAt, useTerminalStore,
} from '../../../../src/renderer/src/state/terminalStore';

const CONV = 'conv-carer-home';
const store = useTerminalStore.getState;
let ids = 0;
let openSpy: ReturnType<typeof vi.spyOn>;
let writeSpy: ReturnType<typeof vi.spyOn>;
const written = () => writeSpy.mock.calls.map((c: unknown[]) => c[1] as string);

beforeEach(() => {
  resetTerminalStoreForTests();
  ids = 0;
  openSpy = vi.spyOn(api.terminal, 'open').mockImplementation(async () => ({ terminalId: `pty-${++ids}` }));
  vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
  writeSpy = vi.spyOn(api.terminal, 'write').mockResolvedValue(undefined);
  vi.spyOn(api.terminal, 'resize').mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetTerminalStoreForTests();
});

const NOTE = 'Typed in for “Start the dev server”. Press ↵ to run it; this terminal has no time limit.';
const WAIT = 'Typing in “Start the dev server” once the shell is ready…';
const FAIL = "This shell never said it was ready, so “Start the dev server” wasn't typed in. Copy the command to run it here.";
/** Main typed the command in (or gave up: `typed` false). */
const typedIn = (terminalId: string, typed = true) => emitLocalMuxEvent({ type: 'terminal.typedIn', terminalId, typed });

describe('a command typed in, not run', () => {
  it('asks main to type it in, labels the tab with it, writes nothing itself, and keeps its info line until the first ↵', async () => {
    const beforeRun = vi.fn();
    const key = await store().open(CONV, 'shell', { label: 'npm run dev', typed: { input: 'npm run dev', note: NOTE, waitNote: WAIT, beforeRun } });
    expect(openSpy).toHaveBeenCalledWith(CONV, { cols: 80, rows: 24, kind: 'shell', initialInput: 'npm run dev' });
    expect(store().sessions[key]).toMatchObject({ label: 'npm run dev', note: WAIT, typing: true, status: 'running' });
    expect(store().sessions[key]?.awaitingRun).toBeFalsy();   // not armed until main has typed it in
    expect(writeSpy).not.toHaveBeenCalled();   // typing it is main's, and never with a newline
    typedIn('pty-1');
    expect(store().sessions[key]).toMatchObject({ note: NOTE, awaitingRun: true });
    expect(store().sessions[key]?.typing).toBeUndefined();

    // Editing the line goes straight through; nothing runs.
    store().write(key, ' -- --port 5173');
    store().write(key, '\x7f');
    expect(written()).toEqual([' -- --port 5173', '\x7f']);
    expect(beforeRun).not.toHaveBeenCalled();
    expect(store().sessions[key]?.awaitingRun).toBe(true);

    store().write(key, '\r');
    expect(beforeRun).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(written()).toEqual([' -- --port 5173', '\x7f', '\r']));
    expect(store().sessions[key]).toMatchObject({ awaitingRun: false });
    expect(store().sessions[key]?.note).toBeUndefined();

    // Only its first run: the next ↵ goes straight through.
    store().write(key, 'ls\r');
    expect(written().at(-1)).toBe('ls\r');
    expect(beforeRun).toHaveBeenCalledTimes(1);
  });

  it('holds the first ↵, and everything typed after it, until beforeRun has finished — in order', async () => {
    let finish!: () => void;
    const beforeRun = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const key = await store().open(CONV, 'shell', { typed: { input: 'npm run dev', note: NOTE, beforeRun, holdNote: 'Stopping the background copy so its port is free…' } });
    typedIn('pty-1');
    // A chunk carrying text and then ↵ (a paste): the text goes now, the ↵ waits.
    store().write(key, 'x\ry');
    store().write(key, 'z');
    expect(written()).toEqual(['x']);
    expect(store().sessions[key]).toMatchObject({ holding: true, note: 'Stopping the background copy so its port is free…' });
    finish();
    await vi.waitFor(() => expect(written()).toEqual(['x', '\ryz']));
    expect(store().sessions[key]?.holding).toBeUndefined();
    expect(store().sessions[key]?.note).toBeUndefined();
  });

  it('⌃J runs the line too: it is held the same way', async () => {
    const beforeRun = vi.fn();
    const key = await store().open(CONV, 'shell', { typed: { input: 'npm run dev', note: NOTE, beforeRun } });
    typedIn('pty-1');
    store().write(key, '\n');
    expect(beforeRun).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(written()).toEqual(['\n']));
  });

  it('never waits longer than FIRST_RUN_HOLD_MS for a beforeRun that does not finish, nor fails on one that throws', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const key = await store().open(CONV, 'shell', { typed: { input: 'npm run dev', note: NOTE, beforeRun: () => new Promise<void>(() => undefined) } });
    typedIn('pty-1');
    store().write(key, '\r');
    await vi.advanceTimersByTimeAsync(FIRST_RUN_HOLD_MS - 1);
    expect(written()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(written()).toEqual(['\r']);
    vi.useRealTimers();

    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const other = await store().open(CONV, 'shell', { typed: { input: 'npm run preview', note: NOTE, beforeRun: () => Promise.reject(new Error('stop failed')) } });
    typedIn('pty-2');
    store().write(other, '\r');
    await vi.waitFor(() => expect(written()).toEqual(['\r', '\r']));
  });

  it("only that tab: another tab's ↵ is never held, and a Reopen starts a plain shell", async () => {
    const beforeRun = vi.fn();
    const typed = await store().open(CONV, 'shell', { typed: { input: 'npm run dev', note: NOTE, beforeRun, limitTaskId: 'bdevsrv01' } });
    // The task it was typed in for goes with the command (main's summary leaves its time limit out, §5.8 summaries).
    expect(openSpy).toHaveBeenLastCalledWith(CONV, { cols: 80, rows: 24, kind: 'shell', initialInput: 'npm run dev', limitTaskId: 'bdevsrv01' });
    typedIn('pty-1');
    const plain = await store().open(CONV, 'shell');
    expect(openSpy).toHaveBeenLastCalledWith(CONV, { cols: 80, rows: 24, kind: 'shell' });
    expect(store().sessions[plain]).toMatchObject({ label: 'zsh 2' });
    expect(store().sessions[plain]?.awaitingRun).toBeUndefined();
    store().write(plain, 'pwd\r');
    expect(written()).toEqual(['pwd\r']);
    expect(beforeRun).not.toHaveBeenCalled();

    // The typed tab's shell exits before ↵: its info line goes, and a Reopen types nothing in.
    emitLocalMuxEvent({ type: 'terminal.exit', terminalId: 'pty-1', exitCode: 0 });
    expect(store().sessions[typed]).toMatchObject({ status: 'exited' });
    expect(store().sessions[typed]?.note).toBeUndefined();
    expect(store().sessions[typed]?.awaitingRun).toBeUndefined();
    await store().reopen(typed);
    expect(openSpy).toHaveBeenLastCalledWith(CONV, { cols: 80, rows: 24, kind: 'shell' });
    store().write(typed, '\r');
    expect(beforeRun).not.toHaveBeenCalled();
  });

  it('a ↵ before main typed the command in waits for it (else it lands on an empty prompt and the command after it), then runs it', async () => {
    const beforeRun = vi.fn();
    const key = await store().open(CONV, 'shell', { typed: { input: 'npm run dev', note: NOTE, waitNote: WAIT, beforeRun } });
    store().write(key, '\r');
    store().write(key, 'x');
    expect(written()).toEqual([]);
    expect(beforeRun).not.toHaveBeenCalled();
    expect(store().sessions[key]).toMatchObject({ typing: true, note: WAIT });
    typedIn('pty-1');   // the command is on the prompt now: that ↵ is its first run
    expect(beforeRun).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(written()).toEqual(['\rx']));
    expect(store().sessions[key]?.note).toBeUndefined();
  });

  it('a ↵ while the shell is still starting goes as it is after TYPING_HOLD_MS (an rc file may read it); the hook waits for the command', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const beforeRun = vi.fn();
    const key = await store().open(CONV, 'shell', { typed: { input: 'npm run dev', note: NOTE, beforeRun } });
    store().write(key, 'n\r');   // answering an rc file's prompt
    expect(written()).toEqual(['n']);
    await vi.advanceTimersByTimeAsync(TYPING_HOLD_MS - 1);
    expect(written()).toEqual(['n']);
    await vi.advanceTimersByTimeAsync(1);
    expect(written()).toEqual(['n', '\r']);
    expect(beforeRun).not.toHaveBeenCalled();   // nothing of the command ran: it isn't typed in yet
    expect(store().sessions[key]?.typing).toBe(true);
    typedIn('pty-1');
    store().write(key, '\r');
    expect(beforeRun).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(written()).toEqual(['n', '\r', '\r']);
  });

  it('a shell that never got ready had nothing typed in: the line offers the command to copy, and ↵ runs no hook', async () => {
    const beforeRun = vi.fn();
    const key = await store().open(CONV, 'shell', { typed: { input: 'npm run dev', note: NOTE, waitNote: WAIT, failNote: FAIL, beforeRun } });
    typedIn('pty-1', false);
    expect(store().sessions[key]).toMatchObject({ note: FAIL, copy: 'npm run dev' });
    expect(store().sessions[key]?.typing).toBeUndefined();
    expect(store().sessions[key]?.awaitingRun).toBeFalsy();
    store().write(key, 'npm run dev\r');   // pasted and run by the owner
    expect(written()).toEqual(['npm run dev\r']);
    expect(beforeRun).not.toHaveBeenCalled();
  });

  it('a line break inside a bracketed paste runs nothing, so it is not the first run', async () => {
    expect(runKeyAt('\x1b[200~cd web\nnpm i\x1b[201~')).toBe(-1);
    expect(runKeyAt('\x1b[200~cd web\x1b[201~\r')).toBe(18);
    expect(runKeyAt('ab\rc')).toBe(2);
    expect(runKeyAt('\x1b[200~unterminated\r')).toBe(-1);
    const beforeRun = vi.fn();
    const key = await store().open(CONV, 'shell', { typed: { input: 'npm run dev', note: NOTE, beforeRun } });
    typedIn('pty-1');
    store().write(key, ' \x1b[200~-- --host\n--port 5173\x1b[201~');
    expect(beforeRun).not.toHaveBeenCalled();
    expect(written()).toEqual([' \x1b[200~-- --host\n--port 5173\x1b[201~']);
    store().write(key, '\r');
    expect(beforeRun).toHaveBeenCalledTimes(1);
  });

  it('a failed open keeps the command for Try again', async () => {
    openSpy.mockRejectedValueOnce(new Error('The session folder does not exist'));
    const key = await store().open(CONV, 'shell', { typed: { input: 'npm run dev', note: NOTE } });
    expect(store().sessions[key]?.status).toBe('error');
    await store().reopen(key);
    expect(openSpy).toHaveBeenLastCalledWith(CONV, { cols: 80, rows: 24, kind: 'shell', initialInput: 'npm run dev' });
  });
});
