// Everything this phone knows about its Mac, and how it is kept (docs/REMOTE.md §4.4).
//
// Pure TypeScript over an injected backend, so the rules that matter — what is in one record, what a wipe removes, what a phone
// with no passcode gets — are unit-testable. `expoVault.ts` is the thin half that actually talks to `expo-secure-store` and
// `expo-local-authentication`.
//
// **One record, not three.** The phone's static private key, the Mac's pinned static public key and the last-known address live in
// a single JSON value under a single key. §4.4 puts it plainly: the address is not a secret, but it is kept beside the key so the
// two cannot be edited apart — a pinned key pointing at an address someone else chose, or an address pointing at a key that was
// never pinned, are both states this app must not be able to reach.
//
// **The marker beside it carries no secret.** "Is a Mac paired?" has to be answerable without a Face ID prompt, or a brand-new
// install would ask for the owner's face before it had anything to unlock. So a second, unprotected entry records that a record
// exists, how it is protected, when the phone last synced, and where the Mac was last seen — no key, no id, no secret of any kind.
// It is a hint: a marker that says paired over a record that will not open is resolved in favour of the record, and the marker is
// rewritten.
//
// `lastSyncedAt` is in the marker rather than in the record for a reason worth stating: on iOS the keychain prompts when an
// existing protected value is **updated**, so a timestamp written after every cold sync would mean a Face ID prompt after every
// cold sync. It is also the one field the UI wants to read before unlocking — "Last synced 14:31" is what a locked phone shows.
//
// `seen` is there for the same reason, and it is an address on purpose. The Mac announces its address to the whole network over
// mDNS (§2.2), so where it was last seen is not a secret worth a prompt, and a Mac that moves every few days would otherwise cost
// a Face ID prompt every few days to remember it. What stays behind the prompt is the secret and the trust: the phone's private
// key and the Mac's pinned public key. The record's own host and port remain the address the phone was **paired** at (and an
// address the owner typed, `useAddress`, is still written there). `seen` is only ever tried first; the handshake against the
// pinned key decides what it reaches (§1.1), so a marker someone edited costs one failed connect and nothing else.

// ---------------------------------------------------------------------------------------------------------------------------------
// What is stored
// ---------------------------------------------------------------------------------------------------------------------------------

/** The protected entry. Bumping `version` is how a shape change becomes "pair again" rather than a crash. */
export interface VaultRecord {
  version: 1;
  /** base64url of this phone's X25519 **private** key. The only real secret in the app. */
  sk: string;
  /** base64url of the Mac's static **public** key, pinned at pairing and checked on every reconnect (§1.1). */
  macStatic: string;
  /** Where that Mac was last reached. Not a secret; kept here so it cannot be edited apart from the key. */
  host: string;
  port: number;
  /** This phone's own label in IK's first payload. The Mac never trusts it (identity.ts). */
  deviceId: string;
  pairedAt: number;
  /**
   * Other addresses this Mac has answered on, newest first. §2.2: a DHCP lease moves, and the phone tries the last-known address,
   * then any other it has seen, before asking for a fresh QR.
   */
  addresses?: string[];
}

/**
 * How the secure store was asked to protect the record.
 *
 *  - `biometric` — `requireAuthentication: true`: the keychain itself asks for Face ID, Touch ID or the passcode before the value
 *    is handed over. This is §3.4's second gate, and reading the key **is** the prompt; there is no separate one to forget.
 *  - `unprotected` — the phone has no passcode and no enrolled biometric, so the keychain cannot build an access control at all.
 *    The record is still `WHEN_UNLOCKED_THIS_DEVICE_ONLY`: not in an iCloud or iTunes backup, and not readable while the device is
 *    locked. Nothing more is available, and the app says so rather than implying a protection it does not have.
 */
export type Protection = 'biometric' | 'unprotected';

/** The unprotected hint beside the record. Carries nothing an attacker could use as a key, and nothing that is trust. */
export interface VaultMarker {
  paired: boolean;
  protection: Protection;
  /** The last completed cold sync. What "Last synced 14:31" is read from when nothing is live (docs/REMOTE.md §2.5). */
  lastSyncedAt?: number;
  /**
   * `host:port` where the Mac last answered a handshake, tried before the paired address on the next connect. Written without a
   * biometric prompt, which is the whole reason it is here and not in the record (see the header). Lenient on the way in: a value
   * that is not an address is dropped rather than failing the marker.
   */
  seen?: string;
}

export const VAULT_KEY = 'muxcode.remote.v1';
export const MARKER_KEY = 'muxcode.remote.paired.v1';

/** Shown in the keychain's own authentication sheet when the record is read. */
export const UNLOCK_PROMPT = 'Unlock the key that identifies this phone to your Mac.';

// ---------------------------------------------------------------------------------------------------------------------------------
// Choosing the protection
// ---------------------------------------------------------------------------------------------------------------------------------

/** What `expo-local-authentication` reports about this device. */
export interface AuthProbe {
  /** A face or fingerprint sensor exists. */
  hasHardware: boolean;
  /** Something is enrolled: a face, a fingerprint, or — on iOS — the device passcode standing in for them. */
  isEnrolled: boolean;
}

export interface ProtectionChoice {
  protection: Protection;
  /**
   * One sentence for Settings. The unprotected case has to be visible: an owner who set no passcode should learn it here rather
   * than assume a Face ID prompt they never see is simply disabled.
   */
  note: string;
}

/**
 * **A phone with no passcode must still work**, and this is the whole of that decision.
 *
 * `requireAuthentication` builds a keychain access control that cannot exist without an enrolment: on a device with no passcode
 * the write fails, and a phone that cannot store its key cannot pair at all. Refusing to pair would be defensible security and
 * indefensible behaviour — the owner would see "pairing failed" with no way to find out why.
 *
 * So: authentication when the device can do it, and plain `WHEN_UNLOCKED_THIS_DEVICE_ONLY` when it cannot, with a line in Settings
 * that says which one this phone got. `WHEN_PASSCODE_SET_THIS_DEVICE_ONLY` is deliberately **not** used for either: it refuses to
 * store on a passcode-less phone, and it silently destroys the record if the owner ever removes their passcode — which would look
 * exactly like a revocation and send them to the Mac for no reason.
 */
export function chooseProtection(probe: AuthProbe): ProtectionChoice {
  if (probe.isEnrolled) {
    return {
      protection: 'biometric',
      note: 'This phone asks for Face ID, Touch ID or your passcode before it can use the key that identifies it to your Mac.',
    };
  }
  return {
    protection: 'unprotected',
    note: probe.hasHardware
      ? 'This phone has no Face ID, Touch ID or passcode set up, so nothing can be asked for before the key is used. It is still stored on this device only and never in a backup. Set a passcode in iOS Settings and MuxCode will ask for it from then on.'
      : 'This device has no lock to ask for, so nothing is asked before the key is used. It is still stored on this device only and never in a backup.',
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------------------------------------------------------------

export function encodeVault(record: VaultRecord): string {
  return JSON.stringify(record);
}

/**
 * Lenient, per CLAUDE.md, but not *credulous*: an unknown field is ignored and a missing required one is fatal, because a record
 * without a key or without a pinned Mac is not half a pairing, it is none.
 */
export function decodeVault(text: string | null | undefined): VaultRecord | undefined {
  if (typeof text !== 'string' || text === '') return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  if (v.version !== 1) return undefined;
  if (!isText(v.sk) || !isText(v.macStatic) || !isText(v.host) || !isText(v.deviceId)) return undefined;
  if (typeof v.port !== 'number' || !Number.isInteger(v.port) || v.port < 1 || v.port > 65535) return undefined;
  const record: VaultRecord = {
    version: 1,
    sk: v.sk,
    macStatic: v.macStatic,
    host: v.host,
    port: v.port,
    deviceId: v.deviceId,
    pairedAt: typeof v.pairedAt === 'number' && Number.isFinite(v.pairedAt) ? v.pairedAt : 0,
  };
  const addresses = Array.isArray(v.addresses) ? v.addresses.filter(isText) : [];
  if (addresses.length > 0) record.addresses = addresses.slice(0, MAX_REMEMBERED_ADDRESSES);
  return record;
}

/** How many addresses are worth keeping. A Mac that has moved eight times has a DHCP problem the UI should name, not a longer list. */
export const MAX_REMEMBERED_ADDRESSES = 4;

export function encodeMarker(marker: VaultMarker): string {
  return JSON.stringify(marker);
}

export function decodeMarker(text: string | null | undefined): VaultMarker | undefined {
  if (typeof text !== 'string' || text === '') return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Record<string, unknown>;
  if (v.paired !== true) return undefined;
  const marker: VaultMarker = { paired: true, protection: v.protection === 'unprotected' ? 'unprotected' : 'biometric' };
  if (typeof v.lastSyncedAt === 'number' && Number.isFinite(v.lastSyncedAt)) marker.lastSyncedAt = v.lastSyncedAt;
  if (typeof v.seen === 'string' && parseAddress(v.seen)) marker.seen = v.seen;
  return marker;
}

/** `192.168.1.24:7845`, for a settings row and for the "try the other addresses" list. IPv6 keeps its brackets. */
export function addressOf(o: { host: string; port: number }): string {
  return `${o.host}:${o.port}`;
}

/** `192.168.1.24:7845` back into its parts, or undefined for anything that is not one. The inverse of `addressOf`. */
export function parseAddress(text: string): { host: string; port: number } | undefined {
  const at = text.lastIndexOf(':');
  if (at <= 0) return undefined;
  const host = text.slice(0, at);
  const port = Number(text.slice(at + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return { host, port };
}

/**
 * The addresses to try, in order: where the Mac was last seen, then every other address it has answered on (§2.2). Deduplicated,
 * because the last-known address is usually also the first remembered one.
 */
export function addressesToTry(record: VaultRecord): { host: string; port: number }[] {
  const out = [{ host: record.host, port: record.port }];
  for (const text of record.addresses ?? []) {
    const parsed = parseAddress(text);
    if (!parsed) continue;
    if (out.some((a) => a.host === parsed.host && a.port === parsed.port)) continue;
    out.push(parsed);
  }
  return out;
}

/** The record with this address recorded as the newest one it has answered on. Returns the same record when nothing changed. */
export function rememberAddress(record: VaultRecord, at: { host: string; port: number }): VaultRecord {
  const text = addressOf(at);
  const previous = record.addresses ?? [];
  if (record.host === at.host && record.port === at.port && previous[0] === text) return record;
  const addresses = [text, ...previous.filter((a) => a !== text)].slice(0, MAX_REMEMBERED_ADDRESSES);
  return { ...record, host: at.host, port: at.port, addresses };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The backend seam
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * The three operations `expo-secure-store` offers, with the protection passed on every one of them because it has to match: an
 * entry written with `requireAuthentication` is only readable when it is asked for the same way.
 *
 * `read` resolves with null for "nothing there" and **throws** for "there is something and it would not open" — a cancelled Face
 * ID prompt, or a key the system invalidated when the enrolled biometrics changed. Those are different answers, so they are not
 * flattened into null here (`classifyVaultFailure`).
 */
export interface VaultBackend {
  read(key: string, protection: Protection): Promise<string | null>;
  write(key: string, value: string, protection: Protection): Promise<void>;
  remove(key: string, protection: Protection): Promise<void>;
}

/**
 * Why a read of the protected record failed.
 *
 *  - `locked` — the owner cancelled, or the prompt could not run now. Retryable, and destroys nothing.
 *  - `unreadable` — the value is there and can never be opened again. iOS invalidates a `requireAuthentication` entry when the
 *    enrolled biometrics change (a new fingerprint, a re-registered face), and expo-secure-store documents that: after that, the
 *    only way back is pairing again. Saying so beats retrying a prompt that will never succeed.
 */
export type VaultFailure = 'locked' | 'unreadable';

const UNREADABLE_HINTS = ['invalid', 'decrypt', 'corrupt', 'keypermanentlyinvalidated', 'keyinvalidated'];

/**
 * A backend error, read as one of the two. **Ambiguity resolves to `locked`**, deliberately: `locked` costs the owner a second
 * tap, while `unreadable` is the screen that offers to throw the pairing away. Guessing in that direction is the cheap mistake.
 */
export function classifyVaultFailure(error: unknown): VaultFailure {
  const text = messageOf(error).toLowerCase();
  return UNREADABLE_HINTS.some((hint) => text.includes(hint)) ? 'unreadable' : 'locked';
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function messageOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const e = error as { message?: unknown; code?: unknown };
    return `${typeof e.code === 'string' ? e.code : ''} ${typeof e.message === 'string' ? e.message : ''}`;
  }
  return '';
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The vault
// ---------------------------------------------------------------------------------------------------------------------------------

export type VaultOpen =
  | { ok: true; record: VaultRecord }
  /** `empty` is an unpaired phone, and the only one of the three that is not a problem. */
  | { ok: false; reason: 'empty' | VaultFailure };

export interface Vault {
  /** The unprotected hint: is a Mac paired, and how is its record protected. Never prompts. */
  marker(): Promise<VaultMarker | undefined>;
  /** The protected record. **This is the prompt**: on a `biometric` phone the keychain asks the owner here (§3.4). */
  open(): Promise<VaultOpen>;
  /** Writes the record and the marker together. The marker is written second, so a half-written pair reads as unpaired. */
  save(record: VaultRecord, protection: Protection): Promise<void>;
  /**
   * Rewrites the protected record. The only caller is an address the owner typed (`useAddress`), and on iOS and Android alike that
   * costs a biometric prompt — which is why an address the phone merely *finds* does not come through here (`rememberSeen`), and one
   * more reason the UI's advice is a reserved DHCP lease (docs/REMOTE.md §2.2).
   */
  update(record: VaultRecord): Promise<void>;
  /** Stamps the cold sync. Marker only, so it neither prompts nor touches the key, and it keeps `seen`. */
  markSynced(at: number): Promise<void>;
  /**
   * Remembers where the Mac last answered, in the marker only: no prompt, no key, and `lastSyncedAt` is kept. Does nothing on a
   * vault that has been wiped, so a late write from a connection that was still closing cannot bring a forgotten pairing back.
   */
  rememberSeen(at: { host: string; port: number }): Promise<void>;
  /** Everything, gone (docs/REMOTE.md §4.3). The marker goes first, so an interrupted wipe still reads as unpaired. */
  wipe(): Promise<void>;
}

export function createVault(backend: VaultBackend): Vault {
  // The protection the record was written with, remembered so `open` asks for it the same way. Read from the marker, which is why
  // the marker exists at all.
  let protection: Protection = 'biometric';
  // The marker as this process last read or wrote it, so a write that changes one field keeps the others. `markSynced` used to
  // build the marker from scratch, which was right while it held two fields and would silently drop `seen` now it holds three.
  let known: VaultMarker | undefined;
  // Set by `wipe`, cleared by `save`. A cold sync or a sighting that finishes after the wipe must not write a marker that says
  // paired over a record that is gone.
  let wiped = false;
  // Marker writes run one at a time, in the order they were asked for: a sighting and a cold sync land within a moment of each
  // other on every connect, and two read-modify-writes in flight could each keep the other's field out.
  let writes: Promise<void> = Promise.resolve();

  const readMarker = async (): Promise<VaultMarker | undefined> => {
    let text: string | null;
    try {
      text = await backend.read(MARKER_KEY, 'unprotected');
    } catch {
      // The marker is unprotected, so a failure here is not an authentication problem — it is a store that is not available yet.
      // Nothing is destroyed on the strength of it: the caller sees "no marker" and the record, if any, is still there.
      return undefined;
    }
    const decoded = decodeMarker(text);
    if (decoded) {
      protection = decoded.protection;
      known = decoded;
    }
    return decoded;
  };

  const open = async (): Promise<VaultOpen> => {
    let text: string | null;
    try {
      text = await backend.read(VAULT_KEY, protection);
    } catch (error) {
      return { ok: false, reason: classifyVaultFailure(error) };
    }
    if (text === null || text === '') return { ok: false, reason: 'empty' };
    const record = decodeVault(text);
    // Present and not decodable: an older shape, or a truncated write. There is nothing to salvage and nothing to retry.
    return record ? { ok: true, record } : { ok: false, reason: 'unreadable' };
  };

  const writeMarker = (patch: Pick<VaultMarker, 'lastSyncedAt' | 'seen'>): Promise<void> => {
    const run = writes.then(async () => {
      if (wiped) return;
      const base = known ?? (await readMarker());
      // No marker at all is an unpaired phone, and a stamp must not make it look paired.
      if (wiped || !base) return;
      const next: VaultMarker = { ...base, paired: true, protection, ...patch };
      known = next;
      await backend.write(MARKER_KEY, encodeMarker(next), 'unprotected');
    });
    writes = run.catch(() => undefined);
    return run;
  };

  return {
    marker: readMarker,
    open,
    async save(record, chosen) {
      wiped = false;
      protection = chosen;
      known = { paired: true, protection: chosen };
      await backend.write(VAULT_KEY, encodeVault(record), chosen);
      await backend.write(MARKER_KEY, encodeMarker(known), 'unprotected');
    },
    async update(record) {
      await backend.write(VAULT_KEY, encodeVault(record), protection);
    },
    markSynced(at) {
      return writeMarker({ lastSyncedAt: at });
    },
    rememberSeen(at) {
      return writeMarker({ seen: addressOf(at) });
    },
    async wipe() {
      wiped = true;
      known = undefined;
      await backend.remove(MARKER_KEY, 'unprotected');
      await backend.remove(VAULT_KEY, protection);
    },
  };
}
