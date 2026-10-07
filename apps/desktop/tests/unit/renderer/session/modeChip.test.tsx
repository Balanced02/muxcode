// @vitest-environment jsdom
// Composer permission-mode chip (PERMISSION_SPEC §D1/§D2): the menu lists all six modes with the unavailable ones disabled and
// their reason; ⇧Tab in the composer cycles the mode (never elsewhere); the first switch to Bypass asks for confirmation and
// "Don't ask again" persists AppSettings.bypassConfirmed.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, LiveSessionState, PermissionMode } from '@shared/models';
import { ModeChip, type ModeChipHandle } from '../../../../src/renderer/src/components/session/ModeChip';
import { Composer } from '../../../../src/renderer/src/components/session/Composer';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { ACCOUNTS, HARBOR, installDomShims, resetSessionStore } from './fixtures';

const CONV = 'conv-1';

beforeAll(installDomShims);
beforeEach(() => resetSessionStore());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function seedSettings(overrides: Partial<AppSettings> = {}): void {
  useAppStore.setState({
    settings: { theme: 'dark', defaultPermissionMode: 'default', allowBypassPermissions: false, bypassConfirmed: false, ...overrides } as AppSettings,
    theme: 'dark',
  });
}

function seedSession(mode: PermissionMode): void {
  const live: LiveSessionState = { conversationId: CONV, phase: 'idle', mode: 'chat', accountId: 'acc-claude', permissionMode: mode, pendingPermissions: [] };
  useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live } } });
}

describe('ModeChip menu', () => {
  it('shows the current mode and lists all six modes, disabling bypass with its reason when the opt-in is off', async () => {
    seedSettings({ allowBypassPermissions: false });
    seedSession('plan');
    render(<ModeChip conversationId={CONV} />);
    const chip = screen.getByTestId('mode-chip');
    expect(chip.getAttribute('data-mode')).toBe('plan');
    expect(chip.textContent).toContain('Plan');

    await act(async () => {
      fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
      fireEvent.click(chip);
    });
    const menu = await screen.findByTestId('mode-menu');
    for (const m of ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk'] as const) {
      expect(within(menu).getByTestId(`mode-option-${m}`)).toBeTruthy();
    }
    const bypass = within(menu).getByTestId('mode-option-bypassPermissions');
    expect(bypass.getAttribute('data-disabled')).not.toBeNull();
    expect(within(bypass).getByText('Enable in Settings › Permissions')).toBeTruthy();
    // auto stays available by default
    expect(within(menu).getByTestId('mode-option-auto').getAttribute('data-disabled')).toBeNull();
  });
});

describe('ModeChip pending affordance (B3/B4: a queued permission-mode change is not live yet)', () => {
  it('shows a pending clock glyph + tooltip while the optimistic mode label stays, when permissionModePending is set', () => {
    seedSettings({ allowBypassPermissions: true });
    const live: LiveSessionState = {
      conversationId: CONV, phase: 'running', mode: 'chat', accountId: 'acc-claude',
      permissionMode: 'bypassPermissions', permissionModePending: true, pendingPermissions: [],
    };
    useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live } } });
    render(<ModeChip conversationId={CONV} />);
    const chip = screen.getByTestId('mode-chip');
    expect(chip.getAttribute('data-mode')).toBe('bypassPermissions');   // the optimistic label is kept (additive)
    expect(chip.textContent).toContain('Bypass');
    expect(chip.getAttribute('data-pending')).toBe('true');
    expect(chip.getAttribute('title')).toBe('Starts when the current task or background work finishes.');
    expect(screen.getByTestId('mode-chip-pending')).toBeTruthy();
  });

  it('shows no pending affordance once the mode change has taken effect', () => {
    seedSettings({ allowBypassPermissions: true });
    seedSession('bypassPermissions');   // no permissionModePending
    render(<ModeChip conversationId={CONV} />);
    const chip = screen.getByTestId('mode-chip');
    expect(chip.getAttribute('data-pending')).toBeNull();
    expect(chip.getAttribute('title')).toBe('Permission mode (⇧⇥ to cycle)');
    expect(screen.queryByTestId('mode-chip-pending')).toBeNull();
  });
});

describe('ModeChip cycle (imperative handle, driven by the composer ⇧Tab)', () => {
  it('cycles to the next available mode and calls setPermissionMode', async () => {
    seedSettings({ allowBypassPermissions: false });
    seedSession('default');
    const setMode = vi.spyOn(api.conversations, 'setPermissionMode').mockResolvedValue(undefined);
    const ref = createRef<ModeChipHandle>();
    render(<ModeChip conversationId={CONV} ref={ref} />);
    await act(async () => ref.current!.cycle());   // default -> acceptEdits (bypass filtered out)
    expect(setMode).toHaveBeenCalledWith(CONV, 'acceptEdits');
  });

  it('skips bypass in the cycle when the opt-in is off (plan -> auto, not bypass)', async () => {
    seedSettings({ allowBypassPermissions: false });
    seedSession('plan');
    const setMode = vi.spyOn(api.conversations, 'setPermissionMode').mockResolvedValue(undefined);
    const ref = createRef<ModeChipHandle>();
    render(<ModeChip conversationId={CONV} ref={ref} />);
    await act(async () => ref.current!.cycle());
    expect(setMode).toHaveBeenCalledWith(CONV, 'auto');
    expect(setMode).not.toHaveBeenCalledWith(CONV, 'bypassPermissions');
  });
});

describe('ModeChip bypass confirmation (PERMISSION_SPEC §D2)', () => {
  it('cycling into Bypass (opt-in on, not yet confirmed) asks first; confirming with "Don\'t ask again" persists and switches', async () => {
    seedSettings({ allowBypassPermissions: true, bypassConfirmed: false });
    seedSession('plan');   // plan -> bypassPermissions is the next cycle step when the opt-in is on
    const setMode = vi.spyOn(api.conversations, 'setPermissionMode').mockResolvedValue(undefined);
    const updateSettings = vi.spyOn(api.app, 'updateSettings').mockResolvedValue({} as AppSettings);
    const ref = createRef<ModeChipHandle>();
    render(<ModeChip conversationId={CONV} ref={ref} />);

    await act(async () => ref.current!.cycle());
    // The confirmation dialog opens; the mode has NOT changed yet.
    expect(await screen.findByText('Switch to Bypass permissions?')).toBeTruthy();
    expect(setMode).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('checkbox', { name: "Don't ask again" }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Switch to Bypass/ }));
    });
    expect(updateSettings).toHaveBeenCalledWith({ bypassConfirmed: true });
    expect(setMode).toHaveBeenCalledWith(CONV, 'bypassPermissions');
  });

  it('cycling into Bypass switches straight through when it was already confirmed (no dialog)', async () => {
    seedSettings({ allowBypassPermissions: true, bypassConfirmed: true });
    seedSession('plan');
    const setMode = vi.spyOn(api.conversations, 'setPermissionMode').mockResolvedValue(undefined);
    const ref = createRef<ModeChipHandle>();
    render(<ModeChip conversationId={CONV} ref={ref} />);
    await act(async () => ref.current!.cycle());
    expect(screen.queryByText('Switch to Bypass permissions?')).toBeNull();
    expect(setMode).toHaveBeenCalledWith(CONV, 'bypassPermissions');
  });
});

describe('Composer ⇧Tab cycles the permission mode only from the composer', () => {
  it('⇧Tab in the textarea cycles the mode; plain Tab and ⇧Tab elsewhere do not', async () => {
    seedSettings({ allowBypassPermissions: false });
    seedSession('default');
    const setMode = vi.spyOn(api.conversations, 'setPermissionMode').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.claude} repoName="harbor" branch="main" />);
    const textarea = screen.getByRole('textbox', { name: 'Message Claude' });

    // ⇧Tab outside the composer: nothing.
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true });
    });
    expect(setMode).not.toHaveBeenCalled();

    // Plain Tab in the composer: normal focus behaviour, no mode change.
    await act(async () => {
      fireEvent.keyDown(textarea, { key: 'Tab' });
    });
    expect(setMode).not.toHaveBeenCalled();

    // ⇧Tab in the composer: cycles default -> acceptEdits.
    await act(async () => {
      fireEvent.keyDown(textarea, { key: 'Tab', shiftKey: true });
    });
    expect(setMode).toHaveBeenCalledWith(CONV, 'acceptEdits');
  });

  it('⇧Tab does nothing while the composer is disabled', async () => {
    seedSettings({ allowBypassPermissions: false });
    seedSession('default');
    const setMode = vi.spyOn(api.conversations, 'setPermissionMode').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.claude} disabledReason="claude isn't available" />);
    const textarea = screen.getByRole('textbox', { name: 'Message Claude' });
    await act(async () => {
      fireEvent.keyDown(textarea, { key: 'Tab', shiftKey: true });
    });
    expect(setMode).not.toHaveBeenCalled();
  });
});
