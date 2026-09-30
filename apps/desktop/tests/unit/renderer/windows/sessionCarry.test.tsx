// @vitest-environment jsdom
// What goes with a session between windows (ARCHITECTURE §2 SessionCarry, §6.2; DESIGN §6.20): its draft, attachment chips, commit
// message, a handoff in progress, its terminal tabs and docks, its clean open files and route. Built and cleared by the window it leaves,
// stashed as it changes by a session window (never before it took its own carry over), and taken into the next window without
// overwriting anything there. Against the mock backend's api (spied); placeholder data only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSessionCarry, type SessionCarry } from '@shared/sessionWindows';
import type { HandoffDraftCarry } from '@shared/sessionWindows';
import type { HandoffPreview } from '@shared/models';
import { CommitBox } from '../../../../src/renderer/src/components/panels/CommitBox';
import { Composer } from '../../../../src/renderer/src/components/session/Composer';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import {
  applyCarry, buildCarry, fitCarry, popOutBlocker, popOutSession, startCarryStash, STASH_THROTTLE_MS,
} from '../../../../src/renderer/src/lib/sessionCarry';
import { resetSessionHandoverForTests, startSessionHandover } from '../../../../src/renderer/src/lib/sessionHandover';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useEditorStore } from '../../../../src/renderer/src/state/editorStore';
import { resetGitStoreForTests, useGitStore } from '../../../../src/renderer/src/state/gitStore';
import { useHandoffStore } from '../../../../src/renderer/src/state/handoffStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { resetTerminalStoreForTests, useTerminalStore } from '../../../../src/renderer/src/state/terminalStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { installDomShims, resetSessionStore } from '../session/fixtures';

const ID = 'conv-carer-home';
const initialUi = useUiStore.getState();
let cwd = '';
let sibling = '';   // another session in the same folder

const handoff = (o: Partial<HandoffDraftCarry> = {}): HandoffDraftCarry => ({
  toAccountId: 'acc-claude', status: 'ready', mode: 'summary', modeTouched: true,
  included: { objective: true, conversation: true, files: false, working_tree: true, decisions: true, tasks: true },
  sections: { project: 'Harbor', objective: 'Fix the carer home layout', decisions: '', next: 'Run the snapshot tests' },
  sectionsEdited: true, generatedBy: 'local', generatedAt: 1, acknowledgeCrossOrg: false, contextOpen: false,
  preview: { fromAccountId: 'acc-claude-work', toAccountId: 'acc-claude', recommendedMode: 'summary', package: { items: [], sections: { project: '', objective: '', decisions: '', next: '' }, wordCount: 0, generatedBy: 'local', generatedAt: 0 } } as unknown as HandoffPreview,
  ...o,
});

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useAccountsStore.getState().load(), useProjectsStore.getState().load()]);
  const summaries = useProjectsStore.getState().summaries;
  cwd = summaries.find((s) => s.conversation.id === ID)!.conversation.cwd;
  sibling = summaries.find((s) => s.conversation.id !== ID && s.conversation.cwd === cwd)?.conversation.id ?? '';
});
beforeEach(() => {
  setWindowModeForTests({ kind: 'main' });
  window.history.replaceState(null, '', `/#/s/${ID}/git`);
  useUiStore.setState({ ...initialUi, route: { name: 'session', conversationId: ID, tab: 'git' }, query: {}, terminalOpen: true, browserDockOpen: false }, true);
  resetSessionStore();
  resetGitStoreForTests();
  resetTerminalStoreForTests();
  resetWindowsStoreForTests();
  resetSessionHandoverForTests();
  useHandoffStore.setState({ draft: null, modeRequests: {} });
  useEditorStore.setState({ byCwd: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
});

function fill(): void {
  useSessionStore.getState().setDraft(ID, 'If it still fails, look at the token refresh');
  useSessionStore.getState().setAttachments(ID, [{ path: '/Users/alex/Downloads/ci-run-1842.log', kind: 'file' }]);
  useGitStore.getState().setCommitMessage(cwd, 'Wait for the form before signing in');
  useHandoffStore.getState().restore(ID, handoff());
  useEditorStore.setState({ byCwd: { [cwd]: { tabs: [
    { path: 'src/auth/session.ts', status: 'ready', dirty: false, saving: false },
    { path: 'tests/login.spec.ts', status: 'ready', dirty: true, saving: false },
  ], active: 'src/auth/session.ts' } } });
}

describe('the carry', () => {
  it('holds the draft, chips, commit message, handoff draft, route, docks and clean open files, and passes the guard', () => {
    fill();
    const carry = buildCarry(ID);
    expect(parseSessionCarry(carry)).toEqual(carry);
    expect(carry).toMatchObject({
      v: 1, hash: `#/s/${ID}/git`, draft: 'If it still fails, look at the token refresh',
      attachments: [{ path: '/Users/alex/Downloads/ci-run-1842.log', kind: 'file' }],
      commitMessage: 'Wait for the form before signing in',
      terminal: { tabs: [], dockOpen: true }, browserDockOpen: false,
      editor: { openPaths: ['src/auth/session.ts'], active: 'src/auth/session.ts' },   // the dirty file stays behind the Save-first gate
    });
    expect(carry.handoff).toMatchObject({ toAccountId: 'acc-claude', sections: { objective: 'Fix the carer home layout' }, sectionsEdited: true });
    expect(carry.handoff).not.toHaveProperty('submit');
    expect(carry.handoff).not.toHaveProperty('regenerating');
  });

  it('never goes over its bounds: the least important parts are left behind, and an oversize draft stays here', () => {
    const big = { v: 1 as const, draft: 'x'.repeat(300_000), attachments: [] };
    expect(fitCarry(big)).toEqual({ v: 1, draft: '', attachments: [] });
    const ok = { v: 1 as const, draft: 'hello', attachments: [], editor: { openPaths: Array.from({ length: 40 }, (_, i) => `f${i}.ts`) } };
    expect(fitCarry(ok)).toEqual({ v: 1, draft: 'hello', attachments: [] });
  });

  it('taken into a window, it never overwrites: drafts join with a blank line, chips merge, a commit message already written is kept', () => {
    useSessionStore.getState().setDraft(ID, 'typed in the inbox');
    useSessionStore.getState().setAttachments(ID, [{ path: '/a.png', kind: 'image' }]);
    useGitStore.getState().setCommitMessage(cwd, 'Here');
    applyCarry(ID, { v: 1, draft: 'from the window', attachments: [{ path: '/a.png', kind: 'image' }, { path: '/b.log', kind: 'file' }], commitMessage: 'There' });
    expect(useSessionStore.getState().drafts[ID]).toBe('typed in the inbox\n\nfrom the window');
    expect(useSessionStore.getState().attachments[ID]!.map((a) => a.path)).toEqual(['/a.png', '/b.log']);
    expect(useGitStore.getState().commitMessages[cwd]).toBe('Here\n\nThere');
    // The same text again (a stash taken twice) is not doubled.
    applyCarry(ID, { v: 1, draft: 'typed in the inbox\n\nfrom the window', attachments: [] });
    expect(useSessionStore.getState().drafts[ID]).toBe('typed in the inbox\n\nfrom the window');
  });

  it('puts the docks, open files and route back in the window showing the session, and a handoff draft that asks for no new preview', async () => {
    const preview = vi.spyOn(api.conversations, 'handoffPreview');
    const open = vi.spyOn(useEditorStore.getState(), 'open').mockResolvedValue(undefined);
    useUiStore.setState({ route: { name: 'session', conversationId: ID, tab: 'chat' } });
    applyCarry(ID, {
      v: 1, draft: '', attachments: [], hash: `#/s/${ID}/files`, terminal: { tabs: [], dockOpen: false }, browserDockOpen: true,
      editor: { openPaths: ['src/a.ts', 'src/b.ts'], active: 'src/b.ts' }, handoff: handoff(),
    });
    expect(useUiStore.getState().terminalOpen).toBe(false);
    expect(useUiStore.getState().browserDockOpen).toBe(true);
    expect(open.mock.calls.map((c) => c[1])).toEqual(['src/a.ts', 'src/b.ts']);
    expect(window.location.hash).toBe(`#/s/${ID}/files`);
    await useHandoffStore.getState().open(ID, 'acc-claude');
    expect(preview).not.toHaveBeenCalled();
    expect(useHandoffStore.getState().draft).toMatchObject({ sections: { objective: 'Fix the carer home layout' }, restored: false, status: 'ready' });
    // Another open (the owner comes back later): a fresh draft, a fresh preview.
    await useHandoffStore.getState().open(ID, 'acc-claude');
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it('a handoff draft never replaces another session\'s handoff open in that window', () => {
    useHandoffStore.getState().restore('conv-routine-editor', handoff({ sections: { project: 'Tempo', objective: 'Other', decisions: '', next: '' } }));
    applyCarry(ID, { v: 1, draft: '', attachments: [], handoff: handoff() });
    expect(useHandoffStore.getState().draft?.conversationId).toBe('conv-routine-editor');
  });
});

describe('popping a session out (popOutSession)', () => {
  // The Save-first question (sessionWindowSizes.test.tsx) is not what these are about: the folder's files are saved.
  beforeEach(() => {
    const clean = () => useEditorStore.setState((st) => ({
      byCwd: Object.fromEntries(Object.entries(st.byCwd).map(([k, w]) => [k, { ...w, tabs: w.tabs.map((t) => ({ ...t, dirty: false })) }])),
    }));
    const unsub = useEditorStore.subscribe((st) => {
      if (Object.values(st.byCwd).some((w) => w.tabs.some((t) => t.dirty))) clean();
    });
    return unsub;
  });

  it('sends the carry and the route, then clears here what went (terminals forgotten, never closed)', async () => {
    fill();
    vi.spyOn(api.terminal, 'open').mockResolvedValue({ terminalId: 'pty-1' });
    const close = vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
    await useTerminalStore.getState().open(ID);
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    const r = await popOutSession(ID);
    expect(r).toEqual({ opened: true });
    const [id, o] = popOut.mock.calls[0]!;
    expect(id).toBe(ID);
    expect(o).toMatchObject({ hash: `#/s/${ID}/git`, carry: { draft: 'If it still fails, look at the token refresh', terminal: { tabs: [{ ref: { terminalId: 'pty-1' } }] } } });
    expect(useSessionStore.getState().drafts[ID] ?? '').toBe('');
    expect(useSessionStore.getState().attachments[ID]).toBeUndefined();
    expect(useHandoffStore.getState().draft).toBeNull();
    expect(useTerminalStore.getState().groups[ID]).toBeUndefined();
    expect(close).not.toHaveBeenCalled();
    // The folder's commit message stays when another session the main window holds shares the folder.
    expect(sibling).not.toBe('');
    expect(useGitStore.getState().commitMessages[cwd]).toBe('Wait for the form before signing in');
  });

  it('the commit message goes with it when no other session here works in that folder', async () => {
    fill();
    const others = useProjectsStore.getState().summaries.filter((s) => s.conversation.id !== ID && s.conversation.cwd === cwd).map((s) => s.conversation.id);
    useWindowsStore.getState().apply({ popped: others, handover: [] });
    vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    await popOutSession(ID);
    expect(useGitStore.getState().commitMessages[cwd]).toBeUndefined();
  });

  it('keeps everything here when the window does not open, or the session was already out', async () => {
    fill();
    vi.spyOn(api.windows, 'popOut').mockRejectedValueOnce(new Error('MuxCode is quitting'));
    expect(await popOutSession(ID)).toBeUndefined();
    vi.spyOn(api.windows, 'popOut').mockResolvedValueOnce({ opened: false, focused: true });
    await popOutSession(ID);
    expect(useSessionStore.getState().drafts[ID]).toBe('If it still fails, look at the token refresh');
    expect(useHandoffStore.getState().draft?.conversationId).toBe(ID);
  });

  it('is refused while the session\'s handoff submits or regenerates ("Wait for the handoff to finish")', async () => {
    const popOut = vi.spyOn(api.windows, 'popOut');
    useHandoffStore.getState().restore(ID, handoff());
    useHandoffStore.setState({ draft: { ...useHandoffStore.getState().draft!, submit: 'submitting' } });
    expect(popOutBlocker(ID)).toBe('Wait for the handoff to finish');
    expect(await popOutSession(ID)).toBeUndefined();
    useHandoffStore.setState({ draft: { ...useHandoffStore.getState().draft!, submit: 'idle', regenerating: true } });
    expect(await popOutSession(ID)).toBeUndefined();
    expect(popOut).not.toHaveBeenCalled();
    useHandoffStore.setState({ draft: { ...useHandoffStore.getState().draft!, regenerating: false } });
    expect(popOutBlocker(ID)).toBeUndefined();
  });
});

describe('a session window keeps its carry in main (startCarryStash)', () => {
  it('stashes at once, then at most every STASH_THROTTLE_MS, never the same twice, and flushes on beforeunload', async () => {
    vi.useFakeTimers();
    const stash = vi.spyOn(api.windows, 'stash').mockResolvedValue(undefined);
    const stop = startCarryStash(ID);
    expect(stash).toHaveBeenCalledTimes(1);
    for (const t of ['a', 'ab', 'abc']) useSessionStore.getState().setDraft(ID, t);
    expect(stash).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(STASH_THROTTLE_MS);
    expect(stash).toHaveBeenCalledTimes(2);
    expect(stash.mock.calls[1]![1]).toMatchObject({ draft: 'abc' });
    useSessionStore.getState().setDraft(ID, 'abcd');
    window.dispatchEvent(new Event('beforeunload'));   // the red button: the last keystrokes go at once
    expect(stash).toHaveBeenCalledTimes(3);
    expect(stash.mock.calls[2]![1]).toMatchObject({ draft: 'abcd' });
    await vi.advanceTimersByTimeAsync(STASH_THROTTLE_MS * 2);
    window.dispatchEvent(new Event('pagehide'));
    expect(stash).toHaveBeenCalledTimes(3);   // nothing changed
    stop();
  });

  it('stashes nothing while its session is gone (archived while out), and the whole carry again once it is restored', async () => {
    vi.useFakeTimers();
    const stash = vi.spyOn(api.windows, 'stash').mockResolvedValue(undefined);
    useSessionStore.getState().setDraft(ID, 'kept');
    const stop = startCarryStash(ID);
    expect(stash).toHaveBeenCalledTimes(1);
    const entry = useSessionStore.getState().sessions[ID];
    const conversation = useProjectsStore.getState().summaries.find((x) => x.conversation.id === ID)!.conversation;
    const archive = (archived: boolean) => useSessionStore.setState((s) => ({
      sessions: { ...s.sessions, [ID]: { ...(entry ?? s.sessions[ID]!), conversation: { ...conversation, archived } } as never },
    }));
    archive(true);
    useSessionStore.getState().setDraft(ID, 'kept, then saved');
    await vi.advanceTimersByTimeAsync(STASH_THROTTLE_MS);
    window.dispatchEvent(new Event('beforeunload'));   // Save All, then the close: nothing goes to main
    expect(stash).toHaveBeenCalledTimes(1);
    archive(false);                                     // restored from Settings › Storage › Archived
    await vi.advanceTimersByTimeAsync(STASH_THROTTLE_MS);
    expect(stash).toHaveBeenCalledTimes(2);
    expect(stash.mock.calls[1]![1]).toMatchObject({ draft: 'kept, then saved' });
    stop();
  });

  it('takes its own carry at boot before it ever stashes, then shows its session', async () => {
    setWindowModeForTests({ kind: 'session', conversationId: ID });
    let give!: (c: SessionCarry | null) => void;
    const take = vi.spyOn(api.windows, 'takeCarry').mockImplementationOnce(() => new Promise((r) => (give = r)));
    vi.spyOn(api.terminal, 'adopt').mockResolvedValue([]);
    const stash = vi.spyOn(api.windows, 'stash').mockResolvedValue(undefined);
    const stop = startSessionHandover();
    useWindowsStore.getState().apply({ popped: [ID], handover: [] });
    expect(take).toHaveBeenCalledWith(ID);
    expect(useWindowsStore.getState().tookOver).toBe(false);
    expect(stash).not.toHaveBeenCalled();   // a stash now would replace the carry it has not taken yet
    await act(async () => give({ v: 1, draft: 'carried over', attachments: [] }));
    await vi.waitFor(() => expect(useWindowsStore.getState().tookOver).toBe(true));
    expect(useSessionStore.getState().drafts[ID]).toBe('carried over');
    expect(stash).toHaveBeenCalledTimes(1);
    expect(stash.mock.calls[0]![1]).toMatchObject({ draft: 'carried over' });
    // Later windows.changed never takes its own carry again (that would be its own stash, joined twice).
    useWindowsStore.getState().apply({ popped: [ID], handover: [ID] });
    await vi.waitFor(() => expect(api.terminal.adopt).toHaveBeenCalledTimes(2));
    expect(take).toHaveBeenCalledTimes(1);
    stop();
  });

  it('takes nothing over before the session list is in (a carry needs its session\'s folder)', async () => {
    const take = vi.spyOn(api.windows, 'takeCarry').mockResolvedValue(null);
    vi.spyOn(api.terminal, 'adopt').mockResolvedValue([]);
    const status = useProjectsStore.getState().status;
    useProjectsStore.setState({ status: { ...status, summaries: 'loading' } });
    const stop = startSessionHandover();
    useWindowsStore.getState().apply({ popped: [], handover: [ID] });
    expect(take).not.toHaveBeenCalled();
    useProjectsStore.setState({ status });
    expect(take).toHaveBeenCalledWith(ID);
    stop();
  });

  it('the main window takes a carry that waits for it, joined into its draft', async () => {
    vi.spyOn(api.windows, 'takeCarry').mockResolvedValueOnce({ v: 1, draft: 'back from its window', attachments: [] });
    vi.spyOn(api.terminal, 'adopt').mockResolvedValue([]);
    const stop = startSessionHandover();
    useWindowsStore.getState().apply({ popped: [], handover: [ID] });
    await vi.waitFor(() => expect(useSessionStore.getState().drafts[ID]).toBe('back from its window'));
    stop();
  });
});

describe('the chips and the commit message outlive their views', () => {
  it('a composer\'s chips are the session\'s: a remount (a tab switch) keeps them', () => {
    useSessionStore.getState().setAttachments(ID, [{ path: '/Users/alex/Downloads/ci-run-1842.log', kind: 'file' }]);
    const first = render(<TooltipProvider><Composer conversationId={ID} /></TooltipProvider>);
    expect(screen.getByText('ci-run-1842.log')).toBeTruthy();
    first.unmount();
    render(<TooltipProvider><Composer conversationId={ID} /></TooltipProvider>);
    expect(screen.getByText('ci-run-1842.log')).toBeTruthy();
  });

  it('the commit message is the folder\'s, in gitStore', () => {
    const status = { isRepo: true, root: cwd, branch: 'feature/carer-home', ahead: 0, behind: 0, files: [], additions: 0, deletions: 0 };
    const first = render(<TooltipProvider><CommitBox cwd={cwd} status={status} /></TooltipProvider>);
    fireEvent.change(screen.getByLabelText('Commit message'), { target: { value: 'Tidy the header' } });
    expect(useGitStore.getState().commitMessages[cwd]).toBe('Tidy the header');
    first.unmount();
    render(<TooltipProvider><CommitBox cwd={cwd} status={status} /></TooltipProvider>);
    expect((screen.getByLabelText('Commit message') as HTMLTextAreaElement).value).toBe('Tidy the header');
  });
});
