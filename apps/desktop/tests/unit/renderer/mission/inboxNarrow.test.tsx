// @vitest-environment jsdom
// Mission Control's inbox at narrow widths (DESIGN R2: the main column floor is 520 px; §6.8 Inbox): one pane — the queue, then the item
// with a way back. Esc (R3) first returns from the item to the queue, then goes back as it always does; ⌘[ likewise. Decision keys do
// nothing while only the queue is on screen.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.location.hash = '#/mission?mock=inbox&view=inbox';
});

import { MissionControlView } from '../../../../src/renderer/src/components/mission/MissionControlView';
import { DECISION_ARM_MS } from '../../../../src/renderer/src/components/mission/inbox/inboxLayout';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { readLocation } from '../../../../src/renderer/src/lib/router';
import { handleShortcutEvent, installGlobalShortcuts } from '../../../../src/renderer/src/lib/shortcuts';
import { CLEARED_KEY, useMissionStore } from '../../../../src/renderer/src/state/missionStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { installDomPolyfills, loadMockStores } from '../switching/helpers';

const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const press = (key: string, o: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...o });

function go(hash: string): void {
  window.location.hash = hash;
  useUiStore.getState().setLocation(readLocation());
}

let disconnect: () => void;
let uninstall: () => void;
beforeAll(async () => {
  installDomPolyfills();
  disconnect = await loadMockStores();
  uninstall = installGlobalShortcuts(window);
});
afterAll(() => {
  uninstall();
  disconnect();
});
beforeEach(() => {
  window.localStorage.clear();
  useSessionStore.setState({ sessions: {}, drafts: {}, sending: {} });
  useMissionStore.setState({ selectedId: undefined, selectionVersion: 0, cleared: [], dismissedErrors: [], announcement: null, lastDecision: undefined });
  // A 600 px body: below TWO_PANE_MIN, so one pane.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 600, height: 700, x: 0, y: 0, top: 0, left: 0, right: 600, bottom: 700, toJSON: () => ({}) } as DOMRect);
  useUiStore.setState({ backStack: [], canGoBack: false });
  go('#/home');
  go('#/mission?mock=inbox&view=inbox');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('inbox at one pane', () => {
  it('shows the queue alone; ↵ opens the item with a way back; esc returns to the queue, then goes back', async () => {
    render(<TooltipProvider><MissionControlView /></TooltipProvider>);
    await sleep(DECISION_ARM_MS + 80);
    expect(screen.getByTestId('mission-inbox').getAttribute('data-layout')).toBe('one');
    expect(screen.getByTestId('inbox-queue')).toBeTruthy();
    expect(screen.queryByTestId('inbox-detail')).toBeNull();
    expect(screen.getByTestId('inbox-legend').textContent).toContain('open session');

    press('Enter');
    expect(screen.getByTestId('inbox-detail')).toBeTruthy();
    expect(screen.queryByTestId('inbox-queue')).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to the queue' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('inbox-detail-title'));

    press('Escape');
    expect(screen.getByTestId('inbox-queue')).toBeTruthy();
    expect(useUiStore.getState().route.name).toBe('mission');
    expect(document.activeElement?.getAttribute('data-conversation-id')).toBe('conv-berth-allocator');

    press('Escape');                                                   // R3: back where we came from
    useUiStore.getState().setLocation(readLocation());
    expect(useUiStore.getState().route.name).toBe('home');
  });

  it('⌘[ from the item returns to the queue first; "Back to the queue" does the same', async () => {
    render(<TooltipProvider><MissionControlView /></TooltipProvider>);
    await sleep(DECISION_ARM_MS + 80);
    press('Enter');
    const back = new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true });
    act(() => void handleShortcutEvent(back, true));
    expect(screen.getByTestId('inbox-queue')).toBeTruthy();
    expect(useUiStore.getState().route.name).toBe('mission');
    press('Enter');
    fireEvent.click(screen.getByRole('button', { name: 'Back to the queue' }));
    expect(screen.getByTestId('inbox-queue')).toBeTruthy();
  });

  it('decision keys do nothing while only the queue shows; in the item they work', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    render(<TooltipProvider><MissionControlView /></TooltipProvider>);
    await sleep(DECISION_ARM_MS + 80);
    press('a');
    press('d');
    await sleep(0);
    expect(respond).not.toHaveBeenCalled();
    press('Enter');
    await sleep(DECISION_ARM_MS + 80);
    press('a');
    await sleep(0);
    expect(respond).toHaveBeenCalledWith('conv-berth-allocator', 'perm-berth-migrate', { behavior: 'allow' });
    // After a decision the item pane stays and shows the next one.
    await sleep(0);
    expect(screen.getByTestId('inbox-detail').getAttribute('data-conversation-id')).toBe('conv-pontoon-form');
  });

  it('opening the item re-arms it: a key right after ↵ decides nothing, the card has to be seen first', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    render(<TooltipProvider><MissionControlView /></TooltipProvider>);
    await sleep(DECISION_ARM_MS + 80);                                 // long past the arm window — but with only the queue on screen
    press('Enter');
    press('a');
    await sleep(0);
    expect(respond).not.toHaveBeenCalled();
    await sleep(DECISION_ARM_MS + 80);
    press('a');
    await sleep(0);
    expect(respond).toHaveBeenCalledTimes(1);
  });

  it('an answer that lands after the owner went back to the queue moves the focus ring with the selection, onto the next row', async () => {
    let resolve!: () => void;
    vi.spyOn(api.conversations, 'respondPermission').mockImplementation(() => new Promise<void>((r) => { resolve = r; }));
    render(<TooltipProvider><MissionControlView /></TooltipProvider>);
    await sleep(DECISION_ARM_MS + 80);
    press('Enter');
    await sleep(DECISION_ARM_MS + 80);
    press('a');
    press('Escape');                                                   // back to the queue while the answer is in flight
    expect(screen.getByTestId('inbox-queue')).toBeTruthy();
    await act(async () => resolve());
    await sleep(0);
    expect(useMissionStore.getState().selectedId).toBe('conv-pontoon-form');
    expect(document.activeElement?.getAttribute('data-conversation-id')).toBe('conv-pontoon-form');
  });

  it('a cleared row opens its item, as a queue row does', async () => {
    window.localStorage.setItem(CLEARED_KEY, JSON.stringify([{ id: 'c1', at: Date.now() - 5_000, conversationId: 'conv-docs-cleanup', title: 'Docs cleanup', verb: 'Allowed' }]));
    render(<TooltipProvider><MissionControlView /></TooltipProvider>);
    await sleep(DECISION_ARM_MS + 80);
    fireEvent.click(screen.getByTestId('inbox-cleared-row'));
    expect(screen.getByTestId('inbox-detail').getAttribute('data-conversation-id')).toBe('conv-docs-cleanup');
    expect(document.activeElement).toBe(screen.getByTestId('inbox-detail-title'));
  });
});
