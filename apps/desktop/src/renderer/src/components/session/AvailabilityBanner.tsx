import { Hourglass, Unplug, X } from 'lucide-react';
import { forwardRef, useState } from 'react';
import type { Account, AccountUsageState, LimitBlock, LiveSessionState } from '@shared/models';
import { accountAvailability } from '@shared/accounts';
import { formatDuration, formatResetTime } from '../../lib/format';
import { IconButton } from '../ui/IconButton';
import { useNow } from './chat/SessionContext';

export interface AvailabilityState {
  kind: 'limited' | 'disconnected';
  /** The block behind a limit (live session limit wins over the usage monitor's). */
  block?: LimitBlock;
  resetsAt?: number | null;
}

const LIMIT_NAME: Record<string, string> = {
  five_hour: 'Session limit', seven_day: 'Weekly limit', seven_day_opus: 'Opus limit', seven_day_sonnet: 'Sonnet limit',
};

/** "Session limit", "Weekly limit", "Opus limit"…; "Usage limit" when the block (or its kind) is unknown. */
export function limitName(block: LimitBlock | undefined): string {
  return (block && LIMIT_NAME[block.kind]) ?? 'Usage limit';
}

/**
 * Why a session's composer can't send (the session view and Mission Control's reply box say the same thing): switching, the account
 * disconnected, or the account limited. Undefined when it can send.
 */
export function composerDisabledReason(
  phase: LiveSessionState['phase'] | undefined, availability: AvailabilityState | undefined, alias: string | undefined,
): string | undefined {
  if (phase === 'switching') return 'Switching account…';
  if (availability?.kind === 'disconnected') return `${alias ?? 'This account'} needs to be connected again`;
  if (availability?.kind === 'limited') return `${alias ?? 'This account'} isn't available — switch account to continue`;
  return undefined;
}

/**
 * Whether the session account can take new requests (ARCHITECTURE §6 renderer data rules: accountAvailability, never ad-hoc checks),
 * plus the live session's own limit (phase `limited`).
 */
export function sessionAvailability(
  account: Account | undefined, usage: AccountUsageState | undefined, live: LiveSessionState | undefined, now: number,
): AvailabilityState | undefined {
  if (!account) return undefined;
  const info = accountAvailability(account, usage, undefined, now);
  if (info.kind === 'disconnected') return { kind: 'disconnected' };
  const liveBlock = live?.phase === 'limited' && live.accountId === account.id ? live.limit : undefined;
  const liveActive = liveBlock && (liveBlock.resetsAt === null || liveBlock.resetsAt > now);
  if (info.kind === 'limited' || liveActive || (live?.phase === 'limited' && live.accountId === account.id && !liveBlock)) {
    const block = liveActive ? liveBlock : usage?.block;
    return { kind: 'limited', block, resetsAt: block?.resetsAt ?? info.resetsAt ?? null };
  }
  return undefined;
}

export interface AvailabilityBannerProps {
  account: Account;
  state: AvailabilityState;
  onSwitchAccount(): void;
  onViewAccount(): void;
  onReconnect(): void;
  onDismiss(): void;
}

/** Availability banner (DESIGN §6.1, B smqda): pinned under the toolbar while the session account is limited or disconnected. */
export const AvailabilityBanner = forwardRef<HTMLDivElement, AvailabilityBannerProps>(function AvailabilityBanner(
  { account, state, onSwitchAccount, onViewAccount, onReconnect, onDismiss },
  ref,
) {
  const now = useNow(30_000);
  const disconnected = state.kind === 'disconnected';
  const Icon = disconnected ? Unplug : Hourglass;
  const title = disconnected ? `${account.alias} needs to be connected again` : `${account.alias} isn't available for new requests`;

  let detail: string;
  if (disconnected) {
    detail = 'Sign in again to keep working here, or continue this session with another connected account.';
  } else {
    const name = limitName(state.block);
    const resetsAt = state.resetsAt;
    const when = resetsAt !== undefined && resetsAt !== null && resetsAt > now
      ? `${name} resets at ${formatResetTime(resetsAt, now)} (in ${formatDuration(resetsAt - now)}). `
      : '';
    detail = `${when}You can wait, or continue this session with another connected account.`;
  }

  return (
    <div
      ref={ref}
      role="region"
      aria-label="Account availability"
      data-testid="availability-banner"
      data-kind={state.kind}
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface-2 px-5 py-3"
    >
      <Icon size={16} strokeWidth={2} aria-hidden className={disconnected ? 'shrink-0 self-start mt-0.5 text-warning' : 'shrink-0 self-start mt-0.5 text-text-2'} />
      <div className="flex min-w-[240px] flex-1 flex-col gap-0.5">
        <div className="text-[13px] leading-[17px] font-semibold text-text">{title}</div>
        <div className="text-[12px] leading-[1.4] text-text-2">{detail}</div>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {disconnected ? (
          <>
            <BannerButton primary onClick={onReconnect}>Reconnect</BannerButton>
            <BannerButton onClick={onSwitchAccount}>Switch account</BannerButton>
          </>
        ) : (
          <>
            <BannerButton primary onClick={onSwitchAccount}>Switch account</BannerButton>
            <BannerButton onClick={onViewAccount}>View account</BannerButton>
          </>
        )}
        <IconButton icon={X} label="Dismiss" size="sm" onClick={onDismiss} />
      </div>
    </div>
  );
});

function BannerButton({ primary, onClick, children }: { primary?: boolean; onClick(): void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-banner-action
      className={
        primary
          ? 'inline-flex h-[30px] items-center rounded-[7px] bg-surface-3 px-[11px] text-[12.5px] font-semibold text-text transition-colors duration-150 hover:bg-surface-hover hover:brightness-110'
          : 'inline-flex h-[30px] items-center rounded-[7px] px-[11px] text-[12.5px] font-medium text-text-2 transition-colors duration-150 hover:bg-surface-3 hover:text-text'
      }
    >
      {children}
    </button>
  );
}

/**
 * Dismissal remembers the exact state, so a new limit (or a switch to disconnected) shows the banner again.
 * Returns [dismissed, dismiss, restore].
 */
export function useBannerDismissal(key: string): [boolean, () => void, () => void] {
  const [dismissed, setDismissed] = useState<string | null>(null);
  return [dismissed === key, () => setDismissed(key), () => setDismissed(null)];
}
