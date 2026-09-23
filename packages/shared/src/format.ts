// Display formatters every client shares: relative time, clock time, token counts and "+18 −4" (DESIGN §6 copy). Pure TS.
//
// Extracted from the renderer's lib/format.ts for the same reason as transcript/items.ts and diff.ts (docs/REMOTE.md §7): the
// phone shows "18 min ago" beside a session and "3:12 PM" under a turn, and a second copy of those rules is a second set of
// rounding bugs. The renderer re-exports these names, so its call sites are unchanged.
//
// Usage and reset text is NOT here: it lives in usage/format.ts, which main and the renderer already share.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** U+2212 minus, as in the design's "+18 −4" — not a hyphen, which is visibly shorter beside a `+`. */
export const MINUS = '−';

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "3:45 PM" */
export function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/**
 * Relative time. `short`: "now", "12s", "18m", "2h", "Yesterday", "Tue", "Sep 3" (activity feed, Mission Control cards, the
 * phone's session rows). `long`: "just now", "18 min ago", "2 hours ago", "Yesterday", "Tuesday", "Sep 3" (home workspace rows).
 */
export function timeAgo(ts: number, now: number = Date.now(), style: 'short' | 'long' = 'short'): string {
  const diff = Math.max(0, now - ts);
  const long = style === 'long';
  if (diff < (long ? MIN : 5_000)) return long ? 'just now' : 'now';
  if (diff < MIN) return `${Math.floor(diff / 1000)}s`;
  if (diff < HOUR) {
    const m = Math.floor(diff / MIN);
    return long ? `${m} min ago` : `${m}m`;
  }
  const d = new Date(ts);
  const n = new Date(now);
  if (diff < 12 * HOUR || sameDay(d, n)) {
    const h = Math.floor(diff / HOUR);
    return long ? `${h} ${h === 1 ? 'hour' : 'hours'} ago` : `${h}h`;
  }
  const yesterday = new Date(now - DAY);
  if (sameDay(d, yesterday)) return 'Yesterday';
  if (diff < 6 * DAY) return d.toLocaleDateString('en-US', { weekday: long ? 'long' : 'short' });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** 38400 -> "38k", 1_250_000 -> "1.3M", 950 -> "950". */
export function formatTokens(n: number | undefined | null): string {
  if (n === undefined || n === null) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

/** "+18 −4"; zero sides are omitted ("+41"), both zero gives "0". */
export function formatLineStats(additions: number, deletions: number): string {
  const parts = [additions > 0 ? `+${additions}` : '', deletions > 0 ? `${MINUS}${deletions}` : ''].filter(Boolean);
  return parts.length ? parts.join(' ') : '0';
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "41s", "1m 12s", "2m" — how long a turn took (the transcript's turn footer). */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
}

/**
 * "812 B", "9.4 KB", "184 KB", "1.2 MB" — file and transcript sizes, wherever a surface says what is on disk: the Mac's removal
 * dialogs and editor status bar, the phone's Archived list. One definition because the two devices must not disagree about the size
 * of the same file.
 *
 * Not to be confused with the private one in `transcript/tools.ts`: that one has its own rounding for a tool's right-aligned meta
 * column and no guard for a negative or non-finite size, which is correct there and wrong here.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
