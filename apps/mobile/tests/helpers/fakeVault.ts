// An in-memory secure store, with the one behaviour of the real one that matters to the tests: a protected entry is only
// readable when it is asked for the way it was written.

import { createVault, type Protection, type Vault, type VaultBackend } from '@mobile/remote/vault';

export interface FakeVault {
  vault: Vault;
  items: Map<string, { value: string; protection: Protection }>;
  /** Set to make a read of the protected record throw, the way a cancelled prompt does. */
  failRead?: unknown;
  /** Every call, for asserting that a wipe really happened rather than that the state merely changed. */
  readonly calls: string[];
}

export function fakeVault(): FakeVault {
  const items = new Map<string, { value: string; protection: Protection }>();
  const calls: string[] = [];
  const state = { failRead: undefined as unknown };

  const backend: VaultBackend = {
    async read(key, protection) {
      calls.push(`read ${key}`);
      if (state.failRead !== undefined && protection !== 'unprotected') throw state.failRead;
      const found = items.get(key);
      if (!found) return null;
      if (found.protection !== protection) throw new Error('invalid access control');
      return found.value;
    },
    async write(key, value, protection) {
      calls.push(`write ${key}`);
      items.set(key, { value, protection });
    },
    async remove(key) {
      calls.push(`remove ${key}`);
      items.delete(key);
    },
  };

  const fake: FakeVault = { vault: createVault(backend), items, calls };
  Object.defineProperty(fake, 'failRead', {
    get: () => state.failRead,
    set: (v: unknown) => {
      state.failRead = v;
    },
  });
  return fake;
}

/** Hand-run timers, so a backoff of thirty seconds costs a test nothing and the delay itself can be asserted. */
export class TestTimers {
  private next = 1;
  private readonly pending = new Map<number, { fn: () => void; ms: number }>();

  readonly set = (fn: () => void, ms: number): unknown => {
    const handle = this.next++;
    this.pending.set(handle, { fn, ms });
    return handle;
  };

  readonly clear = (handle: unknown): void => {
    this.pending.delete(handle as number);
  };

  get scheduled(): number[] {
    return [...this.pending.values()].map((t) => t.ms);
  }

  /** Fires only the timers set for exactly this many milliseconds, oldest first: one of several that are waiting. */
  fire(ms: number): void {
    const due = [...this.pending.entries()].filter(([, timer]) => timer.ms === ms);
    for (const [handle] of due) this.pending.delete(handle);
    for (const [, timer] of due) timer.fn();
  }

  /** Fires everything waiting, oldest first. Anything scheduled *by* those callbacks waits for the next call. */
  run(): void {
    const due = [...this.pending.entries()];
    this.pending.clear();
    for (const [, timer] of due) timer.fn();
  }
}
