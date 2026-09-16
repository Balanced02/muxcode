// @vitest-environment jsdom
// Sidebar (DESIGN §0 R1): status marks per row, ⌘F search across projects, inline rename (Enter saves via conversations.rename,
// Esc cancels), "Show N more", selection routing and the row context menu.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '@shared/models';
import { Sidebar } from '../../../../src/renderer/src/components/sidebar/Sidebar';
import { api } from '../../../../src/renderer/src/lib/api';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { seedStores, stubDom, tick } from './fixtures';

beforeAll(stubDom);
beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = '#/home';
  seedStores();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const row = (id: string) => document.querySelector<HTMLElement>(`[data-session-row="${id}"]`);
const mark = (id: string) => row(id)?.querySelector('[data-mark]')?.getAttribute('data-mark');
const visibleTitles = () => [...document.querySelectorAll<HTMLElement>('[data-session-row] [data-session-title]')].map((el) => el.textContent);

describe('status marks', () => {
  it('shows the R1 mark for each session state with an accessible label', () => {
    render(<Sidebar />);
    expect(mark('conv-carer-home')).toBe('limited');
    expect(mark('conv-availability')).toBe('awaiting');
    expect(mark('conv-repeat-rules')).toBe('running');
    expect(mark('conv-routine-editor')).toBe('idle');
    expect(within(row('conv-carer-home')!).getByRole('img', { name: 'Limited' })).toBeTruthy();
    expect(within(row('conv-repeat-rules')!).getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(row('conv-availability')!.getAttribute('aria-label')).toContain('Awaiting you');
  });

  it('an idle worktree session gets the purple branch mark; running rows pulse', () => {
    const s = useProjectsStore.getState();
    useProjectsStore.setState({
      summaries: s.summaries.map((x): SessionSummary =>
        x.conversation.id === 'conv-availability' ? { ...x, status: 'idle', live: undefined } : x),
    });
    render(<Sidebar />);
    expect(mark('conv-availability')).toBe('worktree');
    expect(row('conv-availability')!.querySelector('[data-mark] svg')!.getAttribute('class')).toContain('text-purple');
    expect(row('conv-repeat-rules')!.querySelector('[data-mark] span')!.className).toContain('animate-shimmer');
  });

  it('shows the account monogram and swaps in the relative time', () => {
    render(<Sidebar />);
    const r = row('conv-carer-home')!;
    expect(r.querySelector('[data-monogram]')!.textContent).toBe('CW');
    const time = [...r.querySelectorAll('span[aria-hidden]')].find((el) => /\d+m|now/.test(el.textContent ?? ''));
    expect(time!.className).toContain('group-hover/row:inline');
  });
});

describe('search', () => {
  it('filters sessions across projects and restores them when cleared', () => {
    render(<Sidebar />);
    expect(visibleTitles()).toHaveLength(10);
    const input = screen.getByRole('textbox', { name: 'Search sessions' });
    fireEvent.change(input, { target: { value: 'repeat' } });
    expect(visibleTitles()).toEqual(['Weekly repeat rules']);
    expect(screen.queryByRole('region', { name: 'Harbor' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Tempo' })).toBeTruthy();

    fireEvent.change(input, { target: { value: 'harbor' } });
    expect(visibleTitles()).toHaveLength(4);

    fireEvent.change(input, { target: { value: 'no such session' } });
    expect(visibleTitles()).toHaveLength(0);
    expect(screen.getByRole('status').textContent).toContain('No sessions match');

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(visibleTitles()).toHaveLength(10);
  });

  it('matches the account alias and ⌘F focuses the field', () => {
    render(<Sidebar />);
    act(() => useUiStore.getState().focusSearch());
    const input = screen.getByRole('textbox', { name: 'Search sessions' });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'claude-client' } });
    expect(visibleTitles().sort()).toEqual(['Expo SDK bump', 'Onboarding copy pass', 'PR review and merge']);
  });

  it('collapsing a group hides its rows, but search still shows matches in it', () => {
    render(<Sidebar />);
    fireEvent.click(within(screen.getByRole('region', { name: 'Harbor' })).getByRole('button', { name: 'Harbor', expanded: true }));
    expect(row('conv-carer-home')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search sessions' }), { target: { value: 'carer' } });
    expect(row('conv-carer-home')).not.toBeNull();
  });
});

describe('rename', () => {
  it('double-click → Enter saves through conversations.rename', async () => {
    const rename = vi.spyOn(api.conversations, 'rename').mockImplementation(async (id, title) => {
      const c = useProjectsStore.getState().summaries.find((s) => s.conversation.id === id)!.conversation;
      return { ...c, title };
    });
    render(<Sidebar />);
    fireEvent.doubleClick(row('conv-routine-editor')!);
    const input = screen.getByRole('textbox', { name: 'Session title' }) as HTMLInputElement;
    expect(input.value).toBe('Routine editor work');
    fireEvent.change(input, { target: { value: '  Routine   editor polish ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(tick);
    expect(rename).toHaveBeenCalledWith('conv-routine-editor', 'Routine editor polish');
    expect(row('conv-routine-editor')!.textContent).toContain('Routine editor polish');
  });

  it('Esc cancels without calling the API; F2 also starts a rename', async () => {
    const rename = vi.spyOn(api.conversations, 'rename');
    render(<Sidebar />);
    fireEvent.keyDown(row('conv-routine-editor')!, { key: 'F2' });
    const input = screen.getByRole('textbox', { name: 'Session title' });
    fireEvent.change(input, { target: { value: 'Something else' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    await act(tick);
    expect(rename).not.toHaveBeenCalled();
    expect(row('conv-routine-editor')!.textContent).toContain('Routine editor work');
  });

  it('restores the old title and shows a notice when the rename fails', async () => {
    vi.spyOn(api.conversations, 'rename').mockRejectedValue(new Error('disk full'));
    render(<Sidebar />);
    fireEvent.doubleClick(row('conv-routine-editor')!);
    const input = screen.getByRole('textbox', { name: 'Session title' });
    fireEvent.change(input, { target: { value: 'New name' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(tick);
    await act(tick);
    expect(row('conv-routine-editor')!.textContent).toContain('Routine editor work');
    const { useAppStore } = await import('../../../../src/renderer/src/state/appStore');
    expect(useAppStore.getState().notices.at(-1)?.message).toBe("Couldn't rename the session");
  });
});

describe('groups and navigation', () => {
  it('shows 8 sessions per group, then "Show N more"', () => {
    const s = useProjectsStore.getState();
    const base = s.summaries.find((x) => x.conversation.projectId === 'proj-nimbus')!;
    const extra = Array.from({ length: 10 }, (_, i): SessionSummary => ({
      ...base, conversation: { ...base.conversation, id: `conv-extra-${i}`, title: `Extra ${i}`, updatedAt: base.conversation.updatedAt - i - 1 },
    }));
    useProjectsStore.setState({ summaries: [...s.summaries, ...extra] });
    render(<Sidebar />);
    const nimbus = screen.getByRole('region', { name: 'Nimbus API' });
    expect(within(nimbus).getAllByRole('listitem')).toHaveLength(8);
    fireEvent.click(within(nimbus).getByRole('button', { name: 'Show 3 more' }));
    expect(within(nimbus).getAllByRole('listitem')).toHaveLength(11);
    fireEvent.click(within(nimbus).getByRole('button', { name: 'Show less' }));
    expect(within(nimbus).getAllByRole('listitem')).toHaveLength(8);
  });

  it('selecting a row routes to #/s/<id> and the route marks it selected', () => {
    const { rerender } = render(<Sidebar />);
    fireEvent.click(row('conv-repeat-rules')!);
    expect(window.location.hash).toBe('#/s/conv-repeat-rules');
    act(() => useUiStore.setState({ route: { name: 'session', conversationId: 'conv-repeat-rules', tab: 'chat' } }));
    rerender(<Sidebar />);
    expect(row('conv-repeat-rules')!.getAttribute('aria-current')).toBe('page');
    expect(row('conv-repeat-rules')!.className).toContain('bg-chrome-selected');   // surface-3 in dark (DESIGN §2 chrome tokens)
  });

  it('New session opens the popover for the most recent project; the group + targets its project', () => {
    render(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'New session' }));
    expect(useUiStore.getState().newSession).toEqual({ projectId: 'proj-tempo' });   // Weekly repeat rules is the newest session
    act(() => useUiStore.getState().closeNewSession());
    fireEvent.click(screen.getByRole('button', { name: 'New session in Lumen Studio' }));
    expect(useUiStore.getState().newSession).toEqual({ projectId: 'proj-lumen' });
  });

  it('right-click opens the session menu with the R1 actions; Copy resume command uses conversations.terminalCommand', async () => {
    const command = vi.spyOn(api.conversations, 'terminalCommand').mockResolvedValue("cd '/Users/alex/Projects/harbor' && claude --resume x");
    const copy = vi.spyOn(api.app, 'copyText').mockResolvedValue();
    render(<Sidebar />);
    fireEvent.contextMenu(row('conv-carer-home')!, { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: 'Session actions' });
    const labels = within(menu).getAllByRole('menuitem').map((el) => el.textContent?.replace(/F2|⌘⇧A/g, '').trim());
    expect(labels).toEqual(['Rename', 'Switch account…', 'Open in terminal', 'Copy resume command', 'Archive', 'Remove from MuxCode']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Copy resume command/ }));
    await act(tick);
    expect(command).toHaveBeenCalledWith('conv-carer-home');
    expect(copy).toHaveBeenCalledWith("cd '/Users/alex/Projects/harbor' && claude --resume x");
  });

  it('Remove worktree… lists the changed and ignored files it deletes and removes with force only after that confirmation', async () => {
    const preview = vi.spyOn(api.git, 'previewRemoveWorktree').mockResolvedValue({
      path: '/Users/alex/.muxcode/worktrees/harbor/session-availability-sync', branch: 'session/availability-sync',
      changedFiles: ['src/sync.ts'], ignoredFiles: ['.env.local', 'node_modules/'], ignoredTruncated: false,
    });
    const remove = vi.spyOn(api.git, 'removeWorktree').mockResolvedValue();
    render(<Sidebar />);
    fireEvent.contextMenu(row('conv-carer-home')!, { clientX: 100, clientY: 100 });
    let menu = await screen.findByRole('menu', { name: 'Session actions' });
    expect(within(menu).queryByRole('menuitem', { name: /Remove worktree/ })).toBeNull();   // no worktree: no action
    fireEvent.keyDown(menu, { key: 'Escape' });
    await act(tick);

    fireEvent.contextMenu(row('conv-availability')!, { clientX: 100, clientY: 100 });
    menu = await screen.findByRole('menu', { name: 'Session actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Remove worktree/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove this worktree?' });
    await act(tick);
    expect(preview).toHaveBeenCalledWith('conv-availability');
    expect(within(dialog).getByRole('region', { name: 'Uncommitted changes that are lost' }).textContent).toContain('src/sync.ts');
    const ignored = within(dialog).getByRole('region', { name: 'Ignored files that are deleted too' });
    expect(within(ignored).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['.env.local', 'node_modules/']);
    expect(dialog.textContent).toContain('session/availability-sync');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete files and remove' }));
    await act(tick);
    // force carries the lists the user just reviewed: main deletes nothing else
    expect(remove).toHaveBeenCalledWith('conv-availability', {
      force: true, expected: { changedFiles: ['src/sync.ts'], ignoredFiles: ['.env.local', 'node_modules/'], ignoredTruncated: false },
    });

    // a clean worktree is removed without force
    preview.mockResolvedValue({ path: '/Users/alex/.muxcode/worktrees/harbor/session-availability-sync', branch: 'session/availability-sync', changedFiles: [], ignoredFiles: [], ignoredTruncated: false });
    await act(tick);
    fireEvent.contextMenu(row('conv-availability')!, { clientX: 100, clientY: 100 });
    menu = await screen.findByRole('menu', { name: 'Session actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Remove worktree/ }));
    const clean = await screen.findByRole('dialog', { name: 'Remove this worktree?' });
    await act(tick);
    expect(clean.textContent).toContain('It has no changed or ignored files.');
    fireEvent.click(within(clean).getByRole('button', { name: 'Remove worktree' }));
    await act(tick);
    expect(remove).toHaveBeenLastCalledWith('conv-availability', { force: false });
  });

  it('Remove worktree… refused because the worktree changed: the error shows, the lists load again and the next confirm sends the new lists', async () => {
    const base = { path: '/Users/alex/.muxcode/worktrees/harbor/session-availability-sync', branch: 'session/availability-sync', ignoredFiles: [], ignoredTruncated: false };
    const preview = vi.spyOn(api.git, 'previewRemoveWorktree').mockResolvedValue({ ...base, changedFiles: ['src/sync.ts'] });
    const remove = vi.spyOn(api.git, 'removeWorktree')
      .mockRejectedValueOnce(new Error('The worktree changed since you reviewed it (src/late.ts). Review the list again before removing it.'))
      .mockResolvedValue();
    render(<Sidebar />);
    fireEvent.contextMenu(row('conv-availability')!, { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: 'Session actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Remove worktree/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove this worktree?' });
    await act(tick);
    preview.mockResolvedValue({ ...base, changedFiles: ['src/late.ts', 'src/sync.ts'] });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete files and remove' }));
    await act(tick);
    await act(tick);
    expect(dialog.textContent).toContain('changed since you reviewed it');
    expect(preview).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByRole('region', { name: 'Uncommitted changes that are lost' }).textContent).toContain('src/late.ts');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete files and remove' }));
    await act(tick);
    expect(remove).toHaveBeenLastCalledWith('conv-availability', {
      force: true, expected: { changedFiles: ['src/late.ts', 'src/sync.ts'], ignoredFiles: [], ignoredTruncated: false },
    });
  });

  it('footer rows route to Accounts, Mission Control and Settings', () => {
    render(<Sidebar />);
    expect(screen.getByRole('button', { name: /Accounts/ }).textContent).toContain('4');
    fireEvent.click(screen.getByRole('button', { name: /Mission Control/ }));
    expect(window.location.hash).toBe('#/mission');
    fireEvent.click(screen.getByRole('button', { name: /Settings/ }));
    expect(window.location.hash).toBe('#/settings');
  });
});
