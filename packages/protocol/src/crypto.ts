// The record layer, the SAS and the pairing invite (docs/REMOTE.md §2.2, §4.1). Pure TS.
//
// One record on the wire:
//
//   [1B version][1B flags: deflate | lane][8B BE counter][ Noise ciphertext ‖ 16B tag ]
//   \________________ the 10-byte header, used verbatim as the AEAD's AAD ___________/
//
// and inside the sealed plaintext:
//
//   [2B BE padLen][body][padLen zero bytes]
//
// Three things are worth saying about why:
//
// 1. **The header is the AAD, and the counter must match.** The counter in the header has to equal the Noise counter the receiving
//    CipherState is about to use. A gap, a repeat or a rewind is refused *before* any AEAD work, so a replay costs the receiver a
//    comparison rather than a ChaCha20 pass, and replay defence falls out of the nonce discipline instead of needing its own window.
// 2. **Compression happens before sealing.** Ciphertext does not compress, so a transport in front of this can do nothing; above
//    1 KB the body is raw DEFLATE (fflate, which runs in Node and in Hermes). CRIME-style attacks do not apply: no attacker-chosen
//    data is mixed with a secret inside one frame.
// 3. **Padding needs a length.** docs/REMOTE.md §2.2 requires ctrl/rpc/live frames to be padded into 256-byte buckets so that an
//    approve and a deny are the same size on the wire. Trailing-zero stripping cannot be used to undo that, because a DEFLATE stream
//    may legitimately end in a zero byte, so every plaintext carries a 2-byte pad length. Two bytes on every frame is the price of
//    not having a second framing rule for compressed frames.
//
// LAN-only: the network attacker is someone on the same Wi-Fi, and plain `ws://` is fine precisely because this layer
// authenticates and encrypts above it (docs/REMOTE.md §5.2). Nothing in the format depends on what carries it, which is also why
// §5.6's door stays open at no cost.

import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { deflateSync, inflateSync } from 'fflate';
import { type Lane } from './frames';
import { PROTOCOL_VERSION } from './version';
import { fromBase64Url, toBase64Url, utf8Decode, utf8Encode, readUint64BE, writeUint64BE } from './noise/bytes';
import { CipherState, TAG_BYTES } from './noise/cipher';
import { NoiseError } from './noise/errors';
import { DH_BYTES, PSK_BYTES, type HandshakeTransport } from './noise/handshake';

// ---------------------------------------------------------------------------------------------------------------------------------
// The header
// ---------------------------------------------------------------------------------------------------------------------------------

export const RECORD_HEADER_BYTES = 10;
/** Set when `body` is a raw DEFLATE stream. */
export const RECORD_FLAG_DEFLATE = 0x80;
const LANE_MASK = 0x07;
/** The pad length that prefixes every sealed plaintext. */
export const RECORD_PAD_PREFIX_BYTES = 2;

/**
 * The lane's wire code. Written out rather than taken from `LANES`' array order, so that reordering a list in frames.ts for
 * readability cannot silently change what a `0x02` means to an older phone. Extending `Lane` past eight members needs a wider field
 * and therefore a version bump.
 */
const LANE_CODES = {
  ctrl: 0,
  rpc: 1,
  live: 2,
  bulk: 3,
  term: 4,
  blob: 5,
} as const satisfies Record<Lane, number>;

type MissingLaneCodes = Exclude<Lane, keyof typeof LANE_CODES>;
const _allLanesCoded: [MissingLaneCodes] extends [never] ? true : MissingLaneCodes = true;
void _allLanesCoded;

const LANE_BY_CODE: readonly (Lane | null)[] = (() => {
  const out: (Lane | null)[] = [null, null, null, null, null, null, null, null];
  for (const [lane, code] of Object.entries(LANE_CODES)) out[code] = lane as Lane;
  return out;
})();

/** Lanes padded into 256-byte buckets, so an approve is not distinguishable from a deny by length (docs/REMOTE.md §2.2). */
const PADDED_LANES: readonly Lane[] = ['ctrl', 'rpc', 'live'];

// ---------------------------------------------------------------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------------------------------------------------------------

/** Below this the body is sent uncompressed: DEFLATE on a 300-byte frame usually grows it, and always costs latency. */
export const DEFLATE_THRESHOLD_BYTES = 1024;
/** DEFLATE levels fflate accepts. */
export type DeflateLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
/** fflate's default. Level 9 buys a percent or two for several times the CPU, which is the wrong trade on a phone. */
export const DEFLATE_LEVEL: DeflateLevel = 6;
/** The bucket every padded lane's record length is rounded up to. */
export const RECORD_PAD_BUCKET_BYTES = 256;
/**
 * Hard stop, per direction. Noise allows 2^64-2 and this wire stops far short: 2^48 frames is more than any session can reach, and
 * stopping at a round power of two means the counter can stay a double. There is no rekey on this wire — the recovery is a fresh IK
 * handshake, whose ephemerals give new keys rather than ratcheting the old ones (docs/REMOTE.md §4.1).
 */
export const RECORD_FRAME_LIMIT = 2 ** 48;
/** Reconnect well before the limit, so the stop is never actually hit in a live session. */
export const RECORD_REKEY_ADVISORY = RECORD_FRAME_LIMIT - 2 ** 20;
/**
 * A ceiling on what one frame may inflate to. The AEAD has already verified by then, so a decompression bomb needs a *paired*
 * device — which can already do worse things — but failing loudly beats swapping to death.
 */
export const RECORD_MAX_PLAINTEXT_BYTES = 16 * 1024 * 1024;

export interface RecordChannelOptions {
  /** Seals what this side sends. From `HandshakeState.split()`. */
  send: CipherState;
  /** Opens what this side receives. */
  recv: CipherState;
  /** The header's version byte. One byte, so a protocol version above 255 would need a wider field and a format change. */
  version?: number;
  deflateAbove?: number;
  deflateLevel?: DeflateLevel;
  /** Off only for tests that want to read a record by hand. */
  pad?: boolean;
  maxPlaintextBytes?: number;
}

export interface OpenedRecord {
  payload: Uint8Array;
  /** `null` for a lane code this build does not know: decode leniently, and let the frame's own `t` decide what to do. */
  lane: Lane | null;
  deflated: boolean;
  counter: number;
}

/**
 * One direction pair of Noise CipherStates plus the framing around them. One instance per connection; a reconnect makes a new one.
 *
 * Every failure throws `NoiseError` with the same message and a local-only `reason`, and every failure is fatal: the caller closes
 * the socket without saying why (docs/REMOTE.md §2.2).
 */
export class RecordChannel {
  private readonly sendState: CipherState;
  private readonly recvState: CipherState;
  private readonly version: number;
  private readonly deflateAbove: number;
  private readonly deflateLevel: DeflateLevel;
  private readonly padding: boolean;
  private readonly maxPlaintext: number;

  constructor(opts: RecordChannelOptions) {
    this.sendState = opts.send;
    this.recvState = opts.recv;
    this.version = opts.version ?? PROTOCOL_VERSION;
    if (!Number.isInteger(this.version) || this.version < 1 || this.version > 0xff) throw new NoiseError('bad-argument');
    this.deflateAbove = opts.deflateAbove ?? DEFLATE_THRESHOLD_BYTES;
    this.deflateLevel = opts.deflateLevel ?? DEFLATE_LEVEL;
    this.padding = opts.pad ?? true;
    this.maxPlaintext = opts.maxPlaintextBytes ?? RECORD_MAX_PLAINTEXT_BYTES;
  }

  static fromHandshake(transport: HandshakeTransport, opts: Omit<RecordChannelOptions, 'send' | 'recv'> = {}): RecordChannel {
    return new RecordChannel({ ...opts, send: transport.send, recv: transport.recv });
  }

  /** Frames sealed so far, which is also the counter the next one will carry. */
  get framesSent(): number {
    return this.sendState.nonce;
  }

  get framesReceived(): number {
    return this.recvState.nonce;
  }

  /** True once either direction is close enough to the limit that the connection should be replaced. */
  get shouldReconnect(): boolean {
    return this.framesSent >= RECORD_REKEY_ADVISORY || this.framesReceived >= RECORD_REKEY_ADVISORY;
  }

  seal(lane: Lane, payload: Uint8Array): Uint8Array {
    const counter = this.sendState.nonce;
    if (counter >= RECORD_FRAME_LIMIT) throw new NoiseError('limit');

    let body = payload;
    let deflated = false;
    if (payload.length > this.deflateAbove) {
      const squeezed = deflateSync(payload, { level: this.deflateLevel });
      // Only if it actually helped: incompressible bodies (an image chunk) would otherwise pay both the size and the CPU.
      if (squeezed.length < payload.length) {
        body = squeezed;
        deflated = true;
      }
    }

    const padLen = this.padFor(lane, body.length);
    const plaintext = new Uint8Array(RECORD_PAD_PREFIX_BYTES + body.length + padLen);
    plaintext[0] = (padLen >> 8) & 0xff;
    plaintext[1] = padLen & 0xff;
    plaintext.set(body, RECORD_PAD_PREFIX_BYTES);

    const header = new Uint8Array(RECORD_HEADER_BYTES);
    header[0] = this.version;
    header[1] = LANE_CODES[lane] | (deflated ? RECORD_FLAG_DEFLATE : 0);
    writeUint64BE(header, 2, counter);

    const sealed = this.sendState.encryptWithAd(header, plaintext);
    const out = new Uint8Array(RECORD_HEADER_BYTES + sealed.length);
    out.set(header, 0);
    out.set(sealed, RECORD_HEADER_BYTES);
    return out;
  }

  open(record: Uint8Array): OpenedRecord {
    if (record.length < RECORD_HEADER_BYTES + RECORD_PAD_PREFIX_BYTES + TAG_BYTES) throw new NoiseError('malformed');
    const header = record.subarray(0, RECORD_HEADER_BYTES);
    if (header[0] !== this.version) throw new NoiseError('version');

    const counter = readUint64BE(record, 2);
    // A gap, a repeat, a replay and a rewind are all "not the counter I expected next", and all of them end the connection here,
    // before a single AEAD operation. `null` means 2^48 or more, which is past the frame limit anyway.
    if (counter === null || counter !== this.recvState.nonce) throw new NoiseError('counter');
    if (counter >= RECORD_FRAME_LIMIT) throw new NoiseError('limit');

    const flags = header[1];
    // Reserved flag bits are ignored rather than rejected (CLAUDE.md: decode leniently), and they are covered by the AAD anyway, so
    // a bit flipped in flight fails the tag rather than changing how the record is read.
    const lane = LANE_BY_CODE[flags & LANE_MASK];
    const deflated = (flags & RECORD_FLAG_DEFLATE) !== 0;

    const plaintext = this.recvState.decryptWithAd(header, record.subarray(RECORD_HEADER_BYTES));
    if (plaintext.length < RECORD_PAD_PREFIX_BYTES) throw new NoiseError('malformed');
    const padLen = (plaintext[0] << 8) | plaintext[1];
    const bodyEnd = plaintext.length - padLen;
    if (bodyEnd < RECORD_PAD_PREFIX_BYTES) throw new NoiseError('malformed');
    const body = plaintext.subarray(RECORD_PAD_PREFIX_BYTES, bodyEnd);

    if (!deflated) return { payload: body, lane, deflated, counter };
    let payload: Uint8Array;
    try {
      payload = inflateSync(body);
    } catch {
      throw new NoiseError('inflate');
    }
    if (payload.length > this.maxPlaintext) throw new NoiseError('inflate');
    return { payload, lane, deflated, counter };
  }

  /** `JSON.stringify` then seal. The frame codec in frames.ts produces the value; this layer never inspects it. */
  sealJson(lane: Lane, value: unknown): Uint8Array {
    return this.seal(lane, utf8Encode(JSON.stringify(value)));
  }

  /**
   * Seal, but only keep it if it fits. A sealed record spends a counter, and the peer refuses the next record as a gap — so a frame the
   * sender then refuses for being too large would silently desynchronise the channel and surface on the phone as "pair this device again".
   * Sealing is the only way to know the compressed, padded size, so the nonce is rewound when the answer is "too large".
   */
  trySealJson(lane: Lane, value: unknown, maxBytes: number): Uint8Array | undefined {
    const before = this.sendState.nonce;
    const record = this.sealJson(lane, value);
    if (record.length <= maxBytes) return record;
    this.sendState.setNonce(before);
    return undefined;
  }

  /**
   * Open and `JSON.parse`. Throws `NoiseError('malformed')` on a body that is not JSON. That is not a lenient-decoding failure —
   * unknown frame types and unknown fields are absorbed by frames.ts, one layer up — it is a peer that sealed something it should
   * not have, and the caller may drop the frame or close, as it prefers.
   */
  openJson(record: Uint8Array): { value: unknown; lane: Lane | null; counter: number } {
    const opened = this.open(record);
    let value: unknown;
    try {
      value = JSON.parse(utf8Decode(opened.payload));
    } catch {
      throw new NoiseError('malformed');
    }
    return { value, lane: opened.lane, counter: opened.counter };
  }

  private padFor(lane: Lane, bodyLength: number): number {
    if (!this.padding || !PADDED_LANES.includes(lane)) return 0;
    const bare = RECORD_HEADER_BYTES + RECORD_PAD_PREFIX_BYTES + bodyLength + TAG_BYTES;
    const target = Math.ceil(bare / RECORD_PAD_BUCKET_BYTES) * RECORD_PAD_BUCKET_BYTES;
    const padLen = target - bare;
    // A padded frame must not be the reason a frame breaches the transport's cap; a ctrl/rpc/live frame that large is pathological.
    return padLen > 0xffff ? 0 : padLen;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The short authentication string
// ---------------------------------------------------------------------------------------------------------------------------------

export const SAS_LABEL = 'muxcode/remote/sas/v1';
export const SAS_DIGITS = 6;

/**
 * Six digits from the handshake hash: the phone displays them and the owner **types** them on the Mac (docs/REMOTE.md §4.1). Typing
 * rather than comparing is the point — it defeats confirming without looking.
 *
 * The handshake hash commits to both statics, both ephemerals, the prologue and the psk, so any difference in either side's key — or
 * a machine in the middle with its own keys — changes these digits. Eight bytes are folded modulo 10^6 one byte at a time: the bias
 * is around 10^-13, and no BigInt is needed, which keeps this identical on Hermes.
 */
export function deriveSas(handshakeHash: Uint8Array): string {
  // RFC 5869 with the default (all-zero) salt and a label as `info`. Note this is HKDF proper, unlike Noise's own two-output HKDF in
  // noise/symmetric.ts: different job, different construction, deliberately not shared.
  const okm = hkdf(sha256, handshakeHash, undefined, utf8Encode(SAS_LABEL), 8);
  let acc = 0;
  for (const b of okm) acc = (acc * 256 + b) % 1_000_000;
  return acc.toString().padStart(SAS_DIGITS, '0');
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The pairing invite the QR carries
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * `muxcode://pair?v=1&h=<host>&p=<port>&s=<mac static pub>&k=<psk>` — about 130 characters, which scans instantly at 240 px.
 *
 * LAN-only: the Mac is the WebSocket server, so the invite carries **where to connect** — `h` is the address it is reachable at on
 * this network and `p` the port it actually bound. `s` is the Mac's *public* static key, which the phone pins for every later IK
 * handshake, and `k` is a psk that is fresh per attempt, never persisted and never reused. No private key, no token, no session data.
 *
 * The invite is the primary discovery path; typing `host:port` (see `parseHostPort`) is the fallback for a camera that will not
 * focus, and mDNS/Bonjour would be a later convenience, not a replacement.
 */
export interface PairingInvite {
  version: number;
  /** An IPv4 literal, a bracketed IPv6 literal or a hostname such as `tempo.local`. */
  host: string;
  port: number;
  /** The Mac's static X25519 public key, 32 bytes. */
  staticKey: Uint8Array;
  /** 32 bytes, fresh for this attempt. */
  psk: Uint8Array;
}

export const PAIRING_URL_SCHEME = 'muxcode';
export const PAIRING_URL_PREFIX = `${PAIRING_URL_SCHEME}://pair?`;
/**
 * The port the Mac listens on by default (docs/REMOTE.md §2.2, §11.1). Nothing depends on it — the invite always states the port,
 * and the Mac may have had to take an ephemeral one instead — but a manual entry defaults to it, and a predictable address is
 * easier to type and to support. Never privileged, and never opened to the internet by the app.
 */
export const REMOTE_DEFAULT_PORT = 7845;
/** A QR longer than this stops scanning reliably at the size the pairing sheet shows it. */
export const PAIRING_URL_MAX_CHARS = 200;

export type InviteProblem =
  | 'scheme'
  | 'version'
  | 'host'
  | 'port'
  | 'static-key'
  | 'psk'
  | 'duplicate-parameter'
  | 'too-long';

export type InviteParse = { ok: true; invite: PairingInvite } | { ok: false; problem: InviteProblem };

export function encodePairingInvite(invite: PairingInvite): string {
  if (!isValidHost(invite.host)) throw new NoiseError('bad-argument');
  if (!isValidPort(invite.port)) throw new NoiseError('bad-argument');
  if (invite.staticKey.length !== DH_BYTES) throw new NoiseError('bad-argument');
  if (invite.psk.length !== PSK_BYTES) throw new NoiseError('bad-argument');
  if (!Number.isInteger(invite.version) || invite.version < 1 || invite.version > 0xffff) {
    throw new NoiseError('bad-argument');
  }
  // Fixed parameter order, so the QR's byte length is a function of the host only and the pairing sheet can size it up front.
  return (
    `${PAIRING_URL_PREFIX}v=${invite.version}&h=${invite.host}&p=${invite.port}` +
    `&s=${toBase64Url(invite.staticKey)}&k=${toBase64Url(invite.psk)}`
  );
}

/**
 * Parse a scanned invite. Never throws: a QR is untrusted input arriving from a camera, and the pairing screen needs a reason to
 * show rather than an exception. Unknown parameters are ignored (a newer Mac may add one); a repeated parameter is refused, because
 * "last one wins" is how a smuggled second key would get in.
 */
export function parsePairingInvite(text: string): InviteParse {
  const trimmed = text.trim();
  if (trimmed.length > PAIRING_URL_MAX_CHARS) return { ok: false, problem: 'too-long' };
  if (!trimmed.startsWith(PAIRING_URL_PREFIX)) return { ok: false, problem: 'scheme' };
  const query = trimmed.slice(PAIRING_URL_PREFIX.length);

  const seen = new Map<string, string>();
  for (const part of query.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    if (eq <= 0) return { ok: false, problem: 'duplicate-parameter' };
    const key = part.slice(0, eq);
    if (seen.has(key)) return { ok: false, problem: 'duplicate-parameter' };
    seen.set(key, part.slice(eq + 1));
  }

  const version = Number(seen.get('v'));
  if (!Number.isInteger(version) || version < 1 || version > 0xffff) return { ok: false, problem: 'version' };

  const host = seen.get('h') ?? '';
  if (!isValidHost(host)) return { ok: false, problem: 'host' };

  const portText = seen.get('p') ?? '';
  const port = Number(portText);
  if (!/^[0-9]{1,5}$/.test(portText) || !isValidPort(port)) return { ok: false, problem: 'port' };

  const staticKey = fromBase64Url(seen.get('s') ?? '');
  if (!staticKey || staticKey.length !== DH_BYTES) return { ok: false, problem: 'static-key' };

  const psk = fromBase64Url(seen.get('k') ?? '');
  if (!psk || psk.length !== PSK_BYTES) return { ok: false, problem: 'psk' };

  return { ok: true, invite: { version, host, port, staticKey, psk } };
}

/** The manual fallback: `192.168.1.24:7845`, `tempo.local`, `[fe80::1%25en0]:7845`. Only useful once a device is already paired. */
export function parseHostPort(text: string, defaultPort = REMOTE_DEFAULT_PORT): { host: string; port: number } | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  let host = trimmed;
  let port = defaultPort;
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    if (close < 0) return null;
    host = trimmed.slice(0, close + 1);
    const rest = trimmed.slice(close + 1);
    if (rest !== '') {
      if (!rest.startsWith(':')) return null;
      port = Number(rest.slice(1));
      if (!/^[0-9]{1,5}$/.test(rest.slice(1)) || !isValidPort(port)) return null;
    }
  } else {
    const colon = trimmed.lastIndexOf(':');
    if (colon >= 0) {
      const portText = trimmed.slice(colon + 1);
      port = Number(portText);
      if (!/^[0-9]{1,5}$/.test(portText) || !isValidPort(port)) return null;
      host = trimmed.slice(0, colon);
    }
  }
  if (!isValidHost(host)) return null;
  return { host, port };
}

/**
 * Hostnames, IPv4 literals and bracketed IPv6 literals, and nothing else. Deliberately narrow: this string is about to be put into a
 * URL and dialled, so a `/`, a `@`, a space or a percent-escape has no business in it.
 */
export function isValidHost(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  if (host.startsWith('[')) {
    if (!host.endsWith(']')) return false;
    // Hex groups and dots, then optionally a zone id, which is percent-escaped in a URL: `fe80::1%25en0`. That escape is the only
    // place a `%` may appear anywhere in a host, and the interface name is the only place a letter outside [a-f] may.
    const inner = host.slice(1, -1);
    return /^[0-9a-fA-F:.]+(?:%25[0-9a-zA-Z._-]{1,32})?$/.test(inner);
  }
  if (host.startsWith('-') || host.endsWith('-') || host.endsWith('.')) return false;
  return /^[0-9a-zA-Z]([0-9a-zA-Z-]*[0-9a-zA-Z])?(\.[0-9a-zA-Z]([0-9a-zA-Z-]*[0-9a-zA-Z])?)*$/.test(host);
}

export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}
