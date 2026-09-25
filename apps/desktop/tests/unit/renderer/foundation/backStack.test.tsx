// @vitest-environment jsdom
// DESIGN §0 R3: back stack (uiStore), Back button, ⌘[ / Esc / ⌘O back, and ⌘J revealing a hidden right panel on a session.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionSummary } from '@shared/models';
import { BackButton, backLabel } from '../../../../src/renderer/src/components/layout/BackButton';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { handleBackEscape, handleShortcutEvent } from '../../../../src/renderer/src/lib/shortcuts';
import { parseHash, readLocation, type Route } from '../../../../src/renderer/src/lib/router';
import { BACK_STACK_MAX, selectRightPanelVisible, useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';

const key = (k: string, o: Partial<KeyboardEventInit> = {}) =>
  new KeyboardEvent('keydown', { key: k, metaKey: true, bubbles: true, cancelable: true, ...o });
const esc = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });

const initialUi = useUiStore.getState();
const initialProjects = useProjectsStore.getState();

/** Navigate like the app does: hash change -> subscribeLocation -> setLocation (bootstrap is not running in unit tests). */
function go(route: Route): void {
  useUiStore.getState().navigate(route);
  useUiStore.getState().setLocation(readLocation());
}
/** Apply the location a back() call navigated to. */
function settle(): void {
  useUiStore.getState().setLocation(readLocation());
}

const summary = (id: string, title: string): SessionSummary => ({
  conversation: { id, projectId: 'proj-harbor', title, cwd: '/Users/alex/Projects/harbor', createdAt: 1, updatedAt: 1, permissionMode: 'default', segments: [], origin: 'app' },
  status: 'idle',
});

beforeEach(() => {
  window.history.replaceState(null, '', '/#/home');
  useUiStore.setState({ ...initialUi, route: { name: 'home' }, query: {}, backStack: [], canGoBack: false, previousSessionId: undefined }, true);
  useProjectsStore.setState({
    ...initialProjects,
    summaries: [summary('conv-carer-home', 'Carer home layout pass')],
    status: { ...initialProjects.status, summaries: 'ready', projects: 'ready' },
    projects: [{ id: 'proj-harbor', path: '/Users/alex/Projects/harbor', name: 'Harbor', addedAt: 1 }],
  }, true);
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('back stack (uiStore)', () => {
  it('records previous routes, not tab changes inside one session, and pops on back()', () => {
    go({ name: 'session', conversationId: 'conv-carer-home', tab: 'chat' });
    go({ name: 'session', conversationId: 'conv-carer-home', tab: 'git' });
    go({ name: 'mission' });
    const s = useUiStore.getState();
    expect(s.backStack.map((r) => r.name)).toEqual(['home', 'session']);
    expect(s.canGoBack).toBe(true);
    expect(s.previousSessionId).toBe('conv-carer-home');

    s.back();
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'session', conversationId: 'conv-carer-home', tab: 'git' });
    expect(useUiStore.getState().backStack.map((r) => r.name)).toEqual(['home']);   // popping does not push mission
    useUiStore.getState().back();
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'home' });
    expect(useUiStore.getState().canGoBack).toBe(false);
    useUiStore.getState().back();   // nothing left: stays home
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'home' });
  });

  it('never records or returns to onboarding, keeps at most BACK_STACK_MAX routes, and skips unusable entries', () => {
    useUiStore.setState({ route: { name: 'onboarding' } });
    go({ name: 'settings' });
    expect(useUiStore.getState().backStack).toEqual([]);
    for (let i = 0; i < BACK_STACK_MAX + 5; i++) go(i % 2 ? { name: 'accounts' } : { name: 'mission' });
    expect(useUiStore.getState().backStack).toHaveLength(BACK_STACK_MAX);

    useUiStore.setState({ backStack: [{ name: 'home' }, { name: 'session', conversationId: 'gone', tab: 'chat' }] });
    useUiStore.getState().back((r) => r.name !== 'session');
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'home' });
  });
});

describe('Back button and keys (R3)', () => {
  it('labels the previous session by title, other pages by name, else "Back to sessions"; clicking goes back', () => {
    expect(backLabel(undefined, () => undefined)).toBe('Back to sessions');
    expect(backLabel({ name: 'accounts' }, () => undefined)).toBe('Back to Accounts');
    expect(backLabel({ name: 'session', conversationId: 'x', tab: 'chat' }, () => undefined)).toBe('Back to sessions');
    // With no sessions the home fallback says "Back to home", not "Back to sessions" (owner feedback).
    expect(backLabel(undefined, () => undefined, () => undefined, false)).toBe('Back to home');
    expect(backLabel({ name: 'session', conversationId: 'x', tab: 'chat' }, () => undefined, () => undefined, false)).toBe('Back to home');

    go({ name: 'session', conversationId: 'conv-carer-home', tab: 'chat' });
    go({ name: 'accounts' });
    render(<TooltipProvider><BackButton /></TooltipProvider>);
    expect(screen.getByTestId('back-button').textContent).toContain('Back to Carer home layout pass');
    act(() => {
      fireEvent.click(screen.getByTestId('back-button'));
      settle();
    });
    expect(parseHash(window.location.hash).route).toEqual({ name: 'session', conversationId: 'conv-carer-home', tab: 'chat' });

    // a removed session is skipped: the button offers (and goes to) what is left
    go({ name: 'accounts' });
    go({ name: 'session', conversationId: 'conv-carer-home', tab: 'chat' });
    go({ name: 'settings' });
    useProjectsStore.setState({ summaries: [] });
    cleanup();
    render(<TooltipProvider><BackButton /></TooltipProvider>);
    expect(screen.getByTestId('back-button').textContent).toContain('Back to Accounts');
  });

  it('⌘[ goes back; ⌘O toggles Mission Control; Esc goes back only on full-page views with nothing focused or open', () => {
    go({ name: 'session', conversationId: 'conv-carer-home', tab: 'chat' });
    expect(handleShortcutEvent(key('o'), true)).toBe(true);
    settle();
    expect(useUiStore.getState().route).toEqual({ name: 'mission' });
    handleShortcutEvent(key('o'), true);   // from Mission Control: back to the previous route
    settle();
    expect(useUiStore.getState().route.name).toBe('session');

    go({ name: 'settings' });
    expect(handleShortcutEvent(key('[', { code: 'BracketLeft' }), true)).toBe(true);
    settle();
    expect(useUiStore.getState().route.name).toBe('session');

    // Esc on a session route is not "back"
    expect(handleBackEscape(esc())).toBe(false);

    go({ name: 'accounts' });
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    expect(handleBackEscape(esc())).toBe(false);          // typing in a field
    input.remove();
    useUiStore.getState().setPaletteOpen(true);
    expect(handleBackEscape(esc())).toBe(false);          // an overlay is open
    useUiStore.getState().setPaletteOpen(false);
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.appendChild(menu);
    expect(handleBackEscape(esc())).toBe(false);          // a menu is open
    menu.remove();
    // A popup listbox (a select, a mention list) still blocks; the inbox queue's inline listbox is part of the page and does not.
    const popup = document.createElement('div');
    popup.setAttribute('role', 'listbox');
    document.body.appendChild(popup);
    expect(handleBackEscape(esc())).toBe(false);
    popup.remove();
    const queue = document.createElement('div');
    queue.setAttribute('role', 'listbox');
    queue.setAttribute('data-inline-listbox', '');
    const option = document.createElement('div');
    option.setAttribute('role', 'option');
    option.tabIndex = 0;
    queue.appendChild(option);
    document.body.appendChild(queue);
    option.focus();
    expect(document.activeElement).toBe(option);
    const handledInQueue = esc();
    expect(handleBackEscape(handledInQueue)).toBe(true);  // focus on its option still goes back
    settle();
    expect(useUiStore.getState().route.name).toBe('session');
    queue.remove();
    go({ name: 'accounts' });
    const handled = esc();
    handled.preventDefault();                             // a Radix layer already used this Esc
    expect(handleBackEscape(handled)).toBe(false);
    expect(handleBackEscape(esc())).toBe(true);
    settle();
    expect(useUiStore.getState().route.name).toBe('session');
  });

  it('names a project overview it returns to, and Settings offers the way back while its settings load', async () => {
    expect(backLabel({ name: 'workspace', projectId: 'proj-harbor' }, () => undefined, (id) => (id === 'proj-harbor' ? 'Harbor' : undefined))).toBe('Back to Harbor');
    expect(backLabel({ name: 'workspace', projectId: 'gone' }, () => undefined)).toBe('Back to sessions');
    go({ name: 'workspace', projectId: 'proj-harbor' });
    go({ name: 'settings' });
    const { useAppStore } = await import('../../../../src/renderer/src/state/appStore');
    const { SettingsView } = await import('../../../../src/renderer/src/components/settings/SettingsView');
    const saved = useAppStore.getState();
    useAppStore.setState({ settings: undefined, status: 'loading' });
    try {
      render(<TooltipProvider><SettingsView /></TooltipProvider>);
      expect(screen.getByTestId('back-button').textContent).toContain('Back to Harbor');
      act(() => {
        fireEvent.click(screen.getByTestId('back-button'));
        settle();
      });
      expect(useUiStore.getState().route).toEqual({ name: 'workspace', projectId: 'proj-harbor' });
    } finally {
      useAppStore.setState(saved, true);
    }
  });

  it('⌘J on a session with the right panel hidden reveals it with the dock open', () => {
    go({ name: 'session', conversationId: 'conv-carer-home', tab: 'chat' });
    useUiStore.setState({ windowWidth: 1440, rightPanelOpen: false, terminalOpen: false });
    handleShortcutEvent(key('j'), true);
    expect(selectRightPanelVisible(useUiStore.getState())).toBe(true);
    expect(useUiStore.getState().terminalOpen).toBe(true);
    handleShortcutEvent(key('j'), true);                  // visible now: plain toggle
    expect(useUiStore.getState().terminalOpen).toBe(false);
    expect(selectRightPanelVisible(useUiStore.getState())).toBe(true);
  });
});
