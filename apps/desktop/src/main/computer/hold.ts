// The owner-activity rail (docs/ARCHITECTURE.md §5.21, plan §5.3 step 8, the owner's numbers of 2026-09-26): Claude never clicks while
// the owner is using the Mac — nor while the owner's pointer rests on the Stop pill (ComputerService reads that as active: overlay.ts).
// When the owner was active in the last 2 s the action is HELD — the session shows paused, with the held target — and waits, at most
// 30 s, for 2 s of the owner's idle. Then it is checked again before anything is sent: the latest
// screenshot's windows where it saw them, the same app in front as when the hold began, and the same pixels around the target (the
// helper's patch hash, taken when the hold began and again now). All three hold: the action goes. Anything changed: it is not done, and
// the model gets a new screenshot (HELD_CHANGED). The owner still active after 30 s: not done (OWNER_STILL_ACTIVE).
//
// Stop, the double Esc, the CLI's cancellation and the app taken back (ComputerService.abortActingOn: the chip's ✕, a phone, a rule,
// leaving bypass mode) end a hold at once (the call's signal); a restart of the helper ends it too, and nothing is replayed on the new
// helper (HELPER_RESTARTED). ComputerService looks at the lock and the grant again right before the action goes (stillAllowed). Pure but for what it is handed: ComputerService passes the helper's
// requests, and the unit test drives it with fake timers.

import type { HelperOwnerActivity } from './wire';

/** The owner counts as idle after this long without an event of theirs. */
export const OWNER_IDLE_MS = 2_000;
/** The longest an action is held for the owner. */
export const MAX_HOLD_MS = 30_000;
/** How often a hold asks the helper whether the owner is still active. */
export const HOLD_POLL_MS = 250;
/** The side of the square around the target whose hash is compared before a held action goes (points). */
export const PATCH_PT = 96;

export interface HoldTiming { idleMs: number; maxHoldMs: number; pollMs: number }
export const HOLD_TIMING: HoldTiming = { idleMs: OWNER_IDLE_MS, maxHoldMs: MAX_HOLD_MS, pollMs: HOLD_POLL_MS };

/**
 * Whether the owner is using the Mac: the helper says so (an event of theirs in the last 2 s), or either idle time it reads is under 2 s.
 * An idle time that is not a number tells nothing (a lenient decode), so only the flag and the readable times count.
 */
export function ownerActive(a: Pick<HelperOwnerActivity, 'active' | 'mouseIdleMs' | 'keyIdleMs'>, idleMs: number = OWNER_IDLE_MS): boolean {
  return a.active === true || [a.mouseIdleMs, a.keyIdleMs].some((ms) => Number.isFinite(ms) && ms < idleMs);
}

export interface HoldDeps {
  /** The call's signal: Stop, the double Esc, the CLI's cancellation. An abort ends the hold by throwing. */
  signal: AbortSignal;
  timing?: Partial<HoldTiming>;
  now(): number;
  /** Waits `ms`, or rejects as soon as `signal` is aborted. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** The helper's `activity`. */
  activity(): Promise<HelperOwnerActivity>;
  /** The hash of the square around the target now (the helper's `patch`). */
  patch(): Promise<string>;
  /** Whether every window of the latest screenshot is still on screen where it saw it. */
  framesStand(): Promise<boolean>;
  /** Whether the helper this action started with is still the one running (a restart ends the hold; nothing is replayed). */
  sameHelper(): boolean;
  /** The hold began: the session shows paused, with what the owner is using. */
  paused(front: HelperOwnerActivity['front']): void;
}

export type HoldOutcome =
  /** The owner was not active: act now. */
  | { kind: 'clear' }
  /** Held, then the owner went idle and nothing changed: act now. */
  | { kind: 'resumed'; heldMs: number }
  /** Held, and something changed meanwhile: not done, a new screenshot. */
  | { kind: 'changed'; what: 'windows' | 'front' | 'patch'; heldMs: number }
  /** The owner was still active after the longest hold: not done. */
  | { kind: 'stillActive'; heldMs: number }
  /** The helper restarted while the action waited: not done, nothing replayed. */
  | { kind: 'restarted' };

/** The rail itself. Throws only when the signal was aborted, or a helper request failed with the same helper still running. */
export async function holdForOwner(d: HoldDeps): Promise<HoldOutcome> {
  const t: HoldTiming = { ...HOLD_TIMING, ...d.timing };
  try {
    const first = await d.activity();
    if (!ownerActive(first, t.idleMs)) return { kind: 'clear' };
    const start = d.now();
    const front = first.front?.bundleId ?? null;
    d.paused(first.front);
    const before = await d.patch();
    let latest: HelperOwnerActivity = first;
    for (;;) {
      if (!d.sameHelper()) return { kind: 'restarted' };
      const waited = d.now() - start;
      if (waited >= t.maxHoldMs) return { kind: 'stillActive', heldMs: waited };
      await d.sleep(Math.min(t.pollMs, t.maxHoldMs - waited), d.signal);
      if (!d.sameHelper()) return { kind: 'restarted' };
      latest = await d.activity();
      if (!ownerActive(latest, t.idleMs)) break;
    }
    const heldMs = d.now() - start;
    // Checked again before anything is sent, cheapest first; the patch last, as close to the action as it can be.
    if (!(await d.framesStand())) return { kind: 'changed', what: 'windows', heldMs };
    if ((latest.front?.bundleId ?? null) !== front) return { kind: 'changed', what: 'front', heldMs };
    if ((await d.patch()) !== before) return { kind: 'changed', what: 'patch', heldMs };
    if (!d.sameHelper()) return { kind: 'restarted' };
    return { kind: 'resumed', heldMs };
  } catch (e) {
    if (d.signal.aborted) throw e;
    if (!d.sameHelper()) return { kind: 'restarted' };
    throw e;
  }
}

/** A sleep an abort cuts short (it rejects with the signal's reason). */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error('aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
