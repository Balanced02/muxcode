// What the inbox's detail pane shares with the view that owns the keys (DESIGN §6.8 Inbox): one path for every decision, whether it
// came from a key or a click (submitDecision → auto-advance, announcement, cleared log), the view-level actions (run), and the
// card's handle, through which the keys reach the state the card owns (a question's picked options, a request in flight).

import { createContext, useContext } from 'react';
import type { Account, AccountUsageState, Project } from '@shared/models';
import type { PermissionDecision } from '../../../state/sessionStore';
import type { ClearedEntry } from '@shared/inbox/cleared';
import type { InboxAction, KeyBinding } from './inboxKeys';
import type { InboxItem } from '@shared/inbox/model';
import type { InboxRowProps } from './InboxRow';

/** A card's answer to a key: true when it handled the action. */
export interface CardHandle {
  run(action: InboxAction, binding?: KeyBinding): boolean;
}

export interface QuestionInfo {
  answered: boolean;
  active: number;
  optionCount: number;
}

export type RowDescription = Pick<InboxRowProps, 'line' | 'time' | 'projectName' | 'account' | 'ariaLabel' | 'justTag'>;

export interface InboxContextValue {
  now: number;
  accounts: readonly Account[];
  usage: Readonly<Record<string, AccountUsageState | undefined>>;
  projects: readonly Project[];
  bindings: readonly KeyBinding[];
  /** Answer the item's head request; on success the inbox moves on (unless the owner moved first). */
  submitDecision(item: InboxItem, decision: PermissionDecision, record: Omit<ClearedEntry, 'id' | 'at'>): Promise<boolean>;
  /** A view-level action, exactly as its key runs it (continue on, resume at reset, dismiss, reconnect, focus the reply…). */
  run(action: InboxAction): void;
  registerHandle(h: CardHandle | null): void;
  reportQuestion(info: QuestionInfo | null): void;
  /** A digit picked an option (`on` false: it took a multi-select option back): the key echo and the live region. */
  echoPick(key: string, label: string, answered: boolean, on?: boolean): void;
  /** Focus the selected queue row (esc in a field, the end of a reply). */
  focusQueue(): void;
  select(id: string): void;
  describe(item: InboxItem): RowDescription;
}

export const InboxContext = createContext<InboxContextValue | null>(null);

export function useInbox(): InboxContextValue {
  const v = useContext(InboxContext);
  if (!v) throw new Error('useInbox outside MissionInboxView');
  return v;
}
