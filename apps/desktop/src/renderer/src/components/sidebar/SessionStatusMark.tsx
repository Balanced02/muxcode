// Leading status mark of a session row (DESIGN §0 R1): grey dot idle, green pulsing dot running, amber dot awaiting you,
// amber hourglass limited, purple branch icon for an idle worktree session. 13 px box so titles line up.

import { GitBranch, Hourglass } from 'lucide-react';
import type { SessionSummary } from '@shared/models';
import { cn } from '../../lib/cn';
import { SESSION_MARK_LABEL, sessionMark, type SessionMarkKind } from './sidebarModel';

export interface SessionStatusMarkProps {
  summary?: SessionSummary;
  /** Explicit kind (overrides `summary`). */
  kind?: SessionMarkKind;
  className?: string;
}

export function SessionStatusMark({ summary, kind: kindProp, className }: SessionStatusMarkProps) {
  const kind = kindProp ?? (summary ? sessionMark(summary) : 'idle');
  const label = SESSION_MARK_LABEL[kind];
  return (
    <span role="img" aria-label={label} title={label} data-mark={kind} className={cn('flex size-[13px] shrink-0 items-center justify-center', className)}>
      {kind === 'limited' ? (
        <Hourglass aria-hidden size={12} strokeWidth={2.2} className="text-warning" />
      ) : kind === 'worktree' ? (
        <GitBranch aria-hidden size={13} strokeWidth={2} className="text-purple" />
      ) : (
        <span
          aria-hidden
          className={cn(
            'block size-[7px] rounded-full',
            kind === 'running' && 'animate-shimmer bg-success',
            kind === 'awaiting' && 'bg-warning',
            kind === 'idle' && 'bg-text-3/70 light:bg-text-4',   // light: ≥ 3:1 on the tinted chrome
          )}
        />
      )}
    </span>
  );
}
