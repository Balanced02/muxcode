// Settings › Remote control, the rules with no DOM in them (docs/REMOTE.md §2.2, §3.4, §4.1): what "armed" means, the countdown,
// the address the QR carries, and the two numbers the section restates from the protocol package.
import { describe, expect, it } from 'vitest';
import type { RemoteDeviceView, RemoteState } from '@shared/models';
import { CAP_TTL_MS, capActive } from '@protocol/policy';
import { MAX_PAIRED_DEVICES, PAIRING_WINDOW_MS } from '@protocol/session';
import {
  CAP_DESCRIPTIONS, CAP_TTL_HOURS, REMOTE_CAPS, REMOTE_MAX_DEVICES,
  addressLabel, capArmed, capsExpired, formatCountdown, otherAddresses, pairingUrlFor,
} from '../../../../src/renderer/src/components/settings/remoteModel';
import { MOCK_MAX_PAIRED_DEVICES, MOCK_PAIRING_WINDOW_MS } from '../../../../src/renderer/src/mock/remoteMock';

const NOW = 1_700_000_000_000;

function device(patch: Partial<RemoteDeviceView> = {}): RemoteDeviceView {
  return {
    id: 'dev-1', name: "Alex's iPhone", platform: 'ios', pairedAt: NOW - 86_400_000, connected: true, notify: true,
    caps: { write: false, shell: false, bypass: false, rules: false }, ...patch,
  };
}

describe('remoteModel', () => {
  it('restates the protocol numbers it cannot import, and they agree', () => {
    // The renderer keeps the Noise crypto out of its bundle, so these are copies; if the protocol ever changes one, this fails.
    expect(REMOTE_MAX_DEVICES).toBe(MAX_PAIRED_DEVICES);
    expect(MOCK_MAX_PAIRED_DEVICES).toBe(MAX_PAIRED_DEVICES);
    expect(MOCK_PAIRING_WINDOW_MS).toBe(PAIRING_WINDOW_MS);
    expect(CAP_TTL_HOURS).toBe(CAP_TTL_MS / 3_600_000);
  });

  it('calls a capability armed exactly when the policy gate would', () => {
    const armed = device({ caps: { write: true, shell: false, bypass: false, rules: false }, capsUntil: NOW + 60_000 });
    for (const cap of REMOTE_CAPS) expect(capArmed(armed, cap, NOW)).toBe(capActive(armed, cap, NOW));
    expect(capArmed(armed, 'write', NOW)).toBe(true);
    expect(capArmed(armed, 'shell', NOW)).toBe(false);

    // Expired, and — the case that matters — a bit set with no expiry at all, which fails closed on both sides.
    const expired = device({ caps: { write: true, shell: false, bypass: false, rules: false }, capsUntil: NOW - 1 });
    const noExpiry = device({ caps: { write: true, shell: false, bypass: false, rules: false } });
    expect(capArmed(expired, 'write', NOW)).toBe(false);
    expect(capArmed(noExpiry, 'write', NOW)).toBe(false);
    expect(capsExpired(expired, NOW)).toBe(true);
    expect(capsExpired(noExpiry, NOW)).toBe(true);
    expect(capsExpired(armed, NOW)).toBe(false);
    expect(capsExpired(device(), NOW)).toBe(false);
  });

  it('counts a pairing window down like a stopwatch and never below zero', () => {
    expect(formatCountdown(PAIRING_WINDOW_MS)).toBe('1:30');
    expect(formatCountdown(84_400)).toBe('1:25');
    expect(formatCountdown(9_000)).toBe('0:09');
    expect(formatCountdown(0)).toBe('0:00');
    expect(formatCountdown(-5_000)).toBe('0:00');
  });

  it('shows the address as the phone types it, and offers the others', () => {
    expect(addressLabel('192.168.1.24', 7845)).toBe('192.168.1.24:7845');
    expect(addressLabel('', 7845)).toBe('');
    expect(addressLabel('192.168.1.24', 0)).toBe('');
    const state = { host: '192.168.1.24', port: 7845, addresses: ['192.168.1.24', '10.0.0.8', '[fd00::2]'] } as RemoteState;
    expect(otherAddresses(state)).toEqual(['10.0.0.8', '[fd00::2]']);
  });

  it('re-points the pairing QR at the live address without touching the key or the psk', () => {
    const url = 'muxcode://pair?v=1&h=192.168.1.24&p=7845&s=STATIC&k=PSK';
    expect(pairingUrlFor(url, '10.0.0.8', 51234)).toBe('muxcode://pair?v=1&h=10.0.0.8&p=51234&s=STATIC&k=PSK');
    // A Mac that stopped listening has no address to offer, so the code is left exactly as it was issued.
    expect(pairingUrlFor(url, '', 0)).toBe(url);
  });

  it('describes every capability, and warns about the two that are a shell', () => {
    for (const cap of REMOTE_CAPS) expect(CAP_DESCRIPTIONS[cap].length).toBeGreaterThan(20);
    expect(CAP_DESCRIPTIONS.shell).toContain('leave it off');
    expect(CAP_DESCRIPTIONS.rules).toContain('Always allow');
  });
});
