// The carries waiting between windows (docs/ARCHITECTURE.md §2d, §5.10 session windows): what a window leaves for the next one to hold a
// session — its draft, attachment chips, commit message, a handoff in progress, terminal tabs, docks and open files. In main's memory
// only: never written to disk, and gone when the app quits. Every carry goes through the shared guard (parseSessionCarry) on the way in,
// and the store holds at most CARRY_STORE_MAX sessions' worth, so a renderer cannot grow main's memory without bound.
//
// A carry remembers the window that left it (`from`) when that window still holds the session: a session window stashes as it goes
// (windows.stash), so its carry is ready the moment its page goes, and until then it is that window's own, waiting for nobody. `waiting`
// is the list of carries some other window should take (windows.list's handover): every carry but those of a window that still holds
// its session. A carry left at a pop-out has no `from`: it waits for whichever window holds the session next.

import { parseSessionCarry, type SessionCarry } from '@shared/sessionWindows';

/** At most this many sessions' carries are held; setting one more drops the one that waited longest. */
export const CARRY_STORE_MAX = 64;

export interface CarryStore {
  /**
   * Holds the session's carry, replacing one that waited. False, and the old one kept, when `carry` is not one (or is over a bound).
   * `from`: the window that left it and still holds the session (a stash); none: it is for the session's next window (a pop-out).
   */
  set(conversationId: string, carry: unknown, from?: string): boolean;
  /** The session's carry, once: a second take returns null. */
  take(conversationId: string): SessionCarry | null;
  has(conversationId: string): boolean;
  /** The sessions with a carry held, the one that waited longest first. */
  ids(): string[];
  /** The window that left the session's carry while holding the session (a stash); undefined for a pop-out's or none. */
  from(conversationId: string): string | undefined;
  /** The sessions whose carry waits for another window: all but those left by the window that still holds the session (`hostOf`). */
  waiting(hostOf: (conversationId: string) => string | null): string[];
  /** Forgets the session's carry (the session was archived or removed). */
  drop(conversationId: string): void;
}

export function createCarryStore(max: number = CARRY_STORE_MAX): CarryStore {
  const carries = new Map<string, { carry: SessionCarry; from?: string }>();
  return {
    set(conversationId, carry, from) {
      const parsed = parseSessionCarry(carry);
      if (!parsed) return false;
      carries.delete(conversationId);   // re-inserted last: the newest
      carries.set(conversationId, { carry: parsed, ...(from !== undefined ? { from } : {}) });
      while (carries.size > max) {
        const oldest = carries.keys().next().value;
        if (oldest === undefined) break;
        carries.delete(oldest);
      }
      return true;
    },
    take(conversationId) {
      const held = carries.get(conversationId);
      carries.delete(conversationId);
      return held?.carry ?? null;
    },
    has: (conversationId) => carries.has(conversationId),
    ids: () => [...carries.keys()],
    from: (conversationId) => carries.get(conversationId)?.from,
    waiting: (hostOf) => [...carries].filter(([id, held]) => held.from === undefined || held.from !== hostOf(id)).map(([id]) => id),
    drop: (conversationId) => void carries.delete(conversationId),
  };
}
