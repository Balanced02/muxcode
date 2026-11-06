// Reach over Tailscale (docs/REMOTE.md §5.6) through the real RemoteService: the switch, where the pairing QR points, and what switching it
// off does to a connected phone. A socket from a tailnet address cannot be made here (a test dials loopback), so which peers the accept
// lets in is pinned in tests/unit/main/remote/addresses.test.ts, and that the listener asks it with the local address in server.test.ts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parsePairingInvite } from '@protocol/crypto';
import type { Interfaces } from '../../../src/main/remote/addresses';
import { startHarness, waitFor, type RemoteHarness } from './harness';

const TAILNET = '100.101.102.103';
const LAN = '192.168.1.24';
const nic = (address: string): NonNullable<Interfaces[string]>[number] => ({ address, family: 'IPv4', netmask: '255.255.255.0', mac: '00:00:00:00:00:00', internal: false, cidr: null });

let h: RemoteHarness;
let interfaces: Interfaces;

beforeEach(async () => {
  interfaces = { en0: [nic(LAN)], utun4: [nic(TAILNET)] };
  h = await startHarness();
  await h.startRemote({ clock: 'fake', interfaces: () => interfaces });
});
afterEach(async () => {
  await h.cleanup();
});

const inviteHost = (): string => {
  const parsed = parsePairingInvite(h.remote.beginPairing().url);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.invite.host;
};

describe('reach over Tailscale', () => {
  it('is off by default: the LAN address, no Tailscale address offered', () => {
    const state = h.remote.state();
    expect(state).toMatchObject({ tailscale: false, host: LAN, addresses: [LAN] });
    expect(state.tailnetAddress).toBeUndefined();
    expect(inviteHost()).toBe(LAN);
  });

  it('on: the QR and the address lead with this Mac\'s Tailscale address, the setting is stored, and the listener stays up', async () => {
    const port = h.remote.state().port;
    const state = await h.remote.setTailscale(true);
    expect(state).toMatchObject({ tailscale: true, tailnetAddress: TAILNET, host: TAILNET, addresses: [TAILNET, LAN], port, phase: 'listening' });
    expect(inviteHost()).toBe(TAILNET);
  });

  it('ends a pairing on screen, whose QR names the address that just changed', async () => {
    h.remote.beginPairing();
    expect(h.remote.state().pairing).toBeDefined();
    await h.remote.setTailscale(true);
    expect(h.remote.state().pairing).toBeUndefined();
  });

  it('on with Tailscale down: says so by having no address, and offers the LAN', async () => {
    interfaces = { en0: [nic(LAN)] };
    const state = await h.remote.setTailscale(true);
    expect(state.tailscale).toBe(true);
    expect(state.tailnetAddress).toBeUndefined();
    expect(state.host).toBe(LAN);
  });

  it('never offers a carrier\'s 100.64/10 address on Wi-Fi as a Tailscale one', async () => {
    interfaces = { en0: [nic('100.70.1.2'), nic(LAN)] };
    const state = await h.remote.setTailscale(true);
    expect(state.tailnetAddress).toBeUndefined();
    expect(state.addresses).toEqual([LAN]);
  });

  it('off: every phone is dropped, a phone on the LAN can come straight back, and the Tailscale address is gone', async () => {
    await h.remote.setTailscale(true);
    const paired = await h.pair();
    await waitFor(() => h.remote.state().devices[0]?.connected === true, 'the phone connected');

    const state = await h.remote.setTailscale(false);
    expect(state).toMatchObject({ tailscale: false, host: LAN, phase: 'listening' });
    expect(state.tailnetAddress).toBeUndefined();
    await waitFor(() => h.remote.state().devices[0]?.connected === false, 'the phone dropped');

    h.port = state.port;                                                     // the harness's port is the ephemeral fallback, so it may move
    await h.reconnect(paired);
    await waitFor(() => h.remote.state().devices[0]?.connected === true, 'the phone back');
  });
});
