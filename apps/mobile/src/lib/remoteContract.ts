// What the phone speaks, stated once, out of the two workspace packages rather than out of a copy.
//
// This module is small on purpose — phase 4 builds the connection, the store and the screens on top of it — but it is the proof
// that the sharing works: it pulls runtime values (not just types, which erase) from both `@protocol/*` and `@shared/*`, and
// tests/workspace-resolution.test.ts runs it. If the aliases, the tsconfig paths or Metro's resolver ever stop agreeing, this
// is what fails, and it fails in `npm test` rather than on a device.
//
// It also fixes two contracts the later stages must not re-invent:
//   - a scanned QR is parsed by `@protocol/crypto`'s own parser, never by a regex on the phone (docs/REMOTE.md §4.1);
//   - transcript items are folded by `@shared/transcript/items`, the reducer the desktop renderer uses (docs/REMOTE.md §7).

import { parseHostPort, parsePairingInvite, REMOTE_DEFAULT_PORT, type InviteProblem, type PairingInvite } from '@protocol/crypto';
import { PROTOCOL_VERSION } from '@protocol/version';
import { applyItemsEvent, type ItemsEntry, type ItemsUpdate, type ItemList } from '@shared/transcript/items';

/** What this build of the phone speaks, for `hello` and for the "update one side" sentences in version negotiation. */
export const MOBILE_CONTRACT = Object.freeze({
  protocolVersion: PROTOCOL_VERSION,
  defaultPort: REMOTE_DEFAULT_PORT,
  /**
   * Phase 4 is read-only (docs/REMOTE.md §8): the phone pairs with read and prompt and **no** capabilities, and every mutating
   * control is absent from the UI rather than present and refused. The Mac enforces this regardless — the policy table is the
   * authority (§3.1) — so this is a statement of intent, never a permission.
   */
  capabilities: Object.freeze([] as readonly string[]),
});

/** A Mac to connect to: what a scanned QR or a typed address boils down to. */
export interface ConnectionTarget {
  host: string;
  port: number;
}

export type ScannedInvite =
  | { ok: true; invite: PairingInvite; target: ConnectionTarget }
  | { ok: false; problem: InviteProblem };

/**
 * One scanned QR. The camera hands over whatever it decoded, including the QR of a train ticket, so everything is a `problem`
 * and nothing throws.
 */
export function readPairingInvite(scanned: string): ScannedInvite {
  const parsed = parsePairingInvite(scanned);
  if (!parsed.ok) return parsed;
  return { ok: true, invite: parsed.invite, target: { host: parsed.invite.host, port: parsed.invite.port } };
}

/**
 * The fallback when the camera will not focus, or the QR has expired: `192.168.1.24:7845`, or just the host for the default
 * port (docs/REMOTE.md §4.1). Null when it is not an address at all.
 */
export function readTypedAddress(typed: string): ConnectionTarget | null {
  return parseHostPort(typed, REMOTE_DEFAULT_PORT);
}

/** An empty transcript buffer for a conversation the phone has not loaded yet. */
export function emptyTranscript(): ItemsEntry {
  return { items: [], index: {} };
}

/**
 * One `session.items` event folded into a buffer, by the desktop renderer's own reducer. There is deliberately no mobile
 * variant: a transcript that renders differently on the phone than on the Mac is the bug this sharing exists to prevent.
 */
export function applyTranscriptEvent(entry: ItemsEntry, update: ItemsUpdate): ItemList {
  return applyItemsEvent(entry, update);
}
