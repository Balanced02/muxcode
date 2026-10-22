// The device registry (docs/REMOTE.md §3.4, §4.3, §4.4).
//
// One record per paired device: the static public key the Mac pinned at pairing, what the device is called, the four capabilities
// with the single expiry they share, and the revocation tombstone. Persisted encrypted through `secretFile.ts` and **never in
// plaintext on disk**, because the pinned key is what authenticates the phone and the capability bits are what a stolen phone would
// like to set.
//
// Two rules are load-bearing rather than tidy:
//   - **An unknown key and a revoked key must fail identically.** `findByStaticKey` therefore returns nothing for both, so a port
//     scanner cannot learn whether this Mac has ever heard of a device (§1.1).
//   - **A capability always carries an expiry.** Arming sets `capsUntil = now + CAP_TTL_MS`; `capActive` in the policy fails closed
//     on a record with a bit set and no expiry, so a hand-built record is not the one that opens a remote shell (§3.4).

import path from 'node:path';
import type { RemoteCap, RemoteCaps, RemoteDeviceView } from '@shared/models';
import { CAP_TTL_MS, REMOTE_CAPS, noCaps, normaliseCaps } from '@protocol/policy';
import { DEVICE_IDLE_REVOKE_MS, MAX_PAIRED_DEVICES } from '@protocol/session';
import { DH_BYTES } from '@protocol/noise/handshake';
import { equalBytes, fromBase64Url, toBase64Url } from '@protocol/noise/bytes';
import { SecretsUnavailableError, readSecret, sealSecret, setAsideUnreadable, writeSecretFile, type SecretCrypto } from './secretFile';

export const DEVICES_FILE = 'devices.enc';

// The two limits are `@protocol/session`'s, because the phone shows both: "you can pair 8 devices" and "revoked after 30 days
// without a handshake" are sentences in its UI as well as rules here.
export { DEVICE_IDLE_REVOKE_MS, MAX_PAIRED_DEVICES };

/** What the registry holds. The static key is the pin; there is no token and no secret shared with the device. */
export interface RemoteDeviceRecord {
  id: string;
  /** base64url of the device's 32-byte X25519 static public key. */
  staticKey: string;
  name: string;
  platform: 'ios' | 'android';
  /** The phone build it last connected with. */
  app?: string;
  pairedAt: number;
  lastSeenAt?: number;
  caps: RemoteCaps;
  /** Epoch ms at which every armed capability expires. Absent means nothing is armed. */
  capsUntil?: number;
  notify: boolean;
  revokedAt?: number;
}

export interface NewRemoteDevice {
  id: string;
  staticKey: Uint8Array;
  name: string;
  platform: 'ios' | 'android';
  app?: string;
}

export interface DeviceRegistryOptions {
  /** `<userData>/remote`. */
  dir: string;
  crypto: SecretCrypto;
  now?: () => number;
}

interface DevicesFile {
  version: 1;
  devices: RemoteDeviceRecord[];
}

export class DeviceRegistryError extends Error {}

/**
 * The paired devices, in memory with an encrypted blob behind them. Every mutator writes the blob before it resolves: the registry is
 * small (eight records), and a revoke that is only in memory when the app is killed is a revoke that did not happen.
 */
export class DeviceRegistry {
  private records: RemoteDeviceRecord[] = [];
  private unreadable = false;
  private kept = false;
  private readonly file: string;
  private readonly crypto: SecretCrypto;
  private readonly now: () => number;

  constructor(o: DeviceRegistryOptions) {
    this.file = path.join(o.dir, DEVICES_FILE);
    this.crypto = o.crypto;
    this.now = o.now ?? Date.now;
  }

  /**
   * Reads the blob. One that is absent is "no devices". One that is there and unreadable — it will not decrypt, or it is not a
   * registry — is "no devices" as well, so remote access keeps working and every phone re-pairs, but it is first renamed to
   * `devices.enc.unreadable-<epochMs>` and `replacedUnreadable` says so: the next save would otherwise replace it, and the owner would
   * never learn that eight paired phones had just stopped working (the same rule as the identity's, identity.ts).
   *
   * **Only once a registry can be encrypted to take its place.** A locked keychain makes a good blob fail to decrypt, and fails the
   * same encryption (secretFile.ts), so the blob is then `held`: left where it is, nothing loaded, and every save refused until a later
   * `load` — `RemoteService` runs one whenever it binds — finds the Mac unlocked and either reads it or replaces it properly. Never
   * throws: this runs at every launch, remote access on or off.
   */
  async load(): Promise<void> {
    const read = await readSecret(this.file, this.crypto);
    const records = read.state === 'ok' ? parseFile(read.plain) : undefined;
    this.kept = false;
    if (records) {
      this.records = records;
      return;
    }
    this.records = [];
    if (read.state === 'missing') return;
    try {
      // The proof that the blob has something to be replaced BY. An empty registry is what the next save would write.
      sealSecret(JSON.stringify(emptyFile()), this.crypto);
    } catch {
      this.kept = true;
      return;
    }
    await setAsideUnreadable(this.file, this.now());
    this.unreadable = true;
  }

  /** True when `load` found a registry it could not read and set it aside, so the devices it held have to be paired again. */
  get replacedUnreadable(): boolean {
    return this.unreadable;
  }

  /**
   * True when `load` found a blob it could not read and could not replace either (the Mac is locked), so it left it alone. The
   * registry is empty and read-only until a `load` that gets further; the listener must not come up on it, because every phone
   * would be turned away and the first pairing could not be saved.
   */
  get held(): boolean {
    return this.kept;
  }

  list(): RemoteDeviceRecord[] {
    return this.records.map(copy);
  }

  /** The views the renderer and the `remote` IPC group show. `connected` is the session's own business, so it is passed in. */
  views(connected: ReadonlySet<string> = new Set()): RemoteDeviceView[] {
    return this.records
      .filter((d) => d.revokedAt === undefined)
      .map((d) => {
        const view: RemoteDeviceView = {
          id: d.id, name: d.name, platform: d.platform, pairedAt: d.pairedAt,
          connected: connected.has(d.id), caps: { ...d.caps }, notify: d.notify,
        };
        if (d.app !== undefined) view.app = d.app;
        if (d.lastSeenAt !== undefined) view.lastSeenAt = d.lastSeenAt;
        if (d.capsUntil !== undefined) view.capsUntil = d.capsUntil;
        return view;
      });
  }

  get(id: string): RemoteDeviceRecord | undefined {
    const d = this.records.find((r) => r.id === id);
    return d ? copy(d) : undefined;
  }

  /**
   * The device that holds this static key, or undefined. **A revoked device is undefined too**: the Noise `onRemoteStatic` callback
   * returns false for both, the handshake dies at the same point with the same bytes on the wire, and the socket closes 4403.
   */
  findByStaticKey(staticKey: Uint8Array): RemoteDeviceRecord | undefined {
    if (staticKey.length !== DH_BYTES) return undefined;
    for (const d of this.records) {
      if (d.revokedAt !== undefined) continue;
      const stored = fromBase64Url(d.staticKey);
      if (stored && equalBytes(stored, staticKey)) return copy(d);
    }
    return undefined;
  }

  /** True when this key already belongs to a device that is not revoked — a phone re-pairing after it lost its own store. */
  hasStaticKey(staticKey: Uint8Array): boolean {
    return this.findByStaticKey(staticKey) !== undefined;
  }

  /**
   * Enrols a device with **no capabilities**: read and prompt, which is what pairing grants and nothing more (§4.1). Re-pairing a key
   * that is already enrolled replaces the record rather than adding a second one, and still drops every capability.
   */
  async add(device: NewRemoteDevice): Promise<RemoteDeviceRecord> {
    // Before the memory changes, not only before the write: the one mutator that can add to a registry that is `held`.
    this.assertWritable();
    if (device.staticKey.length !== DH_BYTES) throw new DeviceRegistryError('That device sent a key of the wrong size.');
    const staticKey = toBase64Url(device.staticKey);
    const existing = this.records.findIndex((d) => d.staticKey === staticKey || d.id === device.id);
    const live = this.records.filter((d) => d.revokedAt === undefined).length;
    if (existing < 0 && live >= MAX_PAIRED_DEVICES) {
      throw new DeviceRegistryError(`You can pair ${MAX_PAIRED_DEVICES} devices. Revoke one on your Mac first.`);
    }
    const record: RemoteDeviceRecord = {
      id: device.id, staticKey, name: device.name, platform: device.platform,
      pairedAt: this.now(), lastSeenAt: this.now(), caps: noCaps(), notify: true,
    };
    if (device.app !== undefined && device.app !== '') record.app = device.app;
    if (existing >= 0) this.records[existing] = record;
    else this.records.push(record);
    await this.save();
    return copy(record);
  }

  /**
   * Arms or disarms capabilities. Any bit going **on** restarts the shared 8-hour countdown, because the countdown is what makes a
   * forgotten `shell` bit harmless overnight; turning the last bit off clears it.
   */
  async setCapabilities(id: string, patch: Partial<RemoteCaps>): Promise<RemoteDeviceRecord> {
    const d = this.mutable(id);
    const next: Record<RemoteCap, boolean> = { ...d.caps };
    let armed = false;
    for (const cap of REMOTE_CAPS) {
      const value = patch[cap];
      if (value === undefined) continue;
      if (value === true && next[cap] !== true) armed = true;
      next[cap] = value === true;
    }
    d.caps = next;
    const anyOn = REMOTE_CAPS.some((cap) => next[cap]);
    if (!anyOn) delete d.capsUntil;
    else if (armed || d.capsUntil === undefined) d.capsUntil = this.now() + CAP_TTL_MS;
    await this.save();
    return copy(d);
  }

  /** Revoke: the key stops authenticating. The record is kept as a tombstone so the same key cannot be silently re-added by a race. */
  async revoke(id: string): Promise<RemoteDeviceRecord | undefined> {
    const d = this.records.find((r) => r.id === id);
    if (!d || d.revokedAt !== undefined) return undefined;
    d.revokedAt = this.now();
    d.caps = noCaps();
    delete d.capsUntil;
    await this.save();
    return copy(d);
  }

  async revokeAll(): Promise<RemoteDeviceRecord[]> {
    const out: RemoteDeviceRecord[] = [];
    for (const d of this.records) {
      if (d.revokedAt !== undefined) continue;
      d.revokedAt = this.now();
      d.caps = noCaps();
      delete d.capsUntil;
      out.push(copy(d));
    }
    if (out.length > 0) await this.save();
    return out;
  }

  /** Records a completed handshake. Also the clock `pruneStale` measures from. */
  async touch(id: string, o: { app?: string } = {}): Promise<void> {
    const d = this.records.find((r) => r.id === id);
    if (!d || d.revokedAt !== undefined) return;
    d.lastSeenAt = this.now();
    if (o.app !== undefined && o.app !== '' && o.app !== d.app) d.app = o.app;
    await this.save();
  }

  /**
   * Automatic revocation after DEVICE_IDLE_REVOKE_MS with no handshake (§4.3). Run at startup and whenever the listener binds: a device
   * that stopped being used stops being a way in, without the owner having to remember it.
   */
  async pruneStale(now: number = this.now()): Promise<RemoteDeviceRecord[]> {
    const out: RemoteDeviceRecord[] = [];
    for (const d of this.records) {
      if (d.revokedAt !== undefined) continue;
      if (now - (d.lastSeenAt ?? d.pairedAt) < DEVICE_IDLE_REVOKE_MS) continue;
      d.revokedAt = now;
      d.caps = noCaps();
      delete d.capsUntil;
      out.push(copy(d));
    }
    if (out.length > 0) await this.save();
    return out;
  }

  /** Drops every capability whose expiry has passed, so the stored record and `capActive` never disagree. */
  async expireCapabilities(now: number = this.now()): Promise<RemoteDeviceRecord[]> {
    const out: RemoteDeviceRecord[] = [];
    for (const d of this.records) {
      if (d.capsUntil === undefined || d.capsUntil > now) continue;
      d.caps = noCaps();
      delete d.capsUntil;
      out.push(copy(d));
    }
    if (out.length > 0) await this.save();
    return out;
  }

  private mutable(id: string): RemoteDeviceRecord {
    const d = this.records.find((r) => r.id === id && r.revokedAt === undefined);
    if (!d) throw new DeviceRegistryError('That device is not paired with this Mac.');
    return d;
  }

  /** Whatever is in memory is not the registry while it is `held`: writing it over a blob that is only unreadable for now would lose every device in it. */
  private assertWritable(): void {
    if (this.kept) throw new SecretsUnavailableError();
  }

  private async save(): Promise<void> {
    this.assertWritable();
    const body: DevicesFile = { version: 1, devices: this.records.map(copy) };
    await writeSecretFile(this.file, JSON.stringify(body), this.crypto);
  }
}

function emptyFile(): DevicesFile {
  return { version: 1, devices: [] };
}

function copy(d: RemoteDeviceRecord): RemoteDeviceRecord {
  const out: RemoteDeviceRecord = {
    id: d.id, staticKey: d.staticKey, name: d.name, platform: d.platform,
    pairedAt: d.pairedAt, caps: { ...d.caps }, notify: d.notify,
  };
  if (d.app !== undefined) out.app = d.app;
  if (d.lastSeenAt !== undefined) out.lastSeenAt = d.lastSeenAt;
  if (d.capsUntil !== undefined) out.capsUntil = d.capsUntil;
  if (d.revokedAt !== undefined) out.revokedAt = d.revokedAt;
  return out;
}

/**
 * A stored blob, leniently: a record this build cannot make sense of is dropped rather than failing the whole registry. Undefined
 * when the blob is not a registry at all (not JSON, or no `devices` list), which `load` treats as unreadable.
 */
function parseFile(plain: string): RemoteDeviceRecord[] | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(plain);
  } catch {
    return undefined;
  }
  const list = (raw as { devices?: unknown } | null)?.devices;
  if (!Array.isArray(list)) return undefined;
  const out: RemoteDeviceRecord[] = [];
  for (const entry of list) {
    const d = parseRecord(entry);
    if (d) out.push(d);
  }
  return out;
}

function parseRecord(v: unknown): RemoteDeviceRecord | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const id = typeof r.id === 'string' && r.id !== '' ? r.id : undefined;
  const staticKey = typeof r.staticKey === 'string' ? r.staticKey : undefined;
  const key = staticKey ? fromBase64Url(staticKey) : null;
  const platform = r.platform === 'ios' || r.platform === 'android' ? r.platform : undefined;
  const pairedAt = typeof r.pairedAt === 'number' && Number.isFinite(r.pairedAt) ? r.pairedAt : undefined;
  if (!id || !staticKey || !key || key.length !== DH_BYTES || !platform || pairedAt === undefined) return undefined;
  const out: RemoteDeviceRecord = {
    id, staticKey, name: typeof r.name === 'string' ? r.name : '', platform, pairedAt,
    caps: normaliseCaps(r.caps), notify: r.notify !== false,
  };
  if (typeof r.app === 'string' && r.app !== '') out.app = r.app;
  if (typeof r.lastSeenAt === 'number' && Number.isFinite(r.lastSeenAt)) out.lastSeenAt = r.lastSeenAt;
  if (typeof r.capsUntil === 'number' && Number.isFinite(r.capsUntil)) out.capsUntil = r.capsUntil;
  if (typeof r.revokedAt === 'number' && Number.isFinite(r.revokedAt)) out.revokedAt = r.revokedAt;
  // Fail closed: a stored record with a capability on and no expiry is one nobody armed through the UI.
  if (out.capsUntil === undefined) out.caps = noCaps();
  return out;
}
