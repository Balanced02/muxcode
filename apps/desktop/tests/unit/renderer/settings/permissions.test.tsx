// @vitest-environment jsdom
// Settings › Permissions (PERMISSION_SPEC §D7): the default-mode row (default|acceptEdits|plan|auto only), the "Allow bypass
// permissions mode" toggle with its danger banner, and the one-line explanation of every mode.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@shared/models';
import { SettingsView } from '../../../../src/renderer/src/components/settings/SettingsView';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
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
  useAppStore.setState({ status: 'ready', appInfo: undefined });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderSettings(overrides: Partial<AppSettings> = {}): void {
  useAppStore.setState({ status: 'ready', settings: { ...BASE, ...overrides } as AppSettings, theme: 'dark' });
  render(<SettingsView />);
}

describe('Settings › Permissions', () => {
  it('shows the bypass toggle off with no danger banner, the default-mode row, and every mode explained', () => {
    renderSettings({ allowBypassPermissions: false });
    const toggle = screen.getByRole('switch', { name: 'Allow bypass permissions mode' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByText('Bypass runs without asking')).toBeNull();
    expect(screen.getByLabelText('Default permission mode')).toBeTruthy();
    // the "What each mode does" list explains all six modes (the default label also appears on the select trigger, hence getAllByText)
    const perms = screen.getByRole('region', { name: 'Permissions' });
    // Labels come from MODE_META so Settings names each mode the same as the composer chip / menu / badges / palette.
    for (const label of ['Ask', 'Accept edits', 'Plan', 'Auto', 'Bypass', "Don't ask"]) {
      expect(within(perms).getAllByText(label).length).toBeGreaterThanOrEqual(1);
    }
  });

  it('turning the toggle on calls updateSettings and reveals the danger banner', async () => {
    const update = vi.spyOn(api.app, 'updateSettings').mockResolvedValue({ ...BASE, allowBypassPermissions: true } as AppSettings);
    renderSettings({ allowBypassPermissions: false });
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: 'Allow bypass permissions mode' }));
    });
    expect(update).toHaveBeenCalledWith({ allowBypassPermissions: true });
    // the optimistic settings update flips the store, so the banner appears
    expect(await screen.findByText('Bypass runs without asking')).toBeTruthy();
  });

  it('turning the toggle off also clears the one-time confirmation', async () => {
    const update = vi.spyOn(api.app, 'updateSettings').mockResolvedValue({ ...BASE, allowBypassPermissions: false } as AppSettings);
    renderSettings({ allowBypassPermissions: true, bypassConfirmed: true });
    expect(screen.getByText('Bypass runs without asking')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: 'Allow bypass permissions mode' }));
    });
    expect(update).toHaveBeenCalledWith({ allowBypassPermissions: false, bypassConfirmed: false });
  });
});
