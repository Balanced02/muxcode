// @vitest-environment jsdom
// Mission Control's Inbox for a session that is out in a window of its own (DESIGN §6.8, §6.20; sample png/b-5): its row and header say
// so, "Open session" is "Show window", and its reply box is replaced by "Reply in its window" — one composer and one draft per session —
// while approvals and a deny with a note still answer from here. `o`, `r` (for a reply) and `1` (continue on another account) raise its
// window, at the handoff when there is a best account. And a reply typed in the Inbox that goes out with the session and comes back is in
// the draft once. Against the `?mock=inbox` story; placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.location.hash = '#/mission?mock=inbox&view=inbox';
});

import { MissionControlView } from '../../../../src/renderer/src/components/mission/MissionControlView';
import { DECISION_ARM_MS } from '../../../../src/renderer/src/components/mission/inbox/inboxLayout';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { poppedReplyLine } from '../../../../src/renderer/src/components/windows/PoppedReplyRow';
import { api } from '../../../../src/renderer/src/lib/api';
import { readLocation } from '../../../../src/renderer/src/lib/router';
import { popOutSession } from '../../../../src/renderer/src/lib/sessionCarry';
import { resetSessionHandoverForTests, startSessionHandover } from '../../../../src/renderer/src/lib/sessionHandover';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useMissionStore } from '../../../../src/renderer/src/state/missionStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { installDomPolyfills, loadMockStores } from '../switching/helpers';

const BERTH = 'conv-berth-allocator';   // a permission
const INVOICE = 'conv-invoice-export';  // a usage limit
const DOCS = 'conv-docs-cleanup';        // idle: its reply is the composer

const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const arm = () => sleep(DECISION_ARM_MS + 80);
const press = (key: string, o: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...o });
const row = (id: string) => screen.getAllByTestId('inbox-item').find((r) => r.getAttribute('data-conversation-id') === id)!;

async function mount(select?: string) {
  window.location.hash = '#/mission?mock=inbox&view=inbox';
  useUiStore.getState().setLocation(readLocation());
  const utils = render(<TooltipProvider><MissionControlView /></TooltipProvider>);
  await arm();
  if (select) {
    fireEvent.click(row(select));
    await arm();
  }
  return utils;
}

let disconnect: () => void;
beforeAll(async () => {
  installDomPolyfills();
  setWindowModeForTests({ kind: 'main' });
  disconnect = await loadMockStores();
});
afterAll(() => {
  disconnect();
  setWindowModeForTests(undefined);
});
beforeEach(() => {
  window.localStorage.clear();
  useSessionStore.setState({ sessions: {}, drafts: {}, attachments: {}, sending: {} });
  useMissionStore.setState({ selectedId: undefined, selectionVersion: 0, cleared: [], dismissedErrors: [], announcement: null, lastDecision: undefined });
  useWindowsStore.getState().apply({ popped: [], handover: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the Inbox for a session in its own window', () => {
  it('its row says "Own window", its header "In its own window" and "Show window"; o raises that window', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    useWindowsStore.getState().apply({ popped: [BERTH], handover: [] });
    await mount();
    expect(within(row(BERTH)).getByTestId('own-window-badge').textContent).toBe('Own window');
    expect(screen.getAllByTestId('own-window-badge').length).toBeGreaterThanOrEqual(2);   // the row and the header
    const detail = screen.getByTestId('inbox-detail');
    expect(detail.getAttribute('data-conversation-id')).toBe(BERTH);
    expect(within(detail).getByTestId('own-window-badge').textContent).toBe('In its own window');
    expect(within(detail).getByTestId('inbox-open-session').textContent).toContain('Show window');
    expect(screen.getByTestId('inbox-legend').textContent).toContain('show window');
    press('o');
    expect(focus).toHaveBeenCalledWith(BERTH, undefined);
    expect(useUiStore.getState().route.name).toBe('mission');   // the main window stays where it is
  });

  it('keeps Allow, Deny and a deny with a note answerable here, and says the reply box is in its window', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    useWindowsStore.getState().apply({ popped: [BERTH], handover: [] });
    await mount();
    const detail = screen.getByTestId('inbox-detail');
    expect(within(detail).queryByTestId('inbox-composer')).toBeNull();
    const reply = within(detail).getByTestId('inbox-popped-reply');
    expect(reply.textContent).toContain('Reply in its window');
    expect(reply.textContent).toContain('Allow and Deny above still work here.');
    const note = detail.querySelector<HTMLTextAreaElement>('[data-inbox-reply]')!;
    fireEvent.change(note, { target: { value: 'Run it against the test database first' } });
    fireEvent.keyDown(note, { key: 'Enter' });
    await sleep(0);
    expect(respond).toHaveBeenCalledWith(BERTH, 'perm-berth-migrate', expect.objectContaining({ behavior: 'deny', message: 'Run it against the test database first' }));
  });

  it('has no second composer: r raises the window instead, and "Continue on another account…" too', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    useWindowsStore.getState().apply({ popped: [DOCS], handover: [] });
    await mount(DOCS);
    const detail = screen.getByTestId('inbox-detail');
    expect(detail.getAttribute('data-conversation-id')).toBe(DOCS);
    expect(within(detail).queryByTestId('inbox-composer')).toBeNull();
    expect(within(detail).getByTestId('inbox-popped-reply').textContent).toContain(poppedReplyLine('idle'));
    expect(screen.getByTestId('inbox-legend').textContent).toContain('reply in its window');
    press('r');
    expect(focus).toHaveBeenCalledWith(DOCS, undefined);
    fireEvent.click(within(detail).getByTestId('inbox-switch'));
    expect(focus).toHaveBeenCalledTimes(2);
    expect(useUiStore.getState().switcher).toBeNull();
    fireEvent.click(within(detail).getByTestId('inbox-popped-show-window'));
    expect(focus).toHaveBeenCalledTimes(3);
  });

  it('1 on a limited session raises its window at the handoff to the best account', async () => {
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    useWindowsStore.getState().apply({ popped: [INVOICE], handover: [] });
    await mount(INVOICE);
    press('1');
    expect(focus).toHaveBeenCalledTimes(1);
    const [id, o] = focus.mock.calls[0]!;
    expect(id).toBe(INVOICE);
    expect(o).toEqual({ hash: expect.stringMatching(new RegExp(`^#/s/${INVOICE}/handoff/[^/]+$`)) });
    expect(useUiStore.getState().route.name).toBe('mission');
  });

  it('a session in the main window keeps its reply composer and "Open session"', async () => {
    await mount(DOCS);
    const detail = screen.getByTestId('inbox-detail');
    expect(within(detail).getByTestId('inbox-composer')).toBeTruthy();
    expect(within(detail).queryByTestId('inbox-popped-reply')).toBeNull();
    expect(within(detail).getByTestId('inbox-open-session').textContent).toContain('Open session');
  });

  it('a reply typed in the Inbox goes out with the session and comes back in its draft once', async () => {
    resetSessionHandoverForTests();
    const stop = startSessionHandover();
    try {
      await mount(DOCS);
      const box = within(screen.getByTestId('inbox-composer')).getByRole('textbox');
      fireEvent.change(box, { target: { value: 'Also tidy the changelog' } });
      expect(useSessionStore.getState().drafts[DOCS]).toBe('Also tidy the changelog');
      await act(async () => void (await popOutSession(DOCS)));
      await waitFor(() => expect(screen.getByTestId('inbox-popped-reply')).toBeTruthy());
      expect(useSessionStore.getState().drafts[DOCS] ?? '').toBe('');
      await act(async () => void (await api.windows.dock(DOCS)));   // its window closes: the session is back
      await waitFor(() => expect(screen.getByTestId('inbox-composer')).toBeTruthy());
      await waitFor(() => expect(useSessionStore.getState().drafts[DOCS]).toBe('Also tidy the changelog'));
      expect(within(screen.getByTestId('inbox-composer')).getByRole('textbox')).toHaveProperty('value', 'Also tidy the changelog');
    } finally {
      stop();
    }
  });

  it('Interrupt from here for a session in its own window interrupts and holds its queued messages in that window, never in a draft here', async () => {
    const queued = [{ id: 'q-1', text: 'Then rerun the berth tests', at: 1 }];
    const live = { phase: 'running', queuedMessages: queued } as never;
    const dequeue = vi.spyOn(api.conversations, 'dequeue').mockResolvedValue(['Then rerun the berth tests']);
    const interrupt = vi.spyOn(api.conversations, 'interrupt').mockResolvedValue(undefined);
    useSessionStore.setState({ sessions: { [BERTH]: { status: 'ready', live } as never }, drafts: {} });
    useWindowsStore.getState().apply({ popped: [BERTH], handover: [] });
    await useSessionStore.getState().interrupt(BERTH);
    // Main holds the queue: the interrupted turn's end must not send it as a new turn (a stop never starts the queued turn, §5.8).
    expect(interrupt.mock.calls).toEqual([[BERTH, { holdQueue: true }]]);
    expect(dequeue).not.toHaveBeenCalled();
    expect(useSessionStore.getState().drafts[BERTH]).toBeUndefined();
    // The window that holds it (here, once it is back) still takes its queue into its own draft first, and interrupts plainly.
    useWindowsStore.getState().apply({ popped: [], handover: [] });
    await useSessionStore.getState().interrupt(BERTH);
    expect(dequeue).toHaveBeenCalledWith(BERTH);
    expect(interrupt.mock.calls[1]).toEqual([BERTH]);
    expect(useSessionStore.getState().drafts[BERTH]).toBe('Then rerun the berth tests');
  });
});
