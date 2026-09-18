// Wire version and negotiation (docs/REMOTE.md §2.1). Pure TS.
//
// One number for the whole envelope: frames, the record layer and the policy shape. The phone sends it in `hello`, the Mac answers
// in `welcome`, and the side that cannot speak the other's version closes with `bye{reason:'version'}` carrying text the app shows.
// Versions are only bumped for a change a lenient decoder cannot absorb; adding a frame type, an optional field or an IPC channel
// is NOT such a change (see frames.ts on lenient decoding).

/** The version this build speaks. */
export const PROTOCOL_VERSION = 1;

/** The oldest version this build still understands. Raise it only when support is actually dropped. */
export const MIN_PROTOCOL_VERSION = 1;

/** What this build supports, as one value, so a test and `welcome` cannot disagree. */
export const PROTOCOL_SUPPORT = { version: PROTOCOL_VERSION, min: MIN_PROTOCOL_VERSION } as const;

export interface ProtocolSupport {
  /** The newest version this side speaks. */
  version: number;
  /** The oldest version this side still understands. */
  min: number;
}

export type VersionNegotiation =
  /** `version` is the version both sides must use: the lower of the two. */
  | { ok: true; version: number }
  /** `message` is user-facing: it is shown on the phone and sent as `bye{reason:'version'}.message`. */
  | { ok: false; message: string };

/** True for a version number that could have come off the wire (a positive integer, not a float, not a string). */
export function isProtocolVersion(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 0xffff;
}

/**
 * The version to use with a peer that announced `peer`, or the reason there is none. `local` is this side's support; `side` only
 * decides the wording, because "update your phone" and "update MuxCode on your Mac" are different actions for the owner.
 */
export function negotiateVersion(
  peer: unknown,
  local: ProtocolSupport = PROTOCOL_SUPPORT,
  side: 'host' | 'client' = 'host',
): VersionNegotiation {
  if (!isProtocolVersion(peer)) {
    return { ok: false, message: 'This connection did not say which protocol version it speaks.' };
  }
  if (peer < local.min) {
    return {
      ok: false,
      message: side === 'host'
        ? 'This device speaks an older MuxCode Remote protocol. Update the app on your phone.'
        : 'Your Mac speaks an older MuxCode Remote protocol. Update MuxCode on your Mac.',
    };
  }
  if (peer > local.version) {
    // A newer peer is not an error by itself: it must drop to our version. It is only fatal when it refuses, which it signals by
    // closing. Both sides therefore use min(), and neither has to know the other's `min`.
    return { ok: true, version: local.version };
  }
  return { ok: true, version: peer };
}
