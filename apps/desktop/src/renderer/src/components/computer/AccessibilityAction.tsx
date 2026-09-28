// "Grant Accessibility to the helper" (Phase C; ARCHITECTURE §5.21 "Clicking: main's side"): the one way MuxCode asks macOS for
// Accessibility, and only ever for MuxCode Computer Helper, never for MuxCode itself (CLAUDE.md's hard rule). The owner's click sends
// `computer.requestPermission('accessibility')`: the helper raises the system prompt, which names the helper, and opens the pane; main
// follows the grant and says so in `computer.state`. No model call ever reaches this; the card, Settings, setup and the chip's popover
// offer the same button.
//
// `ClickBlockerNote` is the warning box the card and the chip's popover show when a click is what the owner is giving and something stands
// in its way (lib/computer `clickBlocker`): the sentence, and the button when the owner can fix it here.

import { ExternalLink, MousePointerClick, TriangleAlert } from 'lucide-react';
import { CLICK_BLOCKER_TEXT, GRANT_ACCESSIBILITY, type ClickBlocker } from '../../lib/computer';
import { cn } from '../../lib/cn';
import { useComputerStore } from '../../state/computerStore';
import { Button } from '../ui/Button';

export function GrantAccessibilityButton({ size = 'sm', variant = 'secondary', className, testId, onAsked }: {
  size?: 'sm' | 'md' | 'lg'; variant?: 'primary' | 'secondary'; className?: string; testId?: string;
  /** Called when the owner clicks, before main is asked (setup shows "Waiting for you"). */
  onAsked?: () => void;
}) {
  const busy = useComputerStore((s) => !!s.busy.accessibility);
  return (
    <Button
      size={size}
      variant={variant}
      icon={MousePointerClick}
      loading={busy}
      className={className}
      onClick={() => {
        onAsked?.();
        void useComputerStore.getState().requestPermission('accessibility');
      }}
      data-testid={testId}
    >
      {GRANT_ACCESSIBILITY}
      <ExternalLink size={12} aria-hidden />
    </Button>
  );
}

export function ClickBlockerNote({ blocker, testId, className }: { blocker: ClickBlocker; testId: string; className?: string }) {
  return (
    <div
      role="note"
      data-testid={testId}
      data-blocker={blocker}
      className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[8px] border border-warning-border bg-warning-soft px-2.5 py-2 text-[12px] leading-snug text-text', className)}
    >
      <span className="flex min-w-[220px] flex-1 items-start gap-2">
        <TriangleAlert size={14} aria-hidden className="mt-px shrink-0 text-warning" />
        <span>{CLICK_BLOCKER_TEXT[blocker]}</span>
      </span>
      {blocker === 'accessibility' && <GrantAccessibilityButton testId={`${testId}-grant`} className="shrink-0" />}
    </div>
  );
}
