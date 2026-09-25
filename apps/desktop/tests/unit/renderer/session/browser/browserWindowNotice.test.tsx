// @vitest-environment jsdom
// The in-app browser with a profile that shows its Chrome window (DESIGN §6.14, ARCHITECTURE §5.19a, TF 5.14): the slim notice above the
// page in the Browser tab and the dock — what a visible Chrome costs the in-app browser, "Run hidden" in one click, and what it says when the
// running Chrome keeps its window until it next starts — and the placeholder for a visible window's background tab, which Chrome never
// draws. Profiles and statuses are set in the store as main's events would; every action is checked at the api.browser boundary.
// Placeholder data only (Harbor / Tempo, example.com).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserProfile, BrowserProfileStatus, BrowserTab, BrowserView as BrowserViewState } from '@shared/browser';
import {
  runHiddenHint, WINDOW_NEXT_START_BUSY_TEXT, WINDOW_NEXT_START_TEXT, WINDOW_NOTICE_TEXT, windowNoticeMode,
} from '../../../../../src/renderer/src/components/session/browser/BrowserChrome';
import { BACKGROUND_TAB_TEXT } from '../../../../../src/renderer/src/components/session/browser/BrowserPrompts';
import { BrowserView } from '../../../../../src/renderer/src/components/session/browser/BrowserView';
import { api } from '../../../../../src/renderer/src/lib/api';
import { useBrowserStore } from '../../../../../src/renderer/src/state/browserStore';
import { installDomShims } from '../fixtures';
import { FakeResizeObserver } from './harness';

const CONV = 'conv-calendar-import';
const OTHER = 'conv-tide-tables';
const PROFILE = 'bprof-harbor-tools';

const profile = (showWindow: boolean): BrowserProfile => ({ id: PROFILE, name: 'Harbor tools', color: '#6A9BCC', createdAt: 1_790_000_000_000, showWindow });
const running = (o: Partial<BrowserProfileStatus> = {}): BrowserProfileStatus => ({ profileId: PROFILE, state: 'running', tabs: 2, ...o });
const tab = (id: string, o: Partial<BrowserTab> = {}): BrowserTab => ({
  id, index: 0, url: `https://${id}.harbor.example.com/berths`, title: `Tab ${id}`, loading: false, canGoBack: false, canGoForward: false,
  openedBy: 'agent', ...o,
});
const view = (o: Partial<BrowserViewState> = {}): BrowserViewState => ({
  conversationId: CONV, profileId: PROFILE, chrome: 'running', agentActive: false, follow: false, streaming: false,
  tabs: [tab('desk', { title: 'Harbor desk' }), tab('moorings', { index: 1, title: 'Moorings', openedBy: 'user' })], viewedTabId: 'desk', ...o,
});

/** The store as main's events leave it: the profile, and its Chrome's status. */
const world = (showWindow: boolean, status?: BrowserProfileStatus) => act(() => {
  useBrowserStore.setState({ profiles: [profile(showWindow)], statuses: status ? { [PROFILE]: status } : {}, status: 'ready' });
});

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  installDomShims();
});
beforeEach(() => {
  useBrowserStore.setState({ views: {}, favicons: {}, addressErrors: {}, windowNoticeDismissed: {}, hidingWindow: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function mount(v: BrowserViewState, variant: 'tab' | 'dock' = 'tab', conversationId = CONV) {
  vi.spyOn(api.browser, 'watch').mockImplementation(async (id) => ({ ...v, conversationId: id }));
  vi.spyOn(api.browser, 'unwatch').mockResolvedValue(undefined);
  vi.spyOn(api.browser, 'setViewport').mockResolvedValue(undefined);
  const utils = render(<BrowserView conversationId={conversationId} variant={variant} />);
  await waitFor(() => expect(useBrowserStore.getState().views[conversationId]).toBeDefined());
  return utils;
}
const notice = () => screen.queryByTestId('browser-window-notice');

describe('the Show window notice', () => {
  it('says what a visible Chrome costs, above the page, in the Browser tab and the dock alike', async () => {
    world(true, running({ windowVisible: true }));
    await mount(view());
    const tabNotice = notice()!;
    expect(tabNotice.getAttribute('data-mode')).toBe('visible');
    expect(tabNotice.textContent).toContain(WINDOW_NOTICE_TEXT);
    expect(WINDOW_NOTICE_TEXT).toBe(
      'This profile runs Chrome in a visible window: its dialogs can bring Chrome to the front, and only the tab in front shows here.',
    );
    expect(within(tabNotice).getByRole('button', { name: 'Run hidden' })).toBeTruthy();
    // Above the page: after the toolbar, before the stage.
    const stage = screen.getByTestId('browser-stage');
    expect(tabNotice.compareDocumentPosition(stage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tabNotice.compareDocumentPosition(screen.getByTestId('browser-address')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    cleanup();

    await mount(view(), 'dock');
    expect(within(screen.getByTestId('browser-dock')).getByTestId('browser-window-notice').textContent).toContain(WINDOW_NOTICE_TEXT);
  });

  it('shows even before Chrome runs (the profile decides), and never for a headless profile', async () => {
    world(true);
    await mount(view({ chrome: 'stopped', tabs: [], viewedTabId: undefined }));
    expect(notice()?.getAttribute('data-mode')).toBe('visible');
    cleanup();

    world(false, running());
    await mount(view());
    expect(notice()).toBeNull();
  });

  it('Run hidden turns Show window off; once main has closed that Chrome the notice is gone', async () => {
    world(true, running({ windowVisible: true }));
    let reply!: () => void;
    const update = vi.spyOn(api.browser, 'updateProfile').mockImplementation(async (id, patch) => {
      // Main sends its events before the reply: the profile first, then the status of the Chrome it closed.
      await new Promise<void>((resolve) => { reply = resolve; });
      useBrowserStore.getState().applyProfiles([{ ...profile(true), ...patch }]);
      useBrowserStore.getState().applyStatus({ profileId: id, state: 'stopped', tabs: 0 });
      return { ...profile(true), ...patch };
    });
    await mount(view());
    await act(async () => {
      fireEvent.click(screen.getByTestId('browser-run-hidden'));
    });
    expect(update).toHaveBeenCalledWith(PROFILE, { showWindow: false });
    // While main closes that Chrome the notice keeps its button, spinning (never a flash of "Hidden from the next start").
    expect(notice()?.getAttribute('data-mode')).toBe('visible');
    expect(screen.getByTestId('browser-run-hidden').getAttribute('aria-busy')).toBe('true');
    await act(async () => reply());
    expect(notice()).toBeNull();
    expect(useBrowserStore.getState().profiles[0]?.showWindow).toBe(false);
  });

  it('while a browser tool runs, the Chrome keeps its window until it next starts, and the notice says so; Restart comes once it is done', async () => {
    const stop = vi.spyOn(api.browser, 'stopProfile').mockResolvedValue(undefined);
    world(false, running({ windowVisible: true, agentActive: true }));
    await mount(view({ agentActive: true, agentTool: 'click' }));
    expect(notice()?.getAttribute('data-mode')).toBe('next-start-busy');
    expect(notice()?.textContent).toContain(WINDOW_NEXT_START_BUSY_TEXT);
    expect(within(notice()!).queryByRole('button', { name: 'Restart Chrome now' })).toBeNull();

    // The tool ended: closing that Chrome is safe now.
    await act(async () => useBrowserStore.getState().applyStatus(running({ windowVisible: true })));
    expect(notice()?.getAttribute('data-mode')).toBe('next-start');
    expect(notice()?.textContent).toContain(WINDOW_NEXT_START_TEXT);
    await act(async () => {
      fireEvent.click(within(notice()!).getByRole('button', { name: 'Restart Chrome now' }));
    });
    expect(stop).toHaveBeenCalledWith(PROFILE);
    await act(async () => useBrowserStore.getState().applyStatus({ profileId: PROFILE, state: 'stopped', tabs: 0 }));
    expect(notice()).toBeNull();
  });

  it('× hides it for this session only (the tab and the dock alike), until MuxCode quits', async () => {
    world(true, running({ windowVisible: true }));
    await mount(view());
    await act(async () => {
      fireEvent.click(screen.getByTestId('browser-window-notice-dismiss'));
    });
    expect(notice()).toBeNull();
    cleanup();
    await mount(view(), 'dock');
    expect(notice()).toBeNull();
    cleanup();
    // Another session on the same profile still says it.
    await mount(view({ conversationId: OTHER }), 'tab', OTHER);
    expect(notice()?.getAttribute('data-mode')).toBe('visible');
  });
});

describe('a visible window\'s background tab', () => {
  it('shows the honest placeholder instead of a stale or empty page, and the page again once Chrome draws it', async () => {
    world(true, running({ windowVisible: true }));
    const v = view({ tabs: [tab('desk', { title: 'Harbor desk' }), tab('moorings', { index: 1, title: 'Moorings', openedBy: 'user', background: true })] });
    await mount(v);
    // The viewed tab is drawn: no placeholder, even though another tab is in the background.
    expect(screen.queryByTestId('browser-background-tab')).toBeNull();

    await act(async () => useBrowserStore.getState().applyView({ ...v, viewedTabId: 'moorings' }));
    const placeholder = screen.getByTestId('browser-background-tab');
    expect(placeholder.textContent).toContain(BACKGROUND_TAB_TEXT);
    expect(BACKGROUND_TAB_TEXT).toBe("Chrome doesn't draw background tabs of a visible window.");
    // Laid over the page's surface, which stays mounted to draw the tab's first frame when the owner brings it to the front.
    expect(screen.getByTestId('browser-surface')).toBeTruthy();

    await act(async () => useBrowserStore.getState().applyView({
      ...v, viewedTabId: 'moorings', tabs: v.tabs.map((t) => ({ ...t, background: undefined })),
    }));
    expect(screen.queryByTestId('browser-background-tab')).toBeNull();
  });

  it('shows in the dock too', async () => {
    world(true, running({ windowVisible: true }));
    await mount(view({ tabs: [tab('moorings', { title: 'Moorings', openedBy: 'user', background: true })], viewedTabId: 'moorings' }), 'dock');
    expect(within(screen.getByTestId('browser-dock')).getByTestId('browser-background-tab').textContent).toContain(BACKGROUND_TAB_TEXT);
  });
});

describe('windowNoticeMode', () => {
  it('follows the profile, then what the running Chrome was started as', () => {
    expect(windowNoticeMode(undefined, running({ windowVisible: true }))).toBeUndefined();
    expect(windowNoticeMode(profile(true), undefined)).toBe('visible');
    expect(windowNoticeMode(profile(true), running())).toBe('visible');
    expect(windowNoticeMode(profile(false), undefined, true)).toBe('visible');   // Run hidden on its way
    expect(windowNoticeMode(profile(false), running())).toBeUndefined();
    expect(windowNoticeMode(profile(false), running({ windowVisible: false }))).toBe('next-start');   // minimised, still a window
    expect(windowNoticeMode(profile(false), running({ windowVisible: true, agentActive: true }))).toBe('next-start-busy');
    expect(windowNoticeMode(profile(false), { profileId: PROFILE, state: 'stopped', tabs: 0 })).toBeUndefined();
  });
});

describe('runHiddenHint (Run hidden\'s tooltip: what the click will do, said before it)', () => {
  it('says whether Chrome restarts now, keeps its window until it next starts, or already runs without one', () => {
    expect(runHiddenHint(undefined)).toMatch(/starts without a window from now on/);
    expect(runHiddenHint({ profileId: PROFILE, state: 'stopped', tabs: 0 })).toMatch(/starts without a window from now on/);
    expect(runHiddenHint(running({ windowVisible: true }))).toMatch(/restarts without a window, and its open tabs close/);
    expect(runHiddenHint(running({ windowVisible: false }))).toMatch(/restarts without a window/);   // minimised is still a window
    expect(runHiddenHint(running({ windowVisible: true, agentActive: true }))).toMatch(/keeps its window until it next starts/);
    // Show window went on while a tool ran, so this Chrome is still headless: main leaves it alone (handlers), and no tab closes.
    expect(runHiddenHint(running())).toMatch(/already runs without a window, so it stays open/);
    expect(runHiddenHint(running({ agentActive: true }))).toMatch(/already runs without a window/);
  });
});
