// @vitest-environment jsdom
// Right panel components against the mock backend (xterm mocked): change rows, commit box enable/disable + toasts + hook errors,
// diff drawer, the terminal dock / tab (auto-open, output, exit + Reopen, limit banner, dock/tab ownership) and ⌘J collapse.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitFileChange, GitStatus } from '@shared/models';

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
    private dataCb?: (d: string) => void;
    constructor(o: Record<string, unknown>) {
      this.options = { ...o };
      FakeTerminal.instances.push(this);
    }
    loadAddon(a: { activate?(t: unknown): void }) {
      a.activate?.(this);
    }
    onData(cb: (d: string) => void) {
      this.dataCb = cb;
      return { dispose() {} };
    }
    type(d: string) {
      this.dataCb?.(d);
    }
    open(el: HTMLElement) {
      this.element = document.createElement('div');
      this.element.className = 'xterm';
      el.appendChild(this.element);
    }
    write(d: string) {
      this.writes.push(d);
    }
    focus() {
      this.focused++;
    }
    resize(c: number, r: number) {
      this.cols = c;
      this.rows = r;
    }
    dispose() {
      this.disposed = true;
    }
  }
  class FakeFit {
    activate() {}
    fit() {}
    proposeDimensions() {
      return undefined;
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
import { CommitBox } from '../../../../src/renderer/src/components/panels/CommitBox';
import { RightPanel } from '../../../../src/renderer/src/components/panels/RightPanel';
import { TerminalView } from '../../../../src/renderer/src/components/terminal/TerminalView';
import { Toaster } from '../../../../src/renderer/src/components/ui/Toaster';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { resetGitStoreForTests, sumChanges, useGitStore } from '../../../../src/renderer/src/state/gitStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { resetTerminalStoreForTests, useTerminalStore } from '../../../../src/renderer/src/state/terminalStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';

const CONV = 'conv-carer-home';
const HARBOR = '/Users/alex/Projects/harbor';

const wrap = (el: ReactElement) => render(<TooltipProvider>{el}<Toaster /></TooltipProvider>);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await Promise.all([useProjectsStore.getState().load(), useAccountsStore.getState().load(), useAppStore.getState().load()]);
});

let ids = 0;
const realNavigate = useUiStore.getState().navigate;
beforeEach(() => {
  resetGitStoreForTests();
  resetTerminalStoreForTests();
  xterm.FakeTerminal.instances = [];
  ids = 0;
  vi.spyOn(api.terminal, 'open').mockImplementation(async () => ({ terminalId: `pty-${++ids}` }));
  vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
  useUiStore.setState({ terminalOpen: true, switcher: null, navigate: realNavigate });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetTerminalStoreForTests();
  resetGitStoreForTests();
  for (const n of useAppStore.getState().notices) useAppStore.getState().dismissNotice(n.id);
});

const change = (path: string, o: Partial<GitFileChange> = {}): GitFileChange => ({ path, status: 'M', staged: false, unstaged: !o.staged, additions: 18, deletions: 4, ...o });
const status = (files: GitFileChange[]): GitStatus => ({ isRepo: true, root: HARBOR, branch: 'feature/carer-home', ahead: 0, behind: 0, files, ...sumChanges(files) });

describe('ChangeRow', () => {
  it('renders the status tile, the dim directory + bright file name, and the stats', () => {
    render(<ChangeRow file={change('src/screens/CarerHome.tsx')} />);
    const row = screen.getByRole('button');
    expect(row.textContent).toBe('MModifiedsrc/screens/CarerHome.tsx+18−4');
    expect(within(row).getByText('src/screens/').className).toContain('text-text-4');
    expect(within(row).getByText('CarerHome.tsx').className).not.toContain('text-text-4');
    expect(within(row).getByText('+18').className).toContain('text-success');
    expect(within(row).getByText('−4').className).toContain('text-error');
  });

  it('omits the directory for root files and zero sides of the stats; marks the selected row', () => {
    render(<ChangeRow file={change('package.json', { status: 'A', additions: 41, deletions: 0 })} selected />);
    const row = screen.getByRole('button');
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(within(row).getByText('package.json').className).toContain('text-text');
    expect(within(row).queryByText(/−/)).toBeNull();
    expect(within(row).getByText('A').parentElement?.className).toContain('text-success');
  });
});

describe('CommitBox', () => {
  it('offers the session title without committing it by default, commits all changes with ⌘↵ and toasts the short sha', async () => {
    useGitStore.setState({ byCwd: { [HARBOR]: { status: status([change('a.ts'), change('b.ts')]), loadStatus: 'ready', refreshing: false, version: 1, committing: false } } });
    const commit = vi.spyOn(api.git, 'commit').mockResolvedValue({ ok: true, commit: 'a1b2c3d', summary: '[feature/carer-home a1b2c3d] x' });
    vi.spyOn(api.git, 'status').mockResolvedValue(status([]));
    wrap(<CommitBox cwd={HARBOR} status={status([change('a.ts'), change('b.ts')])} sessionTitle="Carer home layout pass" />);
    const field = screen.getByLabelText('Commit message') as HTMLTextAreaElement;
    // The title is a placeholder hint, not field text: one click on Commit can't commit the chat title.
    expect(field.value).toBe('');
    expect(field.placeholder).toBe('Carer home layout pass');
    const button = screen.getByRole('button', { name: 'Commit 2 files' });
    expect(button).toHaveProperty('disabled', true);
    fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
    await flush();
    expect(commit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Use session title' }));
    expect(field.value).toBe('Carer home layout pass');
    expect(screen.queryByRole('button', { name: 'Use session title' })).toBeNull();
    expect(button).toHaveProperty('disabled', false);
    fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
    await flush();
    expect(commit).toHaveBeenCalledWith(HARBOR, 'Carer home layout pass', ['a.ts', 'b.ts']);
    expect(await screen.findByText('Committed 2 files on feature/carer-home')).toBeTruthy();
    expect(screen.getByText(/a1b2c3d · Carer home layout pass/)).toBeTruthy();
  });

  it('a focusable box (Git tab) focuses its message on uiStore.focusCommitMessage(), once per request, also when it mounts after it', () => {
    const files = [change('a.ts')];
    act(() => useUiStore.getState().focusCommitMessage());   // palette "Commit changes" requests before the Git tab renders
    wrap(<><CommitBox cwd={HARBOR} status={status(files)} sessionTitle="Carer home layout pass" focusable /></>);
    const field = screen.getByLabelText('Commit message') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    field.blur();
    cleanup();
    wrap(<CommitBox cwd={HARBOR} status={status(files)} sessionTitle="Carer home layout pass" focusable />);
    expect(document.activeElement).not.toBe(screen.getByLabelText('Commit message'));   // an old request is not served twice
    act(() => useUiStore.getState().focusCommitMessage());
    expect(document.activeElement).toBe(screen.getByLabelText('Commit message'));
  });

  it('is disabled for an empty message and with nothing matching the filter', () => {
    const files = [change('a.ts', { staged: true })];
    wrap(<CommitBox cwd={HARBOR} status={status(files)} sessionTitle="New session" />);
    const field = screen.getByLabelText('Commit message') as HTMLTextAreaElement;
    expect(field.value).toBe('');
    expect(field.placeholder).toBe('Commit message');
    expect(screen.queryByRole('button', { name: 'Use session title' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Commit 1 file' })).toHaveProperty('disabled', true);
    fireEvent.change(field, { target: { value: 'fix: header row' } });
    expect(screen.getByRole('button', { name: 'Commit 1 file' })).toHaveProperty('disabled', false);
    act(() => useGitStore.getState().setFilter(HARBOR, 'unstaged'));
    expect(screen.getByRole('button', { name: 'Nothing to commit' })).toHaveProperty('disabled', true);
    act(() => useGitStore.getState().setFilter(HARBOR, 'staged'));
    expect(screen.getByRole('button', { name: 'Commit 1 file' })).toHaveProperty('disabled', false);
  });

  it('with the Staged filter commits exactly what is staged, and shows hook output when the commit fails', async () => {
    const files = [change('a.ts', { staged: true }), change('b.ts')];
    act(() => useGitStore.getState().setFilter(HARBOR, 'staged'));
    vi.spyOn(api.git, 'commit').mockResolvedValue({ ok: false, error: 'husky - pre-commit hook exited with code 1 (error)\n✖ eslint' });
    wrap(<CommitBox cwd={HARBOR} status={status(files)} sessionTitle="Carer home layout pass" />);
    fireEvent.change(screen.getByLabelText('Commit message'), { target: { value: 'Carer home layout pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit 1 file' }));
    await flush();
    expect(api.git.commit).toHaveBeenCalledWith(HARBOR, 'Carer home layout pass', undefined, { staged: true });
    const alert = await screen.findByTestId('commit-error');
    expect(alert.textContent).toContain('Commit failed');
    expect(alert.textContent).toContain('pre-commit hook exited with code 1');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss commit error' }));
    expect(screen.queryByTestId('commit-error')).toBeNull();
  });
});

describe('RightPanel', () => {
  it('lists the mock changes with the header count and totals, and opens / closes the diff drawer', async () => {
    wrap(<RightPanel conversationId={CONV} />);
    const panel = await screen.findByTestId('changes-panel');
    await waitFor(() => expect(within(panel).getAllByRole('listitem')).toHaveLength(9));
    const header = panel.querySelector('header')!;
    expect(header.textContent).toContain('Changes');
    expect(header.textContent).toContain('9');
    expect(header.textContent).toContain('+126 −14');
    expect(screen.getByRole('button', { name: 'Commit 9 files' })).toBeTruthy();

    fireEvent.click(within(panel).getByText('CarerHome.tsx', { selector: 'span' }).closest('button')!);
    const drawer = await screen.findByTestId('diff-drawer');
    await waitFor(() => expect(within(drawer).getAllByText('+').length).toBe(18));
    expect(drawer.getAttribute('aria-label')).toBe('Diff of src/screens/CarerHome.tsx');

    fireEvent.click(within(drawer).getByRole('button', { name: 'Next file' }));
    await waitFor(() => expect(screen.getByTestId('diff-drawer').getAttribute('aria-label')).toBe('Diff of src/components/ShiftCard.tsx'));

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('diff-drawer')).toBeNull();
  });

  it('opens the Git tab for a file from the drawer', async () => {
    const navigate = vi.fn();
    useUiStore.setState({ navigate });
    wrap(<RightPanel conversationId={CONV} />);
    const panel = await screen.findByTestId('changes-panel');
    await waitFor(() => expect(within(panel).getAllByRole('listitem')).toHaveLength(9));
    fireEvent.click(within(panel).getByText('package.json').closest('button')!);
    fireEvent.click(within(await screen.findByTestId('diff-drawer')).getByRole('button', { name: 'Open in Git tab' }));
    expect(navigate).toHaveBeenCalledWith({ name: 'session', conversationId: CONV, tab: 'git' }, { query: { file: 'package.json' } });
    expect(screen.queryByTestId('diff-drawer')).toBeNull();
  });

  it('refetches on git.changed and shows the clean state', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      wrap(<RightPanel conversationId={CONV} />);
      const panel = await screen.findByTestId('changes-panel');
      await waitFor(() => expect(within(panel).getAllByRole('listitem')).toHaveLength(9));
      const spy = vi.spyOn(api.git, 'status').mockResolvedValue(status([]));
      emitLocalMuxEvent({ type: 'git.changed', cwd: HARBOR });
      emitLocalMuxEvent({ type: 'git.changed', cwd: HARBOR });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(await within(panel).findByText('No changes')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Nothing to commit' })).toHaveProperty('disabled', true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('mounts the terminal dock, and ⌘J state collapses it to a bar that reopens it', async () => {
    wrap(<RightPanel conversationId={CONV} />);
    expect(await screen.findByTestId('terminal-dock')).toBeTruthy();
    await waitFor(() => expect(api.terminal.open).toHaveBeenCalledWith(CONV, expect.objectContaining({ kind: 'shell' })));
    act(() => useUiStore.getState().toggleTerminal());
    expect(screen.queryByTestId('terminal-dock')).toBeNull();
    const bar = screen.getByTestId('terminal-dock-collapsed');
    await waitFor(() => expect(bar.textContent).toContain('1 running'));
    fireEvent.click(bar);
    expect(await screen.findByTestId('terminal-dock')).toBeTruthy();
    expect(api.terminal.open).toHaveBeenCalledTimes(1);   // the shell kept running while hidden
  });
});

describe('ChangesPanel states', () => {
  it('shows an error with Try again when git.status fails, then the list', async () => {
    const spy = vi.spyOn(api.git, 'status').mockRejectedValueOnce(new Error("Error invoking remote method 'git:status': Error: git not found"));
    wrap(<RightPanel conversationId={CONV} />);
    const panel = await screen.findByTestId('changes-panel');
    expect(await within(panel).findByText("Couldn't read git status")).toBeTruthy();
    expect(within(panel).getByText('git not found')).toBeTruthy();
    expect(screen.queryByTestId('commit-box')).toBeNull();
    spy.mockResolvedValueOnce(status([change('src/a.ts')]));
    fireEvent.click(within(panel).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(panel).getAllByRole('listitem')).toHaveLength(1));
  });

  it('says when the cwd is not a repository and hides the commit box', async () => {
    vi.spyOn(api.git, 'status').mockResolvedValue({ isRepo: false, ahead: 0, behind: 0, files: [], additions: 0, deletions: 0 });
    wrap(<RightPanel conversationId={CONV} />);
    const panel = await screen.findByTestId('changes-panel');
    expect(await within(panel).findByText('Not a git repository')).toBeTruthy();
    expect(within(panel).getByText('~/Projects/harbor')).toBeTruthy();
    expect(screen.queryByTestId('commit-box')).toBeNull();
  });

  it('filters to staged changes from the header menu', async () => {
    vi.spyOn(api.git, 'status').mockResolvedValue(status([change('src/a.ts', { staged: true }), change('src/b.ts'), change('src/c.ts')]));
    wrap(<RightPanel conversationId={CONV} />);
    const panel = await screen.findByTestId('changes-panel');
    await waitFor(() => expect(within(panel).getAllByRole('listitem')).toHaveLength(3));
    act(() => useGitStore.getState().setFilter(HARBOR, 'staged'));
    expect(within(panel).getAllByRole('listitem')).toHaveLength(1);
    expect(within(panel).getByRole('button', { name: 'Filter: Staged' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Commit 1 file' })).toBeTruthy();
    act(() => useGitStore.getState().setFilter(HARBOR, 'all'));
  });
});

describe('RightPanel on the Git tab', () => {
  afterEach(() => useUiStore.setState({ route: { name: 'home' } }));

  it('shows no second commit box (the Git tab has its own); other tabs keep it', async () => {
    vi.spyOn(api.git, 'status').mockResolvedValue(status([change('src/a.ts'), change('src/b.ts')]));
    useUiStore.setState({ route: { name: 'session', conversationId: CONV, tab: 'git' } });
    wrap(<RightPanel conversationId={CONV} />);
    const panel = await screen.findByTestId('changes-panel');
    await waitFor(() => expect(within(panel).getAllByRole('listitem')).toHaveLength(2));
    expect(screen.queryByTestId('commit-box')).toBeNull();
    act(() => useUiStore.setState({ route: { name: 'session', conversationId: CONV, tab: 'chat' } }));
    expect(await screen.findByTestId('commit-box')).toBeTruthy();
  });
});

describe('RightPanel on the Terminal tab', () => {
  afterEach(() => useUiStore.setState({ route: { name: 'home' } }));

  it('steps the dock aside to a bar that moves the terminal back to the right panel', async () => {
    const navigate = vi.fn();
    useUiStore.setState({ route: { name: 'session', conversationId: CONV, tab: 'terminal' }, navigate });
    wrap(<RightPanel conversationId={CONV} />);
    await screen.findByTestId('changes-panel');
    expect(screen.queryByTestId('terminal-dock')).toBeNull();
    const bar = screen.getByTestId('terminal-dock-collapsed');
    expect(bar.textContent).toContain('In the Terminal tab');
    fireEvent.click(bar);
    expect(navigate).toHaveBeenCalledWith({ name: 'session', conversationId: CONV, tab: 'chat' });
    expect(useUiStore.getState().terminalOpen).toBe(true);
    expect(api.terminal.open).not.toHaveBeenCalled();
  });
});

describe('TerminalView', () => {
  it('auto-opens a shell, shows output, forwards input, and offers Reopen after exit', async () => {
    const write = vi.spyOn(api.terminal, 'write').mockResolvedValue(undefined);
    wrap(<TerminalView conversationId={CONV} kind="shell" variant="tab" />);
    const view = await screen.findByTestId('terminal-tab');
    await waitFor(() => expect(xterm.FakeTerminal.instances).toHaveLength(1));
    const term = xterm.FakeTerminal.instances[0]!;
    expect(term.options).toMatchObject({ fontSize: 11.5, fontFamily: expect.stringContaining('Geist Mono') });
    expect(within(view).getByText('zsh')).toBeTruthy();
    expect(within(view).getByText('harbor')).toBeTruthy();
    await waitFor(() => expect(useTerminalStore.getState().sessions[useTerminalStore.getState().groups[CONV]!.active!]?.status).toBe('running'));

    act(() => emitLocalMuxEvent({ type: 'terminal.data', terminalId: 'pty-1', data: '❯ ' }));
    expect(term.writes).toContain('❯ ');
    term.type('ls\r');
    expect(write).toHaveBeenCalledWith('pty-1', 'ls\r');

    act(() => emitLocalMuxEvent({ type: 'terminal.exit', terminalId: 'pty-1', exitCode: 130 }));
    expect(within(view).getByText('Process exited')).toBeTruthy();
    expect(within(view).getByText('code 130')).toBeTruthy();
    fireEvent.click(within(view).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(api.terminal.open).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(view).queryByText('Process exited')).toBeNull());
    expect(xterm.FakeTerminal.instances).toHaveLength(1);   // same xterm, scrollback kept
  });

  it("a command typed in: the line waits for the shell, then says what ↵ does; a shell that never got ready offers the command to copy", async () => {
    const copy = vi.spyOn(api.app, 'copyText').mockResolvedValue(undefined);
    const typed = { input: 'npm run dev', note: 'Typed in for “Start the dev server”. Press ↵ to run it; this terminal has no time limit.',
      waitNote: 'Typing in “Start the dev server” once the shell is ready…', failNote: "This shell never said it was ready, so “Start the dev server” wasn't typed in. Copy the command to run it here." };
    await act(() => useTerminalStore.getState().open(CONV, 'shell', { label: 'npm run dev', typed }));
    await act(() => useTerminalStore.getState().open(CONV, 'shell', { label: 'npm run dev', typed }));
    wrap(<TerminalView conversationId={CONV} kind="shell" variant="tab" />);
    const view = await screen.findByTestId('terminal-tab');
    expect(within(view).getByTestId('terminal-note').textContent).toBe(typed.waitNote);
    act(() => emitLocalMuxEvent({ type: 'terminal.typedIn', terminalId: 'pty-2', typed: false }));   // the active tab: the second
    const note = within(view).getByTestId('terminal-note');
    expect(note.textContent).toContain(typed.failNote);
    fireEvent.click(within(note).getByRole('button', { name: 'Copy the command' }));
    expect(copy).toHaveBeenCalledWith('npm run dev');
    act(() => useTerminalStore.getState().setActive(CONV, useTerminalStore.getState().groups[CONV]!.tabs[0]!));
    act(() => emitLocalMuxEvent({ type: 'terminal.typedIn', terminalId: 'pty-1', typed: true }));
    expect(within(view).getByTestId('terminal-note').textContent).toBe(typed.note);
    expect(within(view).queryByRole('button', { name: 'Copy the command' })).toBeNull();
  });

  it('claude kind: opens the TUI and shows the limit banner with Switch account', async () => {
    wrap(<TerminalView conversationId={CONV} kind="claude" variant="dock" />);
    await waitFor(() => expect(api.terminal.open).toHaveBeenCalledWith(CONV, expect.objectContaining({ kind: 'claude' })));
    await waitFor(() => expect(Object.values(useTerminalStore.getState().sessions)[0]?.status).toBe('running'));
    act(() =>
      emitLocalMuxEvent({
        type: 'terminal.limit', terminalId: 'pty-1', conversationId: CONV,
        block: { accountId: 'acc-claude-work', kind: 'five_hour', scope: 'account', resetsAt: Date.now() + 3_600_000, observedAt: Date.now() },
      }),
    );
    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain("claude-work isn't available for new requests");
    fireEvent.click(within(banner).getByRole('button', { name: 'Switch account' }));
    expect(useUiStore.getState().switcher).toEqual({ conversationId: CONV });
    fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the terminals in one view at a time: the Terminal tab wins, "Show here" moves them', async () => {
    wrap(
      <>
        <TerminalView conversationId={CONV} kind="shell" variant="dock" />
        <TerminalView conversationId={CONV} kind="shell" variant="tab" />
      </>,
    );
    const dock = await screen.findByTestId('terminal-dock');
    const tab = screen.getByTestId('terminal-tab');
    await waitFor(() => expect(within(tab).queryByTestId('terminal-host')).toBeTruthy());
    expect(within(dock).getByText('Terminal is open in the Terminal tab')).toBeTruthy();
    expect(api.terminal.open).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dock).getByRole('button', { name: 'Show here' }));
    await waitFor(() => expect(within(dock).queryByTestId('terminal-host')).toBeTruthy());
    expect(within(tab).getByText('Terminal is open in the right panel')).toBeTruthy();
    await flush();
    const term = xterm.FakeTerminal.instances[0]!;
    expect(within(dock).getByTestId('terminal-host').contains(term.element!)).toBe(true);
    expect(xterm.FakeTerminal.instances).toHaveLength(1);
  });

  it('new terminal + split from the header, closing a tab disposes its xterm', async () => {
    wrap(<TerminalView conversationId={CONV} kind="shell" variant="tab" />);
    const view = await screen.findByTestId('terminal-tab');
    await waitFor(() => expect(xterm.FakeTerminal.instances).toHaveLength(1));
    fireEvent.click(within(view).getByRole('button', { name: 'Split terminal' }));
    await waitFor(() => expect(within(view).getAllByTestId('terminal-host')).toHaveLength(2));
    await waitFor(() => expect(xterm.FakeTerminal.instances).toHaveLength(2));
    expect(within(view).getByRole('button', { name: 'Unsplit terminal' }).getAttribute('aria-pressed')).toBe('true');
    const tabs = within(view).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['zsh', 'zsh 2']);
    fireEvent.click(within(view).getByRole('button', { name: 'Close zsh 2' }));
    await waitFor(() => expect(within(view).getAllByTestId('terminal-host')).toHaveLength(1));
    expect(xterm.FakeTerminal.instances[1]!.disposed).toBe(true);
    expect(api.terminal.close).toHaveBeenCalledWith('pty-2');
  });
});
