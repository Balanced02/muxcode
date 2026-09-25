// "In this session" (DESIGN §6.8 Inbox): the session's latest top-level tool calls (the transcript's own ToolSummaryCard rows, minus the
// task tools and the call the card above is asking about) and its tasks, so the owner decides with context. Counts are honest: "5 of 14"
// over what is loaded, "latest 5" while older history is not.

import { Layers, ListChecks, RotateCw, type LucideIcon } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import type { ChatItem } from '@shared/chat';
import type { TaskItem } from '@shared/models';
import { cn } from '../../../lib/cn';
import type { SessionEntry } from '../../../state/sessionStore';
import { TaskChecklist } from '../../session/chat/TaskChecklist';
import { TOOL_CARD_SURFACE, ToolSummaryCard } from '../../session/chat/ToolCard';
import { TASK_TOOLS, type ToolItem } from '../../session/chat/toolInfo';
import { Button } from '../../ui/Button';
import { ButtonKey } from '../../ui/Kbd';
import { Skeleton } from '../../ui/Surfaces';
import { DIGEST_TOOLS, type InboxItem } from './inboxModel';
import { CAPS_LABEL } from './inboxStyles';

/** Top-level tool calls, oldest first, without task bookkeeping and without the call the pending request is about. */
export function digestTools(items: readonly ChatItem[], excludeToolUseId?: string): ToolItem[] {
  return items.filter((i): i is ToolItem => i.kind === 'tool_use' && !i.parentToolUseId && !TASK_TOOLS.has(i.name) && i.toolUseId !== excludeToolUseId);
}

/**
 * One digest panel, titled inside its own frame as the sample draws it (title · count over a hairline, then the rows). The tool rows
 * are the transcript's ToolSummaryCard as is; the panel supplies the frame, so the card's own border and radius are turned off here by
 * a child selector (cn is clsx, not tailwind-merge: a plain `border-0` would race the card's `border`). The same selectors open both
 * lists to the sample's 28 px row rhythm (22 px tool rows + 6, 18 px task rows + 10), so the two panels read as one table side by side.
 */
function DigestPanel({ icon: Icon, title, count, children, testId }: { icon: LucideIcon; title: string; count: string; children: ReactNode; testId: string }) {
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-card border',
        TOOL_CARD_SURFACE,
        '[&_[data-testid=tool-card]]:rounded-none [&_[data-testid=tool-card]]:border-0 [&_[data-testid=tool-card]]:bg-transparent [&_[data-testid=tool-card]]:py-1.5',
        '[&_[data-testid=tool-card]]:gap-1.5 [&_[data-testid=task-checklist]]:gap-2.5',
      )}
      data-testid={testId}
    >
      <div className="flex h-9 shrink-0 items-center gap-[7px] border-b border-border-soft px-3 text-[12px] font-semibold text-text-2 light:border-border">
        <Icon size={13} aria-hidden className="text-text-3" />
        {title}
        <span className="ml-auto font-mono text-[11px] font-normal text-text-3 tabular">{count}</span>
      </div>
      {children}
    </div>
  );
}

export function SessionDigest({ item, entry, tasks, onRetry }: { item: InboxItem; entry?: SessionEntry; tasks: TaskItem[]; onRetry(): void }) {
  const all = useMemo(() => digestTools(entry?.items ?? [], item.request?.toolUseId), [entry?.items, item.request?.toolUseId]);
  const tools = all.slice(-DIGEST_TOOLS);
  const loading = !entry || (entry.status === 'loading' && entry.items.length === 0) || entry.status === 'idle';
  if (entry?.status === 'error' && entry.items.length === 0) {
    return (
      <section aria-label="In this session" className="mt-6 flex items-center gap-3 text-[12px] text-text-3" data-testid="inbox-digest">
        <span className="min-w-0 flex-1 truncate">Couldn't load this session: {entry.error}</span>
        <Button variant="secondary" size="sm" icon={RotateCw} onClick={onRetry}>Try again</Button>
      </section>
    );
  }
  if (!loading && tools.length === 0 && tasks.length === 0) return null;
  const waitingOnYou = item.kind === 'permission' || item.kind === 'plan' || item.kind === 'question';
  const done = tasks.filter((t) => t.status === 'completed').length;
  const count = entry?.earlier ? `latest ${tools.length}` : `${tools.length} of ${all.length}`;
  // Side by side only when each column keeps a task title on one line (~330 px); narrower, tools then tasks.
  const twoColumns = '@min-[700px]/digest:grid-cols-[1.15fr_1fr]';
  return (
    <section aria-label="In this session" className="@container/digest mt-[26px]" data-testid="inbox-digest">
      <div className="flex h-4 items-center gap-2">
        <span className={CAPS_LABEL}>In this session</span>
        <span className="ml-auto inline-flex items-center gap-[5px] text-[11.5px] text-text-4">
          <ButtonKey>o</ButtonKey> opens the full transcript
        </span>
      </div>
      {loading ? (
        <div className={cn('mt-2.5 grid grid-cols-1 gap-3', twoColumns)} aria-busy="true">
          <Skeleton height={120} rounded="md" />
          <Skeleton height={120} rounded="md" />
        </div>
      ) : (
        <div className={cn('mt-2.5 grid grid-cols-1 gap-3', tools.length > 0 && tasks.length > 0 && twoColumns)}>
          {tools.length > 0 && (
            <DigestPanel icon={Layers} title="Latest tool calls" count={count} testId="inbox-digest-tools">
              <ToolSummaryCard tools={tools} />
            </DigestPanel>
          )}
          {tasks.length > 0 && (
            <DigestPanel icon={ListChecks} title="Tasks" count={`${done} of ${tasks.length}`} testId="inbox-digest-tasks">
              <div className="px-3 py-2">
                <TaskChecklist
                  tasks={tasks}
                  inProgressLabel={waitingOnYou ? 'waiting on you' : 'in progress'}
                  inProgressTone={item.kind === 'permission' || item.kind === 'plan' ? 'warning' : 'primary'}
                />
              </div>
            </DigestPanel>
          )}
        </div>
      )}
    </section>
  );
}
