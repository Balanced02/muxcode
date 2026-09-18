// The frames that cross the relay (docs/REMOTE.md §2.1), and their lenient codec. Pure TS.
//
// Decoding is lenient, as everywhere else in this repo (CLAUDE.md, TF 5.3): an unknown frame type, an unknown MuxEvent type and an
// unknown field are ignored, never fatal, so a newer peer can add a frame or a field without tearing the connection down. Two
// deliberate exceptions, both because silence would be worse than an error:
//   - a `req` whose `a` is present but not an array is dropped rather than turned into a no-argument call;
//   - `req.ch` is NOT validated here, so an unknown channel reaches the dispatch and is answered with UNKNOWN_CHANNEL instead of
//     leaving the phone waiting for a reply that will never come.
// Envelope fields are rebuilt from known keys, so an unknown field cannot ride along into a handler argument. Payload bodies
// (`req.a`, `res.v`, `ev.e`, a ChatItem) are passed through verbatim: they are the contract's own values, and the delta codec's
// byte-identity depends on them arriving unchanged.

import type { ChatItem } from '@shared/chat';
import type { EarlierHistory, MuxEvent } from '@shared/ipc';
import type { IpcChannel } from './channels';
import { type GuardId, type PolicyView, type RemoteCap, type RemoteCaps, decodePolicyView, normaliseCaps } from './policy';

export type { GuardId, PolicyView, RemoteCap, RemoteCaps };

// ---------------------------------------------------------------------------------------------------------------------------------
// Lanes and the numbers the transport is built from
// ---------------------------------------------------------------------------------------------------------------------------------

export type Lane = 'ctrl' | 'rpc' | 'live' | 'bulk' | 'term' | 'blob';

export const LANES = ['ctrl', 'rpc', 'live', 'bulk', 'term', 'blob'] as const satisfies readonly Lane[];

type MissingLanes = Exclude<Lane, (typeof LANES)[number]>;
const _allLanesListed: [MissingLanes] extends [never] ? true : MissingLanes = true;
void _allLanesListed;

/**
 * Lanes that never yield under backpressure and hold a reserve of the window: a permission request and its answer must not queue
 * behind transcript bytes, because that is the failure that makes approving a command feel unsafe (REMOTE.md §2.5).
 */
export const RESERVED_LANES: readonly Lane[] = ['ctrl', 'rpc', 'live'];
/** The order lanes give way in when the window fills. */
export const YIELD_ORDER: readonly Lane[] = ['blob', 'term', 'bulk'];

/** Unacked bytes allowed in flight. */
export const WINDOW_BYTES = 256 * 1024;
/** Kept back for the reserved lanes. */
export const RESERVE_BYTES = 16 * 1024;
/** The phone acks at least every this many bytes, or every ACK_INTERVAL_MS. */
export const ACK_BYTES = 64 * 1024;
export const ACK_INTERVAL_MS = 250;

/**
 * The application-level ping inside the encrypted channel, so a relay that holds a socket open while silently dropping frames is
 * detected. It must also stay well under Heroku's router idle close (55 s), which is why this is 30 s and not a minute.
 */
export const PING_INTERVAL_MS = 30_000;
/** No pong within this long after a ping means the connection is gone, whatever the socket says. */
export const PING_TIMEOUT_MS = 15_000;

/** The relay's frame cap. The largest legitimate frame is a blob chunk plus its envelope. */
export const MAX_FRAME_BYTES = 160 * 1024;
/** No MuxApi method takes more arguments than this; a longer `a` is a malformed call. */
export const MAX_REQ_ARGS = 6;

// ---------------------------------------------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------------------------------------------

export type RemoteErrorCode =
  | 'UNKNOWN_CHANNEL'   // not in IPC_CHANNELS: an older Mac, or a phone calling something that no longer exists
  | 'BAD_ARGS'          // the envelope or a guarded argument is malformed
  | 'REMOTE_DENIED'     // `never` in the policy, or a field no capability unlocks
  | 'NEEDS_CAP'         // the channel or the argument needs a capability that is not armed
  | 'NOT_OWNER'         // a terminal id this device does not hold
  | 'RATE_LIMITED'      // a per-channel token bucket
  | 'TOO_BUSY'          // more than MAX_INFLIGHT_REQUESTS in flight
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'UNKNOWN_BLOB'
  | 'BLOB_TOO_LARGE'
  | 'HANDLER_ERROR';    // the handler itself threw; its message is passed through as the desktop shows it

export const REMOTE_ERROR_CODES = [
  'UNKNOWN_CHANNEL', 'BAD_ARGS', 'REMOTE_DENIED', 'NEEDS_CAP', 'NOT_OWNER', 'RATE_LIMITED', 'TOO_BUSY',
  'TIMEOUT', 'CANCELLED', 'UNKNOWN_BLOB', 'BLOB_TOO_LARGE', 'HANDLER_ERROR',
] as const satisfies readonly RemoteErrorCode[];

type MissingErrorCodes = Exclude<RemoteErrorCode, (typeof REMOTE_ERROR_CODES)[number]>;
const _allErrorCodesListed: [MissingErrorCodes] extends [never] ? true : MissingErrorCodes = true;
void _allErrorCodesListed;

const ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(REMOTE_ERROR_CODES);

/** A refusal with a code the phone can branch on and a message it can show as it is. */
export class RemoteError extends Error {
  readonly code: RemoteErrorCode;

  constructor(code: RemoteErrorCode, message: string) {
    super(message);
    this.name = 'RemoteError';
    this.code = code;
  }

  /** The body of the `res{ok:false}` frame for this error. */
  toFrameError(): { message: string; code: RemoteErrorCode } {
    return { message: this.message, code: this.code };
  }
}

/**
 * True for a RemoteError, without `instanceof`: main, the phone and the relay's tests may each hold their own copy of this module,
 * and an error that crossed a bundle boundary is still a refusal the phone must render as one.
 */
export function isRemoteError(e: unknown): e is RemoteError {
  if (!e || typeof e !== 'object') return false;
  const o = e as { name?: unknown; code?: unknown };
  return o.name === 'RemoteError' && typeof o.code === 'string' && ERROR_CODE_SET.has(o.code);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------------------------------------------------------------

/** The phone as it introduces itself. Never a key, never a token: those are in the handshake. */
export interface RemoteDeviceInfo {
  id: string;
  name: string;
  platform: 'ios' | 'android';
  /** The phone build, e.g. "1.0.3 (42)", shown beside the device on the Mac. */
  app: string;
}

/** What the phone wants streamed to it. Everything else is filtered out before it reaches the socket (coalesce.ts). */
export interface SubscriptionFrame {
  /** The conversation on screen, or null while none is. */
  focus: string | null;
  /** One previous conversation kept warm, so switching back is instant. */
  also?: string[];
  /** cwds this device watches (git.changed). */
  cwds?: string[];
  /** terminal ids this device attached to. */
  terminals?: string[];
  /** Cellular-saving mode: state and text only, no terminal bytes, no background task churn, no activity feed. */
  lowData?: boolean;
}

/**
 * A paired device as the Mac's renderer and the phone see it: the view types of the `remote` IPC group Phase 3 adds (docs/REMOTE.md
 * §4). They live here because the phone needs them too, and a view is part of the wire contract. Never a key, a token or a push ref:
 * those stay inside the encrypted registry on the Mac.
 */
export interface RemoteDeviceView {
  id: string;
  name: string;
  platform: 'ios' | 'android';
  /** The phone build it last connected with. */
  app?: string;
  pairedAt: number;
  lastSeenAt?: number;
  /** A socket is open right now. "Idle" and "asleep" are read off `lastSeenAt` on screen, not stored. */
  connected: boolean;
  caps: RemoteCaps;
  /** Epoch ms at which the armed capabilities expire; the UI shows the countdown. */
  capsUntil?: number;
  notify: boolean;
  revokedAt?: number;
}

/** The pairing attempt in flight. Step 2 of the Pair-a-device dialog renders from this. */
export interface RemotePairingState {
  attemptId: string;
  expiresAt: number;
  /**
   * Set once a device has claimed the slot and the handshake produced a short authentication string. The SAS itself is deliberately
   * NOT here: the phone displays the six digits and the owner types them at the Mac, which is what defeats confirming without
   * looking (REMOTE.md §4.1). A Mac that could render them would turn this into compare-and-tap.
   */
  claim?: { device: RemoteDeviceInfo; region?: string };
}

/** What Settings > Remote renders, and what the `remote.state` event carries. */
export interface RemoteState {
  enabled: boolean;
  relayHost: string;
  phase: 'off' | 'connecting' | 'connected' | 'unreachable' | 'asleep';
  devices: RemoteDeviceView[];
  lastError?: string;
  pairing?: RemotePairingState;
}

/** `remote.beginPairing`'s result: the renderer draws the QR from `url` itself, so no image ever crosses IPC. */
export interface PairingInvite {
  attemptId: string;
  /**
   * `muxcode://pair?v=1&r=<relay>&c=<pairCode>&s=<mac static pub>&k=<psk>`: a single-use 90 s rendezvous slot, a psk fresh per attempt
   * and never persisted, and the Mac's *public* static key. No private key, no token, no session data.
   */
  url: string;
  expiresAt: number;
}

export type ClientFrame =
  | { t: 'hello'; v: number; device: RemoteDeviceInfo }
  | { t: 'req'; id: number; ch: IpcChannel; a: unknown[]; msgId?: string }
  | { t: 'cancel'; id: number }
  | ({ t: 'sub' } & SubscriptionFrame)
  | { t: 'ack'; bytes: number }
  | { t: 'blobreq'; ref: string; offset: number; maxPx?: number }
  | { t: 'termattach'; terminalId: string }
  | { t: 'ping'; n: number };

/**
 * `append` is only ever emitted for an assistant_text/thinking item whose previously sent text is a `startsWith` prefix of the new
 * text and whose every other field is unchanged (deltas.ts).
 */
export type ItemDelta =
  | { op: 'put'; item: ChatItem }
  | { op: 'append'; id: string; add: string };

/** Why the Mac closed. `other` is a reason a newer Mac gave that this build does not know; `message` still carries its text. */
export type ByeReason = 'quit' | 'sleep' | 'revoked' | 'policy' | 'version' | 'other';

export const BYE_REASONS = ['quit', 'sleep', 'revoked', 'policy', 'version', 'other'] as const satisfies readonly ByeReason[];

type MissingByeReasons = Exclude<ByeReason, (typeof BYE_REASONS)[number]>;
const _allByeReasonsListed: [MissingByeReasons] extends [never] ? true : MissingByeReasons = true;
void _allByeReasonsListed;

export type HostFrame =
  | { t: 'welcome'; v: number; appVersion: string; caps: RemoteCaps; capsUntil?: number; policy: PolicyView }
  | { t: 'res'; id: number; ok: true; v?: unknown; part?: [number, number] }
  | { t: 'res'; id: number; ok: false; e: { message: string; code?: RemoteErrorCode } }
  | { t: 'ev'; seq: number; e: MuxEvent }
  | { t: 'items'; seq: number; conversationId: string; deltas: ItemDelta[]; reset?: boolean; removedIds?: string[]; earlier?: EarlierHistory }
  | { t: 'resync'; conversationId: string }
  | { t: 'blob'; ref: string; mediaType: string; total: number; offset: number; bytes: string; done: boolean }
  | { t: 'term'; terminalId: string; snapshot?: string; data?: string }
  | { t: 'bye'; reason: ByeReason; message?: string }
  | { t: 'pong'; n: number };

/** The `items` frame without its envelope: what the delta codec produces and consumes. */
export type ItemsBody = Omit<Extract<HostFrame, { t: 'items' }>, 't' | 'seq'>;

// ---------------------------------------------------------------------------------------------------------------------------------
// MuxEvent vocabulary and lanes
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * Every MuxEvent type, as a runtime list. The `Exclude<>` check keeps it equal to the union, so a new event cannot be added to the
 * IPC contract without the remote pipeline (filter, coalescer, lanes) being told what to do with it.
 */
export const MUX_EVENT_TYPES = [
  'session.items', 'session.state', 'session.background', 'conversation.updated',
  'usage.changed', 'accounts.changed', 'login.changed',
  'terminal.data', 'terminal.exit', 'terminal.limit',
  'notice', 'activity.added', 'routines.changed',
  'browser.profiles', 'browser.status',
  'git.changed', 'summaries.changed', 'projects.changed', 'menu',
] as const satisfies readonly MuxEvent['type'][];

type MissingEventTypes = Exclude<MuxEvent['type'], (typeof MUX_EVENT_TYPES)[number]>;
const _allEventTypesListed: [MissingEventTypes] extends [never] ? true : MissingEventTypes = true;
void _allEventTypesListed;

const EVENT_TYPE_SET: ReadonlySet<string> = new Set<string>(MUX_EVENT_TYPES);

/** True for an event type this build knows. An unknown one is ignored by the pipeline, never fatal. */
export function isKnownEventType(t: unknown): t is MuxEvent['type'] {
  return typeof t === 'string' && EVENT_TYPE_SET.has(t);
}

/** Which lane an event's bytes belong to: transcript and task churn may yield, session state never does. */
export function laneForEvent(e: MuxEvent): Lane {
  switch (e.type) {
    case 'session.items':
    case 'session.background':
    case 'activity.added':
      return 'bulk';
    case 'terminal.data':
    case 'terminal.exit':
    case 'terminal.limit':
      return 'term';
    default:
      return 'live';
  }
}

export function laneForHostFrame(f: HostFrame): Lane {
  switch (f.t) {
    case 'welcome':
    case 'bye':
    case 'pong':
    case 'resync':
      return 'ctrl';
    case 'res':
      return 'rpc';
    case 'ev':
      return laneForEvent(f.e);
    case 'items':
      return 'bulk';
    case 'term':
      return 'term';
    case 'blob':
      return 'blob';
    default: {
      const never: never = f;
      void never;
      return 'live';
    }
  }
}

export function laneForClientFrame(f: ClientFrame): Lane {
  switch (f.t) {
    case 'req':
    case 'cancel':
      return 'rpc';
    case 'blobreq':
      return 'blob';
    default:
      return 'ctrl';
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Codec
// ---------------------------------------------------------------------------------------------------------------------------------

/** One frame as JSON. The record layer (Phase 1) compresses and seals this; nothing above it ever sees bytes. */
export function encodeFrame(f: ClientFrame | HostFrame): string {
  return JSON.stringify(f);
}

/** A JSON object, not an array and not null. Exported because the guards need exactly this test on handler arguments. */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** A frame body from JSON text or an already-parsed value; undefined when it is not an object at all. */
function body(input: unknown): Record<string, unknown> | undefined {
  if (typeof input === 'string') {
    try {
      const parsed: unknown = JSON.parse(input);
      return isPlainObject(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return isPlainObject(input) ? input : undefined;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const nonEmpty = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
const int = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) ? v : undefined);
const uint = (v: unknown): number | undefined => {
  const n = int(v);
  return n !== undefined && n >= 0 ? n : undefined;
};
const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);

/** Adds `key` only when `value` is defined, so an absent optional field never becomes `key: undefined` on the wire. */
function put<T extends object, K extends string, V>(o: T, key: K, value: V | undefined): void {
  if (value !== undefined) (o as Record<string, unknown>)[key] = value;
}

function decodeDeviceInfo(v: unknown): RemoteDeviceInfo | undefined {
  const o = body(v);
  const id = o && nonEmpty(o.id);
  if (!o || !id) return undefined;
  const platform = o.platform === 'ios' || o.platform === 'android' ? o.platform : undefined;
  if (!platform) return undefined;   // a platform this build cannot render is a device it should not enrol
  return { id, name: str(o.name) ?? '', platform, app: str(o.app) ?? '' };
}

function decodeEarlier(v: unknown): EarlierHistory | undefined {
  const o = body(v);
  if (!o) return undefined;
  const count = uint(o.count);
  const messages = uint(o.messages);
  if (count === undefined || messages === undefined) return undefined;
  const taskItems = Array.isArray(o.taskItems) ? (o.taskItems.filter((i) => isPlainObject(i)) as ChatItem[]) : [];
  return { count, messages, taskItems };
}

function decodeDelta(v: unknown): ItemDelta | undefined {
  const o = body(v);
  if (!o) return undefined;
  if (o.op === 'put') {
    // The item is passed through verbatim: it is a ChatItem the Mac's own reducer produced, and the expander's byte-identity
    // depends on it not being rewritten here. Only its shape is checked.
    return isPlainObject(o.item) && nonEmpty(o.item.id) && nonEmpty(o.item.kind) ? { op: 'put', item: o.item as unknown as ChatItem } : undefined;
  }
  if (o.op === 'append') {
    const id = nonEmpty(o.id);
    const add = str(o.add);
    return id !== undefined && add !== undefined ? { op: 'append', id, add } : undefined;
  }
  return undefined;   // an op this build does not know
}

export function decodeClientFrame(input: unknown): ClientFrame | undefined {
  const o = body(input);
  if (!o) return undefined;
  switch (o.t) {
    case 'hello': {
      const v = int(o.v);
      const device = decodeDeviceInfo(o.device);
      return v !== undefined && device ? { t: 'hello', v, device } : undefined;
    }
    case 'req': {
      const id = uint(o.id);
      const ch = nonEmpty(o.ch);
      if (id === undefined || ch === undefined) return undefined;
      // An absent `a` is a no-argument call; a present non-array `a` is malformed and must not become one.
      if (o.a !== undefined && o.a !== null && !Array.isArray(o.a)) return undefined;
      const frame: Extract<ClientFrame, { t: 'req' }> = { t: 'req', id, ch: ch as IpcChannel, a: Array.isArray(o.a) ? o.a : [] };
      put(frame, 'msgId', nonEmpty(o.msgId));
      return frame;
    }
    case 'cancel': {
      const id = uint(o.id);
      return id !== undefined ? { t: 'cancel', id } : undefined;
    }
    case 'sub': {
      const frame: Extract<ClientFrame, { t: 'sub' }> = { t: 'sub', focus: nonEmpty(o.focus) ?? null };
      put(frame, 'also', strings(o.also));
      put(frame, 'cwds', strings(o.cwds));
      put(frame, 'terminals', strings(o.terminals));
      put(frame, 'lowData', typeof o.lowData === 'boolean' ? o.lowData : undefined);
      return frame;
    }
    case 'ack': {
      const bytes = uint(o.bytes);
      return bytes !== undefined ? { t: 'ack', bytes } : undefined;
    }
    case 'blobreq': {
      const ref = nonEmpty(o.ref);
      const offset = uint(o.offset) ?? 0;
      if (!ref) return undefined;
      const frame: Extract<ClientFrame, { t: 'blobreq' }> = { t: 'blobreq', ref, offset };
      const maxPx = int(o.maxPx);
      put(frame, 'maxPx', maxPx !== undefined && maxPx > 0 ? maxPx : undefined);
      return frame;
    }
    case 'termattach': {
      const terminalId = nonEmpty(o.terminalId);
      return terminalId ? { t: 'termattach', terminalId } : undefined;
    }
    case 'ping': {
      const n = uint(o.n);
      return n !== undefined ? { t: 'ping', n } : undefined;
    }
    default:
      return undefined;   // an unknown frame type: ignored, never fatal
  }
}

export function decodeHostFrame(input: unknown): HostFrame | undefined {
  const o = body(input);
  if (!o) return undefined;
  switch (o.t) {
    case 'welcome': {
      const v = int(o.v);
      if (v === undefined) return undefined;
      const frame: Extract<HostFrame, { t: 'welcome' }> = {
        t: 'welcome', v, appVersion: str(o.appVersion) ?? '', caps: normaliseCaps(o.caps), policy: decodePolicyView(o.policy, v),
      };
      put(frame, 'capsUntil', uint(o.capsUntil));
      return frame;
    }
    case 'res': {
      const id = uint(o.id);
      if (id === undefined || typeof o.ok !== 'boolean') return undefined;
      if (o.ok) {
        const frame: Extract<HostFrame, { t: 'res'; ok: true }> = { t: 'res', id, ok: true };
        if ('v' in o) frame.v = o.v;                                   // the handler's result, verbatim (undefined included)
        const part = Array.isArray(o.part) ? [uint(o.part[0]), uint(o.part[1])] : undefined;
        if (part && part[0] !== undefined && part[1] !== undefined) frame.part = [part[0], part[1]];
        return frame;
      }
      const e = body(o.e) ?? {};
      const frame: Extract<HostFrame, { t: 'res'; ok: false }> = { t: 'res', id, ok: false, e: { message: str(e.message) ?? 'The call failed.' } };
      const code = str(e.code);
      if (code !== undefined && ERROR_CODE_SET.has(code)) frame.e.code = code as RemoteErrorCode;
      return frame;
    }
    case 'ev': {
      const seq = uint(o.seq);
      const e = body(o.e);
      if (seq === undefined || !e || typeof e.type !== 'string') return undefined;
      // The event is kept even when its type is unknown, so `seq` accounting (gap detection) stays intact; the pipeline and the app
      // ignore what they do not know (isKnownEventType).
      return { t: 'ev', seq, e: e as unknown as MuxEvent };
    }
    case 'items': {
      const seq = uint(o.seq);
      const conversationId = nonEmpty(o.conversationId);
      if (seq === undefined || !conversationId) return undefined;
      const deltas = (Array.isArray(o.deltas) ? o.deltas : []).map(decodeDelta).filter((d): d is ItemDelta => d !== undefined);
      const frame: Extract<HostFrame, { t: 'items' }> = { t: 'items', seq, conversationId, deltas };
      put(frame, 'reset', o.reset === true ? true : undefined);
      put(frame, 'removedIds', strings(o.removedIds));
      put(frame, 'earlier', decodeEarlier(o.earlier));
      return frame;
    }
    case 'resync': {
      const conversationId = nonEmpty(o.conversationId);
      return conversationId ? { t: 'resync', conversationId } : undefined;
    }
    case 'blob': {
      const ref = nonEmpty(o.ref);
      const total = uint(o.total);
      const offset = uint(o.offset);
      const bytes = str(o.bytes);
      if (!ref || total === undefined || offset === undefined || bytes === undefined) return undefined;
      return { t: 'blob', ref, mediaType: str(o.mediaType) ?? 'application/octet-stream', total, offset, bytes, done: o.done === true };
    }
    case 'term': {
      const terminalId = nonEmpty(o.terminalId);
      if (!terminalId) return undefined;
      const frame: Extract<HostFrame, { t: 'term' }> = { t: 'term', terminalId };
      put(frame, 'snapshot', str(o.snapshot));
      put(frame, 'data', str(o.data));
      return frame;
    }
    case 'bye': {
      const reason = typeof o.reason === 'string' && (BYE_REASONS as readonly string[]).includes(o.reason) ? (o.reason as ByeReason) : 'other';
      const frame: Extract<HostFrame, { t: 'bye' }> = { t: 'bye', reason };
      put(frame, 'message', nonEmpty(o.message));
      return frame;
    }
    case 'pong': {
      const n = uint(o.n);
      return n !== undefined ? { t: 'pong', n } : undefined;
    }
    default:
      return undefined;
  }
}
