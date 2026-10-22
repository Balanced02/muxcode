// @vitest-environment jsdom
// Mission Control's inbox (DESIGN §6.8 Inbox) against the `?mock=inbox` story: the queue by urgency, the detail, the keys and what
// they send (exactly what the session's cards send), auto-advance, the Inbox | Board toggle, and the ARIA the design promises.
// Answers are spied without reaching the mock backend, so every case starts from the same nine sessions.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.location.hash = '#/mission?mock=inbox&view=inbox';
});

import { MissionControlView } from '../../../../src/renderer/src/components/mission/MissionControlView';
import { DECISION_ARM_MS, MISSION_TIME_LIMIT_CARDS } from '../../../../src/renderer/src/components/mission/inbox/inboxLayout';
import { DENY_MESSAGE } from '../../../../src/renderer/src/components/session/permissionDecisions';
import { api } from '../../../../src/renderer/src/lib/api';
import { readLocation } from '../../../../src/renderer/src/lib/router';
import { CLEARED_KEY, DISMISSED_ERRORS_KEY, useMissionStore } from '../../../../src/renderer/src/state/missionStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { installDomPolyfills, loadMockStores } from '../switching/helpers';

const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
/** Past the open debounce and the decision arm window. */
const arm = () => sleep(DECISION_ARM_MS + 80);
const press = (key: string, o: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...o });
const selected = () => screen.getAllByTestId('inbox-item').find((r) => r.getAttribute('aria-selected') === 'true');
const row = (id: string) => screen.getAllByTestId('inbox-item').find((r) => r.getAttribute('data-conversation-id') === id)!;

function go(hash: string): void {
  window.location.hash = hash;
  useUiStore.getState().setLocation(readLocation());
}

async function mount(hash = '#/mission?mock=inbox&view=inbox') {
  go(hash);
  const utils = render(<TooltipProvider><MissionControlView /></TooltipProvider>);
  await arm();
  return utils;
}

let disconnect: () => void;
beforeAll(async () => {
  installDomPolyfills();
  disconnect = await loadMockStores();
});
afterAll(() => disconnect());
beforeEach(() => {
  window.localStorage.clear();
  useSessionStore.setState({ sessions: {}, drafts: {}, sending: {} });
  useMissionStore.setState({ selectedId: undefined, selectionVersion: 0, cleared: [], dismissedErrors: [], announcement: null, lastDecision: undefined });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Mission Control inbox (mock=inbox)', () => {
  it("shows no card for a background command's time limit: the Mac keeps it on the List row and above the composer (ARCHITECTURE §9.72)", async () => {
    await mount();
    const idle = screen.getAllByTestId('inbox-item').find((r) => r.getAttribute('data-kind') === 'idle')!;
    const id = idle.getAttribute('data-conversation-id')!;
    const before = useProjectsStore.getState().summaries;
    // What main sends the phone for a session whose dev server stopped at its limit: the phone's deck makes a card of it, the Mac not.
    act(() => useProjectsStore.setState({
      summaries: before.map((x) => (x.conversation.id === id
        ? { ...x, backgroundLimit: { state: 'stopped', taskId: 'bdevsrv01', name: { title: 'The dev server', phrase: 'the dev server', mono: false }, command: 'npm run dev', at: Date.now() - 60_000 } }
        : x)),
    }));
    await sleep(20);
    expect(row(id).getAttribute('data-kind')).toBe('idle');
    expect(screen.getAllByTestId('inbox-item').some((r) => r.getAttribute('data-kind') === 'timeLimit')).toBe(false);
    expect(screen.getByTestId('inbox-need-count').textContent).toBe('5');
    expect(screen.getByTestId('inbox-queue').textContent).not.toContain('Time limit');
    expect(MISSION_TIME_LIMIT_CARDS).toBe(false);
    act(() => useProjectsStore.setState({ summaries: before }));
  });

  it('renders the story: sections by urgency, "5 need you", the first request selected and focused, its card and context', async () => {
    await mount();
    const queue = screen.getByTestId('inbox-queue');
    expect(within(queue).getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Needs you, 5', 'Ready to review, 1', 'Running, 2', 'Idle, 1']);
    expect(screen.getByTestId('inbox-need-count').textContent).toBe('5');
    expect(screen.getByRole('radio', { name: 'Inbox, 5 need you' }).getAttribute('aria-checked')).toBe('true');
    const first = selected()!;
    expect(first.getAttribute('data-conversation-id')).toBe('conv-berth-allocator');
    expect(document.activeElement).toBe(first);
    expect(within(first).getByTestId('inbox-row-keys').textContent).toBe('ad');

    const detail = screen.getByTestId('inbox-detail');
    expect(within(detail).getByTestId('inbox-detail-title').textContent).toBe('Berth allocator overhaul');
    expect(within(detail).getByTestId('inbox-waiting').textContent).toBe('waiting 6m');
    expect(within(detail).getByTestId('inbox-position').textContent).toBe('1 of 5');
    expect(within(detail).getByRole('button', { name: /^Allow/ })).toBeTruthy();
    expect(within(detail).getByRole('button', { name: /^Always allow/ })).toBeTruthy();
    expect(within(detail).getByRole('button', { name: /^Deny$|^Deny d$/ })).toBeTruthy();
    await waitFor(() => expect(within(detail).getByTestId('inbox-digest-tasks').textContent).toContain('2 of 5'));
    expect(within(detail).getByTestId('inbox-digest-tools').textContent).toContain('5 of 5');
    expect(within(detail).getByTestId('inbox-claude-said').textContent).toContain('slot_window');
    expect(within(detail).getByTestId('inbox-up-next').getAttribute('data-conversation-id')).toBe('conv-pontoon-form');
    expect(screen.getByTestId('inbox-legend').textContent).toContain('allow');
    expect(screen.getByTestId('mission-status').textContent).toContain('claude-work limited');
  });

  it("a running Grok session names Grok: its card, its reply hint and the last thing it said (DESIGN §6.22)", async () => {
    await mount();
    const running = screen.getAllByTestId('inbox-item').find((r) => r.getAttribute('data-kind') === 'running')!;
    const id = running.getAttribute('data-conversation-id')!;
    const before = useProjectsStore.getState().summaries;
    act(() => useProjectsStore.setState({
      summaries: before.map((x) => (x.conversation.id === id && x.live ? { ...x, live: { ...x.live, provider: 'grok' as const } } : x)),
    }));
    await sleep(20);
    fireEvent.click(row(id));
    await arm();
    // The opened session's own live state (the session store's, which wins over the summary) runs on Grok too.
    act(() => useSessionStore.setState((st) => {
      const e = st.sessions[id];
      return e?.live ? { sessions: { ...st.sessions, [id]: { ...e, live: { ...e.live, provider: 'grok' as const } } } } : {};
    }));
    await sleep(20);
    const detail = screen.getByTestId('inbox-detail');
    expect(detail.getAttribute('data-conversation-id')).toBe(id);
    expect(detail.textContent).toContain('Grok is working');
    expect(detail.textContent).toContain('Grok is working: ↵ queues your message, ⌘↵ sends it now');
    expect(detail.textContent).not.toContain('Claude is working');
    const said = within(detail).getByTestId('inbox-claude-said');
    expect(said.textContent).toContain('Grok said:');
    expect(said.querySelector('[data-provider-mark="grok"]')).toBeTruthy();
    act(() => useProjectsStore.setState({ summaries: before }));
  });

  it('a allows, records it, announces it and moves on to the next request', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    await mount();
    press('a');
    await sleep(0);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith('conv-berth-allocator', 'perm-berth-migrate', { behavior: 'allow' });
    await waitFor(() => expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-pontoon-form'));
    expect(document.activeElement).toBe(selected());
    expect(screen.getByTestId('inbox-live').textContent).toMatch(/^Allowed Bash npm run migrate:berths in Berth allocator overhaul\. 4 need you\./);
    expect(screen.getByTestId('inbox-cleared-count').textContent).toContain('1 cleared today');
    const berth = row('conv-berth-allocator');
    expect(berth.getAttribute('data-section')).toBe('running');
    expect(within(berth).getByTestId('inbox-just-cleared').textContent).toBe('allowed');
    expect(JSON.parse(window.localStorage.getItem(CLEARED_KEY)!)[0]).toMatchObject({ verb: 'Allowed', tool: 'Bash', target: 'npm run migrate:berths' });
  });

  it('⇧A sends the request\'s own suggestions; d denies with the session\'s message', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    await mount();
    press('A', { shiftKey: true, code: 'KeyA' });
    await sleep(0);
    expect(respond).toHaveBeenLastCalledWith('conv-berth-allocator', 'perm-berth-migrate', {
      behavior: 'allow',
      updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run migrate:berths' }], behavior: 'allow', destination: 'localSettings' }],
    });
    await waitFor(() => expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-pontoon-form'));
    expect(screen.getByTestId('inbox-legend').textContent).toContain('allow for this session');
    await arm();
    press('d');
    await sleep(0);
    expect(respond).toHaveBeenLastCalledWith('conv-pontoon-form', 'perm-pontoon-edit', { behavior: 'deny', message: DENY_MESSAGE });
  });

  it('default_to_no (TF 5.5): `a` is inert and off the legend, the row shows d, ↵ on the row focuses Deny, a click on Allow answers', async () => {
    // The berth request as main hands over one the CLI marked default_to_no (with suppress, as every source sets both): no suggestions.
    const open = api.conversations.open.bind(api.conversations);
    vi.spyOn(api.conversations, 'open').mockImplementation(async (id, o) => {
      const r = await open(id, o);
      if (!r.live) return r;
      const pendingPermissions = r.live.pendingPermissions.map((p) => ({ ...p, defaultToNo: true, suppressAlwaysAllowRule: true, suggestions: undefined }));
      return { ...r, live: { ...r.live, pendingPermissions } };
    });
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    await mount();
    const first = selected()!;
    expect(first.getAttribute('data-conversation-id')).toBe('conv-berth-allocator');
    await waitFor(() => expect(within(first).getByTestId('inbox-row-keys').textContent).toBe('d'));
    expect(screen.getByTestId('inbox-legend').textContent).not.toContain('allow');
    const detail = screen.getByTestId('inbox-detail');
    expect(within(detail).queryByRole('button', { name: /Always allow/ })).toBeNull();
    expect(within(detail).getByTestId('inbox-allow').getAttribute('aria-keyshortcuts')).toBeNull();
    press('a');
    press('A', { shiftKey: true, code: 'KeyA' });
    await sleep(0);
    expect(respond).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
    press('Enter');
    expect(document.activeElement).toBe(within(detail).getByTestId('inbox-deny'));
    fireEvent.click(within(detail).getByTestId('inbox-allow'));
    await sleep(0);
    expect(respond).toHaveBeenCalledWith('conv-berth-allocator', 'perm-berth-migrate', { behavior: 'allow' });
  });

  it('the reply note: r focuses it, typing never decides, ↵ denies with the note, esc goes back to the queue and never interrupts', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    const interrupt = vi.spyOn(api.conversations, 'interrupt').mockResolvedValue(undefined);
    await mount();
    press('r');
    const note = screen.getByRole('textbox', { name: 'Note to Claude' }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(note);
    press('a');
    press('d');
    expect(respond).not.toHaveBeenCalled();
    fireEvent.change(note, { target: { value: 'Run it against the test database first' } });
    const esc = fireEvent.keyDown(note, { key: 'Escape' });
    expect(esc).toBe(false);
    expect(document.activeElement).toBe(selected());
    expect(interrupt).not.toHaveBeenCalled();
    expect(respond).not.toHaveBeenCalled();
    press('r');
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    await sleep(0);
    expect(respond).toHaveBeenCalledWith('conv-berth-allocator', 'perm-berth-migrate', { behavior: 'deny', message: 'Run it against the test database first' });
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(CLEARED_KEY)!)[0].verb).toBe('Denied with note'));
  });

  it('a question: 3 picks "Both" with a key echo, ↵ sends exactly the answers, s skips; esc never answers', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    await mount('#/mission?mock=inbox&view=inbox&select=conv-tide-import');
    expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-tide-import');
    press('3');
    const both = screen.getByRole('radio', { name: /^Both/ });
    expect(both.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('inbox-key-echo').textContent).toBe('3picked Both·↵sends it and moves on to Invoice export fixes');
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(esc);
    expect(respond).not.toHaveBeenCalled();
    press('Enter');
    await sleep(0);
    expect(respond).toHaveBeenCalledWith('conv-tide-import', 'perm-tide-question', {
      behavior: 'allow', answers: { 'Which CSV format should the importer accept?': 'Both' },
    });
    await waitFor(() => expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-invoice-export'));
  });

  it('s skips a question (answers {}), after the arm window', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    await mount('#/mission?mock=inbox&view=inbox&select=conv-tide-import');
    press('s');
    await sleep(0);
    expect(respond).toHaveBeenCalledWith('conv-tide-import', 'perm-tide-question', { behavior: 'allow', answers: {} });
  });

  it('a limit: 2 resumes at the reset and moves on; the resumed session waits in Idle; 1 opens the handoff to the best account', async () => {
    const schedule = vi.spyOn(api.conversations, 'scheduleResumeAtReset').mockResolvedValue(undefined);
    await mount('#/mission?mock=inbox&view=inbox&select=conv-invoice-export');
    const detail = screen.getByTestId('inbox-detail');
    expect(within(detail).getByTestId('inbox-continue-on').textContent).toContain('Continue on claude');
    press('2');
    await sleep(0);
    expect(schedule).toHaveBeenCalledWith('conv-invoice-export');
    await waitFor(() => expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-schedule-export'));
    // Main answers with the session's new state: a scheduled resume is not something that needs the owner.
    const live = useSessionStore.getState().sessions['conv-invoice-export']?.live;
    expect(live?.phase).toBe('limited');
    act(() => useSessionStore.getState().applyState({ ...live!, scheduledResumeAt: live!.limit!.resetsAt! }));
    expect(row('conv-invoice-export').getAttribute('data-section')).toBe('idle');
    expect(row('conv-invoice-export').getAttribute('data-kind')).toBe('scheduled');

    const claude = (await api.accounts.list()).find((a) => a.alias === 'claude')!;
    act(() => useMissionStore.getState().select('conv-invoice-export', { byUser: true }));
    cleanup();
    act(() => useSessionStore.setState({ sessions: {} }));
    await mount('#/mission?mock=inbox&view=inbox&select=conv-invoice-export');
    press('1');
    expect(window.location.hash).toMatch(new RegExp(`^#/s/conv-invoice-export/handoff/${claude.id}`));
  });

  it('an error: x dismisses it locally (it moves to Idle); a review: c focuses the commit message', async () => {
    await mount('#/mission?mock=inbox&view=inbox&select=conv-schedule-export');
    // The failed session is on claude-work, which the mock has at its limit: its composer is disabled, so 1 (continue on another
    // account) takes the reply's place on the row.
    expect(within(selected()!).getByTestId('inbox-row-keys').textContent).toBe('1o');
    press('x');
    await waitFor(() => expect(row('conv-schedule-export').getAttribute('data-section')).toBe('idle'));
    expect(JSON.parse(window.localStorage.getItem(DISMISSED_ERRORS_KEY)!)).toHaveLength(1);
    expect(screen.getByTestId('inbox-need-count').textContent).toBe('4');

    act(() => useMissionStore.getState().select('conv-onboarding-pass', { byUser: true }));
    await waitFor(() => expect(screen.getByTestId('inbox-review-files')).toBeTruthy());
    press('c');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Commit message' }));
  });

  it('a commit that finishes after the owner moved on leaves their selection alone (and is still announced)', async () => {
    let finish!: (r: { ok: boolean; commit?: string }) => void;
    vi.spyOn(api.git, 'commit').mockImplementation(() => new Promise((r) => { finish = r; }));
    await mount('#/mission?mock=inbox&view=inbox&select=conv-onboarding-pass');
    await waitFor(() => expect(screen.getByTestId('inbox-review-files')).toBeTruthy());
    const message = screen.getByRole('textbox', { name: 'Commit message' });
    fireEvent.change(message, { target: { value: 'Tighten the onboarding copy' } });
    fireEvent.keyDown(message, { key: 'Enter', metaKey: true });
    fireEvent.click(row('conv-tide-import'));                        // a hook is still running: the owner moves on
    expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-tide-import');
    await act(async () => finish({ ok: true, commit: 'abc1234' }));
    await waitFor(() => expect(screen.getByTestId('inbox-live').textContent).toMatch(/^Committed \d+ files? in Onboarding copy pass\./));
    expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-tide-import');
  });

  it('Inbox | Board: Board shows the board and is remembered; ?view=inbox overrides it for one visit', async () => {
    await mount();
    fireEvent.click(screen.getByRole('radio', { name: /^Board/ }));
    expect(screen.getByTestId('mission-board')).toBeTruthy();
    expect(window.localStorage.getItem('muxcode.mission.view')).toBe('board');
    cleanup();
    go('#/mission?mock=inbox');
    render(<TooltipProvider><MissionControlView /></TooltipProvider>);
    expect(screen.getByTestId('mission-board')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Inbox, 5 need you' }).getAttribute('aria-checked')).toBe('false');
    cleanup();
    await mount('#/mission?mock=inbox&view=inbox');
    expect(screen.getByTestId('mission-inbox')).toBeTruthy();
  });

  it('ARIA: an inline listbox with labelled groups, a progress bar with values, key shortcuts on the card buttons', async () => {
    await mount();
    const queue = screen.getByTestId('inbox-queue');
    expect(queue.getAttribute('role')).toBe('listbox');
    expect(queue.hasAttribute('data-inline-listbox')).toBe(true);
    expect(selected()!.getAttribute('aria-label')).toBe('Berth allocator overhaul, Harbor. Permission: Bash npm run migrate:berths. waiting 6m. claude-work');
    const progress = screen.getByRole('progressbar');
    expect([progress.getAttribute('aria-valuenow'), progress.getAttribute('aria-valuemax'), progress.getAttribute('aria-valuetext')]).toEqual(['0', '5', '0 of 5 cleared today']);
    const card = screen.getByTestId('inbox-action-card');
    expect(card.getAttribute('role')).toBe('group');
    expect(within(card).getByTestId('inbox-allow').getAttribute('aria-keyshortcuts')).toBe('A');
    expect(within(card).getByTestId('inbox-always').getAttribute('aria-keyshortcuts')).toBe('Shift+A');
    expect(within(card).getByTestId('inbox-deny').getAttribute('aria-keyshortcuts')).toBe('D');
  });

  it('keys wait while a menu or a dialog is open', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    await mount();
    for (const role of ['menu', 'dialog']) {
      const layer = document.createElement('div');
      layer.setAttribute('role', role);
      document.body.appendChild(layer);
      press('a');
      layer.remove();
    }
    await sleep(0);
    expect(respond).not.toHaveBeenCalled();
  });

  it('after the last request the NEEDS YOU section says so, the toggle drops its count, and the review item is next', async () => {
    vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    vi.spyOn(api.conversations, 'scheduleResumeAtReset').mockResolvedValue(undefined);
    await mount();
    press('a');                                                       // berth → pontoon
    await waitFor(() => expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-pontoon-form'));
    await arm();
    press('a');                                                       // pontoon → tide
    await waitFor(() => expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-tide-import'));
    await arm();
    press('1');
    press('Enter');                                                   // tide → invoice
    await waitFor(() => expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-invoice-export'));
    await arm();
    press('2');                                                       // invoice → schedule
    await waitFor(() => expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-schedule-export'));
    const live = useSessionStore.getState().sessions['conv-invoice-export']!.live!;
    act(() => useSessionStore.getState().applyState({ ...live, scheduledResumeAt: live.limit!.resetsAt! }));
    await arm();
    press('x');                                                       // schedule → the review item
    await waitFor(() => expect(screen.getByTestId('inbox-need-count').textContent).toBe('0'));
    expect(screen.getByTestId('inbox-nothing-needs').textContent).toBe('Nothing needs you');
    expect(screen.getByRole('radio', { name: 'Inbox' })).toBeTruthy();
    expect(selected()?.getAttribute('data-conversation-id')).toBe('conv-onboarding-pass');
    expect(screen.getByTestId('inbox-cleared-count').textContent).toContain('5 cleared today');
    expect(screen.getByTestId('inbox-live').textContent).toMatch(/Nothing needs you\./);
  });
});
