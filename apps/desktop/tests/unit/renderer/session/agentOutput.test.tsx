// @vitest-environment jsdom
// The Agents List's 2.1.292 additions (DESIGN §6.1; ARCHITECTURE §5.8, §6; TF 5.8): a background shell's row expands in place to its
// Output (conversations.taskOutput, read once a second only while open, visible and live, once more when it ends, never after an
// answer that will not change), the reason line under a shell stopped at its background time limit, the asked effort and "from
// <agent>" in the meta, and the monitor panel's Effort and Started by rows. Placeholder data only.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskOutputResult } from '@shared/agents/taskOutput';
import { buildAgentsView } from '@shared/agents/viewModel';
import type { BackgroundTask } from '@shared/transcript/background';
import { AgentRow } from '../../../../src/renderer/src/components/session/agents/AgentRow';
import { agentMetaParts } from '../../../../src/renderer/src/components/session/agents/agentsModel';
import { nodeMetaParts } from '../../../../src/renderer/src/components/session/agents/graph/agentVisuals';
import { MonitorSidebar } from '../../../../src/renderer/src/components/session/agents/monitor/MonitorSidebar';
import { TASK_OUTPUT_POLL_MS, TASK_OUTPUT_RETRIES } from '../../../../src/renderer/src/components/session/agents/useTaskOutput';
import { api } from '../../../../src/renderer/src/lib/api';
import { installDomShims } from './fixtures';

const CONV = 'conv-shells';
const NOW = 1_800_000_000_000;

const shell = (o: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id: 'bdevsrv01', kind: 'shell', wireType: 'local_bash', status: 'running', background: true, title: 'Start the dev server', source: 'live',
  startedAt: NOW - 60_000, ...o,
});

const ok = (output: string, o: Partial<Extract<TaskOutputResult, { ok: true }>> = {}): TaskOutputResult =>
  ({ ok: true, output, totalBytes: output.length, truncated: false, at: NOW, ...o });

/** Let the awaited read land. */
const settle = () => act(async () => {
  await Promise.resolve();
  await Promise.resolve();
});

function renderRow(task: BackgroundTask, parentTitle?: string) {
  const props = { conversationId: CONV, now: NOW, onOpenTranscript: vi.fn(), onStop: vi.fn(async () => undefined), ...(parentTitle ? { parentTitle } : {}) };
  const view = render(<AgentRow task={task} {...props} />);
  return { rerender: (t: BackgroundTask) => view.rerender(<AgentRow task={t} {...props} />) };
}

let visibility: DocumentVisibilityState = 'visible';

beforeAll(installDomShims);

beforeEach(() => {
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  vi.spyOn(api.conversations, 'taskOutput').mockResolvedValue(ok(''));
  vi.spyOn(api.app, 'copyText').mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a background shell row expands to its Output', () => {
  it('reads nothing until opened, then once a second while open, live and visible; stops on collapse', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.mocked(api.conversations.taskOutput).mockResolvedValue(ok('\x1b[32mVITE\x1b[39m ready in 312 ms\n'));
    renderRow(shell());
    const toggle = screen.getByTestId('agent-output-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    act(() => vi.advanceTimersByTime(5 * TASK_OUTPUT_POLL_MS));
    expect(api.conversations.taskOutput).not.toHaveBeenCalled();

    fireEvent.click(toggle);
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(1);
    expect(api.conversations.taskOutput).toHaveBeenLastCalledWith(CONV, 'bdevsrv01');
    expect(screen.getByTestId('agent-output-text').textContent).toBe('VITE ready in 312 ms'); // escape codes stripped
    act(() => vi.advanceTimersByTime(TASK_OUTPUT_POLL_MS));
    await settle();
    act(() => vi.advanceTimersByTime(TASK_OUTPUT_POLL_MS));
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(3);

    // Hidden window: no reads; visible again: one at once, then the poll.
    visibility = 'hidden';
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    act(() => vi.advanceTimersByTime(5 * TASK_OUTPUT_POLL_MS));
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(3);
    visibility = 'visible';
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(4);

    fireEvent.click(toggle);
    expect(screen.queryByTestId('agent-output')).toBeNull();
    act(() => vi.advanceTimersByTime(5 * TASK_OUTPUT_POLL_MS));
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(4);
  });

  it('reads once more when the task ends, then stops; a finished row reads once when opened', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.mocked(api.conversations.taskOutput).mockResolvedValue(ok('tick-1\n'));
    const { rerender } = renderRow(shell());
    fireEvent.click(screen.getByTestId('agent-output-toggle'));
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(1);

    vi.mocked(api.conversations.taskOutput).mockResolvedValue(ok('tick-1\ntick-2\n\n[exited with code 0]\n'));
    rerender(shell({ status: 'completed', endedAt: NOW }));
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('agent-output-text').textContent).toBe('tick-1\ntick-2\n\n[exited with code 0]');
    act(() => vi.advanceTimersByTime(10 * TASK_OUTPUT_POLL_MS));
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(2);
  });

  it('stops for good on an answer that will not change, and says why', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.mocked(api.conversations.taskOutput).mockResolvedValue({ ok: false, reason: 'unsupported' });
    renderRow(shell());
    const toggle = screen.getByTestId('agent-output-toggle');
    fireEvent.click(toggle);
    await settle();
    const note = screen.getByTestId('agent-output-note');
    expect(note.getAttribute('data-reason')).toBe('unsupported');
    expect(note.textContent).toMatch(/version of Claude Code/);
    act(() => vi.advanceTimersByTime(5 * TASK_OUTPUT_POLL_MS));
    await settle();
    // Closed and opened again: still nothing asked.
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(1);
  });

  it("a finished row whose read fails tries again, then says so instead of reading on for good; reopening tries afresh", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.mocked(api.conversations.taskOutput).mockRejectedValue(new Error('get_task_output timed out'));
    renderRow(shell({ status: 'completed', endedAt: NOW }));
    const toggle = screen.getByTestId('agent-output-toggle');
    fireEvent.click(toggle);
    await settle();
    expect(screen.getByTestId('agent-output').getAttribute('data-state')).toBe('loading');
    for (let i = 0; i < TASK_OUTPUT_RETRIES; i++) {
      act(() => vi.advanceTimersByTime(TASK_OUTPUT_POLL_MS));
      await settle();
    }
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(1 + TASK_OUTPUT_RETRIES);
    expect(screen.getByTestId('agent-output-note').getAttribute('data-reason')).toBe('failed');
    expect(screen.queryByText('Reading the output…')).toBeNull();
    act(() => vi.advanceTimersByTime(60 * TASK_OUTPUT_POLL_MS));
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(1 + TASK_OUTPUT_RETRIES);

    vi.mocked(api.conversations.taskOutput).mockResolvedValue(ok('done\n\n[exited with code 0]\n'));
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await settle();
    expect(screen.getByTestId('agent-output-text').textContent).toBe('done\n\n[exited with code 0]');
  });

  it('a finished row whose first read fails shows the output a retry brings', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.mocked(api.conversations.taskOutput).mockRejectedValueOnce(new Error('get_task_output timed out')).mockResolvedValue(ok('done\n'));
    renderRow(shell({ status: 'completed', endedAt: NOW }));
    fireEvent.click(screen.getByTestId('agent-output-toggle'));
    await settle();
    act(() => vi.advanceTimersByTime(TASK_OUTPUT_POLL_MS));
    await settle();
    expect(screen.getByTestId('agent-output-text').textContent).toBe('done');
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(2);
  });

  it('keeps the output it showed when the last read finds the process gone (the session stopped under it)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.mocked(api.conversations.taskOutput).mockResolvedValue(ok('VITE ready\n'));
    const { rerender } = renderRow(shell());
    fireEvent.click(screen.getByTestId('agent-output-toggle'));
    await settle();
    vi.mocked(api.conversations.taskOutput).mockResolvedValue({ ok: false, reason: 'not-live' });
    rerender(shell({ status: 'ended' }));
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('agent-output-text').textContent).toBe('VITE ready');
    expect(screen.queryByTestId('agent-output-note')).toBeNull();
    act(() => vi.advanceTimersByTime(5 * TASK_OUTPUT_POLL_MS));
    await settle();
    expect(api.conversations.taskOutput).toHaveBeenCalledTimes(2);
  });

  it('a truncated tail says "Last 8 KB" and drops its partial first line; collapsed it shows the newest 12 lines; Copy copies all', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    vi.mocked(api.conversations.taskOutput).mockResolvedValue(ok(`ne 0\n${lines.join('\n')}\n`, { truncated: true, totalBytes: 20_038 }));
    renderRow(shell({ status: 'completed', endedAt: NOW }));
    fireEvent.click(screen.getByTestId('agent-output-toggle'));
    await settle();
    const block = screen.getByTestId('agent-output');
    expect(within(block).getByText('Last 8 KB')).toBeTruthy();
    expect(screen.getByTestId('agent-output-text').textContent).toBe(lines.slice(-12).join('\n'));
    fireEvent.click(within(block).getByRole('button', { name: 'Show all 30 lines' }));
    expect(screen.getByTestId('agent-output-text').textContent).toBe(lines.join('\n'));
    fireEvent.click(within(block).getByRole('button', { name: 'Copy output' }));
    expect(api.app.copyText).toHaveBeenCalledWith(lines.join('\n'));
  });

  it('only a chat session\'s local_bash task has an Output: an MCP monitor or a disk row does not', () => {
    renderRow(shell({ id: 'mwatch001', kind: 'monitor', wireType: 'monitor_mcp' }));
    expect(screen.queryByTestId('agent-output-toggle')).toBeNull();
    cleanup();
    renderRow(shell({ source: 'disk' }));
    expect(screen.queryByTestId('agent-output-toggle')).toBeNull();
  });
});

describe('why it stopped, the effort and the parent', () => {
  it('a shell stopped at its background time limit carries the reason line; a plain stop does not', () => {
    renderRow(shell({ status: 'stopped', endedAt: NOW, stopReason: 'time_limit', summary: 'Background command "Start the dev server" was stopped after reaching its background time limit' }));
    expect(screen.getByTestId('agent-stop-reason').textContent).toBe('Stopped at its background time limit');
    cleanup();
    renderRow(shell({ status: 'stopped', endedAt: NOW }));
    expect(screen.queryByTestId('agent-stop-reason')).toBeNull();
  });

  it('the List meta names the asked effort and the agent that started the task', () => {
    const agent: BackgroundTask = {
      id: 'a1', kind: 'agent', status: 'running', background: true, title: 'Check the fees', source: 'live', agentType: 'researcher',
      model: 'claude-sonnet-4-6', effort: 'high', startedAt: NOW - 65_000,
    };
    expect(agentMetaParts(agent, NOW, 'Survey the berths')).toEqual(['researcher', 'claude-sonnet-4-6', 'high effort', 'from Survey the berths', '1m']);
    expect(agentMetaParts({ ...agent, effort: undefined }, NOW)).toEqual(['researcher', 'claude-sonnet-4-6', '1m']);
    renderRow(shell(), 'Survey the berths');
    expect(screen.getByTestId('agent-row').textContent).toContain('from Survey the berths');
  });

  it('a card\'s meta and the monitor panel\'s DETAILS show the effort, and Started by names the parent agent', () => {
    const tasks: BackgroundTask[] = [
      { id: 'ag-parent', kind: 'agent', status: 'running', background: true, title: 'Survey the berths', source: 'live', startedAt: NOW - 90_000 },
      { id: 'ag-child', kind: 'agent', status: 'running', background: true, title: 'Check the fees', source: 'live', agentType: 'researcher', model: 'sonnet', effort: 'xhigh', parentTaskId: 'ag-parent', startedAt: NOW - 30_000 },
    ];
    const node = buildAgentsView({ tasks, now: NOW }).scope!.byKey['ag-child']!;
    expect(nodeMetaParts(node)).toEqual(['researcher', 'sonnet', 'xhigh effort']);
    expect(nodeMetaParts(buildAgentsView({ tasks, now: NOW }).scope!.byKey['ag-parent']!)).toEqual([]);
    render(<MonitorSidebar node={node} now={NOW} />);
    const details = screen.getByRole('region', { name: 'Details' });
    const row = (k: string) => within(details).getByText(k).nextElementSibling?.textContent;
    expect(row('Effort')).toBe('xhigh');
    expect(row('Started by')).toBe('Survey the berths');
  });
});
