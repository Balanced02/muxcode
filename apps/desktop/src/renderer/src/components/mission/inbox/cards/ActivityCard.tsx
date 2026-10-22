// A running or idle session in the inbox (DESIGN §6.8 Inbox): what it is doing and for how long, its background agents and queued
// messages, or when its last turn finished. Nothing to decide: the reply box below queues a message (running) or starts a turn.

import { Bot, CircleDot, ListStart } from 'lucide-react';
import { formatClock } from '../../../../lib/format';
import { Spinner } from '../../../ui/Spinner';
import { cardTime } from '@shared/transcript/mission';
import { useInbox } from '../inboxContext';
import type { InboxItem } from '@shared/inbox/model';
import type { Account } from '@shared/models';
import { PROVIDER_CAPS } from '@shared/providers';
import { providerOfSession } from '../../../../lib/provider';
import { CardShell } from './CardShell';

export function ActivityCard({ item, account }: { item: InboxItem; account?: Account }) {
  const { now } = useInbox();
  const s = item.summary;
  const running = item.kind === 'running';
  const agents = s.backgroundTasks?.running ?? item.live?.backgroundTasks?.running ?? 0;
  const queued = item.live?.queuedMessages?.length ?? 0;
  if (!running) {
    const finished = s.activity?.kind === 'finished' ? `Last turn finished at ${formatClock(s.activity.at)}` : undefined;
    return (
      <CardShell kind={item.kind} tone="muted" icon={CircleDot} title={item.errorText ? 'The last turn failed' : 'Idle'}>
        <p className="-mt-1 text-[12.5px] leading-snug text-text-2">
          {item.errorText ? item.errorText : finished ?? 'Nothing is running. A reply starts the next turn.'}
        </p>
      </CardShell>
    );
  }
  const activity = s.activity?.kind === 'tool' ? s.activity.text : 'working…';
  return (
    <CardShell kind="running" tone="success" icon={ListStart} title={`${PROVIDER_CAPS[providerOfSession(item.live, s.conversation, account)].name} is working`} aside={cardTime(s, now)}>
      <div className="-mt-1 flex min-w-0 items-center gap-2 text-[12.5px] text-text-2">
        <Spinner size={12} className="text-success" />
        <span className="min-w-0 truncate font-mono text-[12px]">{activity}</span>
      </div>
      {(agents > 0 || queued > 0) && (
        <div className="flex flex-wrap items-center gap-3 text-[12px] text-text-3">
          {agents > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <Bot size={12} aria-hidden />
              {agents} background {agents === 1 ? 'agent' : 'agents'}
            </span>
          )}
          {queued > 0 && <span>{queued} queued {queued === 1 ? 'message' : 'messages'}</span>}
        </div>
      )}
    </CardShell>
  );
}
