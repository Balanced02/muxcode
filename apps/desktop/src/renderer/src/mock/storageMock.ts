// Settings › Storage (ARCHITECTURE §5.8c): the archived sessions, which are in no other list, and the census of Claude sessions on disk
// that nothing in MuxCode claims. Both are here because neither can be seen in the mock otherwise — one needs a session archived for
// real, the other needs orphan transcripts on a real disk.
//
// The stale fixtures cover the three cases the dialog has to render honestly: a whole unclaimed session, an id whose transcript is
// already gone and whose sidecars are not, and a row that cannot be deleted at all because everything in it is a symlink.

import type { ArchivedSession, RemoveStaleResult, ReviewedStaleSessions, StaleScan, StaleSession } from '@shared/models';
import type { MockContext } from './context';

export function createStorageMock(ctx: MockContext) {
  return {
    archived: () => {
      const data = ctx.data;
      const rows = data.conversations
        .filter((c) => c.archived)
        .sort((a, b) => (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt))
        .map((conversation): ArchivedSession => {
          // One discovered row per transcript stands in for the `stat` main does; a session with none reads as "transcript gone".
          const onDisk = data.discovered.filter((d) => conversation.segments.some((s) => s.claudeSessionId === d.sessionId));
          const newest = conversation.segments[conversation.segments.length - 1];
          const alias = newest ? ctx.accountById(newest.accountId)?.alias : undefined;
          const out: ArchivedSession = {
            conversation,
            projectName: data.projects.find((p) => p.id === conversation.projectId)?.name ?? 'Unknown project',
            transcriptBytes: onDisk.reduce((sum, d) => sum + d.sizeBytes, 0) || 412_880,
            transcriptsGone: false,
          };
          if (alias) out.accountAlias = alias;
          return out;
        });
      return ctx.reply(rows);
    },
    scan: () => ctx.reply(MOCK_STALE_SCAN(ctx.now())),
    remove: (reviewed: ReviewedStaleSessions) => {
      // The mock deletes nothing; it answers in the shape the dialog reads, including a row it could not remove.
      const rows = reviewed.sessions ?? [];
      const paths = rows.flatMap((r) => r.paths);
      const result: RemoveStaleResult = {
        deleted: paths,
        freedBytes: paths.length * 96_400,
        removedSessions: rows.length,
        blocked: [],
      };
      return ctx.reply(result);
    },
  };
}

const HOME = '/Users/alex';
const SID_ORPHAN = '00000000-0000-4000-9000-0000000e0001';
const SID_SIDECAR = '00000000-0000-4000-9000-0000000e0002';
const SID_LINKED = '00000000-0000-4000-9000-0000000e0003';
const DAY = 24 * 60 * 60 * 1000;

/** One scan whose counts add up: 312 on disk, 271 claimed, 3 live, 3 listed below. */
function MOCK_STALE_SCAN(now: number): StaleScan {
  const sessions: StaleSession[] = [
    {
      sessionId: SID_ORPHAN, configDir: null, accountAlias: 'claude', reason: 'no-record',
      transcriptPath: `${HOME}/.claude/projects/-Users-alex-Projects-atlas/${SID_ORPHAN}.jsonl`,
      cwd: `${HOME}/Projects/atlas`, title: 'Atlas deploy script', firstPrompt: 'Why does the deploy script hang on the migration step?',
      lastModified: now - 64 * DAY, sizeBytes: 1_284_311, fileCount: 3,
      paths: [
        { path: `${HOME}/.claude/projects/-Users-alex-Projects-atlas/${SID_ORPHAN}.jsonl`, kind: 'transcript', dir: false, sizeBytes: 1_184_311 },
        { path: `${HOME}/.claude/projects/-Users-alex-Projects-atlas/${SID_ORPHAN}`, kind: 'other', dir: true, sizeBytes: 0 },
        { path: `${HOME}/.claude/file-history/${SID_ORPHAN}`, kind: 'file-history', dir: true, sizeBytes: 100_000, fileCount: 12 },
      ],
      blocked: [], deletable: true,
    },
    {
      sessionId: SID_SIDECAR, configDir: `${HOME}/.claude-work`, accountAlias: 'claude-work', reason: 'sidecar-only',
      title: 'Leftover session files', lastModified: now - 120 * DAY, sizeBytes: 402_004, fileCount: 2,
      paths: [
        { path: `${HOME}/.claude-work/file-history/${SID_SIDECAR}`, kind: 'file-history', dir: true, sizeBytes: 402_004, fileCount: 31 },
        { path: `${HOME}/.claude-work/debug/${SID_SIDECAR}.txt`, kind: 'other', dir: false, sizeBytes: 0 },
      ],
      blocked: [], deletable: true,
    },
    {
      sessionId: SID_LINKED, configDir: null, accountAlias: 'claude', reason: 'no-record',
      transcriptPath: `${HOME}/.claude/projects/-Users-alex-Projects-linked/${SID_LINKED}.jsonl`,
      cwd: `${HOME}/Projects/linked`, title: 'Symlinked transcript', lastModified: now - 8 * DAY, sizeBytes: 0, fileCount: 0,
      paths: [],
      blocked: [{
        what: `${HOME}/.claude/projects/-Users-alex-Projects-linked/${SID_LINKED}.jsonl`, kind: 'transcript',
        reason: 'It is a symbolic link, and MuxCode never follows one out of the profile to delete what it points at.',
      }],
      deletable: false,
    },
  ];
  return {
    scannedAt: now, profiles: 3, onDisk: 312, claimed: 271, liveSkipped: 3,
    sessions, totalBytes: sessions.reduce((sum, s) => sum + s.sizeBytes, 0),
    truncated: false, unreadable: [],
  };
}
