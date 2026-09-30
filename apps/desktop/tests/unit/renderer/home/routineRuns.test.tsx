// @vitest-environment jsdom
// The Routines page's tabs (DESIGN §6.11 · ARCHITECTURE §6, §5.17): Routines (#/routines) and Runs (#/routines/runs) with counts and the
// live mark, ←/→ between them; the Runs tab lists every routine's runs whatever the project — live first, a row with a session opens its
// chat and Back returns to the tab, skipped / failed / gone runs say so — "All runs (N)" opens it filtered to one routine, and the empty
// state. A row with a session carries the sidebar row's menu (⋯, right-click, Shift+F10): rename in place, archive and delete through the
// sidebar's own actions and dialogs. The tab waits for the session summaries (skeleton, or an error with Try again) instead of calling
// every started run "Archived or removed" before they load.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '@shared/models';
import type { RoutineView } from '@shared/routines';
import { RoutinesView } from '../../../../src/renderer/src/components/routines/RoutinesView';
import { RunsTab } from '../../../../src/renderer/src/components/routines/RunsTab';
import { buildRunRows } from '../../../../src/renderer/src/components/routines/routinesModel';
import { api } from '../../../../src/renderer/src/lib/api';
import { subscribeLocation, type Route } from '../../../../src/renderer/src/lib/router';
import { MOCK_ACCOUNT_IDS, MOCK_PROJECT_IDS, MOCK_ROUTINE_CONVERSATION_ID, MOCK_ROUTINE_ID } from '../../../../src/renderer/src/mock/data';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useRoutinesStore } from '../../../../src/renderer/src/state/routinesStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { seedStores, stubDom, tick } from './fixtures';

const HOUR = 3_600_000;

function prSummary(now: number): RoutineView {
  return {
    id: MOCK_ROUTINE_ID, name: 'Morning PR summary', projectId: MOCK_PROJECT_IDS.harbor, accountId: MOCK_ACCOUNT_IDS.work,
    prompt: 'Summarise the pull requests opened since yesterday morning.', permissionMode: 'default', schedule: { kind: 'weekdays', time: '09:00' },
    enabled: true, createdAt: now - 240 * HOUR, updatedAt: now - 240 * HOUR, nextRunAt: now + 5 * HOUR,
    runs: [
      { id: 'run-3', at: now - 1 * HOUR, trigger: 'manual', status: 'started', conversationId: 'conv-pr-live' },
      { id: 'run-2', at: now - 3 * HOUR, scheduledFor: now - 3 * HOUR, trigger: 'schedule', status: 'started', conversationId: MOCK_ROUTINE_CONVERSATION_ID },
      { id: 'run-1', at: now - 27 * HOUR, trigger: 'catchup', status: 'skipped', reason: 'claude-work is limited · resets 2:00 PM' },
    ],
  };
}

function depsCheck(now: number): RoutineView {
  return {
    id: 'routine-deps', name: 'Nightly dependency check', projectId: MOCK_PROJECT_IDS.tempo, accountId: MOCK_ACCOUNT_IDS.claude,
    prompt: 'List outdated dependencies.', permissionMode: 'default', schedule: { kind: 'daily', time: '02:00' }, enabled: true,
    createdAt: now - 240 * HOUR, updatedAt: now - 240 * HOUR, nextRunAt: now + 8 * HOUR,
    runs: [{ id: 'deps-1', at: now - 5 * HOUR, trigger: 'schedule', status: 'failed', reason: 'claude needs to be connected again' }],
  };
}

/** A running session of the PR routine (Run now an hour ago), next to the mock's idle one. */
function addLiveRun(now: number): void {
  const store = useProjectsStore.getState();
  const base = store.summaries.find((s) => s.conversation.id === MOCK_ROUTINE_CONVERSATION_ID)!;
  const live: SessionSummary = {
    ...structuredClone(base),
    status: 'running',
    live: { conversationId: 'conv-pr-live', phase: 'running', mode: 'chat', accountId: MOCK_ACCOUNT_IDS.work, permissionMode: 'default', pendingPermissions: [] },
  };
  live.conversation = { ...live.conversation, id: 'conv-pr-live', title: 'Morning PR summary · today', createdAt: now - HOUR, updatedAt: now - 60_000 };
  store.applySummaries([...store.summaries, live]);
}

let unsubscribe: () => void = () => undefined;

async function renderView(list: RoutineView[], route: Route = { name: 'routines' }) {
  window.location.hash = route.name === 'routines' && route.tab === 'runs' ? '#/routines/runs' : '#/routines';
  useUiStore.setState({ route });
  vi.spyOn(api.routines, 'list').mockResolvedValue(list);
  render(<RoutinesView />);
  await act(tick);
}

const rows = (section: string) => within(screen.getByRole('region', { name: section })).getAllByTestId('routine-run-row');
/** The row's own button (it opens the session); the ⋯ is a separate button beside it. */
const opener = (row: HTMLElement) => row.querySelector<HTMLElement>('[data-run-open]')!;
const moreFor = (row: HTMLElement) => within(row).getByRole('button', { name: /^More actions for / });

beforeAll(stubDom);
beforeEach(() => {
  seedStores();
  useRoutinesStore.setState({ routines: [], status: 'idle', runsFilter: undefined });
  // Like bootstrap: hash changes reach the ui store (the view reads its tab from the route).
  unsubscribe = subscribeLocation((loc) => useUiStore.getState().setLocation(loc));
});
afterEach(() => {
  unsubscribe();
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('Routines page tabs', () => {
  it('Routines and Runs with counts; ←/→ switch tabs through the route; Runs carries the live mark; New routine stays in the header', async () => {
    const now = Date.now();
    addLiveRun(now);
    await renderView([prSummary(now), depsCheck(now)]);
    const tablist = screen.getByRole('tablist', { name: 'Routines views' });
    const routinesTab = within(tablist).getByRole('tab', { name: /^Routines/ });
    const runsTab = within(tablist).getByRole('tab', { name: /^Runs/ });
    expect(routinesTab.getAttribute('aria-selected')).toBe('true');
    expect(routinesTab.textContent).toBe('Routines2');
    expect(runsTab.textContent).toBe('Runs4');   // two PR sessions, a skipped PR run, a dependency check that didn't start
    expect(within(runsTab).getByRole('img', { name: '1 routine run running' })).toBeTruthy();
    expect(screen.getAllByRole('article')).toHaveLength(2);

    routinesTab.focus();
    fireEvent.keyDown(routinesTab, { key: 'ArrowRight' });
    await act(tick);
    expect(window.location.hash).toBe('#/routines/runs');
    expect(useUiStore.getState().route).toEqual({ name: 'routines', tab: 'runs' });
    expect(screen.getByRole('tab', { name: /^Runs/ }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Runs/ }));
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe('routines-tab-runs');
    expect(screen.getByTestId('routine-runs')).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.getByTestId('routine-new')).toBeTruthy();
    // Switching tabs is not a place Back returns to.
    expect(useUiStore.getState().backStack.some((r) => r.name === 'routines')).toBe(false);

    fireEvent.keyDown(screen.getByRole('tab', { name: /^Runs/ }), { key: 'ArrowLeft' });
    await act(tick);
    expect(window.location.hash).toBe('#/routines');
    expect(screen.getAllByRole('article')).toHaveLength(2);
    fireEvent.click(screen.getByRole('tab', { name: /^Runs/ }));
    await act(tick);
    expect(window.location.hash).toBe('#/routines/runs');
  });
});

describe('Runs tab', () => {
  it("lists every routine's runs, live first; a session row opens its chat and Back returns here; skipped and failed runs say why", async () => {
    const now = Date.now();
    addLiveRun(now);
    await renderView([prSummary(now), depsCheck(now)], { name: 'routines', tab: 'runs' });

    const live = rows('Running now');
    expect(live).toHaveLength(1);
    expect(live[0]!.textContent).toContain('Morning PR summary · today');
    expect(live[0]!.textContent).toMatch(/Morning PR summary · Harbor · claude-work · Run now · /);
    expect(live[0]!.textContent).toMatch(/Running$/);
    expect(live[0]!.querySelector('[data-mark="running"]')).toBeTruthy();   // the sidebar's running mark (decorative: the label says it)
    expect(live[0]!.getAttribute('aria-label')).toBeNull();

    const earlier = rows('Earlier');
    expect(earlier.map((r) => r.getAttribute('data-state'))).toEqual(['idle', 'failed', 'skipped']);   // newest first
    expect(opener(earlier[0]!).tagName).toBe('BUTTON');
    expect(earlier[0]!.textContent).toMatch(/^Morning PR summary · .*Morning PR summary · Harbor · claude-work · Scheduled · .*Idle$/);
    expect(earlier[1]!.tagName).toBe('DIV');   // no session to open
    expect(within(earlier[1]!).queryByRole('button')).toBeNull();
    expect(earlier[1]!.textContent).toMatch(/^Nightly dependency check.*Tempo · claude · Scheduled/);
    expect(within(earlier[1]!).getByTitle('claude needs to be connected again')).toBeTruthy();
    expect(earlier[1]!.textContent).toMatch(/Didn't start$/);
    expect(earlier[1]!.querySelector('[data-mark="failed"]')!.getAttribute('title')).toBe("Didn't start");
    expect(earlier[2]!.textContent).toContain('Caught up');
    expect(within(earlier[2]!).getByTitle('claude-work is limited · resets 2:00 PM')).toBeTruthy();
    expect(earlier[2]!.textContent).toMatch(/Skipped$/);

    fireEvent.click(opener(earlier[0]!));
    await act(tick);
    expect(window.location.hash).toBe(`#/s/${MOCK_ROUTINE_CONVERSATION_ID}`);
    act(() => useUiStore.getState().back());
    await act(tick);
    expect(window.location.hash).toBe('#/routines/runs');
    expect(useUiStore.getState().route).toEqual({ name: 'routines', tab: 'runs' });
  });

  it('a deleted routine\'s session stays as "Deleted routine"; a run whose session was archived or removed opens nothing', async () => {
    const now = Date.now();
    const pr = prSummary(now);
    pr.runs = [{ id: 'run-9', at: now - 2 * HOUR, trigger: 'schedule', status: 'started', conversationId: 'conv-archived-run' }];
    const store = useProjectsStore.getState();
    // The mock's tagged session now belongs to a routine that was deleted.
    store.applySummaries(store.summaries.map((s) => (s.conversation.id === MOCK_ROUTINE_CONVERSATION_ID
      ? { ...s, conversation: { ...s.conversation, routineId: 'routine-deleted' } } : s)));
    await renderView([pr], { name: 'routines', tab: 'runs' });
    expect(screen.queryByRole('region', { name: 'Running now' })).toBeNull();
    const earlier = rows('Earlier');
    expect(earlier.map((r) => r.getAttribute('data-state'))).toEqual(['gone', 'idle']);
    expect(earlier[0]!.tagName).toBe('DIV');
    expect(earlier[0]!.textContent).toMatch(/^Morning PR summary.*Archived or removed$/);
    expect(earlier[1]!.textContent).toMatch(/Deleted routine · Harbor · claude-work/);
    // The filter offers the routines that have runs; the deleted routine's rows stay under "All routines".
    expect(screen.getByRole('combobox', { name: 'Show runs of' }).textContent).toContain('All routines');
  });

  it('"All runs (N)" on a card opens the Runs tab filtered to that routine; the filter survives opening a run and coming Back', async () => {
    const now = Date.now();
    addLiveRun(now);
    await renderView([prSummary(now), depsCheck(now)]);
    const deps = screen.getByRole('article', { name: 'Nightly dependency check' });
    const pr = screen.getByRole('article', { name: 'Morning PR summary' });
    expect(within(deps).getByRole('button', { name: 'All runs (1)' })).toBeTruthy();
    fireEvent.click(within(pr).getByRole('button', { name: 'All runs (3)' }));
    await act(tick);
    expect(window.location.hash).toBe('#/routines/runs');
    expect(useRoutinesStore.getState().runsFilter).toBe(MOCK_ROUTINE_ID);
    expect(screen.getByRole('combobox', { name: 'Show runs of' }).textContent).toContain('Morning PR summary');
    expect(screen.getAllByTestId('routine-run-row')).toHaveLength(3);
    expect(screen.queryByText(/Nightly dependency check/)).toBeNull();

    fireEvent.click(opener(rows('Running now')[0]!));
    await act(tick);
    expect(window.location.hash).toBe('#/s/conv-pr-live');
    act(() => useUiStore.getState().back());
    await act(tick);
    expect(window.location.hash).toBe('#/routines/runs');
    expect(screen.getAllByTestId('routine-run-row')).toHaveLength(3);

    act(() => useRoutinesStore.getState().setRunsFilter(undefined));
    expect(screen.getAllByTestId('routine-run-row')).toHaveLength(4);
    expect(screen.getByRole('combobox', { name: 'Show runs of' }).textContent).toContain('All routines');
  });

  it('empty: "No runs yet" says where runs are listed; New routine is offered only when there are no routines', async () => {
    const store = useProjectsStore.getState();
    store.applySummaries(store.summaries.filter((s) => !s.conversation.routineId));
    await renderView([], { name: 'routines', tab: 'runs' });
    const panel = screen.getByTestId('routine-runs');
    expect(within(panel).getByText('No runs yet')).toBeTruthy();
    expect(within(panel).getByText('Each run starts a new session. Runs are listed here, not under their project.')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'New routine' }));
    await act(tick);
    expect(await screen.findByRole('dialog', { name: 'New routine' })).toBeTruthy();
    cleanup();

    const idle = prSummary(Date.now());
    idle.runs = [];
    await renderView([idle], { name: 'routines', tab: 'runs' });
    expect(within(screen.getByTestId('routine-runs')).getByText('No runs yet')).toBeTruthy();
    expect(within(screen.getByTestId('routine-runs')).queryByRole('button', { name: 'New routine' })).toBeNull();
    expect(screen.getByTestId('routine-new')).toBeTruthy();   // the header's stays
  });
});

describe("Runs row menu (the sidebar row's, DESIGN §0 R1: a routine's run session is in no sidebar group)", () => {
  const RUNS: Route = { name: 'routines', tab: 'runs' };
  // Each item's label, without its shortcut or its line of explanation (DESIGN §6.20: Open in New Window has one).
  const menuLabels = (menu: HTMLElement) =>
    within(menu).getAllByRole('menuitem').map((el) =>
      el.textContent?.replace(el.querySelector('[data-menu-description]')?.textContent ?? '', '').replace(/F2|⌘⇧A|⌘⇧O/g, '').trim());
  const sessionRow = () => rows('Earlier').find((r) => r.getAttribute('data-state') === 'idle')!;
  const pick = async (row: HTMLElement, item: RegExp | string) => {
    fireEvent.click(moreFor(row));
    const menu = await screen.findByRole('menu', { name: 'Session actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: item }));
    await act(tick);
  };

  it("a row with a session has the sidebar row's actions from its ⋯, right-click and Shift+F10; a run without a session has none", async () => {
    const now = Date.now();
    addLiveRun(now);
    await renderView([prSummary(now), depsCheck(now)], RUNS);
    const [idle, failed] = rows('Earlier');
    expect([idle, failed].map((r) => r!.getAttribute('data-state'))).toEqual(['idle', 'failed']);
    const more = moreFor(idle!);
    expect(more.getAttribute('aria-label')).toMatch(/^More actions for Morning PR summary · /);
    // Its own button beside the row's (never nested in it), shown on hover and on keyboard focus in the row.
    expect(opener(idle!).contains(more)).toBe(false);
    expect(more.className).toContain('opacity-0');
    expect(more.className).toContain('group-hover/run:opacity-100');
    expect(more.className).toContain('group-focus-within/run:opacity-100');

    fireEvent.click(more);
    let menu = await screen.findByRole('menu', { name: 'Session actions' });
    expect(menuLabels(menu)).toEqual([
      'Open in New Window', 'Rename', 'Switch account…', 'Open in terminal', 'Copy resume command', 'Archive', 'Delete session and transcripts…',
    ]);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(more.className).toContain('opacity-100');
    fireEvent.keyDown(menu, { key: 'Escape' });
    await act(tick);
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.contextMenu(idle!, { clientX: 120, clientY: 140 });
    menu = await screen.findByRole('menu', { name: 'Session actions' });
    expect(menuLabels(menu)).toHaveLength(7);
    fireEvent.keyDown(menu, { key: 'Escape' });
    await act(tick);

    fireEvent.keyDown(opener(idle!), { key: 'F10', shiftKey: true });
    expect(await screen.findByRole('menu', { name: 'Session actions' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await act(tick);

    // Nothing to act on in a run that didn't start: no ⋯, and right-click opens nothing.
    expect(within(failed!).queryByRole('button', { name: /^More actions/ })).toBeNull();
    fireEvent.contextMenu(failed!, { clientX: 120, clientY: 200 });
    await act(tick);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Archive goes through the sidebar\'s archive: the row becomes an archived run, the page stays on Runs, the notice says where it waits', async () => {
    const archive = vi.spyOn(api.conversations, 'archive').mockResolvedValue();
    const now = Date.now();
    addLiveRun(now);
    await renderView([prSummary(now)], RUNS);
    expect(rows('Earlier').map((r) => r.getAttribute('data-state'))).toEqual(['idle', 'skipped']);
    const title = useProjectsStore.getState().summaries.find((s) => s.conversation.id === MOCK_ROUTINE_CONVERSATION_ID)!.conversation.title;

    await pick(sessionRow(), 'Archive');
    expect(archive).toHaveBeenCalledWith(MOCK_ROUTINE_CONVERSATION_ID);
    expect(useProjectsStore.getState().summaries.some((s) => s.conversation.id === MOCK_ROUTINE_CONVERSATION_ID)).toBe(false);
    // The run record stays; its session is gone from every list, so the row says so and opens nothing.
    const earlier = rows('Earlier');
    expect(earlier.map((r) => r.getAttribute('data-state'))).toEqual(['gone', 'skipped']);
    expect(earlier[0]!.textContent).toMatch(/Archived or removed$/);
    expect(within(earlier[0]!).queryByRole('button')).toBeNull();
    expect(window.location.hash).toBe('#/routines/runs');
    const notice = useAppStore.getState().notices.at(-1);
    expect(notice?.message).toBe(`Archived “${title}”`);
    expect(notice?.detail).toContain('Settings › Storage');
  });

  it('archiving the routine session that is on screen leaves it for the Runs tab, not the project overview', async () => {
    vi.spyOn(api.conversations, 'archive').mockResolvedValue();
    const routines = [prSummary(Date.now())];
    window.location.hash = `#/s/${MOCK_ROUTINE_CONVERSATION_ID}`;
    useUiStore.setState({ route: { name: 'session', conversationId: MOCK_ROUTINE_CONVERSATION_ID, tab: 'chat' } });
    // The tab on its own, with that session's route current: the menu's Archive is the sidebar's archiveSession, whose "leave the
    // session on screen" step is what is checked here.
    render(<RunsTab routines={routines} rows={buildRunRows({ routines, summaries: useProjectsStore.getState().summaries })} summariesReady onNewRoutine={() => undefined} />);
    await pick(sessionRow(), 'Archive');
    expect(useUiStore.getState().route).toEqual({ name: 'routines', tab: 'runs' });
    expect(window.location.hash).toBe('#/routines/runs');
  });

  it('Delete session and transcripts… opens the sidebar\'s preview-gated dialog and removes through the same code', async () => {
    const PROFILE = '/Users/alex/.claude-work/projects/-Users-alex-Projects-harbor';
    const SID = '00000000-0000-4000-9000-000000000007';
    const preview = vi.spyOn(api.conversations, 'previewRemove').mockResolvedValue({
      transcripts: [{ path: `${PROFILE}/${SID}.jsonl`, accountAlias: 'claude-work', sizeBytes: 2_048 }], fileHistory: [], otherPaths: [], blocked: [],
    });
    const remove = vi.spyOn(api.conversations, 'remove').mockResolvedValue({
      removed: true, deleted: [`${PROFILE}/${SID}.jsonl`], worktreeRemoved: false, blocked: [],
    });
    const now = Date.now();
    await renderView([prSummary(now)], RUNS);
    await pick(sessionRow(), /Delete session and transcripts/);
    const dialog = await screen.findByRole('dialog', { name: /^Delete .Morning PR summary · / });
    await act(tick);
    expect(preview).toHaveBeenCalledWith(MOCK_ROUTINE_CONVERSATION_ID);
    expect(within(dialog).getByRole('region', { name: 'Transcripts that are deleted' }).textContent).toContain('1 file · 2.0 KB');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));
    await act(tick);
    expect(remove).toHaveBeenCalledWith(MOCK_ROUTINE_CONVERSATION_ID, { transcripts: true });
    expect(rows('Earlier').find((r) => r.getAttribute('data-state') === 'idle')).toBeUndefined();
    expect(useAppStore.getState().notices.at(-1)?.message).toMatch(/^Deleted “Morning PR summary · .*” and 1 file from disk$/);
  });

  it('Remove worktree… is offered for a worktree MuxCode created and opens the sidebar\'s dialog', async () => {
    const path = '/Users/alex/.muxcode/worktrees/harbor/session-pr-summary';
    const store = useProjectsStore.getState();
    store.applySummaries(store.summaries.map((s) => (s.conversation.id === MOCK_ROUTINE_CONVERSATION_ID
      ? { ...s, conversation: { ...s.conversation, worktree: { path, branch: 'session/pr-summary', baseBranch: 'main', createdByApp: true } } } : s)));
    const preview = vi.spyOn(api.git, 'previewRemoveWorktree').mockResolvedValue({
      path, branch: 'session/pr-summary', changedFiles: [], ignoredFiles: [], ignoredTruncated: false,
    });
    await renderView([prSummary(Date.now())], RUNS);
    await pick(sessionRow(), /Remove worktree/);
    const dialog = await screen.findByRole('dialog', { name: 'Remove this worktree?' });
    await act(tick);
    expect(preview).toHaveBeenCalledWith(MOCK_ROUTINE_CONVERSATION_ID);
    expect(dialog.textContent).toContain('It has no changed or ignored files.');
  });

  it('Rename (and F2) edits the title in place: Enter saves through conversations.rename and keeps focus on the row, Esc cancels', async () => {
    const rename = vi.spyOn(api.conversations, 'rename').mockImplementation(async (id, title) => {
      const c = useProjectsStore.getState().summaries.find((s) => s.conversation.id === id)!.conversation;
      return { ...c, title };
    });
    await renderView([prSummary(Date.now())], RUNS);
    const before = sessionRow().textContent;
    await pick(sessionRow(), /Rename/);
    const input = screen.getByRole('textbox', { name: 'Session title' }) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toMatch(/^Morning PR summary · /);
    fireEvent.change(input, { target: { value: '  PR   digest ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(tick);
    expect(rename).toHaveBeenCalledWith(MOCK_ROUTINE_CONVERSATION_ID, 'PR digest');
    expect(sessionRow().textContent).toMatch(/^PR digest/);
    expect(document.activeElement).toBe(opener(sessionRow()));

    fireEvent.keyDown(opener(sessionRow()), { key: 'F2' });
    const again = screen.getByRole('textbox', { name: 'Session title' });
    fireEvent.change(again, { target: { value: 'Something else' } });
    fireEvent.keyDown(again, { key: 'Escape' });
    await act(tick);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(sessionRow().textContent).toMatch(/^PR digest/);
    expect(before).not.toMatch(/^PR digest/);
  });

  it('a rename keeps what was typed when its row moves from "Running now" to "Earlier" (the run finished meanwhile)', async () => {
    const rename = vi.spyOn(api.conversations, 'rename').mockImplementation(async (id, title) => {
      const c = useProjectsStore.getState().summaries.find((s) => s.conversation.id === id)!.conversation;
      return { ...c, title };
    });
    const now = Date.now();
    addLiveRun(now);
    await renderView([prSummary(now)], RUNS);
    const liveOpener = () => document.querySelector<HTMLElement>('[data-run-open="conv-pr-live"]')!;
    expect(within(screen.getByRole('region', { name: 'Running now' })).getByText('Morning PR summary · today')).toBeTruthy();
    fireEvent.keyDown(liveOpener(), { key: 'F2' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Session title' }), { target: { value: 'Triage notes' } });

    // The run ends: its row leaves "Running now" for "Earlier", as a new element.
    const store = useProjectsStore.getState();
    store.applySummaries(store.summaries.map((x) => (x.conversation.id === 'conv-pr-live'
      ? { ...x, status: 'idle', live: { ...x.live!, phase: 'idle' } }
      : x)));
    await act(tick);
    expect(screen.queryByRole('region', { name: 'Running now' })).toBeNull();
    const input = screen.getByRole('textbox', { name: 'Session title' }) as HTMLInputElement;
    expect(input.value).toBe('Triage notes');
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe('Triage notes'.length);   // the caret at the end, not the text selected (a key would replace it)
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(tick);
    expect(rename).toHaveBeenCalledWith('conv-pr-live', 'Triage notes');
  });
});

describe('Runs tab before the session summaries have loaded', () => {
  it('shows a skeleton, not a list of "Archived or removed" runs, and no run counts; then the rows', async () => {
    const now = Date.now();
    addLiveRun(now);
    const all = useProjectsStore.getState().summaries;
    useProjectsStore.setState({ summaries: [], status: { ...useProjectsStore.getState().status, summaries: 'idle' } });
    let settle!: (list: SessionSummary[]) => void;
    const load = vi.spyOn(api.projects, 'summaries').mockReturnValue(new Promise<SessionSummary[]>((r) => { settle = r; }));
    await renderView([prSummary(now), depsCheck(now)], { name: 'routines', tab: 'runs' });

    expect(load).toHaveBeenCalledTimes(1);   // the page asks for them when nothing has
    const panel = screen.getByTestId('routine-runs');
    expect(within(panel).getByTestId('routine-runs-loading').getAttribute('aria-busy')).toBe('true');
    expect(within(panel).queryAllByTestId('routine-run-row')).toHaveLength(0);
    expect(panel.textContent).not.toContain('Archived or removed');
    expect(panel.textContent).not.toContain('No runs yet');
    expect(screen.getByRole('tab', { name: /^Runs/ }).textContent).toBe('Runs');

    await act(async () => settle(all));
    expect(screen.queryByTestId('routine-runs-loading')).toBeNull();
    expect(rows('Running now')).toHaveLength(1);
    expect(rows('Earlier').map((r) => r.getAttribute('data-state'))).toEqual(['idle', 'failed', 'skipped']);
    expect(screen.getByRole('tab', { name: /^Runs/ }).textContent).toBe('Runs4');
  });

  it('when they failed: the error and Try again, which loads them and shows the rows', async () => {
    const now = Date.now();
    const all = useProjectsStore.getState().summaries;
    useProjectsStore.setState({
      summaries: [], status: { ...useProjectsStore.getState().status, summaries: 'error' }, errors: { summaries: 'The session index could not be read' },
    });
    const load = vi.spyOn(api.projects, 'summaries').mockResolvedValue(all);
    await renderView([prSummary(now)], { name: 'routines', tab: 'runs' });

    const panel = screen.getByTestId('routine-runs');
    expect(within(panel).getByText("Couldn't load sessions")).toBeTruthy();
    expect(within(panel).getByText('The session index could not be read')).toBeTruthy();
    expect(within(panel).queryAllByTestId('routine-run-row')).toHaveLength(0);
    expect(panel.textContent).not.toContain('Archived or removed');
    expect(load).not.toHaveBeenCalled();

    fireEvent.click(within(panel).getByRole('button', { name: 'Try again' }));
    await act(tick);
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Couldn't load sessions")).toBeNull();
    // conv-pr-live was never created here, so that run really is gone; the mock's session is listed again.
    expect(rows('Earlier').map((r) => r.getAttribute('data-state'))).toEqual(['gone', 'idle', 'skipped']);
  });
});
