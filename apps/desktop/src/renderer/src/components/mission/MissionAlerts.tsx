// Account alerts in Mission Control's status bar (DESIGN §6.8): disconnected accounts first, then limited ones, two at most with
// "+N more"; the board and the inbox render the same markup. A disconnected account's alert opens sign-in, a limited one Accounts.

import { cn } from '../../lib/cn';
import { useUiStore } from '../../state/uiStore';
import type { AccountAlert } from './missionModel';

export function MissionAlerts({ alerts }: { alerts: readonly AccountAlert[] }) {
  const ui = useUiStore.getState;
  return (
    <>
      {alerts.slice(0, 2).map((a, i) => (
        <button
          key={a.accountId}
          type="button"
          title={a.text}
          onClick={() => (a.tone === 'error' ? ui().openSignIn({ reloginAccountId: a.accountId }) : ui().navigate({ name: 'accounts' }))}
          className={cn(
            'inline-flex min-w-[132px] shrink items-center gap-1.5 rounded-chip hover:underline',
            a.tone === 'error' ? 'text-error-text' : 'text-warning-text',
            i > 0 && '@max-[780px]/status:hidden',
          )}
          data-testid="mission-alert"
        >
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', a.tone === 'error' ? 'bg-error' : 'bg-warning')} />
          <span className="truncate">{a.text}</span>
        </button>
      ))}
      {alerts.length > 1 && (
        <button
          type="button"
          onClick={() => ui().navigate({ name: 'accounts' })}
          className={cn('shrink-0 rounded-chip text-text-3 hover:text-text-2 hover:underline', alerts.length === 2 && 'hidden @max-[780px]/status:inline')}
          data-testid="mission-alerts-more"
        >
          {/* Two alerts shown, or (narrow) only the first. */}
          <span className="@max-[780px]/status:hidden">+{alerts.length - 2} more</span>
          <span className="hidden @max-[780px]/status:inline">+{alerts.length - 1} more</span>
        </button>
      )}
    </>
  );
}
