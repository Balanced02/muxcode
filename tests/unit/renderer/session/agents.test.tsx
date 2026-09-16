// @vitest-environment jsdom
// Agents tab (contract C; ⌘6): Running / Finished groups, workflow expansion to phases + agents, Stop (confirm) → stopBackgroundTask,
// and a read-only transcript drawer → agentTranscript. Synthetic placeholder data only. The store is seeded via api.conversations.backgroundTasks.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { BackgroundTask } from '@shared/transcript/background';
import { AgentsTab } from '../../../../src/renderer/src/components/session/agents/AgentsTab';
import { api } from '../../../../src/renderer/src/lib/api';
import { useBackgroundStore } from '../../../../src/renderer/src/state/backgroundStore';
import { installDomShims } from './fixtures';

const CONV = 'conv-agents';

const agentRunning: BackgroundTask = {
  id: 'a1', kind: 'agent', status: 'running', background: true, title: 'Review the diff', source: 'live',
  agentType: 'reviewer', model: 'claude-sonnet-4-6', startedAt: 1_000, lastActivity: 'Reading src/app.ts',
  usage: { tokens: 1200, toolUses: 3, durationMs: 5_000 }, worktree: { path: '/tmp/wt', branch: 'worktree-a1' },
};
const workflowRunning: BackgroundTask = {
  id: 'w1', kind: 'workflow', status: 'running', background: true, title: 'Verify', name: 'Verify', source: 'live',
  summary: 'Verify the changes',
  workflow: {
    runId: 'wf_1', agentCount: 2,
    phases: [{ index: 0, title: 'Plan' }, { index: 1, title: 'Build' }],
    agents: [
      { index: 0, label: 'Draft the plan', phaseIndex: 0, phaseTitle: 'Plan', state: 'done', agentId: 'wfa0' },
      { index: 1, label: 'Build it', phaseIndex: 1, phaseTitle: 'Build', state: 'running', agentId: 'wfa1' },
    ],
  },
};
const agentDone: BackgroundTask = {
  id: 'a2', kind: 'agent', status: 'completed', background: true, title: 'Earlier sweep', source: 'live', usage: { durationMs: 3_000 },
};
const TASKS = [agentRunning, workflowRunning, agentDone];

beforeAll(installDomShims);

beforeEach(() => {
  useBackgroundStore.setState({ byConv: {}, requested: {} });
  vi.spyOn(api, 'onEvent').mockReturnValue(() => {}); // no live event stream in the test; seed only via the fetch
  vi.spyOn(api.conversations, 'backgroundTasks').mockResolvedValue(TASKS);
  vi.spyOn(api.conversations, 'stopBackgroundTask').mockResolvedValue(undefined);
  vi.spyOn(api.conversations, 'agentTranscript').mockResolvedValue([
    { kind: 'user', id: 'u1', text: 'Review the diff for regressions', ts: 1, segmentIndex: 0 },
    { kind: 'assistant_text', id: 't1', text: 'I left two notes on the diff.', ts: 2, segmentIndex: 0 },
  ] as ChatItem[]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderTab() {
  render(<AgentsTab conversationId={CONV} />);
  await screen.findByTestId('agents-tab');
}

describe('AgentsTab', () => {
  it('seeds from conversations.backgroundTasks and splits tasks into Running and Finished with counts', async () => {
    await renderTab();
    expect(api.conversations.backgroundTasks).toHaveBeenCalledWith(CONV);

    const runningGroup = document.querySelector('[data-group="running"]')!;
    expect(runningGroup).toBeTruthy();
    expect(within(runningGroup as HTMLElement).getByText('Running').closest('h2')!.textContent).toBe('Running2');
    // Running holds the live agent + the live workflow (the finished agent is collapsed away).
    expect(within(runningGroup as HTMLElement).getAllByTestId('agent-row')).toHaveLength(1);
    expect(within(runningGroup as HTMLElement).getByTestId('workflow-row')).toBeTruthy();

    // The live agent can be stopped (source live + live status); its worktree branch chip shows.
    expect(within(runningGroup as HTMLElement).getByTestId('agent-stop')).toBeTruthy();
    expect(screen.getByText('worktree-a1')).toBeTruthy();

    // Finished is a collapsed toggle with a count; expanding it reveals the completed agent (no Stop).
    const toggle = screen.getByTestId('agents-finished-toggle');
    expect(toggle.textContent).toBe('Finished1');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    const finishedGroup = document.querySelector('[data-group="finished"]')!;
    const finishedRow = within(finishedGroup as HTMLElement).getByTestId('agent-row');
    expect(finishedRow.getAttribute('data-status')).toBe('completed');
    expect(within(finishedRow).queryByTestId('agent-stop')).toBeNull();
    expect(within(finishedRow).getByText('Completed')).toBeTruthy();
  });

  it('expands the workflow to its phases and per-agent state rows', async () => {
    await renderTab();
    const workflow = screen.getByTestId('workflow-row');
    // A running workflow starts expanded.
    const phases = within(workflow).getByTestId('workflow-phases');
    expect(within(phases).getByText('Plan')).toBeTruthy();
    expect(within(phases).getByText('Build')).toBeTruthy();
    const agentRows = within(phases).getAllByTestId('workflow-agent');
    expect(agentRows.map((r) => r.getAttribute('data-state'))).toEqual(['done', 'running']);
    expect(within(phases).getByText('Draft the plan')).toBeTruthy();
    expect(within(phases).getByText('Build it')).toBeTruthy();
    // "1/2 agents · 1 running" in the row meta.
    expect(within(workflow).getByText(/1\/2 agents · 1 running/)).toBeTruthy();
  });

  it('Stop asks for confirmation, then calls conversations.stopBackgroundTask', async () => {
    await renderTab();
    fireEvent.click(screen.getByTestId('agent-stop'));
    const dialog = await screen.findByRole('dialog', { name: /Stop agent/i });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(api.conversations.stopBackgroundTask).toHaveBeenCalledWith(CONV, 'a1'));
  });

  it('opening a task opens the read-only drawer and loads its transcript via conversations.agentTranscript', async () => {
    await renderTab();
    fireEvent.click(screen.getByTestId('agent-open'));
    expect(await screen.findByTestId('agent-transcript-drawer')).toBeTruthy();
    await waitFor(() =>
      expect(api.conversations.agentTranscript).toHaveBeenCalledWith(
        CONV,
        expect.objectContaining({ taskId: 'a1', agentId: 'a1', limit: 200 }),
      ),
    );
    const drawer = screen.getByTestId('agent-transcript-drawer');
    await within(drawer).findByText('I left two notes on the diff.');
  });

  it('opening a workflow agent loads its transcript scoped by runId + agentId', async () => {
    await renderTab();
    const workflow = screen.getByTestId('workflow-row');
    const firstAgent = within(workflow).getAllByTestId('workflow-agent')[0]!;
    fireEvent.click(firstAgent);
    expect(await screen.findByTestId('agent-transcript-drawer')).toBeTruthy();
    await waitFor(() =>
      expect(api.conversations.agentTranscript).toHaveBeenCalledWith(
        CONV,
        expect.objectContaining({ runId: 'wf_1', agentId: 'wfa0', taskId: 'w1' }),
      ),
    );
  });
});
