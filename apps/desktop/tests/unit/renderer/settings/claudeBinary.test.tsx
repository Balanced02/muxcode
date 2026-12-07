// @vitest-environment jsdom
// Settings › Claude Code (DESIGN §6.25, ARCHITECTURE §5.3): Bundled | System | Custom and what main resolved. A build that carries no
// claude (a release build, BinaryInfo.bundled false) offers no Bundled and shows the stored default as System; with no install at all
// In use says None and the banner says to install Claude Code. Placeholder paths only; the store's AppInfo stands in for main's resolve.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppInfo, AppSettings, BinaryInfo } from '@shared/models';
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
const BUNDLED = '/Applications/MuxCode.app/Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude';
const LOCAL = '/Users/alex/.local/bin/claude';
const IN_BUILD: BinaryInfo = { path: BUNDLED, version: '2.1.322', source: 'bundled', systemPath: LOCAL, systemVersion: '2.1.322', bundled: true };
const RELEASE: BinaryInfo = { path: LOCAL, version: '2.1.330', source: 'system', systemPath: LOCAL, systemVersion: '2.1.330', bundled: false };
const NOT_INSTALLED = "Claude Code isn't installed: MuxCode looked in ~/.local/bin, /opt/homebrew/bin and /usr/local/bin.";

beforeAll(installDomShims);
beforeEach(() => {
  useAppStore.setState({ status: 'ready', appInfo: undefined });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function info(binary: BinaryInfo, settings: AppSettings): AppInfo {
  return { name: 'MuxCode', version: '0.1.0', platform: 'darwin', home: '/Users/alex', userDataDir: '/Users/alex/Library/Application Support/MuxCode', binary, settings };
}

function renderSettings(binary: BinaryInfo, overrides: Partial<AppSettings> = {}): void {
  const settings = { ...BASE, ...overrides } as AppSettings;
  useAppStore.setState({ status: 'ready', settings, appInfo: info(binary, settings), theme: 'dark' });
  render(<SettingsView />);
}

const section = () => screen.getByRole('region', { name: 'Claude Code' });
const grid = () => within(section()).getByTestId('claude-binary-info');
const radio = (name: string) => within(section()).queryByRole('radio', { name });

describe('Settings › Claude Code', () => {
  it('a build that bundles claude offers Bundled | System | Custom, Bundled chosen, and no banner', () => {
    renderSettings(IN_BUILD);
    expect(radio('Bundled')?.getAttribute('aria-checked')).toBe('true');
    expect(radio('System')).toBeTruthy();
    expect(radio('Custom')).toBeTruthy();
    expect(grid().textContent).toContain('2.1.322');
    expect(section().textContent).not.toContain("doesn't include one");
    expect(within(section()).queryByText('Check the Claude Code binary')).toBeNull();
  });

  it('a build with none (a release build): no Bundled, the default reads as System, and nothing to warn about', () => {
    renderSettings(RELEASE);
    expect(radio('Bundled')).toBeNull();
    expect(radio('System')?.getAttribute('aria-checked')).toBe('true');
    expect(section().textContent).toContain("This build of MuxCode doesn't include one.");
    expect(grid().textContent).toBe('In use~/.local/bin/claude2.1.330System~/.local/bin/claude2.1.330');
    expect(within(section()).queryByRole('alert')).toBeNull();
    expect(section().textContent).not.toMatch(/bundled/i);
  });

  it('none to run: In use says None, and the banner says to install Claude Code', () => {
    const warning = `${NOT_INSTALLED} Install it (https://code.claude.com/docs/en/setup), or choose Custom under Settings › Claude Code › Binary and enter its path.`;
    renderSettings({ path: '', version: null, source: 'system', bundled: false, warning });
    expect(grid().textContent).toBe('In useNoneSystemNot found');
    expect(within(section()).getByText('Install Claude Code')).toBeTruthy();
    expect(section().textContent).toContain(warning);
    expect(radio('Bundled')).toBeNull();
  });

  it("System chosen with no install shows main's warning once, never a hint about a bundled binary that isn't there", () => {
    const warning = 'No system claude install found (~/.local/bin, /opt/homebrew/bin, /usr/local/bin); using the bundled binary.';
    renderSettings({ path: BUNDLED, version: '2.1.322', source: 'bundled', bundled: true, warning }, { claudeBinary: 'system' });
    expect(within(section()).getByText('Check the Claude Code binary')).toBeTruthy();
    expect(section().textContent?.split('No system claude').length).toBe(2);   // exactly once
    expect(section().textContent).not.toContain('on your PATH');
  });

  it('in a build with none, Custom still switches and brings its path field', async () => {
    const update = vi.spyOn(api.app, 'updateSettings').mockImplementation(async (patch) => ({ ...BASE, ...patch }) as AppSettings);
    vi.spyOn(api.app, 'getInfo').mockResolvedValue(info(RELEASE, { ...BASE, claudeBinary: 'custom' }));
    renderSettings(RELEASE);
    await act(async () => {
      fireEvent.click(radio('Custom')!);
    });
    expect(update).toHaveBeenCalledWith({ claudeBinary: 'custom' });
    expect(within(section()).getByRole('textbox', { name: 'Custom claude path' })).toBeTruthy();
  });
});
