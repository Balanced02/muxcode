// "Inbox 5 | Board" (DESIGN §6.8): Mission Control's two views, in both toolbars right after Back. The count is the sessions that
// need the owner (InboxModel.needsCount), so it reads the same from the board.

import { Inbox, LayoutGrid } from 'lucide-react';
import { SegmentedControl } from '../ui/Controls';
import type { MissionView } from './missionView';

export function MissionViewToggle({ view, onChange, needs }: { view: MissionView; onChange(v: MissionView): void; needs: number }) {
  return (
    <div className="flex shrink-0" data-testid="mission-view-toggle">
      <SegmentedControl<MissionView>
        size="md"
        aria-label="Mission Control view"
        value={view}
        onValueChange={onChange}
        className="p-0.5"
        options={[
          {
            value: 'inbox',
            ariaLabel: needs > 0 ? `Inbox, ${needs} need you` : 'Inbox',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Inbox size={13} aria-hidden />
                Inbox
                {needs > 0 && <span className="font-mono text-[10px] text-text-3 tabular" data-testid="mission-view-needs">{needs}</span>}
              </span>
            ),
          },
          {
            value: 'board',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <LayoutGrid size={13} aria-hidden />
                Board
              </span>
            ),
          },
        ]}
      />
    </div>
  );
}
