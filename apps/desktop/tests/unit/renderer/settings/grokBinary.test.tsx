// @vitest-environment jsdom
// Settings › Grok Build (DESIGN §6.22, ARCHITECTURE §5.3b): the grok in use beside the Claude binary — its path and version, the PATH's,
// the MUXCODE_GROK_BIN override — the resolve's warning (the warn-and-run notice for a version other than 1.0.62, or why there is none),
// and System / Custom with the custom path saved on blur. Placeholder paths only; the store's AppInfo stands in for main's resolve.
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
const NATIVE = '/Users/alex/.npm-global/lib/node_modules/@xai-official/grok/bin/grok-native';
const TESTED: BinaryInfo = { path: NATIVE, version: '1.0.62', source: 'system', systemPath: NATIVE, systemVersion: '1.0.62' };

beforeAll(installDomShims);
beforeEach(() => {
  useAppStore.setState({ status: 'ready', appInfo: undefined });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function info(grokBinary: BinaryInfo | undefined, settings: AppSettings): AppInfo {
  return {
    name: 'MuxCode', version: '0.1.0', platform: 'darwin', home: '/Users/alex', userDataDir: '/Users/alex/Library/Application Support/MuxCode',
    binary: { path: '/Applications/MuxCode.app/claude', version: '2.1.292', source: 'bundled' }, settings,
    ...(grokBinary ? { grokBinary } : {}),
  };
}

function renderSettings(grokBinary: BinaryInfo | undefined, overrides: Partial<AppSettings> = {}): void {
  const settings = { ...BASE, ...overrides } as AppSettings;
  useAppStore.setState({ status: 'ready', settings, appInfo: info(grokBinary, settings), theme: 'dark' });
  render(<SettingsView />);
}

const section = () => screen.getByRole('region', { name: 'Grok Build' });
const grid = () => within(section()).getByTestId('grok-binary-info');

describe('Settings › Grok Build', () => {
  it('sits right after Claude Code and shows the grok in use, its version and the PATH one; a tested version has no banner', () => {
    renderSettings(TESTED);
    const titles = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(titles.slice(0, 2)).toEqual(['Claude Code', 'Grok Build']);
    expect(grid().textContent).toContain('~/.npm-global/lib/node_modules/@xai-official/grok/bin/grok-native');
    expect(within(grid()).getAllByText('1.0.62')).toHaveLength(2);
    expect(within(section()).getByRole('radio', { name: 'System' }).getAttribute('aria-checked')).toBe('true');
    expect(within(section()).queryByRole('radio', { name: 'Bundled' })).toBeNull();   // no grok ships with MuxCode
    expect(within(section()).queryByText('Check the grok binary')).toBeNull();
    expect(within(section()).queryByText('MUXCODE_GROK_BIN override')).toBeNull();
  });

  it('another version runs with the warn-and-run notice main wrote', () => {
    const warning = 'MuxCode was tested with Grok 1.0.62; this grok is 1.0.70. Sessions still run, but what it sends may differ.';
    renderSettings({ ...TESTED, version: '1.0.70', systemVersion: '1.0.70', warning });
    expect(within(grid()).getAllByText('1.0.70')).toHaveLength(2);
    expect(within(section()).getByText('Check the grok binary')).toBeTruthy();
    expect(section().textContent).toContain(warning);
  });

  it('none found: In use says None, System Not found, and the warning says what to install', () => {
    const warning = 'No grok-native was found on the login-shell PATH. Install it with `npm i -g @xai-official/grok`.';
    renderSettings({ path: '', version: null, source: 'system', warning });
    expect(grid().textContent).toBe('In useNoneSystemNot found');
    expect(section().textContent).toContain(warning);
  });

  it('names a MUXCODE_GROK_BIN override; with no resolve at all it shows a dash', () => {
    renderSettings({ path: '/Users/alex/muxcode/tests/fixtures/fake-grok.mjs', version: '1.0.62', source: 'env' });
    expect(within(section()).getByText('MUXCODE_GROK_BIN override')).toBeTruthy();
    cleanup();
    renderSettings(undefined);
    expect(grid().textContent).toBe('In use—SystemNot found');
  });

  it('Custom with no path saved only switches; a path is saved on blur with grokBinary custom and the resolve read again', async () => {
    const update = vi.spyOn(api.app, 'updateSettings').mockImplementation(async (patch) => ({ ...BASE, ...patch }) as AppSettings);
    const resolved: BinaryInfo = { path: '/opt/grok/grok-native', version: '1.0.62', source: 'custom', systemPath: NATIVE, systemVersion: '1.0.62' };
    const getInfo = vi.spyOn(api.app, 'getInfo').mockResolvedValue(info(resolved, { ...BASE, grokBinary: 'custom', customGrokBinaryPath: '/opt/grok/grok-native' }));
    renderSettings(TESTED);
    await act(async () => {
      fireEvent.click(within(section()).getByRole('radio', { name: 'Custom' }));
    });
    expect(update).toHaveBeenCalledWith({ grokBinary: 'custom' });
    expect(getInfo).not.toHaveBeenCalled();
    const input = within(section()).getByRole('textbox', { name: 'Custom grok path' });

    fireEvent.change(input, { target: { value: 'grok' } });
    await act(async () => {
      fireEvent.blur(input);
    });
    expect(within(section()).getByRole('alert').textContent).toBe('Enter an absolute path, e.g. /opt/homebrew/bin/grok');
    expect(update).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: ' /opt/grok/grok-native ' } });
    await act(async () => {
      fireEvent.blur(input);
    });
    expect(update).toHaveBeenLastCalledWith({ customGrokBinaryPath: '/opt/grok/grok-native', grokBinary: 'custom' });
    expect(getInfo).toHaveBeenCalledTimes(1);
    expect(within(section()).queryByRole('alert')).toBeNull();
    expect(grid().textContent).toContain('/opt/grok/grok-native');
  });

  it('back to System saves it and reads the resolve again', async () => {
    const update = vi.spyOn(api.app, 'updateSettings').mockImplementation(async (patch) => ({ ...BASE, ...patch }) as AppSettings);
    const getInfo = vi.spyOn(api.app, 'getInfo').mockResolvedValue(info(TESTED, BASE));
    renderSettings({ path: '/opt/grok/grok-native', version: '1.0.62', source: 'custom' }, { grokBinary: 'custom', customGrokBinaryPath: '/opt/grok/grok-native' });
    expect(within(section()).getByRole('textbox', { name: 'Custom grok path' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(section()).getByRole('radio', { name: 'System' }));
    });
    expect(update).toHaveBeenCalledWith({ grokBinary: 'system' });
    expect(getInfo).toHaveBeenCalledTimes(1);
  });
});
