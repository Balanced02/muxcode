// @vitest-environment jsdom
// Mission Control inbox races (DESIGN §6.8 Inbox): a request answered elsewhere while it is on screen, a request that vanished between the
// click and main, double presses, a target that vanished before the advance, the owner moving first, a session asking again, and inbox
// zero. The stores are seeded directly from placeholder builders; the answers are spied.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSessionState, SessionSummary } from '@shared/models';
import { MissionControlView } from '../../../../src/renderer/src/components/mission/MissionControlView';
import { DECISION_ARM_MS } from '../../../../src/renderer/src/components/mission/inbox/inboxLayout';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { CLEARED_KEY, useMissionStore } from '../../../../src/renderer/src/state/missionStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore, type SessionEntry } from '../../../../src/renderer/src/state/sessionStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { installDomPolyfills } from '../switching/helpers';
import { ACCOUNTS, USAGE, live, project, question, request, summary } from '../../shared/inbox/builders';

const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
/**
 * A card arms once it has been on screen DECISION_ARM_MS by Date.now(). Date is a fake clock here that moves only in arm(): with the
 * real clock, a loaded machine (the full suite) could spend that long between two statements, arming a card these tests press on
 * because it has only just appeared. Timers stay real, and arm() still waits as long as it moves the clock.
 */
const arm = async () => {
  act(() => vi.advanceTimersByTime(DECISION_ARM_MS + 80));
  await sleep(DECISION_ARM_MS + 80);
};
const press = (key: string, o: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...o });
const selectedId = () => useMissionStore.getState().selectedId;

const NOW = Date.now();
const MIN = 60_000;
const waiting = (id: string, requestId: string, minutesAgo: number, accountId = 'acc-claude'): SessionSummary =>
  summary(id, 'p-harbor', 'awaiting', {
    title: `Session ${id}`, accountId, updatedAt: NOW - minutesAgo * MIN,
    live: { phase: 'requires_action', accountId, pendingPermissions: [request(requestId, { requestId, toolUseId: `toolu_${requestId}`, createdAt: NOW - minutesAgo * MIN })] },
  });

/** Seed the stores as if main had summarised these sessions and this window had opened them all. */
function seed(summaries: SessionSummary[]): void {
  useProjectsStore.setState({
    summaries, projects: [project('p-harbor', 'Harbor'), project('p-tempo', 'Tempo')],
    status: { ...useProjectsStore.getState().status, summaries: 'ready', projects: 'ready' },
  });
  useAccountsStore.setState({ accounts: ACCOUNTS });
  useUsageStore.setState({ states: USAGE });
  const sessions: Record<string, SessionEntry> = {};
  for (const s of summaries) sessions[s.conversation.id] = { status: 'ready', items: [], index: {}, conversation: s.conversation, live: s.live };
  useSessionStore.setState({ sessions, drafts: {}, sending: {} });
}

function setLive(id: string, patch: Partial<LiveSessionState>): void {
  const current = useSessionStore.getState().sessions[id]!.live!;
  act(() => useSessionStore.getState().applyState({ ...current, ...patch }));
}

async function mount(): Promise<void> {
  render(<TooltipProvider><MissionControlView /></TooltipProvider>);
  await arm();
}

beforeAll(installDomPolyfills);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  window.localStorage.clear();
  window.location.hash = '#/mission?view=inbox';
  useMissionStore.setState({ selectedId: undefined, selectionVersion: 0, cleared: [], dismissedErrors: [], announcement: null, lastDecision: undefined });
  vi.spyOn(api.conversations, 'open').mockImplementation(() => new Promise(() => {}));   // everything is seeded as open already
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('inbox races', () => {
  it('(a) answered elsewhere while on screen: no answer, no advance, "no longer waiting", announced', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3)]);
    await mount();
    expect(selectedId()).toBe('one');
    setLive('one', { phase: 'running', pendingPermissions: [] });       // the phone allowed it
    expect(selectedId()).toBe('one');
    expect(screen.getByTestId('inbox-gone-note').textContent).toBe('This request is no longer waiting.');
    expect(screen.getByTestId('inbox-live').textContent).toMatch(/^Session one: request no longer waiting\./);
    expect(respond).not.toHaveBeenCalled();
    // A decision key on what is now a running session decides nothing.
    await arm();
    press('a');
    expect(respond).not.toHaveBeenCalled();
  });

  it('(a) the same session asks again instead: the card re-keys and says the previous request is gone', async () => {
    seed([waiting('one', 'r1', 6)]);
    await mount();
    setLive('one', { pendingPermissions: [request('r9', { requestId: 'r9', toolUseId: 'toolu_r9' })] });
    expect(screen.getByTestId('inbox-gone-note').textContent).toBe('The previous request is no longer waiting.');
    expect(selectedId()).toBe('one');
  });

  it('(b) main says the request is gone: no advance, the session is re-read, nothing recorded', async () => {
    vi.spyOn(api.conversations, 'respondPermission').mockRejectedValue(new Error('No pending permission request r1'));
    const open = vi.spyOn(useSessionStore.getState(), 'open');
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3)]);
    await mount();
    press('a');
    await sleep(10);
    expect(selectedId()).toBe('one');
    expect(open).toHaveBeenCalledWith('one', { force: true });
    expect(useMissionStore.getState().cleared).toEqual([]);
  });

  it('(c) a doubled key or a double click answers once; a key before the card is armed answers nothing', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3), waiting('three', 'r3', 1)]);
    render(<TooltipProvider><MissionControlView /></TooltipProvider>);
    press('a');                                                       // not armed yet
    await sleep(0);
    expect(respond).not.toHaveBeenCalled();
    await arm();
    press('a');
    press('a');                                                       // the next card just appeared: not armed
    await sleep(0);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(selectedId()).toBe('two');
    await arm();
    const allow = screen.getByTestId('inbox-allow');
    fireEvent.click(allow);
    fireEvent.click(allow);
    await sleep(0);
    expect(respond).toHaveBeenCalledTimes(2);
    expect(respond).toHaveBeenLastCalledWith('two', 'r2', { behavior: 'allow' });
    press('a', { repeat: true });
    await sleep(0);
    expect(respond).toHaveBeenCalledTimes(2);
  });

  it('(d) the advance target vanished meanwhile: the first request still waiting; the owner moving first wins', async () => {
    let resolve!: () => void;
    vi.spyOn(api.conversations, 'respondPermission').mockImplementation(() => new Promise<void>((r) => { resolve = r; }));
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3), waiting('three', 'r3', 1)]);
    await mount();
    press('a');
    await sleep(0);
    setLive('two', { phase: 'running', pendingPermissions: [] });       // answered elsewhere before ours returned
    await act(async () => resolve());
    await waitFor(() => expect(selectedId()).toBe('three'));

    cleanup();
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3), waiting('three', 'r3', 1)]);
    useMissionStore.setState({ selectedId: undefined, selectionVersion: 0, lastDecision: undefined });
    await mount();
    press('a');
    await sleep(0);
    press('k');                                                       // the owner moves while the answer is in flight
    const chosen = selectedId();
    await act(async () => resolve());
    await sleep(0);
    expect(selectedId()).toBe(chosen);
  });

  it('a session that asks again after an allow keeps the selection and re-arms', async () => {
    let resolve!: () => void;
    const respond = vi.spyOn(api.conversations, 'respondPermission')
      .mockImplementationOnce(() => new Promise<void>((r) => { resolve = r; }))
      .mockResolvedValue(undefined);
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3)]);
    await mount();
    press('a');
    await sleep(0);
    // Before our answer returns, main already has the next request of the same session.
    setLive('one', { phase: 'requires_action', pendingPermissions: [request('r5', { requestId: 'r5', toolUseId: 'toolu_r5', createdAt: Date.now() })] });
    await act(async () => resolve());
    await sleep(0);
    expect(selectedId()).toBe('one');
    expect(screen.queryByTestId('inbox-gone-note')).toBeNull();      // ours, not "answered elsewhere"
    press('a');                                                       // the new card is not armed yet
    await sleep(0);
    expect(respond).toHaveBeenCalledTimes(1);
    await arm();
    press('a');
    await sleep(0);
    expect(respond).toHaveBeenLastCalledWith('one', 'r5', { behavior: 'allow' });
  });

  it('inbox zero: nothing waits and nothing is selected — the detail says so and offers the board', async () => {
    seed([summary('idle', 'p-tempo', 'idle', { title: 'Docs cleanup', live: { phase: 'idle' } }), summary('run', 'p-tempo', 'running', { live: { phase: 'running' } })]);
    window.localStorage.setItem(CLEARED_KEY, JSON.stringify([{ id: 'c1', at: Date.now() - 5_000, conversationId: 'gone', title: 'Old session', verb: 'Allowed' }]));
    render(<TooltipProvider><MissionControlView /></TooltipProvider>);
    await sleep(0);
    act(() => useMissionStore.getState().select(undefined));
    expect(screen.getByTestId('inbox-zero').textContent).toContain('Nothing needs you');
    expect(screen.getByTestId('inbox-zero').textContent).toContain('1 cleared today.');
    expect(screen.getByTestId('inbox-nothing-needs')).toBeTruthy();
    // The cleared row names a session that is gone: it cannot be selected.
    expect(screen.getByTestId('inbox-cleared-row').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Show the board' }));
    expect(screen.getByTestId('mission-board')).toBeTruthy();
  });

  it('a turn that ends leaves Running with the live state, not ~0.5 s later with the debounced summary (L2)', async () => {
    seed([summary('run', 'p-tempo', 'running', { title: 'Rate limiter spike', live: { phase: 'running' } })]);
    await mount();
    const row = () => screen.getAllByTestId('inbox-item').find((r) => r.textContent?.includes('Rate limiter spike'))!;
    expect(row().getAttribute('data-section')).toBe('running');
    // session.state says the turn ended; summaries.changed has not caught up (the summary still says running).
    setLive('run', { phase: 'idle' });
    expect(useProjectsStore.getState().summaries[0]!.status).toBe('running');
    expect(row().getAttribute('data-section')).toBe('idle');
    expect(screen.queryByRole('group', { name: /^Running,/ })).toBeNull();
    expect(screen.getByRole('group', { name: 'Idle, 1' })).toBeTruthy();
  });

  it('after inbox zero, a request that arrives takes the detail: "Nothing needs you" never stands beside a count that says otherwise', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    seed([summary('run', 'p-tempo', 'running', { title: 'Rate limiter spike', live: { phase: 'running' } })]);
    await mount();
    expect(selectedId()).toBeUndefined();
    expect(screen.getByTestId('inbox-zero')).toBeTruthy();
    setLive('run', { phase: 'requires_action', pendingPermissions: [request('r1', { requestId: 'r1', toolUseId: 'toolu_r1', createdAt: Date.now() })] });
    expect(screen.getByTestId('inbox-need-count').textContent).toBe('1');
    expect(screen.queryByTestId('inbox-zero')).toBeNull();
    expect(selectedId()).toBe('run');
    expect(screen.getByTestId('inbox-live').textContent).toMatch(/^Rate limiter spike needs you\./);
    press('a');                                                       // the card just appeared: not armed
    await sleep(0);
    expect(respond).not.toHaveBeenCalled();
  });

  it('the second click of a double click never answers the card the advance just put under the pointer', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3)]);
    await mount();
    fireEvent.click(screen.getByTestId('inbox-allow'));
    await sleep(0);
    expect(selectedId()).toBe('two');                                 // answered and moved on before the second click came
    fireEvent.click(screen.getByTestId('inbox-allow'));               // ...which lands on the next card's Allow
    await sleep(0);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith('one', 'r1', { behavior: 'allow' });
    expect(useMissionStore.getState().cleared).toHaveLength(1);
    await arm();
    fireEvent.click(screen.getByTestId('inbox-allow'));               // seen for the arm window: a click answers it
    await sleep(0);
    expect(respond).toHaveBeenLastCalledWith('two', 'r2', { behavior: 'allow' });
  });

  it('a request that replaced another under the pointer is not answered by the click meant for the old one', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    seed([waiting('one', 'r1', 6)]);
    await mount();
    setLive('one', { pendingPermissions: [request('r7', { requestId: 'r7', toolUseId: 'toolu_r7' })] });
    fireEvent.click(screen.getByTestId('inbox-allow'));
    await sleep(0);
    expect(respond).not.toHaveBeenCalled();
  });

  it('a held ↵ on a focused Allow does not answer card after card', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3), waiting('three', 'r3', 1)]);
    await mount();
    press('Enter');                                                   // ↵ on the row: to its card's primary button
    expect(document.activeElement).toBe(screen.getByTestId('inbox-allow'));
    for (let i = 0; i < 12; i++) {
      const el = document.activeElement as HTMLElement;
      // A browser clicks a focused button as the default action of each ↵ keydown, repeats included, unless it is prevented.
      const notPrevented = fireEvent.keyDown(el, { key: 'Enter', repeat: true });
      if (notPrevented && el.tagName === 'BUTTON') fireEvent.click(el);
      await sleep(40);
    }
    expect(respond).not.toHaveBeenCalled();
    expect(selectedId()).toBe('one');
  });

  it('a double click on Archive archives one session, not the next one too', async () => {
    const archive = vi.spyOn(api.conversations, 'archive').mockResolvedValue(undefined as never);
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3)]);
    await mount();
    fireEvent.click(screen.getByTestId('inbox-archive'));
    await waitFor(() => expect(selectedId()).toBe('two'));
    fireEvent.click(screen.getByTestId('inbox-archive'));
    await sleep(0);
    expect(archive).toHaveBeenCalledTimes(1);
    expect(archive).toHaveBeenCalledWith('one');
  });

  it('a digit on a question is spoken; on a multi-select option already picked it takes it back, and says so', async () => {
    const multi = question('q1', {
      requestId: 'q1', toolUseId: 'toolu_q1', createdAt: NOW - 2 * MIN,
      input: { questions: [{ question: 'Which ports should the import cover?', header: 'Ports', multiSelect: true, options: [{ label: 'North' }, { label: 'South' }] }] },
    });
    seed([summary('ask', 'p-harbor', 'awaiting', { title: 'Tide table import', live: { phase: 'requires_action', pendingPermissions: [multi] } })]);
    await mount();
    press('1');
    expect(screen.getByTestId('inbox-key-echo').textContent).toContain('picked North');
    expect(screen.getByTestId('inbox-live').textContent).toMatch(/^Picked North\. Enter sends the answers\./);
    press('1');
    expect(screen.getByTestId('inbox-key-echo').textContent).toContain('removed North');
    expect(screen.getByTestId('inbox-key-echo').textContent).not.toContain('sends it');
    expect(screen.getByTestId('inbox-live').textContent).toMatch(/^Removed North\./);
    expect(screen.getByRole('checkbox', { name: /^North/ }).getAttribute('aria-checked')).toBe('false');
  });
});
