// The caller's half of the contract: a `MuxHandlers` object whose every method is a `req` frame (docs/REMOTE.md §2.1, §2.3). Pure TS.
//
// One method per IPC_CHANNELS entry, built with a Proxy, so the phone calls `mux.conversations.open(id, { limit: 60 })` with the
// desktop's own argument and result types and a new MuxApi method is remotely callable the day it lands. There is no per-method
// code on either side and no second schema to keep in step — which is the whole reason mobile screens can read like renderer
// screens (docs/REMOTE.md §2.1, §3.1).
//
// What lives here is everything that is true of a call whatever carries it: correlation by `id`, the in-flight cap, the
// per-channel timeout from the policy table, cancellation, and lenient decoding of whatever comes back. What does NOT live here is
// anything that needs a socket — the handshake, the record layer, the event pipeline, reconnection and the cold sync are the
// session's business (session.ts), and the transport below is the only seam between them.

import { IPC_CHANNELS, splitChannel } from './channels';
import type { IpcChannel, MuxHandlers } from './channels';
import { RemoteError, decodeHostFrame } from './frames';
import type { ClientFrame, HostFrame } from './frames';
import { MAX_INFLIGHT_REQUESTS, timeoutFor } from './policy';

// ---------------------------------------------------------------------------------------------------------------------------------
// The transport seam
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * Everything this module needs from whatever carries the frames: a sealed WebSocket in the app, an in-process loopback in the
 * Phase 0 tests, a pair of arrays in a unit test. Deliberately three optional-ish members and no lifecycle of its own — a
 * transport that reconnects, resumes or re-handshakes is a *new* mux, because append-deltas and request ids are per-connection
 * state and replaying them into a fresh connection corrupts the transcript (docs/REMOTE.md §2.5).
 */
export interface RemoteTransport {
  /** Hands one frame to the wire. Throwing rejects the call that produced it and nothing else. */
  send(frame: ClientFrame): void;
  /**
   * Subscribe to frames arriving from the host. Optional: a caller that already owns the read loop (the loopback, a session that
   * decodes records itself) pushes them in with `receive()` instead. Returning a function unsubscribes on `close()`.
   */
  onFrame?(listener: (frame: unknown) => void): (() => void) | void;
  /** Tear the link down. Called only from `close()`, never from a timeout: one slow handler must not cost the connection. */
  close?(code?: number, reason?: string): void;
}

/** Epoch ms and one-shot timers, injected so this runs under fake timers, in Electron main and in Hermes alike. */
export interface RemoteTimers {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/**
 * The default: `setTimeout`/`clearTimeout` are the one pair of host functions every runtime this package targets has. A caller
 * with its own scheduler — a test with fake timers, a Mac that wants its deadlines on one timer wheel — passes `timers` instead.
 */
export const hostTimers: RemoteTimers = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => {
    clearTimeout(handle as number);
  },
};

export interface RemoteMuxOptions extends RemoteTransport {
  /**
   * The idempotency key for a call, when it needs one: the Mac replays a stored result for a repeated `msgId` instead of sending a
   * second message or making a second commit (docs/REMOTE.md §2.3). Returning undefined leaves the field off.
   */
  msgId?: (ch: IpcChannel) => string | undefined;
  timers?: RemoteTimers;
  /** Per-channel deadline. Defaults to the policy table's, which is 15 s with a 120 s known-slow set. 0 disables the deadline. */
  timeoutFor?: (ch: IpcChannel) => number;
  /** Calls allowed on the wire at once. Defaults to the Mac's own limit, which is the number worth respecting. */
  maxInflight?: number;
  /** Calls allowed to wait for a slot. Beyond this the caller is told, rather than growing a queue nobody can see. */
  maxQueued?: number;
}

export interface RemoteMux {
  /**
   * The remote call surface. `MuxHandlers`, not `MuxApi`: `onEvent` and `pathForFile` are preload-local on the desktop, and a
   * phone's event stream arrives as `ev`/`items` frames through the session instead.
   */
  api: MuxHandlers;
  /**
   * The same call the proxy makes, with the request id exposed. Only worth reaching for when the caller may want to `cancel` it —
   * a screen the owner navigated away from, a search superseded by the next keystroke.
   */
  request(ch: IpcChannel, args: readonly unknown[], o?: { msgId?: string }): { id: number; result: Promise<unknown> };
  /**
   * One frame from the host: a decoded `HostFrame`, a parsed object, or the JSON text. Decoded leniently — an unknown frame type,
   * an unknown field and a reply to a call that is already gone are all ignored, never fatal. Only `res` is acted on; everything
   * else belongs to the session.
   */
  receive(frame: unknown): void;
  /**
   * Suppress delivery of a call and reject it locally. It is **not** an abort: the handlers have no cancellation today, so the Mac
   * stops delivering and nothing more (docs/REMOTE.md §2.3). Returns false when the call had already settled.
   */
  cancel(id: number): boolean;
  /** Rejects every call in flight — a socket that closed, a `bye`, a failed handshake. */
  failAll(error: RemoteError): void;
  /** `failAll`, then unsubscribe and close the transport. The mux is spent afterwards: a reconnect builds a new one. */
  close(error?: RemoteError, code?: number, reason?: string): void;
  /** Calls on the wire, awaiting a reply. */
  readonly inflight: number;
  /** Calls waiting for an in-flight slot. */
  readonly queued: number;
}

/**
 * Beyond this many waiting calls the caller is refused. The cold sync pipelines ten (docs/REMOTE.md §2.5) and a screen adds a
 * handful, so this is roomy on purpose: it is a bug catcher — a render loop calling `git.status` — not a throttle.
 */
export const MAX_QUEUED_REQUESTS = 64;

/** `id` is a per-direction monotonic u32 (docs/REMOTE.md §2.3); it wraps rather than growing into a float. */
const MAX_REQUEST_ID = 0xffff_ffff;

interface Pending {
  id: number;
  ch: IpcChannel;
  frame: Extract<ClientFrame, { t: 'req' }>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer: unknown | null;
  /** True once the frame is on the wire. A queued call has nothing to cancel remotely. */
  sent: boolean;
  /** Slices of a chunked reply, in arrival order, with the total the first one claimed. Absent until one arrives. */
  parts?: string[] & { total?: number };
}

export function createRemoteMux(o: RemoteMuxOptions): RemoteMux {
  const timers = o.timers ?? hostTimers;
  const deadlineFor = o.timeoutFor ?? timeoutFor;
  const maxInflight = o.maxInflight ?? MAX_INFLIGHT_REQUESTS;
  const maxQueued = o.maxQueued ?? MAX_QUEUED_REQUESTS;

  const pending = new Map<number, Pending>();
  const queue: Pending[] = [];
  let nextId = 1;
  let pumping = false;
  let spent: RemoteError | undefined;
  let unsubscribe: (() => void) | undefined;

  const inflight = (): number => pending.size - queue.length;

  function takeId(): number {
    // Skipping an id that is still pending only matters after four billion calls on one connection, which no session reaches — but
    // the alternative is one call silently answering another's reply, and the loop costs nothing until it does.
    for (;;) {
      const id = nextId;
      nextId = id >= MAX_REQUEST_ID ? 1 : id + 1;
      if (!pending.has(id)) return id;
    }
  }

  /** Drop a call from both books and stop its clock. Never settles it: the caller does that, so the reason stays at the call site. */
  function finish(p: Pending): void {
    pending.delete(p.id);
    if (p.timer !== null) timers.clearTimer(p.timer);
    p.timer = null;
    if (!p.sent) {
      const at = queue.indexOf(p);
      if (at >= 0) queue.splice(at, 1);
    }
  }

  function sendCancel(id: number): void {
    try {
      o.send({ t: 'cancel', id });
    } catch {
      // The socket is already gone, which is the only way this throws. The call is settled either way, and a `cancel` nobody
      // receives costs nothing: the Mac drops the whole connection's state when the socket does.
    }
  }

  function pump(): void {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length > 0 && inflight() < maxInflight) {
        const p = queue[0]!;
        // Marked sent before the write, so a transport that calls back synchronously (the loopback does) finds a consistent book.
        p.sent = true;
        queue.shift();
        try {
          o.send(p.frame);
        } catch (e) {
          finish(p);
          p.reject(e);
        }
      }
    } finally {
      pumping = false;
    }
  }

  function request(ch: IpcChannel, args: readonly unknown[], opts?: { msgId?: string }): { id: number; result: Promise<unknown> } {
    const id = takeId();
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    const result = new Promise<unknown>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    // A closed mux answers rather than queueing into a socket that is gone: a reconnect builds a new one (docs/REMOTE.md §2.5).
    if (spent) {
      reject(spent);
      return { id, result };
    }
    if (queue.length >= maxQueued) {
      reject(new RemoteError('TOO_BUSY', 'MuxCode has too many requests in flight. Try again in a moment.'));
      return { id, result };
    }

    const frame: Extract<ClientFrame, { t: 'req' }> = { t: 'req', id, ch, a: [...args] };
    const msgId = opts?.msgId ?? o.msgId?.(ch);
    if (msgId !== undefined) frame.msgId = msgId;

    const p: Pending = { id, ch, frame, resolve, reject, timer: null, sent: false };
    pending.set(id, p);
    queue.push(p);

    // The clock starts here rather than at the write: a call queued behind seven others is one the owner is already waiting on,
    // and a deadline that only starts once a slot frees would hide exactly the pile-up it exists to report.
    const ms = deadlineFor(ch);
    if (ms > 0) {
      p.timer = timers.setTimer(() => {
        if (!pending.has(p.id)) return;
        const wasSent = p.sent;
        finish(p);
        p.reject(new RemoteError('TIMEOUT', 'Your Mac did not answer in time.'));
        if (wasSent) sendCancel(p.id);
        pump();
      }, ms);
    }

    pump();
    return { id, result };
  }

  function cancel(id: number): boolean {
    const p = pending.get(id);
    if (!p) return false;
    const wasSent = p.sent;
    finish(p);
    p.reject(new RemoteError('CANCELLED', 'The request was cancelled.'));
    if (wasSent) sendCancel(id);
    pump();
    return true;
  }

  function receive(input: unknown): void {
    const frame = decodeHostFrame(input);
    if (!frame || frame.t !== 'res') return;
    const p = pending.get(frame.id);
    if (!p || !p.sent) return;              // a reply to a call already failed, a duplicate, or an id nobody asked about
    // A reply too large for one frame arrives as slices of its JSON, in order, on the one ordered channel (frames.ts `part`). They
    // are joined and parsed when the last one lands; anything unexpected — a slice out of order, a total that changed, a body that
    // is not a string — fails the call rather than resolving it with half a value.
    if (frame.ok && frame.part !== undefined) {
      const [index, total] = frame.part;
      const parts = p.parts ?? (p.parts = []);
      if (typeof frame.v !== 'string' || index !== parts.length || total < 1 || (parts.total !== undefined && parts.total !== total)) {
        finish(p);
        p.reject(new RemoteError('BAD_ARGS', 'Your Mac sent an answer this app could not put back together.'));
        pump();
        return;
      }
      parts.total = total;
      parts.push(frame.v);
      if (parts.length < total) return;                        // still collecting: the call stays pending
      finish(p);
      try {
        p.resolve(JSON.parse(parts.join('')));
      } catch {
        p.reject(new RemoteError('BAD_ARGS', 'Your Mac sent an answer this app could not read.'));
      }
      pump();
      return;
    }
    finish(p);
    if (frame.ok) p.resolve(frame.v);
    else p.reject(new RemoteError(frame.e.code ?? 'HANDLER_ERROR', frame.e.message));
    pump();
  }

  function failAll(error: RemoteError): void {
    const waiting = [...pending.values()];
    pending.clear();
    queue.length = 0;
    for (const p of waiting) {
      if (p.timer !== null) timers.clearTimer(p.timer);
      p.timer = null;
      p.reject(error);
    }
  }

  function close(error?: RemoteError, code?: number, reason?: string): void {
    spent = error ?? new RemoteError('CANCELLED', 'The connection to your Mac ended.');
    failAll(spent);
    unsubscribe?.();
    unsubscribe = undefined;
    o.close?.(code, reason);
  }

  const mux: RemoteMux = {
    api: buildApi((ch, args) => request(ch, args).result),
    request,
    receive,
    cancel,
    failAll,
    close,
    get inflight(): number {
      return inflight();
    },
    get queued(): number {
      return queue.length;
    },
  };

  unsubscribe = o.onFrame?.(receive) ?? undefined;
  return mux;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The proxy
// ---------------------------------------------------------------------------------------------------------------------------------

/** group -> its methods, from IPC_CHANNELS. Built once for the module: the list is `as const` and cannot change at runtime. */
const GROUP_METHODS: ReadonlyMap<string, ReadonlySet<string>> = (() => {
  const out = new Map<string, Set<string>>();
  for (const ch of IPC_CHANNELS) {
    const { group, method } = splitChannel(ch);
    let methods = out.get(group);
    if (!methods) {
      methods = new Set<string>();
      out.set(group, methods);
    }
    methods.add(method);
  }
  return out;
})();

type Invoke = (ch: IpcChannel, args: readonly unknown[]) => Promise<unknown>;

/**
 * `MuxHandlers` over `IPC_CHANNELS`, with no per-method code. A Proxy rather than a built object because the channel list is the
 * only definition there should be of what exists: a member nobody declared is `undefined` here exactly as it is on `window.mux`,
 * and the enumeration traps keep `Object.keys` honest so a test can assert the surface is the contract and nothing else.
 *
 * Unknown members return `undefined` rather than throwing, because a Proxy that throws on an unknown key breaks `await`, a
 * debugger's inspection and `JSON.stringify` — all of which probe for `then`, `Symbol.toStringTag` and friends.
 */
function buildApi(invoke: Invoke): MuxHandlers {
  const groups = new Map<string, object>();

  const groupProxy = (group: string, methods: ReadonlySet<string>): object => {
    const fns = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    const fnFor = (method: string): ((...args: unknown[]) => Promise<unknown>) => {
      let fn = fns.get(method);
      if (!fn) {
        const ch = `${group}:${method}` as IpcChannel;
        fn = (...args: unknown[]) => invoke(ch, args);
        fns.set(method, fn);
      }
      return fn;
    };
    return new Proxy(Object.create(null) as Record<string, unknown>, {
      get: (_t, prop) => (typeof prop === 'string' && methods.has(prop) ? fnFor(prop) : undefined),
      has: (_t, prop) => typeof prop === 'string' && methods.has(prop),
      ownKeys: () => [...methods],
      getOwnPropertyDescriptor: (_t, prop) =>
        typeof prop === 'string' && methods.has(prop)
          ? { value: fnFor(prop), enumerable: true, configurable: true, writable: false }
          : undefined,
      set: () => false,
      deleteProperty: () => false,
    });
  };

  const groupFor = (prop: string | symbol): object | undefined => {
    if (typeof prop !== 'string') return undefined;
    const methods = GROUP_METHODS.get(prop);
    if (!methods) return undefined;
    let group = groups.get(prop);
    if (!group) {
      group = groupProxy(prop, methods);
      groups.set(prop, group);
    }
    return group;
  };

  const api = new Proxy(Object.create(null) as Record<string, unknown>, {
    get: (_t, prop) => groupFor(prop),
    has: (_t, prop) => typeof prop === 'string' && GROUP_METHODS.has(prop),
    ownKeys: () => [...GROUP_METHODS.keys()],
    getOwnPropertyDescriptor: (_t, prop) => {
      const group = groupFor(prop);
      return group ? { value: group, enumerable: true, configurable: true, writable: false } : undefined;
    },
    set: () => false,
    deleteProperty: () => false,
  });

  // The generated shape is checked against the contract by the channel list itself: every IPC_CHANNELS entry becomes a method, and
  // IPC_CHANNELS is `satisfies readonly IpcChannel[]`, so the cast cannot hide a missing group or a misspelt method.
  return api as unknown as MuxHandlers;
}
