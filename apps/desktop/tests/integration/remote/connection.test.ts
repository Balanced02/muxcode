// One connection's life over a real socket (docs/REMOTE.md §2.2, §2.5, §4.3): reconnecting with IK, a key the registry refuses, the
// idle close, a frame over the cap, revocation, the 90-second owner grace, and what the Mac is allowed to write about any of it.
//
// The close codes are the point of this file. They are the only thing the Mac tells a peer, and each one has a different answer on
// the phone: 4401 pair again, 4403 this device is no longer paired, 4408 the link went quiet, 4413 that frame was too large,
// 4429 slow down. An unknown static key and a revoked one deliberately produce the *same* code, so a port scanner learns nothing.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { IDLE_TIMEOUT_MS, MAX_FRAME_BYTES, REMOTE_CLOSE } from '@protocol/frames';
import { MAX_SOCKETS_PER_DEVICE } from '@protocol/session';
import { generateKeyPair } from '@protocol/noise/handshake';
import { closeCodeMessage } from '@protocol/session';
import { remoteOwner } from '../../../src/main/remote/dispatch';
import { measured, seedProject, startHarness, waitFor, type RemoteHarness } from './harness';

let h: RemoteHarness;

beforeEach(async () => {
  h = await startHarness();
});

afterEach(async () => {
  await h?.cleanup();
});

describe('the greeting snapshot', () => {
  it('sends a reading of the four lists after `welcome`, so a phone that never cold-syncs still has a Sessions list', async () => {
    await h.startRemote({ clock: 'real' });
    await seedProject(h);
    const { probe } = await h.pair();

    // No calls at all from this device. Every list screen on the phone is a projection of *change* events, so without this a phone
    // whose cold sync did not run shows nothing against a Mac that is merely quiet — which is exactly what the shipped build does,
    // because it drops its own `welcome` signal before the cold sync can be started from it.
    await waitFor(
      () => ['summaries.changed', 'projects.changed', 'accounts.changed', 'usage.changed'].every((t) => probe.events.some((e) => e.type === t)),
      'the greeting snapshot',
      8_000,
    );
  });

  it('never lets the snapshot overwrite a newer reading the Mac already sent', async () => {
    await h.startRemote({ clock: 'real' });
    const { conversationId } = await seedProject(h);
    const { probe } = await h.pair();
    await waitFor(() => probe.events.some((e) => e.type === 'summaries.changed'), 'the greeting snapshot', 8_000);

    // `projects:summaries` awaits a real `git status`, so a snapshot can resolve after a change that happened while it ran; the live
    // lane replaces by type, so an unguarded one would roll the phone back to the pre-change reading.
    const titles = () => probe.events.filter((e) => e.type === 'summaries.changed').at(-1);
    await probe.api.conversations.rename(conversationId, 'Renamed while greeting');
    await waitFor(() => {
      const last = titles();
      return last?.type === 'summaries.changed' && last.summaries.some((x) => x.conversation.title === 'Renamed while greeting');
    }, 'the rename to be the newest reading the phone holds', 8_000);
  });
});

describe('reconnecting', () => {
  it('a paired device reconnects with one IK round trip and is recognised by its pinned key alone', async () => {
    await h.startRemote({ clock: 'real' });
    const paired = await h.pair({ device: { name: 'Alex phone', platform: 'ios', app: '1.0.0 (1)' } });
    const firstSeen = h.remote.state().devices[0]!.lastSeenAt;
    paired.probe.close();
    await waitFor(() => h.remote.state().devices[0]!.connected === false, 'the Mac to notice the socket go');

    const started = Date.now();
    const again = await h.reconnect(paired);
    const reconnectMs = Date.now() - started;

    expect(again.welcome?.caps).toEqual({ write: false, shell: false, bypass: false, rules: false });
    expect(h.remote.state().devices).toHaveLength(1);
    expect(h.remote.state().devices[0]!.connected).toBe(true);
    expect(h.remote.state().devices[0]!.lastSeenAt).toBeGreaterThanOrEqual(firstSeen ?? 0);
    // IK is one round trip; this is the number a phone's "reconnect on unlock" budget is built from (§9).
    measured(`reconnect: connect ${again.timings.connectMs} ms · IK ${again.timings.handshakeMs} ms · welcome ${again.timings.welcomeMs} ms · total ${reconnectMs} ms`);
    expect(reconnectMs).toBeLessThan(2_000);
  });

  it('an unknown static key and a revoked one are refused identically, with 4403 and nothing said', async () => {
    await h.startRemote({ clock: 'real' });
    const paired = await h.pair();
    paired.probe.close();

    // Never heard of: no registry entry matches, so IK cannot complete.
    const stranger = await h.open({ staticKeyPair: generateKeyPair((n) => new Uint8Array(randomBytes(n))) });
    await expect(stranger.reconnect({ macStatic: paired.macStatic })).rejects.toThrow();
    const unknown = await stranger.whenClosed();

    // Revoked: the record is a tombstone, `findByStaticKey` skips it, and the handshake dies at the same byte.
    await h.remote.revokeDevice(paired.deviceId);
    const revoked = await h.open({ staticKeyPair: paired.staticKeyPair });
    await expect(revoked.reconnect({ macStatic: paired.macStatic })).rejects.toThrow();
    const after = await revoked.whenClosed();

    expect(unknown.code).toBe(REMOTE_CLOSE.UNAUTHORISED);
    expect(after.code).toBe(unknown.code);
    expect(closeCodeMessage(after.code)).toMatch(/no longer paired/);
    expect(h.remote.state().devices).toHaveLength(0);
  });

  it('a third socket for one device is refused, so a reconnect may overlap a dying socket but a queue cannot form', async () => {
    await h.startRemote({ clock: 'real' });
    const paired = await h.pair();                                  // socket one, still open
    const second = await h.reconnect(paired);                        // socket two: the overlap §2.2 allows
    expect(second.welcome).toBeTruthy();

    const third = await h.open({ staticKeyPair: paired.staticKeyPair });
    await third.reconnect({ macStatic: paired.macStatic });          // the handshake completes; the session is what is refused
    expect(await third.whenClosed()).toMatchObject({ code: REMOTE_CLOSE.RATE_LIMITED });
    expect(MAX_SOCKETS_PER_DEVICE).toBe(2);
  });
});

describe('closing', () => {
  it('closes an idle socket itself, so the code is the Mac\'s and diagnosable rather than a bare reset', async () => {
    // The injected clock: sixty seconds of silence cost a millisecond, and the deadline fires where the code puts it — in `tick()`.
    await h.startRemote({ clock: 'fake' });
    const paired = await h.pair();
    expect(paired.probe.closed).toBe(false);

    h.advance(IDLE_TIMEOUT_MS + 1_000);
    const closed = await paired.probe.whenClosed();
    expect(closed.code).toBe(REMOTE_CLOSE.IDLE);
    expect(closeCodeMessage(closed.code)).toMatch(/went quiet/);
    expect(h.remote.state().devices[0]!.connected).toBe(false);
  });

  it('refuses a record above the frame cap with 4413 rather than letting the WebSocket library answer for it', async () => {
    await h.startRemote({ clock: 'real' });
    const paired = await h.pair();

    // Not a frame the probe would ever build — `session.send` refuses its own oversized frame — so it goes on the wire raw. The
    // listener's own `maxPayload` sits a little above the cap precisely so this reaches `RemoteSession` and gets the documented code.
    paired.probe.sendRaw(new Uint8Array(MAX_FRAME_BYTES + 1));
    expect(await paired.probe.whenClosed()).toMatchObject({ code: REMOTE_CLOSE.TOO_LARGE });
  });

  it('says goodbye before it goes: revoked closes at once, quitting closes politely', async () => {
    await h.startRemote({ clock: 'fake' });
    const paired = await h.pair();
    const other = await h.pair({ staticKeyPair: generateKeyPair((n) => new Uint8Array(randomBytes(n))), device: { name: 'Alex tablet', platform: 'ios', app: '1.0.0 (1)' } });
    expect(h.remote.state().devices).toHaveLength(2);

    // Revoke: the key stops authenticating, the live socket is told why, and the owner scope is released immediately rather than
    // after the grace — the phone wipes its secure store and its cache on this one (§4.3).
    await h.remote.revokeDevice(paired.deviceId);
    expect(await paired.probe.whenClosed()).toMatchObject({ code: REMOTE_CLOSE.UNAUTHORISED });
    expect(paired.probe.bye?.reason).toBe('revoked');
    expect(h.released).toContain(remoteOwner(paired.deviceId));

    // Quit: every phone is told, so it says "your Mac quit" rather than showing a connection that died for no reason (§9).
    await h.remote.dispose();
    expect(await other.probe.whenClosed()).toMatchObject({ code: REMOTE_CLOSE.GOING_AWAY });
    expect(other.probe.bye?.reason).toBe('quit');
  });

  it('goes away with the app: `Services.dispose()` tells every phone and gives the port back', async () => {
    // The `RemoteService` the graph built, and the shutdown sequence it is part of (ARCHITECTURE §5.20): `dispose()` is awaited
    // before the scopes are released, so a phone is told rather than left watching a connection die for no reason (§9).
    await h.startRemote({ clock: 'real' });
    const port = h.port;
    const paired = await h.pair();

    await h.services.dispose();
    expect(await paired.probe.whenClosed()).toMatchObject({ code: REMOTE_CLOSE.GOING_AWAY });
    expect(paired.probe.bye?.reason).toBe('quit');

    // "Remote access off" has to mean the port is free, not that it will be shortly (§4.3): something else can take it at once.
    const after = createServer();
    await new Promise<void>((resolve, reject) => {
      after.once('error', reject);
      after.listen({ port, host: '::' }, () => resolve());
    });
    await new Promise<void>((resolve) => after.close(() => resolve()));
  });

  it('keeps the owner scope across a dropped socket, and a reconnect inside the grace picks it straight back up', async () => {
    await h.startRemote({ clock: 'fake' });
    const paired = await h.pair();
    const owner = remoteOwner(paired.deviceId);

    // A lock-screen blip: the socket goes and the scope does not, so the phone's pty and git watches survive it (§2.5).
    paired.probe.close();
    await waitFor(() => h.remote.state().devices[0]!.connected === false, 'the Mac to notice the socket go');
    await new Promise((r) => setTimeout(r, 200));
    expect(h.released).not.toContain(owner);

    const again = await h.reconnect(paired);
    expect(again.welcome).toBeTruthy();
    expect(h.released).not.toContain(owner);
    expect(h.remote.state().devices[0]!.connected).toBe(true);
  });
});

describe('what it writes down', () => {
  it('logs the close code, a device hash and a bucketed network — never a name, an address or a body (§5.5)', async () => {
    await h.startRemote({ clock: 'fake' });
    const paired = await h.pair({ device: { name: 'Alex phone', platform: 'ios', app: '1.0.0 (1)' } });
    await paired.probe.api.app.getInfo();
    await h.remote.revokeDevice(paired.deviceId);
    await paired.probe.whenClosed();

    expect(h.log.length).toBeGreaterThan(3);
    const text = JSON.stringify(h.log);
    for (const secret of ['Alex phone', paired.sas, h.home.home, '127.0.0.1', 'Harbor', 'alex@example.com']) {
      expect(text, `the log must not carry ${secret}`).not.toContain(secret);
    }
    for (const line of h.log) {
      if (line.device !== undefined) expect(line.device).toMatch(/^[0-9a-f]{8}$/);
      // An address is only ever the network it was in: `127.0.0.0/24`, never the peer itself.
      if (line.net !== undefined) expect(line.net).toMatch(/\.0\/24$|::\/48$/);
    }
    expect(h.log.map((l) => l.event)).toEqual(expect.arrayContaining(['listen', 'handshake', 'paired', 'session', 'revoked']));
  });
});
