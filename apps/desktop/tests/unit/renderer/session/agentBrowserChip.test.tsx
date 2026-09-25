// @vitest-environment jsdom
// The toolbar Browser chip's agent browser part (ARCHITECTURE §5.19, DESIGN §6.14, TF 5.14) against the mock backend: the chip names the
// session's profile and its Chrome's state, the popover shows the state and the sites allowed this session, picks another profile or none
// (optimistic, reverted with a notice on failure), opens the profile to sign in, ends signing in (Done signing in), closes its Chrome, and
// sends to Settings when there are no profiles. conv-calendar-import drives "Harbor tools" (running; the session has 2 tabs, B9); conv-expo-sdk has no profile and
// no Chrome. Its Claude in Chrome part is chrome.test.tsx. Placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionView } from '../../../../src/renderer/src/components/session/SessionView';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useBrowserStore } from '../../../../src/renderer/src/state/browserStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { installDomShims, resetSessionStore } from './fixtures';

const BROWSER_CONV = 'conv-calendar-import';
const HARBOR_TOOLS = 'bprof-harbor-tools';
const CLIENT_PORTAL = 'bprof-client-portal';

beforeAll(async () => {
  installDomShims();
  await Promise.all([
    useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load(),
    useBrowserStore.getState().load(),
  ]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSessionStore();
  useUiStore.getState().closeAllOverlays();
});

async function renderSession(conversationId: string) {
  const view = render(<SessionView conversationId={conversationId} tab="chat" />);
  await waitFor(() => expect(useSessionStore.getState().sessions[conversationId]?.status).toBe('ready'));
  return view;
}

const chip = () => screen.getByTestId('browser-indicator');
const chipLabel = () => chip().getAttribute('aria-label') ?? '';

async function openPopover(): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.pointerDown(chip(), { button: 0, ctrlKey: false });
    fireEvent.click(chip());
  });
  return within(await screen.findByTestId('browser-popover')).getByTestId('agent-browser-section');
}

/** Opens the profile Select (a click opens Radix Select for a non-mouse pointer) and picks an option. */
async function chooseProfile(section: HTMLElement, name: string) {
  await act(async () => {
    fireEvent.click(within(section).getByRole('combobox', { name: 'Agent browser profile' }));
  });
  const option = await screen.findByRole('option', { name });
  await act(async () => {
    fireEvent.click(option);
  });
}

describe('agent browser in the toolbar Browser chip', () => {
  it('names the profile and its Chrome; the popover shows Chrome open with its tab and the sites allowed this session', async () => {
    await renderSession(BROWSER_CONV);
    // The name, then B9's badge: the session's own tabs.
    await waitFor(() => expect(chip().textContent).toBe('Harbor tools2'));
    expect(chip().getAttribute('data-state-tone')).toBe('ok');
    expect(chipLabel()).toContain('Agent browser: Harbor tools, 2 tabs open');
    expect(chipLabel()).toBe('Agent browser: Harbor tools, 2 tabs open. Claude in Chrome: off');

    const section = await openPopover();
    expect(section.textContent).toContain('Agent browser');
    expect(section.textContent).toContain('A Chrome profile only agents use, signed in to your tools.');
    expect(within(section).getByRole('combobox', { name: 'Agent browser profile' }).textContent).toContain('Harbor tools');
    expect(within(section).getByTestId('agent-browser-status').textContent).toBe('Chrome is open · 2 tabs in this session');
    expect(section.textContent).toContain('Allowed this session: calendar.example.com');
    // Claude in Chrome keeps its own section under it.
    expect(within(screen.getByTestId('chrome-section')).getByRole('switch', { name: 'Claude in Chrome' }).getAttribute('aria-checked')).toBe('false');
  });

  it('Sign in to sites… opens the profile; Close Chrome stops it', async () => {
    await renderSession(BROWSER_CONV);
    const open = vi.spyOn(api.browser, 'openProfile').mockResolvedValue(undefined);
    const stop = vi.spyOn(api.browser, 'stopProfile').mockResolvedValue(undefined);
    const section = await openPopover();
    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Sign in to sites…' }));
    });
    expect(open).toHaveBeenCalledWith(HARBOR_TOOLS);
    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Close Chrome' }));
    });
    expect(stop).toHaveBeenCalledWith(HARBOR_TOOLS);
  });

  it('while signing in, Done signing in ends it and Sign in to sites… stays usable to bring the window back', async () => {
    await renderSession(BROWSER_CONV);
    const statuses = useBrowserStore.getState().statuses;
    const open = vi.spyOn(api.browser, 'openProfile').mockResolvedValue(undefined);
    const stop = vi.spyOn(api.browser, 'stopProfile').mockImplementation(async (id) => {
      useBrowserStore.getState().applyStatus({ profileId: id, state: 'stopped', tabs: 0 });
    });
    try {
      act(() => useBrowserStore.getState().applyStatus({ profileId: HARBOR_TOOLS, state: 'signing_in', tabs: 0 }));
      const section = await openPopover();
      const signIn = within(section).getByRole('button', { name: 'Sign in to sites…' }) as HTMLButtonElement;
      expect(signIn.disabled).toBe(false);
      await act(async () => {
        fireEvent.click(signIn);
      });
      expect(open).toHaveBeenCalledWith(HARBOR_TOOLS);
      expect(stop).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.click(within(section).getByRole('button', { name: 'Done signing in' }));
      });
      expect(stop).toHaveBeenCalledWith(HARBOR_TOOLS);
      expect(open).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(within(section).queryByRole('button', { name: 'Done signing in' })).toBeNull());
      expect(within(section).getByTestId('agent-browser-status').textContent).toBe('Chrome opens when Claude needs a page.');
      expect(chip().getAttribute('data-state-tone')).toBe('idle');
    } finally {
      useBrowserStore.setState({ statuses });
    }
  });

  it("the Chrome's state reads in the chip and the popover; Close Chrome shows only while it runs", async () => {
    await renderSession(BROWSER_CONV);
    const statuses = useBrowserStore.getState().statuses;
    try {
      act(() => useBrowserStore.getState().applyStatus({ profileId: HARBOR_TOOLS, state: 'starting', tabs: 0 }));
      expect(chipLabel()).toMatch(/^Agent browser: Harbor tools, opening\. /);
      expect(chip().getAttribute('data-state-tone')).toBe('checking');
      const section = await openPopover();
      expect(within(section).getByTestId('agent-browser-status').textContent).toBe('Opening Chrome…');
      expect(within(section).getByRole('button', { name: 'Close Chrome' })).toBeTruthy();

      expect(within(section).queryByRole('button', { name: 'Done signing in' })).toBeNull();

      act(() => useBrowserStore.getState().applyStatus({ profileId: HARBOR_TOOLS, state: 'signing_in', tabs: 0 }));
      expect(chipLabel()).toMatch(/^Agent browser: Harbor tools, open for signing in\. /);
      expect(chip().getAttribute('data-state-tone')).toBe('warn');
      expect(within(section).getByTestId('agent-browser-status').textContent).toBe("Open for signing in. Click Done signing in when you've finished.");
      expect(within(section).queryByRole('button', { name: 'Close Chrome' })).toBeNull();
      expect(within(section).getByRole('button', { name: 'Done signing in' })).toBeTruthy();

      act(() => useBrowserStore.getState().applyStatus({ profileId: HARBOR_TOOLS, state: 'error', tabs: 0, error: 'Chrome exited during startup' }));
      expect(chipLabel()).toMatch(/^Agent browser: Harbor tools, error\. /);
      expect(chip().getAttribute('data-state-tone')).toBe('error');
      expect(within(section).getByTestId('agent-browser-status').textContent).toBe('Chrome exited during startup');

      act(() => useBrowserStore.getState().applyStatus({ profileId: HARBOR_TOOLS, state: 'stopped', tabs: 0 }));
      expect(chipLabel()).toMatch(/^Agent browser: Harbor tools, not open\. /);
      expect(chip().getAttribute('data-state-tone')).toBe('idle');
      expect(within(section).getByTestId('agent-browser-status').textContent).toBe('Chrome opens when Claude needs a page.');
      expect(within(section).queryByRole('button', { name: 'Done signing in' })).toBeNull();
    } finally {
      useBrowserStore.setState({ statuses });
    }
  });

  it('a failed profile change reverts the chip and says so', async () => {
    await renderSession(BROWSER_CONV);
    vi.spyOn(api.conversations, 'setBrowserProfile').mockRejectedValue(new Error('Unknown browser profile'));
    const section = await openPopover();
    await chooseProfile(section, 'Client portal');
    await waitFor(() => expect(chip().textContent).toBe('Harbor tools2'));
    expect(useAppStore.getState().notices.at(-1)).toMatchObject({ level: 'error', message: "Couldn't change the agent browser", detail: 'Unknown browser profile' });
  });

  it('choosing Client portal calls setBrowserProfile; choosing None disconnects and the chip falls back to Browser', async () => {
    await renderSession(BROWSER_CONV);
    const set = vi.spyOn(api.conversations, 'setBrowserProfile');
    let section = await openPopover();
    await chooseProfile(section, 'Client portal');
    expect(set).toHaveBeenCalledWith(BROWSER_CONV, CLIENT_PORTAL);
    await waitFor(() => expect(chip().textContent).toBe('Client portal'));
    await waitFor(() => expect(chipLabel()).toMatch(/^Agent browser: Client portal, not open\. /));
    section = screen.getByTestId('agent-browser-section');
    expect(within(section).getByTestId('agent-browser-status').textContent).toBe('Chrome opens when Claude needs a page.');
    expect(section.textContent).not.toContain('Allowed this session');
    expect(within(section).queryByRole('button', { name: 'Close Chrome' })).toBeNull();

    await chooseProfile(section, 'None');
    expect(set).toHaveBeenLastCalledWith(BROWSER_CONV, null);
    await waitFor(() => expect(chip().textContent).toBe('Browser'));
    expect(chip().getAttribute('data-state-tone')).toBe('off');
    expect(chip().className).toContain('border-dashed');
    expect(chipLabel()).toBe('Agent browser: off. Claude in Chrome: off');
    expect(within(screen.getByTestId('agent-browser-section')).queryByTestId('agent-browser-status')).toBeNull();

    // Back to Harbor tools for the other tests (the mock is shared).
    await act(async () => {
      await api.conversations.setBrowserProfile(BROWSER_CONV, HARBOR_TOOLS);
    });
    await waitFor(() => expect(chip().textContent).toBe('Harbor tools2'));
  });

  it('a session with no profile and no Chrome reads Browser; picking a profile before it starts connects when it starts', async () => {
    await renderSession('conv-expo-sdk');
    expect(chip().textContent).toBe('Browser');
    expect(chipLabel()).toContain('Agent browser: off');
    const section = await openPopover();
    expect(within(section).getByRole('combobox', { name: 'Agent browser profile' }).textContent).toContain('None');

    const set = vi.spyOn(api.conversations, 'setBrowserProfile');
    await chooseProfile(section, 'Client portal');
    expect(set).toHaveBeenCalledWith('conv-expo-sdk', CLIENT_PORTAL);
    await waitFor(() => expect(chip().textContent).toBe('Client portal'));
    expect(chipLabel()).toMatch(/^Agent browser: Client portal, connects when the session starts\. /);
    expect(within(screen.getByTestId('agent-browser-section')).getByTestId('agent-browser-status').textContent).toBe('Connects when the session starts.');
    await act(async () => {
      await api.conversations.setBrowserProfile('conv-expo-sdk', null);
    });
    await waitFor(() => expect(chip().textContent).toBe('Browser'));
  });

  it('without any profile the popover says so and sends to Settings', async () => {
    const saved = useBrowserStore.getState().profiles;
    await renderSession('conv-expo-sdk');
    act(() => useBrowserStore.setState({ profiles: [] }));
    try {
      const navigate = vi.fn();
      const original = useUiStore.getState().navigate;
      useUiStore.setState({ navigate });
      try {
        const section = await openPopover();
        expect(section.textContent).toContain('No profiles yet.');
        expect(within(section).queryByRole('combobox', { name: 'Agent browser profile' })).toBeNull();
        fireEvent.click(within(section).getByRole('button', { name: 'Create one in Settings' }));
        expect(navigate).toHaveBeenCalledWith({ name: 'settings' });
      } finally {
        useUiStore.setState({ navigate: original });
      }
    } finally {
      act(() => useBrowserStore.setState({ profiles: saved }));
    }
  });
});
