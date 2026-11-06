// A scanned QR, read the way the contract says to read it (docs/REMOTE.md §4.1).
//
// Pure TypeScript: no camera, no React Native, no navigation. The camera hands over whatever it decoded — a train ticket, a Wi-Fi
// QR, a URL shortener — so every outcome here is a value with a sentence attached and nothing throws.
//
// The parse itself is `@protocol/crypto`'s, through `@mobile/lib/remoteContract`, and never a regex on the phone: the QR is the one
// place the Mac and the phone must agree byte for byte, and a second parser is how they stop agreeing.
//
// What this module adds on top of the parse is the **version check**. `v` in the invite is the Mac's `PROTOCOL_VERSION`, and it is
// in the QR precisely so that a mismatch fails with a sentence rather than as an unexplained handshake error: the prologue and the
// record header both carry the version, so a mismatched pair would otherwise die at the first AEAD tag with nothing to show.

import type { InviteProblem, PairingInvite } from '@protocol/crypto';
import { PROTOCOL_VERSION } from '@protocol/version';

import { readPairingInvite, readTypedAddress, type ConnectionTarget } from '../lib/remoteContract';
import type { LostCause } from './machine';

export type { ConnectionTarget };
export { readTypedAddress };

/**
 * Why a scan did not become a pairing attempt. Three kinds, because they have three different answers:
 *
 *  - `not-ours` — the owner pointed the camera at something else. Keep scanning; this is not an error state.
 *  - `malformed` — it claims to be a MuxCode invite and is not one. Worth stopping on: a truncated scan looks like this, and so
 *    would a tampered code.
 *  - `version` — it is genuinely ours and one side is too old to speak to the other.
 */
export type PairingRefusal =
  | { kind: 'not-ours' }
  | { kind: 'malformed'; problem: InviteProblem }
  | { kind: 'version'; mac: number; phone: number };

export type ScannedCode =
  | { ok: true; invite: PairingInvite; target: ConnectionTarget }
  | { ok: false; refusal: PairingRefusal };

/** `scheme` and `too-long` are what any other QR in the world produces; everything else claimed to be ours and was not. */
const NOT_OURS: ReadonlySet<InviteProblem> = new Set<InviteProblem>(['scheme', 'too-long']);

/**
 * One scanned code. `ok: false` with `not-ours` is the ordinary case while the camera is pointed at the room, so a caller should
 * keep scanning on it and only surface the other two.
 */
export function readScannedCode(scanned: string): ScannedCode {
  const parsed = readPairingInvite(scanned);
  if (!parsed.ok) {
    return { ok: false, refusal: NOT_OURS.has(parsed.problem) ? { kind: 'not-ours' } : { kind: 'malformed', problem: parsed.problem } };
  }
  if (parsed.invite.version !== PROTOCOL_VERSION) {
    return { ok: false, refusal: { kind: 'version', mac: parsed.invite.version, phone: PROTOCOL_VERSION } };
  }
  return { ok: true, invite: parsed.invite, target: parsed.target };
}

export interface RefusalCopy {
  title: string;
  detail: string;
}

/**
 * What the pairing screen shows for a refusal. The wording says which side has to change, because "pairing failed" sends the owner
 * to the wrong machine: a version mismatch is fixed at whichever end is older, and a malformed code is fixed by showing a new one.
 */
export function refusalCopy(refusal: PairingRefusal): RefusalCopy {
  switch (refusal.kind) {
    case 'not-ours':
      return {
        title: 'That is not a MuxCode code',
        detail: 'Point the camera at the square code your Mac is showing in Settings › Remote control.',
      };
    case 'malformed':
      return {
        title: 'That code could not be read',
        detail: 'It looks like a MuxCode code but is incomplete. Show a new one on your Mac and scan it whole.',
      };
    case 'version':
      return refusal.mac > refusal.phone
        ? {
            title: 'This app is older than your Mac',
            detail: `Your Mac speaks version ${refusal.mac} and this app speaks ${refusal.phone}. Update MuxCode on this phone, then pair again.`,
          }
        : {
            title: 'Your Mac is older than this app',
            detail: `Your Mac speaks version ${refusal.mac} and this app speaks ${refusal.phone}. Update MuxCode on your Mac, then show a new code.`,
          };
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// A pairing attempt that did not finish
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * Why a scan became an attempt and the attempt still failed. This is separate from `describeCause` because the same close code
 * means something different during pairing: 4401 at a normal connection is "your Mac could not be verified", while 4401 during
 * pairing is "the ninety seconds ran out, the code was already used, or the digits did not match" — and §4.2 says exactly what the
 * owner should take from the last of those.
 */
export function pairingFailureCopy(cause: LostCause): RefusalCopy {
  switch (cause) {
    case 'handshake':
    case 'rate-limited':
      return {
        title: 'Your Mac did not accept this code',
        detail:
          'A code lasts ninety seconds and works once. Show a new one on your Mac and scan it while it is on screen. If your Mac was asking for different six digits from the ones this phone showed, someone else on this network scanned the code first — nothing was paired, and that is worth knowing.',
      };
    case 'refused':
      return {
        title: 'That connection failed straight away',
        // React Native hands over one error with no reason in it, so this cannot be narrowed further on the phone
        // (`REFUSED_WITHIN_MS`). Naming the possibilities is the honest form; asserting the first of them is what sent this bug
        // report to the wrong machine. Do not say the connection never reached the Mac either: a reset from a Mac that is there
        // and not listening is itself a round trip, so that clause would rule out the very cause it then goes on to list.
        detail:
          'This phone is told only that it failed, never why. Nothing may be listening at that address — check that remote control is still switched on in Settings › Remote control on your Mac, and scan the code it shows now. Or this phone may not have opened the connection at all: check its Wi-Fi, and on an iPhone that MuxCode is allowed to use the local network in Settings.',
      };
    case 'unreachable':
      return {
        title: 'Your Mac could not be reached',
        detail:
          'Nothing answered before this phone gave up. This phone and your Mac have to be on the same Wi-Fi, or both on Tailscale with that switched on at the Mac, and some networks stop devices from seeing each other at all. It can also be that remote control was switched off at the Mac, if the answer was slow in coming. If you are on the right network and this is an iPhone, check that MuxCode is allowed to use the local network in Settings — the first time it asks is the only time.',
      };
    case 'version':
      return {
        title: 'This app and your Mac speak different versions',
        detail: 'Update whichever of the two is older, then show a new code.',
      };
    default:
      return {
        title: 'Pairing did not finish',
        detail:
          'The connection ended before your Mac confirmed the six digits. Nothing was paired and nothing was kept. Show a new code and try again.',
      };
  }
}
