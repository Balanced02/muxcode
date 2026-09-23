// Small display formatters for the renderer (DESIGN §6 copy: "18 min ago", "resets 3:45 PM", "+18 −4", "5h 12% · wk 40%").
// Usage/reset text delegates to src/shared/usage/format.ts (ARCHITECTURE §5.7) so the renderer and main never disagree
// (minutes round down per TF 7.3; 99.6 % is never shown as an exhausted 100 %).

import type { AccountUsageState, UsageWindow } from '@shared/models';
import { effectiveUsedPct } from '@shared/usage/classify';
import {
  formatDuration as sharedFormatDuration,
  formatPct as sharedFormatPct,
  formatResetTime as sharedFormatResetTime,
  formatResetsIn as sharedFormatResetsIn,
} from '@shared/usage/format';

// Relative time, clock time, token counts and "+18 −4" live in @shared/format, because the phone shows them too
// (docs/REMOTE.md §7). Re-exported here so the renderer keeps importing its formatters from one place.
export { MINUS, formatClock, formatElapsed, formatLineStats, formatTokens, plural, timeAgo } from '@shared/format';

/** "3:45 PM" today, "Thu 9:00 PM" within 6 days, else "Sep 23 9:00 PM"; '' for an invalid instant (shared/usage/format). */
export function formatResetTime(ts: number, now: number = Date.now()): string {
  return sharedFormatResetTime(ts, now);
}

/** "45m", "1h 12m", "2d 3h"; minutes round down (TF 7.3); under a minute "<1m", zero or negative "0m" (shared/usage/format). */
export function formatDuration(ms: number): string {
  return sharedFormatDuration(ms);
}

/** "12%", clamped 0–100; only a really exhausted window reads "100%"; "—" when unknown (shared/usage/format). */
export function formatPct(pct: number | null | undefined): string {
  return sharedFormatPct(pct ?? null);
}

/** The 5-hour and weekly windows of a usage state (undefined when unknown). */
export function usageWindows(u: AccountUsageState | undefined): { fiveHour?: UsageWindow; week?: UsageWindow } {
  const windows = u?.snapshot?.windows ?? [];
  return { fiveHour: windows.find((w) => w.key === 'five_hour'), week: windows.find((w) => w.key === 'seven_day') };
}

/** Model-scoped windows (Fable weekly, Opus weekly, `model:<name>`): every window except the account-wide five_hour / seven_day. */
export function modelScopedWindows(u: AccountUsageState | undefined): UsageWindow[] {
  return (u?.snapshot?.windows ?? []).filter((w) => w.key !== 'five_hour' && w.key !== 'seven_day');
}

/** "Fable weekly" -> "Fable" (compact usage lines). */
export function shortWindowLabel(w: UsageWindow): string {
  return w.label.replace(/\s+weekly$/i, '') || w.label;
}

/** One line per window for usage details: "Session 12% · resets in 2h 13m · 3:00 PM", "Fable weekly 23% · resets Thu 9:00 PM". */
export function usageDetailLines(u: AccountUsageState | undefined, now: number = Date.now()): string[] {
  return (u?.snapshot?.windows ?? []).map((w) => {
    const pct = windowPct(w, now);
    const reset = w.resetsAt !== null && Number.isFinite(w.resetsAt) && w.resetsAt > now ? ` · ${sharedFormatResetsIn(w.resetsAt, now)}` : '';
    return `${w.label} ${sharedFormatPct(pct)}${reset}`;
  });
}

/** Used percentage of a window as of `now`: 0 once its reset has passed, null when unknown (shared/usage/classify). */
export function windowPct(w: UsageWindow | undefined, now: number = Date.now()): number | null {
  return w ? effectiveUsedPct(w, now) : null;
}

/** "5h 12% · wk 40%" (DESIGN §6.2 / §6.7). Unknown percentages show "—". */
export function formatUsageMini(fiveHourPct: number | null | undefined, weekPct: number | null | undefined): string {
  return `5h ${formatPct(fiveHourPct)} · wk ${formatPct(weekPct)}`;
}

/** Middle-truncate a path for narrow rows: "src/…/CarerHome.tsx". */
export function shortenPath(path: string, max = 48): string {
  if (path.length <= max) return path;
  const parts = path.split('/');
  const file = parts.pop() ?? path;
  if (file.length + 4 >= max) return `…${file.slice(-(max - 1))}`;
  let head = '';
  for (const p of parts) {
    if (head.length + p.length + file.length + 5 > max) break;
    head += `${p}/`;
  }
  return `${head}…/${file}`;
}

/** Replace the user's home prefix with "~" for display. */
export function tildify(path: string, home: string | undefined): string {
  if (!home) return path;
  if (path === home) return '~';
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** "812 B", "9.4 KB", "184 KB", "1.2 MB" — file sizes in the editor status bar and the removal dialogs. Shared with the phone's
 *  Archived list, so both say the same thing about the same file. */
export { formatBytes } from '@shared/format';
