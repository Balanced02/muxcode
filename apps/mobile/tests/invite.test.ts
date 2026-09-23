// Reading a scanned code, and wording the ways it can come to nothing.
//
// The parse itself belongs to `@protocol/crypto` and is tested there; what is tested here is the phone's reading of it — which
// outcomes keep the camera running, which stop it, and which of them name the Mac rather than the phone as the thing to fix.

import { describe, expect, it } from 'vitest';

import { encodePairingInvite } from '@protocol/crypto';
import { PROTOCOL_VERSION } from '@protocol/version';

import { pairingFailureCopy, readScannedCode, readTypedAddress, refusalCopy } from '@mobile/remote/invite';

const staticKey = new Uint8Array(32).fill(7);
const psk = new Uint8Array(32).fill(9);

const url = (over: { version?: number; host?: string; port?: number } = {}): string =>
  encodePairingInvite({
    version: over.version ?? PROTOCOL_VERSION,
    host: over.host ?? '192.168.1.24',
    port: over.port ?? 7845,
    staticKey,
    psk,
  });

describe('a scanned code', () => {
  it('reads a MuxCode invite into a host, a port and two keys', () => {
    const read = readScannedCode(url());
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.target).toEqual({ host: '192.168.1.24', port: 7845 });
    expect(read.invite.staticKey).toEqual(staticKey);
    expect(read.invite.psk).toEqual(psk);
  });

  it('treats anything else in the world as "not ours", so the camera keeps scanning', () => {
    for (const text of ['https://example.com', 'WIFI:S=Acme;T=WPA;P=hunter2;;', '', 'x'.repeat(400)]) {
      const read = readScannedCode(text);
      expect(read.ok).toBe(false);
      if (read.ok) continue;
      expect(read.refusal.kind).toBe('not-ours');
    }
  });

  it('stops on a code that claims to be ours and is not', () => {
    const read = readScannedCode('muxcode://pair?v=1&h=192.168.1.24&p=7845&s=short&k=short');
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.refusal.kind).toBe('malformed');
    expect(refusalCopy(read.refusal).title).toMatch(/could not be read/i);
  });

  it('names which side is older on a version mismatch', () => {
    const older = readScannedCode(url({ version: PROTOCOL_VERSION + 1 }));
    expect(older.ok).toBe(false);
    if (older.ok) return;
    expect(older.refusal.kind).toBe('version');
    // The phone is the older one here, so the sentence has to send the owner to the phone.
    expect(refusalCopy(older.refusal).title).toMatch(/app is older/i);

    // The other way round cannot be encoded while PROTOCOL_VERSION is 1 — a version below 1 is not an invite at all — so the
    // copy for a Mac that is behind is checked directly. It exists for the first time this number moves.
    expect(refusalCopy({ kind: 'version', mac: 1, phone: 2 }).title).toMatch(/Mac is older/i);
  });

  it(`refuses a version outside the field's range before it ever compares it`, () => {
    const read = readScannedCode('muxcode://pair?v=0&h=192.168.1.24&p=7845&s=x&k=y');
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.refusal.kind).toBe('malformed');
  });
});

describe('a typed address', () => {
  it('takes host:port, and a bare host at the default port', () => {
    expect(readTypedAddress('192.168.1.24:7845')).toEqual({ host: '192.168.1.24', port: 7845 });
    expect(readTypedAddress(' tempo.local ')).toEqual({ host: 'tempo.local', port: 7845 });
    expect(readTypedAddress('[fe80::1%25en0]:7845')).toEqual({ host: '[fe80::1%25en0]', port: 7845 });
  });

  it('refuses anything that is not an address', () => {
    for (const text of ['', 'http://192.168.1.24', '192.168.1.24:0', '192.168.1.24:99999', 'a b']) {
      expect(readTypedAddress(text)).toBeNull();
    }
  });
});

describe('a pairing attempt that ended', () => {
  it('says what a refused handshake during pairing actually means', () => {
    const copy = pairingFailureCopy('handshake');
    expect(copy.title).toMatch(/did not accept/i);
    // §4.2: the mismatch is the thing worth knowing, and the copy has to say it rather than only "try again".
    expect(copy.detail).toMatch(/someone else on this network/i);
  });

  it('sends the owner to the network, not to the Mac, when nothing answered', () => {
    expect(pairingFailureCopy('unreachable').detail).toMatch(/same Wi-Fi/i);
  });

  it('offers both ends for an instant failure, because the phone cannot tell them apart', () => {
    const copy = pairingFailureCopy('refused');
    // The Mac's end...
    expect(copy.detail).toMatch(/remote control/i);
    // ...and this phone's own, which is where a release build with no cleartext declaration failed (docs/REMOTE.md §5.3).
    expect(copy.detail).toMatch(/local network/i);
    // And never the single confident claim that started this.
    expect(copy.title).not.toMatch(/nothing is listening/i);
  });

  it('has a sentence for every way a connection can end', () => {
    for (const cause of ['unreachable', 'refused', 'asleep', 'quit', 'policy', 'version', 'revoked', 'idle', 'rate-limited', 'too-large', 'handshake', 'dropped', 'backgrounded'] as const) {
      const copy = pairingFailureCopy(cause);
      expect(copy.title.length).toBeGreaterThan(0);
      expect(copy.detail.length).toBeGreaterThan(0);
    }
  });
});
