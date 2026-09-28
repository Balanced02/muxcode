// @vitest-environment jsdom
// Computer control's first-run setup (plan §6.4, Direction B b-setup-1..3): installing the helper in ~/Applications — an app of its own,
// never inside MuxCode, because macOS names the outer app of a nested one (TF 5.17) — and its errors as sentences, giving
// Screen Recording to "MuxCode Computer Helper" — never to MuxCode — with Accessibility (clicking, Phase C) an optional card with its
// button, and Finish as soon as the helper holds Screen Recording (the owner, 2026-09-27: setup is done then; Accessibility is never
// required); the test screenshot and its three checks are optional, still offered. Placeholder apps only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComputerApp, ComputerState } from '@shared/computer';
import { ComputerSetup, defaultTestApp } from '../../../../src/renderer/src/components/computer/ComputerSetup';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { resetComputerIcons, useComputerStore } from '../../../../src/renderer/src/state/computerStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { installDomShims } from '../session/fixtures';

const WHERE = '~/Applications/MuxCode Computer Helper.app';
const OFF: ComputerState = {
  included: true, enabled: false, setupDone: false, helper: { phase: 'off', build: 'release', location: WHERE, install: 'missing' },
  screenRecording: 'unknown', accessibility: 'unknown', muxcodeHolds: { screen: false, accessibility: false }, fuses: 'unknown',
};
const READY: ComputerState = { ...OFF, helper: { phase: 'ready', version: '0.1.0', build: 'release', location: WHERE, install: 'current' }, screenRecording: 'denied', accessibility: 'denied', fuses: 'open' };
const GRANTED: ComputerState = { ...READY, screenRecording: 'granted' };

beforeAll(installDomShims);
beforeEach(() => resetComputerIcons());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});

function renderAt(state: ComputerState) {
  useComputerStore.setState({ state, status: 'ready', busy: {} });
  render(<ComputerSetup />);
  return () => screen.getByTestId('computer-setup');
}
const apply = (state: ComputerState) => act(() => useComputerStore.getState().apply(state));

describe('step 1: install the helper', () => {
  it('explains that the helper, not MuxCode, holds the permissions, and where it goes; Install installs it and starts it', async () => {
    const install = vi.spyOn(api.computer, 'installHelper').mockImplementation(async () => {
      useComputerStore.getState().apply(READY);
      return READY;
    });
    const start = vi.spyOn(api.computer, 'startHelper');
    const root = renderAt(OFF);
    expect(root().getAttribute('data-step')).toBe('1');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('MuxCode holds no screen permissions. A helper does.');
    expect(root().textContent).toContain('MuxCode Computer Helper — and never to MuxCode');
    expect(root().textContent).toContain('If MuxCode held them');
    const where = screen.getByTestId('computer-setup-location');
    expect(where.textContent).toContain(`Installs to ${WHERE}`);
    expect(where.textContent).toContain('never inside MuxCode');
    expect(screen.getByTestId('computer-setup-install').textContent).toBe('Install the helper');
    expect(screen.getByTestId('computer-setup-footnote').textContent).toBe('Developer ID signed · hardened runtime · an app of its own');
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-setup-install'));
    });
    expect(install).toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(root().getAttribute('data-step')).toBe('2');
  });

  it('an installed helper that is not running offers to start it, and says where it is', () => {
    renderAt({ ...OFF, helper: { ...OFF.helper, install: 'current' } });
    expect(screen.getByTestId('computer-setup-location').textContent).toContain(`Installed at ${WHERE}`);
    expect(screen.getByTestId('computer-setup-install').textContent).toBe('Start the helper');
  });

  it('something else at the helper’s path: main’s sentence, and nothing to click but Try again', () => {
    const foreign = 'Something that isn’t MuxCode’s helper is at ~/Applications/MuxCode Computer Helper.app: it isn’t signed by MuxCode’s developer.';
    renderAt({ ...OFF, helper: { ...OFF.helper, phase: 'error', install: 'foreign', error: foreign } });
    expect(screen.getByTestId('computer-setup-error').textContent).toBe(foreign);
    expect(screen.getByTestId('computer-setup-install').textContent).toBe('Try again');
  });

  it('the footnote gives the helper’s size as main read it from the bundle, and says when it is a dev build', () => {
    renderAt({ ...OFF, helper: { phase: 'off', build: 'release', bytes: 4_213_000 } });
    expect(screen.getByTestId('computer-setup-footnote').textContent).toBe('4.2 MB · Developer ID signed · hardened runtime · an app of its own');
    cleanup();
    renderAt({ ...OFF, helper: { phase: 'off', build: 'dev', bytes: 5_000_000, location: '/Users/alex/muxcode/apps/desktop/native/computer-helper/dist/dev/MuxCode Computer Helper (Dev).app' } });
    expect(screen.getByTestId('computer-setup-footnote').textContent).toBe('5.0 MB · Dev build · its own permissions, separate from the release helper');
    expect(screen.getByTestId('computer-setup-location').textContent).toContain('Runs from /Users/alex/muxcode/');
    cleanup();
    renderAt({ ...OFF, helper: { phase: 'off', fake: true } });
    expect(screen.getByTestId('computer-setup-footnote').textContent).toBe('Test helper');
    expect(screen.queryByTestId('computer-setup-location')).toBeNull();
  });

  it('a failed start shows main’s sentence and offers to try again', () => {
    renderAt({ ...OFF, helper: { phase: 'error', error: 'Something other than MuxCode’s helper is listening at its address.' } });
    expect(screen.getByTestId('computer-setup-error').textContent).toBe('Something other than MuxCode’s helper is listening at its address.');
    expect(screen.getByTestId('computer-setup-install').textContent).toBe('Try again');
  });

  it('a running helper opens at step 2, with step 1 marked done', () => {
    const root = renderAt(READY);
    expect(root().getAttribute('data-step')).toBe('2');
    const rail = screen.getByRole('navigation', { name: 'Set up computer control' });
    expect(within(rail).getByText('Install the helper').textContent).toContain('(done)');
    expect(within(rail).getByRole('button', { current: 'step' }).textContent).toContain('Allow it in System Settings');
  });
});

describe('step 2: Screen Recording for the helper', () => {
  it('points at MuxCode Computer Helper in System Settings, never at MuxCode', async () => {
    const ask = vi.spyOn(api.computer, 'requestPermission').mockResolvedValue(READY);
    renderAt(READY);
    const screenCard = screen.getByTestId('computer-perm-screen');
    expect(screenCard.getAttribute('data-state')).toBe('off');
    expect(screenCard.textContent).toContain('System Settings › Privacy & Security › Screen & System Audio Recording');
    expect(screenCard.textContent).toContain('MuxCode Computer Helper');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Switch on the helper in System Settings');
    expect(screen.getByTestId('computer-setup').textContent).toContain('Switch on MuxCode Computer Helper there — not MuxCode.');
    expect(screen.getByRole('note').textContent).toContain('If a prompt names MuxCode, choose Don’t Allow.');
    expect(screen.getByRole('note').textContent).toContain('allowing it would pass the permission to every command Claude runs');
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-open-screen-settings'));
    });
    expect(ask).toHaveBeenCalledWith('screenRecording');
    expect(screen.getByTestId('computer-perm-screen').getAttribute('data-state')).toBe('waiting');
    expect(screen.getByTestId('computer-setup-reopen')).toBeTruthy();
  });

  it('Accessibility is optional: nothing is asked until the owner clicks its button, which asks for the helper’s, and the card follows', async () => {
    const ask = vi.spyOn(api.computer, 'requestPermission').mockResolvedValue({ ...READY, click: 'accessibility' });
    renderAt({ ...READY, click: 'accessibility' });
    const card = () => screen.getByTestId('computer-perm-accessibility');
    expect(card().getAttribute('data-state')).toBe('optional');
    expect(card().textContent).toContain('Optional');
    expect(card().textContent).toContain('Optional: setup is done without it, and Settings offers it later.');
    expect(card().textContent).toContain('System Settings › Privacy & Security › Accessibility');
    expect(card().textContent).toContain('MuxCode Computer Helper');
    expect(ask).not.toHaveBeenCalled();
    const grant = within(card()).getByTestId('computer-setup-accessibility');
    expect(grant.textContent).toBe('Grant Accessibility to the helper');
    await act(async () => {
      fireEvent.click(grant);
    });
    expect(ask).toHaveBeenCalledWith('accessibility');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(card().getAttribute('data-state')).toBe('waiting');
    apply({ ...READY, accessibility: 'granted', postEvents: 'granted', click: 'ready' });
    expect(card().getAttribute('data-state')).toBe('granted');
    expect(within(card()).queryByTestId('computer-setup-accessibility')).toBeNull();
  });

  it('Accessibility is never what setup waits for: Screen Recording alone finishes it, and the note says clicking can come later', () => {
    renderAt({ ...GRANTED, click: 'accessibility' });
    expect((screen.getByTestId('computer-setup-finish') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('computer-setup-finish').textContent).toBe('Finish set-up');
    expect(screen.getByTestId('computer-setup-done-note').textContent).toContain('Clicking also needs Accessibility, whenever you like.');
  });

  it('an older helper can’t click: the Accessibility card says so and offers nothing to grant', () => {
    renderAt({ ...READY, click: 'helper' });
    const card = screen.getByTestId('computer-perm-accessibility');
    expect(within(card).getByTestId('computer-setup-click-blocked').textContent).toBe('This computer helper can’t click: it is older than MuxCode. Rebuild the dev helper, or run setup again.');
    expect(within(card).queryByTestId('computer-setup-accessibility')).toBeNull();
  });

  it('Finish and Test a screenshot both wait for Screen Recording; then setup is done and the test is optional', async () => {
    const root = renderAt(READY);
    const finish = () => screen.getByTestId('computer-setup-finish') as HTMLButtonElement;
    const test = () => screen.getByTestId('computer-setup-test') as HTMLButtonElement;
    expect(finish().disabled).toBe(true);
    expect(test().disabled).toBe(true);
    expect(screen.queryByTestId('computer-setup-done-note')).toBeNull();
    expect(screen.queryByTestId('computer-setup-continue')).toBeNull();
    apply(GRANTED);
    expect(screen.getByTestId('computer-perm-screen').getAttribute('data-state')).toBe('granted');
    expect(screen.getByTestId('computer-perm-screen').textContent).toContain('On');
    expect(finish().disabled).toBe(false);
    expect(finish().textContent).toBe('Finish set-up');
    expect(test().disabled).toBe(false);
    expect(screen.getByTestId('computer-setup-done-note').textContent).toContain('a test screenshot is optional');
    vi.spyOn(api.computer, 'testCapture').mockReturnValue(new Promise(() => {}));
    await act(async () => {
      fireEvent.click(test());
    });
    expect(root().getAttribute('data-step')).toBe('3');
    expect(screen.getByText('Step 3 of 3 · optional')).toBeTruthy();
  });

  it('Finish from step 2: setup done and computer control on, with no test screenshot taken', async () => {
    const update = vi.spyOn(useAppStore.getState(), 'updateSettings').mockResolvedValue({} as never);
    const navigate = vi.spyOn(useUiStore.getState(), 'navigate');
    const capture = vi.spyOn(api.computer, 'testCapture');
    renderAt(GRANTED);
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-setup-finish'));
    });
    expect(update).toHaveBeenCalledWith({ computerSetupDone: true, computerControl: true });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ name: 'settings', section: 'computer-control' }));
    expect(capture).not.toHaveBeenCalled();
  });

  it('the rail marks the test screenshot as optional', () => {
    renderAt(READY);
    const rail = screen.getByRole('navigation', { name: 'Set up computer control' });
    expect(rail.textContent).toContain('Test a screenshotOptional: see exactly what Claude would see');
  });
});

describe('step 3: the test screenshot', () => {
  async function toStep3() {
    renderAt(GRANTED);
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-setup-test'));
    });
  }

  it('shows exactly what Claude would see of Notes, scaled, with the three checks', async () => {
    const capture = vi.spyOn(api.computer, 'testCapture');
    await toStep3();
    const box = screen.getByTestId('computer-test-capture');
    const img = await waitFor(() => {
      const found = box.querySelector('img');
      expect(found).toBeTruthy();
      return found!;
    });
    expect(capture).toHaveBeenCalledWith('com.apple.Notes');
    expect(img.getAttribute('alt')).toBe('Test screenshot of Notes, 1372 × 887 pixels');
    expect(img.getAttribute('src')).toMatch(/^data:image\//);
    const root = screen.getByTestId('computer-setup');
    expect(root.textContent).toContain('Only Notes’ window');
    expect(root.textContent).toContain('Scaled to 1372 × 887');
    expect(root.textContent).toContain('Real screenshots do leave your Mac');
    expect(root.textContent).toContain('It stays on this Mac and is gone when you close this page.');
  });

  it('a capture that fails says why and can be tried again; Finish doesn’t wait for it (the test is optional)', async () => {
    const capture = vi.spyOn(api.computer, 'testCapture').mockRejectedValueOnce(new Error('No window of Notes is on screen.'));
    await toStep3();
    const alert = await screen.findByText('No window of Notes is on screen.');
    expect(alert).toBeTruthy();
    expect((screen.getByTestId('computer-setup-finish') as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await waitFor(() => expect(screen.getByTestId('computer-test-capture').querySelector('img')).toBeTruthy());
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it('Finish still needs Screen Recording: taken away while on the test step, Finish is off again', async () => {
    vi.spyOn(api.computer, 'testCapture').mockReturnValue(new Promise(() => {}));
    await toStep3();
    expect((screen.getByTestId('computer-setup-finish') as HTMLButtonElement).disabled).toBe(false);
    apply({ ...GRANTED, screenRecording: 'denied' });
    expect((screen.getByTestId('computer-setup-finish') as HTMLButtonElement).disabled).toBe(true);
  });

  it('Finish stores that setup is done, turns computer control on and opens its Settings', async () => {
    const update = vi.spyOn(useAppStore.getState(), 'updateSettings').mockResolvedValue({} as never);
    const navigate = vi.spyOn(useUiStore.getState(), 'navigate');
    await toStep3();
    await waitFor(() => expect(screen.getByTestId('computer-test-capture').querySelector('img')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByTestId('computer-setup-finish'));
    });
    expect(update).toHaveBeenCalledWith({ computerSetupDone: true, computerControl: true });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ name: 'settings', section: 'computer-control' }));
  });
});

describe('the default test app', () => {
  const app = (bundleId: string, name: string, over: Partial<ComputerApp> = {}): ComputerApp => ({
    app: { bundleId, name, teamId: null }, running: true, active: false, policy: {}, ...over,
  });
  it('Notes when it runs, else the first running app a card could offer more than a look at', () => {
    expect(defaultTestApp([app('com.apple.Preview', 'Preview'), app('com.apple.Notes', 'Notes')])?.app.name).toBe('Notes');
    expect(defaultTestApp([
      app('com.1password.1password', '1Password', { policy: { never: 'passwords' } }),
      app('com.apple.Safari', 'Safari', { policy: { ceiling: { level: 'see', category: 'browser' } } }),
      app('com.apple.Notes', 'Notes', { running: false }),
      app('com.apple.Preview', 'Preview'),
    ])?.app.name).toBe('Preview');
  });
});
