// A hand-driven clock and timer wheel for the injected seams (client.ts's `RemoteTimers`, session.ts's `now`).
//
// Vitest's fake timers would do the timer half, but not the `now()` half that the session reads directly, and a test that has to
// remember to advance two clocks in step is a test that will one day advance only one. This is the whole seam in thirty lines.

import type { RemoteTimers } from '@protocol/client';

export interface FakeClock {
  /** Epoch ms, as the injected `now()` reads it. */
  readonly now: number;
  /** What `createRemoteMux({ timers })` takes. */
  readonly timers: RemoteTimers;
  /** Move time forward, firing every timer due on the way — at the moment it was due, not at the end. */
  advance(ms: number): void;
  /** Timers still waiting. A test that ends with one is a test that leaked a deadline. */
  readonly scheduled: number;
}

export function fakeClock(start = 1_700_000_000_000): FakeClock {
  let now = start;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();

  const seam: RemoteTimers = {
    now: () => now,
    setTimer: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
  };

  return {
    get now() {
      return now;
    },
    timers: seam,
    get scheduled() {
      return timers.size;
    },
    advance(ms: number): void {
      const target = now + ms;
      for (;;) {
        let dueId: number | undefined;
        let dueAt = Number.POSITIVE_INFINITY;
        for (const [id, t] of timers) {
          if (t.at <= target && t.at < dueAt) {
            dueId = id;
            dueAt = t.at;
          }
        }
        if (dueId === undefined) break;
        const due = timers.get(dueId)!;
        timers.delete(dueId);
        now = due.at;
        due.fn();
      }
      now = target;
    },
  };
}
