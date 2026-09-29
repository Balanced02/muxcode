// @vitest-environment jsdom
// Settings › Notifications (DESIGN §6.16): the defaults as they ship, each switch and the badge saving the whole `notifications`
// object, the two sound pickers choosing and silencing a sound (and previewing it as it is picked), and "Send a test notification"
// going down the real path. The renderer never notifies, so every assertion here is about settings and that one channel.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, NotificationSettings, SessionSummary } from '@shared/models';
import { NOTIFICATION_DEFAULTS, SYSTEM_SOUNDS } from '@shared/notifications';
import { SettingsView } from '../../../../src/renderer/src/components/settings/SettingsView';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { applyEventToStores } from '../../../../src/renderer/src/lib/bootstrap';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useRoutinesStore } from '../../../../src/renderer/src/state/routinesStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { installDomShims } from '../session/fixtures';

// A full AppSettings literal (renderer tests must not import from src/main). Placeholder paths only.
const BASE: AppSettings = {
  onboardingComplete: true, claudeBinary: 'bundled', idlePollMinutes: 10, warnThresholdPct: 85, confirmCrossOrgSwitch: true,
  theme: 'dark', newAccountDirPrefix: '/Users/alex/.claude-', defaultPermissionMode: 'default', allowBypassPermissions: false,
  bypassConfirmed: false, worktreesRoot: '/Users/alex/.muxcode/worktrees', reposRoots: ['/Users/alex/Projects'], rightPanelOpen: true,
  offerShellAliases: true, defaultEffort: null,
};

beforeAll(installDomShims);
beforeEach(() => {
  useAppStore.setState({ status: 'ready', appInfo: undefined, notices: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Renders Settings with `notifications` as given (omit it for a settings.json written before this section existed). */
function renderSettings(notifications?: NotificationSettings): void {
  const settings: AppSettings = notifications ? { ...BASE, notifications } : { ...BASE };
  useAppStore.setState({ status: 'ready', settings, theme: 'dark' });
  render(<SettingsView />);
}

const section = () => screen.getByTestId('notifications-section');
const toggle = (testId: string) => within(screen.getByTestId(testId)).getByRole('switch');
const picker = (name: string) => screen.getByRole('combobox', { name });
const spyUpdate = () => vi.spyOn(api.app, 'updateSettings').mockImplementation(async (patch) => ({ ...BASE, ...patch }));
const spyTest = () => vi.spyOn(api.app, 'testNotification').mockResolvedValue(undefined);

/** Radix Select in jsdom: pointerDown then click opens it, and the option is clicked in the portal. */
async function pick(name: string, option: string): Promise<void> {
  const trigger = picker(name);
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
  });
  const item = await screen.findByRole('option', { name: option });
  await act(async () => {
    fireEvent.click(item);
  });
}

describe('Settings › Notifications', () => {
  it('ships with all three events, both sounds and the badge on, and says where each one applies', () => {
    renderSettings();
    expect(toggle('notify-approvals').getAttribute('aria-checked')).toBe('true');
    expect(toggle('notify-turns').getAttribute('aria-checked')).toBe('true');
    expect(toggle('notify-limits').getAttribute('aria-checked')).toBe('true');
    expect(toggle('notify-badge').getAttribute('aria-checked')).toBe('true');
    expect(picker('Needs you sound').textContent).toContain(NOTIFICATION_DEFAULTS.needsYouSound);
    expect(picker('Finished sound').textContent).toContain(NOTIFICATION_DEFAULTS.doneSound);

    // The one exception the owner should not have to discover, and the two silences that otherwise read as a bug.
    expect(screen.getByTestId('notify-approvals').textContent).toContain('also notifies while MuxCode is open');
    expect(section().textContent).toContain('MuxCode stays quiet about a session while you are in the window that holds it');
    expect(section().textContent).toContain('Background tasks never notify');
  });

  it('a switch saves the whole notifications object, not just the field that changed', async () => {
    const update = spyUpdate();
    renderSettings();
    await act(async () => {
      fireEvent.click(toggle('notify-turns'));
    });
    // app.updateSettings merges one level deep, so a patch replaces the object: every field has to be in it.
    expect(update).toHaveBeenCalledWith({ notifications: { ...NOTIFICATION_DEFAULTS, turns: false } });
    await waitFor(() => expect(toggle('notify-turns').getAttribute('aria-checked')).toBe('false'));

    await act(async () => {
      fireEvent.click(toggle('notify-badge'));
    });
    expect(update).toHaveBeenLastCalledWith({ notifications: { ...NOTIFICATION_DEFAULTS, turns: false, badge: false } });
  });

  it('renders what is stored: an off switch, a silenced sound, and a sound name it does not know', () => {
    renderSettings({ approvals: false, turns: true, limits: true, badge: false, needsYouSound: 'Klaxon', doneSound: null });
    expect(toggle('notify-approvals').getAttribute('aria-checked')).toBe('false');
    expect(toggle('notify-badge').getAttribute('aria-checked')).toBe('false');
    // A name no macOS has falls back to the default rather than to silence: a mute "needs you" is the failure nobody notices.
    expect(picker('Needs you sound').textContent).toContain('Glass');
    expect(picker('Finished sound').textContent).toContain('Silent');
    expect((within(screen.getByTestId('notify-sound-done')).getByRole('button', { name: 'Play the Finished sound' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the pickers offer every macOS system sound plus Silent, and picking one saves it and plays it', async () => {
    const update = spyUpdate();
    const test = spyTest();
    renderSettings();
    await act(async () => {
      fireEvent.pointerDown(picker('Needs you sound'), { button: 0, ctrlKey: false });
      fireEvent.click(picker('Needs you sound'));
    });
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options).toEqual(['Silent', ...SYSTEM_SOUNDS]);
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Ping' }));
    });

    expect(update).toHaveBeenCalledWith({ notifications: { ...NOTIFICATION_DEFAULTS, needsYouSound: 'Ping' } });
    // Choosing by name alone is guesswork, so a pick is also a preview — the same channel, playing that sound alone.
    expect(test).toHaveBeenCalledWith({ sound: 'Ping' });
    await waitFor(() => expect(picker('Needs you sound').textContent).toContain('Ping'));
  });

  it('Silent clears the sound and plays nothing', async () => {
    const update = spyUpdate();
    const test = spyTest();
    renderSettings();
    await pick('Finished sound', 'Silent');
    expect(update).toHaveBeenCalledWith({ notifications: { ...NOTIFICATION_DEFAULTS, doneSound: null } });
    expect(test).not.toHaveBeenCalled();
    await waitFor(() => expect(picker('Finished sound').textContent).toContain('Silent'));
  });

  it('the play button plays the chosen sound on its own', async () => {
    const test = spyTest();
    renderSettings({ ...NOTIFICATION_DEFAULTS, doneSound: 'Submarine' });
    await act(async () => {
      fireEvent.click(within(screen.getByTestId('notify-sound-done')).getByRole('button', { name: 'Play the Finished sound' }));
    });
    expect(test).toHaveBeenCalledWith({ sound: 'Submarine' });
  });

  it('Send a test notification goes down the real path, and says so when it cannot', async () => {
    const test = spyTest();
    renderSettings();
    await act(async () => {
      fireEvent.click(screen.getByTestId('notify-test'));
    });
    expect(test).toHaveBeenCalledWith();

    test.mockRejectedValueOnce(new Error('Notifications are turned off for MuxCode in System Settings'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('notify-test'));
    });
    await waitFor(() => expect(useAppStore.getState().notices.at(-1)?.message).toBe("Couldn't send the test notification"));
  });
});

describe('a clicked notification', () => {
  it('opens the session it was about, which is the whole point of clicking it', () => {
    // Main focuses the window and sends `session.open` (ARCHITECTURE §5.8b); the renderer's half is putting that session on screen.
    // Routing goes through the hash, and the store's route follows the hashchange the shell listens for — which is not mounted here,
    // so what this pins is the navigation itself.
    window.location.hash = '#/';
    act(() => {
      applyEventToStores({ type: 'session.open', conversationId: 'conv-berth-desk' });
    });
    expect(window.location.hash).toContain('conv-berth-desk');
  });

  it('closes a picker that would cover the session: the palette, the account switcher, New session', () => {
    window.location.hash = '#/';
    act(() => {
      useUiStore.getState().setPaletteOpen(true);
    });
    act(() => {
      applyEventToStores({ type: 'session.open', conversationId: 'conv-berth-desk' });
    });
    expect(useUiStore.getState().paletteOpen).toBe(false);
    for (const open of [() => useUiStore.getState().openSwitcher({}), () => useUiStore.getState().openNewSession({})]) {
      act(open);
      act(() => {
        applyEventToStores({ type: 'session.open', conversationId: 'conv-berth-desk' });
      });
      expect(useUiStore.getState().switcher).toBeNull();
      expect(useUiStore.getState().newSession).toBeNull();
    }
  });

  it('window.navigate shows the route main sent this window, and nothing it does not know (§5.10 session windows)', () => {
    window.location.hash = '#/';
    act(() => {
      useUiStore.getState().setPaletteOpen(true);
    });
    act(() => {
      applyEventToStores({ type: 'window.navigate', hash: '#/s/conv-berth-desk/handoff/acct-work' });
    });
    expect(window.location.hash).toMatch(/^#\/s\/conv-berth-desk\/handoff\/acct-work/);
    expect(useUiStore.getState().paletteOpen).toBe(false);
    act(() => {
      applyEventToStores({ type: 'window.navigate', hash: '#/settings/computer-control' });
    });
    expect(window.location.hash).toMatch(/^#\/settings\/computer-control/);
    // A route the router does not know, and onboarding, are not followed.
    for (const hash of ['#/nowhere/at/all', '#/onboarding']) {
      act(() => {
        applyEventToStores({ type: 'window.navigate', hash });
      });
      expect(window.location.hash).toMatch(/^#\/settings\/computer-control/);
    }
  });

  it("opens Routines › Runs showing that routine's runs for one that never started (a filter left from earlier must not hide it)", () => {
    window.location.hash = '#/';
    useRoutinesStore.getState().setRunsFilter('routine-other');
    act(() => {
      applyEventToStores({ type: 'routines.open', routineId: 'routine-pr' });
    });
    expect(window.location.hash).toMatch(/^#\/routines\/runs/);
    expect(useRoutinesStore.getState().runsFilter).toBe('routine-pr');
    act(() => {
      applyEventToStores({ type: 'routines.open' });
    });
    expect(useRoutinesStore.getState().runsFilter).toBeUndefined();
  });

  it('says so, instead of opening it, when the session was archived or deleted since (once the session list has loaded)', () => {
    window.location.hash = '#/';
    const live = { conversation: { id: 'conv-berth-desk' } } as SessionSummary;
    useProjectsStore.setState((st) => ({ summaries: [live], status: { ...st.status, summaries: 'ready' } }));
    act(() => {
      applyEventToStores({ type: 'session.open', conversationId: 'conv-archived' });
    });
    expect(window.location.hash).toBe('#/');
    expect(useAppStore.getState().notices.at(-1)).toMatchObject({ level: 'info', message: 'That session is no longer open in MuxCode' });
    act(() => {
      applyEventToStores({ type: 'session.open', conversationId: 'conv-berth-desk' });
    });
    expect(window.location.hash).toContain('conv-berth-desk');

    // A click that launched the app lands before the list has loaded: it opens the session and lets the view say what it finds.
    useProjectsStore.setState((st) => ({ summaries: [], status: { ...st.status, summaries: 'loading' } }));
    window.location.hash = '#/';
    act(() => {
      applyEventToStores({ type: 'session.open', conversationId: 'conv-new' });
    });
    expect(window.location.hash).toContain('conv-new');
  });
});
