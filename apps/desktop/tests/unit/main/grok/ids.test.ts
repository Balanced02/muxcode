// Grok session ids (ARCHITECTURE §5.3b, D19, TF 10.4, TF 10.12): MuxCode picks a UUIDv7 and sends it as session/new _meta.sessionId.
import { describe, expect, it } from 'vitest';
import { GROK_SESSION_ID_RE, UUID_V7_RE, isGrokSessionId, newGrokSessionId, uuidV7Time } from '../../../../src/main/grok/ids';

describe('newGrokSessionId', () => {
  it('is a lower-case RFC 9562 UUIDv7 carrying the time in ms', () => {
    const now = Date.UTC(2026, 9, 21, 12, 0, 0, 123);
    const id = newGrokSessionId(now);
    expect(id).toMatch(UUID_V7_RE);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidV7Time(id)).toBe(now);
    expect(isGrokSessionId(id)).toBe(true);
  });

  it('puts the timestamp first and the version and variant bits over the random bytes', () => {
    const ones = () => new Uint8Array(16).fill(0xff);
    expect(newGrokSessionId(0, ones)).toBe('00000000-0000-7fff-bfff-ffffffffffff');
    const zeros = () => new Uint8Array(16);
    expect(newGrokSessionId(0x0190_a000_0000, zeros)).toBe('0190a000-0000-7000-8000-000000000000');
  });

  it('ids sort by time and do not repeat', () => {
    const ids = Array.from({ length: 200 }, (_, i) => newGrokSessionId(1_700_000_000_000 + i));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(Array.from({ length: 1000 }, () => newGrokSessionId())).size).toBe(1000);
  });
});

describe('isGrokSessionId', () => {
  it.each([
    ['0190a000-0000-7000-8000-000000000000', true],
    ['00000000-0000-4000-8000-000000000000', true],      // a v4 is accepted too (TF 10.12)
    ['0190A000-0000-7000-8000-000000000000', true],
    ['0190a000-0000-7000-8000-00000000000', false],
    ['0190a000000070008000000000000000', false],
    ['../0190a000-0000-7000-8000-000000000000', false],
    ['', false],
  ])('%j -> %s', (id, ok) => {
    expect(isGrokSessionId(id)).toBe(ok);
    expect(GROK_SESSION_ID_RE.test(id)).toBe(ok);
  });

  it('uuidV7Time is undefined for anything but a v7', () => {
    expect(uuidV7Time('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });
});
