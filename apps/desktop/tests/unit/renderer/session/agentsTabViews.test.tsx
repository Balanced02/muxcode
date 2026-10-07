// @vitest-environment jsdom
// The Agents tab's three views (DESIGN §6.1 "Agents view styles"; ARCHITECTURE §5.8e): the Settings default, the header toggle, one
// live-activity watch that only Graph and Office hold, Office falling back to Graph (unsupported, or it stopped) with a banner,
// the empty and shells-only states, the scope picker, "N other tasks", the one Stop per workflow, and the 5 s refresh that only
// terminal / external sessions get. The Office chunk is mocked here; its scene is tested by screenshots, not jsdom.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@shared/models';
import type { BackgroundTask } from '@shared/transcript/background';
import { AgentsTab } from '../../../../src/renderer/src/components/session/agents/AgentsTab';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAgentsViewStore } from '../../../../src/renderer/src/state/agentsViewStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useBackgroundStore } from '../../../../src/renderer/src/state/backgroundStore';
import { installDomShims } from './fixtures';

const h = vi.hoisted(() => ({
  office: { ok: true } as { ok: true } | { ok: false; reason: string },
  throwOffice: false,
}));

vi.mock('../../../../src/renderer/src/components/session/agents/office/officeAvailability', () => ({
  officeAvailability: () => h.office,
}));
vi.mock('../../../../src/renderer/src/components/session/agents/office/OfficeView', () => ({
  default: () => {
    if (h.throwOffice) throw new Error('Failed to fetch the office chunk.');
    return <div data-testid="office-view">Office</div>;
  },
}));

const CONV = 'conv-agents-views';
const NOW = Date.now();

const wf = (id: string, p: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id, kind: 'workflow', status: 'running', background: true, title: id, name: id, source: 'live', startedAt: NOW - 60_000,
  workflow: {
    runId: `run-${id}`,
    phases: [{ index: 0, title: 'Implement' }, { index: 1, title: 'Verify' }],
    agents: [
      { index: 0, label: 'Schedule writer', phaseIndex: 0, state: 'running', agentId: `${id}-a0` },
      { index: 1, label: 'Test runner', phaseIndex: 1, state: 'queued', agentId: `${id}-a1` },
    ],
  },
  ...p,
});
const shell: BackgroundTask = { id: 'sh', kind: 'shell', status: 'running', background: true, title: 'npm run dev', source: 'live' };
const monitor: BackgroundTask = { id: 'mon', kind: 'monitor', status: 'running', background: true, title: 'Watch the deploy', source: 'live' };

let tasks: BackgroundTask[] = [];

beforeAll(installDomShims);

beforeEach(() => {
  h.office = { ok: true };
  h.throwOffice = false;
  tasks = [wf('w1'), shell, monitor];
  useBackgroundStore.setState({ byConv: {}, requested: {} });
  useAgentsViewStore.setState({ byConv: {}, office: { losses: 0 } });
  useAppStore.setState({ settings: { agentsView: 'graph' } as AppSettings });
  vi.spyOn(api, 'onEvent').mockReturnValue(() => {});
  vi.spyOn(api.conversations, 'backgroundTasks').mockImplementation(async () => tasks);
  vi.spyOn(api.conversations, 'stopBackgroundTask').mockResolvedValue(undefined);
  vi.spyOn(api.conversations, 'watchAgents').mockResolvedValue([]);
  vi.spyOn(api.conversations, 'unwatchAgents').mockResolvedValue(undefined);
  vi.spyOn(api.conversations, 'agentTranscript').mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function renderTab() {
  const r = render(<AgentsTab conversationId={CONV} account={{ alias: 'claude-work', color: '#8C7AE6' }} chosenModel="opus" />);
  await screen.findByTestId('agents-tab');
  return r;
}
const viewOf = () => screen.getByTestId('agents-tab').getAttribute('data-view');
const toggle = () => screen.getByRole('radiogroup', { name: 'Agents view' });
const pick = (name: RegExp) => fireEvent.click(within(toggle()).getByRole('radio', { name }));

describe('Agents tab views', () => {
  it('opens on the Settings default (Graph) and watches live activity once', async () => {
    await renderTab();
    expect(viewOf()).toBe('graph');
    expect(await screen.findByTestId('agents-graph')).toBeTruthy();
    await waitFor(() => expect(api.conversations.watchAgents).toHaveBeenCalledTimes(1));
    expect(api.conversations.watchAgents).toHaveBeenCalledWith(CONV);
  });

  it('a List default opens the List, which never watches', async () => {
    useAppStore.setState({ settings: { agentsView: 'list' } as AppSettings });
    await renderTab();
    expect(viewOf()).toBe('list');
    await new Promise((r) => setTimeout(r, 0));
    expect(api.conversations.watchAgents).not.toHaveBeenCalled();
  });

  it('Graph → List unwatches, List → Graph watches again, Graph ↔ Office keeps the one watch', async () => {
    await renderTab();
    await waitFor(() => expect(api.conversations.watchAgents).toHaveBeenCalledTimes(1));
    pick(/Office/);
    expect(await screen.findByTestId('office-view')).toBeTruthy();
    expect(viewOf()).toBe('office');
    pick(/Graph/);
    expect(viewOf()).toBe('graph');
    expect(api.conversations.watchAgents).toHaveBeenCalledTimes(1);
    expect(api.conversations.unwatchAgents).not.toHaveBeenCalled();
    pick(/List/);
    expect(viewOf()).toBe('list');
    await waitFor(() => expect(api.conversations.unwatchAgents).toHaveBeenCalledWith(CONV));
    pick(/Graph/);
    await waitFor(() => expect(api.conversations.watchAgents).toHaveBeenCalledTimes(2));
    // The toggle is this window run's choice only; it never touches the persisted default.
    expect(useAppStore.getState().settings?.agentsView).toBe('graph');
  });

  it('Office unsupported: disabled with its reason, and a preferred Office falls back to Graph with a banner', async () => {
    h.office = { ok: false, reason: "Office needs WebGL 2 with hardware graphics, which isn't available here." };
    useAgentsViewStore.setState({ byConv: { [CONV]: { view: 'office' } }, office: { losses: 0 } });
    await renderTab();
    expect(viewOf()).toBe('graph');
    const office = within(toggle()).getByRole('radio', { name: /^Office, unavailable: Office needs WebGL 2/ });
    expect(office.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText("Office isn't available: Office needs WebGL 2 with hardware graphics, which isn't available here. Showing Graph.")).toBeTruthy();
    fireEvent.click(office);
    expect(viewOf()).toBe('graph');
  });

  it('Office that fails to load falls back to Graph, and Try again remounts it', async () => {
    h.throwOffice = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useAgentsViewStore.setState({ byConv: { [CONV]: { view: 'office' } }, office: { losses: 0 } });
    await renderTab();
    await screen.findByText('Office stopped: Failed to fetch the office chunk.');
    expect(viewOf()).toBe('graph');
    h.throwOffice = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('office-view')).toBeTruthy();
    expect(viewOf()).toBe('office');
  });

  it('no background work: the empty state, no header, no watch', async () => {
    tasks = [];
    render(<AgentsTab conversationId={CONV} />);
    expect(await screen.findByText('No background work')).toBeTruthy();
    expect(screen.queryByTestId('agents-header')).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(api.conversations.watchAgents).not.toHaveBeenCalled();
  });

  it('only shells and monitors: the List, with Graph and Office saying why they are off', async () => {
    tasks = [shell, monitor];
    await renderTab();
    await waitFor(() => expect(screen.getByTestId('agents-list')).toBeTruthy());
    expect(viewOf()).toBe('list');
    expect(within(toggle()).getByRole('radio', { name: /^Graph, unavailable: Nothing to draw/ }).getAttribute('aria-disabled')).toBe('true');
    expect(within(toggle()).getByRole('radio', { name: /^Office, unavailable: Nothing to draw/ })).toBeTruthy();
    expect(api.conversations.watchAgents).not.toHaveBeenCalled();
  });

  it('two workflows: a scope picker in the header', async () => {
    tasks = [wf('w1'), wf('w2', { status: 'completed', endedAt: NOW - 1_000 })];
    await renderTab();
    const picker = await screen.findByRole('combobox', { name: 'Show agents of' });
    expect(picker.textContent).toContain('w1');
  });

  it('keeps the workflow on screen when it ends while another runs, until it is gone or another is picked (D1)', async () => {
    tasks = [wf('w1')];
    await renderTab();
    const title = () => within(screen.getByTestId('agents-header')).getByText(/^w\d$/).textContent;
    await waitFor(() => expect(title()).toBe('w1'));

    // w1 finishes and a busier w2 is live: the default rule alone would jump to w2.
    const ended = wf('w1', { status: 'completed', endedAt: Date.now() });
    const busy = wf('w2', {
      startedAt: NOW - 1_000,
      workflow: {
        runId: 'run-w2',
        phases: [{ index: 0, title: 'Implement' }],
        agents: [0, 1, 2].map((i) => ({ index: i, label: `Writer ${i}`, phaseIndex: 0, state: 'running' as const, agentId: `w2-a${i}` })),
      },
    });
    act(() => useBackgroundStore.getState().apply(CONV, [ended, busy]));
    const picker = () => screen.getByRole('combobox', { name: 'Show agents of' });
    await waitFor(() => expect(picker()).toBeTruthy());
    expect(picker().textContent).toContain('w1');
    // Still there after a view switch.
    pick(/Office/);
    pick(/Graph/);
    expect(picker().textContent).toContain('w1');

    // The shown workflow leaves the session's data: back to the default rule.
    act(() => useBackgroundStore.getState().apply(CONV, [busy, wf('w3', { status: 'completed', endedAt: Date.now() })]));
    await waitFor(() => expect(picker().textContent).toContain('w2'));

    // An explicit pick wins over the live work.
    act(() => useAgentsViewStore.getState().setScope(CONV, 'wf:w3'));
    await waitFor(() => expect(picker().textContent).toContain('w3'));
  });

  it('remembers the scope on screen per session: leaving the tab or the session and coming back keeps it while it exists (L4)', async () => {
    const OTHER = 'conv-agents-views-other';
    vi.mocked(api.conversations.backgroundTasks).mockImplementation(async (id: string) => (id === OTHER ? [wf('o1')] : tasks));
    const tab = (conversationId: string) => <AgentsTab conversationId={conversationId} account={{ alias: 'claude-work', color: '#8C7AE6' }} chosenModel="opus" />;
    const header = () => screen.getByTestId('agents-header');
    const picker = () => screen.getByRole('combobox', { name: 'Show agents of' });

    tasks = [wf('w1')];
    const first = await renderTab();
    await waitFor(() => expect(within(header()).getByText(/^w1$/)).toBeTruthy());
    // w1 ends and a busier w2 goes live: the default rule alone would jump to w2, the shown scope keeps w1 (D1).
    const ended = wf('w1', { status: 'completed', endedAt: Date.now() });
    const busy = wf('w2', {
      startedAt: NOW - 1_000,
      workflow: {
        runId: 'run-w2',
        phases: [{ index: 0, title: 'Implement' }],
        agents: [0, 1, 2].map((i) => ({ index: i, label: `Writer ${i}`, phaseIndex: 0, state: 'running' as const, agentId: `w2-a${i}` })),
      },
    });
    tasks = [ended, busy];
    act(() => useBackgroundStore.getState().apply(CONV, tasks));
    await waitFor(() => expect(picker().textContent).toContain('w1'));

    // Leave the Agents tab (it unmounts) and come back: still w1, not the live w2.
    first.unmount();
    const again = await renderTab();
    await waitFor(() => expect(picker()).toBeTruthy());
    expect(picker().textContent).toContain('w1');
    expect(useAgentsViewStore.getState().byConv[CONV]?.shownKey).toBe('wf:w1');

    // Another session shows its own work, and switching back brings w1 back, not the live work.
    again.rerender(tab(OTHER));
    await waitFor(() => expect(within(header()).getByText(/^o1$/)).toBeTruthy());
    again.rerender(tab(CONV));
    await waitFor(() => expect(picker().textContent).toContain('w1'));
    expect(useAgentsViewStore.getState().byConv[OTHER]?.shownKey).toBe('wf:o1');

    // The memory is not a new write on every render: the same scope again is a no-op.
    const byConv = useAgentsViewStore.getState().byConv;
    useAgentsViewStore.getState().setShown(CONV, 'wf:w1');
    expect(useAgentsViewStore.getState().byConv).toBe(byConv);

    // An explicit pick still wins...
    act(() => useAgentsViewStore.getState().setScope(CONV, 'wf:w2'));
    await waitFor(() => expect(picker().textContent).toContain('w2'));
    act(() => useAgentsViewStore.getState().setScope(CONV, undefined));
    // ...and a remembered scope that has gone falls back to the default rules.
    again.unmount();
    useAgentsViewStore.getState().setShown(CONV, 'wf:w1');
    tasks = [busy, wf('w3', { status: 'completed', endedAt: Date.now() })];
    act(() => useBackgroundStore.getState().apply(CONV, tasks));
    await renderTab();
    await waitFor(() => expect(picker().textContent).toContain('w2'));
  });

  it('"2 other tasks" switches to the List', async () => {
    await renderTab();
    fireEvent.click(await screen.findByRole('button', { name: '2 other tasks' }));
    expect(viewOf()).toBe('list');
    expect(screen.queryByRole('button', { name: '2 other tasks' })).toBeNull();
  });

  it('one Stop per workflow, behind a confirmation', async () => {
    await renderTab();
    fireEvent.click(await screen.findByTestId('agents-stop-workflow'));
    const dialog = await screen.findByRole('dialog', { name: /Stop workflow/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(api.conversations.stopBackgroundTask).toHaveBeenCalledWith(CONV, 'w1'));
  });

  it('a confirmation whose workflow ended goes with its Stop, and never comes back by itself', async () => {
    await renderTab();
    fireEvent.click(await screen.findByTestId('agents-stop-workflow'));
    await screen.findByRole('dialog', { name: /Stop workflow/ });
    act(() => useBackgroundStore.getState().apply(CONV, [wf('w1', { status: 'completed', endedAt: Date.now() }), shell, monitor]));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Stop workflow/ })).toBeNull());
    act(() => useBackgroundStore.getState().apply(CONV, [wf('w1'), shell, monitor]));   // resumed: stoppable again
    await screen.findByTestId('agents-stop-workflow');
    expect(screen.queryByRole('dialog', { name: /Stop workflow/ })).toBeNull();
    expect(api.conversations.stopBackgroundTask).not.toHaveBeenCalled();
  });

  it('re-reads the task list every 5 s only while a terminal / external task is live', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await renderTab();
    await waitFor(() => expect(api.conversations.backgroundTasks).toHaveBeenCalledTimes(1));
    act(() => vi.advanceTimersByTime(12_000));
    expect(api.conversations.backgroundTasks).toHaveBeenCalledTimes(1);
    cleanup();

    tasks = [wf('w-disk', { source: 'disk' })];
    useBackgroundStore.setState({ byConv: {}, requested: {} });
    vi.mocked(api.conversations.backgroundTasks).mockClear();
    await renderTab();
    await waitFor(() => expect(api.conversations.backgroundTasks).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('agents-stop-workflow')).toBeNull();
    expect(screen.getByText('/tasks')).toBeTruthy();
    act(() => vi.advanceTimersByTime(5_000));
    expect(api.conversations.backgroundTasks).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(5_000));
    expect(api.conversations.backgroundTasks).toHaveBeenCalledTimes(3);
  });
});
