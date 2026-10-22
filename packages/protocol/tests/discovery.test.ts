// The id a Mac announces over DNS-SD, and how a phone matches it (docs/REMOTE.md §2.2).

import { describe, expect, it } from 'vitest';
import {
  MDNS_ID_HEX,
  MDNS_INSTANCE_PREFIX,
  MDNS_SERVICE_TYPE,
  macDiscoveryId,
  mdnsInstanceMatches,
  mdnsInstanceName,
} from '@protocol/discovery';
import { generateKeyPair } from '@protocol/noise/index';
import { counterRandom } from './helpers/bytes';

const mac = generateKeyPair(counterRandom(7));
const other = generateKeyPair(counterRandom(8));

describe('macDiscoveryId', () => {
  it('is 12 lowercase hex characters, the same every time for one key', () => {
    const id = macDiscoveryId(mac.publicKey);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(id).toHaveLength(MDNS_ID_HEX);
    expect(macDiscoveryId(mac.publicKey)).toBe(id);
  });

  it('differs between two Macs', () => {
    expect(macDiscoveryId(mac.publicKey)).not.toBe(macDiscoveryId(other.publicKey));
  });

  it('is not a prefix of the public key itself', () => {
    const hex = Array.from(mac.publicKey, (b) => b.toString(16).padStart(2, '0')).join('');
    expect(hex.startsWith(macDiscoveryId(mac.publicKey))).toBe(false);
  });
});

describe('the instance name', () => {
  const id = macDiscoveryId(mac.publicKey);

  it('names the service type and prefix the Mac registers', () => {
    expect(MDNS_SERVICE_TYPE).toBe('_muxcode._tcp');
    expect(mdnsInstanceName(id)).toBe(`${MDNS_INSTANCE_PREFIX} ${id}`);
  });

  it('matches its own name, a conflict-renamed one and an escaped one', () => {
    expect(mdnsInstanceMatches(mdnsInstanceName(id), id)).toBe(true);
    expect(mdnsInstanceMatches(`${mdnsInstanceName(id)} (2)`, id)).toBe(true);
    expect(mdnsInstanceMatches(`MuxCode\\032${id}`, id)).toBe(true);
    expect(mdnsInstanceMatches(`MUXCODE ${id.toUpperCase()}`, id)).toBe(true);
  });

  it("never matches another Mac's name, or an id inside a longer hex run", () => {
    expect(mdnsInstanceMatches(mdnsInstanceName(macDiscoveryId(other.publicKey)), id)).toBe(false);
    expect(mdnsInstanceMatches(`MuxCode ${id}ab`, id)).toBe(false);
    expect(mdnsInstanceMatches(`MuxCode 0${id}`, id)).toBe(false);
  });

  it('refuses an id that is not one', () => {
    expect(mdnsInstanceMatches('MuxCode abc', 'abc')).toBe(false);
    expect(mdnsInstanceMatches('MuxCode ', '')).toBe(false);
  });
});
