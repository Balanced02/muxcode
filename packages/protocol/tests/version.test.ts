import { describe, expect, it } from 'vitest';
import { MIN_PROTOCOL_VERSION, PROTOCOL_VERSION, isProtocolVersion, negotiateVersion } from '@protocol/version';

describe('version negotiation', () => {
  it('agrees on the lower version', () => {
    expect(negotiateVersion(PROTOCOL_VERSION)).toEqual({ ok: true, version: PROTOCOL_VERSION });
    expect(negotiateVersion(PROTOCOL_VERSION + 3)).toEqual({ ok: true, version: PROTOCOL_VERSION });
  });

  it('refuses a version below the minimum, with text for each side', () => {
    const local = { version: 4, min: 3 };
    const host = negotiateVersion(2, local, 'host');
    const client = negotiateVersion(2, local, 'client');
    expect(host.ok).toBe(false);
    expect(client.ok).toBe(false);
    expect(host.ok === false && host.message).toMatch(/phone/);
    expect(client.ok === false && client.message).toMatch(/Mac/);
  });

  it('refuses a version that is not a version', () => {
    for (const bad of [undefined, null, '1', 1.5, 0, -1, Number.NaN, {}]) {
      expect(negotiateVersion(bad).ok).toBe(false);
      expect(isProtocolVersion(bad)).toBe(false);
    }
  });

  it('ships a minimum no higher than the current version', () => {
    expect(MIN_PROTOCOL_VERSION).toBeLessThanOrEqual(PROTOCOL_VERSION);
  });
});
