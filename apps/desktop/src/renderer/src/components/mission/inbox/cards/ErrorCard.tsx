// An error in the inbox (DESIGN §6.8 Inbox): what failed (selectable), a reply to carry on, and a local dismiss (main keeps no "seen"
// flag; a new failure comes back, its key differs). When the session's account cannot take a reply — signed out, or at a limit, where
// the composer below is disabled — the way on replaces the reply: reconnect the account, or continue on another one (the handoff).

import { ArrowRightLeft, OctagonAlert, PlugZap, Reply, X } from 'lucide-react';
import type { Account } from '@shared/models';
import { useInbox } from '../inboxContext';
import { glyphFor } from '../inboxKeys';
import type { InboxItem } from '@shared/inbox/model';
import { CardActions, CardButton, CardShell } from './CardShell';

export function ErrorCard({ item, account, best, disconnected, limited }: {
  item: InboxItem;
  account?: Account;
  /** The account a continue goes to (bestSwitchTarget), when there is one. */
  best?: Account;
  disconnected: boolean;
  limited: boolean;
}) {
  const { bindings, run } = useInbox();
  return (
    <CardShell kind="error" tone="error" icon={OctagonAlert} title="The last turn failed">
      <pre
        className="selectable max-h-[132px] overflow-auto rounded-[7px] border border-[color-mix(in_srgb,var(--mux-error)_30%,var(--mux-border))] bg-error-soft px-2.5 py-1.5 font-mono text-[11.5px] leading-[18px] whitespace-pre-wrap break-words text-error-text"
        data-testid="inbox-error-text"
      >
        {item.live?.lastError ?? item.errorText}
      </pre>
      <CardActions aside={limited && !disconnected && account ? `${account.alias} is at its limit` : undefined}>
        {disconnected && account ? (
          <CardButton variant="primary" icon={PlugZap} glyph={glyphFor(bindings, 'reconnect')} primaryAction onClick={() => run('reconnect')}>
            Reconnect {account.alias}
          </CardButton>
        ) : limited ? (
          <CardButton variant="primary" icon={ArrowRightLeft} glyph={glyphFor(bindings, 'continueOn')} primaryAction onClick={() => run('continueOn')} data-testid="inbox-error-continue">
            {best ? `Continue on ${best.alias}` : 'Continue on another account…'}
          </CardButton>
        ) : (
          <CardButton variant="primary" icon={Reply} glyph={glyphFor(bindings, 'focusReply')} primaryAction onClick={() => run('focusReply')}>
            Reply to continue
          </CardButton>
        )}
        <CardButton variant="ghost" icon={X} glyph={glyphFor(bindings, 'dismiss')} onClick={() => run('dismiss')} data-testid="inbox-dismiss">
          Dismiss
        </CardButton>
      </CardActions>
    </CardShell>
  );
}
