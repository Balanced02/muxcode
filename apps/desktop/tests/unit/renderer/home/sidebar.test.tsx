// @vitest-environment jsdom
// Sidebar (DESIGN §0 R1): status marks per row, ⌘F search across projects, inline rename (Enter saves via conversations.rename,
// Esc cancels), "Show N more", selection routing and the row context menu.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoveConversationPreview, SessionSummary } from '@shared/models';
import { Sidebar } from '../../../../src/renderer/src/components/sidebar/Sidebar';
import { api } from '../../../../src/renderer/src/lib/api';
import type { RoutineView } from '@shared/routines';
import { MOCK_ROUTINE_CONVERSATION_ID, MOCK_ROUTINE_ID } from '../../../../src/renderer/src/mock/data';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useRoutinesStore } from '../../../../src/renderer/src/state/routinesStore';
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
    const labels = within(menu).getAllByRole('menuitem').map((el) =>
      el.textContent?.replace(el.querySelector('[data-menu-description]')?.textContent ?? '', '').replace(/F2|⌘⇧A|⌘⇧O/g, '').trim());
    // Open in New Window first (DESIGN §6.20; its tests are in windows/popOutTriggers), then the R1 actions.
    expect(labels).toEqual([
      'Open in New Window', 'Rename', 'Switch account…', 'Open in terminal', 'Copy resume command', 'Archive', 'Delete session and transcripts…',
    ]);
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Copy resume command/ }));
    await act(tick);
    expect(command).toHaveBeenCalledWith('conv-carer-home');
    expect(copy).toHaveBeenCalledWith("cd '/Users/alex/Projects/harbor' && claude --resume x");
  });

  const PROFILE = '/Users/alex/.claude/projects/-Users-alex-Projects-harbor';
  const WORK_PROFILE = '/Users/alex/.claude-work/projects/-Users-alex-Projects-harbor';
  const SID_A = '00000000-0000-4000-9000-000000000001';
  const SID_B = '00000000-0000-4000-9000-000000000002';
  const noticeMessage = async () => {
    const { useAppStore } = await import('../../../../src/renderer/src/state/appStore');
    return useAppStore.getState().notices.at(-1);
  };

  it('Delete session and transcripts… names every transcript, the file-history copies, the worktree and what is left behind', async () => {
    const full: RemoveConversationPreview = {
      transcripts: [
        { path: `${PROFILE}/${SID_A}.jsonl`, accountAlias: 'claude', sizeBytes: 184_311 },
        { path: `${WORK_PROFILE}/${SID_B}.jsonl`, accountAlias: 'claude-work', sizeBytes: 96_400 },
      ],
      fileHistory: [{ path: `/Users/alex/.claude/file-history/${SID_A}`, fileCount: 4 }],
      otherPaths: [`${PROFILE}/${SID_A}`, `${PROFILE}/${SID_A}.desktop-released.json`],
      worktree: {
        path: '/Users/alex/.muxcode/worktrees/harbor/session-availability-sync', branch: 'session/availability-sync',
        changedFiles: ['src/sync.ts'], ignoredFiles: ['.env.local', 'node_modules/'], ignoredTruncated: false,
      },
      blocked: [{ what: `${PROFILE}/shared.jsonl`, reason: 'another session in MuxCode still uses this transcript', kind: 'transcript' }],
    };
    let settle!: (p: RemoveConversationPreview) => void;
    const preview = vi.spyOn(api.conversations, 'previewRemove').mockReturnValue(new Promise<RemoveConversationPreview>((r) => { settle = r; }));
    const remove = vi.spyOn(api.conversations, 'remove').mockResolvedValue({
      removed: true, deleted: [`${PROFILE}/${SID_A}.jsonl`, `${WORK_PROFILE}/${SID_B}.jsonl`], worktreeRemoved: true, blocked: full.blocked,
    });
    render(<Sidebar />);
    fireEvent.contextMenu(row('conv-availability')!, { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: 'Session actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Delete session and transcripts/ }));
    const dialog = await screen.findByRole('dialog', { name: /Delete .Availability sync fix/ });
    expect(preview).toHaveBeenCalledWith('conv-availability');

    // nothing may be deleted before the owner can see what goes, and nothing may be claimed either
    const confirm = within(dialog).getByRole('button', { name: 'Delete permanently' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(dialog.textContent).not.toContain("can't be resumed");
    fireEvent.click(confirm);
    await act(tick);
    expect(remove).not.toHaveBeenCalled();

    await act(async () => settle(full));
    expect(confirm.disabled).toBe(false);
    const transcripts = within(dialog).getByRole('region', { name: 'Transcripts that are deleted' });
    expect(transcripts.textContent).toContain('2 files · 274 KB');
    const rows = within(transcripts).getAllByRole('listitem');
    expect(rows).toHaveLength(2);   // one per segment: every account handoff wrote its own transcript under its own profile
    expect(rows[0]!.textContent).toContain(`~/.claude/projects/-Users-alex-Projects-harbor/${SID_A}.jsonl`);
    expect(rows[0]!.textContent).toContain('claude');
    expect(rows[1]!.textContent).toContain('~/.claude-work/projects/');
    // the owner's own source files are named as such, never folded into "transcripts"
    const copies = within(dialog).getByRole('region', { name: 'Copies of your own files that are deleted' });
    expect(copies.textContent).toContain(`~/.claude/file-history/${SID_A}`);
    expect(copies.textContent).toContain('4 files');
    expect(dialog.textContent).toContain('file-history/');
    expect(within(dialog).getByRole('region', { name: 'Other files this session left in the profile' }).textContent).toContain('.desktop-released.json');
    expect(dialog.textContent).toContain("can't be undone");
    expect(dialog.textContent).toContain('session/availability-sync');
    expect(within(dialog).getByRole('region', { name: 'Uncommitted changes that are lost' }).textContent).toContain('src/sync.ts');
    expect(within(dialog).getByRole('region', { name: 'Ignored files that are deleted too' }).textContent).toContain('node_modules/');
    expect(within(dialog).getByRole('region', { name: 'Left behind' }).textContent).toContain('another session in MuxCode still uses this transcript');
    // a transcript that stays is a session that can still be opened: the dialog may not promise otherwise
    expect(dialog.textContent).not.toContain("can't be resumed");
    expect(dialog.textContent).toContain('still be resumed from a terminal');

    fireEvent.click(confirm);
    await act(tick);
    // the lists the owner reviewed travel with the confirm, so main can refuse a worktree that changed since
    expect(remove).toHaveBeenCalledWith('conv-availability', { transcripts: true, worktree: { expected: full.worktree } });
    expect(row('conv-availability')).toBeNull();
    // and the notice reports what really happened, not a fixed sentence
    const notice = await noticeMessage();
    expect(notice?.level).toBe('warn');
    expect(notice?.message).toBe('Removed “Availability sync fix”, but 1 file could not be deleted');
    expect(notice?.detail).toContain('another session in MuxCode still uses this transcript');
  });

  it('with nothing left behind the dialog makes the promise, and the notice counts what went', async () => {
    vi.spyOn(api.conversations, 'previewRemove').mockResolvedValue({
      transcripts: [{ path: `${PROFILE}/${SID_A}.jsonl`, accountAlias: 'claude', sizeBytes: 2_048 }],
      fileHistory: [], otherPaths: [`${PROFILE}/${SID_A}`], blocked: [],
    });
    vi.spyOn(api.conversations, 'remove').mockResolvedValue({
      removed: true, deleted: [`${PROFILE}/${SID_A}.jsonl`, `${PROFILE}/${SID_A}`], worktreeRemoved: false, blocked: [],
    });
    render(<Sidebar />);
    fireEvent.contextMenu(row('conv-carer-home')!, { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: 'Session actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Delete session and transcripts/ }));
    const dialog = await screen.findByRole('dialog', { name: /Delete .Carer home layout pass/ });
    await act(tick);
    expect(dialog.textContent).toContain("It can't be resumed afterwards — not here, and not from a terminal.");
    expect(within(dialog).queryByRole('region', { name: 'Left behind' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));
    await act(tick);
    const notice = await noticeMessage();
    expect(notice?.level).toBe('success');
    expect(notice?.message).toBe('Deleted “Carer home layout pass” and 2 files from disk');
  });

  it('a session without a removable worktree asks for the transcripts only, and a blocked worktree is named, not skipped', async () => {
    const preview = vi.spyOn(api.conversations, 'previewRemove').mockResolvedValue({
      transcripts: [{ path: `${PROFILE}/${SID_A}.jsonl`, accountAlias: 'claude', sizeBytes: 2_048 }],
      fileHistory: [], otherPaths: [],
      blocked: [{ what: '/Users/alex/Projects/harbor-hotfix', reason: "MuxCode didn't create this worktree, so it stays", kind: 'worktree' }],
    });
    const remove = vi.spyOn(api.conversations, 'remove').mockResolvedValue({ removed: true, deleted: [`${PROFILE}/${SID_A}.jsonl`], worktreeRemoved: false, blocked: [] });
    render(<Sidebar />);
    fireEvent.contextMenu(row('conv-carer-home')!, { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: 'Session actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Delete session and transcripts/ }));
    const dialog = await screen.findByRole('dialog', { name: /Delete .Carer home layout pass/ });
    await act(tick);
    expect(preview).toHaveBeenCalledWith('conv-carer-home');
    expect(within(dialog).getByRole('region', { name: 'Transcripts that are deleted' }).textContent).toContain('1 file · 2.0 KB');
    expect(within(dialog).getByRole('region', { name: 'Left behind' }).textContent).toContain('harbor-hotfix');
    expect(within(dialog).queryByRole('region', { name: 'Uncommitted changes that are lost' })).toBeNull();
    // a worktree that stays does not make the session resumable, so the promise still holds
    expect(dialog.textContent).toContain("can't be resumed");
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));
    await act(tick);
    expect(remove).toHaveBeenCalledWith('conv-carer-home', { transcripts: true });
  });

  // The worktree is the one part of a removal that is not obviously the session's to destroy, so the dialog offers a choice rather than
  // a single all-or-nothing button. These two tests pin both courses: keep the folder, or commit its work first.
  const withWorktree: RemoveConversationPreview = {
    transcripts: [{ path: `${PROFILE}/${SID_A}.jsonl`, accountAlias: 'claude', sizeBytes: 2_048 }],
    fileHistory: [], otherPaths: [],
    worktree: {
      path: '/Users/alex/.muxcode/worktrees/harbor/session-availability-sync', branch: 'session/availability-sync',
      changedFiles: ['src/sync.ts'], ignoredFiles: ['node_modules/'], ignoredTruncated: false,
    },
    blocked: [],
  };

  const openDeleteFor = async (rowId: string, title: RegExp) => {
    render(<Sidebar />);
    fireEvent.contextMenu(row(rowId)!, { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: 'Session actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Delete session and transcripts/ }));
    const dialog = await screen.findByRole('dialog', { name: title });
    await act(tick);
    return dialog;
  };

  it('"Keep the working tree" omits the worktree from the request, the sentence and the label', async () => {
    vi.spyOn(api.conversations, 'previewRemove').mockResolvedValue(withWorktree);
    const remove = vi.spyOn(api.conversations, 'remove').mockResolvedValue({
      removed: true, deleted: [`${PROFILE}/${SID_A}.jsonl`], worktreeRemoved: false, blocked: [],
    });
    const dialog = await openDeleteFor('conv-availability', /Delete .Availability sync fix/);

    // The default is what this dialog always did, so nothing that used to happen silently changed.
    expect(within(dialog).getByRole('radio', { name: /Delete the working tree too/ }).getAttribute('aria-checked')).toBe('true');
    expect(dialog.textContent).toContain('its worktree');
    expect(within(dialog).getByRole('region', { name: 'Uncommitted changes that are lost' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('radio', { name: /Keep the working tree/ }));
    // Choosing to keep it rewrites all three: the lead sentence, the lists, and the button that carries out the decision.
    expect(dialog.textContent).not.toContain('its worktree');
    expect(within(dialog).queryByRole('region', { name: 'Uncommitted changes that are lost' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete session, keep the working tree' }));
    await act(tick);
    // No `worktree` key at all: omitting it is the shape main already supports, so no new option had to be invented.
    expect(remove).toHaveBeenCalledWith('conv-availability', { transcripts: true });
    const notice = await noticeMessage();
    expect(notice?.detail).toContain('/Users/alex/.muxcode/worktrees/harbor/session-availability-sync');
  });

  it('"Commit changes first" commits, re-reads the preview, keeps the dialog open and deletes nothing', async () => {
    const after: RemoveConversationPreview = {
      ...withWorktree,
      worktree: { ...withWorktree.worktree!, changedFiles: [] },
    };
    const preview = vi.spyOn(api.conversations, 'previewRemove')
      .mockResolvedValueOnce(withWorktree)
      .mockResolvedValue(after);
    const commit = vi.spyOn(api.git, 'commit').mockResolvedValue({ ok: true, commit: 'abc1234', summary: '1 file changed' });
    const remove = vi.spyOn(api.conversations, 'remove').mockResolvedValue({ removed: true, deleted: [], worktreeRemoved: false, blocked: [] });
    const dialog = await openDeleteFor('conv-availability', /Delete .Availability sync fix/);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Commit changes first' }));
    await act(tick);
    expect(commit).toHaveBeenCalledWith('/Users/alex/.muxcode/worktrees/harbor/session-availability-sync', 'Work in progress on session/availability-sync');
    // It prepares, it does not decide: nothing was removed and the owner is still looking at the dialog.
    expect(remove).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /Delete .Availability sync fix/ })).toBeTruthy();
    // ...and the lists are re-read, so the changed box is gone while the ignored box is not — a commit cannot save ignored files.
    expect(preview).toHaveBeenCalledTimes(2);
    expect(within(dialog).queryByRole('region', { name: 'Uncommitted changes that are lost' })).toBeNull();
    expect(within(dialog).getByRole('region', { name: 'Ignored files that are deleted too' })).toBeTruthy();
    expect(dialog.textContent).toContain('Ignored files are not tracked by git');
  });

  it('a failed commit is shown in the dialog and changes nothing', async () => {
    vi.spyOn(api.conversations, 'previewRemove').mockResolvedValue(withWorktree);
    vi.spyOn(api.git, 'commit').mockResolvedValue({ ok: false, error: 'Please tell me who you are.' });
    const remove = vi.spyOn(api.conversations, 'remove').mockResolvedValue({ removed: true, deleted: [], worktreeRemoved: false, blocked: [] });
    const dialog = await openDeleteFor('conv-availability', /Delete .Availability sync fix/);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Commit changes first' }));
    await act(tick);
    // git.commit reports failure as { ok: false } instead of throwing, so the dialog has to check it rather than assume success.
    expect(within(dialog).getByRole('alert').textContent).toContain('Please tell me who you are.');
    expect(remove).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('region', { name: 'Uncommitted changes that are lost' })).toBeTruthy();
  });

  it('when every transcript is refused the dialog says so instead of claiming the session is gone', async () => {
    vi.spyOn(api.conversations, 'previewRemove').mockResolvedValue({
      transcripts: [], fileHistory: [], otherPaths: [],
      blocked: [{ what: `${PROFILE}/${SID_A}.jsonl`, reason: 'MuxCode could not delete this file.', kind: 'transcript' }],
    });
    const remove = vi.spyOn(api.conversations, 'remove').mockResolvedValue({
      removed: true, deleted: [], worktreeRemoved: false,
      blocked: [{ what: `${PROFILE}/${SID_A}.jsonl`, reason: 'MuxCode could not delete this file.', kind: 'transcript' }],
    });
    render(<Sidebar />);
    fireEvent.contextMenu(row('conv-carer-home')!, { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: 'Session actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Delete session and transcripts/ }));
    const dialog = await screen.findByRole('dialog', { name: /Delete .Carer home layout pass/ });
    await act(tick);
    expect(dialog.textContent).not.toContain("can't be resumed");
    expect(dialog.textContent).not.toContain('No transcript file for this session was found on disk');   // they are on disk, and listed below
    expect(dialog.textContent).toContain('still be resumed from a terminal');
    expect(within(dialog).getByRole('region', { name: 'Left behind' }).textContent).toContain(`~/.claude/projects/-Users-alex-Projects-harbor/${SID_A}.jsonl`);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));
    await act(tick);
    expect(remove).toHaveBeenCalledWith('conv-carer-home', { transcripts: true });
    const notice = await noticeMessage();
    expect(notice?.level).toBe('warn');
    expect(notice?.message).toContain('1 file could not be deleted');
  });

  it('a refusal keeps the dialog open, shows why, and re-reads the preview so the lists are current', async () => {
    const first: RemoveConversationPreview = {
      transcripts: [{ path: `${PROFILE}/${SID_A}.jsonl`, accountAlias: 'claude', sizeBytes: 2_048 }],
      fileHistory: [], otherPaths: [],
      worktree: {
        path: '/Users/alex/.muxcode/worktrees/harbor/session-availability-sync', branch: 'session/availability-sync',
        changedFiles: ['src/sync.ts'], ignoredFiles: [], ignoredTruncated: false,
      },
      blocked: [],
    };
    const preview = vi.spyOn(api.conversations, 'previewRemove').mockResolvedValue(first);
    const remove = vi.spyOn(api.conversations, 'remove').mockRejectedValue(new Error('The worktree changed since you reviewed it'));
    render(<Sidebar />);
    fireEvent.contextMenu(row('conv-availability')!, { clientX: 100, clientY: 100 });
    const menu = await screen.findByRole('menu', { name: 'Session actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Delete session and transcripts/ }));
    const dialog = await screen.findByRole('dialog', { name: /Delete .Availability sync fix/ });
    await act(tick);
    // the second preview answers with the file the agent wrote after the owner read the dialog
    preview.mockResolvedValue({ ...first, worktree: { ...first.worktree!, changedFiles: ['src/sync.ts', 'src/new-file.ts'] } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));
    await act(tick);
    await act(tick);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: /Delete .Availability sync fix/ })).not.toBeNull();   // nothing was removed
    expect(row('conv-availability')).not.toBeNull();
    expect(within(dialog).getByRole('alert').textContent).toContain('The worktree changed since you reviewed it');
    expect(preview).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByRole('region', { name: 'Uncommitted changes that are lost' }).textContent).toContain('src/new-file.ts');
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

describe("a routine's runs (DESIGN §6.11: listed on the Routines page, not in their project)", () => {
  const routinesRow = () => screen.getByRole('button', { name: /^Routines/ });
  const setRoutineRun = (id: string, patch: Partial<SessionSummary>) => {
    const s = useProjectsStore.getState();
    act(() => useProjectsStore.setState({ summaries: s.summaries.map((x) => (x.conversation.id === id ? { ...x, ...patch } : x)) }));
  };

  it('are not in their project group, and search does not find them', () => {
    render(<Sidebar />);
    expect(useProjectsStore.getState().summaries.some((s) => s.conversation.id === MOCK_ROUTINE_CONVERSATION_ID)).toBe(true);
    expect(row(MOCK_ROUTINE_CONVERSATION_ID)).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Harbor' })).getAllByRole('listitem')).toHaveLength(4);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search sessions' }), { target: { value: 'Morning PR' } });
    expect(screen.getByRole('status').textContent).toBe('No sessions match “Morning PR”.');
  });

  it('the Routines row is selected on a routine session; it marks runs awaiting you, else running ones, else counts active routines', () => {
    useRoutinesStore.setState({ routines: [{ id: MOCK_ROUTINE_ID, name: 'Morning PR summary', enabled: true, runs: [] } as unknown as RoutineView] });
    const { rerender } = render(<Sidebar />);
    expect(routinesRow().textContent).toBe('Routines1');
    expect(routinesRow().getAttribute('aria-current')).toBeNull();

    act(() => useUiStore.setState({ route: { name: 'session', conversationId: MOCK_ROUTINE_CONVERSATION_ID, tab: 'chat' } }));
    rerender(<Sidebar />);
    expect(routinesRow().getAttribute('aria-current')).toBe('page');
    act(() => useUiStore.setState({ route: { name: 'session', conversationId: 'conv-repeat-rules', tab: 'chat' } }));
    rerender(<Sidebar />);
    expect(routinesRow().getAttribute('aria-current')).toBeNull();
    act(() => useUiStore.setState({ route: { name: 'routines', tab: 'runs' } }));
    rerender(<Sidebar />);
    expect(routinesRow().getAttribute('aria-current')).toBe('page');

    const base = useProjectsStore.getState().summaries.find((s) => s.conversation.id === MOCK_ROUTINE_CONVERSATION_ID)!;
    const live = { conversationId: MOCK_ROUTINE_CONVERSATION_ID, phase: 'running' as const, mode: 'chat' as const, accountId: 'acc-claude-work', permissionMode: 'default' as const, pendingPermissions: [] };
    setRoutineRun(MOCK_ROUTINE_CONVERSATION_ID, { status: 'running', live });
    const running = within(routinesRow()).getByRole('img', { name: '1 routine run running' });
    expect(running.getAttribute('title')).toBe('1 routine run running');
    expect(running.querySelector('[data-mark="running"] span')!.className).toContain('animate-shimmer');   // the session rows' running dot
    expect(routinesRow().textContent).toBe('Routines');   // the mark replaces the count

    // A second run waits on a permission: awaiting wins.
    const asking: SessionSummary = {
      ...base, status: 'awaiting',
      conversation: { ...base.conversation, id: 'conv-pr-asking' },
      live: { ...live, conversationId: 'conv-pr-asking', phase: 'requires_action', pendingPermissions: [{ requestId: 'r', toolName: 'Bash', input: {}, toolUseId: 't' }] },
    };
    act(() => useProjectsStore.setState({ summaries: [...useProjectsStore.getState().summaries, asking] }));
    expect(within(routinesRow()).getByRole('img', { name: '1 routine run awaiting you' }).getAttribute('data-routine-runs')).toBe('awaiting');
    expect(row('conv-pr-asking')).toBeNull();
  });
});
