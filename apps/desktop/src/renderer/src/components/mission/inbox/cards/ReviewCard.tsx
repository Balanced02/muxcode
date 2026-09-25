// Ready to review (DESIGN §6.8 Inbox): the session's uncommitted changes (the folder's git status, watched while shown) and the Git
// tab's own commit box (CommitBox: ⌘↵ commits, single-flight per folder), so a finished session can be committed from here.

import { GitCommitHorizontal } from 'lucide-react';
import { cn } from '../../../../lib/cn';
import { MINUS } from '../../../../lib/format';
import { useGitStatus } from '../../../../state/gitStore';
import { CommitBox } from '../../../panels/CommitBox';
import { Skeleton } from '../../../ui/Surfaces';
import { recordCommit } from '../inboxActions';
import type { InboxItem } from '@shared/inbox/model';
import { CardShell } from './CardShell';

const FILES_SHOWN = 6;

export function ReviewCard({ item, onCommitted }: { item: InboxItem; onCommitted(count: number): void }) {
  const c = item.summary.conversation;
  const git = useGitStatus(c.cwd);
  const files = git.status?.files ?? [];
  const count = files.length || item.summary.changes?.files || 0;
  return (
    <CardShell kind="review" tone="purple" icon={GitCommitHorizontal} title={`Finished with ${count} uncommitted ${count === 1 ? 'file' : 'files'}`}>
      {!git.status ? (
        <Skeleton lines={3} height={11} />
      ) : files.length === 0 ? (
        <p className="-mt-1 text-[12.5px] text-text-2">No uncommitted changes in this folder any more.</p>
      ) : (
        <ul className="-mt-1 flex flex-col gap-0.5" aria-label="Changed files" data-testid="inbox-review-files">
          {files.slice(0, FILES_SHOWN).map((f) => (
            <li key={f.path} className="flex h-[22px] min-w-0 items-center gap-2 font-mono text-[11.5px]">
              <span className="min-w-0 flex-1 truncate text-text-2" title={f.path}>{f.path}</span>
              <span className="flex shrink-0 items-center gap-1.5 tabular">
                {f.additions > 0 && <span className="text-success">+{f.additions}</span>}
                {f.deletions > 0 && <span className="text-error">{MINUS}{f.deletions}</span>}
              </span>
            </li>
          ))}
          {files.length > FILES_SHOWN && <li className="text-[12px] text-text-3">and {files.length - FILES_SHOWN} more</li>}
        </ul>
      )}
      {git.status && files.length > 0 && (
        <div className={cn('overflow-hidden rounded-control border border-border-soft light:border-border')}>
          <CommitBox
            cwd={c.cwd}
            status={git.status}
            sessionTitle={c.title}
            filter="all"
            className="border-t-0"
            onCommitted={({ count: n }) => {
              recordCommit(item, n);
              onCommitted(n);
            }}
          />
        </div>
      )}
    </CardShell>
  );
}
