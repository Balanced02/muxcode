// @vitest-environment jsdom
// Mission Control inbox, adversarial review (DESIGN §6.8 Inbox): a note typed for one request never answers the request that replaced
// it, nor turns a press on "Deny with this note" into a send; the owner's own reply is not reported as resolved elsewhere; a new error
// re-arms the card; a held digit picks once; focus survives Chromium's blur-on-removal (React ignores the blurs its own commit causes,
// so a vanished control still hands focus to the queue); a request answered before its session finished opening does not come back as
// a ghost. Placeholder data (Harbor / Tempo, claude); the answers are spied.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSessionState, SessionSummary } from '@shared/models';
import { MissionControlView } from '../../../../src/renderer/src/components/mission/MissionControlView';
import { DECISION_ARM_MS } from '../../../../src/renderer/src/components/mission/inbox/inboxLayout';
import { KEEP_PLANNING_MESSAGE } from '../../../../src/renderer/src/components/session/permissionDecisions';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useMissionStore } from '../../../../src/renderer/src/state/missionStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore, type SessionEntry } from '../../../../src/renderer/src/state/sessionStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { installDomPolyfills } from '../switching/helpers';
import { ACCOUNTS, USAGE, project, request, summary } from '../../shared/inbox/builders';

const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const arm = () => sleep(DECISION_ARM_MS + 80);
const press = (key: string, o: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...o });
const selectedId = () => useMissionStore.getState().selectedId;
const optionOf = (id: string) => document.getElementById(`inbox-opt-${id}`);

const NOW = Date.now();
const MIN = 60_000;
const waiting = (id: string, requestId: string, minutesAgo: number, o: Partial<Parameters<typeof request>[1]> = {}): SessionSummary =>
  summary(id, 'p-harbor', 'awaiting', {
    title: `Session ${id}`, updatedAt: NOW - minutesAgo * MIN,
    live: { phase: 'requires_action', pendingPermissions: [request(requestId, { requestId, toolUseId: `toolu_${requestId}`, createdAt: NOW - minutesAgo * MIN, ...o })] },
  });

/** Seed the stores as main would; `opened` lists the sessions this window has already opened (their live state is in the store). */
function seed(summaries: SessionSummary[], opened = summaries.map((s) => s.conversation.id)): void {
  useProjectsStore.setState({
    summaries, projects: [project('p-harbor', 'Harbor'), project('p-tempo', 'Tempo')],
    status: { ...useProjectsStore.getState().status, summaries: 'ready', projects: 'ready' },
  });
  useAccountsStore.setState({ accounts: ACCOUNTS });
  useUsageStore.setState({ states: USAGE });
  const sessions: Record<string, SessionEntry> = {};
  for (const s of summaries) {
    if (opened.includes(s.conversation.id)) sessions[s.conversation.id] = { status: 'ready', items: [], index: {}, conversation: s.conversation, live: s.live };
  }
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
  window.localStorage.clear();
  window.location.hash = '#/mission?view=inbox';
  useMissionStore.setState({ selectedId: undefined, selectionVersion: 0, cleared: [], dismissedErrors: [], announcement: null, lastDecision: undefined });
  vi.spyOn(api.conversations, 'open').mockImplementation(() => new Promise(() => {}));   // seeded as open already, or still opening
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('inbox review: a note typed for one request', () => {
  it('never denies the request that replaced it: ↵ keeps it for a message; editing it aims it at the new request', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined as never);
    seed([waiting('one', 'r1', 6)]);
    await mount();
    press('r');
    const note = screen.getByRole('textbox', { name: 'Note to Claude' }) as HTMLTextAreaElement;
    fireEvent.change(note, { target: { value: 'Run it against the test database first' } });
    // r1 is answered on the phone and Claude asks for something else: the note was not written for r9.
    setLive('one', { pendingPermissions: [request('r9', { requestId: 'r9', toolUseId: 'toolu_r9', input: { command: 'rm -rf build' }, createdAt: Date.now() })] });
    await arm();
    expect(screen.getByTestId('inbox-reply').textContent).toContain('previous request');
    fireEvent.keyDown(note, { key: 'Enter' });
    await sleep(0);
    expect(respond).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![1]).toBe('Run it against the test database first');

    // Typed again, it is a note for the request on screen.
    fireEvent.change(note, { target: { value: 'Not the build folder' } });
    expect(screen.getByTestId('inbox-reply').textContent).not.toContain('previous request');
    fireEvent.keyDown(note, { key: 'Enter' });
    await sleep(0);
    expect(respond).toHaveBeenCalledWith('one', 'r9', { behavior: 'deny', message: 'Not the build folder' });
  });

  it('a press that began on "Deny with this note" never completes as "Send as a message" on the same button', async () => {
    seed([waiting('one', 'r1', 6)]);
    await mount();
    press('r');
    fireEvent.change(screen.getByRole('textbox', { name: 'Note to Claude' }), { target: { value: 'Use the staging database' } });
    const deny = screen.getByTestId('inbox-note-submit');
    setLive('one', { phase: 'running', pendingPermissions: [] });     // answered on the phone between mousedown and mouseup
    const send = screen.getByTestId('inbox-note-send-message');
    expect(send).not.toBe(deny);
    expect(deny.isConnected).toBe(false);
  });

  it('plan feedback written for one plan is not sent by d on the plan that replaced it', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    const plan = (id: string) => ({ requestId: id, toolName: 'ExitPlanMode', input: {}, toolUseId: `toolu_${id}`, createdAt: Date.now() });
    seed([summary('plan', 'p-tempo', 'awaiting', { title: 'Tide import plan', live: { phase: 'requires_action', pendingPermissions: [plan('p1')] } })]);
    await mount();
    press('r');
    const feedback = screen.getByRole('textbox', { name: 'Plan feedback' }) as HTMLTextAreaElement;
    fireEvent.change(feedback, { target: { value: 'Split the importer into two steps' } });
    fireEvent.keyDown(feedback, { key: 'Escape' });
    setLive('plan', { pendingPermissions: [plan('p2')] });
    await arm();
    // The note is still there, marked as written for the previous plan; d keeps planning with the default nudge, not with it.
    expect((screen.getByRole('textbox', { name: 'Plan feedback' }) as HTMLTextAreaElement).value).toBe('Split the importer into two steps');
    expect(screen.getByTestId('inbox-reply').textContent).toContain('previous request');
    press('d');
    await sleep(0);
    expect(respond).toHaveBeenCalledWith('plan', 'p2', { behavior: 'deny', message: KEEP_PLANNING_MESSAGE });
  });
});

describe('inbox review: the owner\'s own reply', () => {
  it('a reply to an error from the inbox is not reported as "no longer waiting on you" (that note is for outside resolutions)', async () => {
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined as never);
    vi.spyOn(api.prompts, 'history').mockResolvedValue([]);
    seed([summary('fail', 'p-harbor', 'idle', {
      title: 'Schedule export', updatedAt: NOW - 25 * MIN,
      live: { phase: 'error', lastError: 'Claude Code exited (code 1)' },
      activity: { kind: 'error', text: 'Claude Code exited (code 1)', at: NOW - 25 * MIN },
    })]);
    await mount();
    expect(selectedId()).toBe('fail');
    press('r');
    const box = document.activeElement as HTMLTextAreaElement;
    expect(box.tagName).toBe('TEXTAREA');
    fireEvent.change(box, { target: { value: 'Try again with the cache cleared' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await sleep(0);
    expect(send).toHaveBeenCalledTimes(1);
    setLive('fail', { phase: 'running', lastError: undefined });
    expect(screen.queryByTestId('inbox-gone-note')).toBeNull();
    expect(screen.getByTestId('inbox-live').textContent).not.toMatch(/no longer waiting/);
  });
});

describe('inbox review: a new error in the same session', () => {
  it('re-arms the card: x right after the failure changed dismisses nothing; once seen, it dismisses the new one', async () => {
    const failed = (text: string, minutesAgo: number) => summary('fail', 'p-harbor', 'idle', {
      title: 'Schedule export', updatedAt: NOW - minutesAgo * MIN,
      live: { phase: 'error', lastError: text },
      activity: { kind: 'error', text, at: NOW - minutesAgo * MIN },
    });
    seed([failed('Claude Code exited (code 1)', 25)]);
    await mount();
    act(() => useProjectsStore.setState({ summaries: [failed('Hook failed: pre-commit', 1)] }));
    setLive('fail', { lastError: 'Hook failed: pre-commit' });
    press('x');                                                       // meant for the failure that was on screen a moment ago
    expect(useMissionStore.getState().dismissedErrors).toEqual([]);
    await arm();
    press('x');
    expect(useMissionStore.getState().dismissedErrors).toEqual([`fail:${NOW - 1 * MIN}:Hook failed: pre-commit`]);
  });
});

describe('inbox review: a held digit', () => {
  it('picks a multi-select option once; key-repeat never toggles it back off', async () => {
    const multi = request('q1', {
      requestId: 'q1', toolUseId: 'toolu_q1', toolName: 'AskUserQuestion', requiresUserInteraction: true, createdAt: NOW - 2 * MIN,
      input: { questions: [{ question: 'Which ports should the import cover?', header: 'Ports', multiSelect: true, options: [{ label: 'North' }, { label: 'South' }] }] },
    });
    seed([summary('ask', 'p-harbor', 'awaiting', { title: 'Tide table import', live: { phase: 'requires_action', pendingPermissions: [multi] } })]);
    await mount();
    press('1');
    press('1', { repeat: true });
    expect(screen.getByRole('checkbox', { name: /^North/ }).getAttribute('aria-checked')).toBe('true');
    press('1', { repeat: true });
    expect(screen.getByRole('checkbox', { name: /^North/ }).getAttribute('aria-checked')).toBe('true');
    press('1');                                                       // a new press takes it back
    expect(screen.getByRole('checkbox', { name: /^North/ }).getAttribute('aria-checked')).toBe('false');
  });
});

describe('inbox review: focus', () => {
  // Chromium blurs a focused element as it is removed (relatedTarget null, synchronously, before it is detached); jsdom does not.
  // Emulate it so the "a focused control vanished" rule is tested against the browser the app runs in.
  let restore: (() => void) | undefined;
  beforeEach(() => {
    const original = Node.prototype.removeChild;
    Node.prototype.removeChild = function removeChild<T extends Node>(this: Node, child: T): T {
      const active = document.activeElement;
      if (active && active !== document.body && child.contains(active)) {
        active.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
        active.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
      }
      return original.call(this, child) as T;
    };
    restore = () => {
      Node.prototype.removeChild = original;
    };
  });
  afterEach(() => restore?.());

  it('a focused Allow that vanishes (answered on the phone) hands focus back to the selected row, not <body>', async () => {
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3)]);
    await mount();
    press('Enter');                                                   // ↵ on the row: to its card's Allow
    expect(document.activeElement).toBe(screen.getByTestId('inbox-allow'));
    setLive('one', { phase: 'running', pendingPermissions: [] });
    expect(selectedId()).toBe('one');
    expect(document.activeElement).toBe(optionOf('one'));
  });

  it('a selected row that vanishes (archived elsewhere) hands focus to its neighbour', async () => {
    seed([waiting('one', 'r1', 6), waiting('two', 'r2', 3)]);
    await mount();
    expect(document.activeElement).toBe(optionOf('one'));
    act(() => useProjectsStore.setState({ summaries: useProjectsStore.getState().summaries.filter((s) => s.conversation.id !== 'one') }));
    expect(selectedId()).toBe('two');
    expect(document.activeElement).toBe(optionOf('two'));
  });

  it('a click on empty space is not a vanished control: focus is not pulled back to the queue', async () => {
    seed([waiting('one', 'r1', 6)]);
    await mount();
    const row = optionOf('one')!;
    act(() => row.blur());
    expect(document.activeElement).toBe(document.body);
    await sleep(1100);                                                // a model tick re-renders the view
    expect(document.activeElement).toBe(document.body);
  });
});

describe('inbox review: answered before the session finished opening', () => {
  it('the answered request leaves the queue at once and never comes back as "needs you" on the next tick', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    // Main's summary still lists the request; this window's open() of the session has not returned yet (no live state in the store).
    seed([waiting('one', 'r1', 6), summary('docs', 'p-tempo', 'idle', { title: 'Docs cleanup', live: { phase: 'idle' } })], []);
    await mount();
    expect(selectedId()).toBe('one');
    press('a');
    await sleep(0);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('inbox-need-count').textContent).toBe('0');
    expect(selectedId()).toBeUndefined();
    await sleep(1100);                                                // the next model tick
    expect(selectedId()).toBeUndefined();
    expect(screen.getByTestId('inbox-live').textContent).not.toMatch(/Session one needs you/);
    press('a');
    await sleep(0);
    expect(respond).toHaveBeenCalledTimes(1);
  });
});
