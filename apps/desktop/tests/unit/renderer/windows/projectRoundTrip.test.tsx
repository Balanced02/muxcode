// @vitest-environment jsdom
// A project's round trip between the main window and a window of its own (DESIGN §6.21, ARCHITECTURE §5.10 project windows and §6.2
// project windows in the renderer): what goes with its sessions (chips, a handoff draft, terminal tabs, clean open files, the folder's
// commit message) leaves the main window once the project window opened, is taken over there, and comes back once; Save first across
// several folders of the project; and what the main window says about a project window that refused a quit, or a project removed while
// out. One page plays both windows, in turn: lib/projectWindows popOutProject as main, then lib/sessionHandover (applyCarry / takeOver)
// as the project window with fresh stores, then as main again with what main kept. Against the mock backend (api spied); placeholder
// data only.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandoffPreview } from '@shared/models';
import type { AdoptedTerminal, HandoffDraftCarry, SessionCarry } from '@shared/sessionWindows';
import App from '../../../../src/renderer/src/App';
import { Toaster } from '../../../../src/renderer/src/components/ui/Toaster';
import { resetSaveFirstForTests, SaveFirstDialog } from '../../../../src/renderer/src/components/windows/SaveFirstDialog';
import { api } from '../../../../src/renderer/src/lib/api';
import { applyEventToStores } from '../../../../src/renderer/src/lib/bootstrap';
import { popOutProject, resetProjectWindowsForTests } from '../../../../src/renderer/src/lib/projectWindows';
import { sessionCwd } from '../../../../src/renderer/src/lib/sessionCarry';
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
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { installDomShims, resetSessionStore } from '../session/fixtures';

const HARBOR = 'proj-harbor';
const CARER = 'conv-carer-home';               // Harbor, in the project's folder
const ROUTINE_EDITOR = 'conv-routine-editor';  // Harbor, in the project's folder
const ONBOARDING = 'conv-onboarding-copy';     // Harbor, in the project's folder
const AVAILABILITY = 'conv-availability';      // Harbor, in a worktree of its own
const initialUi = useUiStore.getState();
const loaded = { projects: useProjectsStore.getState() };
let harborPath = '';
let worktreePath = '';

const CHIP = { path: '/Users/alex/Downloads/berth-plan.pdf', kind: 'file' as const };
const PTY = 'pty-harbor-1';

const handoff = (o: Partial<HandoffDraftCarry> = {}): HandoffDraftCarry => ({
  toAccountId: 'acc-claude', status: 'ready', mode: 'summary', modeTouched: true,
  included: { objective: true, conversation: true, files: false, working_tree: true, decisions: true, tasks: true },
  sections: { project: 'Harbor', objective: 'Sync the berth availability', decisions: '', next: 'Run the sync tests' },
  sectionsEdited: true, generatedBy: 'local', generatedAt: 1, acknowledgeCrossOrg: false, contextOpen: false,
  preview: { fromAccountId: 'acc-claude-work', toAccountId: 'acc-claude', recommendedMode: 'summary', package: { items: [], sections: { project: '', objective: '', decisions: '', next: '' }, wordCount: 0, generatedBy: 'local', generatedAt: 0 } } as unknown as HandoffPreview,
  ...o,
});

const adopted = (): AdoptedTerminal => ({ terminalId: PTY, kind: 'shell', label: 'zsh', cols: 80, rows: 24, snapshot: '$ ', offset: 2 });

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load()]);
  loaded.projects = useProjectsStore.getState();
  harborPath = sessionCwd(CARER)!;
  worktreePath = sessionCwd(AVAILABILITY)!;
});
beforeEach(() => {
  setWindowModeForTests({ kind: 'main' });
  window.history.replaceState(null, '', `/#/s/${CARER}`);
  useUiStore.setState({ ...initialUi, route: { name: 'session', conversationId: CARER, tab: 'chat' }, query: {}, backStack: [], canGoBack: false, windowWidth: 1440 }, true);
  useProjectsStore.setState(loaded.projects, true);
  useAppStore.setState({ notices: [] });
  freshStores();
  resetWindowsStoreForTests();
  resetSessionHandoverForTests();
  resetSaveFirstForTests();
  useWindowsStore.getState().apply({ popped: [], handover: [], projects: [] });
  // Every file the editor opens here reads as a small clean file (the mock's disk holds other paths).
  vi.spyOn(api.files, 'open').mockImplementation(async (_cwd, path) => ({
    path, content: 'export {};\n', version: { mtimeMs: 1, size: 11, hash: 'h1' }, binary: false, tooLarge: false, bom: false, eol: 'lf', readOnly: false,
  }) as Awaited<ReturnType<typeof api.files.open>>);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetProjectWindowsForTests();
  resetSessionStore();
  useUiStore.getState().closeAllOverlays();
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
});

/** A window's stores as a fresh page has them. */
function freshStores(): void {
  resetSessionStore();
  resetGitStoreForTests();
  resetTerminalStoreForTests();
  useHandoffStore.setState({ draft: null, modeRequests: {} });
  useEditorStore.setState({ byCwd: {} });
}

/** What the main window holds of a project once it went: kept, to be the main window again after the project window. */
function mainKeeps() {
  return {
    drafts: useSessionStore.getState().drafts,
    attachments: useSessionStore.getState().attachments,
    commitMessages: useGitStore.getState().commitMessages,
    handoff: useHandoffStore.getState().draft,
    byCwd: useEditorStore.getState().byCwd,
  };
}

function backToMain(kept: ReturnType<typeof mainKeeps>): void {
  freshStores();
  resetSessionHandoverForTests();
  setWindowModeForTests({ kind: 'main' });
  useSessionStore.setState({ drafts: kept.drafts, attachments: kept.attachments });
  useGitStore.setState({ commitMessages: kept.commitMessages });
  useHandoffStore.setState({ draft: kept.handoff });
  useEditorStore.setState({ byCwd: kept.byCwd });
}

/**
 * This page as Harbor's own window: fresh stores, main's lists naming the project out and its carried sessions waiting, each carry taken
 * once (windows.takeCarry) and ONBOARDING's terminal adopted. Resolves once it took its sessions over; returns the stash spy and a stop.
 */
async function bootProjectWindow(carries: Record<string, SessionCarry>) {
  freshStores();
  resetWindowsStoreForTests();
  resetSessionHandoverForTests();
  setWindowModeForTests({ kind: 'project', projectId: HARBOR });
  window.history.replaceState(null, '', `/?project=${HARBOR}#/s/${CARER}`);
  useUiStore.setState({ route: { name: 'session', conversationId: CARER, tab: 'chat' } });
  const waiting = { ...carries };
  vi.spyOn(api.windows, 'takeCarry').mockImplementation(async (id) => {
    const carry = waiting[id] ?? null;
    delete waiting[id];
    return carry;
  });
  vi.spyOn(api.terminal, 'adopt').mockImplementation(async (id) => (id === ONBOARDING ? [adopted()] : []));
  const stash = vi.spyOn(api.windows, 'stash').mockResolvedValue(undefined);
  const stop = startSessionHandover();
  useWindowsStore.getState().apply({ popped: [], handover: Object.keys(carries), projects: [HARBOR] });
  await vi.waitFor(() => expect(useWindowsStore.getState().tookOver).toBe(true));
  return { stash, stop };
}

/** The last carry the project window stashed for each session. */
function lastStashes(stash: { mock: { calls: [string, SessionCarry][] } }): Record<string, SessionCarry> {
  const out: Record<string, SessionCarry> = {};
  for (const [id, carry] of stash.mock.calls) out[id] = carry;
  return out;
}

/** The main window takes back what its project's window stashed (windows.changed: the project back, its sessions waiting). */
async function mainTakesBack(stashed: Record<string, SessionCarry>): Promise<() => void> {
  const waiting = { ...stashed };
  vi.spyOn(api.windows, 'takeCarry').mockImplementation(async (id) => {
    const carry = waiting[id] ?? null;
    delete waiting[id];
    return carry;
  });
  vi.spyOn(api.terminal, 'adopt').mockImplementation(async (id) => (id === ONBOARDING ? [adopted()] : []));
  const stop = startSessionHandover();
  useWindowsStore.getState().apply({ popped: [], handover: Object.keys(stashed), projects: [] });
  await vi.waitFor(() => expect(Object.keys(waiting)).toEqual([]));
  return stop;
}

const tabsOf = (cwd: string, path: string) => (useEditorStore.getState().byCwd[cwd]?.tabs ?? []).filter((t) => t.path === path);

describe('what goes with a project and comes back', () => {
  it('chips, a handoff draft, terminal tabs and clean open files go with the sessions that hold them, leave main once the window opened, and come back once', async () => {
    // The main window: chips on one session, a handoff draft on the worktree's, a terminal on a third, a clean file open in the folder.
    useSessionStore.getState().setAttachments(ROUTINE_EDITOR, [CHIP]);
    useHandoffStore.getState().restore(AVAILABILITY, handoff());
    vi.spyOn(api.terminal, 'open').mockResolvedValue({ terminalId: PTY });
    const close = vi.spyOn(api.terminal, 'close').mockResolvedValue(undefined);
    await useTerminalStore.getState().open(ONBOARDING);
    const terminalLabel = useTerminalStore.getState().layoutOf(ONBOARDING)!.tabs[0]!.label;
    useEditorStore.setState({ byCwd: { [harborPath]: { tabs: [{ path: 'src/berths.ts', status: 'ready', dirty: false, saving: false }], active: 'src/berths.ts' } } });
    const popOut = vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });

    expect(await popOutProject(HARBOR)).toEqual({ opened: true });
    const carries = popOut.mock.calls[0]![1]!.carries!;
    expect(Object.keys(carries).sort()).toEqual([AVAILABILITY, CARER, ONBOARDING, ROUTINE_EDITOR].sort());
    expect(carries[ROUTINE_EDITOR]!.attachments).toEqual([CHIP]);
    expect(carries[AVAILABILITY]!.handoff).toMatchObject({ sections: { objective: 'Sync the berth availability' } });
    expect(carries[ONBOARDING]!.terminal!.tabs).toEqual([{ ref: { terminalId: PTY }, label: terminalLabel }]);
    // The folder's open files go once, with the session on screen; no other session of the folder carries them.
    expect(carries[CARER]!.editor).toEqual({ openPaths: ['src/berths.ts'], active: 'src/berths.ts' });
    expect(carries[ROUTINE_EDITOR]!.editor).toBeUndefined();
    expect(carries[ONBOARDING]!.editor).toBeUndefined();
    // Once the window opened, what went is no longer main's: chips emptied, the handoff draft closed, the terminals forgotten, never closed.
    expect(useSessionStore.getState().attachments[ROUTINE_EDITOR] ?? []).toEqual([]);
    expect(useHandoffStore.getState().draft).toBeNull();
    expect(useTerminalStore.getState().groups[ONBOARDING]).toBeUndefined();
    expect(close).not.toHaveBeenCalled();
    const kept = mainKeeps();

    // Harbor's window takes each carry over before it shows anything, then stashes them in main.
    const { stash, stop } = await bootProjectWindow(carries);
    expect(useSessionStore.getState().attachments[ROUTINE_EDITOR]).toEqual([CHIP]);
    expect(useHandoffStore.getState().draft).toMatchObject({ conversationId: AVAILABILITY, sections: { objective: 'Sync the berth availability' } });
    expect(useTerminalStore.getState().layoutOf(ONBOARDING)!.tabs).toEqual([{ ref: { terminalId: PTY }, label: terminalLabel }]);
    expect(tabsOf(harborPath, 'src/berths.ts')).toHaveLength(1);
    const stashed = lastStashes(stash);
    expect(Object.keys(stashed).sort()).toEqual([AVAILABILITY, CARER, ONBOARDING, ROUTINE_EDITOR].sort());
    stop();

    // Its window closed: the main window takes everything back, once.
    backToMain(kept);
    const stopMain = await mainTakesBack(stashed);
    await vi.waitFor(() => expect(useTerminalStore.getState().groups[ONBOARDING]?.tabs).toHaveLength(1));
    expect(useSessionStore.getState().attachments[ROUTINE_EDITOR]).toEqual([CHIP]);
    expect(useHandoffStore.getState().draft).toMatchObject({ conversationId: AVAILABILITY, sections: { objective: 'Sync the berth availability' }, restored: true });
    expect(useTerminalStore.getState().layoutOf(ONBOARDING)!.tabs).toEqual([{ ref: { terminalId: PTY }, label: terminalLabel }]);
    expect(tabsOf(harborPath, 'src/berths.ts')).toHaveLength(1);
    stopMain();
  });

  it('the folder’s commit message goes once with its carrier and comes back once, never doubled, while several sessions share the folder', async () => {
    useUiStore.setState({ route: { name: 'session', conversationId: CARER, tab: 'git' } });
    useGitStore.getState().setCommitMessage(harborPath, 'Tidy the berth schedule');
    useSessionStore.getState().setDraft(ROUTINE_EDITOR, 'Check the weekly view');
    useSessionStore.getState().setDraft(ONBOARDING, 'Shorter welcome copy');
    const popOut = vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });

    await popOutProject(HARBOR);
    const carries = popOut.mock.calls[0]![1]!.carries!;
    // Three sessions of the folder go; only the one on screen carries its commit message.
    expect([CARER, ROUTINE_EDITOR, ONBOARDING].every((id) => carries[id])).toBe(true);
    expect(Object.entries(carries).filter(([, c]) => c.commitMessage).map(([id]) => id)).toEqual([CARER]);
    // Gone with the project: not left behind for a session that left too.
    expect(useGitStore.getState().commitMessages[harborPath] ?? '').toBe('');
    const kept = mainKeeps();

    const { stash, stop } = await bootProjectWindow(carries);
    expect(useGitStore.getState().commitMessages[harborPath]).toBe('Tidy the berth schedule');
    act(() => useGitStore.getState().setCommitMessage(harborPath, 'Tidy the berth schedule and the tide tables'));
    await vi.waitFor(() => expect(lastStashes(stash)[CARER]?.commitMessage).toBe('Tidy the berth schedule and the tide tables'));
    const stashed = lastStashes(stash);
    expect(Object.values(stashed).filter((c) => c.commitMessage)).toHaveLength(1);
    stop();

    backToMain(kept);
    const stopMain = await mainTakesBack(stashed);
    expect(useGitStore.getState().commitMessages[harborPath]).toBe('Tidy the berth schedule and the tide tables');
    expect(useSessionStore.getState().drafts[ROUTINE_EDITOR]).toBe('Check the weekly view');
    stopMain();
  });
});

describe('Save first across the project’s folders', () => {
  const dirtyInTwoFolders = () => useEditorStore.setState({ byCwd: {
    [harborPath]: { tabs: [{ path: 'src/berths.ts', status: 'ready', dirty: true, saving: false }], active: 'src/berths.ts' },
    [worktreePath]: { tabs: [{ path: 'src/availability.ts', status: 'ready', dirty: true, saving: false }], active: 'src/availability.ts' },
  } });
  const markSaved = (cwd: string) => useEditorStore.setState((s) => ({
    byCwd: { ...s.byCwd, [cwd]: { ...s.byCwd[cwd]!, tabs: s.byCwd[cwd]!.tabs.map((t) => ({ ...t, dirty: false })) } },
  }));

  it('lists the unsaved files of the project’s folder and a worktree session’s folder, saves each folder, then the project moves', async () => {
    dirtyInTwoFolders();
    const saveAll = vi.spyOn(useEditorStore.getState(), 'saveAll').mockImplementation(async (cwd) => {
      markSaved(cwd!);
      return true;
    });
    const popOut = vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });
    render(<SaveFirstDialog />);
    let moving!: ReturnType<typeof popOutProject>;
    act(() => void (moving = popOutProject(HARBOR)));
    expect(await screen.findByText('Save 2 files before moving Harbor to its own window?')).toBeTruthy();
    const files = screen.getByTestId('save-first-files');
    expect(files.textContent).toContain('src/berths.ts');
    expect(files.textContent).toContain('src/availability.ts');
    expect(popOut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('save-first-save'));
    expect(await moving).toEqual({ opened: true });
    expect(saveAll.mock.calls.map((c) => c[0]).sort()).toEqual([harborPath, worktreePath].sort());
    // Saved, the files are clean and go with their folders' carriers.
    const carries = popOut.mock.calls[0]![1]!.carries!;
    expect(carries[AVAILABILITY]!.editor?.openPaths).toEqual(['src/availability.ts']);
    expect(carries[CARER]!.editor?.openPaths).toEqual(['src/berths.ts']);
  });

  it('the same file unsaved in the project’s folder and in the worktree (one repo, two checkouts) is listed and saved once per folder', async () => {
    useEditorStore.setState({ byCwd: {
      [harborPath]: { tabs: [{ path: 'src/berths.ts', status: 'ready', dirty: true, saving: false }], active: 'src/berths.ts' },
      [worktreePath]: { tabs: [{ path: 'src/berths.ts', status: 'ready', dirty: true, saving: false }], active: 'src/berths.ts' },
    } });
    const saveAll = vi.spyOn(useEditorStore.getState(), 'saveAll').mockImplementation(async (cwd) => {
      markSaved(cwd!);
      return true;
    });
    vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });
    render(<SaveFirstDialog />);
    let moving!: ReturnType<typeof popOutProject>;
    act(() => void (moving = popOutProject(HARBOR)));
    expect(await screen.findByText('Save 2 files before moving Harbor to its own window?')).toBeTruthy();
    const rows = [...screen.getByTestId('save-first-files').querySelectorAll('li')].map((li) => li.getAttribute('title'));
    expect(rows.sort()).toEqual([`${harborPath}/src/berths.ts`, `${worktreePath}/src/berths.ts`].sort());
    fireEvent.click(screen.getByTestId('save-first-save'));
    expect(await moving).toEqual({ opened: true });
    expect(saveAll.mock.calls.map((c) => c[0]).sort()).toEqual([harborPath, worktreePath].sort());
  });

  it('a save that fails keeps the question open and everything here; Cancel then moves nothing', async () => {
    dirtyInTwoFolders();
    useSessionStore.getState().setDraft(ROUTINE_EDITOR, 'Check the weekly view');
    vi.spyOn(useEditorStore.getState(), 'saveAll').mockImplementation(async (cwd) => {
      if (cwd === worktreePath) return false;   // changed on disk meanwhile
      markSaved(cwd!);
      return true;
    });
    const popOut = vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });
    render(<SaveFirstDialog />);
    let moving!: ReturnType<typeof popOutProject>;
    let settled = false;
    act(() => void (moving = popOutProject(HARBOR).finally(() => (settled = true))));
    await screen.findByText('Save 2 files before moving Harbor to its own window?');
    await act(async () => void fireEvent.click(screen.getByTestId('save-first-save')));
    await waitFor(() => expect((screen.getByTestId('save-first-save') as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText('Save 1 file before moving Harbor to its own window?')).toBeTruthy();
    expect(screen.getByTestId('save-first-files').textContent).toBe('src/availability.ts');
    expect(settled).toBe(false);
    expect(popOut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('save-first-cancel'));
    expect(await moving).toBeUndefined();
    expect(popOut).not.toHaveBeenCalled();
    expect(useSessionStore.getState().drafts[ROUTINE_EDITOR]).toBe('Check the weekly view');
    expect(useEditorStore.getState().byCwd[worktreePath]!.tabs[0]!.dirty).toBe(true);
  });
});

describe('what the main window says about a project that is out', () => {
  it('a project window that refused a quit asked elsewhere: “Harbor” has unsaved edits in its window, with Show window', async () => {
    useWindowsStore.getState().apply({ popped: [], handover: [], projects: [HARBOR] });
    const focusProject = vi.spyOn(api.windows, 'focusProject').mockResolvedValue(true);
    render(<Toaster />);
    act(() => applyEventToStores({ type: 'window.quitRefused', projectId: HARBOR }));
    expect(useAppStore.getState().notices).toHaveLength(1);
    expect(useAppStore.getState().notices[0]).toMatchObject({
      level: 'info', message: '“Harbor” has unsaved edits in its window', detail: 'Save or discard them there, then quit again.',
    });
    expect(screen.getByText('“Harbor” has unsaved edits in its window')).toBeTruthy();
    expect(screen.getByText('Save or discard them there, then quit again.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show window' }));
    expect(focusProject).toHaveBeenCalledWith(HARBOR, undefined);
  });

  it('the card for a project removed while out says it is no longer in MuxCode, with Show window and no Move back here', async () => {
    useWindowsStore.setState({ tookOver: true });
    useWindowsStore.getState().apply({ popped: [], handover: [], projects: [HARBOR] });
    useProjectsStore.setState({ projects: loaded.projects.projects.filter((p) => p.id !== HARBOR) });
    window.history.replaceState(null, '', `/#/w/${HARBOR}`);
    useUiStore.setState({ route: { name: 'workspace', projectId: HARBOR } });
    const focusProject = vi.spyOn(api.windows, 'focusProject').mockResolvedValue(true);
    render(<App />);
    const card = await screen.findByTestId('project-out-placeholder');
    expect(card.getAttribute('data-conversation-id')).toBeNull();
    expect(card.getAttribute('data-gone')).toBe('true');
    expect(screen.getByText('This project is no longer in MuxCode')).toBeTruthy();
    expect(screen.queryByTestId('project-out-move-back')).toBeNull();
    expect(screen.queryByTestId('project-out-status')).toBeNull();
    fireEvent.click(screen.getByTestId('project-out-show-window'));
    expect(focusProject).toHaveBeenCalledWith(HARBOR, undefined);
  });
});
