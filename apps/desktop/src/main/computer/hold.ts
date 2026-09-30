// The owner-activity rail (docs/ARCHITECTURE.md §5.21, plan §5.3 step 8, the owner's numbers of 2026-09-26): Claude never clicks while
// the owner is using the Mac — nor while the owner's pointer rests on the Stop pill (ComputerService reads that as active: overlay.ts).
// When the owner was active in the last 2 s the action is HELD — the session shows paused, with the held target — and waits, at most
// 30 s, for 2 s of the owner's idle. Then it is checked again before anything is sent: the latest
// screenshot's windows where it saw them, the same app in front as when the hold began, the app acted on never in front at any reading
// of the hold (the owner used it meanwhile: what is selected in it, its window in front, may have changed anywhere — the review's
// finding 10), for a menu choice the app's own windows as they were (ids, frames, order, titles: it has no picture to hold them to), and
// the same pixels around every point of the action (the helper's patch hash, taken when the hold began and again now: a drag's drop as
// well as its start, the review's finding 19). All hold: the action goes. Anything changed: it is not done, and the model gets a new
// screenshot (HELD_CHANGED). The owner still active after 30 s: not done (OWNER_STILL_ACTIVE).
//
// Stop, the double Esc, the CLI's cancellation and the app taken back (ComputerService.abortActingOn: the chip's ✕, a phone, a rule,
// leaving bypass mode) end a hold at once (the call's signal); a restart of the helper ends it too, and nothing is replayed on the new
// helper (HELPER_RESTARTED). ComputerService looks at the lock and the grant again right before the action goes (stillAllowed). Pure but for what it is handed: ComputerService passes the helper's
// requests, and the unit test drives it with fake timers.

import type { ShotChange } from './geometry';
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

/**
 * What the hold reads each time: the helper's `activity`, and `pointerOnStop` when only the owner's pointer resting on the Stop pill
 * makes it read active (ComputerService: the owner is reaching for Stop, not using the app in front).
 */
export type HoldReading = HelperOwnerActivity & { pointerOnStop?: boolean };

export interface HoldDeps {
  /** The call's signal: Stop, the double Esc, the CLI's cancellation. An abort ends the hold by throwing. */
  signal: AbortSignal;
  timing?: Partial<HoldTiming>;
  now(): number;
  /** Waits `ms`, or rejects as soon as `signal` is aborted. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** The helper's `activity`. */
  activity(): Promise<HoldReading>;
  /** The hash of the square around every point of the action now (the helper's `patch`, one per point: a drag's two ends). */
  patch(): Promise<string>;
  /**
   * What no longer stands of the latest screenshot for the action (geometry.ts ShotChange: which app's window, and how), or undefined
   * when it stands: every window of it on screen where it saw it — but a passing one (a completion list, a tooltip, a pop-up:
   * geometry.ts `passing`) at none of the action's points, which may come and go while it waits. The outcome carries it, so the owner's
   * log says which window it was (the review of ARCHITECTURE §9.47: a held click refused for its windows named none).
   */
  framesChanged(): Promise<ShotChange | undefined>;
  /**
   * The app acted on, by bundle id: in front at any reading of the hold at which the owner was active (the first, every poll), the owner
   * was using it while the action waited — keys and clicks go to the app in front —, and the action is not done (`target`). The pointer
   * resting on the Stop pill alone is not using it.
   */
  target?: string;
  /** What the app's windows are now (ids, frames, order, titles), when there is no picture to hold them to (a menu choice): compared at both ends. */
  appWindows?(): Promise<string>;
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
  /** Held, and something changed meanwhile: not done, a new screenshot. `shot`: the picture's window that changed (`framesChanged`). */
  | { kind: 'changed'; what: 'windows' | 'front' | 'target' | 'patch'; heldMs: number; shot?: ShotChange }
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
    const target = d.target?.toLowerCase();
    const isTarget = (a: HoldReading) =>
      target !== undefined && a.pointerOnStop !== true && ownerActive(a, t.idleMs) && a.front?.bundleId?.toLowerCase() === target;
    // Every front app the hold reads, not only its two ends: the owner who went to the target and came back used it all the same.
    let usedTarget = isTarget(first);
    d.paused(first.front);
    const before = await d.patch();
    const windowsBefore = d.appWindows ? await d.appWindows() : undefined;
    let latest: HoldReading = first;
    for (;;) {
      if (!d.sameHelper()) return { kind: 'restarted' };
      const waited = d.now() - start;
      if (waited >= t.maxHoldMs) return { kind: 'stillActive', heldMs: waited };
      await d.sleep(Math.min(t.pollMs, t.maxHoldMs - waited), d.signal);
      if (!d.sameHelper()) return { kind: 'restarted' };
      latest = await d.activity();
      if (isTarget(latest)) usedTarget = true;
      if (!ownerActive(latest, t.idleMs)) break;
    }
    const heldMs = d.now() - start;
    // Checked again before anything is sent, cheapest first; the patch last, as close to the action as it can be.
    const shot = await d.framesChanged();
    if (shot) return { kind: 'changed', what: 'windows', heldMs, shot };
    if ((latest.front?.bundleId ?? null) !== front) return { kind: 'changed', what: 'front', heldMs };
    if (usedTarget) return { kind: 'changed', what: 'target', heldMs };
    if (d.appWindows && (await d.appWindows()) !== windowsBefore) return { kind: 'changed', what: 'windows', heldMs };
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
