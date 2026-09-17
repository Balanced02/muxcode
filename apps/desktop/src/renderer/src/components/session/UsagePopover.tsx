// Usage popover on the composer account chip (EXTRAS_SPEC Feature 1; like Claude Code `/usage`). Anchored above the chip, it shows the
// live context-window fill (when known) and the account's plan-usage windows from the usage store, with a link to the Accounts page.
// The chip button carries data-testid="composer-account" so the header/composer tests still find it.

import { ChevronRight } from 'lucide-react';
import type { Account } from '@shared/models';
import { NEAR_LIMIT_PCT } from '@shared/accounts';
import { formatWindowReset } from '@shared/usage/format';
import { NEUTRAL_ACCOUNT_COLOR } from '../../lib/accountColor';
import { cn } from '../../lib/cn';
import { formatPct, windowPct } from '../../lib/format';
import { useSessionEntry } from '../../state/sessionStore';
import { useUiStore } from '../../state/uiStore';
import { useUsage } from '../../state/usageStore';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover';

export interface UsagePopoverProps {
  conversationId: string;
  account: Account;
}

/** "787.6k", "1M", "38.4k" — context tokens with one decimal on the k/M (the `/usage` style). */
function formatContextTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(n));
}

/** Bar fill tone by band, mirroring UsageMini/barTone: exhausted → error, near-limit → warning, else a muted fill. */
function barTone(pct: number | null): string {
  if (pct === null) return 'bg-transparent';
  if (pct >= 100) return 'bg-error';
  if (pct >= NEAR_LIMIT_PCT) return 'bg-warning';
  return 'bg-text-3';
}

function Bar({ pct, className }: { pct: number | null; className?: string }) {
  const width = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  return (
    <span aria-hidden className={cn('relative block h-[3px] w-full overflow-hidden rounded-full bg-border', className)}>
      <span className={cn('absolute inset-y-0 left-0 rounded-full', barTone(pct))} style={{ width: `${width}%` }} />
    </span>
  );
}

/** A single plan-usage window row (label, used %, bar, reset text). Reuses the shared usage/format helpers — no re-implemented reset text. */
function WindowRow({ label, pct, reset }: { label: string; pct: number | null; reset: string }) {
  const emphasise = pct !== null && pct >= NEAR_LIMIT_PCT;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-[12px] font-medium text-text">{label}</span>
        <span className={cn('tabular shrink-0 font-mono text-[11px] text-text-2', emphasise && (pct >= 100 ? 'text-error' : 'text-warning'))}>{formatPct(pct)}</span>
      </div>
      <Bar pct={pct} />
      {reset && <span className="text-[10.5px] text-text-4">{reset}</span>}
    </div>
  );
}

export function UsagePopover({ conversationId, account }: UsagePopoverProps) {
  const live = useSessionEntry(conversationId)?.live;
  const usage = useUsage(account.id);
  const navigate = useUiStore((s) => s.navigate);
  const color = account.color ?? NEUTRAL_ACCOUNT_COLOR;
  const now = Date.now();

  const contextWindow = live?.contextWindow;
  const contextKnown = contextWindow !== undefined && contextWindow > 0;
  const usedTokens = live?.contextTokens ?? 0;
  const contextPct = contextKnown ? Math.max(0, Math.min(100, Math.round((usedTokens / contextWindow) * 100))) : null;

  const windows = usage?.snapshot?.windows ?? [];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Usage and limits for ${account.alias}`}
          data-testid="composer-account"
          className="-mx-1 flex min-w-0 items-center gap-1.5 rounded-control px-1 py-0.5 transition-colors duration-150 hover:bg-surface-3 data-[state=open]:bg-surface-3"
        >
          <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
          <span className="truncate font-mono text-[10.5px] text-[color-mix(in_srgb,var(--mux-text-2)_85%,var(--mux-text-3))]">{account.alias}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        width="auto"
        className="w-[320px]"
        aria-label={`Usage for ${account.alias}`}
        data-testid="usage-popover"
      >
        {contextKnown && (
          <div className="flex flex-col gap-2 border-b border-border px-3.5 pt-3 pb-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[12px] font-medium text-text">Context window</span>
              <span className="tabular shrink-0 font-mono text-[11px] text-text-2">
                {formatContextTokens(usedTokens)} / {formatContextTokens(contextWindow)} <span className="text-text-4">({contextPct}%)</span>
              </span>
            </div>
            <Bar pct={contextPct} />
            {live?.autoCompactPct !== undefined && (
              <p className="text-[11px] text-text-3">Compacts automatically at {Math.round(live.autoCompactPct)}%</p>
            )}
          </div>
        )}

        <div className="flex flex-col gap-3 px-3.5 pt-3 pb-3.5">
          <div className="type-section">Plan usage limits{account.planLabel ? ` · ${account.planLabel}` : ''}</div>
          {windows.length > 0 ? (
            windows.map((w) => <WindowRow key={w.key} label={w.label} pct={windowPct(w, now)} reset={formatWindowReset(w, now)} />)
          ) : (
            <p className="text-[11.5px] text-text-3">{usage?.lastProbeError ? usage.lastProbeError : `${account.alias}'s limits appear once MuxCode has checked the account.`}</p>
          )}
        </div>

        <button
          type="button"
          onClick={() => navigate({ name: 'accounts' })}
          className="flex w-full items-center justify-between gap-2 border-t border-border px-3.5 py-2.5 text-left text-[12px] font-medium text-text-2 outline-none transition-colors duration-150 hover:bg-surface-hover focus-visible:bg-surface-hover"
          data-testid="usage-see-breakdown"
        >
          See detailed breakdown
          <ChevronRight size={13} aria-hidden className="shrink-0 text-text-4" />
        </button>
      </PopoverContent>
    </Popover>
  );
}
