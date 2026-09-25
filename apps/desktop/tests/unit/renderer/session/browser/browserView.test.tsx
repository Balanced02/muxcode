// @vitest-environment jsdom
// The in-app browser's chrome and states (components/session/browser/BrowserView.tsx + BrowserChrome.tsx + BrowserPrompts.tsx;
// ARCHITECTURE §5.19a, DESIGN §6.14): the tab strip, the toolbar and address bar, Follow Claude and the agent pill, the empty states,
// the dock's compact chrome, and the page's prompts (dialogs, the file chooser, a <select>). The view is main's (browser:watch is stubbed
// with each case's view); every action is checked at the api.browser boundary. Placeholder data only (Harbor / Tempo, example.com).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserTab, BrowserView as BrowserViewState } from '@shared/browser';
import { ADDRESS_PENDING_START_MS } from '../../../../../src/renderer/src/components/session/browser/BrowserChrome';
import { BrowserView } from '../../../../../src/renderer/src/components/session/browser/BrowserView';
import { api } from '../../../../../src/renderer/src/lib/api';
import { useBrowserStore } from '../../../../../src/renderer/src/state/browserStore';
import { useUiStore } from '../../../../../src/renderer/src/state/uiStore';
import { installDomShims } from '../fixtures';
import { FakeResizeObserver } from './harness';

const CONV = 'conv-calendar-import';
const PROFILE = 'bprof-harbor-tools';

const tab = (id: string, o: Partial<BrowserTab> = {}): BrowserTab => ({
  id, index: 0, url: `https://${id}.harbor.example.com/berths`, title: `Tab ${id}`, loading: false, canGoBack: false, canGoForward: false,
  openedBy: 'agent', ...o,
});
const view = (o: Partial<BrowserViewState> = {}): BrowserViewState => ({
  conversationId: CONV, profileId: PROFILE, chrome: 'running', tabs: [], agentActive: false, follow: true, streaming: false, ...o,
});
const twoTabs = () => view({
  tabs: [tab('desk', { title: 'Harbor desk', canGoBack: true }), tab('moorings', { index: 1, title: 'Moorings', url: 'http://127.0.0.1:8080/moorings', openedBy: 'user' })],
  viewedTabId: 'desk', agentTabId: 'desk',
});

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  installDomShims();
  await useBrowserStore.getState().load();
});
beforeEach(() => {
  useBrowserStore.setState({ views: {}, favicons: {}, addressErrors: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  FakeResizeObserver.defaultSize = undefined;
});

/** Renders the surface with main's view `v` (watch replies with it); api.browser's actions are spied and resolve. */
async function mount(v: BrowserViewState, variant: 'tab' | 'dock' = 'tab') {
  vi.spyOn(api.browser, 'watch').mockResolvedValue(v);
  vi.spyOn(api.browser, 'unwatch').mockResolvedValue(undefined);
  vi.spyOn(api.browser, 'setViewport').mockResolvedValue(undefined);
  const spies = {
    selectTab: vi.spyOn(api.browser, 'selectTab').mockImplementation(async (_c, id) => ({ ...v, viewedTabId: id, follow: false })),
    closeTab: vi.spyOn(api.browser, 'closeTab').mockResolvedValue(undefined),
    openTab: vi.spyOn(api.browser, 'openTab').mockImplementation(async () => tab('new', { url: 'about:blank', title: '', openedBy: 'user' })),
    navigate: vi.spyOn(api.browser, 'navigate').mockResolvedValue(undefined),
    setFollow: vi.spyOn(api.browser, 'setFollow').mockImplementation(async (_c, follow) => ({ ...v, follow })),
    answer: vi.spyOn(api.browser, 'answer').mockResolvedValue(undefined),
    input: vi.spyOn(api.browser, 'input').mockResolvedValue(undefined),
  };
  const utils = render(<BrowserView conversationId={CONV} variant={variant} />);
  await waitFor(() => expect(useBrowserStore.getState().views[CONV]).toBeDefined());
  return { ...utils, spies };
}
const apply = (v: BrowserViewState) => act(() => useBrowserStore.getState().applyView(v));
const chips = () => screen.getAllByTestId('browser-tab-chip');
const chip = (id: string) => chips().find((c) => c.getAttribute('data-tab-id') === id)!;

describe('the tab strip', () => {
  it('shows the session\'s tabs: titles, a globe or the favicon, a spinner while loading, Claude\'s marker, a prompt dot', async () => {
    await mount(twoTabs());
    expect(chips().map((c) => c.textContent)).toEqual(['Harbor desk', 'Moorings']);
    expect(chip('desk').getAttribute('data-selected')).toBe('true');
    expect(within(chip('desk')).getByRole('tab').getAttribute('aria-selected')).toBe('true');
    // No favicon yet: a globe (an svg), never an <img>.
    expect(chip('desk').querySelector('img')).toBeNull();
    act(() => useBrowserStore.getState().applyFavicon(CONV, 'desk', 'data:image/png;base64,AAAA'));
    expect(chip('desk').querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    // Only data:image URLs are kept (anything else is the globe).
    act(() => useBrowserStore.getState().applyFavicon(CONV, 'moorings', 'https://moorings.example.com/favicon.ico'));
    expect(chip('moorings').querySelector('img')).toBeNull();

    // The marker sits on Claude's tab; it pulses only while a browser tool runs.
    const marker = within(chip('desk')).getByTestId('browser-agent-marker');
    expect(marker.getAttribute('aria-label')).toBe("Claude's tab");
    expect(marker.querySelector('svg')?.getAttribute('class')).not.toContain('mux-live-pulse');
    apply({ ...twoTabs(), agentActive: true, agentTool: 'click' });
    expect(within(chip('desk')).getByTestId('browser-agent-marker').getAttribute('aria-label')).toBe('Claude: click');
    expect(within(chip('desk')).getByTestId('browser-agent-marker').querySelector('svg')?.getAttribute('class')).toContain('mux-live-pulse');
    expect(within(chip('moorings')).queryByTestId('browser-agent-marker')).toBeNull();

    // Loading shows a spinner in place of the icon; a waiting prompt a warning dot.
    const loading = twoTabs();
    loading.tabs[1] = { ...loading.tabs[1]!, loading: true, prompt: { kind: 'dialog', id: 'd1', type: 'alert', message: 'Tide turning', from: 'user' } };
    apply(loading);
    expect(chip('moorings').querySelector('.animate-spin')).not.toBeNull();
    expect(within(chip('moorings')).getByTestId('browser-tab-prompt-dot')).toBeTruthy();
  });

  it('a chip shows that tab (following stops at once); × closes it; a middle click closes it too', async () => {
    const { spies } = await mount(twoTabs());
    await act(async () => {
      fireEvent.click(within(chip('moorings')).getByRole('tab'));
    });
    expect(spies.selectTab).toHaveBeenCalledWith(CONV, 'moorings');
    expect(useBrowserStore.getState().views[CONV]).toMatchObject({ viewedTabId: 'moorings', follow: false });
    await act(async () => {
      fireEvent.click(within(chip('desk')).getByRole('button', { name: 'Close tab' }));
    });
    expect(spies.closeTab).toHaveBeenCalledWith(CONV, 'desk');
    await act(async () => {
      fireEvent(within(chip('moorings')).getByRole('tab'), new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    });
    expect(spies.closeTab).toHaveBeenLastCalledWith(CONV, 'moorings');
  });

  it('+ opens a tab and puts the keyboard in the address bar', async () => {
    const { spies } = await mount(twoTabs());
    const rafs: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafs.push(cb);
      return rafs.length;
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('browser-new-tab'));
    });
    expect(spies.openTab).toHaveBeenCalledWith(CONV, undefined);
    act(() => rafs.forEach((cb) => cb(0)));
    expect(document.activeElement).toBe(screen.getByTestId('browser-address'));
  });
});

describe('the toolbar', () => {
  it('Back and Forward follow the viewed tab\'s history; Reload becomes Stop while it loads', async () => {
    const { spies } = await mount(twoTabs());
    const back = screen.getByTestId('browser-back') as HTMLButtonElement;
    const forward = screen.getByTestId('browser-forward') as HTMLButtonElement;
    expect(back.disabled).toBe(false);
    expect(forward.disabled).toBe(true);
    await act(async () => {
      fireEvent.click(back);
    });
    expect(spies.navigate).toHaveBeenCalledWith(CONV, 'desk', { kind: 'back' });
    expect(screen.getByTestId('browser-reload').getAttribute('aria-label')).toBe('Reload');
    await act(async () => {
      fireEvent.click(screen.getByTestId('browser-reload'));
    });
    expect(spies.navigate).toHaveBeenLastCalledWith(CONV, 'desk', { kind: 'reload' });

    const loading = twoTabs();
    loading.tabs[0] = { ...loading.tabs[0]!, loading: true };
    apply(loading);
    expect(screen.getByTestId('browser-reload').getAttribute('aria-label')).toBe('Stop');
    await act(async () => {
      fireEvent.click(screen.getByTestId('browser-reload'));
    });
    expect(spies.navigate).toHaveBeenLastCalledWith(CONV, 'desk', { kind: 'stop' });
  });

  it('the address bar: the URL without https:// and a lock; Enter navigates the viewed tab; Esc puts the URL back', async () => {
    const { spies } = await mount(twoTabs());
    const address = screen.getByTestId('browser-address') as HTMLInputElement;
    expect(address.value).toBe('https://desk.harbor.example.com/berths');
    expect(screen.getByTestId('browser-address-lock')).toBeTruthy();
    expect(screen.getByTestId('browser-address-form').textContent).toBe('desk.harbor.example.com/berths');

    act(() => address.focus());
    fireEvent.change(address, { target: { value: 'harbor.example.com/tides' } });
    await act(async () => {
      fireEvent.submit(address.closest('form')!);
    });
    expect(spies.navigate).toHaveBeenCalledWith(CONV, 'desk', { kind: 'url', input: 'harbor.example.com/tides' });

    fireEvent.change(address, { target: { value: 'berth tides' } });
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    fireEvent.keyDown(address, { key: 'Escape' });
    window.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled();
    expect(address.value).toBe('https://desk.harbor.example.com/berths');

    // http:// keeps its scheme (not a secure page) and has no lock.
    await act(async () => {
      fireEvent.click(within(chip('moorings')).getByRole('tab'));
    });
    expect(screen.getByTestId('browser-address-form').textContent).toBe('http://127.0.0.1:8080/moorings');
    expect(screen.queryByTestId('browser-address-lock')).toBeNull();
  });

  it('a refused address shows its reason under the toolbar until the owner edits it', async () => {
    const { spies } = await mount(twoTabs());
    spies.navigate.mockRejectedValue(new Error("Error invoking remote method 'browser:navigate': Error: Only web pages (http and https) can be opened here."));
    const address = screen.getByTestId('browser-address') as HTMLInputElement;
    fireEvent.change(address, { target: { value: 'file:///etc/hosts' } });
    await act(async () => {
      fireEvent.submit(address.closest('form')!);
    });
    expect(screen.getByTestId('browser-address-error').textContent).toBe('Only web pages (http and https) can be opened here.');
    fireEvent.change(address, { target: { value: 'harbor.example.com' } });
    expect(screen.queryByTestId('browser-address-error')).toBeNull();
  });

  it('Follow Claude: pressed while following; off, it shows a live dot when Claude works elsewhere; disabled before Claude has a tab', async () => {
    const { spies } = await mount(twoTabs());
    const follow = () => screen.getByTestId('browser-follow') as HTMLButtonElement;
    expect(follow().textContent).toBe('Following Claude');
    expect(follow().getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      fireEvent.click(follow());
    });
    expect(spies.setFollow).toHaveBeenCalledWith(CONV, false);
    apply({ ...twoTabs(), follow: false, viewedTabId: 'moorings', agentActive: true, agentTool: 'snapshot' });
    expect(follow().textContent).toBe('Follow Claude');
    expect(screen.getByTestId('browser-follow-dot')).toBeTruthy();
    // …and the pill says where Claude is working; its Follow brings the view there.
    const pill = screen.getByTestId('browser-agent-pill');
    expect(pill.textContent).toContain('Claude is working in “Harbor desk”');
    await act(async () => {
      fireEvent.click(within(pill).getByRole('button', { name: 'Follow' }));
    });
    expect(spies.setFollow).toHaveBeenLastCalledWith(CONV, true);

    apply(view({ tabs: [tab('moorings', { openedBy: 'user' })], viewedTabId: 'moorings', follow: false }));
    expect(follow().disabled).toBe(true);
    expect(screen.queryByTestId('browser-agent-pill')).toBeNull();
  });
});

// R4: after Enter the bar went back to the old URL at once (/moorings stayed while /slow loaded); Chrome keeps the pending URL.
describe('the address bar while a typed address loads', () => {
  const address = () => screen.getByTestId('browser-address') as HTMLInputElement;
  const submit = async (text: string) => {
    fireEvent.change(address(), { target: { value: text } });
    await act(async () => {
      fireEvent.submit(address().closest('form')!);
    });
  };
  const withDesk = (o: Partial<BrowserTab>) => {
    const v = twoTabs();
    v.tabs[0] = { ...v.tabs[0]!, ...o };
    return v;
  };

  it('keeps showing what was submitted until the tab\'s URL changes', async () => {
    const { spies } = await mount(twoTabs());
    await submit('harbor.example.com/slow');
    expect(spies.navigate).toHaveBeenCalledWith(CONV, 'desk', { kind: 'url', input: 'harbor.example.com/slow' });
    expect(document.activeElement).toBe(screen.getByTestId('browser-input'));   // the keyboard went back to the page
    expect(address().value).toBe('harbor.example.com/slow');
    // Not the old URL's styled overlay either.
    expect(screen.getByTestId('browser-address-form').textContent).not.toContain('desk.harbor.example.com');
    expect(screen.queryByTestId('browser-address-lock')).toBeNull();
    apply(withDesk({ loading: true }));
    expect(address().value).toBe('harbor.example.com/slow');
    // The load committed: the tab's URL.
    apply(withDesk({ loading: true, url: 'https://harbor.example.com/slow' }));
    expect(address().value).toBe('https://harbor.example.com/slow');
    expect(screen.getByTestId('browser-address-form').textContent).toBe('harbor.example.com/slow');
    // …and a later return to the old URL shows it, not the old submission.
    apply(twoTabs());
    expect(address().value).toBe('https://desk.harbor.example.com/berths');
  });

  it('gives way to the tab\'s URL when the load ends (or fails) without the URL changing', async () => {
    await mount(twoTabs());
    await submit('harbor.example.com/gone');
    apply(withDesk({ loading: true }));
    expect(address().value).toBe('harbor.example.com/gone');
    apply(withDesk({ loading: false }));
    expect(address().value).toBe('https://desk.harbor.example.com/berths');
  });

  it('Esc in the bar puts the tab\'s URL back while it loads', async () => {
    await mount(twoTabs());
    await submit('harbor.example.com/slow');
    apply(withDesk({ loading: true }));
    act(() => address().focus());
    expect(address().value).toBe('harbor.example.com/slow');
    fireEvent.keyDown(address(), { key: 'Escape' });
    expect(address().value).toBe('https://desk.harbor.example.com/berths');
    expect(document.activeElement).toBe(screen.getByTestId('browser-input'));
  });

  it('another tab shows its own URL, and a navigation that never starts gives up after a while', async () => {
    await mount(twoTabs());
    await submit('harbor.example.com/slow');
    await act(async () => {
      fireEvent.click(within(chip('moorings')).getByRole('tab'));
    });
    expect(address().value).toBe('http://127.0.0.1:8080/moorings');

    apply(twoTabs());
    await submit('harbor.example.com/stay');   // e.g. the page's "Leave site?" answered Stay: no load ever starts
    expect(address().value).toBe('harbor.example.com/stay');
    await act(() => new Promise((r) => setTimeout(r, ADDRESS_PENDING_START_MS + 50)));
    expect(address().value).toBe('https://desk.harbor.example.com/berths');
  }, 15_000);

  it('from the empty state, the address stays while the tab it opened has no URL yet', async () => {
    const { spies } = await mount(view({ chrome: 'running' }));
    spies.openTab.mockImplementation(async () => {
      const opened = tab('new', { url: 'about:blank', title: '', openedBy: 'user', loading: true });
      apply(view({ tabs: [opened], viewedTabId: 'new' }));   // main sends the view before its reply
      return opened;
    });
    await submit('harbor.example.com/tides');
    expect(address().value).toBe('harbor.example.com/tides');
    apply(view({ tabs: [tab('new', { url: 'https://harbor.example.com/tides', loading: true, openedBy: 'user' })], viewedTabId: 'new' }));
    expect(address().value).toBe('https://harbor.example.com/tides');
  });
});

// R5: Chrome's own verdict on the page, and a crashed page.
describe('the page\'s security and a crash', () => {
  const desk = (o: Partial<BrowserTab>) => {
    const v = twoTabs();
    v.tabs[0] = { ...v.tabs[0]!, ...o };
    return v;
  };

  it('"Not secure" (warning) instead of the lock for a certificate error or an https page Chrome calls insecure; the lock only when not', async () => {
    await mount(desk({ security: 'broken' }));
    const warn = screen.getByTestId('browser-address-not-secure');
    expect(warn.textContent).toBe('Not secure');
    expect(warn.className).toContain('text-warning-text');
    expect(screen.queryByTestId('browser-address-lock')).toBeNull();
    apply(desk({ security: 'insecure' }));
    expect(screen.getByTestId('browser-address-not-secure')).toBeTruthy();
    expect(screen.queryByTestId('browser-address-lock')).toBeNull();
    apply(desk({ security: 'secure' }));
    expect(screen.queryByTestId('browser-address-not-secure')).toBeNull();
    expect(screen.getByTestId('browser-address-lock')).toBeTruthy();
    // Plain http keeps its scheme (it says so already), with no lock and no chip.
    apply(desk({ url: 'http://127.0.0.1:8080/moorings', security: 'insecure' }));
    expect(screen.queryByTestId('browser-address-not-secure')).toBeNull();
    expect(screen.queryByTestId('browser-address-lock')).toBeNull();
    expect(screen.getByTestId('browser-address-form').textContent).toBe('http://127.0.0.1:8080/moorings');
  });

  it('the dock keeps the warning icon, its name for a screen reader', async () => {
    await mount(desk({ security: 'broken' }), 'dock');
    const warn = screen.getByTestId('browser-address-not-secure');
    expect(warn.querySelector('.sr-only')?.textContent).toBe('Not secure');
  });

  it('a crashed page: a centred "This page crashed" with Reload, and no stale picture of the page', async () => {
    const { spies } = await mount(twoTabs());
    expect(screen.getByTestId('browser-canvas')).toBeTruthy();
    act(() => screen.getByTestId('browser-input').focus());
    apply(desk({ crashed: true }));
    const crashed = screen.getByTestId('browser-crashed');
    expect(crashed.textContent).toContain('This page crashed');
    expect(crashed.textContent).toContain('desk.harbor.example.com');
    expect(screen.queryByTestId('browser-canvas')).toBeNull();
    // The page had the keyboard: Reload has it now (so ⌘R and ↵ still work).
    expect(document.activeElement).toBe(screen.getByTestId('browser-crashed-reload'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('browser-crashed-reload'));
    });
    expect(spies.navigate).toHaveBeenCalledWith(CONV, 'desk', { kind: 'reload' });
    // A reload clears it (main's view): the page is back.
    apply(desk({ crashed: false, loading: true }));
    expect(screen.queryByTestId('browser-crashed')).toBeNull();
    expect(screen.getByTestId('browser-canvas')).toBeTruthy();
  });

  it('a crash while the owner was elsewhere takes no keyboard', async () => {
    await mount(twoTabs());
    const outside = document.createElement('input');
    document.body.appendChild(outside);
    outside.focus();
    apply(desk({ crashed: true }));
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});

describe('empty states', () => {
  it('no profile: only the guidance, no chrome', async () => {
    await mount(view({ profileId: undefined, chrome: 'stopped' }));
    expect(screen.getByText('No agent browser')).toBeTruthy();
    expect(screen.queryByTestId('browser-toolbar')).toBeNull();
  });

  it('a profile and no page: the address bar opens one in the profile (B7)', async () => {
    const { spies } = await mount(view({ chrome: 'stopped' }));
    expect(screen.getByText('No page open')).toBeTruthy();
    expect(screen.getByTestId('browser-stage').textContent).toContain('Type an address above to open a page in “Harbor tools”');
    expect(screen.queryByTestId('browser-tab-strip')).toBeNull();
    let release!: () => void;
    spies.openTab.mockImplementation(() => new Promise((resolve) => {
      release = () => resolve(tab('new', { openedBy: 'user' }));
    }));
    const address = screen.getByTestId('browser-address') as HTMLInputElement;
    fireEvent.change(address, { target: { value: '127.0.0.1:8080' } });
    await act(async () => {
      fireEvent.submit(address.closest('form')!);
    });
    expect(spies.openTab).toHaveBeenCalledWith(CONV, '127.0.0.1:8080');
    expect(screen.getByTestId('browser-opening').textContent).toContain('Opening Chrome…');
    await act(async () => release());
    expect(screen.queryByTestId('browser-opening')).toBeNull();
  });

  it('starting, an error, and a profile open for signing in', async () => {
    await mount(view({ chrome: 'starting' }));
    expect(screen.getByTestId('browser-opening')).toBeTruthy();
    apply(view({ chrome: 'error', error: 'Chrome exited during startup' }));
    expect(screen.getByText("Chrome couldn't start")).toBeTruthy();
    expect(screen.getByText('Chrome exited during startup')).toBeTruthy();
    const stop = vi.spyOn(api.browser, 'stopProfile').mockResolvedValue(undefined);
    apply(view({ chrome: 'signing_in' }));
    expect(screen.getByText('“Harbor tools” is open for signing in')).toBeTruthy();
    expect((screen.getByTestId('browser-address') as HTMLInputElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByTestId('browser-done-signing-in'));
    });
    expect(stop).toHaveBeenCalledWith(PROFILE);
  });

  it('a viewed tab without a frame yet: a skeleton, not an empty canvas', async () => {
    await mount(twoTabs());
    expect(screen.getByTestId('browser-surface').querySelector('.animate-shimmer')).not.toBeNull();
  });
});

describe('the dock', () => {
  it('has the tabs as a menu, Follow as an icon, New tab and Hide; no pill', async () => {
    await mount({ ...twoTabs(), follow: false, viewedTabId: 'moorings', agentActive: true }, 'dock');
    const header = screen.getByTestId('browser-dock-header');
    expect(within(header).getByTestId('browser-tabs-menu').textContent).toContain('Moorings');
    expect(within(header).getByTestId('browser-tabs-menu').textContent).toContain('2');
    expect(within(header).getByTestId('browser-follow').getAttribute('aria-pressed')).toBe('false');
    expect(within(header).getByTestId('browser-follow-dot')).toBeTruthy();
    expect(screen.queryByTestId('browser-agent-pill')).toBeNull();
    expect(screen.queryByTestId('browser-tab-strip')).toBeNull();
    act(() => useUiStore.getState().setBrowserDockOpen(true));
    fireEvent.click(within(header).getByRole('button', { name: 'Hide browser' }));
    expect(useUiStore.getState().browserDockOpen).toBe(false);
  });

  it('drops Forward in a column narrower than 300 px', async () => {
    FakeResizeObserver.defaultSize = { width: 280, height: 400 };
    await mount(twoTabs(), 'dock');
    expect(screen.getByTestId('browser-back')).toBeTruthy();
    expect(screen.queryByTestId('browser-forward')).toBeNull();
  });

  it('the tabs menu lists every tab, checks the viewed one, and shows or closes a tab', async () => {
    const { spies } = await mount(twoTabs(), 'dock');
    const trigger = screen.getByTestId('browser-tabs-menu');
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    });
    const menu = await screen.findByTestId('browser-tabs-menu-content');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([expect.stringContaining('Harbor desk'), expect.stringContaining('Moorings'), expect.stringContaining('New tab')]);
    await act(async () => {
      fireEvent.click(items[1]!);
    });
    expect(spies.selectTab).toHaveBeenCalledWith(CONV, 'moorings');
  });
});

describe('the page\'s prompts', () => {
  const withPrompt = (prompt: BrowserTab['prompt']) => {
    const v = twoTabs();
    v.tabs[0] = { ...v.tabs[0]!, prompt };
    return v;
  };

  it('an alert: "<host> says", OK; the page is scrimmed and gets no input meanwhile', async () => {
    const { spies } = await mount(withPrompt({ kind: 'dialog', id: 'a1', type: 'alert', message: 'Tide turning', from: 'user' }));
    const card = screen.getByTestId('browser-dialog');
    expect(card.getAttribute('role')).toBe('alertdialog');
    expect(card.getAttribute('aria-modal')).toBe('false');
    expect(card.textContent).toContain('desk.harbor.example.com says');
    expect(card.textContent).toContain('Tide turning');
    expect(screen.getByTestId('browser-dialog-scrim')).toBeTruthy();
    expect(within(card).queryByTestId('browser-dialog-cancel')).toBeNull();
    await act(async () => {
      fireEvent.click(within(card).getByTestId('browser-dialog-ok'));
    });
    expect(spies.answer).toHaveBeenCalledWith(CONV, 'desk', 'a1', { kind: 'dialog', accept: true });
  });

  it('a confirm: Cancel and OK; Esc cancels and never leaves the card', async () => {
    const { spies } = await mount(withPrompt({ kind: 'dialog', id: 'c1', type: 'confirm', message: 'Release the berth?', from: 'agent' }));
    const card = screen.getByTestId('browser-dialog');
    expect(card.textContent).toContain("Claude's action opened this; Claude can answer it too.");
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    fireEvent.keyDown(within(card).getByTestId('browser-dialog-ok'), { key: 'Escape' });
    window.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled();
    expect(spies.answer).toHaveBeenCalledWith(CONV, 'desk', 'c1', { kind: 'dialog', accept: false });
  });

  it('a prompt: its text field starts at the default value; OK sends what was typed', async () => {
    const { spies } = await mount(withPrompt({ kind: 'dialog', id: 'p1', type: 'prompt', message: 'Berth name?', defaultValue: 'Pontoon', from: 'user' }));
    const input = screen.getByTestId('browser-dialog-input') as HTMLInputElement;
    expect(input.value).toBe('Pontoon');
    fireEvent.change(input, { target: { value: 'Pontoon 4' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(spies.answer).toHaveBeenCalledWith(CONV, 'desk', 'p1', { kind: 'dialog', accept: true, promptText: 'Pontoon 4' });
  });

  it('beforeunload: "Leave site?" with Stay and Leave', async () => {
    const { spies } = await mount(withPrompt({ kind: 'dialog', id: 'b1', type: 'beforeunload', message: '', from: 'user' }));
    const card = screen.getByTestId('browser-dialog');
    expect(card.textContent).toContain('Leave site?');
    expect(card.textContent).toContain('Changes you made may not be saved.');
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Stay' }));
    });
    expect(spies.answer).toHaveBeenCalledWith(CONV, 'desk', 'b1', { kind: 'dialog', accept: false });
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Leave' }));
    });
    expect(spies.answer).toHaveBeenLastCalledWith(CONV, 'desk', 'b1', { kind: 'dialog', accept: true });
  });

  it('the owner\'s file chooser: Choose file… opens MuxCode\'s panel through answer; Cancel drops it', async () => {
    const { spies } = await mount(withPrompt({ kind: 'files', id: 'f1', multiple: false }));
    const card = screen.getByTestId('browser-file-chooser');
    expect(card.textContent).toContain('desk.harbor.example.com wants a file');
    await act(async () => {
      fireEvent.click(within(card).getByTestId('browser-file-choose'));
    });
    expect(spies.answer).toHaveBeenCalledWith(CONV, 'desk', 'f1', { kind: 'files', pick: true });
    apply(withPrompt({ kind: 'files', id: 'f2', multiple: true }));
    expect(screen.getByTestId('browser-file-chooser').textContent).toContain('wants files');
    await act(async () => {
      fireEvent.click(screen.getByTestId('browser-file-cancel'));
    });
    expect(spies.answer).toHaveBeenLastCalledWith(CONV, 'desk', 'f2', { kind: 'files', pick: false });
  });

  it('a <select>: MuxCode\'s menu with its groups, the current option checked, disabled ones dimmed; choosing answers its index', async () => {
    const select = {
      kind: 'select' as const, id: 's1', x: 40, y: 380, width: 120, height: 24, selectedIndex: 0,
      options: [
        { label: 'One', value: '1', disabled: false }, { label: 'Two', value: '2', disabled: false }, { label: 'Three', value: '3', disabled: true, group: 'Later' },
      ],
    };
    // The menu anchors to the canvas box, which needs the stage measured.
    FakeResizeObserver.defaultSize = { width: 802, height: 502 };
    const { spies } = await mount(withPrompt(select));
    const menu = await screen.findByTestId('browser-select');
    // Under the select's box: page CSS px × the canvas scale (no frame yet: the viewport the stage lays out, 800 wide in 800 px).
    const anchor = screen.getByTestId('browser-select-anchor');
    expect([anchor.style.left, anchor.style.top, anchor.style.width]).toEqual(['40px', '380px', '120px']);
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['One', 'Two', 'Three']);
    expect(items[2]!.getAttribute('data-disabled')).not.toBeNull();
    await act(async () => {
      fireEvent.click(items[1]!);
    });
    expect(spies.answer).toHaveBeenCalledWith(CONV, 'desk', 's1', { kind: 'select', index: 1 });
    expect(spies.answer).toHaveBeenCalledTimes(1);
  });

  it('a <select> closed without choosing answers null, once, and the keyboard goes back to the page', async () => {
    FakeResizeObserver.defaultSize = { width: 802, height: 502 };
    const { spies } = await mount(withPrompt({
      kind: 'select', id: 's2', x: 0, y: 0, width: 80, height: 20, selectedIndex: 1,
      options: [{ label: 'One', value: '1', disabled: false }, { label: 'Two', value: '2', disabled: false }],
    }));
    const menu = await screen.findByTestId('browser-select');
    expect(within(menu).getAllByRole('menuitem')[1]!.querySelector('svg')).not.toBeNull();   // the current option is checked
    await act(async () => {
      fireEvent.keyDown(menu, { key: 'Escape' });
    });
    expect(spies.answer.mock.calls).toEqual([[CONV, 'desk', 's2', { kind: 'select', index: null }]]);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('browser-input')));
  });
});

describe('keys in the section', () => {
  it('Esc on a tab chip or a toolbar button never reaches a window listener (a permission card would deny its tool)', async () => {
    await mount(twoTabs());
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    fireEvent.keyDown(within(chip('moorings')).getByRole('tab'), { key: 'Escape' });
    fireEvent.keyDown(screen.getByTestId('browser-back'), { key: 'Escape' });
    fireEvent.keyDown(screen.getByTestId('browser-follow'), { key: 'Escape' });
    window.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled();
  });

  it('⌘L focuses the address bar and F6 from there goes back to the page; ⌘W in the address bar closes the viewed tab', async () => {
    const { spies } = await mount(twoTabs());
    const address = screen.getByTestId('browser-address');
    fireEvent.keyDown(within(chip('desk')).getByRole('tab'), { key: 'l', code: 'KeyL', metaKey: true });
    expect(document.activeElement).toBe(address);
    fireEvent.keyDown(address, { key: 'F6', code: 'F6' });
    expect(document.activeElement).toBe(screen.getByTestId('browser-input'));
    fireEvent.keyDown(address, { key: 'w', code: 'KeyW', metaKey: true });
    await waitFor(() => expect(spies.closeTab).toHaveBeenCalledWith(CONV, 'desk'));
  });
});
