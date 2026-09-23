// The Archived screen's sentences (ARCHITECTURE §5.8c, DESIGN §6.18, docs/REMOTE.md §3.3).
//
// The assertions worth having are the two places this list can quietly lie: a session whose transcripts are gone reading as one
// that never wrote anything, and a size that could not be stat'd turning the whole total into NaN.

import { describe, expect, it } from 'vitest';

import type { ArchivedSession } from '@shared/models';

import { archivedMetaLine, archivedTotalLine, formatBytes, restoredLine } from '@mobile/session/archived';

import { conversation } from './fixtures';

const NOW = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;

const row = (o: Partial<ArchivedSession> = {}): ArchivedSession => ({
  conversation: { ...conversation('c1', 'Rewrite the importer'), archived: true, archivedAt: NOW - 2 * HOUR },
  projectName: 'Harbor',
  accountAlias: 'claude-work',
  transcriptBytes: 9_400,
  transcriptsGone: false,
  ...o,
});

describe('archivedMetaLine', () => {
  it('reads project · account · when it was archived · what it still costs', () => {
    expect(archivedMetaLine(row(), NOW)).toBe('Harbor · claude-work · Archived 2h · 9.2 KB');
  });

  it('drops the account rather than leaving a gap: a session archived before it ever ran has none', () => {
    const { accountAlias: _drop, ...rest } = row();
    expect(archivedMetaLine(rest as ArchivedSession, NOW)).toBe('Harbor · Archived 2h · 9.2 KB');
  });

  it('says the transcript is gone instead of "0 B", which would read as a session that wrote nothing', () => {
    expect(archivedMetaLine(row({ transcriptBytes: 0, transcriptsGone: true }), NOW)).toContain('Transcript gone');
    expect(archivedMetaLine(row({ transcriptBytes: 0, transcriptsGone: true }), NOW)).not.toContain('0 B');
  });

  it('dates the archive from `archivedAt`, falling back to `updatedAt` only when there is none', () => {
    const c = { ...conversation('c2', 'Tidy the seeds', undefined, NOW - HOUR), archived: true };
    expect(archivedMetaLine(row({ conversation: c }), NOW)).toContain('Archived 1h');
  });
});

describe('archivedTotalLine', () => {
  it('counts the sessions and adds up what they hold', () => {
    // 10,600 bytes: past the 10 KB mark, where the renderer's ramp drops the decimal place.
    expect(archivedTotalLine([row(), row({ transcriptBytes: 1_200 })])).toBe('2 sessions · 10 KB');
    expect(archivedTotalLine([row({ transcriptBytes: 800 })])).toBe('1 session · 800 B');
    expect(archivedTotalLine([])).toBe('0 sessions · 0 B');
  });

  it('skips a size that could not be read rather than totalling to NaN', () => {
    expect(archivedTotalLine([row({ transcriptBytes: 1_024 }), row({ transcriptBytes: Number.NaN })])).toBe('2 sessions · 1.0 KB');
  });
});

describe('formatBytes', () => {
  it('is the renderer\'s own ramp, so the two devices never disagree about one file', () => {
    expect(formatBytes(812)).toBe('812 B');
    expect(formatBytes(9_626)).toBe('9.4 KB');
    expect(formatBytes(188_416)).toBe('184 KB');
    expect(formatBytes(1_258_291)).toBe('1.2 MB');
    expect(formatBytes(-1)).toBe('0 B');
  });
});

describe('restoredLine', () => {
  it('says nothing was started: a session reappearing must not read as one that went back to work', () => {
    expect(restoredLine('Rewrite the importer')).toBe('Restored “Rewrite the importer”. It\'s back on Sessions. Nothing was started.');
  });
});
