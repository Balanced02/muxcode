// @vitest-environment jsdom
// Mission Control (DESIGN §6.8): grouping of SessionSummary[] into columns, filter counts, card time, footer lines, and the view
// against the mock backend (summaries.changed patches the board; clicking a card opens the session).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissionControlView } from '../../../../src/renderer/src/components/mission/MissionControlView';
import {
  accountAlerts, groupMission, missionCounts, sessionsLine, worktreesLine,
} from '../../../../src/renderer/src/components/mission/missionModel';
import { cardTime } from '@shared/transcript/mission';
import { api } from '../../../../src/renderer/src/lib/api';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { account, flush, installDomPolyfills, limitedUsage, loadMockStores, project, summary } from './helpers';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

const projects = [project('p-harbor', 'Harbor'), project('p-tempo', 'Tempo'), project('p-lumen', 'Lumen Studio')];
const accounts = [account('a-claude', 'claude', { color: '#D97757' }), account('a-work', 'claude-work'), account('a-ops', 'claude-ops', { status: 'needs_signin' })];
const summaries = [
  summary('carer', 'p-harbor', 'awaiting', { accountId: 'a-work', updatedAt: NOW - 2 * MIN }),
  summary('repeat', 'p-tempo', 'running', { accountId: 'a-claude', updatedAt: NOW - 1 * MIN, activity: { kind: 'tool', text: 'bash npm test', at: NOW - 72_000 } }),
  summary('routine', 'p-harbor', 'idle', { accountId: 'a-work', updatedAt: NOW - 120 * MIN }),
  summary('tokens', 'p-tempo', 'review', { accountId: 'a-work', updatedAt: NOW - 60 * MIN, changes: { files: 2, additions: 38, deletions: 9 } }),
  summary('sync', 'p-harbor', 'running', { accountId: 'a-claude', updatedAt: NOW - 6 * MIN, live: { accountId: 'a-work', phase: 'running' } }),
  summary('stray', 'p-gone', 'idle', { updatedAt: NOW - 3 * MIN }),
];
const ids = (list: { conversation: { id: string } }[]) => list.map((s) => s.conversation.id);

describe('missionModel (pure)', () => {
  it('counts every status plus all', () => {
    expect(missionCounts(summaries)).toEqual({ all: 6, running: 2, awaiting: 1, review: 1, idle: 2 });
    expect(missionCounts([])).toEqual({ all: 0, running: 0, awaiting: 0, review: 0, idle: 0 });
  });

  it('groups by status: four columns in board order, newest first; a filter keeps only its column', () => {
    const cols = groupMission(summaries, { groupBy: 'status', filter: 'all', projects, accounts });
    expect(cols.map((c) => c.title)).toEqual(['Running', 'Awaiting you', 'Ready to review', 'Idle']);
    expect(ids(cols[0]!.items)).toEqual(['repeat', 'sync']);
    expect(ids(cols[3]!.items)).toEqual(['stray', 'routine']);
    const running = groupMission(summaries, { groupBy: 'status', filter: 'running', projects, accounts });
    expect(running.map((c) => c.status)).toEqual(['running']);
    // an empty status column still shows when unfiltered
    expect(groupMission([], { groupBy: 'status', filter: 'all', projects, accounts }).map((c) => c.items.length)).toEqual([0, 0, 0, 0]);
  });

  it('groups by project: store order, awaiting > running > review > idle inside, unknown projects in "Other"', () => {
    const cols = groupMission(summaries, { groupBy: 'project', filter: 'all', projects, accounts });
    expect(cols.map((c) => c.title)).toEqual(['Harbor', 'Tempo', 'Lumen Studio', 'Other']);
    expect(ids(cols[0]!.items)).toEqual(['carer', 'sync', 'routine']);
    expect(ids(cols[1]!.items)).toEqual(['repeat', 'tokens']);
    expect(cols[2]!.items).toEqual([]);
    expect(ids(cols[3]!.items)).toEqual(['stray']);
    // filtered boards drop empty project columns
    expect(groupMission(summaries, { groupBy: 'project', filter: 'review', projects, accounts }).map((c) => c.title)).toEqual(['Tempo']);
  });

  it('groups by account: the live account wins over the summary account; sessions without one go to "No account"', () => {
    const cols = groupMission(summaries, { groupBy: 'account', filter: 'all', projects, accounts });
    expect(cols.map((c) => c.title)).toEqual(['claude', 'claude-work', 'claude-ops', 'No account']);
    expect(ids(cols[0]!.items)).toEqual(['repeat']);
    expect(ids(cols[1]!.items)).toEqual(['carer', 'sync', 'tokens', 'routine']);
    expect(cols[1]!.color).toBe('#8C7AE6');
    expect(ids(cols[3]!.items)).toEqual(['stray']);
    expect(groupMission(summaries, { groupBy: 'account', filter: 'idle', projects, accounts }).map((c) => c.title)).toEqual(['claude-work', 'No account']);
  });

  it('card time: running shows the current step duration, others how long ago', () => {
    expect(cardTime(summaries[1]!, NOW)).toBe('1m 12s');
    expect(cardTime({ ...summaries[1]!, activity: { kind: 'tool', text: 'x', at: NOW - 8_000 } }, NOW)).toBe('8s');
    expect(cardTime(summaries[0]!, NOW)).toBe('2m');
    expect(cardTime(summaries[2]!, NOW)).toBe('2h');
    expect(cardTime({ ...summaries[2]!, conversation: { ...summaries[2]!.conversation, updatedAt: NOW - 30 * 60 * MIN } }, NOW)).toBe('1d');
    expect(cardTime({ ...summaries[2]!, conversation: { ...summaries[2]!.conversation, updatedAt: NOW - 1000 } }, NOW)).toBe('now');
  });

  it('footer lines and account alerts', () => {
    expect(sessionsLine(summaries, 3)).toBe('6 sessions across 3 projects');
    expect(sessionsLine(summaries.slice(0, 1), 1)).toBe('1 session across 1 project');
    // Project count is the number of projects that EXIST (not just those with a session): projects with no sessions still count.
    expect(sessionsLine([], 4)).toBe('0 sessions across 4 projects');
    expect(worktreesLine(summaries)).toBe('1 worktree with changes');
    expect(worktreesLine([])).toBe('all worktrees clean');
    const alerts = accountAlerts(accounts, { 'a-work': limitedUsage('a-work', NOW) }, NOW);
    expect(alerts.map((a) => [a.text.replace(/resets .*/, 'resets …'), a.tone])).toEqual([
      ['claude-ops needs reconnecting', 'error'],
      ['claude-work limited · resets …', 'warning'],
    ]);
  });
});

describe('MissionControlView (mock backend)', () => {
  let disconnect: () => void;
  beforeAll(async () => {
    installDomPolyfills();
    disconnect = await loadMockStores();
  });
  afterAll(() => disconnect());
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('muxcode.mission.view', 'board');   // these cases cover the board; the inbox has its own tests
    window.location.hash = '#/mission';
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders the status board from projects.summaries with counts, cards and the footer', async () => {
    render(<MissionControlView />);
    await flush();
    const columns = screen.getAllByTestId('mission-column');
    expect(columns.map((c) => within(c).getByRole('heading').textContent)).toEqual(['Running', 'Awaiting you', 'Ready to review', 'Idle']);
    const counts = useProjectsStore.getState().summaries.reduce<Record<string, number>>((m, s) => ({ ...m, [s.status]: (m[s.status] ?? 0) + 1 }), {});
    expect(within(columns[1]!).getAllByTestId('mission-card')).toHaveLength(counts.awaiting ?? 0);
    expect(screen.getByRole('radio', { name: /^All/ }).textContent).toBe(`All${useProjectsStore.getState().summaries.length}`);

    // The awaiting "Availability sync fix" card carries the question and "paused on question"; the card spine uses the account colour.
    const sync = screen.getAllByTestId('mission-card').find((c) => c.getAttribute('data-conversation-id') === 'conv-availability')!;
    expect(sync.textContent).toContain('Overwrite the generated migration?');
    expect(sync.textContent).toContain('paused on question');
    expect((sync.firstElementChild as HTMLElement).style.backgroundColor).not.toBe('');

    const footer = screen.getByTestId('mission-status');
    expect(footer.textContent).toContain('11 sessions across 4 projects');   // Mission Control lists routine runs too
    expect(footer.textContent).toContain('claude-ops needs reconnecting');
  });

  it('filter tabs narrow the board; clicking a card opens the session', async () => {
    render(<MissionControlView />);
    await flush();
    fireEvent.click(screen.getByRole('radio', { name: /^Awaiting you/ }));
    expect(screen.getAllByTestId('mission-column').map((c) => within(c).getByRole('heading').textContent)).toEqual(['Awaiting you']);
    fireEvent.click(screen.getAllByTestId('mission-card')[0]!);
    await flush();
    expect(window.location.hash).toMatch(/^#\/s\/conv-/);
  });

  it('patches the board from summaries.changed', async () => {
    render(<MissionControlView />);
    await flush();
    const before = screen.getAllByTestId('mission-card').length;
    await act(async () => {
      await api.conversations.archive('conv-expo-sdk');
      await api.projects.summaries().then((s) => useProjectsStore.getState().applySummaries(s));
      await flush();
    });
    expect(screen.getAllByTestId('mission-card')).toHaveLength(before - 1);
  });

  it('shows an empty state without sessions and an error state when loading fails', async () => {
    const real = useProjectsStore.getState();
    act(() => useProjectsStore.setState({ summaries: [], status: { ...real.status, summaries: 'ready' } }));
    render(<MissionControlView />);
    expect(screen.getByText('No sessions yet')).toBeTruthy();
    act(() => useProjectsStore.setState({ status: { ...real.status, summaries: 'error' }, errors: { summaries: 'backend unavailable' } }));
    expect(screen.getByText("Couldn't load sessions")).toBeTruthy();
    expect(screen.getByText('backend unavailable')).toBeTruthy();
    await act(async () => {
      await useProjectsStore.getState().loadSummaries();
    });
    expect(screen.getAllByTestId('mission-card').length).toBeGreaterThan(0);
  });
});
