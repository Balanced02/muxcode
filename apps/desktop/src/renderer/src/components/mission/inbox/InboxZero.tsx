// Inbox zero (DESIGN §6.8 Inbox): nothing needs the owner and nothing is selected. Says what was cleared today and what would appear
// here, and offers the board.

import { CheckCheck, LayoutGrid } from 'lucide-react';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/Surfaces';

export function InboxZero({ cleared, onShowBoard }: { cleared: number; onShowBoard(): void }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center" data-testid="inbox-zero">
      <EmptyState
        icon={CheckCheck}
        title="Nothing needs you"
        action={<Button variant="secondary" icon={LayoutGrid} onClick={onShowBoard}>Show the board</Button>}
      >
        {cleared > 0 && `${cleared} cleared today. `}
        Sessions that need a decision — a permission, a question, a usage limit or an error — wait here.
      </EmptyState>
    </div>
  );
}
