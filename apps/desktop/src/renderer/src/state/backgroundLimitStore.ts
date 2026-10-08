// The background time-limit notice's own state, per session and in memory (DESIGN §6.1 "Background time limit"; @shared/agents/
// backgroundLimit holds the estimate and the state machine): which commands the owner put away — ✕, "Let it stop", or asked Claude to
// start it again — and which were handed to a terminal tab ("Run it in a terminal", "Move it to a terminal"), until ↵ runs them there.
// A reload forgets it, like the notice it feeds.

import { useMemo } from 'react';
import { create } from 'zustand';
import { useTerminalStore } from './terminalStore';

/** A command handed to a terminal tab: typed in there, waiting for ↵ (`ran` once the tab's first ↵ went through). */
export interface LimitHandoff {
  taskId: string;
  terminalKey: string;
  /** `move`: the background copy still runs, and is stopped at the first ↵; `run`: it had already stopped. */
  mode: 'run' | 'move';
  ran?: boolean;
}

export interface BackgroundLimitState {
  /** Task ids whose notice the owner put away, by conversation. */
  dismissed: Record<string, string[]>;
  handoffs: Record<string, LimitHandoff[]>;
  dismiss(conversationId: string, taskIds: readonly string[]): void;
  handOff(conversationId: string, handoff: LimitHandoff): void;
  /** The handoff's first ↵ went through: the command runs in the terminal now, and the notice is done with it. */
  markRan(conversationId: string, taskId: string): void;
}

const NO_IDS: readonly string[] = [];
const NO_HANDOFFS: readonly LimitHandoff[] = [];

export const useBackgroundLimitStore = create<BackgroundLimitState>()((set, get) => ({
  dismissed: {},
  handoffs: {},
  dismiss(conversationId, taskIds) {
    const cur = get().dismissed[conversationId] ?? NO_IDS;
    const next = [...new Set([...cur, ...taskIds])];
    if (next.length !== cur.length) set({ dismissed: { ...get().dismissed, [conversationId]: next } });
  },
  handOff(conversationId, handoff) {
    const cur = (get().handoffs[conversationId] ?? NO_HANDOFFS).filter((h) => h.taskId !== handoff.taskId);
    set({ handoffs: { ...get().handoffs, [conversationId]: [...cur, handoff] } });
  },
  markRan(conversationId, taskId) {
    const cur = get().handoffs[conversationId];
    if (!cur?.some((h) => h.taskId === taskId && !h.ran)) return;
    set({ handoffs: { ...get().handoffs, [conversationId]: cur.map((h) => (h.taskId === taskId ? { ...h, ran: true } : h)) } });
  },
}));

/**
 * The notice's two sets for a session (pickLimitNotice): `dismissed` — put away, or already run in a terminal — and `inTerminal` — typed
 * (or being typed) into a tab that still waits for its ↵. A handoff whose tab closed, failed to open or never got its command typed in
 * (the shell never got ready) before ↵ is neither, so the notice comes back.
 */
export function useLimitNoticeSets(conversationId: string): { dismissed: ReadonlySet<string>; inTerminal: ReadonlySet<string> } {
  const dismissedIds = useBackgroundLimitStore((s) => s.dismissed[conversationId] ?? NO_IDS);
  const handoffs = useBackgroundLimitStore((s) => s.handoffs[conversationId] ?? NO_HANDOFFS);
  const sessions = useTerminalStore((s) => s.sessions);
  return useMemo(() => {
    const dismissed = new Set(dismissedIds);
    const inTerminal = new Set<string>();
    for (const h of handoffs) {
      if (h.ran) dismissed.add(h.taskId);
      else if ((sessions[h.terminalKey]?.awaitingRun || sessions[h.terminalKey]?.typing) && sessions[h.terminalKey]?.status !== 'error') inTerminal.add(h.taskId);
    }
    return { dismissed, inTerminal };
  }, [dismissedIds, handoffs, sessions]);
}
