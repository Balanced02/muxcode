// One queue row (DESIGN §6.8 Inbox): kind tile, title · project, the age (how long it has waited, or the board's card time), the account
// monogram, and the second line — what it asks, from real fields (inboxModel rowLine). The selected row shows the keys that answer it;
// a row cleared a moment ago says so ("✓ allowed"). `compact` is the "Up next" rendering of the same row.

import { Check } from 'lucide-react';
import type { KeyboardEvent, MouseEvent } from 'react';
import type { Account } from '@shared/models';
import { cn } from '../../../lib/cn';
import { MINUS } from '../../../lib/format';
import { AccountMonogram } from '../../ui/Account';
import { Spinner } from '../../ui/Spinner';
import type { InboxItem, RowLine } from '@shared/inbox/model';
import { KIND_TONE, TILE_TONE, VERB_TONE, itemIcon } from './inboxStyles';
import { useIsPopped, useSessionHost } from '../../../state/windowsStore';
import { OwnWindowBadge } from '../../windows/OwnWindowBadge';

export interface InboxRowProps {
  item: InboxItem;
  line: RowLine;
  time: string;
  projectName: string;
  account?: Account;
  selected?: boolean;
  /** The selected row's key caps ("a d", "1 2 3"). */
  keys?: string[];
  /** "allowed": this session was cleared within the last minute. */
  justTag?: string;
  ariaLabel?: string;
  onSelect?(e: MouseEvent): void;
  onKeyDown?(e: KeyboardEvent): void;
  compact?: boolean;
  tabIndex?: number;
  id?: string;
}

export function RowTile({ item, small }: { item: InboxItem; small?: boolean }) {
  const Icon = itemIcon(item);
  return (
    <span
      aria-hidden
      className={cn('flex shrink-0 items-center justify-center', small ? 'size-[22px] rounded-[6px]' : 'size-[30px] rounded-[8px]', TILE_TONE[KIND_TONE[item.kind]])}
    >
      <Icon size={small ? 12 : 15} strokeWidth={2} />
    </span>
  );
}

/** The second line's pieces: verb, text, +/− stats, tail. */
export function RowLineParts({ item, line, compact }: { item: InboxItem; line: RowLine; compact?: boolean }) {
  return (
    <>
      {item.kind === 'running' && <Spinner size={12} className="shrink-0 text-success" />}
      {line.verb && <span className={cn('shrink-0 text-[11.5px] font-semibold', VERB_TONE[line.tone])}>{line.verb}</span>}
      {line.text && (
        <span className={cn('min-w-0 truncate', line.mono ? 'font-mono text-[11.5px]' : 'text-[12px]', compact ? 'text-text-3' : 'text-text-2')} title={line.text}>
          {line.text}
        </span>
      )}
      {line.stats && (
        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11.5px] tabular">
          {(line.stats.add > 0 || !line.stats.del) && <span className="text-success">+{line.stats.add}</span>}
          {line.stats.del > 0 && <span className="text-error">{MINUS}{line.stats.del}</span>}
        </span>
      )}
      {line.tail && <span className="min-w-0 truncate text-[12px] text-text-3">{line.tail}</span>}
    </>
  );
}

export function InboxRow({
  item, line, time, projectName, account, selected, keys, justTag, ariaLabel, onSelect, onKeyDown, compact, tabIndex, id,
}: InboxRowProps) {
  const idle = item.kind === 'idle' || item.kind === 'scheduled';
  const popped = useSessionHost(item.conversationId) === 'elsewhere';
  // Elsewhere is its own window, or its project's (DESIGN §6.21).
  const ownWindow = useIsPopped(item.conversationId);
  if (compact) {
    return (
      <span className="flex min-w-0 flex-1 items-center gap-[9px]">
        <RowTile item={item} small />
        <span className="max-w-[40%] shrink-0 truncate text-[12.5px] font-semibold text-text-2">{item.summary.conversation.title}</span>
        <RowLineParts item={item} line={line} compact />
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
          {time && <span className="font-mono text-[11px] text-text-3 tabular">{time}</span>}
          {account && <AccountMonogram account={account} size={16} variant="outline" decorative />}
        </span>
      </span>
    );
  }
  return (
    <div
      id={id}
      role="option"
      aria-selected={!!selected}
      aria-label={ariaLabel}
      tabIndex={tabIndex}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      data-testid="inbox-item"
      data-conversation-id={item.conversationId}
      data-section={item.section}
      data-kind={item.kind}
      data-account-id={item.accountId}
      className={cn(
        'relative mx-2 flex h-[58px] shrink-0 cursor-default items-center gap-3 rounded-control px-3 outline-none transition-colors duration-150',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--mux-focus)]',
        selected
          ? 'bg-surface-3 shadow-[inset_0_0_0_1px_var(--mux-border-soft)] light:shadow-[inset_0_0_0_1px_var(--mux-border)]'
          : 'hover:bg-surface-2 light:hover:bg-surface-2',
      )}
    >
      {selected && <span aria-hidden className="absolute top-2.5 bottom-2.5 -left-2 w-[3px] rounded-r-[2px] bg-primary" />}
      <RowTile item={item} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn('min-w-0 truncate text-[13px]', idle ? 'font-medium text-text-2' : 'font-semibold text-text')}>{item.summary.conversation.title}</span>
          <span className="shrink-0 text-[12px] text-text-3">{projectName}</span>
          {popped && <OwnWindowBadge label={ownWindow ? 'Own window' : 'Project window'} />}
          <span className="ml-auto shrink-0 font-mono text-[11px] text-text-3 tabular" data-testid="inbox-item-age">{time}</span>
          {account ? <AccountMonogram account={account} size={16} variant="outline" decorative /> : <span aria-hidden className="size-4 shrink-0" />}
        </span>
        <span className="flex h-[17px] min-w-0 items-center gap-[7px]">
          <RowLineParts item={item} line={line} />
          {justTag && (
            <span className="inline-flex h-[17px] shrink-0 items-center gap-1 rounded-[5px] bg-success-soft px-1.5 text-[10.5px] font-medium text-success-text" data-testid="inbox-just-cleared">
              <Check size={10} strokeWidth={2.6} aria-hidden />
              {justTag}
            </span>
          )}
          {keys && keys.length > 0 && (
            <span aria-hidden className="ml-auto flex shrink-0 gap-1 pl-2" data-testid="inbox-row-keys">
              {keys.map((k) => (
                <kbd
                  key={k}
                  className={cn(
                    'inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-[5px] border border-border bg-surface-2 px-1 leading-none text-text-3',
                    /^[a-z]$/.test(k) ? 'font-sans text-[11px] font-medium' : 'font-mono text-[10.5px]',
                  )}
                >
                  {k}
                </kbd>
              ))}
            </span>
          )}
        </span>
      </span>
    </div>
  );
}
