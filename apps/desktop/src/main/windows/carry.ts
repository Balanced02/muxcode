// The carries waiting between windows (docs/ARCHITECTURE.md §2d, §5.10 session windows): what a window leaves for the next one to hold a
// session — its draft, attachment chips, commit message, a handoff in progress, terminal tabs, docks and open files. In main's memory
// only: never written to disk, and gone when the app quits. Every carry goes through the shared guard (parseSessionCarry) on the way in,
// and the store holds at most CARRY_STORE_MAX sessions' worth, so a renderer cannot grow main's memory without bound.
//
// A carry remembers the window that left it (`from`) when that window still holds the session: a session window stashes as it goes
// (windows.stash), so its carry is ready the moment its page goes, and until then it is that window's own, waiting for nobody. `waiting`
// is the list of carries some other window should take (windows.list's handover): every carry but those of a window that still holds
// its session. A carry left at a pop-out has no `from`: it waits for whichever window holds the session next.
//
// When the store is full, the oldest carry that holds nothing (`holdsNothing`: no draft, chips, commit message, handoff, terminal tabs
// or open files — at most a route and the docks) makes room. A carry that holds something is never dropped to make room: a stash is its
// window's only copy of what its native close gives back (the window never sends again a carry it believes main has), and a hand-over is
// the only copy of what a closed window left. With nothing to drop, the new carry is refused instead (`set` answers false): a stash
// reports it to its window, which tries again; a pop-out refuses to open rather than open without what it carried (manager.ts).

import { parseSessionCarry, type SessionCarry } from '@shared/sessionWindows';

/** At most this many sessions' carries are held; setting one more drops the oldest that holds nothing, else is refused. */
export const CARRY_STORE_MAX = 64;

/** A carry with nothing of the session's in it: no draft, chips, commit message, handoff, terminal tabs or open files. */
export function holdsNothing(carry: SessionCarry): boolean {
  return carry.draft.trim() === '' && carry.attachments.length === 0 && !carry.commitMessage && !carry.handoff
    && (carry.terminal?.tabs.length ?? 0) === 0 && !carry.editor?.openPaths.length;
}

export interface CarryStore {
  /**
   * Holds the session's carry, replacing one that waited. False, and the old one kept, when `carry` is not one (or is over a bound); false,
   * and nothing held for the session, when the store is full of carries that hold something.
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
  /** The session's carry, left where it is (a project window's Move back reads which session it had on screen). */
  peek(conversationId: string): SessionCarry | undefined;
  /** The sessions whose carry waits for another window: all but those left by the window that still holds the session (`hostOf`). */
  waiting(hostOf: (conversationId: string) => string | null): string[];
  /** Forgets the session's carry (the session was archived or removed). */
  drop(conversationId: string): void;
  /**
   * The carries `owner` stashed wait for the next window that holds their sessions (their `from` is forgotten): a project window's page
   * went but the window stays (a reload), and its fresh page takes them back like any hand-over, since it cannot know which of its many
   * sessions stashed one. Returns their sessions.
   */
  release(owner: string): string[];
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
        let drop: string | undefined;
        for (const [id, entry] of carries) {
          if (id !== conversationId && holdsNothing(entry.carry)) {
            drop = id;
            break;
          }
        }
        if (drop === undefined) {
          carries.delete(conversationId);   // every other carry holds something: this one is refused, never one of those dropped
          return false;
        }
        carries.delete(drop);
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
    peek: (conversationId) => carries.get(conversationId)?.carry,
    waiting: (hostOf) => [...carries].filter(([id, held]) => held.from === undefined || held.from !== hostOf(id)).map(([id]) => id),
    drop: (conversationId) => void carries.delete(conversationId),
    release(owner) {
      const ids: string[] = [];
      for (const [id, held] of carries) {
        if (held.from !== owner) continue;
        delete held.from;
        ids.push(id);
      }
      return ids;
    },
  };
}
