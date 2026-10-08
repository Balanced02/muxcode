// Home notices about default accounts (DESIGN §6.4 "Availability banner when any default account is limited", B smqda copy;
// B NR8vN "Account disconnected" card with a warning-outlined account row and Reconnect).

import { Hourglass } from 'lucide-react';
import { useState } from 'react';
import type { Account, AccountAvailabilityInfo } from '@shared/models';
import { signInLossLine } from '@shared/accounts';
import { formatDuration, formatResetTime } from '../../lib/format';
import { useUiStore } from '../../state/uiStore';
import { AccountMonogram } from '../ui/Account';
import { Button } from '../ui/Button';
import { Banner } from '../ui/Surfaces';

/** Dismissed banners for this run, keyed by account + reset time (a new limit shows again). */
const dismissed = new Set<string>();

/** Test helper. */
export function resetDismissedBanners(): void {
  dismissed.clear();
}

function joinAliases(accounts: Account[]): string {
  const names = accounts.map((a) => a.alias);
  return names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export function LimitedDefaultsBanner({ limited, now }: { limited: { account: Account; info: AccountAvailabilityInfo }[]; now: number }) {
  const openSwitcher = useUiStore((s) => s.openSwitcher);
  const navigate = useUiStore((s) => s.navigate);
  const key = limited.map((l) => `${l.account.id}:${l.info.resetsAt ?? ''}`).join('|');
  // Re-render trigger only: whether it shows is decided by `dismissed` for the current key, so a new limit (another key) shows again.
  const [, setDismissedKey] = useState<string>();
  if (limited.length === 0 || dismissed.has(key)) return null;

  const accounts = limited.map((l) => l.account);
  const soonest = limited.map((l) => l.info.resetsAt).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b)[0];
  const plural = limited.length > 1;
  const reset = soonest ? `${plural ? 'The first limit' : 'The limit'} resets at ${formatResetTime(soonest, now)} (in ${formatDuration(soonest - now)}). ` : '';

  return (
    <Banner
      tone="warning"
      icon={Hourglass}
      title={
        <>
          <span className="font-mono">{joinAliases(accounts)}</span> {plural ? "aren't" : "isn't"} currently available for new requests
        </>
      }
      actions={
        <>
          <Button size="sm" variant="secondary" onClick={() => openSwitcher()}>
            Switch account
          </Button>
          <Button size="sm" variant="ghost" className="border border-border" onClick={() => navigate({ name: 'accounts' })}>
            View account
          </Button>
        </>
      }
      onDismiss={() => {
        dismissed.add(key);
        setDismissedKey(key);
      }}
    >
      {reset}You can wait, start a fresh session later, or intentionally continue with another connected account.
    </Banner>
  );
}

export function DisconnectedAccountCard({ account }: { account: Account }) {
  const openSignIn = useUiStore((s) => s.openSignIn);
  return (
    <div className="flex flex-col gap-3 rounded-card border border-border bg-surface px-4 py-3.5" role="alert">
      <p className="text-[13px] text-text-2">
        <span className="font-mono text-text">{account.alias}</span> needs to be connected again before it can run new sessions.
      </p>
      <div className="flex items-center gap-3 rounded-card border border-warning/70 bg-surface-2 py-2.5 pr-2.5 pl-3 light:border-[color-mix(in_srgb,var(--mux-warning)_45%,var(--mux-border))] light:bg-warning-soft">
        <AccountMonogram account={account} size={28} shape="circle" decorative />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-mono text-[13px] font-semibold text-text">{account.alias}</span>
          <span className="text-[11.5px] text-warning">{signInLossLine(account) ?? 'Disconnected'}</span>
        </div>
        <Button variant="primary" size="sm" onClick={() => openSignIn({ reloginAccountId: account.id })}>
          Reconnect
        </Button>
      </div>
    </div>
  );
}
