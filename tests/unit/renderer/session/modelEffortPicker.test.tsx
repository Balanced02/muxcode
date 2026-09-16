// @vitest-environment jsdom
// Session header Model & effort picker — the Ultracode toggle (ULTRA_SPEC A4/A5; DESIGN §6.1). The row renders below the Effort
// control; it is enabled only on an xhigh-capable model (ultracode = xhigh effort + workflow orchestration, @shared/effort
// supportsUltracode), disabled with a reason otherwise, and toggling it calls sessionStore.setUltracode -> api.conversations.setUltracode.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountModel, LiveSessionState } from '@shared/models';
import { ModelEffortPicker } from '../../../../src/renderer/src/components/session/ModelEffortPicker';
import { api } from '../../../../src/renderer/src/lib/api';
import { ACCOUNTS, installDomShims, resetSessionStore } from './fixtures';

const CONV = 'conv-1';

const XHIGH: AccountModel[] = [{ value: 'opus', displayName: 'Opus', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }];
const NO_XHIGH: AccountModel[] = [
  { value: 'base', displayName: 'Base', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
  { value: 'haiku', displayName: 'Haiku' },   // no effort at all
];

const accountWith = (models: AccountModel[]): Account => ({ ...ACCOUNTS.claude, models });
const liveWith = (model: string): LiveSessionState =>
  ({ conversationId: CONV, phase: 'idle', mode: 'chat', accountId: ACCOUNTS.claude.id, permissionMode: 'default', pendingPermissions: [], model });

beforeAll(installDomShims);
beforeEach(() => resetSessionStore());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Open the Model & effort popover and return the Ultracode switch. */
async function openUltracodeSwitch(models: AccountModel[], model: string): Promise<HTMLElement> {
  render(<ModelEffortPicker conversationId={CONV} account={accountWith(models)} live={liveWith(model)} />);
  const trigger = screen.getByTestId('session-model');
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
  });
  await screen.findByTestId('session-ultracode');
  return screen.getByRole('switch', { name: 'Ultracode' });
}

describe('the "specific model…" entry (Feature 2)', () => {
  it('reveals an input and submits a trimmed model id via setModel (Enter)', async () => {
    const setModel = vi.spyOn(api.conversations, 'setModel').mockResolvedValue(undefined);
    render(<ModelEffortPicker conversationId={CONV} account={accountWith(XHIGH)} live={liveWith('opus')} />);
    const trigger = screen.getByTestId('session-model');
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.click(trigger);
    });
    // The bottom row reveals a text input for a model id the catalog does not advertise.
    await act(async () => fireEvent.click(await screen.findByTestId('specific-model-open')));
    const input = screen.getByLabelText('Model id') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '  claude-opus-4-8  ' } });
    await act(async () => fireEvent.keyDown(input, { key: 'Enter' }));
    expect(setModel).toHaveBeenCalledWith(CONV, 'claude-opus-4-8');   // trimmed, passed verbatim to --model
  });
});

describe('the Ultracode toggle', () => {
  it('renders and is enabled on an xhigh-capable model, and toggling it calls setUltracode', async () => {
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const toggle = await openUltracodeSwitch(XHIGH, 'opus');
    expect(toggle).toBeTruthy();
    expect((toggle as HTMLButtonElement).disabled).toBe(false);

    await act(async () => fireEvent.click(toggle));
    expect(setUltracode).toHaveBeenCalledWith(CONV, true);
  });

  it('is disabled on a model without xhigh support and does not call setUltracode', async () => {
    const setUltracode = vi.spyOn(api.conversations, 'setUltracode').mockResolvedValue(undefined);
    const toggle = await openUltracodeSwitch(NO_XHIGH, 'base');
    expect((toggle as HTMLButtonElement).disabled).toBe(true);

    await act(async () => fireEvent.click(toggle));   // a disabled switch never fires onCheckedChange
    expect(setUltracode).not.toHaveBeenCalled();
  });

  it('exposes the reason on the disabled toggle', async () => {
    const toggle = await openUltracodeSwitch(NO_XHIGH, 'base');
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    // The disabled control is wrapped in a tooltip that explains why (DESIGN §6.1).
    await act(async () => {
      fireEvent.pointerEnter(toggle);
      fireEvent.focus(toggle);
    });
    await waitFor(() => expect(screen.getByText('Needs an xhigh-capable model')).toBeTruthy());
  });
});
