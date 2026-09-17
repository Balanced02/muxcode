// Per-session values the transcript parts read without prop drilling (cwd for relative paths, the user's monogram, the banner).

import { createContext, useContext, useEffect, useState } from 'react';

export interface SessionChatContext {
  conversationId: string;
  /** Session cwd: tool paths inside it are shown relative. */
  cwd?: string;
  /** User turn monogram: the first letter of git user.name, else "Y" (DESIGN §6.1). */
  userInitial: string;
  /** Move focus to the availability banner's first action; false when no banner is showing. */
  focusBanner(): boolean;
}

const Ctx = createContext<SessionChatContext>({ conversationId: '', userInitial: 'Y', focusBanner: () => false });

export const SessionChatProvider = Ctx.Provider;

export function useSessionChat(): SessionChatContext {
  return useContext(Ctx);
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
