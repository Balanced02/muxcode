// src/session.ts: the per-connection state machine — the prelude, the deadlines, the heartbeat, the ack window and the close codes.

import { describe, expect, it } from 'vitest';
import {
  ACK_BYTES,
  ACK_INTERVAL_MS,
  IDLE_TIMEOUT_MS,
  MAX_FRAME_BYTES,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
  REMOTE_CLOSE,
  RESERVE_BYTES,
  WINDOW_BYTES,
  type ClientFrame,
  type HostFrame,
} from '@protocol/frames';
import { RecordChannel } from '@protocol/crypto';
import { CipherState, newConnectionId } from '@protocol/noise/index';
import {
  DEFAULT_SESSION_TIMINGS,
  HANDSHAKE_MODE_CODES,
  HANDSHAKE_TIMEOUT_MS,
  MAX_HANDSHAKE_BYTES,
  RemoteSession,
  SessionError,
  TokenBucket,
  closeCodeForBye,
  closeCodeMessage,
  createClientSession,
  createHostSession,
  decodeConnectionPrelude,
  decodeHandshakeEnvelope,
  encodeConnectionPrelude,
  encodeHandshakeEnvelope,
  isSessionError,
  type SessionTimings,
} from '@protocol/session';
import { counterRandom } from './helpers/bytes';
import { fakeClock, type FakeClock } from './helpers/clock';

/**
 * Two open sessions sharing a pair of keys, the way `HandshakeState.split()` hands them over. The handshake itself is exercised in
 * endpoints.test.ts; what this file is about is what happens afterwards.
 */
function openPair(clock: FakeClock, timings?: Partial<SessionTimings>): {
  mac: RemoteSession<HostFrame, ClientFrame>;
  phone: RemoteSession<ClientFrame, HostFrame>;
} {
  const random = counterRandom(7);
  const k1 = random(32);
  const k2 = random(32);
  const now = () => clock.now;
  const mac = createHostSession({ now, randomBytes: counterRandom(3), ...(timings ? { timings } : {}) });
  const phone = createClientSession({ now, ...(timings ? { timings } : {}) });
  const prelude = mac.openPrelude();
  phone.acceptPrelude(prelude.bytes);
  mac.established(new RecordChannel({ send: CipherState.withKey(k1), recv: CipherState.withKey(k2) }));
  phone.established(new RecordChannel({ send: CipherState.withKey(k2), recv: CipherState.withKey(k1) }));
  return { mac, phone };
}

function caught(fn: () => unknown): SessionError {
  try {
    fn();
  } catch (e) {
    if (isSessionError(e)) return e;
    throw e;
  }
  throw new Error('expected a SessionError');
}

describe('close codes', () => {
  it('are the five docs/REMOTE.md §2.2 names, in the application range', () => {
    expect(REMOTE_CLOSE.HANDSHAKE).toBe(4401);
    expect(REMOTE_CLOSE.UNAUTHORISED).toBe(4403);
    expect(REMOTE_CLOSE.IDLE).toBe(4408);
    expect(REMOTE_CLOSE.TOO_LARGE).toBe(4413);
    expect(REMOTE_CLOSE.RATE_LIMITED).toBe(4429);
    for (const code of Object.values(REMOTE_CLOSE)) expect(code).toBeGreaterThanOrEqual(4000);
    // There is deliberately no 4404 "peer absent": with no third party to ask, a refused connect already says the Mac is not
    // listening and a timeout already says it is not on this network.
    expect(Object.values(REMOTE_CLOSE)).not.toContain(4404);
  });

  it('makes revocation the one bye the phone can act on', () => {
    // The phone wipes its secure store and its cache on 4403, so quit, sleep, policy and version must NOT look like it.
    expect(closeCodeForBye('revoked')).toBe(REMOTE_CLOSE.UNAUTHORISED);
    for (const reason of ['quit', 'sleep', 'policy', 'version', 'other'] as const) {
      expect(closeCodeForBye(reason)).toBe(REMOTE_CLOSE.GOING_AWAY);
    }
  });

  it('has a sentence for each, and a fallback for a code a newer Mac invents', () => {
    for (const code of Object.values(REMOTE_CLOSE)) expect(closeCodeMessage(code).length).toBeGreaterThan(10);
    expect(closeCodeMessage(4999)).toBe('The connection to your Mac ended.');
    // An unknown key and a revoked one close identically, so the message must not guess which (docs/REMOTE.md §1.1).
    expect(closeCodeMessage(REMOTE_CLOSE.UNAUTHORISED)).not.toMatch(/unknown|revoked/i);
  });
});

describe('the pre-handshake bytes', () => {
  it('round-trips the connection id the Mac writes first', () => {
    const id = newConnectionId(counterRandom(5));
    const bytes = encodeConnectionPrelude(id);
    expect(bytes.length).toBe(16);
    expect(decodeConnectionPrelude(bytes)).toBe(id);
  });

  it('refuses a prelude of any other length, rather than guessing', () => {
    expect(decodeConnectionPrelude(new Uint8Array(15))).toBeNull();
    expect(decodeConnectionPrelude(new Uint8Array(17))).toBeNull();
    expect(decodeConnectionPrelude(new Uint8Array(0))).toBeNull();
  });

  it('carries one mode byte in front of the first Noise message', () => {
    const message = Uint8Array.of(1, 2, 3, 4);
    for (const mode of ['pair', 'reconnect'] as const) {
      const envelope = encodeHandshakeEnvelope(mode, message);
      expect(envelope[0]).toBe(HANDSHAKE_MODE_CODES[mode]);
      const decoded = decodeHandshakeEnvelope(envelope);
      expect(decoded?.mode).toBe(mode);
      expect([...(decoded?.message ?? [])]).toEqual([1, 2, 3, 4]);
    }
  });

  it('drops an unknown mode, an empty message and anything oversized without parsing it', () => {
    expect(decodeHandshakeEnvelope(Uint8Array.of(0x09, 1))).toBeNull();
    expect(decodeHandshakeEnvelope(Uint8Array.of(HANDSHAKE_MODE_CODES.pair))).toBeNull();
    expect(decodeHandshakeEnvelope(new Uint8Array(0))).toBeNull();
    const huge = new Uint8Array(MAX_HANDSHAKE_BYTES + 1);
    huge[0] = HANDSHAKE_MODE_CODES.reconnect;
    expect(decodeHandshakeEnvelope(huge)).toBeNull();
  });
});

describe('phases', () => {
  it('walks prelude -> handshake -> open, and the phone reads the id the Mac generated', () => {
    const clock = fakeClock();
    const mac = createHostSession({ now: () => clock.now, randomBytes: counterRandom(3) });
    const phone = createClientSession({ now: () => clock.now });
    expect(mac.phase).toBe('prelude');
    const prelude = mac.openPrelude();
    expect(mac.phase).toBe('handshake');
    expect(phone.acceptPrelude(prelude.bytes)).toBe(prelude.connectionId);
    expect(phone.phase).toBe('handshake');
    expect(phone.connectionId).toBe(mac.connectionId);
  });

  it('refuses to send or receive before the record channel exists', () => {
    const clock = fakeClock();
    const mac = createHostSession({ now: () => clock.now, randomBytes: counterRandom(3) });
    expect(caught(() => mac.send({ t: 'pong', n: 1 })).code).toBe(REMOTE_CLOSE.HANDSHAKE);
    expect(caught(() => mac.receive(new Uint8Array(32))).code).toBe(REMOTE_CLOSE.HANDSHAKE);
  });

  it('closes a socket that takes the connection id and then says nothing', () => {
    const clock = fakeClock();
    const mac = createHostSession({ now: () => clock.now, randomBytes: counterRandom(3) });
    mac.openPrelude();
    clock.advance(HANDSHAKE_TIMEOUT_MS - 1);
    expect(mac.tick().close).toBeUndefined();
    clock.advance(1);
    expect(mac.tick().close).toEqual({ code: REMOTE_CLOSE.HANDSHAKE, reason: 'handshake' });
    expect(mac.phase).toBe('closed');
    expect(mac.tick()).toEqual({});           // a closed session has nothing left to say
  });

  it('keeps the first close, because that is the one the log and the phone should carry', () => {
    const clock = fakeClock();
    const { mac } = openPair(clock);
    expect(mac.close(REMOTE_CLOSE.UNAUTHORISED, 'unauthorised').code).toBe(REMOTE_CLOSE.UNAUTHORISED);
    expect(mac.close(REMOTE_CLOSE.IDLE, 'idle').code).toBe(REMOTE_CLOSE.UNAUTHORISED);
    expect(mac.closeInfo).toEqual({ code: REMOTE_CLOSE.UNAUTHORISED, reason: 'unauthorised' });
  });
});

describe('frames', () => {
  it('carries a frame both ways and counts the bytes', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock);
    const record = mac.send({ t: 'welcome', v: 1, appVersion: '1.0.0', caps: { write: false, shell: false, bypass: false, rules: false }, policy: { v: 1, never: {}, caps: {}, guards: {} } });
    const got = phone.receive(record);
    expect(got.frame?.t).toBe('welcome');
    expect(got.lane).toBe('ctrl');
    expect(got.counter).toBe(0);
    expect(mac.stats.framesOut).toBe(1);
    expect(phone.stats.framesIn).toBe(1);
    expect(phone.stats.bytesIn).toBe(record.length);
  });

  it('keeps a frame type it does not know, so the byte count and the counters stay straight', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock);
    const record = mac.send({ t: 'sometime-later' } as unknown as HostFrame);
    const got = phone.receive(record);
    expect(got.frame).toBeUndefined();
    expect(phone.stats.framesIn).toBe(1);
    // and the connection carries on: the next real frame still opens
    expect(phone.receive(mac.send({ t: 'pong', n: 1 })).frame?.t).toBe('pong');
  });

  it('tears the connection down on a replayed record, with no detail on the wire', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock);
    const first = mac.send({ t: 'pong', n: 1 });
    phone.receive(first);
    const error = caught(() => phone.receive(first));
    expect(error.close).toEqual({ code: REMOTE_CLOSE.HANDSHAKE, reason: 'channel' });
    expect(error.message).toBe('remote session closed');    // never says which of the six ways it failed
  });

  it('refuses a frame above the cap in both directions', () => {
    const clock = fakeClock();
    // 200 characters of payload: under the deflate threshold, so the sealed record really is longer than the cap rather than being
    // squeezed back under it.
    const { mac, phone } = openPair(clock, { maxFrameBytes: 100 });
    expect(caught(() => mac.send({ t: 'term', terminalId: 'term-1', data: 'x'.repeat(200) })).close)
      .toEqual({ code: REMOTE_CLOSE.TOO_LARGE, reason: 'frame-too-large' });
    expect(caught(() => phone.receive(new Uint8Array(101))).code).toBe(REMOTE_CLOSE.TOO_LARGE);
  });

  it('spends no counter on the frame it refused, so the channel survives it', () => {
    const clock = fakeClock();
    // Records pad to a 256-byte bucket, so the cap has to leave room for a small frame while still refusing the big one.
    const { mac, phone } = openPair(clock, { maxFrameBytes: 600 });
    phone.receive(mac.send({ t: 'pong', n: 1 }));
    // The Mac tries to send something too large. Sealing consumes a nonce; if it were not rewound, the peer would read the NEXT record
    // as a gap and close the connection with "pair this device again" — a refused frame must cost only that frame.
    // Pseudo-random text (a plain LCG, so the test stays deterministic): a repeating pattern would deflate back under the cap.
    let seed = 1;
    const bulky = Array.from({ length: 4_000 }, () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return String.fromCharCode(33 + (seed % 90));
    }).join('');
    expect(caught(() => mac.send({ t: 'term', terminalId: 'term-1', data: bulky })).close)
      .toEqual({ code: REMOTE_CLOSE.TOO_LARGE, reason: 'frame-too-large' });
    expect(phone.receive(mac.send({ t: 'pong', n: 2 })).frame).toEqual({ t: 'pong', n: 2 });
  });
});

describe('the heartbeat', () => {
  it('pings from the phone after silence, and the Mac answers', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock);
    clock.advance(PING_INTERVAL_MS - 1);
    expect(phone.tick().ping).toBeUndefined();
    clock.advance(1);
    const tick = phone.tick();
    expect(tick.ping).toEqual({ n: 1 });
    expect(phone.tick().ping).toBeUndefined();          // one at a time: the next waits for a pong

    const answer = mac.receive(phone.send({ t: 'ping', n: tick.ping!.n }));
    expect(answer.reply).toEqual({ t: 'pong', n: 1 });
    phone.receive(mac.send(answer.reply as HostFrame));
    clock.advance(PING_TIMEOUT_MS + 1);
    expect(phone.tick().close).toBeUndefined();          // the pong reset the clock
  });

  it('closes when a ping goes unanswered, which is the peer that holds the socket open', () => {
    const clock = fakeClock();
    const { phone } = openPair(clock);
    clock.advance(PING_INTERVAL_MS);
    expect(phone.tick().ping).toEqual({ n: 1 });
    clock.advance(PING_TIMEOUT_MS - 1);
    expect(phone.tick().close).toBeUndefined();
    clock.advance(1);
    expect(phone.tick().close).toEqual({ code: REMOTE_CLOSE.IDLE, reason: 'no-pong' });
  });

  it('ignores a pong for a ping nobody is waiting on', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock);
    expect(() => phone.receive(mac.send({ t: 'pong', n: 99 }))).not.toThrow();
    clock.advance(PING_INTERVAL_MS);
    expect(phone.tick().ping).toEqual({ n: 1 });
  });

  it('closes an idle socket at the Mac, so the close code is ours and diagnosable', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock);
    clock.advance(IDLE_TIMEOUT_MS - 1);
    expect(mac.tick().close).toBeUndefined();
    mac.receive(phone.send({ t: 'ping', n: 1 }));
    clock.advance(IDLE_TIMEOUT_MS - 1);
    expect(mac.tick().close).toBeUndefined();            // traffic reset it
    clock.advance(1);
    expect(mac.tick().close).toEqual({ code: REMOTE_CLOSE.IDLE, reason: 'idle' });
  });

  it('pings from the Mac too, because either side can be the one that goes quiet', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock);
    clock.advance(PING_INTERVAL_MS);
    const tick = mac.tick();
    expect(tick.ping).toEqual({ n: 1 });
    const answer = phone.receive(mac.send({ t: 'ping', n: tick.ping!.n }));
    expect(answer.reply).toEqual({ t: 'pong', n: 1 });
    // `ack` is a client frame, so the Mac never has one to send.
    expect(mac.tick().ack).toBeUndefined();
  });

  it('takes any frame as proof of life, not only a pong', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock);
    clock.advance(PING_INTERVAL_MS);
    expect(phone.tick().ping).toEqual({ n: 1 });
    clock.advance(PING_TIMEOUT_MS - 1);
    phone.receive(mac.send({ t: 'resync', conversationId: 'conv-1' }));
    clock.advance(PING_TIMEOUT_MS);
    // A peer that answered with traffic instead of a pong has still answered; closing here would drop a link that plainly works.
    expect(phone.tick().close).toBeUndefined();
  });
});

describe('acks and the window', () => {
  it('acks cumulatively at the byte threshold or the interval, whichever comes first', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock, { ackBytes: 400, ackIntervalMs: 250 });
    const small = phone.receive(mac.send({ t: 'pong', n: 1 }));
    expect(small.frame?.t).toBe('pong');
    expect(phone.tick().ack).toBeUndefined();            // under both thresholds

    clock.advance(250);
    const first = phone.tick().ack;
    expect(first?.bytes).toBe(phone.stats.bytesIn);
    expect(phone.tick().ack).toBeUndefined();            // nothing new to ack

    phone.receive(mac.send({ t: 'term', terminalId: 'term-1', data: 'x'.repeat(600) }));
    const second = phone.tick().ack;
    expect(second?.bytes).toBe(phone.stats.bytesIn);
    expect(second!.bytes).toBeGreaterThan(first!.bytes);  // cumulative, so a lost ack is made good by the next one
  });

  it('lets the Mac spend its window, and never lets a control lane yield', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock, { windowBytes: 4096, reserveBytes: 1024, maxFrameBytes: 4096 });
    const body = 'x'.repeat(900);
    while (mac.unacked <= 4096 - 1024) mac.send({ t: 'term', terminalId: 'term-1', data: body });

    expect(mac.canSend('bulk')).toBe(false);
    expect(mac.canSend('blob')).toBe(false);
    expect(mac.canSend('term')).toBe(false);
    expect(mac.yieldingLanes()).toEqual(['blob', 'term', 'bulk']);   // and in that order
    // ctrl, rpc and live hold the reserve: a permission request and its answer never queue behind transcript bytes.
    expect(mac.canSend('ctrl')).toBe(true);
    expect(mac.canSend('rpc')).toBe(true);
    expect(mac.canSend('live')).toBe(true);

    mac.receive(phone.send({ t: 'ack', bytes: mac.stats.bytesOut }));
    expect(mac.unacked).toBe(0);
    expect(mac.yieldingLanes()).toEqual([]);
  });

  it('clamps an ack to what was actually sent, and never lets one move backwards', () => {
    const clock = fakeClock();
    const { mac, phone } = openPair(clock);
    mac.send({ t: 'term', terminalId: 'term-1', data: 'hello' });
    const sent = mac.stats.bytesOut;
    mac.receive(phone.send({ t: 'ack', bytes: 10_000_000 }));
    expect(mac.unacked).toBe(0);
    expect(mac.stats.bytesOut).toBe(sent);
    mac.send({ t: 'term', terminalId: 'term-1', data: 'more' });
    mac.receive(phone.send({ t: 'ack', bytes: 1 }));
    expect(mac.unacked).toBe(mac.stats.bytesOut - sent);
  });

  it('defaults to the numbers in frames.ts, so the wire and the machine cannot drift', () => {
    expect(DEFAULT_SESSION_TIMINGS).toEqual({
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      pingIntervalMs: PING_INTERVAL_MS,
      pingTimeoutMs: PING_TIMEOUT_MS,
      handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS,
      ackBytes: ACK_BYTES,
      ackIntervalMs: ACK_INTERVAL_MS,
      windowBytes: WINDOW_BYTES,
      reserveBytes: RESERVE_BYTES,
      maxFrameBytes: MAX_FRAME_BYTES,
    });
    // Two heartbeats fit inside the idle close, so a live-but-quiet link is never cut short.
    expect(PING_INTERVAL_MS * 2).toBeLessThan(IDLE_TIMEOUT_MS);
    expect(MAX_FRAME_BYTES).toBeLessThan(WINDOW_BYTES);
  });
});

describe('TokenBucket', () => {
  it('spends a burst, refuses, then refills from the clock', () => {
    const clock = fakeClock();
    const bucket = new TokenBucket({ perSecond: 3, burst: 6, now: () => clock.now });
    for (let i = 0; i < 6; i++) expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
    clock.advance(334);
    expect(bucket.take()).toBe(true);
    clock.advance(10_000);
    expect(bucket.available).toBe(6);                    // and never more than the burst
  });

  it('does not hand out free tokens when the clock goes backwards', () => {
    let now = 1_000;
    const bucket = new TokenBucket({ perSecond: 1, burst: 2, now: () => now });
    expect(bucket.take(2)).toBe(true);
    now = 0;
    expect(bucket.take()).toBe(false);
  });
});
