// Direction B's badge for a session that is out in a window of its own (DESIGN §6.20): the window glyph and words, in primary on
// primary-soft with a primary ring — "In its own window" where there is room (the Inbox's header, the sidebar row), "Own window" in a
// dense row (the Inbox queue).

import { AppWindow } from 'lucide-react';
import { cn } from '../../lib/cn';

export function OwnWindowBadge({ label = 'In its own window', className }: { label?: string; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center gap-1 rounded-[5px] bg-primary-soft pr-1.5 pl-[5px] text-[10.5px] leading-none font-semibold whitespace-nowrap text-primary-text',
        'shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-primary)_30%,transparent)]',
        className,
      )}
      data-testid="own-window-badge"
    >
      <AppWindow aria-hidden size={11} strokeWidth={2.2} className="shrink-0" />
      {label}
    </span>
  );
}
