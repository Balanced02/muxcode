// A resume at reset is armed (DESIGN §6.8 Inbox): when and on which account, "continue on the best account now" instead, or cancel it.

import { ArrowRightLeft, Hourglass, X } from 'lucide-react';
import type { Account } from '@shared/models';
import { formatResetTime } from '../../../../lib/format';
import { useInbox } from '../inboxContext';
import { glyphFor } from '../inboxKeys';
import type { InboxItem } from '@shared/inbox/model';
import { CardActions, CardButton, CardShell } from './CardShell';

export function ScheduledCard({ item, account, best }: { item: InboxItem; account?: Account; best?: Account }) {
  const { now, bindings, run } = useInbox();
  const at = item.resetsAt ? formatResetTime(item.resetsAt, now) : 'the reset';
  return (
    <CardShell kind="scheduled" tone="muted" icon={Hourglass} title={`Resumes at ${at}${account ? ` on ${account.alias}` : ''}`}>
      <p className="-mt-1 text-[12.5px] leading-snug text-text-2">MuxCode picks this session up again when the limit resets. Nothing needs you until then.</p>
      <CardActions>
        <CardButton variant="secondary" icon={ArrowRightLeft} glyph={glyphFor(bindings, 'continueOn')} primaryAction onClick={() => run('continueOn')}>
          {best ? `Continue on ${best.alias} now` : 'Continue on another account…'}
        </CardButton>
        <CardButton variant="ghost" icon={X} glyph={glyphFor(bindings, 'cancelResume')} onClick={() => run('cancelResume')} data-testid="inbox-cancel-resume">
          Cancel scheduled resume
        </CardButton>
      </CardActions>
    </CardShell>
  );
}
