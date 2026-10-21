// Which agent a session runs on, for the controls that differ between them (ARCHITECTURE §2e; DESIGN §6.22 Grok sessions). The rule is
// @shared/providers' `sessionProvider` — the live state's tag, else the latest segment's, else the account's — read here from what this
// window holds: the opened session's entry, else its sidebar summary. Clients gate on `PROVIDER_CAPS[provider]`; main refuses whatever a
// stale client still offers.

import type { Conversation, LiveSessionState } from '@shared/models';
import { latestSegmentOf, providerOf, sessionProvider, type AgentProvider, type ProviderTagged } from '@shared/providers';
import { useAccountsStore } from '../state/accountsStore';
import { useProjectsStore } from '../state/projectsStore';
import { useSessionStore } from '../state/sessionStore';

/** The provider of a session from its live state, its conversation (the latest segment) and its account, any of which may be unknown. */
export function providerOfSession(
  live: Pick<LiveSessionState, 'provider'> | undefined, conversation: Pick<Conversation, 'segments'> | undefined, account: ProviderTagged | undefined,
): AgentProvider {
  return sessionProvider(live, latestSegmentOf(conversation?.segments), account);
}

/** What a session's own records say: 'grok' or 'claude' when they decide it, undefined when only the account can (no segment yet). */
function recordedProvider(live: Pick<LiveSessionState, 'provider'> | undefined, conversation: Pick<Conversation, 'segments'> | undefined): AgentProvider | undefined {
  if (live?.provider === 'grok') return 'grok';
  const latest = latestSegmentOf(conversation?.segments);
  return latest ? providerOf(latest) : undefined;
}

/** useSessionProvider's answer read once, outside React (a shortcut handler): the opened entry, else the summary, else the account. */
export function sessionProviderNow(conversationId: string): AgentProvider {
  const e = useSessionStore.getState().sessions[conversationId];
  const summary = useProjectsStore.getState().summaries.find((x) => x.conversation.id === conversationId);
  const recorded = (e ? recordedProvider(e.live, e.conversation) : undefined) ?? (summary ? recordedProvider(summary.live, summary.conversation) : undefined);
  if (recorded) return recorded;
  const accountId = e?.live?.accountId ?? e?.conversation?.initialAccountId ?? summary?.live?.accountId ?? summary?.conversation.initialAccountId;
  return providerOf(useAccountsStore.getState().accounts.find((a) => a.id === accountId));
}

/**
 * The provider a session runs on, from the store: its opened entry, else its summary, else `account` (the session's, when the caller has
 * it) or the account the session names. Every selector returns a primitive, so a streaming session does not re-render its readers.
 */
export function useSessionProvider(conversationId: string, account?: ProviderTagged): AgentProvider {
  const fromSession = useSessionStore((s) => {
    const e = s.sessions[conversationId];
    return e ? recordedProvider(e.live, e.conversation) : undefined;
  });
  const fromSummary = useProjectsStore((s) => {
    const summary = s.summaries.find((x) => x.conversation.id === conversationId);
    return summary ? recordedProvider(summary.live, summary.conversation) : undefined;
  });
  const accountId = useSessionStore((s) => {
    const e = s.sessions[conversationId];
    return e?.live?.accountId ?? e?.conversation?.initialAccountId;
  });
  const named = useAccountsStore((s) => (account || !accountId ? undefined : providerOf(s.accounts.find((a) => a.id === accountId))));
  return fromSession ?? fromSummary ?? (account ? providerOf(account) : named ?? 'claude');
}
