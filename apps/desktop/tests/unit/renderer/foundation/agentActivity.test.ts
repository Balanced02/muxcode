// Renderer plumbing for live agent activity (lib/agentActivity.ts) and its dev-mode mock (mock/agentActivityMock.ts). Renderer-side
// test: typechecked by tsconfig.web.json, run by vitest in the node environment (no window.mux, so `api` is the mock).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import { agentActivityOf, latestAgentActivity, pushAgentActivity, watchAgentActivity } from '../../../../src/renderer/src/lib/agentActivity';
import { MOCK_MAIN_CONVERSATION_ID } from '../../../../src/renderer/src/mock/data';
import { createMockMux } from '../../../../src/renderer/src/mock/mockMux';

type ActivityEvent = Extract<MuxEvent, { type: 'session.agentActivity' }>;

afterEach(() => {
  vi.useRealTimers();
});

describe('mock watchAgents', () => {
  it('plays live activity for the Agents tab\'s agents while watched, and stops when unwatched', async () => {
    vi.useFakeTimers();
    const mux = createMockMux();
    const events: ActivityEvent[] = [];
    mux.onEvent((e) => {
      if (e.type === 'session.agentActivity') events.push(e);
    });
    const seed = await mux.conversations.watchAgents(MOCK_MAIN_CONVERSATION_ID);
    const ids = seed.map((a) => a.agentId).sort();
    // The same ids the task list carries: sub-agents by task id, workflow agents by WorkflowAgentView.agentId. Queued ones have no
    // transcript yet, wfa-7 runs on the CLI's prose alone, and the finished terminal workflow is older than the 15 min seed window.
    expect(ids).toEqual([
      'agent-explore-auth', 'agent-migration-tests', 'agent-spacing-audit', 'agent-berth-types', 'agent-tide-sweep', 'agent-dues-check',
      'agent-failed-lint', 'wfa-0', 'wfa-1', 'wfa-2', 'wfa-6', 'wfa-9', 'wfa-10',
    ].sort());
    expect(seed.find((a) => a.agentId === 'agent-spacing-audit')).toMatchObject({ state: 'done' });
    expect(seed.find((a) => a.agentId === 'wfa-2')).toMatchObject({ runId: 'wf_00000000-000' });
    // The terminal agent that has written nothing for four minutes is past the 180 s watchdog: idle, with its one Read on screen.
    expect(seed.find((a) => a.agentId === 'agent-dues-check')).toMatchObject({ state: 'idle', current: { tool: 'Read', status: 'ok' } });

    await vi.advanceTimersByTimeAsync(12_000);
    expect(events.length).toBeGreaterThan(5);
    const seen = events.flatMap((e) => e.agents);
    // Every kind of monitor shows up: a diff, a command with its test run, a file read, a search.
    const kinds = new Set(seen.map((a) => a.current?.preview?.kind).filter(Boolean));
    expect([...kinds].sort()).toEqual(['bash', 'edit', 'read', 'search']);
    expect(seen.some((a) => a.state === 'tool')).toBe(true);
    expect(seen.some((a) => a.testSummary?.framework === 'vitest')).toBe(true);

    await mux.conversations.unwatchAgents(MOCK_MAIN_CONVERSATION_ID);
    const count = events.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(events.length).toBe(count);
  });

  it('has nothing for a session without background work, and refuses an unknown one', async () => {
    const mux = createMockMux();
    const sessions = await mux.projects.summaries();
    const other = sessions.find((s) => s.conversation.id !== MOCK_MAIN_CONVERSATION_ID)!.conversation.id;
    await expect(mux.conversations.watchAgents(other)).resolves.toEqual([]);
    await expect(mux.conversations.watchAgents('conv-nope')).rejects.toThrow(/unknown conversation/);
  });
});

describe('lib/agentActivity', () => {
  const agent = (agentId: string, state: AgentActivity['state']): AgentActivity => ({ agentId, state, recent: [], updatedAt: 1 });

  it('seeds the first listener from watchAgents, fans events out, and ignores sessions nobody watches', async () => {
    const lists: (readonly AgentActivity[])[] = [];
    const stop = watchAgentActivity(MOCK_MAIN_CONVERSATION_ID, (a) => lists.push(a));
    await vi.waitFor(() => expect(lists.length).toBe(1));
    expect(lists[0]!.some((a) => a.agentId === 'agent-explore-auth')).toBe(true);

    // A second listener gets the latest list at once, and no second watch.
    const late: (readonly AgentActivity[])[] = [];
    const stopLate = watchAgentActivity(MOCK_MAIN_CONVERSATION_ID, (a) => late.push(a));
    expect(late).toEqual([lists[0]]);

    pushAgentActivity(MOCK_MAIN_CONVERSATION_ID, [agent('a1', 'tool')]);
    expect(lists.at(-1)).toEqual([agent('a1', 'tool')]);
    expect(late.at(-1)).toEqual([agent('a1', 'tool')]);
    expect(agentActivityOf(latestAgentActivity(MOCK_MAIN_CONVERSATION_ID), 'a1')?.state).toBe('tool');
    expect(agentActivityOf(latestAgentActivity(MOCK_MAIN_CONVERSATION_ID), undefined)).toBeUndefined();

    pushAgentActivity('conv-not-watched', [agent('a2', 'done')]);
    expect(latestAgentActivity('conv-not-watched')).toBeUndefined();

    stopLate();
    stop();
    stop();   // twice: a no-op
    expect(latestAgentActivity(MOCK_MAIN_CONVERSATION_ID)).toBeUndefined();
    const before = lists.length;
    pushAgentActivity(MOCK_MAIN_CONVERSATION_ID, [agent('a3', 'thinking')]);
    expect(lists.length).toBe(before);
  });

  it('never lets the seed overwrite an event that came in first', async () => {
    const lists: (readonly AgentActivity[])[] = [];
    const stop = watchAgentActivity(MOCK_MAIN_CONVERSATION_ID, (a) => lists.push(a));
    pushAgentActivity(MOCK_MAIN_CONVERSATION_ID, [agent('a9', 'tool')]);   // before watchAgents has answered
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(lists).toEqual([[agent('a9', 'tool')]]);
    stop();
  });
});
