// @vitest-environment jsdom
// Settings › Appearance › Agents view (DESIGN §6.1 "Agents view styles"): the persisted default a session's Agents tab opens with.
// Graph when unset; picking a view saves `agentsView`; Office is offered only when it is built and this Mac can run it, and
// otherwise stays focusable but disabled with the reason as its tooltip and accessible text. The header toggle is the per-window
// choice and never writes here (agentsTabViews.test.tsx).
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@shared/models';
import { SettingsView } from '../../../../src/renderer/src/components/settings/SettingsView';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { installDomShims } from '../session/fixtures';

const h = vi.hoisted(() => ({ office: { ok: true } as { ok: true } | { ok: false; reason: string } }));
vi.mock('../../../../src/renderer/src/components/session/agents/office/officeAvailability', () => ({
  officeAvailability: () => h.office,
}));

// A full AppSettings literal (renderer tests must not import from src/main). Placeholder paths only.
const BASE: AppSettings = {
  onboardingComplete: true, claudeBinary: 'bundled', idlePollMinutes: 10, warnThresholdPct: 85, confirmCrossOrgSwitch: true,
  theme: 'dark', newAccountDirPrefix: '/Users/alex/.claude-', defaultPermissionMode: 'default', allowBypassPermissions: false,
  bypassConfirmed: false, worktreesRoot: '/Users/alex/.muxcode/worktrees', reposRoots: ['/Users/alex/Projects'], rightPanelOpen: true,
  offerShellAliases: true, defaultEffort: null,
};

beforeAll(installDomShims);
beforeEach(() => {
  h.office = { ok: true };
  vi.spyOn(api.app, 'updateSettings').mockImplementation(async (patch) => ({ ...BASE, ...patch }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderSettings(patch: Partial<AppSettings> = {}): HTMLElement {
  useAppStore.setState({ status: 'ready', settings: { ...BASE, ...patch }, theme: 'dark', notices: [] });
  render(<SettingsView />);
  return screen.getByRole('radiogroup', { name: 'Agents view' });
}

describe('Settings › Agents view', () => {
  it('reads Graph when unset, and picking a view saves it as the default', async () => {
    const group = renderSettings();
    expect(within(group).getByRole('radio', { name: 'Graph' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(group).getByRole('radio', { name: 'List' }));
    await waitFor(() => expect(api.app.updateSettings).toHaveBeenCalledWith({ agentsView: 'list' }));
    fireEvent.click(within(group).getByRole('radio', { name: 'Office' }));
    await waitFor(() => expect(api.app.updateSettings).toHaveBeenCalledWith({ agentsView: 'office' }));
  });

  it('Office it cannot run is disabled with the reason, and picking it saves nothing', () => {
    h.office = { ok: false, reason: "Office needs WebGL 2 with hardware graphics, which isn't available here." };
    const group = renderSettings({ agentsView: 'list' });
    const office = within(group).getByRole('radio', { name: /^Office, unavailable: Office needs WebGL 2/ });
    expect(office.getAttribute('aria-disabled')).toBe('true');
    // Still reachable by keyboard, so the reason is too.
    expect(office.hasAttribute('disabled')).toBe(false);
    fireEvent.click(office);
    expect(api.app.updateSettings).not.toHaveBeenCalled();
    expect(within(group).getByRole('radio', { name: 'List' }).getAttribute('aria-checked')).toBe('true');
  });
});
