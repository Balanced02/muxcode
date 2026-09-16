// @vitest-environment jsdom
// Login shells are not started or kept for sessions nobody looks at: the dock starts its shell lazily (DOCK_SHELL_START_DELAY_MS, window
// visible), the Terminal tab at once, and sweepIdleTerminals closes shells of sessions not shown and unused for IDLE_TERMINAL_CLOSE_MS.
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const xterm = vi.hoisted(() => {
  class FakeTerminal {
    static instances: FakeTerminal[] = [];
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    element?: HTMLElement;
    constructor(o: Record<string, unknown>) {
      this.options = { ...o };
      FakeTerminal.instances.push(this);
    }
    loadAddon(a: { activate?(t: unknown): void }) {
      a.activate?.(this);
    }
    onData() {
      return { dispose() {} };
    }
    open(el: HTMLElement) {
      this.element = document.createElement('div');
      el.appendChild(this.element);
    }
    write() {}
    focus() {}
    dispose() {}
  }
  class FakeFit {
    activate() {}
    fit() {}
    dispose() {}
  }
  return { FakeTerminal, FakeFit };
});
vi.mock('@xterm/xterm', () => ({ Terminal: xterm.FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: xterm.FakeFit }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import { DOCK_SHELL_START_DELAY_MS, TerminalView } from '../../../../src/renderer/src/components/terminal/TerminalView';
import { Toaster } from '../../../../src/renderer/src/components/ui/Toaster';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import {
  IDLE_TERMINAL_CLOSE_MS, resetTerminalStoreForTests, selectGroupSessions, sweepIdleTerminals, useTerminalStore,
} from '../../../../src/renderer/src/state/terminalStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';

const A = 'conv-carer-home';
const B = 'conv-routine-editor';
const C = 'conv-availability';
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const wrap = (el: ReactElement) => render(<TooltipProvider>{el}<Toaster /></TooltipProvider>);

let ids = 0;
let openSpy: ReturnType<typeof vi.spyOn>;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  resetTerminalStoreForTests();
  ids = 0;
  openSpy = vi.spyOn(api.terminal, 'open').mockImplementation(async () => ({ terminalId: `pty-${++ids}` }));
  vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
  vi.spyOn(api.terminal, 'write').mockResolvedValue(undefined);
  vi.spyOn(api.terminal, 'resize').mockResolvedValue(undefined);
  useUiStore.setState({ route: { name: 'home' }, terminalOpen: true });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetTerminalStoreForTests();
});

describe('sweepIdleTerminals', () => {
  it('closes the shells of sessions that are not shown and were idle for 15 minutes; keeps the rest', async () => {
    expect(IDLE_TERMINAL_CLOSE_MS).toBe(15 * 60_000);
    const st = useTerminalStore.getState;
    const idleShell = await st().open(A, 'shell');
    const idleTui = await st().open(A, 'claude');
    const busyShell = await st().open(B, 'shell');
    const shownShell = await st().open(C, 'shell');
    const host = st().registerHost(C, 'dock');

    const later = Date.now() + IDLE_TERMINAL_CLOSE_MS + 1000;
    // B produced output a minute before the sweep: not idle
    vi.spyOn(Date, 'now').mockReturnValue(later - 60_000);
    act(() => emitLocalMuxEvent({ type: 'terminal.data', terminalId: st().sessions[busyShell]!.terminalId!, data: 'building…' }));
    vi.mocked(Date.now).mockRestore();

    expect(await sweepIdleTerminals(Date.now() + 60_000)).toEqual([]);            // nothing is 15 minutes idle yet
    expect(await sweepIdleTerminals(later)).toEqual([idleShell]);
    expect(api.terminal.close).toHaveBeenCalledWith('pty-1');
    expect(selectGroupSessions(st(), A).map((s) => s.key)).toEqual([idleTui]);   // the Claude TUI stays
    expect(st().sessions[busyShell]).toBeDefined();
    expect(st().sessions[shownShell]).toBeDefined();

    // once C's view is gone and nothing happens for 15 minutes, its shell goes too; the session on screen keeps its shell
    vi.spyOn(Date, 'now').mockReturnValue(later);
    st().unregisterHost(C, host);
    vi.mocked(Date.now).mockRestore();
    useUiStore.setState({ route: { name: 'session', conversationId: B, tab: 'chat' } });
    expect(await sweepIdleTerminals(later + IDLE_TERMINAL_CLOSE_MS - 1)).toEqual([]);
    expect(await sweepIdleTerminals(later + IDLE_TERMINAL_CLOSE_MS * 2)).toEqual([shownShell]);
    expect(st().sessions[busyShell]).toBeDefined();
  });

  it('typing counts as use', async () => {
    const st = useTerminalStore.getState;
    const key = await st().open(A, 'shell');
    const later = Date.now() + IDLE_TERMINAL_CLOSE_MS;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    st().write(key, 'ls\r');
    vi.mocked(Date.now).mockRestore();
    expect(await sweepIdleTerminals(later + 1000)).toEqual([]);
    expect(await sweepIdleTerminals(later + IDLE_TERMINAL_CLOSE_MS)).toEqual([key]);
  });
});

describe('the dock starts its shell lazily', () => {
  it('only after the dock stayed on screen for the delay; a dock unmounted before that starts nothing', async () => {
    expect(DOCK_SHELL_START_DELAY_MS).toBeGreaterThanOrEqual(200);
    const view = wrap(<TerminalView conversationId={A} kind="shell" variant="dock" />);
    await sleep(DOCK_SHELL_START_DELAY_MS / 2);
    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByText('No terminal running')).toBeNull();          // a quiet placeholder while it waits
    view.unmount();
    await sleep(DOCK_SHELL_START_DELAY_MS);
    expect(openSpy).not.toHaveBeenCalled();                                // browsed past: no shell

    wrap(<TerminalView conversationId={B} kind="shell" variant="dock" />);
    await sleep(DOCK_SHELL_START_DELAY_MS + 100);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(B, expect.objectContaining({ kind: 'shell' }));
  });

  it('waits while the window is hidden; the Terminal tab starts at once', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    wrap(<TerminalView conversationId={A} kind="shell" variant="dock" />);
    await sleep(DOCK_SHELL_START_DELAY_MS + 100);
    expect(openSpy).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await sleep(DOCK_SHELL_START_DELAY_MS + 100);
    expect(openSpy).toHaveBeenCalledTimes(1);
    cleanup();

    wrap(<TerminalView conversationId={B} kind="shell" variant="tab" />);
    await sleep(20);
    expect(openSpy).toHaveBeenCalledTimes(2);
    expect(openSpy).toHaveBeenLastCalledWith(B, expect.objectContaining({ kind: 'shell' }));
  });
});
