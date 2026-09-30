// @vitest-environment jsdom
// A terminal view takes over what waits for this window before it opens anything of its own (ARCHITECTURE §5.10 session windows): the
// dock's automatic shell, the Terminal tab's shell and the Claude view's TUI all adopt first, so a session that came from another window
// never gets a second shell beside its own, and its Claude TUI is shown rather than refused. xterm is a stand-in (jsdom has no canvas).
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const xterm = vi.hoisted(() => {
  class FakeTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    element?: HTMLElement;
    constructor(o: Record<string, unknown>) {
      this.options = { ...o };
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
    write(_d: string, cb?: () => void) {
      cb?.();
    }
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

import type { AdoptedTerminal } from '@shared/sessionWindows';
import { DOCK_SHELL_START_DELAY_MS, TerminalView } from '../../../../src/renderer/src/components/terminal/TerminalView';
import { Toaster } from '../../../../src/renderer/src/components/ui/Toaster';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { resetTerminalStoreForTests, selectGroupSessions, useTerminalStore } from '../../../../src/renderer/src/state/terminalStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';

const A = 'conv-carer-home';
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const wrap = (el: ReactElement) => render(<TooltipProvider>{el}<Toaster /></TooltipProvider>);
const parked = (o: Partial<AdoptedTerminal> & { terminalId: string }): AdoptedTerminal =>
  ({ kind: 'shell', cols: 80, rows: 24, snapshot: '$ ', offset: 2, ...o });

let openSpy: ReturnType<typeof vi.spyOn>;
let adoptSpy: ReturnType<typeof vi.spyOn>;
beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await useProjectsStore.getState().load();
});
beforeEach(() => {
  resetTerminalStoreForTests();
  let ids = 0;
  openSpy = vi.spyOn(api.terminal, 'open').mockImplementation(async () => ({ terminalId: `pty-new-${++ids}` }));
  adoptSpy = vi.spyOn(api.terminal, 'adopt').mockResolvedValue([]);
  vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
  vi.spyOn(api.terminal, 'resize').mockResolvedValue(undefined);
  vi.spyOn(api.terminal, 'write').mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetTerminalStoreForTests();
});

describe('a terminal view adopts before it opens', () => {
  it('the dock starts no shell of its own when the session brought one', async () => {
    adoptSpy.mockResolvedValueOnce([parked({ terminalId: 'pty-moved' })]);
    wrap(<TerminalView conversationId={A} kind="shell" variant="dock" />);
    await sleep(DOCK_SHELL_START_DELAY_MS + 100);
    expect(adoptSpy).toHaveBeenCalledWith(A);
    expect(openSpy).not.toHaveBeenCalled();
    expect(selectGroupSessions(useTerminalStore.getState(), A).map((s) => s.terminalId)).toEqual(['pty-moved']);
    expect(screen.queryByText('No terminal running')).toBeNull();
  });

  it('the Terminal tab opens a shell only once nothing came back', async () => {
    let answer!: (v: AdoptedTerminal[]) => void;
    adoptSpy.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    wrap(<TerminalView conversationId={A} kind="shell" variant="tab" />);
    await sleep(20);
    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByText('No terminal running')).toBeNull();   // a quiet placeholder while it asks
    await act(async () => answer([]));
    await sleep(20);
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it('the Claude view shows the TUI that came with the session instead of starting another', async () => {
    adoptSpy.mockResolvedValueOnce([parked({ terminalId: 'pty-tui', kind: 'claude' })]);
    wrap(<TerminalView conversationId={A} kind="claude" variant="tab" />);
    await sleep(20);
    expect(openSpy).not.toHaveBeenCalled();
    const [tui] = selectGroupSessions(useTerminalStore.getState(), A);
    expect(tui).toMatchObject({ kind: 'claude', terminalId: 'pty-tui', status: 'running' });
  });
});
