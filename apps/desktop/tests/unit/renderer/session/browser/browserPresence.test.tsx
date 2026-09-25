// @vitest-environment jsdom
// B9 (DESIGN §5, §6.14): the toolbar makes it obvious when Claude is using the agent browser, whether or not the browser is watched. The
// Browser chip shows the SESSION's own open tabs (browser.activity, never the profile-wide status.tabs), a live accent while a browser tool
// runs (lingering 600 ms), a warning dot while a page waits for the owner, says all of it in its accessible name, and its popover opens
// the Browser tab. The Browser toolbar tab gets a dot — live or waiting, never a count — hidden while the Browser tab is selected.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserActivity } from '@shared/browser';
import { SessionToolbar } from '../../../../../src/renderer/src/components/session/SessionToolbar';
import { SessionView } from '../../../../../src/renderer/src/components/session/SessionView';
import { api } from '../../../../../src/renderer/src/lib/api';
import { parseHash } from '../../../../../src/renderer/src/lib/router';
import { useAccountsStore } from '../../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../../src/renderer/src/state/appStore';
import { AGENT_ACTIVE_LINGER_MS, useBrowserStore } from '../../../../../src/renderer/src/state/browserStore';
import { useProjectsStore } from '../../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../../src/renderer/src/state/usageStore';
import { installDomShims, resetSessionStore } from '../fixtures';

const CONV = 'conv-calendar-import';
const activity = (o: Partial<BrowserActivity> = {}): BrowserActivity => ({ conversationId: CONV, tabs: 2, agentActive: false, waiting: false, ...o });

beforeAll(async () => {
  installDomShims();
  await Promise.all([
    useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load(),
    useBrowserStore.getState().load(),
  ]);
});
beforeEach(() => {
  window.history.replaceState(null, '', `/#/s/${CONV}/chat`);
  useUiStore.setState({ route: { name: 'session', conversationId: CONV, tab: 'chat' } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSessionStore();
  useUiStore.getState().closeAllOverlays();
  act(() => useBrowserStore.getState().applyActivity(activity()));
});

async function renderSession(tab: 'chat' | 'browser' = 'chat') {
  const view = render(<SessionView conversationId={CONV} tab={tab} />);
  await waitFor(() => expect(useSessionStore.getState().sessions[CONV]?.status).toBe('ready'));
  return view;
}
const chip = () => screen.getByTestId('browser-indicator');
const apply = (a: BrowserActivity) => act(() => useBrowserStore.getState().applyActivity(a));

describe('the Browser chip (B9)', () => {
  it('counts the session\'s own tabs from browser.activity, not the profile\'s status.tabs', async () => {
    await renderSession();
    act(() => useBrowserStore.getState().applyStatus({ profileId: 'bprof-harbor-tools', state: 'running', tabs: 5 }));
    apply(activity({ tabs: 2 }));
    expect(within(chip()).getByTestId('browser-indicator-tabs').textContent).toBe('2');
    expect(chip().getAttribute('aria-label')).toBe('Agent browser: Harbor tools, 2 tabs open. Claude in Chrome: off');
    apply(activity({ tabs: 1 }));
    expect(chip().getAttribute('aria-label')).toContain('Harbor tools, 1 tab open');
    // No tabs of its own (another session's are still open): no badge.
    apply(activity({ tabs: 0 }));
    expect(within(chip()).queryByTestId('browser-indicator-tabs')).toBeNull();
    expect(chip().getAttribute('aria-label')).toContain('Agent browser: Harbor tools, open.');
    act(() => useBrowserStore.getState().applyStatus({ profileId: 'bprof-harbor-tools', state: 'running', tabs: 2 }));
  });

  it('lights up while Claude is using it (the accent stays after the tool ends for a moment), and says so', async () => {
    await renderSession();
    apply(activity({ agentActive: true, agentTool: 'click', agentUrl: 'https://desk.harbor.example.com/berths' }));
    expect(chip().getAttribute('data-agent-active')).toBe('true');
    expect(chip().className).toContain('border-primary/55');
    expect(chip().querySelector('svg')?.getAttribute('class')).toContain('mux-live-pulse');
    expect(chip().getAttribute('aria-label')).toBe('Agent browser: Harbor tools, 2 tabs open, Claude is using it. Claude in Chrome: off');

    await act(async () => {
      fireEvent.pointerDown(chip(), { button: 0, ctrlKey: false });
      fireEvent.click(chip());
    });
    const section = await screen.findByTestId('agent-browser-section');
    expect(within(section).getByTestId('agent-browser-status').textContent).toBe('Chrome is open · 2 tabs in this session');
    expect(within(section).getByTestId('agent-browser-using').textContent).toBe('Claude is using it: clickdesk.harbor.example.com');

    apply(activity());
    expect(chip().getAttribute('data-agent-active')).toBe('true');   // lingering
    await act(() => new Promise((r) => setTimeout(r, AGENT_ACTIVE_LINGER_MS + 50)));
    expect(chip().getAttribute('data-agent-active')).toBeNull();
    expect(chip().getAttribute('aria-label')).not.toContain('Claude is using it');
  });

  it('a warning dot while a page waits for the owner', async () => {
    await renderSession();
    apply(activity({ waiting: true }));
    expect(chip().getAttribute('data-waiting')).toBe('true');
    expect(within(chip()).getByTestId('browser-indicator-waiting')).toBeTruthy();
    expect(chip().getAttribute('aria-label')).toContain('2 tabs open, a page is waiting for you.');
  });

  it('the popover\'s Show browser opens the Browser tab (⌘7) and closes the popover', async () => {
    await renderSession();
    await act(async () => {
      fireEvent.pointerDown(chip(), { button: 0, ctrlKey: false });
      fireEvent.click(chip());
    });
    const show = await screen.findByTestId('browser-indicator-show');
    expect(show.textContent).toContain('Show browser');
    expect(show.textContent).toContain('⌘7');
    await act(async () => {
      fireEvent.click(show);
    });
    expect(parseHash(window.location.hash).route).toEqual({ name: 'session', conversationId: CONV, tab: 'browser' });
    await waitFor(() => expect(screen.queryByTestId('browser-popover')).toBeNull());
  });

  it('nothing of it without a profile', async () => {
    render(<SessionView conversationId="conv-expo-sdk" tab="chat" />);
    await waitFor(() => expect(useSessionStore.getState().sessions['conv-expo-sdk']?.status).toBe('ready'));
    apply({ conversationId: 'conv-expo-sdk', tabs: 3, agentActive: true, waiting: true });
    expect(within(chip()).queryByTestId('browser-indicator-tabs')).toBeNull();
    expect(chip().getAttribute('data-agent-active')).toBeNull();
    expect(screen.queryByTestId('session-tab-browser-dot')).toBeNull();
    apply({ conversationId: 'conv-expo-sdk', tabs: 0, agentActive: false, waiting: false });
  });
});

describe('the Browser toolbar tab\'s dot (B9)', () => {
  it('live while Claude uses the browser, waiting while a page waits (that wins), hidden on the Browser tab, never a count', async () => {
    await renderSession();
    expect(screen.queryByTestId('session-tab-browser-dot')).toBeNull();
    apply(activity({ agentActive: true, agentTool: 'snapshot' }));
    const dot = screen.getByTestId('session-tab-browser-dot');
    expect(dot.getAttribute('data-state')).toBe('live');
    expect(dot.className).toContain('mux-live-pulse');
    expect(screen.getByRole('tab', { name: /Browser, Claude is using the browser/ })).toBeTruthy();
    apply(activity({ agentActive: true, waiting: true }));
    expect(screen.getByTestId('session-tab-browser-dot').getAttribute('data-state')).toBe('waiting');
    expect(screen.getByTestId('session-tab-browser-dot').className).not.toContain('mux-live-pulse');
    expect(screen.getByRole('tab', { name: /Browser, a page is waiting for you/ })).toBeTruthy();
    // Never a count on the Browser tab.
    expect(document.getElementById('session-tab-browser')?.textContent).toBe('Browser, a page is waiting for you');
  });

  it('the toolbar itself: no dot while the Browser tab is selected', () => {
    const { rerender } = render(<SessionToolbar tab="chat" onTabChange={() => undefined} browserState="live" />);
    expect(screen.getByTestId('session-tab-browser-dot').getAttribute('data-state')).toBe('live');
    rerender(<SessionToolbar tab="browser" onTabChange={() => undefined} browserState="live" />);
    expect(screen.queryByTestId('session-tab-browser-dot')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Browser' })).toBeTruthy();
  });

  it('browser.activity arrives without anything watching: the store keeps non-idle sessions only', () => {
    apply(activity({ tabs: 0, agentActive: false, waiting: false }));
    expect(useBrowserStore.getState().activities[CONV]).toBeUndefined();
    apply(activity({ tabs: 1 }));
    expect(useBrowserStore.getState().activities[CONV]).toMatchObject({ tabs: 1 });
    expect(vi.isMockFunction(api.browser.watch)).toBe(false);
  });
});
