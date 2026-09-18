// The record layer: framing, counters, compression, padding and every way a frame can be refused.

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFLATE_THRESHOLD_BYTES,
  RECORD_FLAG_DEFLATE,
  RECORD_FRAME_LIMIT,
  RECORD_HEADER_BYTES,
  RECORD_PAD_BUCKET_BYTES,
  RECORD_PAD_PREFIX_BYTES,
  RECORD_REKEY_ADVISORY,
  RecordChannel,
} from '@protocol/crypto';
import { NOISE_ERROR_MESSAGE, NoiseError, TAG_BYTES, utf8Encode } from '@protocol/noise/index';
import { CipherState } from '@protocol/noise/cipher';
import { type Lane } from '@protocol/frames';
import { counterRandom } from './helpers/bytes';

/** A pair of channels sharing two keys, the way `HandshakeState.split()` hands them over. */
function pair(options: Parameters<typeof RecordChannel.fromHandshake>[1] = {}): [RecordChannel, RecordChannel] {
  const random = counterRandom(7);
  const k1 = random(32);
  const k2 = random(32);
  const a = new RecordChannel({ send: CipherState.withKey(k1), recv: CipherState.withKey(k2), ...options });
  const b = new RecordChannel({ send: CipherState.withKey(k2), recv: CipherState.withKey(k1), ...options });
  return [a, b];
}

function expectFailure(fn: () => unknown, reason: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(NoiseError);
  expect((caught as NoiseError).message).toBe(NOISE_ERROR_MESSAGE);
  expect((caught as NoiseError).reason).toBe(reason);
}

const smallFrame = { t: 'ping', n: 1 };

function repetitive(bytes: number): Uint8Array {
  return utf8Encode(JSON.stringify({ t: 'ev', text: 'the quick brown fox '.repeat(Math.ceil(bytes / 20)) }));
}

describe('record layer round trips', () => {
  it('carries a small frame with no compression', () => {
    const [phone, mac] = pair();
    const record = phone.sealJson('ctrl', smallFrame);
    expect(record[0]).toBe(1);
    expect(record[1] & RECORD_FLAG_DEFLATE).toBe(0);
    expect(mac.openJson(record).value).toEqual(smallFrame);
  });

  it('deflates above the threshold and inflates back to the same bytes', () => {
    const [phone, mac] = pair();
    const payload = repetitive(8 * 1024);
    expect(payload.length).toBeGreaterThan(DEFLATE_THRESHOLD_BYTES);
    const record = phone.seal('bulk', payload);
    expect(record[1] & RECORD_FLAG_DEFLATE).toBe(RECORD_FLAG_DEFLATE);
    // Worth having: compression is the difference between a usable and an unusable transcript stream on a phone.
    expect(record.length).toBeLessThan(payload.length / 4);
    const opened = mac.open(record);
    expect(opened.deflated).toBe(true);
    expect([...opened.payload]).toEqual([...payload]);
  });

  it('does not deflate a body that would grow', () => {
    const [phone, mac] = pair();
    // Genuinely incompressible, which is what an image blob chunk looks like: DEFLATE grows it, so it must be sent raw. Real
    // entropy, not the deterministic test RNG — a counter pattern compresses beautifully and would not exercise this at all.
    const payload = new Uint8Array(randomBytes(4096));
    const record = phone.seal('blob', payload);
    expect(record[1] & RECORD_FLAG_DEFLATE).toBe(0);
    expect([...mac.open(record).payload]).toEqual([...payload]);
  });

  it('round-trips unicode through JSON', () => {
    const [phone, mac] = pair();
    const value = { t: 'ev', text: 'naïve café — 日本語 🙂 ß end', deep: { x: [1, null, true, 'ÅΩ'] } };
    expect(mac.openJson(phone.sealJson('live', value)).value).toEqual(value);
  });

  it('round-trips a megabyte', () => {
    const [phone, mac] = pair();
    const payload = repetitive(1024 * 1024);
    const opened = mac.open(phone.seal('bulk', payload));
    expect([...opened.payload]).toEqual([...payload]);
  });

  it('reports the lane it was sealed on', () => {
    const [phone, mac] = pair();
    for (const lane of ['ctrl', 'rpc', 'live', 'bulk', 'term', 'blob'] as Lane[]) {
      expect(mac.open(phone.seal(lane, Uint8Array.of(1))).lane).toBe(lane);
    }
  });
});

describe('record layer padding', () => {
  it('rounds ctrl, rpc and live frames into 256-byte buckets', () => {
    const [phone, mac] = pair();
    for (const lane of ['ctrl', 'rpc', 'live'] as Lane[]) {
      for (const size of [1, 2, 40, 200, 246, 247, 300, 1000]) {
        const record = phone.seal(lane, new Uint8Array(size).fill(65));
        expect(record.length % RECORD_PAD_BUCKET_BYTES, `${lane} ${size}`).toBe(0);
        expect(mac.open(record).payload.length).toBe(size);
      }
    }
  });

  it('makes an approve and a deny the same length', () => {
    const [phone] = pair();
    const approve = phone.sealJson('ctrl', { t: 'req', id: 1, ch: 'conversations:respondPermission', a: [{ ok: true }] });
    const deny = phone.sealJson('ctrl', { t: 'req', id: 2, ch: 'conversations:respondPermission', a: [{ ok: false }] });
    expect(approve.length).toBe(deny.length);
  });

  it('leaves bulk, term and blob unpadded, and says so', () => {
    const [phone] = pair();
    for (const lane of ['bulk', 'term', 'blob'] as Lane[]) {
      const record = phone.seal(lane, new Uint8Array(100));
      // Length leakage on these lanes is accepted and stated (docs/REMOTE.md §2.2).
      expect(record.length).toBe(RECORD_HEADER_BYTES + RECORD_PAD_PREFIX_BYTES + 100 + TAG_BYTES);
    }
  });
});

describe('record layer refusals', () => {
  it('refuses a tampered byte anywhere in the record', () => {
    const payload = repetitive(2048);
    for (const offset of [0, 1, 2, 9, RECORD_HEADER_BYTES, RECORD_HEADER_BYTES + 5]) {
      const [phone, mac] = pair();
      const record = phone.seal('bulk', payload);
      const tampered = record.slice();
      tampered[offset] ^= 0x01;
      let caught: unknown;
      try {
        mac.open(tampered);
      } catch (e) {
        caught = e;
      }
      expect(caught, `byte ${offset}`).toBeInstanceOf(NoiseError);
      expect((caught as NoiseError).message).toBe(NOISE_ERROR_MESSAGE);
    }
  });

  it('refuses a truncated record', () => {
    const [phone, mac] = pair();
    const record = phone.seal('ctrl', Uint8Array.of(1, 2, 3));
    expectFailure(() => mac.open(record.subarray(0, 8)), 'malformed');
    expectFailure(() => mac.open(record.subarray(0, record.length - 1)), 'auth');
  });

  it('refuses a reordered frame', () => {
    const [phone, mac] = pair();
    const first = phone.seal('live', Uint8Array.of(1));
    const second = phone.seal('live', Uint8Array.of(2));
    // A gap tears the connection down before any AEAD work: counter 1 is not the 0 the receiver expects next.
    expectFailure(() => mac.open(second), 'counter');
    expect([...mac.open(first).payload]).toEqual([1]);
  });

  it('refuses a replayed frame', () => {
    const [phone, mac] = pair();
    const record = phone.seal('rpc', Uint8Array.of(1));
    expect(mac.open(record).counter).toBe(0);
    expectFailure(() => mac.open(record), 'counter');
  });

  it('refuses a stale counter written into the header', () => {
    const [phone, mac] = pair();
    mac.open(phone.seal('rpc', Uint8Array.of(1)));
    const second = phone.seal('rpc', Uint8Array.of(2));
    const rewound = second.slice();
    rewound[9] = 0;
    expectFailure(() => mac.open(rewound), 'counter');
  });

  it('refuses a counter beyond the 2^48 frame limit', () => {
    const [phone, mac] = pair();
    const record = phone.seal('rpc', Uint8Array.of(1));
    const huge = record.slice();
    // 2^48 exactly: readUint64BE refuses it outright rather than returning a value a double cannot hold exactly.
    huge[2] = 1;
    expectFailure(() => mac.open(huge), 'counter');
  });

  it('refuses a record from another version of the header', () => {
    const [phone, mac] = pair();
    const record = phone.seal('ctrl', Uint8Array.of(1));
    const other = record.slice();
    other[0] = 9;
    expectFailure(() => mac.open(other), 'version');
  });

  it('refuses a body that is not JSON', () => {
    const [phone, mac] = pair();
    expectFailure(() => mac.openJson(phone.seal('ctrl', utf8Encode('{not json'))), 'malformed');
  });

  it('refuses to seal past the frame limit', () => {
    const [phone] = pair();
    (phone as unknown as { sendState: CipherState }).sendState.setNonce(RECORD_FRAME_LIMIT);
    expectFailure(() => phone.seal('ctrl', Uint8Array.of(1)), 'limit');
  });

  it('asks for a reconnect before the limit, rather than rekeying', () => {
    const [phone] = pair();
    expect(phone.shouldReconnect).toBe(false);
    (phone as unknown as { sendState: CipherState }).sendState.setNonce(RECORD_REKEY_ADVISORY);
    expect(phone.shouldReconnect).toBe(true);
  });
});

describe('record layer leniency', () => {
  /** Hand-build a record the way `seal` would, so a test can use a header this build would never write. */
  function handSealed(sender: CipherState, header: Uint8Array, body: Uint8Array): Uint8Array {
    const plaintext = new Uint8Array(RECORD_PAD_PREFIX_BYTES + body.length);
    plaintext.set(body, RECORD_PAD_PREFIX_BYTES);
    const sealed = sender.encryptWithAd(header, plaintext);
    const record = new Uint8Array(header.length + sealed.length);
    record.set(header, 0);
    record.set(sealed, header.length);
    return record;
  }

  it('accepts a lane code it does not know, and reports it as null', () => {
    // A newer peer using a seventh lane. The record is still opened and counted correctly, so the frame's own `t` decides what
    // happens next — an unknown lane must not be a reason to tear a connection down (CLAUDE.md).
    const key = counterRandom(11)(32);
    const mac = new RecordChannel({ send: CipherState.withKey(counterRandom(12)(32)), recv: CipherState.withKey(key) });
    const record = handSealed(CipherState.withKey(key), Uint8Array.of(1, 6, 0, 0, 0, 0, 0, 0, 0, 0), Uint8Array.of(42));
    const opened = mac.open(record);
    expect(opened.lane).toBeNull();
    expect([...opened.payload]).toEqual([42]);
  });

  it('ignores reserved flag bits', () => {
    const key = counterRandom(13)(32);
    const mac = new RecordChannel({ send: CipherState.withKey(counterRandom(14)(32)), recv: CipherState.withKey(key) });
    const record = handSealed(CipherState.withKey(key), Uint8Array.of(1, 0x40 | 1, 0, 0, 0, 0, 0, 0, 0, 0), Uint8Array.of(9));
    const opened = mac.open(record);
    expect(opened.lane).toBe('rpc');
    expect(opened.deflated).toBe(false);
    expect([...opened.payload]).toEqual([9]);
  });
});

describe('CipherState', () => {
  it('does not advance its nonce on a failed decrypt', () => {
    const key = counterRandom(21)(32);
    const sender = CipherState.withKey(key);
    const receiver = CipherState.withKey(key);
    const ad = Uint8Array.of(1, 2);
    const sealed = sender.encryptWithAd(ad, Uint8Array.of(5));
    const broken = sealed.slice();
    broken[0] ^= 0xff;
    expectFailure(() => receiver.decryptWithAd(ad, broken), 'auth');
    expect(receiver.nonce).toBe(0);
    expect([...receiver.decryptWithAd(ad, sealed)]).toEqual([5]);
    expect(receiver.nonce).toBe(1);
  });

  it('rekeys to a different key (spec 5.1), which this wire never does', () => {
    const key = counterRandom(22)(32);
    const a = CipherState.withKey(key);
    const b = CipherState.withKey(key);
    b.rekey();
    const sealed = a.encryptWithAd(new Uint8Array(0), Uint8Array.of(1));
    expectFailure(() => b.decryptWithAd(new Uint8Array(0), sealed), 'auth');
  });
});
