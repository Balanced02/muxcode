// @vitest-environment jsdom
// Settings › Browser › Agent browser (ARCHITECTURE §5.19, DESIGN §6.14) against the mock backend: the profiles list with each status,
// adding, renaming, the show-window switch, Sign in… / Close, Delete behind a confirmation, the default profile for new sessions, and the
// Google Chrome install state. The mock has "Harbor tools" (running, one tab) and "Client portal" (stopped). Placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AppSettings } from '@shared/models';
import type { BrowserProfile } from '@shared/browser';
import { SettingsView } from '../../../../src/renderer/src/components/settings/SettingsView';
import { api } from '../../../../src/renderer/src/lib/api';
import { connectStoreEvents } from '../../../../src/renderer/src/lib/bootstrap';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useBrowserStore } from '../../../../src/renderer/src/state/browserStore';
import { installDomShims } from '../session/fixtures';

const HARBOR_TOOLS = 'bprof-harbor-tools';
const CLIENT_PORTAL = 'bprof-client-portal';

beforeAll(async () => {
  installDomShims();
  await useAppStore.getState().load();
});
beforeEach(async () => {
  await useBrowserStore.getState().load();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const list = () => screen.getByRole('list', { name: 'Browser profiles' });
const row = (name: string) => within(list()).getAllByRole('listitem').find((li) => li.textContent?.includes(name))!;
const profileNamed = (name: string) => useBrowserStore.getState().profiles.find((p) => p.name === name)!;

describe('Settings › Browser › Agent browser', () => {
  it('lists the profiles with their status, show-window state and the Chrome version', async () => {
    render(<SettingsView />);
    const browser = screen.getByRole('region', { name: 'Browser' });
    expect(browser.textContent).toContain('Chrome profiles only agents use.');
    expect(within(browser).getByText('Google Chrome 152.0.7977.83')).toBeTruthy();

    const rows = within(screen.getByTestId('browser-profiles')).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringMatching(/Harbor tools\s*Open · 2 tabs/), expect.stringMatching(/Client portal\s*Not open/)]);
    expect(within(rows[0]!).getByRole('switch', { name: "Show Harbor tools's window" }).getAttribute('aria-checked')).toBe('true');
    expect(within(rows[1]!).getByRole('switch', { name: "Show Client portal's window" }).getAttribute('aria-checked')).toBe('false');
    expect(within(rows[0]!).getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(within(rows[1]!).queryByRole('button', { name: 'Close' })).toBeNull();

    const { applyStatus } = useBrowserStore.getState();
    await act(async () => applyStatus({ profileId: CLIENT_PORTAL, state: 'running', tabs: 2 }));
    expect(row('Client portal').textContent).toContain('Open · 2 tabs');
    await act(async () => applyStatus({ profileId: CLIENT_PORTAL, state: 'starting', tabs: 0 }));
    expect(row('Client portal').textContent).toContain('Opening…');
    expect(within(row('Client portal')).getByRole('button', { name: 'Close' })).toBeTruthy();
    await act(async () => applyStatus({ profileId: CLIENT_PORTAL, state: 'signing_in', tabs: 0 }));
    expect(row('Client portal').textContent).toContain('Open for signing in');
    expect((within(row('Client portal')).getByRole('button', { name: 'Sign in…' }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(row('Client portal')).getByRole('button', { name: 'Done' })).toBeTruthy();
    expect(within(row('Client portal')).queryByRole('button', { name: 'Close' })).toBeNull();
    await act(async () => applyStatus({ profileId: CLIENT_PORTAL, state: 'error', tabs: 0, error: 'Chrome quit unexpectedly.' }));
    expect(within(row('Client portal')).getByText('Chrome quit unexpectedly.').className).toContain('text-error');
    expect(within(row('Client portal')).queryByRole('button', { name: 'Done' })).toBeNull();
    expect(within(row('Harbor tools')).queryByRole('button', { name: 'Done' })).toBeNull();
  });

  it('adds a profile: Add profile is disabled while the name is empty; Enter creates it and clears the input', async () => {
    const create = vi.spyOn(api.browser, 'createProfile');
    render(<SettingsView />);
    const input = screen.getByRole('textbox', { name: 'New profile name' }) as HTMLInputElement;
    const add = screen.getByRole('button', { name: 'Add profile' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '   ' } });
    expect(add.disabled).toBe(true);

    fireEvent.change(input, { target: { value: 'Tempo desk' } });
    expect(add.disabled).toBe(false);
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(create).toHaveBeenCalledWith({ name: 'Tempo desk' });
    await waitFor(() => expect(row('Tempo desk')).toBeTruthy());
    expect(row('Tempo desk').textContent).toContain('Not open');
    expect(input.value).toBe('');

    await act(async () => {
      await useBrowserStore.getState().remove(profileNamed('Tempo desk').id);
    });
  });

  it('renames inline: Escape cancels, Enter saves the new name', async () => {
    const update = vi.spyOn(api.browser, 'updateProfile');
    render(<SettingsView />);
    fireEvent.click(within(row('Client portal')).getByRole('button', { name: 'Rename' }));
    let input = screen.getByRole('textbox', { name: 'Rename Client portal' }) as HTMLInputElement;
    expect(input.value).toBe('Client portal');
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'Client desk' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Rename Client portal' })).toBeNull();
    expect(row('Client portal')).toBeTruthy();
    expect(update).not.toHaveBeenCalled();

    fireEvent.click(within(row('Client portal')).getByRole('button', { name: 'Rename' }));
    input = screen.getByRole('textbox', { name: 'Rename Client portal' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '  Client   desk ' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(update).toHaveBeenCalledWith(CLIENT_PORTAL, { name: 'Client desk' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Rename Client portal' })).toBeNull());
    expect(within(list()).getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('Harbor tools'), expect.stringContaining('Client desk')]);

    await act(async () => {
      await useBrowserStore.getState().update(CLIENT_PORTAL, { name: 'Client portal' });
    });
  });

  it('the show-window switch saves showWindow', async () => {
    const harbor = profileNamed('Harbor tools');
    const update = vi.spyOn(api.browser, 'updateProfile').mockImplementation(async (id, patch) => ({ ...harbor, ...patch, id }) as BrowserProfile);
    render(<SettingsView />);
    await act(async () => {
      fireEvent.click(within(row('Harbor tools')).getByRole('switch', { name: "Show Harbor tools's window" }));
    });
    expect(update).toHaveBeenCalledWith(HARBOR_TOOLS, { showWindow: false });
    expect(within(row('Harbor tools')).getByRole('switch', { name: "Show Harbor tools's window" }).getAttribute('aria-checked')).toBe('false');
  });

  it('every Show window switch is described by the trade-off, in one sentence (DESIGN §6.14, TF 5.14)', async () => {
    render(<SettingsView />);
    const harbor = within(row('Harbor tools')).getByRole('switch', { name: "Show Harbor tools's window" });
    const hintId = harbor.getAttribute('aria-describedby');
    expect(hintId).toBeTruthy();
    const text = document.getElementById(hintId!)!.textContent!.replace(/\s+/g, ' ').trim();
    expect(text).toBe(
      'With Show window on, Chrome runs in a real window whose dialogs and new tabs can bring it to the front, and only its front tab shows '
      + "in MuxCode; with it off (the default), Chrome runs out of sight, never takes the focus, and the session's Browser tab (⌘7) or panel "
      + '(⌘⇧J) shows everything.',
    );
    expect(text.match(/[.!?](\s|$)/g)).toHaveLength(1);   // one sentence
    expect(within(row('Client portal')).getByRole('switch', { name: "Show Client portal's window" }).getAttribute('aria-describedby')).toBe(hintId);
  });

  it('a running Chrome whose Show window changed while a browser tool ran says it keeps its old mode until it next starts', async () => {
    render(<SettingsView />);
    const { applyStatus } = useBrowserStore.getState();
    // Client portal has Show window off, but its Chrome was started with a window.
    await act(async () => applyStatus({ profileId: CLIENT_PORTAL, state: 'running', tabs: 1, windowVisible: true }));
    expect(row('Client portal').textContent).toContain('Open · 1 tab · hidden from the next start');
    // Harbor tools has Show window on, but its Chrome was started headless.
    await act(async () => applyStatus({ profileId: HARBOR_TOOLS, state: 'running', tabs: 2 }));
    expect(row('Harbor tools').textContent).toContain('Open · 2 tabs · shows a window from the next start');
    // As it started: nothing more to say.
    await act(async () => applyStatus({ profileId: HARBOR_TOOLS, state: 'running', tabs: 2, windowVisible: false }));
    expect(row('Harbor tools').textContent).not.toContain('from the next start');
  });

  it('Sign in… opens the profile; Close stops the running one', async () => {
    const open = vi.spyOn(api.browser, 'openProfile').mockResolvedValue(undefined);
    const stop = vi.spyOn(api.browser, 'stopProfile').mockResolvedValue(undefined);
    render(<SettingsView />);
    await act(async () => {
      fireEvent.click(within(row('Client portal')).getByRole('button', { name: 'Sign in…' }));
    });
    expect(open).toHaveBeenCalledWith(CLIENT_PORTAL);
    await act(async () => {
      fireEvent.click(within(row('Harbor tools')).getByRole('button', { name: 'Close' }));
    });
    expect(stop).toHaveBeenCalledWith(HARBOR_TOOLS);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('while signing in, Sign in… opens the window again and Done ends signing in', async () => {
    const open = vi.spyOn(api.browser, 'openProfile');
    const stop = vi.spyOn(api.browser, 'stopProfile');
    const disconnect = connectStoreEvents();
    onTestFinished(disconnect);
    render(<SettingsView />);
    await act(async () => {
      fireEvent.click(within(row('Client portal')).getByRole('button', { name: 'Sign in…' }));
    });
    expect(open).toHaveBeenCalledWith(CLIENT_PORTAL);
    await waitFor(() => expect(row('Client portal').textContent).toContain('Open for signing in'));

    // The user closed the window (that Chrome keeps running on macOS): Sign in… brings one back and the profile stays signing in.
    const signIn = within(row('Client portal')).getByRole('button', { name: 'Sign in…' }) as HTMLButtonElement;
    expect(signIn.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(signIn);
    });
    expect(open).toHaveBeenCalledTimes(2);
    expect(stop).not.toHaveBeenCalled();
    expect(row('Client portal').textContent).toContain('Open for signing in');

    await act(async () => {
      fireEvent.click(within(row('Client portal')).getByRole('button', { name: 'Done' }));
    });
    expect(stop).toHaveBeenCalledWith(CLIENT_PORTAL);
    await waitFor(() => expect(row('Client portal').textContent).toContain('Not open'));
    expect(within(row('Client portal')).queryByRole('button', { name: 'Done' })).toBeNull();
  });

  it('Delete asks first, then removes the profile and its row', async () => {
    await act(async () => {
      await useBrowserStore.getState().create({ name: 'Tempo scratch' });
    });
    const id = profileNamed('Tempo scratch').id;
    const remove = vi.spyOn(api.browser, 'removeProfile');
    render(<SettingsView />);

    fireEvent.click(within(row('Tempo scratch')).getByRole('button', { name: 'Delete' }));
    let dialog = await screen.findByRole('dialog', { name: 'Delete “Tempo scratch”?' });
    expect(dialog.textContent).toContain('Its Chrome folder and every sign-in in it are deleted. Sessions that use it lose the agent browser.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(remove).not.toHaveBeenCalled();

    fireEvent.click(within(row('Tempo scratch')).getByRole('button', { name: 'Delete' }));
    dialog = await screen.findByRole('dialog', { name: 'Delete “Tempo scratch”?' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete profile' }));
    });
    expect(remove).toHaveBeenCalledWith(id);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(list()).getAllByRole('listitem').map((li) => li.textContent)).not.toContainEqual(expect.stringContaining('Tempo scratch'));
  });

  it('Agent browser for new sessions saves defaultBrowserProfileId; None clears it', async () => {
    const settings = useAppStore.getState().settings as AppSettings;
    const update = vi.spyOn(api.app, 'updateSettings').mockImplementation(async (patch) => ({ ...settings, ...patch }));
    render(<SettingsView />);
    const pick = async (name: string) => {
      const trigger = screen.getByRole('combobox', { name: 'Agent browser for new sessions' });
      await act(async () => {
        fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
        fireEvent.click(trigger);
      });
      const option = await screen.findByRole('option', { name });
      await act(async () => {
        fireEvent.click(option);
      });
    };
    expect(screen.getByRole('combobox', { name: 'Agent browser for new sessions' }).textContent).toContain('None');

    await pick('Harbor tools');
    expect(update).toHaveBeenCalledWith({ defaultBrowserProfileId: HARBOR_TOOLS });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Agent browser for new sessions' }).textContent).toContain('Harbor tools'));

    await pick('None');
    expect(update).toHaveBeenLastCalledWith({ defaultBrowserProfileId: undefined });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Agent browser for new sessions' }).textContent).toContain('None'));
  });

  it('a default that names a missing profile shows None; no profiles says so', async () => {
    const settings = useAppStore.getState().settings as AppSettings;
    useAppStore.setState({ settings: { ...settings, defaultBrowserProfileId: 'bprof-removed-long-ago' } });
    try {
      render(<SettingsView />);
      expect(screen.getByRole('combobox', { name: 'Agent browser for new sessions' }).textContent).toContain('None');
      cleanup();

      vi.spyOn(api.browser, 'profiles').mockResolvedValue([]);
      vi.spyOn(api.browser, 'statuses').mockResolvedValue([]);
      await act(async () => {
        await useBrowserStore.getState().load();
      });
      render(<SettingsView />);
      expect(screen.getByText('No profiles yet.')).toBeTruthy();
      expect(screen.queryByRole('list', { name: 'Browser profiles' })).toBeNull();
    } finally {
      useAppStore.setState({ settings });
    }
  });

  it('Google Chrome missing: a banner with Get Chrome and Check again; too old names the version', async () => {
    const chrome = vi.spyOn(api.browser, 'chrome').mockResolvedValue({ found: false });
    await act(async () => {
      await useBrowserStore.getState().load();
    });
    render(<SettingsView />);
    const banner = screen.getByRole('alert');
    expect(banner.textContent).toContain("Google Chrome isn't installed");
    expect((within(row('Client portal')).getByRole('button', { name: 'Sign in…' }) as HTMLButtonElement).disabled).toBe(true);

    const openExternal = vi.spyOn(api.app, 'openExternal').mockResolvedValue(undefined);
    await act(async () => {
      fireEvent.click(within(banner).getByRole('button', { name: 'Get Chrome' }));
    });
    expect(openExternal).toHaveBeenCalledWith('https://www.google.com/chrome/');

    chrome.mockResolvedValue({ found: true, version: '120.0.6099.71', tooOld: true });
    await act(async () => {
      fireEvent.click(within(banner).getByRole('button', { name: 'Check again' }));
    });
    expect(chrome).toHaveBeenCalledTimes(2);
    const old = await screen.findByRole('alert');
    expect(old.textContent).toContain('Google Chrome 120.0.6099.71 is too old for the agent browser');
    expect(within(old).queryByRole('button', { name: 'Get Chrome' })).toBeNull();

    chrome.mockResolvedValue({ found: true, version: '152.0.7977.83' });
    await act(async () => {
      fireEvent.click(within(old).getByRole('button', { name: 'Check again' }));
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Google Chrome 152.0.7977.83')).toBeTruthy();
  });
});

describe('browserStore replies', () => {
  it('a late reply to an earlier Show window change does not undo a newer one', async () => {
    const harbor = profileNamed('Harbor tools');
    expect(harbor.showWindow).toBe(true);
    const replies: ((profile: BrowserProfile) => void)[] = [];
    vi.spyOn(api.browser, 'updateProfile').mockImplementation(() => new Promise((resolve) => replies.push(resolve)));
    render(<SettingsView />);
    const toggle = () => within(row('Harbor tools')).getByRole('switch', { name: "Show Harbor tools's window" });
    const event = (showWindow: boolean) => useBrowserStore.getState().applyProfiles(
      useBrowserStore.getState().profiles.map((p) => (p.id === HARBOR_TOOLS ? { ...p, showWindow } : p)),
    );

    fireEvent.click(toggle());
    await act(async () => event(false));   // main saved it and said so; the reply waits for its Chrome to close
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle());
    await act(async () => event(true));
    expect(replies).toHaveLength(2);
    await act(async () => replies[1]!({ ...harbor, showWindow: true }));    // nothing left to close: this reply comes first
    await act(async () => replies[0]!({ ...harbor, showWindow: false }));
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(profileNamed('Harbor tools').showWindow).toBe(true);
  });

  it("a create reply doesn't bring back a profile an event already removed", async () => {
    const listed = useBrowserStore.getState().profiles;
    const created: BrowserProfile = { id: 'bprof-tempo-desk', name: 'Tempo desk', color: '#6A9BCC', createdAt: 1_790_000_000_000, showWindow: true };
    let reply!: (profile: BrowserProfile) => void;
    vi.spyOn(api.browser, 'createProfile').mockImplementation(() => new Promise((resolve) => (reply = resolve)));
    const creating = useBrowserStore.getState().create({ name: 'Tempo desk' });
    useBrowserStore.getState().applyProfiles([...listed, created]);   // its event
    useBrowserStore.getState().applyProfiles([...listed]);            // deleted at once, from another window
    reply(created);
    expect(await creating).toStrictEqual(created);
    expect(useBrowserStore.getState().profiles.map((p) => p.name)).toEqual(['Harbor tools', 'Client portal']);
  });

  it('the mock keeps a profile signing in until it is stopped', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const settle = async <T,>(call: Promise<T>): Promise<T> => {
      await vi.advanceTimersByTimeAsync(2_000);
      return call;
    };
    const state = async () => (await settle(api.browser.statuses())).find((x) => x.profileId === CLIENT_PORTAL)?.state;
    await settle(api.browser.openProfile(CLIENT_PORTAL));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await state()).toBe('signing_in');
    await settle(api.browser.openProfile(CLIENT_PORTAL));
    expect(await state()).toBe('signing_in');
    await settle(api.browser.stopProfile(CLIENT_PORTAL));
    expect(await state()).toBe('stopped');
  });
});
