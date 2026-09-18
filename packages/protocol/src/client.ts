// The caller's half of the contract: a `MuxHandlers` object whose every method is a `req` frame (docs/REMOTE.md §2.1, §2.3). Pure TS.
//
// One generated method per IPC_CHANNELS entry, so the phone calls `mux.conversations.open(id, { limit: 60 })` with the desktop's own
// types and a new MuxApi method is remotely callable the day it lands — there is no second schema to keep in step. The transport is
// injected: an in-process loopback in the Phase 0 tests, the sealed record layer from Phase 2 onwards.
//
// Deliberately small. Correlation and nothing else: no timeouts (the session owns those, policy.timeoutFor), no event pipeline, no
// cold sync, no reconnection. A frame this build does not understand is ignored, as everywhere else.

import { IPC_CHANNELS, splitChannel } from './channels';
import type { IpcChannel, MuxHandlers } from './channels';
import { RemoteError } from './frames';
import type { ClientFrame, HostFrame } from './frames';

export interface RelayMuxOptions {
  /** Hands one frame to the transport. Throwing here rejects the call that produced it. */
  send(frame: ClientFrame): void;
  /**
   * The idempotency key for a call, when it needs one: the Mac replays a stored result for a repeated `msgId` instead of sending a
   * second message or making a second commit (REMOTE.md §2.3). Returning undefined leaves the field off.
   */
  msgId?: (ch: IpcChannel) => string | undefined;
}

export interface RelayMux {
  /**
   * The remote call surface. `MuxHandlers`, not `MuxApi`: `onEvent` and `pathForFile` are preload-local on the desktop, and a phone's
   * event stream arrives as `ev`/`items` frames through the session instead.
   */
  api: MuxHandlers;
  /** Every decoded HostFrame goes in here. Only `res` is acted on; anything else is the session's business and is ignored. */
  receive(frame: HostFrame): void;
  /** Rejects every call in flight — a socket that closed, a `bye`, a failed handshake. */
  failAll(error: RemoteError): void;
  /** Calls awaiting a reply. */
  readonly inflight: number;
}

interface Pending {
  ch: IpcChannel;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}

export function createRelayMux(o: RelayMuxOptions): RelayMux {
  const pending = new Map<number, Pending>();
  let nextId = 1;

  const call = (ch: IpcChannel, args: unknown[]): Promise<unknown> =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      const frame: Extract<ClientFrame, { t: 'req' }> = { t: 'req', id, ch, a: args };
      const msgId = o.msgId?.(ch);
      if (msgId !== undefined) frame.msgId = msgId;
      pending.set(id, { ch, resolve, reject });
      try {
        o.send(frame);
      } catch (e) {
        pending.delete(id);
        reject(e);
      }
    });

  const groups: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>> = {};
  for (const ch of IPC_CHANNELS) {
    const { group, method } = splitChannel(ch);
    (groups[group] ??= {})[method] = (...args: unknown[]) => call(ch, args);
  }

  return {
    // The generated shape is checked against the contract by the channel list itself: every IPC_CHANNELS entry becomes a method, and
    // IPC_CHANNELS is `satisfies readonly IpcChannel[]`, so the cast cannot hide a missing group or a misspelt method.
    api: groups as unknown as MuxHandlers,
    receive(frame: HostFrame): void {
      if (frame.t !== 'res') return;
      const p = pending.get(frame.id);
      if (!p) return;                       // a reply to a call that was already failed, or a duplicate: ignored, never fatal
      // `part` (a chunked result) is a Phase 2 addition; until the session reassembles them, a partial reply is left pending rather
      // than resolved with half a value.
      if (frame.ok && frame.part !== undefined) return;
      pending.delete(frame.id);
      if (frame.ok) p.resolve(frame.v);
      else p.reject(new RemoteError(frame.e.code ?? 'HANDLER_ERROR', frame.e.message));
    },
    failAll(error: RemoteError): void {
      const waiting = [...pending.values()];
      pending.clear();
      for (const p of waiting) p.reject(error);
    },
    get inflight(): number {
      return pending.size;
    },
  };
}
