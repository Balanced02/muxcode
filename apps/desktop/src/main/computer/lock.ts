// The one-session lock of computer control (docs/ARCHITECTURE.md §5.21): at most one session ACTS on the Mac at a time, across every
// account, because main is the single writer (the CLI's own lock is per config dir). Only click and type take it; a session that only
// looks does not (owner decision 5), so several sessions may view at once.
//
// The holder lets go at the end of its turn, after 60 s with no computer call, and on Stop, exit, archive or turning computer control
// off; and once it can no longer act — switched to plan mode, or left with no grant at click or above (ComputerService; the re-review).
// EVERY computer call of the holder counts, not only its clicks (a screenshot, list_windows, wait, a menu list: ComputerService touches
// the lock when one starts and when it ends), and a call still in flight when the 60 s run out keeps it (`busy`: a long wait, a card
// the owner has not answered) — the review: a session that clicked and then only looked lost the lock mid-turn, still showing
// Controlling, and another session clicked in between its steps. Pure bookkeeping with an injectable clock and timer: ComputerService
// shows the overlay and arms the Stop key around it.

export const LOCK_IDLE_MS = 60_000;

export interface LockTimers {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}

const REAL: LockTimers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
};

export class ComputerLock {
  private holderId: string | undefined;
  private sinceAt = 0;
  private idle: unknown;

  /**
   * `busy(id)`: whether the session has a computer call in flight. When the idle release comes due while it does, the 60 s start over
   * instead: the holder is still using the computer.
   */
  constructor(private readonly onRelease: (conversationId: string, why: 'idle' | 'released') => void, private readonly t: LockTimers = REAL,
    private readonly idleMs: number = LOCK_IDLE_MS, private readonly busy: (conversationId: string) => boolean = () => false) {}

  holder(): { conversationId: string; since: number } | undefined {
    return this.holderId ? { conversationId: this.holderId, since: this.sinceAt } : undefined;
  }

  /** Takes the lock, or refreshes it for its holder. False when another session holds it. */
  acquire(conversationId: string): boolean {
    if (this.holderId !== undefined && this.holderId !== conversationId) return false;
    if (this.holderId === undefined) {
      this.holderId = conversationId;
      this.sinceAt = this.t.now();
    }
    this.touch();
    return true;
  }

  /**
   * A computer call by the holder (any, when `conversationId` is omitted): the 60 s idle release starts over. False, and nothing
   * changes, when that session does not hold the lock.
   */
  touch(conversationId?: string): boolean {
    if (this.holderId === undefined || (conversationId !== undefined && this.holderId !== conversationId)) return false;
    if (this.idle !== undefined) this.t.clearTimeout(this.idle);
    const id = this.holderId;
    this.idle = this.t.setTimeout(() => {
      if (this.holderId !== id) return;
      if (this.busy(id)) this.touch(id);
      else this.drop('idle');
    }, this.idleMs);
    return true;
  }

  /** Lets go when `conversationId` holds it (any holder when omitted). */
  release(conversationId?: string): boolean {
    if (this.holderId === undefined || (conversationId !== undefined && this.holderId !== conversationId)) return false;
    this.drop('released');
    return true;
  }

  private drop(why: 'idle' | 'released'): void {
    const id = this.holderId!;
    if (this.idle !== undefined) this.t.clearTimeout(this.idle);
    this.idle = undefined;
    this.holderId = undefined;
    this.onRelease(id, why);
  }
}
