// App-level single-writer lock per Claude session id (docs/ARCHITECTURE.md §0 rule 6, §5.8, TF 3.9).
// In-memory only: it guards processes this app starts (chat and terminal). Cross-profile liveness of processes started
// elsewhere (sessions/*.json + kill(pid,0)) lives in TranscriptIndex.findLiveHolders.

export class LiveLock {
  private readonly owners = new Map<string, string>();

  /** Takes the lock for `sessionId`. True when it is free or already held by the same owner (re-entrant). */
  acquire(sessionId: string, owner: string): boolean {
    const current = this.owners.get(sessionId);
    if (current !== undefined && current !== owner) return false;
    this.owners.set(sessionId, owner);
    return true;
  }

  /** Releases the lock only when `owner` holds it; anything else is a no-op. */
  release(sessionId: string, owner: string): void {
    if (this.owners.get(sessionId) === owner) this.owners.delete(sessionId);
  }

  holder(sessionId: string): string | undefined {
    return this.owners.get(sessionId);
  }
}
