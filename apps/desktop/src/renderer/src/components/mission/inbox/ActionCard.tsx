// The action card for the selected item's kind (DESIGN §6.8 Inbox): permission / plan (the session's PermissionCard), question (the
// session's QuestionCard), limit, error, review (commit), a scheduled resume, or what a running / idle session is doing.

import type { Account } from '@shared/models';
import type { InboxItem } from '@shared/inbox/model';
import { ActivityCard } from './cards/ActivityCard';
import { ErrorCard } from './cards/ErrorCard';
import { LimitCard } from './cards/LimitCard';
import { PermissionAction } from './cards/PermissionAction';
import { QuestionAction } from './cards/QuestionAction';
import { ReviewCard } from './cards/ReviewCard';
import { ScheduledCard } from './cards/ScheduledCard';

export interface ActionCardProps {
  item: InboxItem;
  account?: Account;
  best?: Account;
  disconnected: boolean;
  /** The session's account is at a limit: a reply cannot go out on it. */
  limited: boolean;
  planText: string;
  note: string;
  onNoteUsed(): void;
  nextTitle?: string;
  onCommitted(count: number): void;
}

export function ActionCard({ item, account, best, disconnected, limited, planText, note, onNoteUsed, nextTitle, onCommitted }: ActionCardProps) {
  switch (item.kind) {
    case 'permission':
    case 'plan':
      return item.request ? <PermissionAction key={item.request.requestId} item={item} planText={planText} note={note} onNoteUsed={onNoteUsed} nextTitle={nextTitle} /> : null;
    case 'question':
      return item.request ? <QuestionAction key={item.request.requestId} item={item} account={account} /> : null;
    case 'limit':
      return <LimitCard item={item} account={account} best={best} />;
    case 'error':
      return <ErrorCard item={item} account={account} best={best} disconnected={disconnected} limited={limited} />;
    case 'review':
      return <ReviewCard item={item} onCommitted={onCommitted} />;
    case 'scheduled':
      return <ScheduledCard item={item} account={account} best={best} />;
    default:
      return <ActivityCard item={item} account={account} />;
  }
}
