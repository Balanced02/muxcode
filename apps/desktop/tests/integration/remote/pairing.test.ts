// Pairing over a real socket (docs/REMOTE.md §4.1, §4.2; Phase 2 "done when"): the Mac opens a 90-second single-use window, the
// headless probe scans the invite and drives `Noise_XXpsk0_25519_ChaChaPoly_SHA256`, and nothing at all is enrolled until six
// digits derived from the handshake hash are typed at the Mac.
//
// The four cases here are the four endings §4.2 describes: the owner's own phone; a device whose digits do not match; a second
// device racing the same window; and a window that has run out. The last three all end with the attempt burnt and the socket closed
// with a code that says nothing about which it was.
//
// Every listener binds an ephemeral port and is closed in afterEach (harness.ts).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parsePairingInvite, PAIRING_URL_MAX_CHARS, SAS_DIGITS } from '@protocol/crypto';
import { REMOTE_CLOSE } from '@protocol/frames';
import { PAIRING_WINDOW_MS } from '@protocol/session';
import { DH_BYTES } from '@protocol/noise/handshake';
import { measured, startHarness, waitFor, type RemoteHarness } from './harness';

let h: RemoteHarness;

beforeEach(async () => {
  h = await startHarness();
});

afterEach(async () => {
  await h?.cleanup();
});

describe('pairing over the socket', () => {
  it('shows an invite, takes six digits typed at the Mac, and enrols a device with no capabilities', async () => {
    // The `RemoteService` the graph built (ARCHITECTURE §5.20), on the real clock: this is the wiring, not a stand-in.
    const remote = await h.startRemote({ clock: 'real' });
    expect(remote).toBe(h.services.remote);

    const listening = remote.state();
    expect(listening.phase).toBe('listening');
    expect(listening.enabled).toBe(true);
    // The configured port was taken, so §2.2's ephemeral fallback ran and the state reports the port actually bound.
    expect(listening.port).not.toBe(h.services.settings().remotePort);
    expect(listening.addresses.length).toBeGreaterThan(0);
    expect(h.events.some((e) => e.type === 'remote.state' && e.state.phase === 'listening')).toBe(true);

    const invite = h.remote.beginPairing();
    expect(invite.url.length).toBeLessThanOrEqual(PAIRING_URL_MAX_CHARS);
    const parsed = parsePairingInvite(invite.url);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.invite.staticKey).toHaveLength(DH_BYTES);
    expect(parsed.invite.port).toBe(listening.port);
    expect(invite.expiresAt - Date.now()).toBeGreaterThan(PAIRING_WINDOW_MS - 5_000);

    const probe = await h.open({ device: { name: 'Alex phone', platform: 'ios', app: '1.0.0 (1)' } });
    const started = Date.now();
    const { sas } = await probe.pair(parsed.invite);
    const handshakeMs = Date.now() - started;
    expect(sas).toMatch(/^\d{6}$/);
    expect(sas).toHaveLength(SAS_DIGITS);

    // What the Mac shows the owner in step 2 of the dialog: the device, and the address it connected from. Never the digits — a Mac
    // that could render them would turn typing into compare-and-tap (§4.1). The phone finishes the handshake one message before the
    // Mac does, so the dialog waits for the claim to land rather than assuming it already has.
    await waitFor(() => h.remote.state().pairing?.claim, 'the claim to reach the Mac');
    const claimed = h.remote.state();
    expect(claimed.pairing?.attemptId).toBe(invite.attemptId);
    expect(claimed.pairing?.claim?.device.name).toBe('Alex phone');
    expect(claimed.pairing?.claim?.from).toMatch(/127\.0\.0\.1$/);
    expect(JSON.stringify(claimed)).not.toContain(sas);
    expect(claimed.devices).toHaveLength(0);

    const welcomed = probe.hello();
    await h.remote.confirmPairing(invite.attemptId, sas);
    const welcome = await welcomed;

    expect(welcome.appVersion).toBe('0.1.0-test');
    // Paired into read-and-prompt and nothing more (§4.1): the four capabilities are armed at the Mac, later, per device.
    expect(welcome.caps).toEqual({ write: false, shell: false, bypass: false, rules: false });
    expect(welcome.capsUntil).toBeUndefined();
    expect(welcome.policy.never['app:copyText']).toBeTruthy();

    const paired = h.remote.state();
    expect(paired.pairing).toBeUndefined();
    expect(paired.devices).toHaveLength(1);
    expect(paired.devices[0]).toMatchObject({ name: 'Alex phone', platform: 'ios', connected: true, app: '1.0.0 (1)' });
    expect(paired.devices[0]!.caps).toEqual({ write: false, shell: false, bypass: false, rules: false });
    expect(h.events.some((e) => e.type === 'remote.state' && e.state.devices.length === 1)).toBe(true);

    // The measurement Phase 2 is supposed to report, for the phone's own budget (§9).
    measured(`pairing: connect ${probe.timings.connectMs} ms · XXpsk0 ${handshakeMs} ms · welcome ${probe.timings.welcomeMs} ms`);
    expect(handshakeMs).toBeLessThan(2_000);
  });

  it('a mismatched SAS burns the attempt, closes the socket and enrols nobody', async () => {
    await h.startRemote({ clock: 'real' });
    const invite = h.remote.beginPairing();
    const parsed = parsePairingInvite(invite.url);
    if (!parsed.ok) throw new Error(parsed.problem);

    const probe = await h.open();
    const { sas } = await probe.pair(parsed.invite);
    void probe.hello().catch(() => undefined);      // never answered: the attempt is about to be refused

    // §4.2's ending: the attacker who photographed the QR and won the race shows the owner different digits from the ones on their
    // own phone, the owner rejects, and the attempt is spent either way.
    await waitFor(() => h.remote.state().pairing?.claim, 'the claim to reach the Mac');
    const wrong = sas === '000000' ? '111111' : '000000';
    await expect(h.remote.confirmPairing(invite.attemptId, wrong)).rejects.toThrow(/did not match/);
    expect(await probe.whenClosed()).toMatchObject({ code: REMOTE_CLOSE.HANDSHAKE });
    expect(h.remote.state().devices).toHaveLength(0);

    // Single use: the right digits afterwards are refused too, because there is no attempt left to confirm.
    await expect(h.remote.confirmPairing(invite.attemptId, sas)).rejects.toThrow(/no longer open|expired/);
    expect(h.remote.state().pairing).toBeUndefined();
  });

  it('a second device racing the same window is refused, and the first still pairs', async () => {
    await h.startRemote({ clock: 'real' });
    const invite = h.remote.beginPairing();
    const parsed = parsePairingInvite(invite.url);
    if (!parsed.ok) throw new Error(parsed.problem);

    const first = await h.open({ device: { name: 'Alex phone', platform: 'ios', app: '1.0.0 (1)' } });
    const { sas } = await first.pair(parsed.invite);
    void first.hello().catch(() => undefined);
    await waitFor(() => h.remote.state().pairing?.claim, 'the first claim to reach the Mac');

    // One at a time: the window is claimed, so the second socket never even gets the psk — the pairing path is not there for it.
    const second = await h.open({ device: { name: 'Someone else', platform: 'android', app: '9.9.9' } });
    await expect(second.pair(parsed.invite)).rejects.toThrow();
    expect(await second.whenClosed()).toMatchObject({ code: REMOTE_CLOSE.HANDSHAKE });
    expect(h.remote.state().pairing?.claim?.device.name).toBe('Alex phone');

    await h.remote.confirmPairing(invite.attemptId, sas);
    expect(h.remote.state().devices.map((d) => d.name)).toEqual(['Alex phone']);
  });

  it('the window expires after 90 seconds, and no window at all means the pairing path does not exist', async () => {
    // The injected clock: 90 seconds of waiting cost nothing, and the expiry is applied where the code applies it — lazily, without
    // depending on a timer having fired.
    await h.startRemote({ clock: 'fake' });
    const invite = h.remote.beginPairing();
    const parsed = parsePairingInvite(invite.url);
    if (!parsed.ok) throw new Error(parsed.problem);

    h.advance(PAIRING_WINDOW_MS + 1_000);
    const late = await h.open();
    await expect(late.pair(parsed.invite)).rejects.toThrow();
    expect(await late.whenClosed()).toMatchObject({ code: REMOTE_CLOSE.HANDSHAKE });
    await expect(h.remote.confirmPairing(invite.attemptId, '123456')).rejects.toThrow(/expired|no longer open|scanned/);

    // With no dialog open on the Mac there is no psk to run XXpsk0 with, so a stranger's pairing attempt is closed 4401 (§4.1).
    const uninvited = await h.open();
    await expect(uninvited.pair(parsed.invite)).rejects.toThrow();
    expect(await uninvited.whenClosed()).toMatchObject({ code: REMOTE_CLOSE.HANDSHAKE });
    expect(h.remote.state().devices).toHaveLength(0);
  });
});
