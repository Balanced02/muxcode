// Settings › Remote control (docs/REMOTE.md §4, DESIGN §6.15): the pure half of the section — what each capability actually
// unlocks, the countdowns, the address the QR carries, and the one-second clock the countdowns tick on.
//
// It is a separate file for one reason: whether a capability is armed, and whether a pairing code is still alive, are rules rather
// than layout, and they are worth testing without a DOM. The armed test is `capActive` from `@protocol/policy` itself — the same
// function the policy gate calls — so the switch on screen and the gate on the wire can never drift apart.

import { useEffect, useState } from 'react';
import type { RemoteCap, RemoteDeviceView, RemoteState } from '@shared/models';
import { CAP_TTL_MS, capActive } from '@protocol/policy';

export { CAP_LABELS, CAP_TTL_MS, REMOTE_CAPS } from '@protocol/policy';

/**
 * One honest line per capability, in the owner's terms. §1.2 is blunt about `shell` and `bypass` and so is this: the UI has to say
 * that a stolen phone with either of them armed is a shell on the Mac, not imply that the phone's own biometrics cover it (§3.4).
 */
export const CAP_DESCRIPTIONS: Readonly<Record<RemoteCap, string>> = {
  write: 'Write and delete files, commit, remove worktrees, and add or remove projects.',
  shell: 'Open a terminal on this Mac and type into it. The most dangerous one: leave it off unless you are using it.',
  bypass: 'Let a session skip every permission prompt. It also needs bypass mode allowed in Settings › Permissions.',
  rules: 'Answer “Always allow”, which writes a lasting permission rule into that account’s profile.',
};

/** The two a stolen phone turns into arbitrary code execution on this Mac (§1.2); their confirmations are danger-toned. */
export const CAP_DANGEROUS: Readonly<Record<RemoteCap, boolean>> = { write: false, shell: true, bypass: true, rules: false };

/** True while this capability would actually let a call through — the policy's own test, expiry included. */
export function capArmed(device: RemoteDeviceView, cap: RemoteCap, now: number): boolean {
  return capActive(device, cap, now);
}

/** True when a capability bit is set but its shared countdown has run out, which is what the row says instead of silently lying. */
export function capsExpired(device: RemoteDeviceView, now: number): boolean {
  const anyOn = Object.values(device.caps).some(Boolean);
  return anyOn && (device.capsUntil === undefined || device.capsUntil <= now);
}

/** "1:24" — a pairing window is 90 seconds, so it is counted the way a stopwatch is. Never negative. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** "8 hours", from the one constant the Mac arms against, so the sentence cannot drift from the rule. */
export const CAP_TTL_HOURS = Math.round(CAP_TTL_MS / 3_600_000);

/**
 * `MAX_PAIRED_DEVICES` (REMOTE.md §2.2), restated rather than imported: `@protocol/session` reaches the record layer, so importing
 * it would pull the Noise crypto into the renderer bundle for one integer. A test asserts the two are equal, and the refusal the
 * owner actually meets is main's, which uses the real constant.
 */
export const REMOTE_MAX_DEVICES = 8;

/** `host:port` as the phone types it. IPv6 addresses already arrive bracketed from main. */
export function addressLabel(host: string, port: number): string {
  return host === '' || port === 0 ? '' : `${host}:${port}`;
}

/** Every address the listener answers on except the one already shown, so a multi-homed Mac offers the others rather than hiding them. */
export function otherAddresses(state: RemoteState): string[] {
  return state.addresses.filter((a) => a !== state.host);
}

/**
 * The pairing URL with the address the Mac is reachable at **now**. A new DHCP lease or a cable plugged in mid-window would leave
 * the QR pointing at an address that no longer answers, and §2.2 says the QR always carries whatever is live; only `h` and `p`
 * change, never the key or the psk, so the code in the owner's hand stays the same code.
 */
export function pairingUrlFor(url: string, host: string, port: number): string {
  if (host === '' || port === 0) return url;
  return url
    .replace(/([?&]h=)[^&]*/, `$1${encodeURIComponent(host)}`)
    .replace(/([?&]p=)[^&]*/, `$1${port}`);
}

/**
 * A one-second clock, and nothing more. The countdowns need it because **nothing on the wire announces an expiry**: main applies
 * the 90 seconds and the 8 hours lazily, so no `remote.state` event arrives at the moment either runs out (REMOTE.md §4.1). A UI
 * that waited for one would sit on a dead code.
 */
export function useNow(intervalMs: number, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}
