// Remote control, as one service (docs/REMOTE.md §5.1; ARCHITECTURE §5.20).
//
// It owns the listener, the Mac's identity, the device registry, the pairing window and one `RemoteSession` per live connection, and
// it is the only thing in the app that knows all of those exist. `createServices` builds it as `Services.remote` and awaits its
// `dispose()` in the quit sequence; everything the renderer can ask about it goes through the `remote` IPC group, which is `never`
// for a phone.
//
// The two handshakes live here rather than in `server.ts` because they are where policy meets crypto: which psk is live, which static
// keys are enrolled, and what an unknown key is told (nothing — it fails exactly as a revoked one does, 4403, §1.1). The listener
// below it only ever sees bytes.
//
// What it deliberately does not do: read a credential, touch the keychain, or reach into a service. A phone's call goes
// `RemoteSession` -> `remote/dispatch.ts` (policy + guards) -> `ipc/dispatch.ts` -> the same handlers a window uses, and never
// through `ipcMain`, so Electron's own trust model is untouched (§1.3).

import { randomBytes as nodeRandomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { AppSettings, RemoteCaps, RemoteDeviceInfo, RemoteDeviceView, RemotePairingInvite, RemoteState } from '@shared/models';
import type { MuxEvent, MuxHandlers } from '@shared/ipc';
import { REMOTE_CLOSE, type ClientFrame, type HostFrame } from '@protocol/frames';
import { CAP_LABELS, CAP_TTL_MS, REMOTE_CAPS } from '@protocol/policy';
import {
  MAX_SOCKETS_PER_DEVICE, OWNER_GRACE_MS, closeCodeForHandshakeFailure, type RemoteSession as HostSession,
} from '@protocol/session';
import { PROTOCOL_VERSION } from '@protocol/version';
import { RecordChannel, REMOTE_DEFAULT_PORT, deriveSas, encodePairingInvite } from '@protocol/crypto';
import { macDiscoveryId } from '@protocol/discovery';
import { createPairingHandshake, createReconnectHandshake } from '@protocol/noise';
import { buildPrologue } from '@protocol/noise/prologue';
import { DH_BYTES, type RandomBytes } from '@protocol/noise/handshake';
import { utf8Decode, utf8Encode } from '@protocol/noise/bytes';
import { createRemoteDispatch, remoteOwner, type RemoteOwnerScope } from './dispatch';
import { RemoteBlobs } from './blobs';
import { DeviceRegistry, type RemoteDeviceRecord } from './devices';
import { RemoteIdentity } from './identity';
import { MsgIdCache, RemoteSession } from './RemoteSession';
import { PairingManager, type PairingClaim } from './pairing';
import { RemoteServer, type HandshakeOffer, type PortReclaim, type RemoteConnection } from './server';
import { networkInterfaces } from 'node:os';
import { acceptsPeer, localAddresses, preferredAddress, tailnetAddresses, type AddressPolicy, type Interfaces } from './addresses';
import { noAdvertiser, type Advertiser } from './advertise';
import { consoleRemoteLogger, deviceRef, errorClass, type RemoteLogger } from './log';
import { SecretsUnavailableError, ensureSecretDir, type SecretCrypto } from './secretFile';
import type { NewActivityEntry } from '../activity/ActivityLog';

// The grace and the socket limit are `@protocol/session`'s, so the Mac and the phone cannot disagree about how long a lock-screen
// blip may last or how many sockets a reconnect may overlap.
export { MAX_SOCKETS_PER_DEVICE, OWNER_GRACE_MS };

/** Everything `RemoteService` needs from the rest of the app. Nothing here is an Electron import: the graph still builds in node. */
export interface RemoteServiceOptions {
  userData: string;
  appVersion: string;
  settings(): AppSettings;
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  /** `ElectronBindings.encryptSecret` / `decryptSecret`, and nothing else in the repo may call them (REMOTE.md §4.4). */
  crypto: SecretCrypto;
  /** `services.handlersFor`. */
  handlers(owner: string): MuxHandlers;
  /** `services.releaseOwner`, called after the 90-second grace. */
  releaseOwner(owner: string): Promise<void>;
  /** The handler scope of an owner, for the `terminalOwned` guard. */
  scopeFor(owner: string): RemoteOwnerScope;
  /** `services.onEvent`. */
  onEvent(cb: (e: MuxEvent) => void): () => void;
  /** Publishes the `remote.state` MuxEvent. */
  emit(e: MuxEvent): void;
  notice(level: 'info' | 'warn' | 'error', message: string): void;
  /**
   * `Services.activity`. A notice is what the owner sees while they are looking; the feed is what tells them, tomorrow, that a
   * phone was paired or allowed a terminal while they were away from the desk (ARCHITECTURE §5.15). Optional so a fixture can
   * leave it out, never omitted in the app.
   */
  activity?: { add(entry: NewActivityEntry): unknown };
  /** `services.toolImages.fileFor`, for blob refs. */
  toolImageFile(url: string): Promise<string | undefined>;
  randomBytes?: RandomBytes;
  now?: () => number;
  log?: RemoteLogger;
  /**
   * The DNS-SD announcement, up while the listener is (§2.2, §5.1). Default `noAdvertiser`, so a fixture that builds a service starts
   * no process; `createServices` passes the real one.
   */
  advertiser?: Advertiser;
  /** How long the listener holds out for the configured port before taking another (`server.ts`). A test shortens it. */
  portReclaim?: PortReclaim;
  /** This Mac's network interfaces. Injected so a test can give it a Tailscale address. Default: `os.networkInterfaces`. */
  interfaces?(): Interfaces;
}

interface LiveDevice {
  sessions: Set<RemoteSession>;
  msgIds: MsgIdCache;
  grace?: ReturnType<typeof setTimeout>;
}

/** A socket that finished the pairing handshake and is waiting for the owner to type six digits. */
interface PendingPair {
  attemptId: string;
  conn: RemoteConnection;
  channel: RecordChannel;
  session: HostSession<HostFrame, ClientFrame>;
  info: RemoteDeviceInfo;
  staticKey: Uint8Array;
}

export class RemoteService {
  private readonly o: RemoteServiceOptions;
  private readonly now: () => number;
  private readonly random: RandomBytes;
  private readonly log: RemoteLogger;
  private readonly advertiser: Advertiser;
  private readonly dir: string;
  private readonly registry: DeviceRegistry;
  private readonly pairing: PairingManager;
  private readonly live = new Map<string, LiveDevice>();

  private identity: RemoteIdentity | undefined;
  private server: RemoteServer | undefined;
  private pendingPair: PendingPair | undefined;
  private lastError: string | undefined;
  private phase: RemoteState['phase'] = 'off';
  private starting: Promise<void> | undefined;
  private disposed = false;

  constructor(o: RemoteServiceOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.random = o.randomBytes ?? ((n: number) => new Uint8Array(nodeRandomBytes(n)));
    this.log = o.log ?? consoleRemoteLogger;
    this.advertiser = o.advertiser ?? noAdvertiser;
    this.dir = path.join(o.userData, 'remote');
    this.registry = new DeviceRegistry({ dir: this.dir, crypto: o.crypto, now: this.now });
    this.pairing = new PairingManager({ randomBytes: this.random, now: this.now, newId: () => `pair-${randomUUID()}` });
  }

  // -------------------------------------------------------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------------------------------------------------------

  /** Loads the registry and binds the listener when the master switch is on. Safe to call once, from `Services.start()`. */
  async start(): Promise<void> {
    if (this.disposed) return;
    // Before anything else, and whatever the master switch says: a crash of the last run can have left its `dns-sd` announcing a port
    // that nothing listens on any more, and a launch with remote control off — or one whose bind fails — would otherwise leave it there
    // until the owner switched remote control on or quit (§5.1). The bind's own announcement waits for this.
    this.advertiser.sweep();
    await this.registry.load();
    await this.registry.expireCapabilities(this.now()).catch(() => []);
    const stale = await this.registry.pruneStale(this.now()).catch(() => []);
    if (stale.length > 0) {
      this.o.notice('info', `${stale.length === 1 ? 'A device' : `${stale.length} devices`} had not connected for 30 days, so remote access was revoked.`);
      // One entry each, and they say why: this is the one revocation the owner did not ask for, so the feed is where they find out
      // that a phone stopped working rather than guessing at it (§4.3).
      for (const record of stale) {
        this.o.activity?.add({ kind: 'device_revoked', text: `Revoked remote access for ${deviceLabel(record.name)} after 30 days without a connection` });
      }
    }
    if (this.o.settings().remoteEnabled === true) await this.bind();
    else this.emitState();
  }

  /** The master switch. Off unbinds the socket entirely, so the feature stops existing on the network (§4.3). */
  async setEnabled(on: boolean): Promise<RemoteState> {
    await this.o.updateSettings({ remoteEnabled: on });
    if (on) {
      await this.bind();
    } else {
      // Off means the socket stops existing on the network, not that it refuses (§4.3) — but a phone that was connected is told
      // why first, so it says "remote access is off on your Mac" rather than showing a dropped connection.
      for (const session of this.allSessions()) session.bye('policy', 'Remote access was switched off on your Mac.');
      await this.unbind();
    }
    return this.state();
  }

  /**
   * Whether a phone may reach this Mac over Tailscale (§5.6). The accept reads the setting each time, so on takes effect at once. Either
   * way the pairing on screen ends, as its QR names an address that just changed. Off also drops every phone, which is how one connected
   * over Tailscale goes; those on the LAN reconnect by themselves.
   */
  async setTailscale(on: boolean): Promise<RemoteState> {
    await this.o.updateSettings({ remoteTailscale: on });
    this.pairing.cancel();
    if (!on && this.server) {
      for (const session of this.allSessions()) session.bye('policy', 'Tailscale access was switched off on your Mac.');
      await this.unbind();
      await this.bind();
    }
    this.emitState();
    return this.state();
  }

  private interfaces(): Interfaces {
    return (this.o.interfaces ?? networkInterfaces)();
  }

  private addressPolicy(): AddressPolicy {
    return { tailscale: this.o.settings().remoteTailscale === true };
  }

  /** `powerMonitor 'suspend'`: every phone is told why, so it can say "Your Mac is asleep" rather than spin (§9). */
  async suspend(): Promise<void> {
    if (!this.server) return;
    for (const session of this.allSessions()) session.bye('sleep', 'Your Mac went to sleep.');
    await this.unbind();
  }

  async resume(): Promise<void> {
    if (this.o.settings().remoteEnabled === true) await this.bind();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.pairing.cancel();
    for (const session of this.allSessions()) session.bye('quit', 'MuxCode is quitting.');
    await this.unbind();
    // `unbind` has already withdrawn the announcement; this is the advertiser's own end, after which it cannot be started again.
    this.advertiser.dispose();
    for (const [id, device] of this.live) {
      if (device.grace) clearTimeout(device.grace);
      await this.o.releaseOwner(remoteOwner(id)).catch(() => undefined);
    }
    this.live.clear();
  }

  private async bind(): Promise<void> {
    if (this.disposed) return;
    if (this.starting) return this.starting;
    if (this.server) return;
    this.starting = (async () => {
      this.phase = 'starting';
      this.lastError = undefined;
      this.emitState();
      try {
        await ensureSecretDir(this.dir);
        // A registry that `start()` could neither read nor replace (the Mac was locked then) was left on disk as it was. Tried again
        // here, every time the owner switches on or the Mac wakes; if it still cannot be, the listener does not come up on an empty
        // list that every phone would be turned away by and the first pairing could not save (devices.ts).
        if (this.registry.held) await this.registry.load();
        if (this.registry.held) throw new SecretsUnavailableError();
        let identity = this.identity;
        if (!identity) {
          identity = this.identity = await RemoteIdentity.load({ dir: this.dir, crypto: this.o.crypto, randomBytes: this.random, now: this.now });
          this.warnOrphaned(identity);
        }
        const server = new RemoteServer({
          port: this.o.settings().remotePort ?? REMOTE_DEFAULT_PORT,
          randomBytes: this.random,
          now: this.now,
          log: this.log,
          allowAddress: (remote, local) => acceptsPeer(remote, local, { tailscale: this.addressPolicy().tailscale === true, interfaces: () => this.interfaces() }),
          ...(this.o.portReclaim ? { reclaim: this.o.portReclaim } : {}),
          onHandshake: (conn, offer) => void this.handshake(conn, offer),
        });
        const bound = await server.start();
        if (this.disposed || this.o.settings().remoteEnabled !== true) {
          // Switched off, or disposed, while the listener was waiting for its port (`server.ts` holds out for it for a couple of
          // seconds), and `unbind` could not stop a server it did not yet hold. Binding now would leave a port open that the owner
          // has just closed.
          await server.stop();
          this.phase = 'off';
        } else {
          this.server = server;
          this.phase = 'listening';
          // Only now: the announcement says "this port answers", so it is made after the bind and taken down before the unbind (§5.1).
          this.advertiser.advertise({ port: bound.port, id: macDiscoveryId(identity.publicKey) });
          if (bound.ephemeral) {
            this.o.notice('info', `Port ${this.o.settings().remotePort ?? REMOTE_DEFAULT_PORT} was taken, so remote control is on port ${bound.port}.`);
          }
        }
      } catch (e) {
        this.phase = 'error';
        // A key that could not be unlocked says so, and says that nothing was lost: the generic line would leave the owner to guess
        // that they should pair again, which is the one thing that would then be wrong to do (secretFile.ts).
        this.lastError = e instanceof SecretsUnavailableError ? e.message : 'The remote listener could not start.';
        this.log({ at: this.now(), event: 'listen-failed', error: errorClass(e) });
      }
      this.emitState();
    })();
    try {
      await this.starting;
    } finally {
      this.starting = undefined;
    }
  }

  /** Unbinds the socket. Callers have already sent whatever `bye` the reason deserved; this only takes the listener down. */
  private async unbind(): Promise<void> {
    this.pairing.cancel();
    this.closePending(REMOTE_CLOSE.GOING_AWAY);
    const server = this.server;
    this.server = undefined;
    this.phase = 'off';
    // The announcement goes first, so that no phone is sent to a port that is closing (§5.1).
    this.advertiser.withdraw();
    if (server) await server.stop(REMOTE_CLOSE.GOING_AWAY);
    this.emitState();
  }

  /**
   * Says so on screen when a new identity has just orphaned the paired devices, rather than leaving the owner to watch an
   * authentication failure they cannot interpret (§9). That is a new key AND either devices still in the registry (the encrypted
   * blob was lost, so every pin is stale) or an unreadable identity that was set aside (the registry may be empty only because it
   * was unreadable too). A registry that alone could not be read has the same effect on the phones, and its own words.
   */
  private warnOrphaned(identity: RemoteIdentity): void {
    if (identity.created && (identity.replacedUnreadable || this.registry.list().length > 0)) {
      this.o.notice('warn', 'This Mac has a new remote identity, so every paired device has to be paired again.');
    } else if (this.registry.replacedUnreadable) {
      this.o.notice('warn', 'The list of paired devices on this Mac could not be read, so every paired device has to be paired again.');
    }
  }

  // -------------------------------------------------------------------------------------------------------------------------
  // State, and the `remote` IPC group
  // -------------------------------------------------------------------------------------------------------------------------

  state(): RemoteState {
    const bound = this.server?.listening;
    const connected = new Set([...this.live].filter(([, d]) => d.sessions.size > 0).map(([id]) => id));
    const state: RemoteState = {
      enabled: this.o.settings().remoteEnabled === true,
      host: bound ? preferredAddress(this.addressPolicy(), this.interfaces()) : '',
      port: bound?.port ?? (this.o.settings().remotePort ?? REMOTE_DEFAULT_PORT),
      addresses: bound ? localAddresses(this.addressPolicy(), this.interfaces()).map((a) => (a.family === 'ipv6' ? `[${a.address}]` : a.address)) : [],
      tailscale: this.o.settings().remoteTailscale === true,
      phase: this.phase,
      devices: this.registry.views(connected),
    };
    if (this.lastError !== undefined) state.lastError = this.lastError;
    const tailnet = state.tailscale && bound ? tailnetAddresses(this.interfaces()).find((a) => a.includes('.')) : undefined;
    if (tailnet) state.tailnetAddress = tailnet;
    const attempt = this.pairing.current();
    if (attempt) {
      state.pairing = {
        attemptId: attempt.attemptId,
        expiresAt: attempt.expiresAt,
        ...(attempt.claim ? { claim: { device: attempt.claim.device, from: attempt.claim.from } } : {}),
      };
    }
    return state;
  }

  devices(): RemoteDeviceView[] {
    return this.state().devices;
  }

  /**
   * Opens the 90-second window and returns the invite the renderer draws as a QR. The psk is fresh, lives in memory only and is
   * destroyed when the attempt completes or expires; the invite carries the Mac's *public* static key and nothing else secret.
   */
  beginPairing(): RemotePairingInvite {
    const bound = this.server?.listening;
    const identity = this.identity;
    if (!bound || !identity) throw new Error('Turn remote access on before pairing a device.');
    const host = preferredAddress(this.addressPolicy(), this.interfaces());
    if (host === '') throw new Error('This Mac is not on a network a phone could reach it on.');

    this.closePending(REMOTE_CLOSE.HANDSHAKE);
    const attempt = this.pairing.begin();
    const psk = attempt.pskFor(this.now());
    if (!psk) throw new Error('The pairing code could not be created.');
    const url = encodePairingInvite({ version: PROTOCOL_VERSION, host, port: bound.port, staticKey: identity.publicKey, psk });
    this.emitState();
    return { attemptId: attempt.attemptId, url, expiresAt: attempt.expiresAt };
  }

  /**
   * The six digits the owner **typed**. A mismatch burns the attempt, which is exactly §4.2's ending: the attacker who photographed
   * the QR and won the race is shown different digits from the ones on the owner's phone, and the owner has learned that someone on
   * their network is watching.
   */
  async confirmPairing(attemptId: string, sas: string): Promise<RemoteState> {
    const result = this.pairing.confirm(attemptId, String(sas ?? ''));
    const pending = this.pendingPair;
    if (!result.ok) {
      this.closePending(REMOTE_CLOSE.HANDSHAKE);
      this.emitState();
      throw new Error(pairingMessage(result.reason));
    }
    if (!pending || pending.attemptId !== attemptId) {
      this.emitState();
      throw new Error('That pairing attempt is no longer open.');
    }
    this.pendingPair = undefined;

    const record = await this.registry.add({
      id: `dev-${randomUUID()}`, staticKey: result.claim.staticKey, name: result.claim.device.name,
      platform: result.claim.device.platform, app: result.claim.device.app,
    });
    this.log({ at: this.now(), event: 'paired', device: deviceRef(record.id), role: 'pair' });
    this.o.notice('info', `${record.name || 'A device'} can now control MuxCode from your network.`);
    this.o.activity?.add({ kind: 'device_paired', text: `Paired ${deviceLabel(record.name)} for remote control` });
    this.attach(pending.conn, pending.channel, pending.session, record, result.claim.device);
    this.emitState();
    return this.state();
  }

  /**
   * Arms or disarms a capability at the Mac. Arming restarts the shared 8-hour countdown (§3.4): gate 1 of the two, and the only one
   * that is a security boundary — the phone's biometric prompt is convenience and a speed bump, and the UI must not imply otherwise.
   */
  async setCapabilities(deviceId: string, caps: Partial<RemoteCaps>): Promise<RemoteDeviceView> {
    const before = this.registry.get(deviceId);
    const record = await this.registry.setCapabilities(deviceId, caps);
    // Only the bits that went **on**, one entry each, because each one is a separate grant and reads as a sentence on its own.
    // Turning one off is not logged: a de-escalation the owner made at this keyboard is not something they need reminding of.
    for (const cap of REMOTE_CAPS) {
      if (!record.caps[cap] || before?.caps[cap] === true) continue;
      this.o.activity?.add({
        kind: 'device_allowed',
        text: `Allowed “${CAP_LABELS[cap]}” on ${deviceLabel(record.name)} for ${CAP_TTL_HOURS} hours`,
      });
    }
    this.emitState();
    const view = this.state().devices.find((d) => d.id === record.id);
    if (!view) throw new Error('That device is not paired with this Mac.');
    return view;
  }

  /** Revoke: the key stops authenticating, the live socket is closed, and the owner scope is released at once, not after the grace. */
  async revokeDevice(deviceId: string): Promise<void> {
    const record = await this.registry.revoke(deviceId);
    const device = this.live.get(deviceId);
    if (device) {
      for (const session of device.sessions) session.bye('revoked', 'This Mac removed this device.');
      if (device.grace) clearTimeout(device.grace);
      this.live.delete(deviceId);
    }
    await this.o.releaseOwner(remoteOwner(deviceId)).catch(() => undefined);
    if (record) {
      this.log({ at: this.now(), event: 'revoked', device: deviceRef(deviceId) });
      this.o.notice('info', `${record.name || 'That device'} can no longer control MuxCode.`);
      this.o.activity?.add({ kind: 'device_revoked', text: `Revoked remote access for ${deviceLabel(record.name)}` });
    }
    this.emitState();
  }

  // -------------------------------------------------------------------------------------------------------------------------
  // The handshakes
  // -------------------------------------------------------------------------------------------------------------------------

  private async handshake(conn: RemoteConnection, offer: HandshakeOffer): Promise<void> {
    // `conn.session` is the state machine the phone and the probe drive too, already past its prelude: the listener drew the
    // connection id, wrote it, and kept it — so the id in the prologue is byte for byte the one that crossed the wire.
    try {
      if (offer.mode === 'pair') await this.pair(conn, offer, conn.session);
      else await this.reconnect(conn, offer, conn.session);
    } catch (e) {
      // Nothing about the failure crosses the wire, and only its class is logged: an unknown key, a revoked key, a wrong psk and a
      // spliced connId must be indistinguishable to whoever sent them (§1.1).
      const code = closeCodeForHandshakeFailure(e);
      this.log({ at: this.now(), event: 'handshake-failed', role: offer.mode, code, error: errorClass(e) });
      conn.close(code);
    }
  }

  /** `Noise_XXpsk0_25519_ChaChaPoly_SHA256`: the psk from the QR is mixed at message 0, so neither side talks to anyone who did not scan. */
  private async pair(conn: RemoteConnection, offer: HandshakeOffer, session: HostSession<HostFrame, ClientFrame>): Promise<void> {
    const psk = this.pairing.pskFor();
    const identity = this.identity;
    // No window open: closed 4401, which is also why the pairing path does not exist for a stranger unless the owner is standing at
    // the Mac with the dialog open (§4.1).
    if (!psk || !identity) {
      conn.close(REMOTE_CLOSE.HANDSHAKE);
      return;
    }
    const hs = createPairingHandshake({
      role: 'responder', randomBytes: this.random, prologue: buildPrologue(conn.connectionId), staticKeyPair: identity.keyPair, psk,
    });
    const first = hs.readMessage(offer.message);
    const info = deviceInfo(first);
    if (!info) {
      conn.close(REMOTE_CLOSE.HANDSHAKE);
      return;
    }
    conn.send(hs.writeMessage(utf8Encode(JSON.stringify({ v: PROTOCOL_VERSION, appVersion: this.o.appVersion }))));
    hs.readMessage(await conn.readNext());

    const transport = hs.split();
    const staticKey = transport.remoteStatic;
    if (!staticKey || staticKey.length !== DH_BYTES) {
      conn.close(REMOTE_CLOSE.HANDSHAKE);
      return;
    }
    const claim: PairingClaim = { device: info, from: conn.address, staticKey, sas: deriveSas(transport.handshakeHash) };
    const taken = this.pairing.take(claim);
    if (!taken.ok) {
      conn.close(REMOTE_CLOSE.HANDSHAKE);
      return;
    }
    // The socket is parked until the owner types six digits. Nothing is enrolled, nothing is streamed, and no handler can be reached
    // from it: `RemoteSession` is only built after `confirmPairing`.
    const attempt = this.pairing.current();
    this.pendingPair = {
      attemptId: attempt?.attemptId ?? '', conn, channel: RecordChannel.fromHandshake(transport), session, info, staticKey,
    };
    conn.onClose(() => {
      if (this.pendingPair?.conn === conn) this.pendingPair = undefined;
      this.emitState();
    });
    // The socket is parked, so nothing is ticking its deadlines: the pairing window is its timeout. An attempt the owner never
    // confirms takes the socket with it rather than leaving it holding a slot (§4.1).
    if (attempt) {
      const timer = setTimeout(() => {
        if (this.pendingPair?.conn === conn) this.closePending(REMOTE_CLOSE.HANDSHAKE);
      }, Math.max(0, attempt.expiresAt - this.now()) + 1_000);
      timer.unref?.();
    }
    this.log({ at: this.now(), event: 'handshake', role: 'pair' });
    this.emitState();
  }

  /**
   * `Noise_IK_25519_ChaChaPoly_SHA256`, every time after pairing: one round trip, mutually authenticated, forward secret. The
   * phone's static travels encrypted inside message 1, so there is no device lookup before authentication and an observer cannot
   * tell which device is calling.
   */
  private async reconnect(conn: RemoteConnection, offer: HandshakeOffer, session: HostSession<HostFrame, ClientFrame>): Promise<void> {
    const identity = this.identity;
    if (!identity) {
      conn.close(REMOTE_CLOSE.UNAUTHORISED);
      return;
    }
    let record: RemoteDeviceRecord | undefined;
    const hs = createReconnectHandshake({
      role: 'responder', randomBytes: this.random, prologue: buildPrologue(conn.connectionId), staticKeyPair: identity.keyPair,
      // Called the moment the static key is decrypted and before the payload is opened: an unknown key and a revoked key both
      // return false here, the handshake dies at the same byte, and neither learns which it was.
      onRemoteStatic: (rs) => {
        record = this.registry.findByStaticKey(rs);
        return record !== undefined;
      },
    });
    hs.readMessage(offer.message);
    if (!record) {
      conn.close(REMOTE_CLOSE.UNAUTHORISED);
      return;
    }
    conn.send(hs.writeMessage(utf8Encode(JSON.stringify({ v: PROTOCOL_VERSION, appVersion: this.o.appVersion }))));

    const device = this.ensureLive(record.id);
    if (device.sessions.size >= MAX_SOCKETS_PER_DEVICE) {
      conn.close(REMOTE_CLOSE.RATE_LIMITED);
      return;
    }
    await this.registry.touch(record.id).catch(() => undefined);
    this.log({ at: this.now(), event: 'handshake', role: 'reconnect', device: deviceRef(record.id) });
    this.attach(conn, RecordChannel.fromHandshake(hs.split()), session, record);
  }

  /**
   * Builds the session, its dispatch and its blob store, and cancels the owner grace the previous socket started.
   *
   * **The socket may already be dead when this runs**, and that is the ordinary case rather than a corner: both call sites await an
   * encrypted registry write first, which is milliseconds of file I/O, and the phone's Wi-Fi drops exactly as often there as
   * anywhere else. `RemoteSession` registers its close handler in its constructor, and `SocketChannel.onClose` calls a handler
   * straight away when the socket has already gone — so `onClosed` can fire *inside* `new RemoteSession(...)`, before the constructor
   * has returned anything to assign. Nothing below may therefore read the session variable, and the close that arrived early is
   * replayed after the session exists, so a socket that dies in this window detaches cleanly and still arms the owner grace.
   */
  private attach(
    conn: RemoteConnection,
    channel: RecordChannel,
    session: HostSession<HostFrame, ClientFrame>,
    record: RemoteDeviceRecord,
    info?: RemoteDeviceInfo,
  ): void {
    const deviceId = record.id;
    const live = this.ensureLive(deviceId);
    if (live.grace) {
      clearTimeout(live.grace);
      live.grace = undefined;
    }
    const dispatch = createRemoteDispatch({
      handlers: (owner) => this.o.handlers(owner),
      // Read per call, never captured: a capability expires mid-connection and a revocation must land on the next call, not the next
      // connection (remote/dispatch.ts says the same thing from the other side).
      device: () => {
        const current = this.registry.get(deviceId);
        return current ?? { id: deviceId, caps: record.caps, revokedAt: this.now() };
      },
      scope: () => this.o.scopeFor(remoteOwner(deviceId)),
      allowBypassPermissions: () => this.o.settings().allowBypassPermissions === true,
      now: this.now,
    });
    // `attached` is what `onClosed` reads instead of the binding being declared below, which is still in its temporal dead zone
    // while the constructor runs; `closedEarly` is the code a close that beat the assignment carried, replayed once there is a
    // session to detach.
    let attached: RemoteSession | undefined;
    let closedEarly: number | undefined;
    const remoteSession = new RemoteSession({
      conn,
      channel,
      session,
      appVersion: this.o.appVersion,
      device: () => {
        const current = this.registry.get(deviceId);
        return { id: deviceId, caps: current?.caps ?? record.caps, ...(current?.capsUntil !== undefined ? { capsUntil: current.capsUntil } : {}) };
      },
      dispatch,
      onEvent: (cb) => this.o.onEvent(cb),
      blobs: new RemoteBlobs({ toolImageFile: (url) => this.o.toolImageFile(url), now: this.now }),
      msgIds: live.msgIds,
      onHello: (hello) => void this.registry.touch(deviceId, { app: hello.app }).catch(() => undefined),
      onClosed: (code) => {
        if (attached) this.detach(deviceId, attached, code);
        else closedEarly = code;
      },
      log: this.log,
      now: this.now,
    });
    void info;   // the name and platform the owner confirmed at pairing are already in the registry record
    attached = remoteSession;
    live.sessions.add(remoteSession);
    this.log({ at: this.now(), event: 'session', device: deviceRef(deviceId) });
    // A session that was over before it began is still logged as one, then closed through the ordinary path: the owner scope is what
    // matters here, and it must be released on the same 90-second grace as any other dropped socket rather than held forever.
    if (closedEarly !== undefined) {
      this.detach(deviceId, remoteSession, closedEarly);
      return;
    }
    this.emitState();
  }

  /**
   * The socket went. The owner scope survives for 90 seconds so a lock-screen blip does not kill the phone's pty and git watches;
   * a reconnect inside that window cancels the timer, and `bye`/revocation release immediately instead (§2.5).
   */
  private detach(deviceId: string, session: RemoteSession, code: number): void {
    const live = this.live.get(deviceId);
    if (!live) return;
    live.sessions.delete(session);
    this.log({ at: this.now(), event: 'session-closed', device: deviceRef(deviceId), code });
    if (live.sessions.size > 0) {
      this.emitState();
      return;
    }
    if (live.grace) clearTimeout(live.grace);
    live.grace = setTimeout(() => {
      const still = this.live.get(deviceId);
      if (!still || still.sessions.size > 0) return;
      this.live.delete(deviceId);
      void this.o.releaseOwner(remoteOwner(deviceId)).catch(() => undefined);
    }, OWNER_GRACE_MS);
    live.grace.unref?.();
    this.emitState();
  }

  private ensureLive(deviceId: string): LiveDevice {
    let live = this.live.get(deviceId);
    if (!live) {
      live = { sessions: new Set(), msgIds: new MsgIdCache(this.now) };
      this.live.set(deviceId, live);
    }
    return live;
  }

  private allSessions(): RemoteSession[] {
    return [...this.live.values()].flatMap((d) => [...d.sessions]);
  }

  /** Drops a parked pairing socket. Nothing is said on it: it never got a session, and a refusal explains nothing to a stranger. */
  private closePending(code: number): void {
    const pending = this.pendingPair;
    this.pendingPair = undefined;
    pending?.conn.close(code);
  }

  private emitState(): void {
    if (this.disposed) return;
    this.o.emit({ type: 'remote.state', state: this.state() });
  }
}

/** The payload of pairing message 1: what the phone calls itself. Untrusted, so every field is bounded and the platform must be known. */
function deviceInfo(payload: Uint8Array): RemoteDeviceInfo | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(utf8Decode(payload));
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const platform = o.platform === 'ios' || o.platform === 'android' ? o.platform : undefined;
  if (!platform) return undefined;
  // The device id is the Mac's to assign: the registry is keyed by the pinned static key, and a name a stranger chose must not
  // become a primary key on this side.
  return {
    id: '',
    name: typeof o.name === 'string' ? o.name.slice(0, 64).replace(/[\x00-\x1f]/g, ' ').trim() : '',
    platform,
    app: typeof o.app === 'string' ? o.app.slice(0, 32) : '',
  };
}

/** "8 hours" in the activity feed, from the constant the Mac actually arms against, so the sentence cannot drift from the rule. */
const CAP_TTL_HOURS = Math.round(CAP_TTL_MS / 3_600_000);

/**
 * What to call a device mid-sentence. The name came from the phone, so it may be empty (`deviceInfo` keeps it bounded and never
 * lets it be a key); "a device" is what the notices already say in that case.
 */
function deviceLabel(name: string): string {
  return name.trim() === '' ? 'a device' : name.trim();
}

function pairingMessage(reason: string): string {
  switch (reason) {
    case 'mismatch':
      return 'Those six digits did not match the ones on the device. Start again, and check nobody else is trying to pair.';
    case 'expired':
      return 'That pairing code expired. Start again.';
    case 'no-claim':
      return 'No device has scanned the code yet.';
    default:
      return 'That pairing attempt is no longer open.';
  }
}
