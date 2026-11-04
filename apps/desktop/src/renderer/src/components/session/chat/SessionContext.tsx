// Per-session values the transcript parts read without prop drilling (cwd for relative paths, the user's monogram, the banner).

import { createContext, useContext, useEffect, useState } from 'react';
import { sessionProvider, type AgentProvider, type ProviderTagged } from '@shared/providers';

export interface SessionChatContext {
  conversationId: string;
  /** Session cwd: tool paths inside it are shown relative. */
  cwd?: string;
  /** User turn monogram: the first letter of git user.name, else "Y" (DESIGN §6.1). */
  userInitial: string;
  /** Move focus to the availability banner's first action; false when no banner is showing. */
  focusBanner(): boolean;
  /**
   * Which agent wrote the items of a segment (`Segment.provider`), and with no index the one the session runs on now (currentProviderOf):
   * the turn's mark and label (DESIGN §6.1). Absent: Claude.
   */
  providerAt?(segmentIndex?: number): AgentProvider;
}

const Ctx = createContext<SessionChatContext>({ conversationId: '', userInitial: 'Y', focusBanner: () => false });

export const SessionChatProvider = Ctx.Provider;

export function useSessionChat(): SessionChatContext {
  return useContext(Ctx);
}

/** The provider lookup for SessionChatContext.providerAt: segments' providers by index; an index not (yet) recorded is the current one's. */
export function segmentProviders(
  grokSegments: readonly number[], latestIndex: number, current: AgentProvider, copilotSegments: readonly number[] = [],
  codexSegments: readonly number[] = [],
): (segmentIndex?: number) => AgentProvider {
  const grok = new Set(grokSegments);
  const copilot = new Set(copilotSegments);
  const codex = new Set(codexSegments);
  return (i) => (i === undefined || i > latestIndex ? current : grok.has(i) ? 'grok' : copilot.has(i) ? 'copilot' : codex.has(i) ? 'codex' : 'claude');
}

/**
 * The agent a session runs on now: Grok when the live state says so, else the latest segment's, else the account's (LiveSessionState's
 * own rule, §2e; @shared/providers sessionProvider, which the phone runs too). An untagged live state is not read as Claude's: main tags
 * it only when it knows, and every open session has one.
 */
export function currentProviderOf(live: ProviderTagged | undefined, latestSegment: ProviderTagged | undefined, account: ProviderTagged | undefined): AgentProvider {
  return sessionProvider(live, latestSegment, account);
}

/** First letter of the git user name, uppercased; "Y" (you) when unknown. */
export function userInitialOf(userName: string | undefined): string {
  const first = Array.from((userName ?? '').trim())[0];
  return first ? first.toLocaleUpperCase('en-US') : 'Y';
}

/** A clock that re-renders the caller every `ms` (relative times such as "18 min ago"). */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
