// @vitest-environment jsdom
// Settings › Appearance › Agents view (DESIGN §6.1 "Agents view styles"): the persisted default a session's Agents tab opens with.
// Graph when unset; picking a view saves `agentsView`; Office is offered only when it is built and this Mac can run it, and
// otherwise stays focusable but disabled with the reason as its tooltip and accessible text. The header toggle is the per-window
// choice and never writes here (agentsTabViews.test.tsx). Below it, Mouse wheel: Zooms when unset, and picking saves `graphMouseWheel`
// (what a plain notch does on the graph, agentsGraph.test.tsx). Last, the switch that lets web monitors show MuxCode's own picture of
// a fetched page: on when unset.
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

  it('Mouse wheel reads Zooms when unset, and picking Scrolls or Zooms saves graphMouseWheel', async () => {
    renderSettings();
    const wheel = screen.getByRole('radiogroup', { name: 'Mouse wheel' });
    expect(within(wheel).getByRole('radio', { name: 'Zooms' }).getAttribute('aria-checked')).toBe('true');
    expect(within(wheel).getByRole('radio', { name: 'Scrolls' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(within(wheel).getByRole('radio', { name: 'Scrolls' }));
    await waitFor(() => expect(api.app.updateSettings).toHaveBeenCalledWith({ graphMouseWheel: 'scroll' }));
    await waitFor(() => expect(within(wheel).getByRole('radio', { name: 'Scrolls' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(within(wheel).getByRole('radio', { name: 'Zooms' }));
    await waitFor(() => expect(api.app.updateSettings).toHaveBeenCalledWith({ graphMouseWheel: 'zoom' }));
    // The row says what it is for, and that a trackpad and ⌘ + scroll keep their meaning.
    expect(screen.getByText('Mouse wheel', { selector: 'div' })).toBeTruthy();
    expect(screen.getByText(/On the Agents graph\. Zooms: a mouse wheel zooms about the pointer, and a trackpad still scrolls\./)).toBeTruthy();
  });

  it('Mouse wheel shows a stored Scrolls', () => {
    renderSettings({ graphMouseWheel: 'scroll' });
    const wheel = screen.getByRole('radiogroup', { name: 'Mouse wheel' });
    expect(within(wheel).getByRole('radio', { name: 'Scrolls' }).getAttribute('aria-checked')).toBe('true');
  });

  it('Show fetched pages on agent monitors: on when unset, and switching saves agentPageSnapshots (ARCHITECTURE §5.8f)', async () => {
    renderSettings();
    const toggle = screen.getByRole('switch', { name: 'Show fetched pages on agent monitors' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    // It says honestly what turning it on means.
    expect(screen.getByText('MuxCode loads the page itself, without scripts or cookies, public sites only.')).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() => expect(api.app.updateSettings).toHaveBeenCalledWith({ agentPageSnapshots: false }));
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    fireEvent.click(toggle);
    await waitFor(() => expect(api.app.updateSettings).toHaveBeenCalledWith({ agentPageSnapshots: true }));
  });

  it('Show fetched pages shows a stored off', () => {
    renderSettings({ agentPageSnapshots: false });
    expect(screen.getByRole('switch', { name: 'Show fetched pages on agent monitors' }).getAttribute('aria-checked')).toBe('false');
  });
});
