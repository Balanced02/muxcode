// @vitest-environment jsdom
// Adversarial review of renderer-panels (xterm mocked): commit single-flight, hook output clean-up, renames / spaces / control
// characters in paths, virtualised long change lists (window, keyboard, drawer), terminal focus on auto-open, xterm lifecycle
// (unmount keeps it, close disposes it, a closed session never creates one), fit guards (size 0, moved wrapper), pagehide cleanup.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitCommitResult, GitFileChange, GitStatus } from '@shared/models';

const xterm = vi.hoisted(() => {
  class FakeTerminal {
    static instances: FakeTerminal[] = [];
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    element?: HTMLElement;
    writes: string[] = [];
    disposed = false;
    focused = 0;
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
    write(d: string) {
      this.writes.push(d);
    }
    focus() {
      this.focused++;
    }
    dispose() {
      this.disposed = true;
    }
  }
  class FakeFit {
    static fits = 0;
    static throwNext = false;
    term?: FakeTerminal;
    activate(t: FakeTerminal) {
      this.term = t;
    }
    fit() {
      FakeFit.fits++;
      if (FakeFit.throwNext) {
        FakeFit.throwNext = false;
        throw new Error('not measurable');
      }
      if (this.term) {
        this.term.cols = 97;
        this.term.rows = 31;
      }
    }
    dispose() {}
  }
  return { FakeTerminal, FakeFit };
});

vi.mock('@xterm/xterm', () => ({ Terminal: xterm.FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: xterm.FakeFit }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { ChangeRow } from '../../../../src/renderer/src/components/panels/ChangeRow';
import { CHANGE_ROW_PITCH, visibleChangeRange } from '../../../../src/renderer/src/components/panels/ChangesPanel';
import { CommitBox } from '../../../../src/renderer/src/components/panels/CommitBox';
import { RightPanel } from '../../../../src/renderer/src/components/panels/RightPanel';
import { TerminalView } from '../../../../src/renderer/src/components/terminal/TerminalView';
import { mountTerminal } from '../../../../src/renderer/src/components/terminal/xtermScreens';
import { Toaster } from '../../../../src/renderer/src/components/ui/Toaster';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import {
  cleanGitOutput, COMMIT_IN_PROGRESS, printablePath, resetGitStoreForTests, sumChanges, useGitStore,
} from '../../../../src/renderer/src/state/gitStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { hasScreen, resetTerminalStoreForTests, terminalSize, useTerminalStore } from '../../../../src/renderer/src/state/terminalStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';

const CONV = 'conv-carer-home';
const CONV_2 = 'conv-routine-editor';
const HARBOR = '/Users/alex/Projects/harbor';

const wrap = (el: ReactElement) => render(<TooltipProvider>{el}<Toaster /></TooltipProvider>);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const frame = () => act(async () => { await new Promise((r) => requestAnimationFrame(() => r(undefined))); });

const change = (path: string, o: Partial<GitFileChange> = {}): GitFileChange => ({ path, status: 'M', staged: false, unstaged: !o.staged, additions: 3, deletions: 1, ...o });
const status = (files: GitFileChange[]): GitStatus => ({ isRepo: true, root: HARBOR, branch: 'feature/carer-home', ahead: 0, behind: 0, files, ...sumChanges(files) });

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await Promise.all([useProjectsStore.getState().load(), useAccountsStore.getState().load(), useAppStore.getState().load()]);
});

let ids = 0;
beforeEach(() => {
  resetGitStoreForTests();
  resetTerminalStoreForTests();
  xterm.FakeTerminal.instances = [];
  xterm.FakeFit.fits = 0;
  ids = 0;
  vi.spyOn(api.terminal, 'open').mockImplementation(async () => ({ terminalId: `pty-${++ids}` }));
  vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
  vi.spyOn(api.terminal, 'resize').mockResolvedValue(undefined);
  useUiStore.setState({ terminalOpen: true, switcher: null });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetTerminalStoreForTests();
  resetGitStoreForTests();
  for (const n of useAppStore.getState().notices) useAppStore.getState().dismissNotice(n.id);
});

// ---- commit ------------------------------------------------------------------------------------------------------------

describe('commit never double-submits', () => {
  it('store: a second commit for the same cwd while one runs does not call git and keeps the first outcome', async () => {
    let finish!: (r: GitCommitResult) => void;
    const commit = vi.spyOn(api.git, 'commit').mockImplementation(() => new Promise((r) => (finish = r)));
    vi.spyOn(api.git, 'status').mockResolvedValue(status([]));
    const first = useGitStore.getState().commit(HARBOR, 'fix: header');
    const second = await useGitStore.getState().commit(HARBOR, 'fix: header');
    expect(second).toEqual({ ok: false, error: COMMIT_IN_PROGRESS });
    expect(useGitStore.getState().byCwd[HARBOR]).toMatchObject({ committing: true, commitError: undefined });
    finish({ ok: true, commit: 'a1b2c3d' });
    await expect(first).resolves.toMatchObject({ ok: true });
    expect(commit).toHaveBeenCalledTimes(1);
    // Another cwd is independent, and after the first finished a new commit goes through.
    vi.spyOn(api.git, 'commit').mockResolvedValue({ ok: true, commit: 'b2c3d4e' });
    await expect(useGitStore.getState().commit(HARBOR, 'next')).resolves.toMatchObject({ ok: true });
  });

  it('CommitBox: ⌘↵ twice and a click in the same tick (before a re-render) commit once and toast once', async () => {
    const files = [change('src/a.ts'), change('src/b.ts')];
    useGitStore.setState({ byCwd: { [HARBOR]: { status: status(files), loadStatus: 'ready', refreshing: false, version: 1, committing: false } } });
    let finish!: (r: GitCommitResult) => void;
    const commit = vi.spyOn(api.git, 'commit').mockImplementation(() => new Promise((r) => (finish = r)));
    vi.spyOn(api.git, 'status').mockResolvedValue(status([]));
    wrap(<CommitBox cwd={HARBOR} status={status(files)} sessionTitle="Carer home layout pass" />);
    const field = screen.getByLabelText('Commit message');
    fireEvent.change(field, { target: { value: 'Carer home layout pass' } });
    const button = screen.getByRole('button', { name: 'Commit 2 files' });
    act(() => {
      fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
      fireEvent.keyDown(field, { key: 'Enter', metaKey: true, repeat: true });
      fireEvent.click(button);
    });
    expect(commit).toHaveBeenCalledTimes(1);
    // The same element is disabled (not a remounted copy: a keyboard user keeps focus on it).
    expect(screen.getByRole('button', { name: 'Commit 2 files' })).toBe(button);
    expect(button).toHaveProperty('disabled', true);
    await act(async () => finish({ ok: true, commit: 'a1b2c3d' }));
    await flush();
    expect(await screen.findAllByText('Committed 2 files on feature/carer-home')).toHaveLength(1);
    expect(screen.queryByTestId('commit-error')).toBeNull();
  });

  it('shows hook output without ANSI colour codes or carriage-return redraws', async () => {
    const raw = '\x1b[31mhusky - pre-commit hook exited with code 1 (error)\x1b[39m\r\n\x1b[1m✖ eslint\x1b[22m found 1 error\r[STARTED] prettier\r[FAILED] prettier\n\x1b]8;;https://example.com\x07link\x1b]8;;\x07';
    vi.spyOn(api.git, 'commit').mockResolvedValue({ ok: false, error: raw });
    wrap(<CommitBox cwd={HARBOR} status={status([change('a.ts')])} sessionTitle="Carer home layout pass" />);
    fireEvent.change(screen.getByLabelText('Commit message'), { target: { value: 'Carer home layout pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit 1 file' }));
    const alert = await screen.findByTestId('commit-error');
    const text = alert.querySelector('pre')!.textContent!;
    expect(text).toBe('husky - pre-commit hook exited with code 1 (error)\n✖ eslint found 1 error\n[STARTED] prettier\n[FAILED] prettier\nlink');
    expect(text).not.toMatch(/\x1b|\r/);
  });

  it('cleanGitOutput / printablePath edge cases', () => {
    expect(cleanGitOutput('')).toBe('');
    expect(cleanGitOutput('  \x1b[2K\x1b[1G  ')).toBe('');
    expect(cleanGitOutput('a\tb\x00c\x7f')).toBe('a\tbc');
    expect(printablePath('docs/Design  notes/Read me.md')).toBe('docs/Design  notes/Read me.md');
    expect(printablePath('odd\nname\t.txt')).toBe('odd\\nname\\t.txt');
    expect(printablePath('bell\x07.txt')).toBe('bell\\x07.txt');
  });
});

// ---- change rows ---------------------------------------------------------------------------------------------------------

describe('renames and unusual paths render on one line', () => {
  it('keeps spaces (including doubled ones) and escapes control characters', () => {
    render(<ChangeRow file={change('docs/Design  notes/Read me.md', { status: '?' })} />);
    const row = screen.getByRole('button');
    const raw = { normalizer: (t: string) => t };
    expect(within(row).getByText('docs/Design  notes/', raw).className).toContain('truncate');
    expect(within(row).getByText('Read me.md', raw)).toBeTruthy();
    expect(row.querySelector('.whitespace-pre')).toBeTruthy();
    expect(row.getAttribute('data-path')).toBe('docs/Design  notes/Read me.md');
    cleanup();
    render(<ChangeRow file={change('logs/odd\nname.txt')} />);
    const odd = screen.getByRole('button');
    expect(within(odd).getByText('odd\\nname.txt')).toBeTruthy();
    expect(odd.textContent).not.toContain('\n');
  });

  it('a rename shows the new path with an R tile, the origin in the tooltip and in the diff drawer', async () => {
    const renamed = change('src/screens/Carer Home.tsx', { status: 'R', oldPath: 'src/legacy/CarerHome.tsx', staged: true });
    vi.spyOn(api.git, 'status').mockResolvedValue(status([renamed, change('package.json')]));
    const diff = vi.spyOn(api.git, 'diff').mockResolvedValue({ path: renamed.path, patch: 'diff --git a/x b/y\n@@ -1,1 +1,1 @@\n-a\n+b', truncated: false, binary: false });
    wrap(<RightPanel conversationId={CONV} />);
    const panel = await screen.findByTestId('changes-panel');
    const name = await within(panel).findByText('Carer Home.tsx');
    const row = name.closest('button')!;
    expect(row.getAttribute('title')).toBe('src/screens/Carer Home.tsx\nRenamed from src/legacy/CarerHome.tsx\nStaged');
    expect(within(row).getByText('Renamed')).toBeTruthy();   // sr-only label of the R tile
    fireEvent.click(row);
    const drawer = await screen.findByTestId('diff-drawer');
    expect(drawer.textContent).toContain('Renamed from src/legacy/CarerHome.tsx');
    await waitFor(() => expect(diff).toHaveBeenCalledWith(HARBOR, 'src/screens/Carer Home.tsx', undefined));
  });
});

// ---- long lists ----------------------------------------------------------------------------------------------------------

describe('huge change lists are virtualised', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => change(`node_modules/pkg-${String(i).padStart(4, '0')}/index.js`, { status: '?', additions: 1, deletions: 0 }));

  it('visibleChangeRange: overscan, bounds, unmeasured viewport, bad input', () => {
    expect(visibleChangeRange(0, 330, 5000, 5)).toEqual({ start: 0, end: 15 });
    expect(visibleChangeRange(33 * 100, 330, 5000, 5)).toEqual({ start: 95, end: 115 });
    expect(visibleChangeRange(10_000_000, 330, 5000, 5)).toEqual({ start: 4995, end: 5000 });
    expect(visibleChangeRange(-50, 0, 3, 5)).toEqual({ start: 0, end: 3 });
    expect(visibleChangeRange(Number.NaN, 330, 5000, 0)).toEqual({ start: 0, end: 10 });
    expect(visibleChangeRange(0, 330, 0)).toEqual({ start: 0, end: 0 });
  });

  it('renders a window of 5000 rows, follows scrolling, and keyboard End / Home reach unrendered rows', async () => {
    const files = many(5000);
    vi.spyOn(api.git, 'status').mockResolvedValue(status(files));
    wrap(<RightPanel conversationId={CONV} />);
    const panel = await screen.findByTestId('changes-panel');
    await waitFor(() => expect(within(panel).getAllByRole('listitem').length).toBeGreaterThan(0));
    const items = () => within(panel).getAllByRole('listitem');
    expect(items().length).toBeLessThan(80);
    expect(items()[0]!.getAttribute('aria-setsize')).toBe('5000');
    expect(screen.getByRole('button', { name: 'Commit 5000 files' })).toBeTruthy();
    const list = within(panel).getByRole('list');
    const scroller = screen.getByTestId('changes-list');
    // Total height is kept: rendered rows + spacers = 5000 rows.
    const rendered = items().length;
    expect(parseInt(list.style.paddingTop || '0', 10) + rendered * CHANGE_ROW_PITCH + parseInt(list.style.paddingBottom, 10) - 8).toBe(5000 * CHANGE_ROW_PITCH);

    act(() => {
      scroller.scrollTop = 2500 * CHANGE_ROW_PITCH;
      fireEvent.scroll(scroller);
    });
    expect(items()[0]!.getAttribute('aria-posinset')).not.toBe('1');
    expect(within(list).getAllByRole('button').some((b) => b.dataset.path === files[2500]!.path)).toBe(true);

    const firstVisible = within(list).getAllByRole('button').find((b) => b.dataset.path === files[2500]!.path)!;
    firstVisible.focus();
    fireEvent.keyDown(firstVisible, { key: 'End' });
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.path).toBe(files[4999]!.path));
    expect(scroller.scrollTop).toBeGreaterThan(4900 * CHANGE_ROW_PITCH);
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.path).toBe(files[0]!.path));
    expect(scroller.scrollTop).toBe(0);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });   // stays on the first row
    expect((document.activeElement as HTMLElement).dataset.path).toBe(files[0]!.path);
  });

  it('the diff drawer walks past the rendered window with Next file', async () => {
    const files = many(400);
    vi.spyOn(api.git, 'status').mockResolvedValue(status(files));
    vi.spyOn(api.git, 'diff').mockImplementation(async (_cwd, path) => ({ path, patch: '', truncated: false, binary: false }));
    wrap(<RightPanel conversationId={CONV} />);
    const panel = await screen.findByTestId('changes-panel');
    await waitFor(() => expect(within(panel).getAllByRole('listitem').length).toBeGreaterThan(0));
    const scroller = screen.getByTestId('changes-list');
    act(() => {
      scroller.scrollTop = 399 * CHANGE_ROW_PITCH;
      fireEvent.scroll(scroller);
    });
    const last = within(panel).getAllByRole('button').find((b) => b.dataset.path === files[399]!.path)!;
    fireEvent.click(last);
    const drawer = await screen.findByTestId('diff-drawer');
    expect(within(drawer).getByRole('button', { name: 'Next file' })).toHaveProperty('disabled', true);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Previous file' }));
    await waitFor(() => expect(screen.getByTestId('diff-drawer').getAttribute('aria-label')).toBe(`Diff of ${files[398]!.path}`));
    // Jump to the top through the list and back down with the drawer.
    act(() => {
      scroller.scrollTop = 0;
      fireEvent.scroll(scroller);
    });
    expect(within(panel).getAllByRole('button').some((b) => b.dataset.path === files[398]!.path)).toBe(false);
    fireEvent.click(within(screen.getByTestId('diff-drawer')).getByRole('button', { name: 'Next file' }));
    await waitFor(() => expect(screen.getByTestId('diff-drawer').getAttribute('aria-label')).toBe(`Diff of ${files[399]!.path}`));
    expect(within(panel).getAllByRole('button').some((b) => b.dataset.path === files[399]!.path)).toBe(true);
  });
});

// ---- terminal ------------------------------------------------------------------------------------------------------------

describe('terminal focus, lifecycle and fit guards', () => {
  it('the dock never takes focus when it opens a shell by itself; the Terminal tab does', async () => {
    wrap(<TerminalView conversationId={CONV} kind="shell" variant="dock" />);
    await waitFor(() => expect(xterm.FakeTerminal.instances).toHaveLength(1));
    await frame();
    await frame();
    expect(xterm.FakeTerminal.instances[0]!.focused).toBe(0);
    cleanup();

    wrap(<TerminalView conversationId={CONV} kind="shell" variant="tab" />);   // the shell from the dock is still running
    await waitFor(() => expect(screen.getByTestId('terminal-tab').querySelector('[data-testid="terminal-host"] div')).toBeTruthy());
    await frame();
    expect(xterm.FakeTerminal.instances).toHaveLength(1);
    expect(xterm.FakeTerminal.instances[0]!.focused).toBeGreaterThan(0);
    expect(api.terminal.open).toHaveBeenCalledTimes(1);
  });

  it('opens a shell for a new conversation when the same view is re-rendered with another conversationId', async () => {
    const { rerender } = wrap(<TerminalView conversationId={CONV} kind="shell" variant="dock" />);
    await waitFor(() => expect(api.terminal.open).toHaveBeenCalledWith(CONV, expect.anything()));
    rerender(<TooltipProvider><TerminalView conversationId={CONV_2} kind="shell" variant="dock" /><Toaster /></TooltipProvider>);
    await waitFor(() => expect(api.terminal.open).toHaveBeenCalledWith(CONV_2, expect.anything()));
    expect(screen.queryByText('No terminal running')).toBeNull();
  });

  it('unmount keeps the xterm (detached); close disposes it; closeAll disposes every tab', async () => {
    const view = wrap(<TerminalView conversationId={CONV} kind="shell" variant="tab" />);
    await waitFor(() => expect(xterm.FakeTerminal.instances).toHaveLength(1));
    const term = xterm.FakeTerminal.instances[0]!;
    const key = useTerminalStore.getState().groups[CONV]!.active!;
    view.unmount();
    expect(term.disposed).toBe(false);
    expect(term.element!.isConnected).toBe(false);
    expect(hasScreen(key)).toBe(true);
    // Output while no view is mounted still reaches the same xterm (scrollback survives ⌘J / tab switches).
    act(() => emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-1', data: 'while hidden' }));
    expect(term.writes).toContain('while hidden');

    await act(async () => { await useTerminalStore.getState().open(CONV); });
    await act(async () => { await useTerminalStore.getState().closeAll(CONV); });
    expect(term.disposed).toBe(true);
    expect(hasScreen(key)).toBe(false);
    expect(api.terminal.close).toHaveBeenCalledWith('pty-1');
    expect(api.terminal.close).toHaveBeenCalledWith('pty-2');
    expect(useTerminalStore.getState().groups[CONV]).toBeUndefined();
  });

  it('a session closed before its view mounts never creates an xterm', async () => {
    const key = await useTerminalStore.getState().open(CONV);
    await useTerminalStore.getState().close(key);
    const host = document.body.appendChild(document.createElement('div'));
    const mounted = mountTerminal(key, host);
    expect(xterm.FakeTerminal.instances).toHaveLength(0);
    expect(host.childElementCount).toBe(0);
    mounted.fit();
    mounted.detach();
    host.remove();
  });

  it('fit: skipped at size 0 and for a host that lost the wrapper; a throwing fit is safe; a real size reaches the pty', async () => {
    const key = await useTerminalStore.getState().open(CONV, 'shell', { cols: 80, rows: 24 });
    const size = (el: HTMLElement, w: number, h: number) => {
      Object.defineProperty(el, 'clientWidth', { configurable: true, value: w });
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: h });
    };
    const dock = document.body.appendChild(document.createElement('div'));
    const tab = document.body.appendChild(document.createElement('div'));
    size(dock, 0, 0);
    const inDock = mountTerminal(key, dock);
    inDock.fit();
    expect(xterm.FakeFit.fits).toBe(0);
    expect(api.terminal.resize).not.toHaveBeenCalled();
    expect(terminalSize(key)).toEqual({ cols: 80, rows: 24 });

    size(dock, 360, 300);
    xterm.FakeFit.throwNext = true;
    expect(() => inDock.fit()).not.toThrow();
    expect(api.terminal.resize).not.toHaveBeenCalled();
    inDock.fit();
    expect(api.terminal.resize).toHaveBeenCalledWith('pty-1', 97, 31);

    size(tab, 900, 600);
    const inTab = mountTerminal(key, tab);
    const fits = xterm.FakeFit.fits;
    inDock.fit();   // the dock's late ResizeObserver frame: the wrapper lives in the tab now
    expect(xterm.FakeFit.fits).toBe(fits);
    inDock.detach();
    expect(tab.contains(xterm.FakeTerminal.instances[0]!.element!)).toBe(true);
    inTab.detach();
    dock.remove();
    tab.remove();
  });

  it('refits on panel resize (ResizeObserver, one fit per frame) and disconnects the observer on unmount', async () => {
    const observers: { cb: () => void; targets: Element[]; disconnected: boolean }[] = [];
    class FakeResizeObserver {
      rec: { cb: () => void; targets: Element[]; disconnected: boolean };
      constructor(cb: () => void) {
        this.rec = { cb, targets: [], disconnected: false };
        observers.push(this.rec);
      }
      observe(el: Element) {
        this.rec.targets.push(el);
      }
      unobserve() {}
      disconnect() {
        this.rec.disconnected = true;
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    try {
      const view = wrap(<TerminalView conversationId={CONV} kind="shell" variant="tab" />);
      await waitFor(() => expect(xterm.FakeTerminal.instances).toHaveLength(1));
      await waitFor(() => expect(useTerminalStore.getState().sessions[useTerminalStore.getState().groups[CONV]!.active!]?.status).toBe('running'));
      const host = screen.getByTestId('terminal-host');
      const ro = observers.find((o) => o.targets.includes(host))!;
      expect(ro).toBeTruthy();
      Object.defineProperty(host, 'clientWidth', { configurable: true, value: 900 });
      Object.defineProperty(host, 'clientHeight', { configurable: true, value: 500 });
      const before = xterm.FakeFit.fits;
      ro.cb();
      ro.cb();
      ro.cb();
      await frame();
      expect(xterm.FakeFit.fits).toBe(before + 1);
      expect(api.terminal.resize).toHaveBeenCalledWith('pty-1', 97, 31);
      // Collapsing the panel to 0 height: no fit, the pty keeps its size.
      Object.defineProperty(host, 'clientHeight', { configurable: true, value: 0 });
      ro.cb();
      await frame();
      expect(xterm.FakeFit.fits).toBe(before + 1);
      expect(api.terminal.resize).toHaveBeenCalledTimes(1);
      view.unmount();
      expect(ro.disconnected).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('pagehide closes every live pty (a reload must not leave a claude terminal holding the session)', async () => {
    const shell = await useTerminalStore.getState().open(CONV);
    await useTerminalStore.getState().open(CONV, 'claude');
    const exited = await useTerminalStore.getState().open(CONV_2);
    emitLocalMuxEvent({ type: 'terminal.exit', terminalId: 'pty-3', exitCode: 0 });
    expect(useTerminalStore.getState().sessions[exited]?.status).toBe('exited');
    expect(useTerminalStore.getState().sessions[shell]?.status).toBe('running');
    window.dispatchEvent(new Event('pagehide'));
    expect(vi.mocked(api.terminal.close).mock.calls.map((c) => c[0]).sort()).toEqual(['pty-1', 'pty-2']);
  });
});
