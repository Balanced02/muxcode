// "Up next" (DESIGN §6.8 Inbox): where the next decision moves to (advanceTarget), drawn as the same row; "j" shows when j lands there
// too. Clicking it goes there.

import { ButtonKey } from '../../ui/Kbd';
import { useInbox } from './inboxContext';
import type { InboxItem } from '@shared/inbox/model';
import { InboxRow } from './InboxRow';
import { CAPS_LABEL } from './inboxStyles';

export function UpNext({ item, viaJ }: { item?: InboxItem; viaJ: boolean }) {
  const inbox = useInbox();
  if (!item) {
    return (
      <div className="mt-3.5 flex h-[42px] items-center rounded-card border border-dashed border-border-soft px-3.5 text-[12px] text-text-4 light:border-border" data-testid="inbox-up-next">
        Nothing else needs you after this
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => inbox.select(item.conversationId)}
      className="mt-3.5 flex h-[42px] w-full min-w-0 items-center gap-[9px] rounded-card border border-dashed border-border-soft px-3.5 text-left text-[12px] whitespace-nowrap transition-colors duration-150 hover:border-border hover:bg-surface-2 light:border-border"
      data-testid="inbox-up-next"
      data-conversation-id={item.conversationId}
    >
      <span className={`${CAPS_LABEL} mr-0.5 text-text-4`}>Up next</span>
      {viaJ && <ButtonKey>j</ButtonKey>}
      <InboxRow item={item} compact {...inbox.describe(item)} />
    </button>
  );
}
