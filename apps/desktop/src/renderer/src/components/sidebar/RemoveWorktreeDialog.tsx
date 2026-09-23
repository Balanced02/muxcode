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
import { ConfirmDialog, type DialogChoice } from '../home/ConfirmDialog';
import { Skeleton } from '../ui/Surfaces';
import { WorktreeLosses, worktreeLoses } from './RemovalLists';

export interface RemoveWorktreeDialogProps {
  /** The session whose worktree goes; keep it set while the dialog animates out. */
  conversation: Conversation | undefined;
  open: boolean;
  onOpenChange(open: boolean): void;
}

type PreviewState = { status: 'loading' } | { status: 'ready'; preview: WorktreeRemovalPreview } | { status: 'error'; error: string };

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
  const losing = worktreeLoses(preview);
  const worktreePath = conversation?.worktree?.path;

  /**
   * The way out that is not "lose the work": commit what is uncommitted, then read the lists again. It deliberately does NOT remove
   * anything — the owner still decides — and it cannot promise to save the ignored files, because git does not track them, so the copy
   * beside it says so. `git.commit` reports failure as `{ ok: false, error }` instead of throwing, so the result has to be checked.
   */
  const choices: DialogChoice[] = preview && worktreePath && preview.changedFiles.length > 0
    ? [{
        label: 'Commit changes first',
        run: async () => {
          const result = await api.git.commit(worktreePath, `Work in progress on ${preview.branch}`);
          if (!result.ok) throw new Error(result.error ?? "The commit didn't go through");
          setReviewRound((n) => n + 1);
        },
      }]
    : [];

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Remove this worktree?"
      confirmLabel={losing ? 'Delete files and remove' : 'Remove worktree'}
      tone="danger"
      confirmDisabled={state.status !== 'ready'}
      choices={choices}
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
        {preview && <WorktreeLosses preview={preview} />}
        {choices.length > 0 && (
          <p className="text-[12px] text-text-2">
            “Commit changes first” commits the uncommitted files onto{' '}
            <span className="font-mono text-[12px] text-text">{preview?.branch}</span> and checks again, so the branch keeps them. Ignored
            files are not tracked by git, so a commit cannot save those.
          </p>
        )}
      </div>
    </ConfirmDialog>
  );
}
