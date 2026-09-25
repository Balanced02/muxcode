// The inbox queue (DESIGN §6.8 Inbox): "N need you" with the progress strip, then one listbox of every session by urgency — Needs you
// (blocking first, oldest first), Ready to review, Running, Idle — and "Cleared today" under it. The listbox is part of the page, not a
// popup (data-inline-listbox): R3 Esc-back still works with focus on a row. Rows use a roving tabindex: the selected row is the one
// Tab stop, and it holds real focus so the key handler and the focus ring agree.

import { CheckCheck } from 'lucide-react';
import type { KeyboardEvent, MouseEvent, ReactNode, Ref } from 'react';
import { cn } from '../../../lib/cn';
import { INLINE_LISTBOX_ATTR } from '../../../lib/shortcuts';
import { Tooltip } from '../../ui/Tooltip';
import type { ClearedEntry } from '@shared/inbox/cleared';
import { ClearedList } from './ClearedList';
import { IDLE_VISIBLE, SECTION_LABEL, type InboxItem, type InboxModel, type InboxSection } from '@shared/inbox/model';
import { CAPS_LABEL, SECTION_DOT } from './inboxStyles';
import { InboxRow, type InboxRowProps } from './InboxRow';
import { ProgressStrip } from './ProgressStrip';

export const optionId = (conversationId: string) => `inbox-opt-${conversationId}`;

type RowDescription = Pick<InboxRowProps, 'line' | 'time' | 'projectName' | 'account' | 'ariaLabel' | 'justTag'>;

export interface InboxQueueProps {
  model: InboxModel;
  selectedId?: string;
  /** The selected row's key caps. */
  selectedKeys: string[];
  now: number;
  cleared: readonly ClearedEntry[];
  justCount: number;
  showAllIdle: boolean;
  onShowAllIdle(): void;
  describe(item: InboxItem): RowDescription;
  onSelect(id: string, e: MouseEvent): void;
  onSelectCleared(id: string): void;
  listboxRef: Ref<HTMLDivElement>;
  onListKeyDown?(e: KeyboardEvent): void;
}

function SectionHeader({ section, count, aside, hidden }: { section: InboxSection; count: number; aside?: ReactNode; hidden?: boolean }) {
  return (
    <div aria-hidden={hidden || undefined} className="mt-1.5 flex h-8 items-center gap-2 px-5">
      <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', SECTION_DOT[section])} />
      <span className={CAPS_LABEL}>{SECTION_LABEL[section]}</span>
      <span className="font-mono text-[10.5px] text-text-4 tabular">{count}</span>
      {aside && <span className="ml-auto flex items-center gap-[5px] text-[11px] text-text-4">{aside}</span>}
    </div>
  );
}

const Cap = ({ k }: { k: string }) => (
  <kbd className="inline-flex h-4 min-w-4 items-center justify-center rounded-[5px] border border-border bg-surface-2 px-1 font-sans text-[10.5px] leading-none font-medium text-text-3">{k}</kbd>
);

const ASIDE: Partial<Record<InboxSection, ReactNode>> = {
  needs: 'blocking first',
  review: <><Cap k="c" /> commit</>,
  running: <><Cap k="r" /> queues a reply</>,
};

export function InboxQueue({
  model, selectedId, selectedKeys, now, cleared, justCount, showAllIdle, onShowAllIdle, describe, onSelect, onSelectCleared, listboxRef, onListKeyDown,
}: InboxQueueProps) {
  const needs = model.needsCount;
  const idle = model.sections[3]!.items;
  const hiddenIdle = showAllIdle ? 0 : Math.max(0, idle.length - IDLE_VISIBLE);
  const hasSelection = !!selectedId && model.byId.has(selectedId);
  return (
    <section aria-label="Queue" className="flex min-h-0 flex-1 flex-col" data-testid="inbox-queue-pane">
      <div className="shrink-0 border-b border-border-soft px-5 pt-4 pb-3.5">
        <div className="flex items-baseline gap-2">
          <span className="text-[26px] leading-[30px] font-semibold tracking-[-0.02em] text-text tabular" data-testid="inbox-need-count">{needs}</span>
          <span className="text-[14px] font-medium text-text-2">need you</span>
          <Tooltip content="Decisions made in this inbox today. Answers given in a session or from your phone aren't counted.">
            <span className="ml-auto flex items-center gap-1.5 self-center text-[12px] text-text-3" tabIndex={0} data-testid="inbox-cleared-count">
              <CheckCheck size={14} aria-hidden />
              <span><b className="font-semibold text-text-2">{cleared.length}</b> cleared today</span>
            </span>
          </Tooltip>
        </div>
        <ProgressStrip cleared={cleared.length} open={needs} just={justCount} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pt-1 pb-2.5">
        {needs === 0 && (
          <>
            <SectionHeader section="needs" count={0} />
            <p className="mx-5 mb-1 flex h-9 items-center gap-2 text-[12.5px] text-text-3" data-testid="inbox-nothing-needs">
              Nothing needs you
            </p>
          </>
        )}
        <div
          ref={listboxRef}
          role="listbox"
          {...{ [INLINE_LISTBOX_ATTR]: '' }}
          aria-label="Sessions by urgency"
          tabIndex={hasSelection ? -1 : 0}
          onKeyDown={onListKeyDown}
          className="flex flex-col outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--mux-focus)]"
          data-testid="inbox-queue"
        >
          {model.sections.map((s) => {
            const items = s.id === 'idle' && !showAllIdle ? s.items.filter((i, n) => n < IDLE_VISIBLE || i.conversationId === selectedId) : s.items;
            if (items.length === 0) return null;
            return (
              <div key={s.id} role="group" aria-label={`${SECTION_LABEL[s.id]}, ${s.items.length}`} data-section={s.id} className="flex flex-col gap-0.5">
                <SectionHeader section={s.id} count={s.items.length} aside={ASIDE[s.id]} hidden />
                {items.map((item) => {
                  const selected = item.conversationId === selectedId;
                  return (
                    <InboxRow
                      key={item.conversationId}
                      id={optionId(item.conversationId)}
                      item={item}
                      selected={selected}
                      keys={selected ? selectedKeys : undefined}
                      tabIndex={selected ? 0 : -1}
                      onSelect={(e) => onSelect(item.conversationId, e)}
                      {...describe(item)}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
        {hiddenIdle > 0 && (
          <button type="button" onClick={onShowAllIdle} className="mx-5 mt-1 h-7 rounded-chip text-[12px] text-text-3 hover:text-text-2 hover:underline" data-testid="inbox-show-more">
            Show {hiddenIdle} more
          </button>
        )}
        <ClearedList
          entries={cleared}
          now={now}
          exists={(id) => model.byId.has(id)}
          onSelect={onSelectCleared}
        />
      </div>
    </section>
  );
}
