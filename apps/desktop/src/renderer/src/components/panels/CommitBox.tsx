import { CircleAlert, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import type { GitStatus } from '@shared/models';
import { cn } from '../../lib/cn';
import { useAppStore } from '../../state/appStore';
import { commitPlan, EMPTY_GIT_STATE, suggestCommitMessage, useGitFilter, useGitStore, type GitFilter } from '../../state/gitStore';
import { Spinner } from '../ui/Spinner';
import { Tooltip } from '../ui/Tooltip';
import { TEXT_MID, TEXT_STRONG_MID } from './panelStyles';
import { useUiStore } from '../../state/uiStore';

export interface CommitBoxProps {
  cwd: string;
  status: GitStatus;
  /** The session title: shown as the placeholder and offered by "Use session title", never committed unless the user takes it. */
  sessionTitle?: string;
  className?: string;
  /** Focus the message field on uiStore.focusCommitMessage() (the Git tab's box; the right panel's box stays put). */
  focusable?: boolean;
  /** What "Commit N files" covers: the Changes panel's filter for the cwd by default; the Git tab, which lists every change, passes 'all'. */
  filter?: GitFilter;
  /** After a commit succeeded (Mission Control's inbox records it and moves on). */
  onCommitted?(info: { count: number; commit?: string }): void;
}

const MAX_MESSAGE_HEIGHT = 96;
/** Focus requests already served (each palette request focuses one box once, also when the box mounts after the request). */
const handledRequests = new Set<number>();

/**
 * A SrMh4 commit box: message field (bg, radius 8, 12 px), mono branch on the left and "Commit N files" on the right. The commit
 * covers the files the Changes filter shows (all changes, or only the staged / unstaged ones). ⌘↵ commits from the field.
 */
export function CommitBox({ cwd, status, sessionTitle, className, focusable, filter: fixedFilter, onCommitted }: CommitBoxProps) {
  const panelFilter = useGitFilter(cwd);
  const filter = fixedFilter ?? panelFilter;
  const git = useGitStore((s) => s.byCwd[cwd] ?? EMPTY_GIT_STATE);
  const commit = useGitStore((s) => s.commit);
  const clearCommitError = useGitStore((s) => s.clearCommitError);
  const pushNotice = useAppStore((s) => s.pushNotice);

  const suggestion = suggestCommitMessage(sessionTitle);
  // The field starts empty: a session title (often a whole prompt) is only a placeholder hint, so Commit stays disabled until the user
  // writes a message or takes the title with "Use session title". The message is the folder's (gitStore), so it survives the box and goes
  // with the session to another window.
  const draft = useGitStore((s) => s.commitMessages[cwd] ?? '');
  const setMessage = useGitStore((s) => s.setCommitMessage);
  const setDraft = (text: string) => setMessage(cwd, text);
  const message = draft;
  const plan = commitPlan({ status, filter, message, committing: git.committing });
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const focusRequest = useUiStore((s) => s.commitFocusRequest);
  // Each request focuses one box once, also when the box mounts right after it (palette → Git tab renders the box later).
  useEffect(() => {
    if (!focusable || focusRequest === 0 || handledRequests.has(focusRequest)) return;
    handledRequests.add(focusRequest);
    fieldRef.current?.focus();
  }, [focusable, focusRequest]);

  useLayoutEffect(() => {
    const el = fieldRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_MESSAGE_HEIGHT)}px`;
  }, [message]);

  const run = async () => {
    if (plan.disabled) return;
    const count = plan.count;
    const result = await commit(cwd, message.trim(), plan.paths, plan.staged ? { staged: true } : undefined);
    if (!result.ok) return;
    setDraft('');
    const on = status.branch ? ` on ${status.branch}` : '';
    pushNotice({
      level: 'success',
      message: `Committed ${count} ${count === 1 ? 'file' : 'files'}${on}`,
      detail: [result.commit, message.trim().split('\n')[0]].filter(Boolean).join(' · '),
    });
    // What git warned about (an embedded repository committed as a gitlink, an identity it made up) is worth seeing.
    if (result.warnings?.length) pushNotice({ level: 'warn', message: 'Git warned about this commit', detail: result.warnings.join('\n') });
    onCommitted?.({ count, commit: result.commit });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void run();
    }
  };

  const branch = status.branch ?? (status.head ? `detached at ${status.head}` : '');

  return (
    <div className={cn('flex shrink-0 flex-col gap-2 border-t border-border p-3', className)} data-testid="commit-box">
      <div className="rounded-control border border-border bg-bg px-2.5 py-2 transition-colors duration-150 focus-within:border-primary">
        <textarea
          ref={fieldRef}
          rows={1}
          value={message}
          onChange={(e) => {
            setDraft(e.target.value);
            if (git.commitError) clearCommitError(cwd);
          }}
          onKeyDown={onKeyDown}
          placeholder={suggestion || 'Commit message'}
          aria-label="Commit message"
          spellCheck={false}
          className={cn(
            'selectable block w-full resize-none bg-transparent text-[12px] leading-[15px] text-text outline-none placeholder:text-text-4',
            'focus-visible:outline-none',
          )}
          style={{ maxHeight: MAX_MESSAGE_HEIGHT }}
        />
      </div>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-text-4" title={branch}>
          {branch}
        </span>
        {suggestion && !draft.trim() && (
          <button
            type="button"
            onClick={() => {
              setDraft(suggestion);
              if (git.commitError) clearCommitError(cwd);
              fieldRef.current?.focus();
            }}
            title={suggestion}
            className={cn('inline-flex h-[22px] shrink-0 items-center rounded-chip px-1.5 text-[11px] transition-colors duration-150 hover:bg-surface-3 hover:text-text', TEXT_MID)}
          >
            Use session title
          </button>
        )}
        {/* Always wrapped: toggling the tooltip off would remount the button (and drop its focus) whenever a commit starts or ends. */}
        <Tooltip content="Commit" shortcut="⌘↵" side="top">
          <button
            type="button"
            onClick={() => void run()}
            disabled={plan.disabled}
            aria-busy={git.committing || undefined}
            className={cn(
              'inline-flex h-[27px] shrink-0 items-center gap-1.5 rounded-control border border-border bg-surface-3 px-[11px] text-[11.5px] font-semibold',
              'transition-colors duration-150 ease-out hover:border-border-strong hover:text-text disabled:pointer-events-none',
              TEXT_STRONG_MID,
              git.committing ? 'disabled:opacity-85' : 'disabled:opacity-50',
            )}
          >
            {git.committing && <Spinner size={12} />}
            {plan.label}
          </button>
        </Tooltip>
      </div>
      {git.commitError && (
        <div
          role="alert"
          className="rounded-control border border-[color-mix(in_srgb,var(--mux-error)_30%,var(--mux-border))] bg-error-soft"
          data-testid="commit-error"
        >
          <div className="flex h-7 items-center gap-1.5 pr-1 pl-2.5 text-[11.5px] font-semibold text-error">
            <CircleAlert size={12} strokeWidth={2.2} aria-hidden />
            <span className="flex-1">Commit failed</span>
            <button
              type="button"
              aria-label="Dismiss commit error"
              onClick={() => clearCommitError(cwd)}
              className="flex size-5 items-center justify-center rounded-[5px] text-text-3 hover:bg-surface-3 hover:text-text"
            >
              <X size={12} aria-hidden />
            </button>
          </div>
          <pre className="selectable max-h-28 overflow-auto px-2.5 pb-2 font-mono text-[10.5px] leading-[15px] break-words whitespace-pre-wrap text-error-text">
            {git.commitError}
          </pre>
        </div>
      )}
    </div>
  );
}
