// The one-session lock of computer control (docs/ARCHITECTURE.md §5.21): at most one session ACTS on the Mac at a time, across every
// account, because main is the single writer (the CLI's own lock is per config dir). Only click and type take it; a session that only
// looks does not (owner decision 5), so several sessions may view at once.
//
// The holder lets go at the end of its turn, after 60 s with no computer call, and on Stop, exit, archive or turning computer control
// off. Pure bookkeeping with an injectable clock and timer: ComputerService shows the overlay and arms the Stop key around it.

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

  constructor(private readonly onRelease: (conversationId: string, why: 'idle' | 'released') => void, private readonly t: LockTimers = REAL,
    private readonly idleMs: number = LOCK_IDLE_MS) {}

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

  /** A computer call by the holder: the 60 s idle release starts over. */
  touch(): void {
    if (this.idle !== undefined) this.t.clearTimeout(this.idle);
    const id = this.holderId;
    this.idle = id === undefined ? undefined : this.t.setTimeout(() => {
      if (this.holderId === id) this.drop('idle');
    }, this.idleMs);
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
