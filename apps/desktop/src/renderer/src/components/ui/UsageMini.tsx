import type { AccountUsageState } from '@shared/models';
import { NEAR_LIMIT_PCT } from '@shared/accounts';
import type { AgentProvider } from '@shared/providers';
import { cn } from '../../lib/cn';
import { formatPct, modelScopedWindows, shortWindowLabel, usageDetailLines, usageWindows, windowPct } from '../../lib/format';
import { Tooltip } from './Tooltip';

export interface UsageMiniProps {
  /** Reads the five_hour and seven_day windows. */
  usage?: AccountUsageState;
  /** The account's provider: a Grok account reads "wk —" before (or without) a snapshot of its credits, never "5h — · wk —". */
  provider?: AgentProvider;
  /** Explicit percentages (override `usage`). */
  fiveHourPct?: number | null;
  weekPct?: number | null;
  /** Show the tiny bars (default true). */
  bars?: boolean;
  /** Clock for expired windows (a window whose reset has passed reads 0 %). Default Date.now(). */
  now?: number;
  /** Tooltip listing every window of the snapshot, model-scoped ones included ("Fable weekly 23% · resets Thu 9:00 PM"). */
  details?: boolean;
  className?: string;
}

function barTone(pct: number | null | undefined): string {
  if (pct === null || pct === undefined) return 'bg-transparent';
  if (pct >= 100) return 'bg-error';
  if (pct >= NEAR_LIMIT_PCT) return 'bg-warning';
  return 'bg-text-3';
}

function Part({ label, pct, bars }: { label: string; pct: number | null | undefined; bars: boolean }) {
  const width = Math.max(0, Math.min(100, pct ?? 0));
  return (
    <span className="inline-flex items-center gap-1">
      <span>{label}</span>
      {bars && (
        <span aria-hidden className="relative inline-block h-[3px] w-4 overflow-hidden rounded-full bg-border">
          <span className={cn('absolute inset-y-0 left-0 rounded-full', barTone(pct))} style={{ width: `${width}%` }} />
        </span>
      )}
      <span className={cn('tabular', pct !== null && pct !== undefined && pct >= NEAR_LIMIT_PCT && (pct >= 100 ? 'text-error' : 'text-warning'))}>{formatPct(pct)}</span>
    </span>
  );
}

/**
 * Compact usage "5h 12% · wk 40%" with tiny bars, mono text-3 (DESIGN §6.2 / §6.7, MuxCode addition). A Grok account (`provider`, or a
 * snapshot tagged `provider: 'grok'`) has one window, its weekly credits: "wk 12%" alone (§2e). A Codex account shows the windows its plan
 * has, one or two (TF 13.11): "wk 12%" alone on a plan with only the weekly one.
 */
export function UsageMini({ usage, provider, fiveHourPct, weekPct, bars = true, now, details = false, className }: UsageMiniProps) {
  const w = usageWindows(usage);
  const at = now ?? Date.now();
  const five = fiveHourPct !== undefined ? fiveHourPct : windowPct(w.fiveHour, at);
  const week = weekPct !== undefined ? weekPct : windowPct(w.week, at);
  const credits = provider === 'grok' || usage?.snapshot?.provider === 'grok';
  const codex = provider === 'codex' || usage?.snapshot?.provider === 'codex';
  const showFive = !credits && (!codex || !!w.fiveHour || fiveHourPct !== undefined);
  const showWeek = !codex || !!w.week || weekPct !== undefined || !showFive;
  const lines = details ? usageDetailLines(usage, at) : [];
  const mini = (
    <span
      className={cn('inline-flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] leading-none whitespace-nowrap text-text-3', className)}
      aria-label={credits ? `Weekly credits ${formatPct(week)}` : [showFive && `5-hour usage ${formatPct(five)}`, showWeek && `weekly usage ${formatPct(week)}`].filter(Boolean).join(', ')}
      role="img"
      data-usage={credits ? 'credits' : undefined}
    >
      {showFive && <Part label="5h" pct={five} bars={bars} />}
      {showFive && showWeek && <span aria-hidden className="text-text-4">·</span>}
      {showWeek && <Part label="wk" pct={week} bars={bars} />}
    </span>
  );
  if (lines.length === 0) return mini;
  return (
    <Tooltip content={<span className="flex flex-col gap-0.5 font-mono text-[11px]">{lines.map((l) => <span key={l}>{l}</span>)}</span>}>
      {mini}
    </Tooltip>
  );
}

/** Model-scoped limits of an account, compact ("Fable 23% · Opus 5%"); nothing when the plan has none (DESIGN §6.7, TF 4.5). */
export function ModelUsageMini({ usage, now, className }: { usage?: AccountUsageState; now?: number; className?: string }) {
  const at = now ?? Date.now();
  const windows = modelScopedWindows(usage).filter((w) => w.usedPct !== null);
  if (windows.length === 0) return null;
  return (
    <span
      className={cn('inline-flex min-w-0 items-center gap-1.5 overflow-hidden font-mono text-[10px] leading-none whitespace-nowrap text-text-4', className)}
      data-testid="model-usage"
    >
      {windows.map((w, i) => {
        const pct = windowPct(w, at);
        return (
          <span key={w.key} className="inline-flex items-center gap-1" title={w.label}>
            {i > 0 && <span aria-hidden>·</span>}
            <span>{shortWindowLabel(w)}</span>
            <span className={cn('tabular', pct !== null && pct >= NEAR_LIMIT_PCT && (pct >= 100 ? 'text-error' : 'text-warning'))}>{formatPct(pct)}</span>
          </span>
        );
      })}
    </span>
  );
}
