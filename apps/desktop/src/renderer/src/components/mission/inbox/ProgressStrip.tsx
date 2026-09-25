// The queue's progress strip (DESIGN §6.8 Inbox): one segment per decision cleared here today and one per session still waiting, so
// the day's pile visibly shrinks. Past PROGRESS_MAX_SEGMENTS it becomes one proportional bar.

import { cn } from '../../../lib/cn';
import { progressSegments } from '@shared/inbox/model';

const DONE = 'bg-[color-mix(in_srgb,var(--mux-success)_70%,var(--mux-bg))]';
const JUST = 'bg-success-text';
const OPEN = 'bg-warning-soft shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-warning)_55%,transparent)]';

export function ProgressStrip({ cleared, open, just }: { cleared: number; open: number; just: number }) {
  const total = cleared + open;
  const p = progressSegments(cleared, open, just);
  return (
    <div
      role="progressbar"
      aria-label="Cleared today"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={cleared}
      aria-valuetext={`${cleared} of ${total} cleared today`}
      className="mt-3 flex h-[5px] gap-[3px]"
      data-testid="inbox-progress"
    >
      {p.segments
        ? p.segments.map((s, i) => <i key={i} className={cn('block h-full flex-1 rounded-[2px]', s.kind === 'done' ? DONE : s.kind === 'just' ? JUST : OPEN)} />)
        : (
          <span className={cn('relative block h-full flex-1 overflow-hidden rounded-[2px]', OPEN)}>
            <i className={cn('absolute inset-y-0 left-0 block', DONE)} style={{ width: `${p.proportional.donePct}%` }} />
            <i className={cn('absolute inset-y-0 block', JUST)} style={{ left: `${p.proportional.donePct}%`, width: `${p.proportional.justPct}%` }} />
          </span>
        )}
    </div>
  );
}
