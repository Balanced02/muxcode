// The session bar under the detail (DESIGN §6.8 Inbox): Interrupt, Stop, Continue on another account… and Archive — the session's own
// actions, no letter keys (they are destructive or rare) — and the model with its context use. A narrowing bar sheds the least useful
// first: the model text, then the "Session" label, and only then the button labels (the icons keep their tooltips and aria-labels).
// The bar's container queries measure its content box (inside pl-8 / pr-7).

import { Archive, ArrowRightLeft, CircleStop, Pause } from 'lucide-react';
import type { ComponentType } from 'react';
import type { LucideProps } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { Tooltip } from '../../ui/Tooltip';
import type { InboxItem } from '@shared/inbox/model';

function BarButton({ icon: Icon, label, onClick, disabled, tooltip, testId }: {
  icon: ComponentType<LucideProps>; label: string; onClick(): void; disabled?: boolean; tooltip?: string; testId?: string;
}) {
  const button = (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control px-2.5 text-[12px] font-medium text-text-2 transition-colors duration-150',
        'hover:bg-surface-2 hover:text-text disabled:pointer-events-none disabled:opacity-45',
      )}
      data-testid={testId}
    >
      <Icon size={13} aria-hidden className="shrink-0 text-text-3" />
      <span className="@max-[440px]/bar:hidden">{label}</span>
    </button>
  );
  return <Tooltip content={tooltip ?? label}>{button}</Tooltip>;
}

export function SessionBar({ item, modelText, onInterrupt, onStop, onContinue, onArchive }: {
  item: InboxItem;
  modelText?: string;
  onInterrupt(): void;
  onStop(): void;
  onContinue(): void;
  onArchive(): void;
}) {
  const phase = item.live?.phase;
  // A turn only: main's interrupt does nothing while the process is still starting (§5.8), like the palette's and the menu's Interrupt.
  const canInterrupt = phase === 'running' || phase === 'requires_action';
  const canStop = !!item.live && phase !== 'closed';
  const waiting = item.kind === 'permission' || item.kind === 'plan' || item.kind === 'question';
  return (
    <div className="@container/bar flex h-12 shrink-0 items-center gap-1 border-t border-border-soft pr-7 pl-8 light:border-border" data-testid="inbox-session-bar">
      <span aria-hidden className="mr-2 text-[10.5px] font-semibold tracking-[0.06em] text-text-4 uppercase @max-[560px]/bar:hidden">Session</span>
      <BarButton icon={Pause} label="Interrupt" onClick={onInterrupt} disabled={!canInterrupt} tooltip={waiting ? 'Stops the turn; the waiting request is withdrawn' : 'Interrupt the turn'} testId="inbox-interrupt" />
      <BarButton icon={CircleStop} label="Stop" onClick={onStop} disabled={!canStop} tooltip="Stop the session's process" testId="inbox-stop" />
      <BarButton icon={ArrowRightLeft} label="Continue on another account…" onClick={onContinue} disabled={phase === 'switching'} testId="inbox-switch" />
      <BarButton icon={Archive} label="Archive" onClick={onArchive} testId="inbox-archive" />
      {modelText && <span className="ml-auto min-w-0 truncate pl-2 text-[11.5px] text-text-3 @max-[700px]/bar:hidden" data-testid="inbox-model">{modelText}</span>}
    </div>
  );
}
