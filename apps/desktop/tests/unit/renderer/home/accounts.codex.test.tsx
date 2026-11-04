// @vitest-environment jsdom
// A Codex account outside its session: Disconnect's and the footer's words, no shell alias, the diamond pip and tile, and usage meters
// for the windows its plan has, one or two (TF 13.11). Placeholder data only.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Account, AccountUsageState, UsageWindow } from '@shared/models';
import { canAddShellAlias } from '../../../../src/renderer/src/components/accounts/ShellAliasDialog';
import { credentialsFooterText, disconnectOptions, plaintextCredentialsNote } from '../../../../src/renderer/src/components/accounts/accountsModel';
import { UsageMeters } from '../../../../src/renderer/src/components/mission/inbox/UsageMeters';
import { AccountMonogram } from '../../../../src/renderer/src/components/ui/Account';
import { ProviderMark } from '../../../../src/renderer/src/components/ui/Surfaces';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { UsageMini } from '../../../../src/renderer/src/components/ui/UsageMini';
import { ACCOUNTS, installDomShims } from '../session/fixtures';

const NOW = Date.UTC(2026, 9, 21, 12);
const FIVE: UsageWindow = { key: 'five_hour', label: '5-hour', usedPct: 12, resetsAt: NOW + 3_600_000 };
const WEEK: UsageWindow = { key: 'seven_day', label: 'Weekly', usedPct: 23, resetsAt: NOW + 86_400_000 };
const usage = (windows: UsageWindow[]): AccountUsageState => ({
  accountId: 'c', probing: false, snapshot: { provider: 'codex', accountId: 'c', source: 'probe', observedAt: NOW, windows },
});

beforeAll(installDomShims);
afterEach(cleanup);

describe('accountsModel for a Codex account', () => {
  it("says Codex's words on Disconnect", () => {
    expect(disconnectOptions({ alias: 'codex', appOwned: false, configDir: null, provider: 'codex' }).map((o) => o.detail)).toEqual([
      'MuxCode stops using codex. The Codex home stays signed in for codex in your terminal.',
    ]);
    expect(disconnectOptions({ alias: 'codex-work', appOwned: true, configDir: '/Users/alex/.codex-work', provider: 'codex' })[1]!.detail)
      .toBe('Signs codex-work out and deletes the Codex home MuxCode created for it, including its local sessions.');
  });

  it('has no plaintext note and no shell alias, and the footer names who keeps a sign-in in auth.json', () => {
    const flags = { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true };
    expect(plaintextCredentialsNote({ plaintextCredentials: true, keychainItem: false }, 'codex')).toBeUndefined();
    expect(canAddShellAlias({ configDir: '/Users/alex/.codex-work', provider: 'codex' })).toBe(false);
    expect(canAddShellAlias({ configDir: '/Users/alex/.copilot-work', provider: 'copilot' })).toBe(false);
    expect(credentialsFooterText([{ flags }, { flags, provider: 'codex' }])).toContain("Codex keeps each account's sign-in in its home's auth.json");
    expect(credentialsFooterText([{ flags, provider: 'grok' }, { flags, provider: 'codex' }])).toContain("Grok and Codex keep each account's sign-in");
    expect(credentialsFooterText([{ flags, provider: 'copilot' }])).not.toContain('auth.json');
  });
});

describe('the Codex marks', () => {
  it('draws a diamond pip and names Codex, and a neutral tile with no letter', () => {
    const { container } = render(<AccountMonogram account={{ id: 'c', alias: 'codex-work', color: '#4E9F72', monogram: 'CW', provider: 'codex' }} size={28} />);
    const badge = container.querySelector('[data-monogram]')!;
    expect(badge.getAttribute('data-provider')).toBe('codex');
    expect(badge.getAttribute('aria-label')).toBe('codex-work (Codex)');
    expect(badge.querySelector('[data-provider-pip="codex"] span')!.className).toContain('rotate-45');
    const { container: tile } = render(<ProviderMark provider="codex" size={20} />);
    const mark = tile.querySelector('[data-provider-mark="codex"]')!;
    expect(mark.textContent).toBe('');
    expect(mark.querySelector('span')!.className).toContain('rotate-45');
    const { container: square } = render(<ProviderMark provider="copilot" size={20} />);
    expect(square.querySelector('[data-provider-mark="copilot"] span')!.className).not.toContain('rotate-45');
  });
});

describe('Codex usage', () => {
  it('shows both windows on a plan with two', () => {
    render(<UsageMini now={NOW} usage={usage([FIVE, WEEK])} />);
    expect(screen.getByRole('img', { name: '5-hour usage 12%, weekly usage 23%' }).textContent).toBe('5h12%·wk23%');
  });

  it('shows the one window a plan has, never a "—" for the other, and is no Grok credits meter', () => {
    const { rerender } = render(<UsageMini now={NOW} usage={usage([WEEK])} />);
    const week = screen.getByRole('img', { name: 'weekly usage 23%' });
    expect(week.textContent).toBe('wk23%');
    expect(week.hasAttribute('data-usage')).toBe(false);
    rerender(<UsageMini now={NOW} usage={usage([FIVE])} />);
    expect(screen.getByRole('img', { name: '5-hour usage 12%' }).textContent).toBe('5h12%');
  });

  it('before a snapshot reads one "wk —"', () => {
    render(<UsageMini provider="codex" bars={false} />);
    expect(screen.getByRole('img', { name: 'weekly usage —' }).textContent).toBe('wk—');
  });

  it('the inbox meter falls back to the weekly window, and reads the five-hour one when there is one', () => {
    const codex: Account = { ...ACCOUNTS.claude, id: 'c', alias: 'codex-work', provider: 'codex' };
    const { rerender } = render(<TooltipProvider><UsageMeters accounts={[codex]} usage={{ c: usage([WEEK]) }} now={NOW} /></TooltipProvider>);
    expect(screen.getByRole('button', { name: 'codex-work, weekly usage 23%' }).querySelector('i')!.style.width).toBe('23%');
    rerender(<TooltipProvider><UsageMeters accounts={[codex]} usage={{ c: usage([FIVE, WEEK]) }} now={NOW} /></TooltipProvider>);
    expect(screen.getByRole('button', { name: 'codex-work, 5-hour usage 12%' })).toBeTruthy();
  });
});
