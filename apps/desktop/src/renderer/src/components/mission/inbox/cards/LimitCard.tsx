// A usage limit in the inbox (DESIGN §6.8 Inbox): which limit, when it resets, and the two ways on — continue on the best other account
// (the handoff screen, DESIGN §6.3, which owns the mode choice and the cross-org acknowledgement) or resume here at the reset
// (conversations.scheduleResumeAtReset).

import { ArrowRightLeft, Hourglass, TimerReset } from 'lucide-react';
import type { Account } from '@shared/models';
import { formatDuration, formatResetTime } from '../../../../lib/format';
import { limitName } from '../../../session/AvailabilityBanner';
import { useInbox } from '../inboxContext';
import { glyphFor } from '../inboxKeys';
import type { InboxItem } from '../inboxModel';
import { CardActions, CardButton, CardShell } from './CardShell';

export function LimitCard({ item, account, best }: { item: InboxItem; account?: Account; best?: Account }) {
  const { now, bindings, run } = useInbox();
  const name = limitName(item.block);
  const resetsAt = item.resetsAt;
  const known = typeof resetsAt === 'number' && resetsAt > now;
  return (
    <CardShell kind="limit" tone="warning" icon={Hourglass} title={`${account?.alias ?? 'This account'} reached its ${name.toLowerCase()}`}>
      <p className="-mt-1 text-[12.5px] leading-snug text-text-2" data-testid="inbox-limit-detail">
        {known
          ? `${name} resets at ${formatResetTime(resetsAt, now)} (in ${formatDuration(resetsAt - now)}). Continue on another account now, or pick this session up here when it resets.`
          : 'The reset time is not known yet. Continue this session on another account to keep going.'}
      </p>
      <CardActions>
        <CardButton variant="primary" icon={ArrowRightLeft} glyph={glyphFor(bindings, 'continueOn')} primaryAction onClick={() => run('continueOn')} data-testid="inbox-continue-on">
          {best ? `Continue on ${best.alias}` : 'Continue on another account…'}
        </CardButton>
        {known && (
          <CardButton variant="secondary" icon={TimerReset} glyph={glyphFor(bindings, 'resumeAtReset')} onClick={() => run('resumeAtReset')} data-testid="inbox-resume-at-reset">
            Resume at {formatResetTime(resetsAt, now)}
          </CardButton>
        )}
      </CardActions>
    </CardShell>
  );
}
