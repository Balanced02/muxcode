// "Remove worktree…" for a session whose worktree MuxCode created (ARCHITECTURE §4 git.previewRemoveWorktree / removeWorktree).
// `git worktree remove` deletes the folder with its ignored files (build output, .env files, node_modules) without asking, so the
// dialog lists what goes (changed and ignored files) before it removes with `force`. The branch stays.

import { useEffect, useState } from 'react';
import type { Conversation, WorktreeRemovalPreview } from '@shared/models';
import { api, errorMessage } from '../../lib/api';
import { tildify } from '../../lib/format';
import { useAppStore } from '../../state/appStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useTerminalStore } from '../../state/terminalStore';
import { ConfirmDialog } from '../home/ConfirmDialog';
import { Skeleton } from '../ui/Surfaces';

export interface RemoveWorktreeDialogProps {
  /** The session whose worktree goes; keep it set while the dialog animates out. */
  conversation: Conversation | undefined;
  open: boolean;
  onOpenChange(open: boolean): void;
}

type PreviewState = { status: 'loading' } | { status: 'ready'; preview: WorktreeRemovalPreview } | { status: 'error'; error: string };

/** Paths shown per list; the rest is counted. */
const LIST_MAX = 50;

export function RemoveWorktreeDialog({ conversation, open, onOpenChange }: RemoveWorktreeDialogProps) {
  const home = useAppStore((s) => s.appInfo?.home);
  const [state, setState] = useState<PreviewState>({ status: 'loading' });
  /** Bumped when main refused the removal (e.g. the worktree changed since the preview): the lists load again. */
  const [reviewRound, setReviewRound] = useState(0);
  const id = conversation?.id;

  useEffect(() => {
    if (!open || !id) return;
    let cancelled = false;
    setState({ status: 'loading' });
    api.git.previewRemoveWorktree(id).then(
      (preview) => !cancelled && setState({ status: 'ready', preview }),
      (err) => !cancelled && setState({ status: 'error', error: errorMessage(err) }),
    );
    return () => {
      cancelled = true;
    };
  }, [open, id, reviewRound]);

  const preview = state.status === 'ready' ? state.preview : undefined;
  const losing = !!preview && (preview.changedFiles.length > 0 || preview.ignoredFiles.length > 0);

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Remove this worktree?"
      confirmLabel={losing ? 'Delete files and remove' : 'Remove worktree'}
      tone="danger"
      confirmDisabled={state.status !== 'ready'}
      onConfirm={async () => {
        if (!conversation || !preview) return;
        // force only for what the user saw listed: main deletes nothing outside `expected` and refuses when the worktree changed since;
        // a worktree that was clean is removed without force (main refuses new changes).
        const { changedFiles, ignoredFiles, ignoredTruncated } = preview;
        try {
          await api.git.removeWorktree(conversation.id, losing ? { force: true, expected: { changedFiles, ignoredFiles, ignoredTruncated } } : { force: false });
        } catch (err) {
          setReviewRound((n) => n + 1);   // show what the worktree holds now; the dialog shows the error and stays open
          throw err;
        }
        void useTerminalStore.getState().closeAll(conversation.id).catch(() => undefined);   // their folder is gone
        void useProjectsStore.getState().loadSummaries();
        useAppStore.getState().pushNotice({ level: 'success', message: `Removed the worktree of “${conversation.title}”` });
      }}
    >
      <div className="flex flex-col gap-3" data-testid="remove-worktree">
        <p>
          The folder <span className="selectable font-mono text-[12px] text-text">{tildify(conversation?.worktree?.path ?? '', home)}</span> is
          deleted. The branch <span className="font-mono text-[12px] text-text">{conversation?.worktree?.branch}</span> and the session's
          transcript stay; the session continues in the project folder.
        </p>
        {state.status === 'loading' && (
          <div aria-busy="true" aria-label="Checking the worktree" className="flex flex-col gap-1.5">
            <Skeleton height={11} width={180} />
            <Skeleton height={11} width={240} />
          </div>
        )}
        {state.status === 'error' && (
          <p role="alert" className="selectable text-[12px] text-error">
            Couldn't check the worktree: {state.error}
          </p>
        )}
        {preview && !losing && <p>It has no changed or ignored files.</p>}
        {preview && preview.changedFiles.length > 0 && (
          <FileList title="Uncommitted changes that are lost" paths={preview.changedFiles} />
        )}
        {preview && preview.ignoredFiles.length > 0 && (
          <FileList title="Ignored files that are deleted too" paths={preview.ignoredFiles} more={preview.ignoredTruncated} />
        )}
      </div>
    </ConfirmDialog>
  );
}

function FileList({ title, paths, more }: { title: string; paths: string[]; more?: boolean }) {
  const shown = paths.slice(0, LIST_MAX);
  const rest = paths.length - shown.length;
  const count = `${paths.length}${more ? '+' : ''}`;
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h3 className="text-[12px] font-semibold text-text">
        {title} <span className="font-mono text-[11px] font-normal text-text-3">{count}</span>
      </h3>
      <ul className="selectable max-h-40 overflow-y-auto rounded-input border border-border bg-surface-2 px-2.5 py-1.5 font-mono text-[11.5px] leading-[18px] text-text-2">
        {shown.map((p) => (
          <li key={p} className="truncate" title={p}>{p}</li>
        ))}
        {(rest > 0 || more) && <li className="text-text-3">…and more</li>}
      </ul>
    </section>
  );
}
