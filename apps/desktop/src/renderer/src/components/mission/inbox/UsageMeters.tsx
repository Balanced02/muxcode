// Account usage in the inbox toolbar (DESIGN §6.8 Inbox): one meter per account — monogram, alias, the five-hour window's fill in the
// account's colour (warning tone near the limit), the percentage — or, for a limited account, a full warning bar and "limited · resets
// 3:40 PM"; a disconnected one says "needs sign-in" and opens sign-in. Real data only: usageWindows / windowPct / accountAvailability.
// Narrow toolbars drop the caption, then the aliases, then the meters (the status bar still names limited accounts). A Grok account has
// no five-hour window: its meter is its weekly credits, "wk" before the percentage (grok design D9, DESIGN §6.22).

import { Hourglass } from 'lucide-react';
import type { Account, AccountUsageState } from '@shared/models';
import { NEAR_LIMIT_PCT, accountAvailability } from '@shared/accounts';
import { providerOf } from '@shared/providers';
import { cn } from '../../../lib/cn';
import { formatPct, usageDetailLines, usageWindows, windowPct } from '../../../lib/format';
import { useUiStore } from '../../../state/uiStore';
import { AccountMonogram } from '../../ui/Account';
import { Tooltip } from '../../ui/Tooltip';

export function UsageMeters({ accounts, usage, now }: {
  accounts: readonly Account[];
  usage: Readonly<Record<string, AccountUsageState | undefined>>;
  now: number;
}) {
  const ui = useUiStore.getState;
  if (accounts.length === 0) return null;
  return (
    <div className="flex shrink-0 items-center gap-3.5 whitespace-nowrap @max-[860px]/toolbar:hidden" data-testid="inbox-usage">
      <span className="-mr-1 text-[11px] text-text-3 @max-[1040px]/toolbar:hidden">5h usage</span>
      {accounts.map((a) => {
        const u = usage[a.id];
        const av = accountAvailability(a, u, undefined, now);
        const credits = providerOf(a) === 'grok' || u?.snapshot?.provider === 'grok';
        const windows = usageWindows(u);
        // A Codex plan may have only the weekly window (TF 13.11): the meter reads that one then.
        const weekly = !credits && !windows.fiveHour && !!windows.week && (providerOf(a) === 'codex' || u?.snapshot?.provider === 'codex');
        const pct = windowPct(credits || weekly ? windows.week : windows.fiveHour, now);
        const limited = av.kind === 'limited';
        const disconnected = av.kind === 'disconnected';
        const label = disconnected
          ? `${a.alias}, needs sign-in`
          : limited
            ? `${a.alias}, ${av.label.charAt(0).toLowerCase()}${av.label.slice(1)}`
            : `${a.alias}, ${credits ? 'weekly credits' : weekly ? 'weekly usage' : '5-hour usage'} ${formatPct(pct)}`;
        const lines = usageDetailLines(u, now);
        const near = pct !== null && pct >= NEAR_LIMIT_PCT;
        return (
          <Tooltip key={a.id} content={lines.length ? lines.join(' · ') : 'Usage not known yet'}>
            <button
              type="button"
              aria-label={label}
              onClick={() => (disconnected ? ui().openSignIn({ reloginAccountId: a.id }) : ui().navigate({ name: 'accounts' }))}
              className="flex h-7 items-center gap-[7px] rounded-chip px-0.5 transition-colors duration-150 hover:bg-surface-2"
              data-testid="inbox-usage-meter"
              data-account-id={a.id}
            >
              <AccountMonogram account={a} size={17} variant="outline" decorative />
              <span className="font-mono text-[11px] text-text-2 @max-[1180px]/toolbar:hidden">{a.alias}</span>
              {!disconnected && (
                <span aria-hidden className="block h-1 w-10 overflow-hidden rounded-[2px] bg-surface-3">
                  <i
                    className={cn('block h-full rounded-[2px]', (limited || near) && 'bg-warning')}
                    style={{ width: `${limited ? 100 : Math.max(0, Math.min(100, pct ?? 0))}%`, ...(limited || near ? {} : { backgroundColor: a.color }) }}
                  />
                </span>
              )}
              {limited ? (
                <span className="inline-flex h-5 items-center gap-[5px] rounded-[5px] border border-warning-border bg-warning-soft px-[7px] text-[11px] font-medium text-warning-text">
                  <Hourglass size={11} strokeWidth={2.2} aria-hidden />
                  {av.label.charAt(0).toLowerCase()}{av.label.slice(1)}
                </span>
              ) : disconnected ? (
                <span className="inline-flex h-5 items-center rounded-[5px] border border-[color-mix(in_srgb,var(--mux-error)_30%,var(--mux-border))] bg-error-soft px-[7px] text-[11px] font-medium text-error-text">
                  needs sign-in
                </span>
              ) : (
                <span className="text-left font-mono text-[11px] text-text-3 tabular">
                  {credits && <span className="mr-[3px]">wk</span>}
                  <span className="inline-block w-[26px]">{formatPct(pct)}</span>
                </span>
              )}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
