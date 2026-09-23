// "Delete session and transcripts…" (DESIGN §0 R1): deleting a session now deletes the whole footprint Claude keeps for it — every
// segment's transcript and the verbatim `.superseded-*` copies beside it, the `<sid>/` subagent sidecar, the rest of the per-session
// files, and `file-history/<sid>/`, which is the CLI's pre-edit copies of the owner's OWN source files (TF 3.1, TF 3.7) — plus the
// worktree MuxCode created for it. None of it is recoverable.
//
// So the dialog asks conversations.previewRemove first and says only what that preview reports. It names file-history separately from
// the transcripts, because those are the owner's code and folding them into the word "transcripts" would be untrue; and it makes the
// strong promise ("it can't be resumed afterwards") only when no transcript is staying behind — a refused transcript is still a
// transcript, and `claude --resume` still opens it. The action stays disabled until the preview is on screen.

import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { Conversation, RemoveConversationOptions, RemoveConversationPreview } from '@shared/models';
import { api, errorMessage } from '../../lib/api';
import { formatBytes, plural, tildify } from '../../lib/format';
import { useAppStore } from '../../state/appStore';
import { ConfirmDialog, type DialogChoice } from '../home/ConfirmDialog';
import { RadioCard, RadioCardGroup } from '../ui/Controls';
import { Badge } from '../ui/Badge';
import { Skeleton } from '../ui/Surfaces';
import { RemovalList, WorktreeLosses } from './RemovalLists';

export interface RemoveSessionDialogProps {
  /** The session that goes; keep it set while the dialog animates out. */
  conversation: Conversation | undefined;
  open: boolean;
  onOpenChange(open: boolean): void;
  /**
   * Runs the removal with the options the owner actually chose (the dialog owns the working-tree decision, so it builds them); the
   * dialog shows its error and stays open. `expected` is always the lists on screen at the moment of the click.
   */
  onRemove(conversation: Conversation, options: RemoveConversationOptions): Promise<void>;
}

type PreviewState =
  | { status: 'loading' }
  | { status: 'ready'; preview: RemoveConversationPreview }
  | { status: 'error'; error: string };

/** The mono inline path style for the few paths the copy names outside the lists. */
const MONO = 'selectable font-mono text-[12px] text-text';

/** "a", "a and b", "a, b and c" — the things this removal really deletes, named in one sentence. */
function sentenceList(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function RemoveSessionDialog({ conversation, open, onOpenChange, onRemove }: RemoveSessionDialogProps) {
  const home = useAppStore((s) => s.appInfo?.home);
  const [state, setState] = useState<PreviewState>({ status: 'loading' });
  /** Bumped when main refused the removal: the preview loads again, so the lists tell the truth about what is still there. */
  const [reviewRound, setReviewRound] = useState(0);
  /**
   * What to do about the app-created worktree. It defaults to 'delete', which is what this dialog always did — a session's worktree is
   * the session's, and the owner opened a menu item that says "and transcripts". 'keep' needs nothing in main: omitting the key is
   * already the supported shape (there is deliberately no `worktree: true`), so `RemoveConversationOptions` gains no field and the
   * `removeOptions` guard that refuses these from a phone stays exactly as airtight (REMOTE.md §3.3).
   */
  const [worktreeChoice, setWorktreeChoice] = useState<'delete' | 'keep'>('delete');
  const id = conversation?.id;

  useEffect(() => {
    if (open) setWorktreeChoice('delete');   // a decision does not carry over to the next session the dialog is opened for
  }, [open, id]);

  useEffect(() => {
    if (!open || !id) return;
    let cancelled = false;
    setState({ status: 'loading' });
    api.conversations.previewRemove(id).then(
      (preview) => !cancelled && setState({ status: 'ready', preview }),
      (err) => !cancelled && setState({ status: 'error', error: errorMessage(err) }),
    );
    return () => {
      cancelled = true;
    };
  }, [open, id, reviewRound]);

  const preview = state.status === 'ready' ? state.preview : undefined;
  const transcripts = preview?.transcripts ?? [];
  const fileHistory = preview?.fileHistory ?? [];
  const otherPaths = preview?.otherPaths ?? [];
  const totalBytes = transcripts.reduce((sum, t) => sum + (Number.isFinite(t.sizeBytes) ? t.sizeBytes : 0), 0);
  const worktree = preview?.worktree;
  const blocked = preview?.blocked ?? [];
  // A transcript that stays is the one thing that keeps the session openable: `claude --resume <sid>` still finds it.
  const staysResumable = blocked.some((b) => b.kind === 'transcript');
  const keepWorktree = !!worktree && worktreeChoice === 'keep';
  // The lead paragraph must stay a function of what is actually about to be deleted, so a kept working tree drops out of it.
  const goes = [
    ...(transcripts.length > 0 ? ['its transcripts, with the subagent files beside them'] : []),
    ...(fileHistory.length > 0 ? ['the copies Claude keeps of your own files before it edits them (file-history/)'] : []),
    ...(otherPaths.length > 0 ? ['the rest of the files this session left in the profile'] : []),
    ...(worktree && !keepWorktree ? ['its worktree'] : []),
  ];
  const worktreePath = conversation?.worktree?.path;
  /**
   * The same way out as RemoveWorktreeDialog's: commit the uncommitted files, then read the preview again. It removes nothing, so the
   * owner still picks a card afterwards. `git.commit` reports failure as `{ ok: false, error }` rather than throwing.
   */
  const choices: DialogChoice[] = worktree && worktreePath && worktree.changedFiles.length > 0 && !keepWorktree
    ? [{
        label: 'Commit changes first',
        run: async () => {
          const result = await api.git.commit(worktreePath, `Work in progress on ${worktree.branch}`);
          if (!result.ok) throw new Error(result.error ?? "The commit didn't go through");
          setReviewRound((n) => n + 1);
        },
      }]
    : [];

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={conversation ? `Delete “${conversation.title}”?` : 'Delete session'}
      confirmLabel={keepWorktree ? 'Delete session, keep the working tree' : 'Delete permanently'}
      tone="danger"
      confirmDisabled={state.status !== 'ready'}
      choices={choices}
      onConfirm={async () => {
        if (!conversation || !preview) return;
        try {
          // `expected` is the lists on screen right now: main refuses if git has moved on, so nothing an agent wrote after the dialog
          // was read is deleted unseen. Keeping the tree simply omits the key — the shape main already supports.
          await onRemove(conversation, {
            transcripts: true,
            ...(preview.worktree && !keepWorktree ? { worktree: { expected: preview.worktree } } : {}),
          });
        } catch (err) {
          // Main refuses when the worktree changed since these lists were drawn, and a part-way failure leaves other things: either
          // way the preview is read again, so what is on screen under the error message is what is on disk right now.
          setReviewRound((n) => n + 1);
          throw err;
        }
      }}
    >
      <div className="flex flex-col gap-3" data-testid="remove-session">
        {/* Nothing is claimed before the preview answers: until then the dialog only promises the record goes. */}
        {!preview && <p>This removes the session from MuxCode. What else it deletes on disk is being checked first.</p>}
        {preview && (
          <p>
            {goes.length > 0
              ? `This deletes the session from MuxCode, and deletes from disk ${sentenceList(goes)} — everything listed below.`
              : 'This removes the session from MuxCode.'}{' '}
            <Resumability transcriptsGo={transcripts.length > 0} staysResumable={staysResumable} nothingFound={goes.length === 0 && blocked.length === 0} />{' '}
            This can't be undone.
          </p>
        )}
        {state.status === 'loading' && (
          <div aria-busy="true" aria-label="Checking what will be deleted" className="flex flex-col gap-1.5">
            <Skeleton height={11} width={200} />
            <Skeleton height={11} width={260} />
          </div>
        )}
        {state.status === 'error' && (
          <p role="alert" className="selectable text-[12px] text-error">
            Couldn't check what would be deleted: {state.error}
          </p>
        )}
        {preview && transcripts.length > 0 && (
          <RemovalList
            title="Transcripts that are deleted"
            countLabel={`${plural(transcripts.length, 'file')} · ${formatBytes(totalBytes)}`}
            rows={transcripts.map((t) => ({ text: tildify(t.path, home), meta: t.accountAlias }))}
          />
        )}
        {/* The owner's own source files, never folded into the word "transcripts". */}
        {fileHistory.length > 0 && (
          <RemovalList
            title="Copies of your own files that are deleted"
            countLabel={plural(fileHistory.reduce((sum, d) => sum + (Number.isFinite(d.fileCount) ? d.fileCount : 0), 0), 'file')}
            rows={fileHistory.map((d) => ({ text: tildify(d.path, home), meta: plural(d.fileCount, 'file') }))}
          />
        )}
        {otherPaths.length > 0 && (
          <RemovalList title="Other files this session left in the profile" rows={otherPaths.map((p) => ({ text: tildify(p, home) }))} />
        )}
        {/*
          * The working tree is the one part of a removal that is not obviously the session's to destroy: it holds files the owner wrote,
          * and `git worktree remove` takes the ignored ones (node_modules, .env, build output) without asking. So it is a choice, with
          * both outcomes named, rather than a warning the owner can only accept or cancel.
          */}
        {worktree && (
          <>
            <p>
              It has a worktree at <span className={MONO}>{tildify(worktree.path, home)}</span>. The branch{' '}
              <span className="font-mono text-[12px] text-text">{worktree.branch}</span> stays either way.
            </p>
            <RadioCardGroup aria-label="What to do with the working tree" value={worktreeChoice} onValueChange={(v) => setWorktreeChoice(v as 'delete' | 'keep')}>
              <RadioCard
                value="delete"
                title="Delete the working tree too"
                badge={<Badge variant="soft" tone="primary">Recommended</Badge>}
                recommended
                description={
                  worktree.changedFiles.length > 0 || worktree.ignoredFiles.length > 0
                    ? `The folder goes with ${plural(worktree.changedFiles.length, 'changed file')} and ${plural(worktree.ignoredFiles.length, 'ignored entry', 'ignored entries')}${worktree.ignoredTruncated ? ' or more' : ''}, listed below.`
                    : 'The folder goes. It has no changed or ignored files.'
                }
              />
              <RadioCard
                value="keep"
                title="Keep the working tree"
                description="The folder and everything in it stay on disk. MuxCode stops tracking the session, so nothing here will offer to clean it up later."
              />
            </RadioCardGroup>
            {!keepWorktree && <WorktreeLosses preview={worktree} empty={<p>The worktree has no changed or ignored files.</p>} />}
            {/* Both halves have to be said: the way out, and the limit of it. A commit saves tracked work and cannot touch ignored files. */}
            {!keepWorktree && (choices.length > 0 || worktree.ignoredFiles.length > 0) && (
              <p className="text-[12px] text-text-2">
                {choices.length > 0 && (
                  <>
                    “Commit changes first” commits the uncommitted files onto{' '}
                    <span className="font-mono text-[12px] text-text">{worktree.branch}</span> and checks again, so the branch keeps them.{' '}
                  </>
                )}
                {worktree.ignoredFiles.length > 0 && 'Ignored files are not tracked by git, so a commit cannot save those.'}
              </p>
            )}
          </>
        )}
        {blocked.length > 0 && (
          <section aria-label="Left behind" className="flex flex-col gap-1">
            <h3 className="text-[12px] font-semibold text-text">
              Left behind <span className="font-mono text-[11px] font-normal text-text-3">{blocked.length}</span>
            </h3>
            <ul className="selectable flex flex-col gap-1 rounded-input border border-border bg-surface-2 px-2.5 py-1.5 text-[12px] leading-[17px] text-text-2">
              {blocked.map((b) => (
                <li key={`${b.what}:${b.reason}`}>
                  <span className="font-mono text-[11.5px] break-all text-text">{tildify(b.what, home)}</span>
                  <span className="text-text-3"> — {b.reason}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </ConfirmDialog>
  );
}

/**
 * The one sentence about resuming, and the only place the dialog is allowed to promise the session is gone for good. A transcript in
 * `blocked` means the session survives this removal, however much else goes, so the promise is withheld and the opposite is said.
 */
function Resumability({ transcriptsGo, staysResumable, nothingFound }: { transcriptsGo: boolean; staysResumable: boolean; nothingFound: boolean }): ReactNode {
  if (staysResumable) {
    return transcriptsGo
      ? 'Not every transcript can be deleted: the ones under “Left behind” stay on disk, so the session can still be resumed from a terminal.'
      : "Its transcripts can't be deleted — they stay on disk, listed under “Left behind”, so the session can still be resumed from a terminal.";
  }
  if (transcriptsGo) return "It can't be resumed afterwards — not here, and not from a terminal.";
  if (nothingFound) return 'MuxCode found nothing on disk for this session.';
  return 'No transcript of it was found to delete.';
}
