// One live connection to one paired device, on the Mac's side (docs/REMOTE.md §2.1–§2.5).
//
// The handshake is done by the time this exists: it is handed a `RecordChannel` and a socket, and from here on every byte in either
// direction is sealed. The parts of a connection that are the same at both ends — sealing and opening records, the window, the
// heartbeat and the idle close — live in `@protocol/session` and are driven identically here and by the headless probe. What is
// left in this file is the half that is genuinely the Mac's:
//
//   - the event pipeline (filter, coalesce, project, delta-encode) that turns `services.onEvent` into `ev` and `items` frames;
//   - the request path: the policy dispatch, the per-channel token buckets and the `msgId` replay;
//   - serving a blob ref;
//   - which lanes hold off while the window is full, and when to give up and ask for a resync instead.
//
// It holds no keys, makes no policy decisions (remote/dispatch.ts does) and never touches a service directly (the handlers do).
//
// Two things are worth reading before changing them:
//
//  1. **A record failure is fatal and silent.** A bad tag, a counter gap, a reorder or a body that is not JSON tears the connection
//     down with no detail on the wire (§2.2). There is nothing to negotiate: the peer either holds the keys or does not.
//  2. **Resumption is resync-always.** There is no replay buffer on either side, because append-deltas are per-connection state and
//     replaying them into a fresh connection corrupts the transcript. A device that reconnects cold-syncs through ordinary calls.

import { BLOB_CHUNK_BYTES, chunkAt } from '@protocol/blobs';
import { MAX_RES_CHARS, RES_CHUNK_CHARS, TERM_CHUNK_CHARS, chunkString } from '@protocol/frames';
import { EventCoalescer, FLUSH_PAUSED_MS, filterEvent, flushIntervalFor, type SessionItemsEvent, type Subscription } from '@protocol/coalesce';
import { DeltaEncoder } from '@protocol/deltas';
import {
  REMOTE_CLOSE, RESERVED_LANES, WINDOW_BYTES, YIELD_ORDER, isRemoteError, laneForEvent, laneForHostFrame, RemoteError,
  type ByeReason, type ClientFrame, type HostFrame, type Lane,
} from '@protocol/frames';
import {
  TokenBucket, closeCodeForBye, isSessionError, type RemoteSession as HostSession, type SessionClose,
} from '@protocol/session';
import { DEFAULT_TIMEOUT_MS, MAX_INFLIGHT_REQUESTS, REMOTE_RATE_LIMITS, buildPolicyView, capActive, timeoutFor } from '@protocol/policy';
import { projectAgentActivity, projectItems } from '@protocol/project';
import { PROTOCOL_SUPPORT, negotiateVersion } from '@protocol/version';
import { isIpcChannel } from '@protocol/channels';
import type { IpcChannel, ResultOf } from '@protocol/channels';
import type { RecordChannel } from '@protocol/crypto';
import type { MuxEvent } from '@shared/ipc';
import type { ChatItem } from '@shared/chat';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import type { RemoteCaps, RemoteDeviceInfo } from '@shared/models';
import type { RemoteDispatch } from './dispatch';
import type { RemoteBlobs } from './blobs';
import type { RemoteConnection } from './server';
import { deviceRef, errorClass, type RemoteLogger } from './log';

/** A stored idempotency result is replayed for this long, and at most this many are kept per device (REMOTE.md §2.3). */
export const MSGID_TTL_MS = 10 * 60_000;
export const MSGID_MAX_ENTRIES = 200;

/** How often the session's deadlines are checked. Nothing here needs to be precise; the deadlines are tens of seconds. */
export const TICK_INTERVAL_MS = 1_000;

/** Bytes the yielding lanes may hold between them before the Mac gives up and asks for a resync instead. */
const YIELD_QUEUE_BYTES = 512 * 1024;
/** A yielding lane stalled for longer than this is resynced rather than waited on (REMOTE.md §2.5). */
const YIELD_STALL_MS = 10_000;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A phone watches a handful of terminals, not a hundred: `termattach` names ids the Mac cannot check, so the list is bounded. */
const MAX_ATTACHED_TERMINALS = 16;

/** The order lanes come back in once an ack frees the window: the reverse of the order they gave way in. */
const RESUME_ORDER: readonly Lane[] = [...YIELD_ORDER].reverse();

/** The lanes each clock drains. The coalescer only ever holds these three (`laneForEvent`); a `resync` is drained beside the live one. */
const LIVE_LANES: readonly Lane[] = ['live'];
const STREAM_LANES: readonly Lane[] = ['bulk', 'term'];

type Res = { ok: true; value: unknown } | { ok: false; error: { message: string; code?: RemoteError['code'] } };

/**
 * `msgId -> result`, per device, across connections — which is the whole point: the socket dies exactly when the Wi-Fi flakes right
 * after a send, and without this a retry double-sends the message or double-answers a permission. The promise itself is cached, so
 * two copies of the same call arriving together run the handler once.
 */
export class MsgIdCache {
  private readonly entries = new Map<string, { at: number; result: Promise<Res> }>();

  constructor(private readonly now: () => number = Date.now, private readonly ttlMs = MSGID_TTL_MS, private readonly max = MSGID_MAX_ENTRIES) {}

  get(msgId: string): Promise<Res> | undefined {
    const hit = this.entries.get(msgId);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) {
      this.entries.delete(msgId);
      return undefined;
    }
    return hit.result;
  }

  set(msgId: string, result: Promise<Res>): void {
    this.entries.set(msgId, { at: this.now(), result });
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

/** What the policy needs to know about the device, read fresh on every frame. */
export interface RemoteSessionDeviceView {
  id: string;
  caps: RemoteCaps;
  capsUntil?: number;
}

export interface RemoteSessionOptions {
  conn: RemoteConnection;
  /** The transport pair from the finished handshake. */
  channel: RecordChannel;
  /** This connection's state machine, already through its prelude and handshake phases. */
  session: HostSession<HostFrame, ClientFrame>;
  appVersion: string;
  /** Read per frame, never captured: a capability expires mid-connection and a revocation must land on the next call. */
  device(): RemoteSessionDeviceView;
  dispatch: RemoteDispatch;
  /** `services.onEvent`. Returns an unsubscribe function. */
  onEvent(cb: (e: MuxEvent) => void): () => void;
  blobs: RemoteBlobs;
  msgIds: MsgIdCache;
  /** The phone introduced itself. The build string is worth recording; nothing else in the frame is trusted. */
  onHello?(info: RemoteDeviceInfo): void;
  /** Called once, when the socket has gone. The service starts the 90-second owner grace from here. */
  onClosed(code: number): void;
  log?: RemoteLogger;
  now?: () => number;
}

export class RemoteSession {
  private readonly o: RemoteSessionOptions;
  private readonly conn: RemoteConnection;
  private readonly session: HostSession<HostFrame, ClientFrame>;
  private readonly now: () => number;
  private readonly log: RemoteLogger;
  private readonly coalescer = new EventCoalescer();
  private readonly deltas = new DeltaEncoder();
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly inflight = new Map<number, { cancelled: boolean }>();
  /** What a yielding lane is holding, unsealed: a frame is sealed as it is written, so record counters stay in send order. */
  private readonly queued = new Map<Lane, HostFrame[]>();

  private unsubscribe: (() => void) | undefined;
  private sub: Subscription = { focus: null };
  private seq = 0;
  private queuedBytes = 0;
  private yieldingSince: number | undefined;
  private liveTimer: ReturnType<typeof setTimeout> | undefined;
  private streamTimer: ReturnType<typeof setTimeout> | undefined;
  /** Which clock owes a flush. Two flags rather than asking the coalescer: `event` is the hottest path in this file. */
  private livePending = false;
  private streamPending = false;
  /** Event types a real `services.onEvent` has already delivered on this connection: the greeting snapshot must not overtake one. */
  private readonly seenTypes = new Set<MuxEvent['type']>();
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  private greeted = false;
  private version: number = PROTOCOL_SUPPORT.version;
  private done = false;
  private backgrounded = false;

  constructor(o: RemoteSessionOptions) {
    this.o = o;
    this.conn = o.conn;
    this.session = o.session;
    this.now = o.now ?? Date.now;
    this.log = o.log ?? (() => undefined);

    this.session.established(o.channel, this.now());
    this.conn.onClose((code) => this.finish(code));
    this.conn.onMessage((bytes) => this.receive(bytes));
    this.tickTimer = setInterval(() => this.tick(), TICK_INTERVAL_MS);
    this.tickTimer.unref?.();
  }

  get deviceId(): string {
    return this.o.device().id;
  }

  get closed(): boolean {
    return this.done;
  }

  /** Closes politely: a `bye` with a reason the phone shows, then the socket. Used by quit, sleep, revoke and the master switch. */
  bye(reason: ByeReason, message?: string): void {
    if (this.done) return;
    this.send(message === undefined ? { t: 'bye', reason } : { t: 'bye', reason, message });
    // Revocation is the one `bye` the phone must be able to tell apart, because it wipes its secure store and its cache on it (§4.3);
    // quit, sleep, a policy change and a version mismatch are ordinary departures and the frame already said which.
    this.shutdown({ code: closeCodeForBye(reason), reason: reason === 'revoked' ? 'unauthorised' : 'going-away' });
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // Receiving
  // ---------------------------------------------------------------------------------------------------------------------------

  private receive(bytes: Uint8Array): void {
    if (this.done) return;
    let received;
    try {
      received = this.session.receive(bytes, this.now());
    } catch (e) {
      // A frame over the cap, a bad tag, a counter gap, a repeat, a rewind, a body that is not JSON: all of them mean this is not
      // the peer we handshook with, or that something is rewriting bytes in flight. There is nothing to say back.
      this.fail(e);
      return;
    }
    // A `ping` is answered by the state machine itself; the reply only has to be put on the wire.
    if (received.reply) this.send(received.reply as HostFrame);
    // An unknown frame type or a malformed envelope is ignored, never fatal: a newer phone may send something this build has no
    // opinion about (CLAUDE.md, lenient decoding).
    if (!received.frame) return;
    // An `ack` moved the window on inside the state machine: whatever a lane was holding may go now.
    if (received.frame.t === 'ack') this.drain();
    try {
      this.handle(received.frame);
    } catch (e) {
      console.error('[muxcode:remote] handling a frame failed', errorClass(e));
    }
  }

  private handle(frame: ClientFrame): void {
    switch (frame.t) {
      case 'hello':
        this.hello(frame.v, frame.device);
        return;
      case 'sub': {
        const before = flushIntervalFor('bulk', this.cadence());
        this.sub = { focus: frame.focus, ...(frame.also ? { also: frame.also } : {}), ...(frame.cwds ? { cwds: frame.cwds } : {}),
          ...(frame.terminals ? { terminals: frame.terminals } : {}), ...(frame.agents ? { agents: frame.agents } : {}),
          ...(frame.lowData !== undefined ? { lowData: frame.lowData } : {}) };
        // `lowData` doubles as the phone saying it is in the background: bulk and term then stop flushing entirely.
        this.backgrounded = frame.lowData === true;
        // A cadence change has to reach a clock that is already armed, or the first update after a session screen opens waits out the
        // interval the phone has just left behind — FLUSH_OTHER_MS where FLUSH_FOCUSED_MS was asked for, up to 875 ms late. Only ever
        // re-armed SHORTER, so a phone flipping focus cannot starve the stream by resetting the clock; and never flushed here, because
        // the phone's own `conversations.open` has not arrived yet. This also arms the stream clock again for a phone that has just
        // stopped being backgrounded. The live clock needs none of this: its interval does not depend on the focus.
        if (this.streamTimer && flushIntervalFor('bulk', this.cadence()) < before) {
          clearTimeout(this.streamTimer);
          this.streamTimer = undefined;
        }
        this.scheduleFlush();
        return;
      }
      case 'termattach': {
        // Streaming only. It does NOT grant ownership: the `terminalOwned` guard reads the handler scope, which only `terminal:open`
        // writes, so a phone cannot attach its way into another window's pty. Nothing streams at all without `shell` (`streamable`),
        // and the list is bounded so a phone cannot grow it without limit by attaching ids that do not exist.
        const terminals = new Set(this.sub.terminals ?? []);
        terminals.add(frame.terminalId);
        this.sub = { ...this.sub, terminals: [...terminals].slice(-MAX_ATTACHED_TERMINALS) };
        return;
      }
      case 'req':
        void this.request(frame);
        return;
      case 'cancel': {
        // `cancel` suppresses delivery on both sides and nothing more: the handlers have no cancellation today (§2.3).
        const pending = this.inflight.get(frame.id);
        if (pending) pending.cancelled = true;
        return;
      }
      case 'blobreq':
        void this.blob(frame.ref, frame.offset);
        return;
      case 'ack':
      case 'ping':
      case 'pong':
        return;                                   // the state machine owns the window and the heartbeat
      default: {
        const never: never = frame;
        void never;
      }
    }
  }

  private hello(v: number, info: RemoteDeviceInfo): void {
    if (this.greeted) return;                     // a second `hello` is noise, not a renegotiation
    const negotiated = negotiateVersion(v, PROTOCOL_SUPPORT, 'host');
    if (!negotiated.ok) {
      this.bye('version', negotiated.message);
      return;
    }
    this.greeted = true;
    this.version = negotiated.version;
    // The name and platform come from the registry — what the owner confirmed at pairing — and never from this frame. Only the
    // build string is taken from the phone, and only to show beside the device.
    this.o.onHello?.(info);
    const device = this.o.device();
    const welcome: HostFrame = {
      t: 'welcome', v: this.version, appVersion: this.o.appVersion, caps: device.caps, policy: buildPolicyView(this.version),
    };
    if (device.capsUntil !== undefined) welcome.capsUntil = device.capsUntil;
    this.send(welcome);

    // Events start only once the phone has been greeted: anything before that would be sent to a client that has not agreed a
    // version, and a cold sync is the phone's own first move anyway (§2.5).
    this.unsubscribe = this.o.onEvent((e) => this.event(e));
    void this.greeting();
  }

  /**
   * The greeting snapshot: one live-lane reading of the four lists, sent straight after `welcome` (REMOTE.md §2.4 step 2, §2.5).
   *
   * A cold sync is still the phone's own first move — this is the floor under it. Every list screen on the phone is a projection of
   * *change* events, so a phone whose cold sync did not run shows nothing at all against a Mac that is merely quiet. That is not
   * hypothetical: the shipped phone build drops its own `welcome` signal before the cold sync can be started from it, and no cadence
   * makes an event that was never sent arrive sooner. These are the four calls with an event the phone already applies, all four
   * `allow` in REMOTE_POLICY, so it costs one extra ~1 KB live frame per connection and nothing on the wire is new. `app.getInfo` is
   * deliberately absent: it has no event, and what it carries gates a control rather than decorates one.
   *
   * A snapshot is dropped when a real event of that type has already gone into the coalescer. `projects:summaries` awaits a real
   * `git status`, so it can resolve after a change that happened while it ran — and the live lane replaces by type, so an unguarded
   * snapshot would overwrite the newer reading with its own older one and leave the phone showing the pre-change phase.
   */
  private async greeting(): Promise<void> {
    const ask = async <C extends IpcChannel>(ch: C, wrap: (v: ResultOf<C>) => MuxEvent): Promise<void> => {
      try {
        const value = (await this.o.dispatch({ ch, args: [] })) as ResultOf<C> | undefined;
        if (this.done || value === undefined) return;
        const e = wrap(value);
        if (this.seenTypes.has(e.type)) return;   // the Mac has already told this phone, and that reading is newer than ours
        this.event(e);
      } catch {
        // A service that is not ready, or a policy that said no: the phone's own cold sync is still there to ask again.
      }
    };
    await Promise.all([
      ask('accounts:list', (accounts) => ({ type: 'accounts.changed', accounts })),
      ask('projects:list', (projects) => ({ type: 'projects.changed', projects })),
      ask('usage:getAll', (states) => ({ type: 'usage.changed', states })),
      ask('projects:summaries', (summaries) => ({ type: 'summaries.changed', summaries })),
    ]);
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // The request path
  // ---------------------------------------------------------------------------------------------------------------------------

  private async request(frame: Extract<ClientFrame, { t: 'req' }>): Promise<void> {
    const entry = { cancelled: false };
    if (this.inflight.size >= MAX_INFLIGHT_REQUESTS) {
      this.refuse(frame.id, new RemoteError('TOO_BUSY', 'Your Mac is already working on several requests from this device.'));
      return;
    }
    if (isIpcChannel(frame.ch) && !this.takeToken(frame.ch)) {
      this.refuse(frame.id, new RemoteError('RATE_LIMITED', 'That is happening too often. Try again in a moment.'));
      return;
    }
    this.inflight.set(frame.id, entry);

    const run = async (): Promise<Res> => {
      try {
        return { ok: true, value: await this.o.dispatch({ ch: frame.ch, args: frame.a }) };
      } catch (e) {
        const error = isRemoteError(e) ? e : new RemoteError('HANDLER_ERROR', e instanceof Error ? e.message : String(e));
        return { ok: false, error: error.toFrameError() };
      }
    };

    // Idempotency: a repeated `msgId` replays the stored result instead of re-executing. Decisive for send, respondPermission,
    // continueOn, create, archive, commit and write, because a retry after a flaky socket must not double-send (§2.3).
    let work: Promise<Res>;
    if (frame.msgId !== undefined) {
      const stored = this.o.msgIds.get(frame.msgId);
      work = stored ?? run();
      if (!stored) this.o.msgIds.set(frame.msgId, work);
    } else {
      work = run();
    }

    const timeout = isIpcChannel(frame.ch) ? timeoutFor(frame.ch) : DEFAULT_TIMEOUT_MS;
    let result: Res;
    try {
      result = await withTimeout(work, timeout);
    } catch {
      result = { ok: false, error: { message: 'Your Mac did not answer in time.', code: 'TIMEOUT' } };
    }
    this.inflight.delete(frame.id);
    if (entry.cancelled || this.done) return;
    if (!result.ok) {
      this.send({ t: 'res', id: frame.id, ok: false, e: result.error });
      return;
    }
    this.reply(frame, result.value);
  }

  /**
   * A reply, projected and — when it is too big for one frame — cut into `part`s.
   *
   * Two things make this more than `send({t:'res'})`. A transcript page carries the same items an event does, so it gets the same
   * trimming and the same `muxblob://` rewriting, or the phone would receive megabytes through the one path that never trimmed
   * anything. And that page is the frame most likely to meet the cap, which is enforced *after* sealing — an oversized reply would
   * be refused at the sender and leave the phone waiting for an answer that can never come, so it travels in slices instead.
   */
  private reply(frame: Extract<ClientFrame, { t: 'req' }>, value: unknown): void {
    const projected = this.projectResult(frame.ch, value);
    const json = JSON.stringify(projected.value);
    // `undefined` has no JSON: it is a real result for a handler that returns nothing, and it travels as a `res` with no `v`.
    if (json === undefined || json.length <= RES_CHUNK_CHARS) {
      if (projected.conversationId) this.deltas.forget(projected.conversationId);
      this.send({ t: 'res', id: frame.id, ok: true, ...(json === undefined ? {} : { v: projected.value }) });
      return;
    }
    if (json.length > MAX_RES_CHARS) {
      this.send({ t: 'res', id: frame.id, ok: false, e: { message: 'That answer was too large to send to a phone.', code: 'RESULT_TOO_LARGE' } });
      return;
    }
    const parts = chunkString(json, RES_CHUNK_CHARS);
    // The phone rebuilds this page from the slices, so whatever the encoder remembered about the old one is worthless: forget it,
    // or the next append would be computed against text the phone has just replaced and the two transcripts would drift.
    if (projected.conversationId) this.deltas.forget(projected.conversationId);
    parts.forEach((part, index) => this.send({ t: 'res', id: frame.id, ok: true, v: part, part: [index, parts.length] }));
  }

  /**
   * Transcript-bearing replies get the projection events get. The conversation id comes back with it because a fresh page also
   * invalidates the delta memo for that conversation.
   */
  private projectResult(ch: string, value: unknown): { value: unknown; conversationId?: string } {
    const project = (items: ChatItem[]): ChatItem[] =>
      projectItems(items, { imageRef: this.o.blobs.imageRef, keep: (k) => void this.o.blobs.keep(k.value) });
    const conversationId = typeof (value as { conversationId?: unknown })?.conversationId === 'string'
      ? (value as { conversationId: string }).conversationId
      : undefined;
    // §5.8f: the watch's seed without the desktop's page pictures and file lines (an array, so before the record check below).
    if (ch === 'conversations:watchAgents' && Array.isArray(value)) return { value: projectAgentActivity(value as AgentActivity[]) };
    // An agent's own transcript is items like any page: trimmed, its images made blob refs — and a computer screenshot an agent took is
    // removed, like the lead's (ARCHITECTURE §5.21: no picture of the Mac ever reaches a phone).
    if (ch === 'conversations:agentTranscript' && Array.isArray(value)) return { value: project(value as ChatItem[]) };
    if (!isRecord(value)) return { value };
    if (ch === 'conversations:open' || ch === 'conversations:loadEarlier') {
      const items = Array.isArray(value.items) ? project(value.items as ChatItem[]) : value.items;
      return { value: { ...value, items }, ...(conversationId ? { conversationId } : {}) };
    }
    return { value };
  }

  private refuse(id: number, error: RemoteError): void {
    this.send({ t: 'res', id, ok: false, e: error.toFrameError() });
  }

  /** The per-channel token buckets of §2.3, so a buggy phone cannot wedge the app. A channel with no limit is unmetered. */
  private takeToken(ch: IpcChannel): boolean {
    const limit = REMOTE_RATE_LIMITS[ch];
    if (!limit) return true;
    let bucket = this.buckets.get(ch);
    if (!bucket) {
      bucket = new TokenBucket({ perSecond: limit.perSecond, burst: limit.burst, now: this.now });
      this.buckets.set(ch, bucket);
    }
    return bucket.take();
  }

  private async blob(ref: string, offset: number): Promise<void> {
    const body = await this.o.blobs.read(ref);
    if (this.done) return;
    if (!body) return;                            // an unknown ref: the phone keeps the trimmed text it already has
    const chunk = chunkAt(body.bytes.length, offset, BLOB_CHUNK_BYTES);
    if (!chunk) return;
    const slice = body.bytes.subarray(chunk.offset, chunk.offset + chunk.length);
    this.send({
      t: 'blob', ref, mediaType: body.mediaType, total: body.bytes.length, offset: chunk.offset,
      bytes: base64(slice), done: chunk.done,
    });
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // The event pipeline
  // ---------------------------------------------------------------------------------------------------------------------------

  private event(e: MuxEvent): void {
    if (this.done || !this.greeted) return;
    const filtered = filterEvent(e, this.streamable());
    if (!filtered) return;
    // §5.8f: a phone never gets the desktop's page pictures or a Read's lines from disk.
    const kept: MuxEvent = filtered.type === 'session.agentActivity' ? { ...filtered, agents: projectAgentActivity(filtered.agents) } : filtered;
    this.seenTypes.add(kept.type);
    this.coalescer.add(kept);
    if (laneForEvent(kept) === 'live') this.livePending = true;
    else this.streamPending = true;
    // `add` can raise a resync for a bulk event, and a resync rides the live clock: it says "re-open it", which must not wait behind
    // the transcript it invalidates.
    if (this.coalescer.resyncsPending) this.livePending = true;
    this.scheduleFlush();
  }

  /**
   * The subscription as it stands *now*. A subscription is a request, not a grant: the phone names the terminals it wants and the
   * capability decides whether any of them stream. `shell` is read per event rather than captured, so switching Terminals off in
   * Settings — or the eight hours simply running out — stops the bytes on the next one, instead of leaving a pty talking to a phone
   * the owner has already disarmed (docs/REMOTE.md §3.4).
   */
  private streamable(): Subscription {
    if (!this.sub.terminals?.length) return this.sub;
    return capActive(this.o.device(), 'shell', this.now()) ? this.sub : { ...this.sub, terminals: [] };
  }

  /** What the cadence depends on, read fresh: the focus, the phone's own background flag, and how full the window is. */
  private cadence(): { focused: boolean; backgrounded: boolean; strained: boolean } {
    return {
      focused: this.sub.focus !== null,
      backgrounded: this.backgrounded,
      strained: this.session.unacked + this.queuedBytes > WINDOW_BYTES / 2,
    };
  }

  /**
   * Two clocks, one per urgency (REMOTE.md §2.4 step 2). The `live` lane is small state — `session.state`, `summaries.changed`,
   * `usage.changed`, a `notice` — and it is what every badge, the Sessions list and the Approvals inbox are drawn from, so it runs at
   * FLUSH_LIVE_MS whatever the phone has on screen. `bulk` and `term` keep the cadence they had: 125 ms on the focused conversation,
   * 1 s elsewhere, held entirely while the phone says it is backgrounded.
   *
   * This used to be one timer for the whole device, chosen by whether anything was focused, and that was wrong about which traffic
   * the slow cadence was catching: `summaries.changed` IS the badge-and-list frame, and the one screen with nothing focused is the
   * one screen where the owner is watching status — so a phone's status went out at the slowest cadence in the pipeline at exactly
   * the wrong moment. The live lane is safe to release early because it is already exempt from the window (`RESERVED_LANES`), so
   * nothing it sends was waiting on credit, and every event on it is rate-limited at its source, so nothing it sends arrives oftener.
   *
   * Neither clock is armed unless its own lanes have something pending, so an idle link schedules nothing and wakes no radio.
   */
  private scheduleFlush(): void {
    if (this.done) return;
    const o = this.cadence();
    if (this.livePending && !this.liveTimer) {
      this.liveTimer = setTimeout(() => this.flushLive(), flushIntervalFor('live', o));
      this.liveTimer.unref?.();
    }
    // Backgrounded: bulk and term do not flush at all. No timer is armed and nothing is re-queued — they stay in the coalescer and
    // merge with whatever arrives next, so a phone that comes back gets one update rather than a minute of history. They are no
    // longer flushed-then-re-added, which is also why a merged `session.items` set can no longer re-trip MAX_PENDING_ITEMS on the way
    // back in and ask for a resync nothing needed.
    const wait = flushIntervalFor('bulk', o);
    if (this.streamPending && !this.streamTimer && wait !== FLUSH_PAUSED_MS) {
      this.streamTimer = setTimeout(() => this.flushStream(), wait);
      this.streamTimer.unref?.();
    }
  }

  private flushLive(): void {
    this.liveTimer = undefined;
    this.livePending = false;
    if (this.done) return;
    // A resync cannot overtake anything it should not: the coalescer discarded that conversation's pending items in the same
    // operation that raised it, and drops further ones while it is owed.
    for (const conversationId of this.coalescer.takeResyncs()) {
      this.deltas.forget(conversationId);
      this.send({ t: 'resync', conversationId });
    }
    for (const e of this.coalescer.flush(LIVE_LANES)) this.send({ t: 'ev', seq: this.seq++, e });
  }

  private flushStream(): void {
    this.streamTimer = undefined;
    this.streamPending = false;
    if (this.done) return;
    for (const e of this.coalescer.flush(STREAM_LANES)) {
      if (e.type === 'session.items') this.sendItems(e);
      else if (e.type === 'terminal.data' && e.data.length > TERM_CHUNK_CHARS) this.sendTerminal(e);
      else this.send({ t: 'ev', seq: this.seq++, e });
    }
  }

  /**
   * A coalesced terminal burst can outgrow a frame — `htop` on a wide window is tens of kilobytes a second, and the coalescer joins
   * what arrives between flushes. Terminal output is a byte stream the phone feeds to its emulator as it lands, so a burst split at
   * an arbitrary point renders exactly as an unsplit one; dropping it, which is what an over-cap frame would otherwise do, makes
   * output vanish with nothing said (docs/REMOTE.md §2.4).
   */
  private sendTerminal(e: Extract<MuxEvent, { type: 'terminal.data' }>): void {
    for (const data of chunkString(e.data, TERM_CHUNK_CHARS)) this.send({ t: 'ev', seq: this.seq++, e: { ...e, data } });
  }

  private sendItems(e: SessionItemsEvent): void {
    // Project first (trim tool results, rewrite images to refs), then delta-encode: the encoder must remember what was actually
    // sent, not what the desktop holds, or an append would be computed against text the phone never saw.
    const projected: SessionItemsEvent = {
      ...e,
      items: projectItems(e.items, { imageRef: this.o.blobs.imageRef, keep: (k) => void this.o.blobs.keep(k.value) }),
    };
    const body = this.deltas.encode(projected);
    this.send({ t: 'items', seq: this.seq++, ...body });
  }

  // ---------------------------------------------------------------------------------------------------------------------------
  // Sending and backpressure
  // ---------------------------------------------------------------------------------------------------------------------------

  /**
   * `ctrl`, `rpc` and `live` may spend the reserve and therefore never yield — a permission request and its answer queueing behind
   * transcript bytes is exactly what makes approving a command feel unsafe. The rest hold off while the window is full, in
   * `YIELD_ORDER` (§2.5); `canSend` is what encodes that order, because the reserved lanes get a larger limit than the others.
   */
  private send(frame: HostFrame): void {
    if (this.done) return;
    const lane = laneForHostFrame(frame);
    const holding = (this.queued.get(lane)?.length ?? 0) > 0;
    if (!RESERVED_LANES.includes(lane) && (holding || !this.session.canSend(lane))) {
      this.enqueue(lane, frame);
      return;
    }
    this.write(lane, frame);
  }

  private write(lane: Lane, frame: HostFrame): void {
    try {
      this.conn.send(this.session.send(frame, lane));
    } catch (e) {
      // Our own frame over the cap, which only a pathological transcript can do: dropping it beats tearing the connection down, and
      // a resync puts the phone right.
      if (isSessionError(e) && e.close.reason === 'frame-too-large') {
        if (frame.t === 'items') {
          // The phone never saw these items, so what the encoder remembers about them is wrong: forget it before asking for a
          // resync, or the appends that follow would be computed against text that was dropped on the floor.
          this.deltas.forget(frame.conversationId);
          this.send({ t: 'resync', conversationId: frame.conversationId });
        }
        return;
      }
      this.fail(e);
    }
  }

  private enqueue(lane: Lane, frame: HostFrame): void {
    this.yieldingSince ??= this.now();
    const list = this.queued.get(lane) ?? [];
    list.push(frame);
    this.queued.set(lane, list);
    // An estimate, not the sealed size: the frame is not sealed until it is written. It only has to bound the queue.
    this.queuedBytes += estimateBytes(frame);
    const stalled = this.now() - (this.yieldingSince ?? this.now()) > YIELD_STALL_MS;
    if (this.queuedBytes <= YIELD_QUEUE_BYTES && !stalled) return;
    this.giveUp();
  }

  /**
   * The queue is past its cap, or a lane has stalled: stop holding bytes and ask the phone to re-open, because
   * `conversations.open` is always authoritative. Terminal and blob frames are simply dropped — a reattach sends a snapshot, and a
   * blob is refetched by a ref that is a content hash.
   */
  private giveUp(): void {
    const conversations = new Set<string>();
    for (const list of this.queued.values()) {
      for (const frame of list) if (frame.t === 'items') conversations.add(frame.conversationId);
    }
    this.queued.clear();
    this.queuedBytes = 0;
    this.yieldingSince = undefined;
    for (const conversationId of conversations) {
      this.deltas.forget(conversationId);
      this.send({ t: 'resync', conversationId });
    }
  }

  /** An ack freed some window: lanes come back in the reverse of the order they gave way in, so `bulk` resumes before `blob`. */
  private drain(): void {
    if (this.queuedBytes === 0) return;
    for (const lane of RESUME_ORDER) {
      const list = this.queued.get(lane);
      while (list && list.length > 0 && this.session.canSend(lane)) {
        const frame = list.shift()!;
        this.queuedBytes = Math.max(0, this.queuedBytes - estimateBytes(frame));
        this.write(lane, frame);
      }
      if (list && list.length === 0) this.queued.delete(lane);
    }
    if (this.queued.size === 0) {
      this.queuedBytes = 0;
      this.yieldingSince = undefined;
    }
  }

  // ---------------------------------------------------------------------------------------------------------------------------

  /**
   * The one place a deadline fires: the app-level ping inside the sealed channel, and the Mac's own idle close. The ping is not
   * redundant with the WebSocket ping the listener sends — it is what detects a peer that holds the socket open while frames stop
   * arriving, a proxy on a hostile access point or a wedged radio (§2.2).
   */
  private tick(): void {
    if (this.done) return;
    const action = this.session.tick(this.now());
    if (action.ping) this.send({ t: 'ping', n: action.ping.n });
    if (action.close) this.shutdown(action.close);
  }

  private fail(e: unknown): void {
    const close: SessionClose = isSessionError(e) ? e.close : { code: REMOTE_CLOSE.HANDSHAKE, reason: 'channel' };
    this.log({
      at: this.now(), event: 'session-closed', device: deviceRef(this.deviceId), code: close.code, error: errorClass(e),
      frames: this.session.stats.framesIn, bytes: this.session.stats.bytesOut,
    });
    this.shutdown(close);
  }

  private shutdown(close: SessionClose): void {
    if (this.done) return;
    this.session.close(close.code, close.reason);
    this.conn.close(close.code);
    this.finish(close.code);
  }

  private finish(code: number): void {
    if (this.done) return;
    this.done = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.liveTimer) clearTimeout(this.liveTimer);
    if (this.streamTimer) clearTimeout(this.streamTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.liveTimer = undefined;
    this.streamTimer = undefined;
    this.tickTimer = undefined;
    this.coalescer.clear();
    this.deltas.clear();
    this.queued.clear();
    this.queuedBytes = 0;
    this.o.blobs.clear();
    this.o.onClosed(code);
  }
}

/** The policy's per-channel timeout. The handlers have no cancellation, so the work continues; only the reply is dropped (§2.3). */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    timer.unref?.();
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Roughly what a queued frame will cost on the wire. Only the queue's own cap depends on it, so JSON's length is close enough. */
function estimateBytes(frame: HostFrame): number {
  try {
    return JSON.stringify(frame).length;
  } catch {
    return 1024;
  }
}

/** Blob chunks travel as base64 inside a JSON frame; the record layer's DEFLATE takes most of that expansion back. */
function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}
