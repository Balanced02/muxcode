// How long to wait before trying the Mac again. Pure TypeScript, and deliberately small.
//
// The shape is exponential with **equal jitter**: half the delay is fixed and half is random. Full jitter (a delay anywhere in
// [0, base]) would be wrong here — it can retry three times in a second, and on a LAN a retry costs the Mac a TCP accept, a
// connection-id write and a rate-limit token (docs/REMOTE.md §2.2 allows 20 connections a minute from one address). Equal jitter
// keeps the floor while still spreading a phone and a tablet that lost the same access point at the same instant.
//
// The first delay is short on purpose. Reconnecting is one IK round trip plus a cold sync (§9), so the common case — a lock-screen
// blip, a radio waking up — should feel like nothing happened; the 90-second owner grace on the Mac is already holding this
// device's pty and git watches open across exactly that gap (§2.5).

export interface BackoffPolicy {
  /** The delay before the first retry. */
  firstDelayMs: number;
  /** The ceiling. A phone that has been away for an hour still checks every half-minute, which costs nothing on a LAN. */
  maxDelayMs: number;
  factor: number;
  /** The fraction of the delay that is random: 0 is none, 1 is full jitter. */
  jitter: number;
}

export const RECONNECT_BACKOFF: BackoffPolicy = Object.freeze({
  firstDelayMs: 400,
  maxDelayMs: 30_000,
  factor: 2,
  jitter: 0.5,
});

/**
 * How many failed attempts in a row before the UI stops calling this a blip.
 *
 * It is a wording threshold and not a give-up: the phone keeps retrying at `maxDelayMs` for as long as the app is open, because a
 * Mac that comes back should be picked up without the owner doing anything. What changes at this count is the sentence — from
 * "Reconnecting…" to the named state of §9 ("Your Mac is not on this network") plus the last-synced time — and a spinner that has
 * been spinning for a minute is precisely what §9 forbids.
 */
export const RETRY_PATIENCE = 4;

/**
 * The delay before attempt `attempt`, where 1 is the first retry after a connection was lost. Attempt 0 (or less) is immediate,
 * which is what a deliberate "Try again" is.
 *
 * `random` is injected rather than called: a test asserts the bounds, and a store under fake timers must be able to pin it.
 */
export function backoffDelay(attempt: number, random: () => number = Math.random, policy: BackoffPolicy = RECONNECT_BACKOFF): number {
  if (!Number.isFinite(attempt) || attempt <= 0) return 0;
  const steps = Math.min(Math.floor(attempt) - 1, 32);            // 2^32 ms already exceeds maxDelayMs by a wide margin
  const base = Math.min(policy.maxDelayMs, policy.firstDelayMs * policy.factor ** steps);
  const fixed = base * (1 - policy.jitter);
  return Math.round(fixed + base * policy.jitter * clamp01(random()));
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}
