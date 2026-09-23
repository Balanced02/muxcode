// The Archived screen's sentences: one row's meta line, the total above the list, and what Restore says afterwards
// (ARCHITECTURE §5.8c, DESIGN §6.18, docs/REMOTE.md §3.3).
//
// The rule the Mac's own list is written to, and this one keeps: **say what is on disk, in bytes, before saying it is safe.**
// Archiving keeps every byte and shows nothing, so a list that only said "nothing was deleted" would be reassurance with no
// number behind it.
//
// Pure TypeScript: no React, no React Native. The strings are what the tests assert, which is the only way a React Native
// screen's copy gets checked in this runner (vitest.config.ts).

import { formatBytes, plural, timeAgo } from '@shared/format';

// Re-exported so the screen and its tests have one import site for the Archived list's strings.
export { formatBytes };
import type { ArchivedSession } from '@shared/models';

/**
 * One row's mono line: project · account · when it was archived · what it still costs on disk, in that order — the Mac's row
 * (DESIGN §6.18) with the phone's short `timeAgo`, because the line has a 393 pt screen rather than a settings pane.
 *
 * `archivedAt` and not `updatedAt`: archiving bumps the record, so `updatedAt` answers "when was it put away" only by accident,
 * and only until anything else touches it. The fallback is for a record archived before the field existed.
 */
export function archivedMetaLine(row: ArchivedSession, now: number): string {
  const c = row.conversation;
  return [
    row.projectName,
    row.accountAlias,
    `Archived ${timeAgo(c.archivedAt ?? c.updatedAt, now, 'short')}`,
    // A session whose transcripts are gone can only be forgotten, never resumed, so the row says that instead of "0 B" — which
    // reads as a session that simply never wrote anything (models.ts, ArchivedSession.transcriptsGone).
    row.transcriptsGone ? 'Transcript gone' : formatBytes(row.transcriptBytes),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** "2 sessions · 1.4 MB" — the count and the total, as the Mac's section label carries them. */
export function archivedTotalLine(rows: readonly ArchivedSession[]): string {
  // A size that could not be stat'd comes back as something non-finite; it is skipped rather than poisoning the whole total
  // with NaN, exactly as the desktop's section does.
  const total = rows.reduce((sum, r) => sum + (Number.isFinite(r.transcriptBytes) ? r.transcriptBytes : 0), 0);
  return `${plural(rows.length, 'session')} · ${formatBytes(total)}`;
}

/**
 * What Restore says. "Nothing was started" is the load-bearing half and is the Mac's own wording: a session reappearing in a
 * list could otherwise read as one that had started working again (DESIGN §6.18). The rest names where it went, because this
 * screen deliberately does not navigate there.
 */
export function restoredLine(title: string): string {
  return `Restored “${title}”. It's back on Sessions. Nothing was started.`;
}
