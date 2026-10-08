// The frames that cross the link (docs/REMOTE.md §2.1), and their lenient codec. Pure TS.
//
// Decoding is lenient, as everywhere else in this repo (CLAUDE.md, TF 5.3): an unknown frame type, an unknown MuxEvent type and an
// unknown field are ignored, never fatal, so a newer peer can add a frame or a field without tearing the connection down. Three
// deliberate exceptions, all because silence would be worse than an error:
//   - a `req` whose `a` is present but not an array is dropped rather than turned into a no-argument call;
//   - a `res` whose `part` is present but malformed is dropped rather than read as a whole reply, because half a transcript page
//     accepted as the whole one is a corrupt transcript rather than a failed call;
//   - `req.ch` is NOT validated here, so an unknown channel reaches the dispatch and is answered with UNKNOWN_CHANNEL instead of
//     leaving the phone waiting for a reply that will never come.
// Envelope fields are rebuilt from known keys, so an unknown field cannot ride along into a handler argument. Payload bodies
// (`req.a`, `res.v`, `ev.e`, a ChatItem) are passed through verbatim: they are the contract's own values, and the delta codec's
// byte-identity depends on them arriving unchanged.

import type { ChatItem } from '@shared/chat';
import type { EarlierHistory, MuxEvent } from '@shared/ipc';
import type {
  RemoteDeviceInfo, RemoteDeviceView, RemotePairingInvite, RemotePairingState, RemoteState,
} from '@shared/models';
import type { IpcChannel } from './channels';
import { type GuardId, type PolicyView, type RemoteCap, type RemoteCaps, decodePolicyView, normaliseCaps } from './policy';

export type { GuardId, PolicyView, RemoteCap, RemoteCaps };
/**
 * The device and listener view types. They are declared in `@shared/models` because the desktop's own `remote` IPC group returns
 * them too and `packages/shared` may not import this package; they are re-exported here because a view is part of the wire
 * contract and the phone reaches everything else through `@protocol/frames`.
 */
export type { RemoteDeviceInfo, RemoteDeviceView, RemotePairingInvite, RemotePairingState, RemoteState };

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
 * The application-level ping inside the encrypted channel, so a peer that holds the socket open while frames stop arriving — a
 * proxy on a hostile access point, or a wedged radio — is detected (docs/REMOTE.md §2.2). It sits inside the sealed channel, which
 * is what makes it different from the WebSocket ping the listener also sends every WS_PING_INTERVAL_MS.
 *
 * Both sides may send it and both must answer: a wedged link is equally invisible from either end, and a host that could only
 * answer would be relying on the phone noticing first.
 */
export const PING_INTERVAL_MS = 25_000;
/** No pong within this long after a ping means the connection is gone, whatever the socket says. */
export const PING_TIMEOUT_MS = 15_000;
/** The transport-level WebSocket ping. Cheaper than the app-level one and it also keeps a NAT entry warm. */
export const WS_PING_INTERVAL_MS = 20_000;
/** Silence for this long closes the socket with IDLE, so the close code is ours and diagnosable. */
export const IDLE_TIMEOUT_MS = 60_000;

/** The listener's frame cap. The largest legitimate frame is a blob chunk plus its envelope. */
export const MAX_FRAME_BYTES = 160 * 1024;
/** No MuxApi method takes more arguments than this; a longer `a` is a malformed call. */
export const MAX_REQ_ARGS = 6;

/**
 * A `res` whose result is longer than this travels as several frames, each carrying one slice of the result's JSON in `v` and its
 * position in `part` (docs/REMOTE.md §2.3). The cold sync's `conversations.open` returns a whole transcript page, so `res` is the
 * frame most likely to meet the cap — and the cap is enforced *after* sealing, so an oversized reply would otherwise be refused at
 * the sender and leave the phone waiting for an answer that can never arrive. A blob chunk's 64 KB, which leaves the cap room for
 * JSON's own escaping on top.
 */
export const RES_CHUNK_CHARS = 64 * 1024;

/**
 * The ceiling on one reply, whole: what the Mac refuses to chunk and what the phone refuses to reassemble. A projected page of 300
 * items is a couple of megabytes at the very worst (project.ts caps every item it sends), so past this is a bug at one end or the
 * other — and it is refused in the open rather than buffered into a phone's memory.
 */
export const MAX_RES_CHARS = 8 * 1024 * 1024;

/**
 * A merged terminal burst is cut into pieces this long rather than built into one frame over the cap. Terminal output is a byte
 * stream and the phone feeds each `terminal.data` to its emulator as it arrives, so a stream split at an arbitrary point renders
 * exactly as an unsplit one does; dropping the frame instead makes the output vanish with nothing said, which is the one thing a
 * terminal must not do (docs/REMOTE.md §2.4).
 *
 * A quarter of a `res` chunk, because JSON writes a control byte as `` — six characters for one — and escape-dense output is
 * precisely what a terminal produces.
 */
export const TERM_CHUNK_CHARS = 16 * 1024;

/**
 * The close codes the Mac uses (docs/REMOTE.md §2.2). They are in the application range (4000-4999) so they are all ours and all
 * diagnosable: a phone can tell "the Mac does not know this key" from "the Mac went quiet" without a message body.
 *
 * There is deliberately no `4404 peer absent` and no `peer_online` hint: with no third party to ask, a refused TCP connect already
 * means the Mac is not listening and a timeout already means it is not on this network.
 *
 * Note what is NOT distinguished: `UNAUTHORISED` covers an unknown static key and a revoked one alike, so a port scanner learns
 * that a port is open and nothing else (§1.1).
 */
export const REMOTE_CLOSE = {
  /** The handshake failed, or a socket asked to pair while no pairing window was open. */
  HANDSHAKE: 4401,
  /** An unknown or revoked static key — the same code for both, on purpose. Also the close on Revoke. */
  UNAUTHORISED: 4403,
  /** Nothing arrived for IDLE_TIMEOUT_MS. */
  IDLE: 4408,
  /** A frame above MAX_FRAME_BYTES, or a record this build could not open. */
  TOO_LARGE: 4413,
  /** Too many connections or pairing attempts from one source address. */
  RATE_LIMITED: 4429,
  /** The Mac is going away for an ordinary reason (quit, sleep, remote access switched off); a `bye` frame said which. */
  GOING_AWAY: 4400,
} as const;

export type RemoteCloseCode = (typeof REMOTE_CLOSE)[keyof typeof REMOTE_CLOSE];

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
  | 'RESULT_TOO_LARGE'  // a reply past MAX_RES_CHARS: past chunking, and a bug at one end rather than a page to buffer
  | 'HANDLER_ERROR';    // the handler itself threw; its message is passed through as the desktop shows it

export const REMOTE_ERROR_CODES = [
  'UNKNOWN_CHANNEL', 'BAD_ARGS', 'REMOTE_DENIED', 'NEEDS_CAP', 'NOT_OWNER', 'RATE_LIMITED', 'TOO_BUSY',
  'TIMEOUT', 'CANCELLED', 'UNKNOWN_BLOB', 'BLOB_TOO_LARGE', 'RESULT_TOO_LARGE', 'HANDLER_ERROR',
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
 * True for a RemoteError, without `instanceof`: main, the phone and the probe may each hold their own copy of this module,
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
  /** conversations whose live agent activity this device shows (session.agentActivity; it also calls conversations:watchAgents). */
  agents?: string[];
  /** Cellular-saving mode: state and text only, no terminal bytes, no background task churn, no activity feed. */
  lowData?: boolean;
}

export type ClientFrame =
  | { t: 'hello'; v: number; device: RemoteDeviceInfo }
  | { t: 'req'; id: number; ch: IpcChannel; a: unknown[]; msgId?: string }
  | { t: 'cancel'; id: number }
  | ({ t: 'sub' } & SubscriptionFrame)
  | { t: 'ack'; bytes: number }
  | { t: 'blobreq'; ref: string; offset: number; maxPx?: number }
  | { t: 'termattach'; terminalId: string }
  | { t: 'ping'; n: number }
  | { t: 'pong'; n: number };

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

/**
 * `part` is `[index, total]` on a reply too large for one frame: `v` is then the `index`-th slice of the result's JSON **as a
 * string**, the slices arrive in order on the one ordered channel, and the caller joins them and parses the result when the last
 * one lands (client.ts). A reply that fits carries its value in `v` as it always did and no `part` at all.
 */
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
  | { t: 'ping'; n: number }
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
  'session.items', 'session.state', 'session.background', 'session.agentActivity', 'conversation.updated',
  'usage.changed', 'accounts.changed', 'login.changed',
  'terminal.data', 'terminal.exit', 'terminal.limit', 'terminal.typedIn',
  'notice', 'activity.added', 'routines.changed',
  'browser.profiles', 'browser.status', 'browser.view', 'browser.frame', 'browser.cursor', 'browser.favicon', 'browser.activity',
  'git.changed', 'summaries.changed', 'projects.changed', 'remote.state', 'computer.state', 'menu', 'session.open', 'routines.open',
  'windows.changed', 'window.navigate', 'window.quitRefused', 'settings.changed',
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
    case 'session.agentActivity':
    case 'activity.added':
      return 'bulk';
    case 'terminal.data':
    case 'terminal.exit':
    case 'terminal.limit':
    case 'terminal.typedIn':
      return 'term';
    default:
      return 'live';
  }
}

export function laneForHostFrame(f: HostFrame): Lane {
  switch (f.t) {
    case 'welcome':
    case 'bye':
    case 'ping':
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

/**
 * `text` in pieces of at most `maxChars`, joined back by simple concatenation. Both things that outgrow a frame use it: a chunked
 * `res` (RES_CHUNK_CHARS) and a terminal burst (TERM_CHUNK_CHARS).
 *
 * The one subtlety is the surrogate pair. Splitting between the two halves of one would put a lone surrogate in a frame, and a lone
 * surrogate does not survive UTF-8 encoding — half an emoji would arrive as a replacement character instead of being joined back up
 * — so a split that would land inside a pair moves back by one.
 */
export function chunkString(text: string, maxChars: number): string[] {
  const size = Math.max(1, Math.floor(maxChars));
  if (text.length <= size) return [text];
  const out: string[] = [];
  for (let at = 0; at < text.length; ) {
    let end = Math.min(at + size, text.length);
    const last = text.charCodeAt(end - 1);
    // A high surrogate at the end of a piece: keep it with the low one that follows, unless moving back would make no progress.
    if (end < text.length && last >= 0xd800 && last <= 0xdbff && end - 1 > at) end -= 1;
    out.push(text.slice(at, end));
    at = end;
  }
  return out;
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
      put(frame, 'agents', strings(o.agents));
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
    case 'pong': {
      const n = uint(o.n);
      return n !== undefined ? { t: 'pong', n } : undefined;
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
    case 'ping': {
      const n = uint(o.n);
      return n !== undefined ? { t: 'ping', n } : undefined;
    }
    case 'pong': {
      const n = uint(o.n);
      return n !== undefined ? { t: 'pong', n } : undefined;
    }
    default:
      return undefined;
  }
}
