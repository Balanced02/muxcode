// The live mark of routine runs (DESIGN §6.11): the sidebar's Routines row and the Runs tab show the amber "awaiting" dot when a routine's
// session waits on you, else the green running dot while one works — the same marks as the sidebar's session rows (§0 R1), labelled with
// the count ("1 routine run awaiting you", "2 routine runs running"). Nothing when no routine session is live.

import { plural } from '../../lib/format';
import { cn } from '../../lib/cn';
import { SessionStatusMark } from '../sidebar/SessionStatusMark';
import type { RoutineRunsActivity } from './routinesModel';

export function routineRunsLabel(activity: RoutineRunsActivity): string | undefined {
  if (activity.awaiting > 0) return `${plural(activity.awaiting, 'routine run')} awaiting you`;
  if (activity.running > 0) return `${plural(activity.running, 'routine run')} running`;
  return undefined;
}

export function RoutineRunsMark({ activity, className }: { activity: RoutineRunsActivity; className?: string }) {
  const label = routineRunsLabel(activity);
  if (!label) return null;
  const kind = activity.awaiting > 0 ? 'awaiting' : 'running';
  return (
    <span role="img" aria-label={label} title={label} data-routine-runs={kind} className={cn('flex shrink-0 items-center', className)}>
      {/* The session mark's own label and tooltip ("Running") would win over the count; it is only the picture here. */}
      <span aria-hidden className="pointer-events-none flex">
        <SessionStatusMark kind={kind} />
      </span>
    </span>
  );
}
