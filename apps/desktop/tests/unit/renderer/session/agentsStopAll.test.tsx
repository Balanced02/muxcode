// @vitest-environment jsdom
// Stop all in the Agents header (DESIGN §6.1, ARCHITECTURE §5.8 · TF 5.8): the composer's Stop stops the turn only, so the background
// work has its own stop — shown while two or more backgrounded tasks can be stopped (never the running turn's own foreground Bash or
// sub-agent), behind a confirmation like the workflow's Stop, one stop_task per task; a task ending under the open confirmation neither
// pulls it away nor leaves it to reopen by itself. Placeholder data only.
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

vi.mock('../../../../src/renderer/src/components/session/agents/office/officeAvailability', () => ({ officeAvailability: () => ({ ok: true }) }));
vi.mock('../../../../src/renderer/src/components/session/agents/office/OfficeView', () => ({ default: () => <div data-testid="office-view" /> }));

const CONV = 'conv-agents-stop-all';
const NOW = Date.now();
const agent = (id: string, p: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id, kind: 'agent', status: 'running', background: true, title: `Index berths ${id}`, agentType: 'general-purpose', source: 'live', startedAt: NOW - 30_000, ...p,
});
const shell: BackgroundTask = { id: 'b0000001', kind: 'shell', status: 'running', background: true, title: 'npm run dev', source: 'live' };

let tasks: BackgroundTask[] = [];

beforeAll(installDomShims);
beforeEach(() => {
  useBackgroundStore.setState({ byConv: {}, requested: {} });
  useAgentsViewStore.setState({ byConv: {}, office: { losses: 0 } });
  useAppStore.setState({ settings: { agentsView: 'list' } as AppSettings });
  vi.spyOn(api, 'onEvent').mockReturnValue(() => {});
  vi.spyOn(api.conversations, 'backgroundTasks').mockImplementation(async () => tasks);
  vi.spyOn(api.conversations, 'stopBackgroundTask').mockResolvedValue(undefined);
  vi.spyOn(api.conversations, 'watchAgents').mockResolvedValue([]);
  vi.spyOn(api.conversations, 'unwatchAgents').mockResolvedValue(undefined);
  vi.spyOn(api.conversations, 'agentTranscript').mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderTab() {
  render(<AgentsTab conversationId={CONV} account={{ alias: 'claude-work', color: '#8C7AE6' }} chosenModel="opus" />);
  await screen.findByTestId('agents-tab');
}

describe('Stop all', () => {
  it('stops every task the app can stop, one stop_task each, after a confirmation', async () => {
    tasks = [agent('a1'), agent('a2'), shell, agent('a3', { status: 'completed' }), agent('a4', { source: 'disk' }), agent('a5', { ambient: true })];
    await renderTab();
    fireEvent.click(await screen.findByTestId('agents-stop-all'));
    const dialog = await screen.findByRole('dialog', { name: 'Stop all background work?' });
    expect(dialog.textContent).toContain('3');
    expect(api.conversations.stopBackgroundTask).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop all' }));
    await waitFor(() => expect(api.conversations.stopBackgroundTask).toHaveBeenCalledTimes(3));
    expect(vi.mocked(api.conversations.stopBackgroundTask).mock.calls.map((c) => c[1]).sort()).toEqual(['a1', 'a2', 'b0000001']);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop all background work?' })).toBeNull());
  });

  it('Cancel stops nothing', async () => {
    tasks = [agent('a1'), agent('a2')];
    await renderTab();
    fireEvent.click(await screen.findByTestId('agents-stop-all'));
    const dialog = await screen.findByRole('dialog', { name: 'Stop all background work?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.conversations.stopBackgroundTask).not.toHaveBeenCalled();
  });

  it('is not offered for a single task, or for tasks only the terminal can stop', async () => {
    tasks = [agent('a1'), agent('a2', { status: 'stopped' })];
    await renderTab();
    await screen.findByText(/Index berths a1/);
    expect(screen.queryByTestId('agents-stop-all')).toBeNull();
    cleanup();
    tasks = [agent('a1', { source: 'disk' }), agent('a2', { source: 'disk' })];
    useBackgroundStore.setState({ byConv: {}, requested: {} });
    await renderTab();
    await screen.findByText(/Index berths a1/);
    expect(screen.queryByTestId('agents-stop-all')).toBeNull();
  });

  it("never counts or stops a foreground task: the running turn's own command or sub-agent goes on (TF 5.8)", async () => {
    const foreground: BackgroundTask = { id: 'bfg000001', kind: 'shell', status: 'running', background: false, title: 'npm test', source: 'live' };
    tasks = [foreground, agent('a1')];
    await renderTab();
    await screen.findByText(/Index berths a1/);
    expect(screen.queryByTestId('agents-stop-all')).toBeNull();   // one backgrounded task: its own Stop is enough
    cleanup();
    tasks = [foreground, agent('a1', { background: false }), agent('a2'), agent('a3')];
    useBackgroundStore.setState({ byConv: {}, requested: {} });
    await renderTab();
    fireEvent.click(await screen.findByTestId('agents-stop-all'));
    const dialog = await screen.findByRole('dialog', { name: 'Stop all background work?' });
    expect(dialog.textContent).toContain('the 2 agents');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop all' }));
    await waitFor(() => expect(api.conversations.stopBackgroundTask).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.conversations.stopBackgroundTask).mock.calls.map((c) => c[1]).sort()).toEqual(['a2', 'a3']);
  });

  it('a task finishing under the open confirmation keeps it open; once closed it never reopens by itself', async () => {
    tasks = [agent('a1'), agent('a2')];
    await renderTab();
    fireEvent.click(await screen.findByTestId('agents-stop-all'));
    await screen.findByRole('dialog', { name: 'Stop all background work?' });
    act(() => useBackgroundStore.getState().apply(CONV, [agent('a1'), agent('a2', { status: 'completed', endedAt: Date.now() })]));
    const dialog = screen.getByRole('dialog', { name: 'Stop all background work?' });
    expect(screen.queryByTestId('agents-stop-all')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    act(() => useBackgroundStore.getState().apply(CONV, [agent('a1'), agent('a2', { status: 'completed', endedAt: Date.now() }), agent('a3')]));
    await screen.findByTestId('agents-stop-all');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.conversations.stopBackgroundTask).not.toHaveBeenCalled();
  });
});
