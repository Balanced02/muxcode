// @vitest-environment jsdom
// Settings › Computer control (plan §6.3, Direction B b-settings) against the mock backend's default computer state (computerMock
// 'idle': a packaged build, set up, Screen Recording granted to the helper, its fuses closed, a few standing rules): the master switches and setup,
// the five status cells, where the helper lives (~/Applications, never inside MuxCode — TF 5.17) with Remove the helper, the lock
// holder with Stop, app by app with the owner's decisions (defaults a rule lifts, finance warned not blocked), the never list (system UI
// in, finance out) with the owner's own entries, and the activity log that shows hashes, never text.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@shared/models';
import type { ComputerState } from '@shared/computer';
import { ComputerControlSection, ruleOptions } from '../../../../src/renderer/src/components/settings/ComputerControlSection';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { resetComputerIcons, useComputerStore } from '../../../../src/renderer/src/state/computerStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { installDomShims, seedAccounts } from '../session/fixtures';

const SETTINGS = { computerControl: true, computerSetupDone: true, computerNewSessions: false } as AppSettings;
let base: ComputerState;

beforeAll(async () => {
  installDomShims();
  seedAccounts();
  base = await api.computer.getState();
});
beforeEach(() => {
  resetComputerIcons();
  useComputerStore.setState({ state: base, status: 'ready', busy: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});

async function renderSection(settings: AppSettings = SETTINGS) {
  const view = render(<TooltipProvider><ComputerControlSection settings={settings} /></TooltipProvider>);
  await waitFor(() => expect(screen.getAllByTestId('computer-audit-row').length).toBeGreaterThan(0));
  return view;
}
const cell = (id: string) => screen.getByTestId(`computer-status-${id}`);

describe('Settings › Computer control', () => {
  it('the five cells: the helper, both permissions (granted to the helper), MuxCode holding neither, and the closed fuses', async () => {
    await renderSection();
    expect(cell('helper').textContent).toBe('Helper runningMuxCode Computer Helper 0.1.0, signed');
    expect(cell('screen').textContent).toBe('Screen RecordingGranted to the helper');
    // The helper holds no Accessibility yet (main's `click`: 'accessibility'): the cell says what that means and offers the button.
    expect(cell('accessibility').textContent).toBe('AccessibilityNot granted: Claude can look but not click');
    expect(cell('accessibility').getAttribute('data-tone')).toBe('warn');
    expect(screen.getByTestId('computer-accessibility-action').textContent).toBe(
      'Grant it to MuxCode Computer Helper — never to MuxCode. macOS asks, then opens Privacy & Security › Accessibility: switch the helper on there.Grant Accessibility to the helper');
    expect(cell('holds').textContent).toBe('MuxCode holds neitherSo no command Claude runs inherits them');
    expect(cell('holds').getAttribute('data-tone')).toBe('ok');
    expect(cell('fuses').getAttribute('data-tone')).toBe('ok');
    expect(cell('fuses').textContent).toBe('Electron fuses closedAnother program can’t start MuxCode as Node or open its debugger to pose as it.');
  });

  it('Accessibility (Phase C): "Grant Accessibility to the helper" asks main for the helper’s, never MuxCode’s; granted reads as the helper’s', async () => {
    const ask = vi.spyOn(api.computer, 'requestPermission').mockResolvedValue({ ...base, click: 'accessibility' });
    const view = await renderSection();
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-grant-accessibility'));
    });
    expect(ask).toHaveBeenCalledWith('accessibility');
    expect(ask).toHaveBeenCalledTimes(1);
    // "MuxCode holds neither" stays: the grant is the helper's.
    expect(cell('holds').textContent).toBe('MuxCode holds neitherSo no command Claude runs inherits them');
    view.unmount();
    useComputerStore.setState({ state: { ...base, accessibility: 'granted', postEvents: 'granted', click: 'ready' } });
    await renderSection();
    expect(cell('accessibility').textContent).toBe('AccessibilityGranted to the helper: Claude can click in the apps you allow');
    expect(cell('accessibility').getAttribute('data-tone')).toBe('ok');
    expect(screen.queryByTestId('computer-grant-accessibility')).toBeNull();
  });

  it('Accessibility: granted but macOS not letting it post yet still offers the button; an older helper says so; before it runs, nothing is known', async () => {
    useComputerStore.setState({ state: { ...base, accessibility: 'granted', postEvents: 'denied', click: 'accessibility' } });
    let view = await renderSection();
    expect(cell('accessibility').textContent).toBe('AccessibilityGranted, but macOS doesn’t let the helper click yet');
    expect(screen.getByTestId('computer-grant-accessibility')).toBeTruthy();
    view.unmount();
    useComputerStore.setState({ state: { ...base, click: 'helper' } });
    view = await renderSection();
    expect(cell('accessibility').textContent).toBe('AccessibilityThis computer helper can’t click: it is older than MuxCode. Rebuild the dev helper, or run setup again.');
    expect(screen.queryByTestId('computer-grant-accessibility')).toBeNull();
    view.unmount();
    useComputerStore.setState({ state: { ...base, helper: { ...base.helper, phase: 'off' }, click: undefined, accessibility: 'unknown' } });
    await renderSection();
    expect(cell('accessibility').textContent).toBe('AccessibilityNeeded to click; known once the helper runs');
    expect(cell('accessibility').getAttribute('data-tone')).toBe('neutral');
  });

  it('Accessibility with a packaged MuxCode whose fuses stop clicking: their sentence and no button, granted or not (the review\'s finding 17)', async () => {
    // Granted: never "Claude can click in the apps you allow" while main refuses every click with FUSES_OPEN.
    useComputerStore.setState({ state: { ...base, accessibility: 'granted', postEvents: 'granted', click: 'fuses', fuses: 'open' } });
    let view = await renderSection();
    expect(cell('accessibility').textContent).toBe('AccessibilityThis MuxCode can’t click: its Electron fuses aren’t closed. A packaged MuxCode closes them.');
    expect(cell('accessibility').getAttribute('data-tone')).toBe('warn');
    expect(screen.queryByTestId('computer-grant-accessibility')).toBeNull();
    expect(screen.queryByTestId('computer-accessibility-action')).toBeNull();
    view.unmount();
    // Not granted: no "Grant Accessibility to the helper" either — granting it would not let Claude click.
    useComputerStore.setState({ state: { ...base, accessibility: 'denied', click: 'fuses', fuses: 'open' } });
    view = await renderSection();
    expect(cell('accessibility').textContent).toBe('AccessibilityThis MuxCode can’t click: its Electron fuses aren’t closed. A packaged MuxCode closes them.');
    expect(screen.queryByTestId('computer-grant-accessibility')).toBeNull();
    view.unmount();
    // MuxCode couldn't read its own while the helper read them closed (`state.fuses` says closed): the fuses cell is not green beside it.
    useComputerStore.setState({ state: { ...base, accessibility: 'granted', postEvents: 'granted', click: 'fuses', fuses: 'closed' } });
    await renderSection();
    expect(cell('fuses').getAttribute('data-tone')).toBe('neutral');
    expect(cell('fuses').textContent).toBe('Electron fusesMuxCode couldn’t read them from its own app.');
  });

  it('the fuses cell as a dev build shows it (open), and when MuxCode could not read them', async () => {
    useComputerStore.setState({ state: { ...base, fuses: 'open' } });
    const view = await renderSection();
    expect(cell('fuses').getAttribute('data-tone')).toBe('warn');
    expect(cell('fuses').textContent).toBe('Electron fuses openMuxCode’s fuses are open: another program could pose as MuxCode. A packaged build closes them.');
    view.unmount();
    useComputerStore.setState({ state: { ...base, fuses: 'unknown' } });
    await renderSection();
    expect(cell('fuses').getAttribute('data-tone')).toBe('neutral');
    expect(cell('fuses').textContent).toBe('Electron fusesMuxCode couldn’t read them from its own app.');
  });

  it('MuxCode holding a permission itself is an error, and refused connections are counted', async () => {
    useComputerStore.setState({ state: { ...base, muxcodeHolds: { screen: true, accessibility: false }, helper: { ...base.helper, peerRefusals: 2 } } });
    await renderSection();
    expect(cell('holds').getAttribute('data-tone')).toBe('error');
    expect(cell('holds').textContent).toContain('MuxCode holds Screen Recording');
    expect(screen.getByTestId('computer-peer-refusals').textContent).toBe('The helper turned away 2 connections from something other than MuxCode.');
  });

  it('says where the helper lives: an app of its own in ~/Applications, installed', async () => {
    await renderSection();
    const row = screen.getByTestId('computer-helper-location');
    expect(row.getAttribute('data-install')).toBe('current');
    expect(screen.getByTestId('computer-helper-path').textContent).toBe('~/Applications/MuxCode Computer Helper.app');
    expect(row.textContent).toContain('An app of its own, outside MuxCode, so macOS names it — not MuxCode — in its permission prompts.');
    expect(screen.getByTestId('computer-remove-helper').textContent).toBe('Remove the helper…');
  });

  it('an older copy is replaced by MuxCode; something else there is never touched and can’t be removed from here', async () => {
    useComputerStore.setState({ state: { ...base, helper: { ...base.helper, install: 'stale' } } });
    const view = await renderSection();
    expect(screen.getByTestId('computer-helper-location').textContent).toContain('MuxCode replaces it the next time it starts the helper');
    expect(screen.getByTestId('computer-remove-helper')).toBeTruthy();
    view.unmount();
    const foreign = 'Something that isn’t MuxCode’s helper is at ~/Applications/MuxCode Computer Helper.app: it isn’t signed by MuxCode’s developer.';
    useComputerStore.setState({ state: { ...base, helper: { ...base.helper, phase: 'error', install: 'foreign', error: foreign } } });
    await renderSection();
    expect(screen.getByTestId('computer-helper-location').textContent).toContain(foreign);
    expect(screen.queryByTestId('computer-remove-helper')).toBeNull();
  });

  it('whatever the helper says its build is, one MuxCode installed can be removed (the E2E test helper with a payload says dev)', async () => {
    useComputerStore.setState({ state: { ...base, helper: { phase: 'ready', build: 'dev', fake: true, location: '~/Applications/MuxCode Computer Helper.app', install: 'current' } } });
    await renderSection();
    expect(screen.getByTestId('computer-helper-location').textContent).toContain('Installed. An app of its own');
    expect(screen.getByTestId('computer-remove-helper')).toBeTruthy();
  });

  it('the dev helper runs where it was built, and has nothing to remove', async () => {
    useComputerStore.setState({ state: { ...base, helper: { phase: 'ready', build: 'dev', version: '0.1.0', location: '/Users/alex/muxcode/apps/desktop/native/computer-helper/dist/dev/MuxCode Computer Helper (Dev).app' } } });
    await renderSection();
    expect(screen.getByTestId('computer-helper-location').textContent).toContain('The dev helper runs where `npm run helper:dev` built it');
    expect(screen.queryByTestId('computer-remove-helper')).toBeNull();
  });

  it('Remove the helper: asks first, says what it does, then tells how to clear the list in System Settings', async () => {
    const removed: ComputerState = { ...base, enabled: false, setupDone: false, helper: { phase: 'off', build: 'release', location: base.helper.location, install: 'missing' } };
    const remove = vi.spyOn(api.computer, 'removeHelper').mockResolvedValue(removed);
    const update = vi.spyOn(useAppStore.getState(), 'updateSettings').mockResolvedValue(undefined);
    await renderSection();
    fireEvent.click(screen.getByTestId('computer-remove-helper'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Remove MuxCode Computer Helper?');
    expect(dialog.textContent).toContain('Quits the helper and moves ~/Applications/MuxCode Computer Helper.app to the Trash.');
    expect(dialog.textContent).toContain('Clears the permissions you gave it — Screen Recording, and Accessibility or Input Monitoring if you gave them. The helper’s only; MuxCode’s own are never touched.');
    expect(remove).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-remove-helper-confirm'));
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ computerControl: false, computerSetupDone: false });
    await waitFor(() => expect(screen.getByTestId('computer-helper-removed').textContent)
      .toContain('Privacy & Security › Screen & System Audio Recording, Accessibility or Input Monitoring: select MuxCode Computer Helper, then click −'));
    // It never claims the permissions are gone: when tccutil fails, main's notice says so.
    expect(screen.getByTestId('computer-helper-removed').textContent).not.toMatch(/was cleared/);
    expect(screen.getByTestId('computer-helper-location').getAttribute('data-install')).toBe('missing');
    expect(screen.queryByTestId('computer-remove-helper')).toBeNull();
  });

  it('a test helper says so', async () => {
    useComputerStore.setState({ state: { ...base, helper: { phase: 'ready', fake: true } } });
    await renderSection();
    expect(cell('helper').textContent).toBe('Helper runningTest helper');
  });

  it('the master switch and Run setup again', async () => {
    const update = vi.spyOn(useAppStore.getState(), 'updateSettings').mockResolvedValue(undefined);
    const navigate = vi.spyOn(useUiStore.getState(), 'navigate');
    await renderSection();
    const master = within(screen.getByTestId('computer-master-switch')).getByRole('switch');
    expect(master.getAttribute('aria-checked')).toBe('true');
    await act(async () => {
      fireEvent.click(master);
    });
    expect(update).toHaveBeenCalledWith({ computerControl: false });
    fireEvent.click(screen.getByTestId('computer-setup-button'));
    expect(navigate).toHaveBeenCalledWith({ name: 'computerSetup' });
    expect(screen.getByTestId('computer-setup-button').textContent).toBe('Run setup again');
  });

  it('before setup: the switches are off and disabled, and Set up… leads the way', async () => {
    useComputerStore.setState({ state: { ...base, setupDone: false, helper: { phase: 'off', build: 'release', install: 'missing' }, screenRecording: 'unknown' } });
    await renderSection({ ...SETTINGS, computerSetupDone: false, computerControl: false });
    const master = within(screen.getByTestId('computer-master-switch')).getByRole('switch');
    expect(master.getAttribute('data-disabled')).toBe('');
    expect(screen.getByTestId('computer-master-switch').textContent).toContain(
      'Set it up first: install the helper and give it Screen Recording. A test screenshot is optional.',
    );
    expect(screen.getByTestId('computer-setup-button').textContent).toBe('Set up…');
  });

  it('halfway through setup: exactly what is left, and Finish setup… — never "Set it up first"', async () => {
    useComputerStore.setState({ state: { ...base, setupDone: false, helper: { ...base.helper, phase: 'ready', install: 'current' }, screenRecording: 'denied' } });
    await renderSection({ ...SETTINGS, computerSetupDone: false, computerControl: false });
    const master = screen.getByTestId('computer-master-switch');
    expect(master.textContent).toContain('Finish setup: one step left — Screen Recording for the helper.');
    expect(master.textContent).not.toContain('Set it up first');
    expect(within(master).getByRole('switch').getAttribute('data-disabled')).toBe('');
    expect(screen.getByTestId('computer-setup-button').textContent).toBe('Finish setup…');
  });

  it('set up once the helper holds Screen Recording — main’s word, even while this window’s copy of the settings still says no', async () => {
    // Main recorded computerSetupDone itself (it doesn't push settings to the renderer), so the renderer's copy can lag behind.
    useComputerStore.setState({ state: { ...base, setupDone: true, screenRecording: 'granted' } });
    await renderSection({ ...SETTINGS, computerSetupDone: false, computerControl: false });
    const master = screen.getByTestId('computer-master-switch');
    expect(within(master).getByRole('switch').hasAttribute('data-disabled')).toBe(false);
    expect(master.textContent).toContain('Sessions with computer control on can ask to see an app.');
    expect(master.textContent).not.toMatch(/Set it up first|Finish setup/);
    expect(screen.getByTestId('computer-setup-button').textContent).toBe('Run setup again');
    // And the other way round: main says not set up, so the switch is off whatever the renderer's copy says.
    cleanup();
    useComputerStore.setState({ state: { ...base, setupDone: false, helper: { phase: 'off', build: 'release', install: 'missing' }, screenRecording: 'unknown' } });
    await renderSection(SETTINGS);
    expect(within(screen.getByTestId('computer-master-switch')).getByRole('switch').getAttribute('data-disabled')).toBe('');
    expect(within(screen.getByTestId('computer-master-switch')).getByRole('switch').getAttribute('aria-checked')).toBe('false');
  });

  it('a build without the helper says so, and nothing else', () => {
    useComputerStore.setState({ state: { ...base, included: false, helper: { phase: 'off', error: 'Build the dev helper: `npm run helper:dev`' } } });
    render(<ComputerControlSection settings={SETTINGS} />);
    expect(screen.getByTestId('computer-not-included').textContent).toContain('Computer control isn’t included in this build');
    expect(screen.getByTestId('computer-not-included').textContent).toContain('npm run helper:dev');
    expect(screen.queryByTestId('computer-apps-table')).toBeNull();
  });

  it('the lock holder: the session, its account, the actions, "across all N accounts", and Stop', async () => {
    const stop = vi.spyOn(api.computer, 'stop').mockResolvedValue(undefined);
    const summary = { conversation: { id: 'conv-x', title: 'Import from calendar' }, accountId: 'acc-claude', live: { computer: { actions: 18 } }, status: 'running' };
    useProjectsStore.setState({ summaries: [summary as never] });
    useComputerStore.setState({ state: { ...base, lock: { conversationId: 'conv-x', since: new Date(2026, 8, 26, 10, 38).getTime() } } });
    await renderSection();
    const lock = screen.getByTestId('computer-lock-card');
    expect(lock.textContent).toContain('Import from calendar is controlling your Mac');
    expect(lock.textContent).toContain('since 10:38');
    expect(lock.textContent).toContain('18 actions');
    expect(lock.textContent).toContain('the only session that can, across all 2 accounts');
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-lock-stop'));
    });
    expect(stop).toHaveBeenCalledWith('conv-x');
  });

  it('the stop note offers double Esc only when the helper has Accessibility', async () => {
    await renderSection();
    expect(screen.getByTestId('computer-stop-note').textContent).toContain('Pressing Esc twice to stop needs Accessibility');
    cleanup();
    useComputerStore.setState({ state: { ...base, accessibility: 'granted' } });
    await renderSection();
    expect(screen.getByTestId('computer-stop-note').textContent).toContain('Pressing Esc twice anywhere stops it too; a single Esc still reaches your app.');
  });
});

describe('app by app', () => {
  it('rules and the kinds of app a card treats differently, with the default ceilings as defaults a rule or bypass lifts', async () => {
    await renderSection();
    const row = (id: string) => screen.getByTestId(`computer-app-${id}`);
    expect(within(row('com.apple.iCal')).getByRole('img', { name: 'see: without asking' })).toBeTruthy();
    expect(within(row('com.apple.iCal')).getByRole('combobox', { name: 'Rule for Calendar' }).textContent).toContain('View only · without asking');
    expect(within(row('com.apple.iphonesimulator')).getByRole('combobox').textContent).toContain('Full · without asking');
    expect(row('com.apple.Terminal').textContent).toContain('Stops at Click by default · a rule or bypass can allow more');
    expect(row('com.apple.Terminal').textContent).not.toContain('Never');
    expect(row('com.apple.Safari').textContent).toContain('Stops at See by default · a rule or bypass can allow more');
    expect(within(row('com.apple.Safari')).getAllByLabelText('Only with a rule or bypass mode')).toHaveLength(2);
    expect(row('com.apple.finder').textContent).toContain('Can read, write or open any file, apps included');
  });

  it('the Rule menu: Click takes effect now; Full acts as Click until this version can type; an unsigned app may only ask or be never', () => {
    const notes = { bundleId: 'com.apple.Notes', teamId: null, name: 'Notes', signed: true };
    const opts = ruleOptions(notes, {});
    expect(opts.map((o) => [o.value, o.label, o.description, !!o.disabled])).toEqual([
      ['ask', 'Asks each session', undefined, false],
      ['see', 'View only · without asking', undefined, false],
      ['click', 'Click · without asking', undefined, false],
      ['type', 'Full · without asking', 'Clicks only, until this version can type', false],
      ['never', 'Never', undefined, false],
    ]);
    expect(ruleOptions({ ...notes, signed: false }, {}).filter((o) => !o.disabled).map((o) => o.value)).toEqual(['ask', 'never']);
    expect(ruleOptions(notes, { warning: 'finance' }).find((o) => o.value === 'see')?.description).toBe('A finance app: Claude could see your money');
  });

  it('a finance app is allowed by rule and warned about, not blocked', async () => {
    await renderSection();
    const ledger = screen.getByTestId('computer-app-com.example.Ledgerline');
    expect(within(ledger).getByTestId('computer-app-note').textContent).toBe('This is a finance/trading app: Claude could place trades or move money');
    expect(within(ledger).getByRole('combobox').textContent).toContain('View only · without asking');
  });

  it('Add an app…: never-listed apps can’t be picked; a finance app shows the warning; Add rule stores it', async () => {
    const setRule = vi.spyOn(api.computer, 'setRule');
    await renderSection();
    fireEvent.click(screen.getByTestId('computer-add-app'));
    const dialog = await screen.findByRole('dialog');
    const onePassword = within(dialog).getByRole('radio', { name: '1Password: never available (password managers)' }) as HTMLInputElement;
    expect(onePassword.disabled).toBe(true);
    expect(dialog.textContent).toContain('Never: System Settings');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('radio', { name: 'Notes' }));
    });
    expect(within(dialog).queryByTestId('computer-add-app-warning')).toBeNull();
    await act(async () => {
      fireEvent.click(within(dialog).getByTestId('computer-add-app-confirm'));
    });
    expect(setRule).toHaveBeenCalledWith(expect.objectContaining({ bundleId: 'com.apple.Notes' }), { mode: 'allow', level: 'see' });
  });

  it('the finance warning shows in Add an app… before a rule is added', async () => {
    await renderSection();
    fireEvent.click(screen.getByTestId('computer-add-app'));
    const dialog = await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('radio', { name: 'Ledgerline' }));
    });
    expect(within(dialog).getByTestId('computer-add-app-warning').textContent).toBe('This is a finance/trading app: Claude could place trades or move money');
  });
});

describe('never', () => {
  it('lists the built-in categories, system UI included and no finance row, plus the owner’s own with Remove', async () => {
    const setRule = vi.spyOn(api.computer, 'setRule');
    await renderSection();
    const never = screen.getByTestId('computer-never-list');
    for (const text of [
      'MuxCode and its helper', 'Password managers and Keychain Access, in a browser too', 'Security, Touch ID and sign-in prompts', 'System Settings',
      'The Dock, Control Center, Notification Center, Spotlight, the screenshot tools', 'Installers and the App Store',
      'Script Editor, Automator, Shortcuts', 'Menu bar and background apps (no Dock icon)', 'Password fields, in any app',
      'System shortcuts: ⌘Q ⌘Tab ⌘Space ⌥⌘Esc',
    ]) expect(never.textContent).toContain(text);
    expect(never.textContent).not.toMatch(/trading|finance/i);
    expect(within(never).getByTestId('computer-never-com.apple.mail').textContent).toContain('Mail · added by you');
    await act(async () => {
      fireEvent.click(within(never).getByRole('button', { name: 'Remove Mail from the never list' }));
    });
    expect(setRule).toHaveBeenCalledWith(expect.objectContaining({ bundleId: 'com.apple.mail' }), null);
  });
});

describe('the activity log', () => {
  it('shows screenshots and typed text as hashes, never the text, and marks finance apps', async () => {
    const secret = 'harbour-pin-2468-marker';
    vi.spyOn(api.computer, 'auditLog').mockResolvedValue([
      { ts: 3, accountId: 'acc-claude', tool: 'type_text', app: { bundleId: 'com.apple.Notes', teamId: null, name: 'Notes' }, level: 'type', outcome: 'done', detail: secret, textHmac: '3f9a00000000000000000000c21e', length: 24 },
      { ts: 2, accountId: 'acc-claude', tool: 'screenshot', app: { bundleId: 'com.apple.Preview', teamId: null, name: 'Preview' }, level: 'see', outcome: 'screenshot', detail: 'Screenshot 3 of Preview', sha256: '9c1e0000000000000000000000004b07' },
      { ts: 1, accountId: 'acc-claude', tool: 'request_access', app: { bundleId: 'com.example.Ledgerline', teamId: 'EXAMPLETM2', name: 'Ledgerline' }, level: 'see', outcome: 'granted', detail: 'View only · by your rule', warning: 'finance' },
    ]);
    await renderSection();
    const log = screen.getByTestId('computer-audit-log');
    const rows = screen.getAllByTestId('computer-audit-row');
    expect(rows[0]!.textContent).toContain('24 characters');
    expect(rows[0]!.textContent).toContain('3f9a…c21e');
    expect(log.textContent).not.toContain(secret);
    expect(rows[1]!.textContent).toContain('9c1e…4b07');
    expect(rows[2]!.textContent).toContain('allowed');
    expect(rows[2]!.textContent).toContain('Finance app');
    expect(screen.getByText('Typed text and screenshots are logged as a hash, never as the text or the picture.')).toBeTruthy();
  });

  it('Reveal log asks main to show the file', async () => {
    const reveal = vi.spyOn(api.computer, 'revealAuditLog').mockResolvedValue(undefined);
    await renderSection();
    fireEvent.click(screen.getByTestId('computer-reveal-log'));
    expect(reveal).toHaveBeenCalled();
  });
});
