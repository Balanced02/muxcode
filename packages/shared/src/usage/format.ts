// Usage text formatting (pure). docs/ARCHITECTURE.md §5.7, TF 4.6 "UI text", DESIGN §6.2 / §6.7.
//
// Clock times use `en-US` in the runtime's local time zone by default. The `…With` variants and every `o` parameter take
// `UsageFormatOptions`, so tests (and callers that need a fixed zone) get deterministic output.

import type { LimitBlock, UsageWindow } from '../models';
import { effectiveUsedPct } from './classify';

export interface UsageFormatOptions {
  locale?: string;                 // BCP 47 tag for clock/day names; default 'en-US'
  timeZone?: string;               // IANA zone; default: the runtime's local zone
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * The runtime's current zone, resolved per call: a cached formatter built without `timeZone` keeps the zone it was created in, so a
 * long-running app would keep printing the old zone's clock after the Mac changes zone.
 */
const localZone = (): string | undefined => {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

function dtf(o: UsageFormatOptions, tag: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const locale = o.locale ?? 'en-US';
  const key = `${tag}|${locale}|${o.timeZone ?? ''}`;
  let f = formatters.get(key);
  if (!f) {
    // An unknown locale or zone falls back (locale first, then zone) instead of throwing in a render path.
    for (const [l, timeZone] of [[locale, o.timeZone], ['en-US', o.timeZone], ['en-US', undefined]] as const) {
      try {
        f = new Intl.DateTimeFormat(l, { ...opts, timeZone });
        break;
      } catch {
        /* try the next fallback */
      }
    }
    f ??= new Intl.DateTimeFormat('en-US', opts);
    formatters.set(key, f);
  }
  return f;
}

/** ICU puts U+202F / U+00A0 before AM/PM in some versions; normalise to a plain space so text is stable across runtimes. */
const plainSpaces = (s: string) => s.replace(/[  ]/g, ' ');

/** Calendar day number of `at` in the zone (days since the epoch of that local date). */
function localDay(at: number, o: UsageFormatOptions): number {
  const parts = dtf({ locale: 'en-US-u-ca-gregory-nu-latn', timeZone: o.timeZone }, 'day', { year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Math.round(Date.UTC(get('year'), get('month') - 1, get('day')) / DAY);
}

/**
 * Clock text for an instant: "3:45 PM" on today's local date, "Thu 9:00 PM" within the next 6 days, else "Sep 23 9:00 PM"
 * (a weekday a week or more away would read as this week's). '' for an invalid instant (Intl throws on NaN / Infinity).
 */
export function formatResetTime(at: number, now: number, o: UsageFormatOptions = {}): string {
  if (!Number.isFinite(at)) return '';
  const zo: UsageFormatOptions = { ...o, timeZone: o.timeZone ?? localZone() };
  const time = plainSpaces(dtf(zo, 'time', { hour: 'numeric', minute: '2-digit' }).format(at));
  const days = Number.isFinite(now) ? localDay(at, zo) - localDay(now, zo) : Number.NaN;
  if (days === 0) return time;
  if (days > 0 && days < 7) return `${plainSpaces(dtf(zo, 'weekday', { weekday: 'short' }).format(at))} ${time}`;
  return `${plainSpaces(dtf(zo, 'monthDay', { month: 'short', day: 'numeric' }).format(at))} ${time}`;
}

/**
 * "45m", "2h 13m", "3h", "2d 4h"; whole minutes rounded down like the TF 7.3 reset text ("3h 12m / 12m / now"), so a duration never
 * crosses a unit early (59m 59s is "59m", not "1h"). Under a minute "<1m"; zero or negative "0m".
 */
export function formatDuration(ms: number): string {
  if (!(ms > 0)) return '0m';
  const minutes = Math.floor(ms / MIN);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60), m = minutes % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(minutes / (24 * 60)), h = Math.floor((minutes % (24 * 60)) / 60);
  return h ? `${d}d ${h}h` : `${d}d`;
}

/** formatResetsIn with explicit locale / time zone. */
export function formatResetsInWith(resetsAt: number | null, now: number, o: UsageFormatOptions): string {
  if (resetsAt === null || !Number.isFinite(resetsAt)) return 'window not started';
  if (!Number.isFinite(now)) return `resets ${formatResetTime(resetsAt, now, o)}`;
  const left = resetsAt - now;
  if (left < MIN) return 'resets now';
  if (left >= DAY) return `resets ${formatResetTime(resetsAt, now, o)}`;
  return `resets in ${formatDuration(left)} · ${formatResetTime(resetsAt, now, o)}`;
}

/**
 * TF 4.6 UI text, local time: "resets in 2h 13m · 3:00 PM" under 24 h ("resets in 45m · 3:00 PM" under an hour; the clock gets a
 * weekday when the reset is not today), "resets Thu 9:00 PM" from 24 h on, "resets now" under a minute or once passed (TF 7.3;
 * minutes round down, so 59m 59s reads "59m" and 23h 59m 59s "23h 59m"), and "window not started" for a null reset. A null reset
 * with non-zero usage is not "not started": use formatWindowReset for windows.
 */
export function formatResetsIn(resetsAt: number | null, now: number): string {
  return formatResetsInWith(resetsAt, now, {});
}

/** Reset text for a window: formatResetsIn, but a null reset reads "window not started" only at 0 % (TF 4.6), else ''. */
export function formatWindowReset(w: UsageWindow, now: number, o: UsageFormatOptions = {}): string {
  if (w.resetsAt === null || !Number.isFinite(w.resetsAt)) return w.usedPct === 0 ? 'window not started' : '';
  return formatResetsInWith(w.resetsAt, now, o);
}

/** Data age (TF 4.6 "always show the source and age"): under a minute "live", then "checked 4m ago", "checked 2h ago", "checked 3d ago". */
export function formatAge(ms: number): string {
  if (!Number.isFinite(ms)) return 'not checked';
  if (ms < MIN) return 'live';
  if (ms < HOUR) return `checked ${Math.floor(ms / MIN)}m ago`;
  if (ms < DAY) return `checked ${Math.floor(ms / HOUR)}h ago`;
  return `checked ${Math.floor(ms / DAY)}d ago`;
}

/** Threshold band (TF 7.4): null/NaN none, <50 ok, <75 warn, <90 high, >=90 critical. */
export function usageBand(pct: number | null): 'none' | 'ok' | 'warn' | 'high' | 'critical' {
  if (pct === null || !Number.isFinite(pct)) return 'none';
  if (pct < 50) return 'ok';
  if (pct < 75) return 'warn';
  if (pct < 90) return 'high';
  return 'critical';
}

/** "12%"; clamped to 0–100 and never rounded up to 100 % unless the window is really exhausted; "—" when unknown. */
export function formatPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  if (pct >= 100) return '100%';
  return `${Math.min(99, Math.max(0, Math.round(pct)))}%`;
}

const COMPACT: [UsageWindow['key'], string][] = [['five_hour', '5h'], ['seven_day', 'wk']];

/**
 * Compact usage for account rows (DESIGN §6.2, §6.7): "5h 12% · wk 40%". Only the session and weekly windows; a missing window is
 * left out, an unknown one reads "5h —", and with `now` a window whose reset has passed reads 0 %. '' when neither window exists.
 */
export function formatCompactUsage(windows: readonly UsageWindow[] | null | undefined, now?: number): string {
  const parts: string[] = [];
  for (const [key, short] of COMPACT) {
    const w = windows?.find((x) => x.key === key);
    if (!w) continue;
    parts.push(`${short} ${formatPct(now === undefined ? w.usedPct : effectiveUsedPct(w, now))}`);
  }
  return parts.join(' · ');
}

const LIMIT_NAME: Readonly<Record<string, string>> = {
  five_hour: 'Session limit', seven_day: 'Weekly limit', seven_day_opus: 'Opus limit', seven_day_sonnet: 'Sonnet limit',
};

/**
 * "Session limit", "Weekly limit", "Opus limit"…; "Usage limit" when the block (or its kind) is unknown. The availability banner and
 * the inbox on both clients name a limit with this one table.
 */
export function limitName(block: Pick<LimitBlock, 'kind'> | undefined): string {
  return (block && LIMIT_NAME[block.kind]) ?? 'Usage limit';
}
