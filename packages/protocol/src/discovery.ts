// How a paired phone finds its Mac again after the address moves (docs/REMOTE.md §2.2). Pure TS.
//
// The Mac announces one DNS-SD service, `_muxcode._tcp`, while its listener is bound. The instance name carries a short id, and
// the phone browses for the instance whose id matches the Mac it paired with. Three things are worth saying about why:
//
// 1. **The id is derived from the Mac's static public key**, not stored beside it. The phone already pinned that key at pairing
//    (§4.1), so every phone paired before discovery existed can compute the id with no new field in the QR and no re-pairing, and
//    the Mac cannot drift from it: a Mac whose keys were reset announces a different id, which is the truth.
// 2. **The id is a lookup, never a trust anchor.** Anything on the network can announce any instance name. A phone that dials an
//    address it learned this way still runs Noise IK against the pinned key, and a peer without the matching private key fails
//    the handshake before a single payload byte is sent (§1.1). That is why discovery can be this simple.
// 3. **It rides the instance name, not a TXT record.** The React Native scanner the phone uses reports a service's name, host and
//    port and drops its TXT record, so a phone must never need TXT to find its Mac. The Mac still publishes `v` and `id` in TXT
//    for any client that can read it.

import { sha256 } from '@noble/hashes/sha2.js';
import { concat, utf8Encode } from './noise/bytes';

/** The DNS-SD service type, without the trailing `.local.` domain. iOS lists it in `NSBonjourServices` (docs/REMOTE.md §5.3). */
export const MDNS_SERVICE_TYPE = '_muxcode._tcp';

/** What every MuxCode instance name starts with, so a person looking at a Bonjour browser can tell what it is. */
export const MDNS_INSTANCE_PREFIX = 'MuxCode';

/** Hex characters in the id: 48 bits, plenty to tell the Macs on one network apart, and short enough to read. */
export const MDNS_ID_HEX = 12;

const ID_LABEL = 'muxcode/remote/mdns/v1';

/**
 * The id a Mac announces, from its static X25519 public key. Domain-separated so it is useless as anything else, and truncated
 * because it only has to be unique on one network.
 */
export function macDiscoveryId(macStaticPublicKey: Uint8Array): string {
  const digest = sha256(concat(utf8Encode(ID_LABEL), macStaticPublicKey));
  let hex = '';
  for (const byte of digest.subarray(0, MDNS_ID_HEX / 2)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** `MuxCode 3f9a0c12d4e5`: the instance name the Mac registers. */
export function mdnsInstanceName(id: string): string {
  return `${MDNS_INSTANCE_PREFIX} ${id}`;
}

/**
 * Whether a browsed instance name is this Mac's. Tolerant of what mDNS does to names on the way: a conflict renames an instance to
 * `MuxCode 3f9a0c12d4e5 (2)`, and some scanners hand back the space escaped as `\032`. The id is matched as a whole hex run, so
 * one Mac's id can never match inside a longer one.
 */
export function mdnsInstanceMatches(name: string, id: string): boolean {
  if (!/^[0-9a-f]+$/.test(id) || id.length !== MDNS_ID_HEX) return false;
  // DNS-SD's `\DDD` decimal escape first: `\032` is a space, and left in place its digits would run into the id.
  const plain = name.replace(/\\(\d{3})/g, (_, code: string) => String.fromCharCode(Number(code)));
  const runs: string[] = plain.toLowerCase().match(/[0-9a-f]+/g) ?? [];
  return runs.includes(id);
}
