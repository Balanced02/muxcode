// @vitest-environment jsdom
// Usage popover on the composer account chip (EXTRAS_SPEC Feature 1; like Claude Code `/usage`): the live context-window row (when the
// window is known) plus one row per plan-usage window from the usage store. Placeholder data only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountUsageState, LiveSessionState } from '@shared/models';
import { UsagePopover } from '../../../../src/renderer/src/components/session/UsagePopover';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { ACCOUNTS, installDomShims, resetSessionStore } from './fixtures';

const CONV = 'conv-usage';
const account: Account = { ...ACCOUNTS.claude, planLabel: 'Max 20x' };

const liveWith = (extra: Partial<LiveSessionState>): LiveSessionState => ({
  conversationId: CONV, phase: 'idle', mode: 'chat', accountId: account.id, permissionMode: 'default', pendingPermissions: [], model: 'opus', ...extra,
});

const usageState = (): AccountUsageState => ({
  accountId: account.id, probing: false,
  snapshot: {
    accountId: account.id, observedAt: 0, source: 'live',
    windows: [
      { key: 'five_hour', label: 'Session (5h)', usedPct: 12, resetsAt: null },
      { key: 'seven_day', label: 'Weekly', usedPct: 40, resetsAt: null },
    ],
  },
});

function seed(live: LiveSessionState, usage: AccountUsageState): void {
  useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live } }, drafts: {}, sending: {} });
  useUsageStore.setState({ states: { [account.id]: usage } });
}

async function openPopover(): Promise<HTMLElement> {
  const trigger = screen.getByTestId('composer-account');
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
  });
  return screen.findByTestId('usage-popover');
}

beforeAll(installDomShims);
beforeEach(() => resetSessionStore());
afterEach(() => {
  cleanup();
  useUsageStore.setState({ states: {} });
  vi.restoreAllMocks();
});

describe('UsagePopover', () => {
  it('opens from the account chip and shows the context row plus one row per plan-usage window', async () => {
    seed(liveWith({ contextTokens: 787_600, contextWindow: 1_000_000, autoCompactPct: 92 }), usageState());
    render(<UsagePopover conversationId={CONV} account={account} />);
    const popover = await openPopover();

    // Context window (known): used / total (pct) with the auto-compact hint. Tokens format as "787.6k / 1M".
    expect(popover.textContent).toContain('Context window');
    expect(popover.textContent).toContain('787.6k / 1M');
    expect(popover.textContent).toContain('Compacts automatically at 92%');

    // Plan usage limits · <planLabel>, one row per usage window with its used %.
    expect(popover.textContent).toContain('Plan usage limits · Max 20x');
    expect(screen.getByText('Session (5h)')).toBeTruthy();
    expect(screen.getByText('Weekly')).toBeTruthy();
    expect(popover.textContent).toContain('12%');
    expect(popover.textContent).toContain('40%');
  });

  it('omits the context row when the live window is unknown, still showing the plan windows', async () => {
    seed(liveWith({ contextTokens: 5_000 }), usageState());   // no contextWindow
    render(<UsagePopover conversationId={CONV} account={account} />);
    const popover = await openPopover();
    expect(popover.textContent).not.toContain('Context window');
    expect(screen.getByText('Weekly')).toBeTruthy();
  });
});
