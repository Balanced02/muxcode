// "Cleared today" under the queue (DESIGN §6.8 Inbox): what the owner decided here today, newest first, two rows then "Show N
// earlier". A row selects its session again (and says so when the session is gone). The log is this window's own record: decisions
// made in a session or from the phone are not in it (the header's tooltip says so).

import { Check } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../../../lib/cn';
import { formatClock } from '../../../lib/format';
import { Tooltip } from '../../ui/Tooltip';
import type { ClearedEntry } from '@shared/inbox/cleared';
import { CLEARED_VISIBLE, formatWaited } from '@shared/inbox/model';
import { CAPS_LABEL, SECTION_DOT } from './inboxStyles';

/** "4s ago" within the hour, else the clock time. */
function clearedTime(at: number, now: number): string {
  const w = formatWaited(at, now);
  if (now - at < 3600_000) return w === 'now' ? 'just now' : `${w} ago`;
  return formatClock(at);
}

export function ClearedList({ entries, now, exists, onSelect }: {
  entries: readonly ClearedEntry[];
  now: number;
  exists(conversationId: string): boolean;
  onSelect(conversationId: string): void;
}) {
  const [all, setAll] = useState(false);
  if (entries.length === 0) return null;
  const shown = all ? entries : entries.slice(0, CLEARED_VISIBLE);
  const earlier = entries.length - CLEARED_VISIBLE;
  return (
    <section aria-label="Cleared today" className="pb-2.5" data-testid="inbox-cleared">
      <div className="mt-1.5 flex h-8 items-center gap-2 px-5">
        <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', SECTION_DOT.cleared)} />
        <span className={CAPS_LABEL}>Cleared today</span>
        <span className="font-mono text-[10.5px] text-text-4 tabular">{entries.length}</span>
        {earlier > 0 && (
          <button type="button" onClick={() => setAll((v) => !v)} className="ml-auto rounded-chip text-[11px] text-text-4 hover:text-text-2 hover:underline">
            {all ? 'Show fewer' : `newest first · ${earlier} earlier`}
          </button>
        )}
      </div>
      <ul className="flex flex-col">
        {shown.map((e) => {
          const gone = !exists(e.conversationId);
          const row = (
            <button
              type="button"
              aria-disabled={gone || undefined}
              onClick={() => !gone && onSelect(e.conversationId)}
              className={cn(
                'flex h-[26px] w-full min-w-0 items-center gap-2 pr-5 pl-[21px] text-left text-[12px] whitespace-nowrap text-text-3 transition-colors duration-150',
                gone ? 'cursor-default opacity-70' : 'hover:bg-surface-2',
              )}
              data-testid="inbox-cleared-row"
            >
              <Check size={13} strokeWidth={2.4} aria-hidden className="shrink-0 text-success" />
              <span className="shrink-0 font-medium text-text-2">{e.verb}</span>
              {e.tool && <span className="shrink-0 text-text-2">{e.tool}</span>}
              {e.target && <span className="min-w-0 truncate font-mono text-[11px]">{e.target}</span>}
              <span aria-hidden className="shrink-0 text-text-4">·</span>
              <span className="max-w-[45%] shrink-0 truncate">{e.title}</span>
              <span className="ml-auto shrink-0 pl-2 font-mono text-[11px] text-text-4 tabular">{clearedTime(e.at, now)}</span>
            </button>
          );
          return <li key={e.id}>{gone ? <Tooltip content="Archived or removed">{row}</Tooltip> : row}</li>;
        })}
      </ul>
    </section>
  );
}
