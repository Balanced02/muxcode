// @vitest-environment jsdom
// The inbox toolbar's usage meters (DESIGN §6.8 Inbox): a Claude account's five-hour window, and a Grok account's weekly credits — it
// has no five-hour window (grok design D9) — with "wk" before the percentage. Placeholder data only.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Account, AccountUsageState } from '@shared/models';
import { UsageMeters } from '../../../../src/renderer/src/components/mission/inbox/UsageMeters';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { ACCOUNTS, installDomShims } from '../session/fixtures';

const NOW = Date.UTC(2026, 9, 21, 12);
const GROK: Account = {
  ...ACCOUNTS.claude, id: 'acc-grok', alias: 'grok-work', monogram: 'GW', provider: 'grok', configDir: '/Users/alex/.grok-work',
  flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
};
const usage: Record<string, AccountUsageState> = {
  [ACCOUNTS.claude.id]: { accountId: ACCOUNTS.claude.id, probing: false, snapshot: { accountId: ACCOUNTS.claude.id, observedAt: NOW, source: 'probe', windows: [
    { key: 'five_hour', label: '5-hour', usedPct: 12, resetsAt: NOW + 3_600_000 }, { key: 'seven_day', label: 'Weekly', usedPct: 40, resetsAt: NOW + 86_400_000 },
  ] } },
  [GROK.id]: { accountId: GROK.id, probing: false, snapshot: { provider: 'grok', accountId: GROK.id, observedAt: NOW, source: 'probe', windows: [
    { key: 'seven_day', label: 'Weekly credits', usedPct: 23, resetsAt: NOW + 86_400_000 },
  ] } },
};

beforeAll(installDomShims);
afterEach(cleanup);

describe('UsageMeters', () => {
  it("a Claude account shows its five-hour usage; a Grok account its weekly credits, never '5h —'", () => {
    render(<TooltipProvider><UsageMeters accounts={[ACCOUNTS.claude, GROK]} usage={usage} now={NOW} /></TooltipProvider>);
    const claude = screen.getByRole('button', { name: `${ACCOUNTS.claude.alias}, 5-hour usage 12%` });
    expect(claude.textContent).not.toContain('wk');
    const grok = screen.getByRole('button', { name: 'grok-work, weekly credits 23%' });
    expect(grok.textContent).toContain('wk23%');
    expect(grok.querySelector('i')!.style.width).toBe('23%');
  });
});
