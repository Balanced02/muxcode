// The facts every transcript row needs and none of them should fetch: the session's working directory (so a tool target reads
// "src/screens/CarerHome.tsx" and not an absolute path that names the owner), the initial that stands for the owner, and how to
// name an account.

import { createContext, useContext, type ReactNode } from 'react';

export interface TranscriptContextValue {
  /** The session's cwd, for `relativePath`. Empty when it is not known yet. */
  cwd: string;
  /**
   * One letter for the owner. "Y" when git has no name.
   *
   * The phone's transcript no longer draws a monogram — a user turn is a filled bubble and an assistant turn is bare text, and
   * that contrast is what separates them (Rows.tsx) — but the initial stays in the shape, because it is still the desktop's
   * (SessionContext.userInitial) and because the approval card builds this same value.
   */
  userInitial: string;
  /** An account id as the owner named it ("claude-work"). The id itself when the phone has no record of the account. */
  accountAlias(accountId: string): string;
}

const DEFAULT: TranscriptContextValue = Object.freeze({ cwd: '', userInitial: 'Y', accountAlias: (id: string) => id });

const TranscriptContext = createContext<TranscriptContextValue>(DEFAULT);

export function TranscriptProvider({ value, children }: { value: TranscriptContextValue; children: ReactNode }) {
  return <TranscriptContext.Provider value={value}>{children}</TranscriptContext.Provider>;
}

export function useTranscriptContext(): TranscriptContextValue {
  return useContext(TranscriptContext);
}
