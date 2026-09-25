// The frame of the inbox's own cards (limit, error, review, scheduled, activity): the same surface recipe as the session's permission
// card (CARD_SURFACE: tool-card fill, soft drop in dark, a white popover-lifted card in light) with a tone bar on the left.

import { useId, type ComponentType, type ReactNode } from 'react';
import type { LucideProps } from 'lucide-react';
import { cn } from '../../../../lib/cn';
import { CARD_PADDING, CARD_SURFACE, DecisionButton, type DecisionButtonProps } from '../../../session/PermissionCard';
import type { InboxKind, RowTone } from '@shared/inbox/model';
import { BAR_TONE } from '../inboxStyles';

const ICON_TONE: Record<RowTone, string> = {
  warning: 'text-warning', primary: 'text-primary', error: 'text-error', purple: 'text-purple', success: 'text-success', muted: 'text-text-3',
};

export function CardShell({ kind, tone, icon: Icon, title, aside, children }: {
  kind: InboxKind;
  tone: RowTone;
  icon: ComponentType<LucideProps>;
  title: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
}) {
  const titleId = useId();
  return (
    <div role="group" aria-labelledby={titleId} className={cn(CARD_SURFACE, 'gap-3', CARD_PADDING.inbox)} data-testid="inbox-action-card" data-kind={kind}>
      <span aria-hidden className={cn('absolute inset-y-0 left-0 w-[3px]', BAR_TONE[tone])} />
      <div className="flex min-w-0 items-center gap-2">
        <Icon size={15} aria-hidden className={cn('shrink-0', ICON_TONE[tone])} />
        <span id={titleId} className="min-w-0 flex-1 truncate text-[14px] font-semibold text-text">{title}</span>
        {aside && <span className="shrink-0 text-[11.5px] text-text-3">{aside}</span>}
      </div>
      {children}
    </div>
  );
}

export function CardActions({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 pt-0.5">
      {children}
      {aside && <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-text-4">{aside}</span>}
    </div>
  );
}

/** An inbox card button: its key as a cap, announced as aria-keyshortcuts. */
export function CardButton(props: Omit<DecisionButtonProps, 'surface'>) {
  return <DecisionButton surface="inbox" {...props} />;
}
