// The confirmation for "delete these unclaimed sessions" (ARCHITECTURE §5.8c, DESIGN §0 R1).
//
// It is RemoveSessionDialog's voice and RemoveSessionDialog's lists, because it is the same promise about the same kinds of file — and one
// difference that has to be said out loud: MuxCode has no record of any of these, so nothing in the app changes when they go.
//
// The paths are already on screen before the button is offered: they came back with the scan, so there is nothing to fetch and nothing to
// take on trust. They travel back with the request as the reviewed set, and main deletes only what is in it.

import type { RemoveStaleResult, ReviewedStaleSessions, StaleSession } from '@shared/models';
import { api } from '../../lib/api';
import { formatBytes, plural, tildify } from '../../lib/format';
import { useAppStore } from '../../state/appStore';
import { ConfirmDialog } from '../home/ConfirmDialog';
import { RemovalList } from '../sidebar/RemovalLists';

export interface RemoveStaleDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The scan these rows came from: main refuses the call if anything has moved since. */
  scannedAt: number;
  sessions: StaleSession[];
  /** Rescan after the deletion, whatever it managed to do. */
  onDone(): void;
}

export function RemoveStaleDialog({ open, onOpenChange, scannedAt, sessions, onDone }: RemoveStaleDialogProps) {
  const home = useAppStore((s) => s.appInfo?.home);
  const paths = sessions.flatMap((s) => s.paths);
  const transcripts = paths.filter((p) => p.kind === 'transcript');
  const fileHistory = paths.filter((p) => p.kind === 'file-history');
  const others = paths.filter((p) => p.kind === 'other');
  const blocked = sessions.flatMap((s) => s.blocked);
  const totalBytes = paths.reduce((sum, p) => sum + (Number.isFinite(p.sizeBytes) ? p.sizeBytes : 0), 0);

  const goes = [
    ...(transcripts.length > 0 ? ['their transcripts'] : []),
    ...(fileHistory.length > 0 ? ['the copies Claude keeps of your own files before it edits them (file-history/)'] : []),
    ...(others.length > 0 ? ['the rest of the files they left in the profile'] : []),
  ];

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={sessions.length === 1 ? 'Delete this session from disk?' : `Delete ${sessions.length} sessions from disk?`}
      confirmLabel="Delete permanently"
      tone="danger"
      confirmDisabled={paths.length === 0}
      onConfirm={async () => {
        const reviewed: ReviewedStaleSessions = {
          scannedAt,
          sessions: sessions.map((s) => ({
            sessionId: s.sessionId,
            configDir: s.configDir,
            paths: s.paths.map((p) => p.path),
            lastModified: s.lastModified,
          })),
        };
        let result: RemoveStaleResult;
        try {
          result = await api.storage.remove(reviewed);
        } catch (err) {
          onDone();   // a refusal means the disk moved on: the list behind this dialog is re-read before it is trusted again
          throw err;
        }
        useAppStore.getState().pushNotice(staleNotice(result));
        onDone();
      }}
    >
      <div className="flex flex-col gap-3" data-testid="remove-stale">
        <p>
          This deletes {plural(sessions.length, 'session')} from disk
          {goes.length > 0 ? `: ${goes.join(', ')} — everything listed below` : ''}. MuxCode has no record of any of them, so nothing in
          the app changes. They can't be resumed afterwards — not here, and not from a terminal. This can't be undone, and the files do
          not go to the Trash.
        </p>
        {transcripts.length > 0 && (
          <RemovalList
            title="Transcripts that are deleted"
            countLabel={`${plural(transcripts.length, 'file')} · ${formatBytes(totalBytes)}`}
            rows={transcripts.map((p) => ({ text: tildify(p.path, home), meta: formatBytes(p.sizeBytes) }))}
          />
        )}
        {fileHistory.length > 0 && (
          <RemovalList
            title="Copies of your own files that are deleted"
            countLabel={plural(fileHistory.reduce((sum, p) => sum + (p.fileCount ?? 0), 0), 'file')}
            rows={fileHistory.map((p) => ({ text: tildify(p.path, home), meta: p.fileCount === undefined ? undefined : plural(p.fileCount, 'file') }))}
          />
        )}
        {others.length > 0 && (
          <RemovalList title="Other files these sessions left in the profile" rows={others.map((p) => ({ text: tildify(p.path, home) }))} />
        )}
        {blocked.length > 0 && (
          <RemovalList title="Left behind" rows={blocked.map((b) => ({ text: tildify(b.what, home), meta: b.reason }))} />
        )}
      </div>
    </ConfirmDialog>
  );
}

/** What the deletion really did, never one fixed sentence (DESIGN §0 R1). */
function staleNotice(result: RemoveStaleResult): { level: 'success' | 'warn'; message: string; detail?: string } {
  if (result.blocked.length > 0) {
    return {
      level: 'warn',
      message: result.deleted.length > 0
        ? `Deleted ${plural(result.deleted.length, 'file')}, but ${plural(result.blocked.length, 'file')} could not be deleted`
        : `Nothing was deleted: ${plural(result.blocked.length, 'file')} could not be removed`,
      detail: result.blocked.map((b) => `${b.what} — ${b.reason}`).join('\n'),
    };
  }
  if (result.deleted.length === 0) return { level: 'success', message: 'There was nothing left to delete' };
  return {
    level: 'success',
    message: `Deleted ${plural(result.removedSessions, 'session')} and ${plural(result.deleted.length, 'file')} from disk`,
    detail: `${formatBytes(result.freedBytes)} freed.`,
  };
}
