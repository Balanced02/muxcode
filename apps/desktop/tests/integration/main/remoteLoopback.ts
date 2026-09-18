// An in-process loopback for the remote bridge: no sockets, no crypto, no relay — the phone's `MuxHandlers` proxy on one side, this
// Mac's `remote/dispatch.ts` on the other, with every frame going through `encodeFrame`/`decode*Frame` on the way (docs/REMOTE.md §7,
// Phase 0). It is the shape RemoteSession takes in Phase 2: decode a `req`, dispatch it, answer with a `res`.
//
// JSON is the payload format of the record layer, so results arrive as their JSON projection: `undefined` properties are gone, which
// is why the test compares a direct handler result through `jsonSafe()` rather than raw.

import {
  RemoteError, decodeClientFrame, decodeHostFrame, encodeFrame, isRemoteError, type ClientFrame, type HostFrame,
} from '@protocol/frames';
import { createRemoteMux } from '@protocol/client';
import type { MuxHandlers } from '@shared/ipc';
import type { RemoteDispatch } from '../../../src/main/remote/dispatch';

export interface Loopback {
  /** What the phone calls: the same MuxApi the renderer uses, minus the two preload-local members. */
  mux: MuxHandlers;
  /** Every frame that crossed, in order — the transcript a relay would have carried. */
  sent: ClientFrame[];
  received: HostFrame[];
  /** Calls still awaiting a reply (0 between assertions). */
  inflight(): number;
}

/** The value a phone actually receives for `v`: whatever survives JSON. */
export function jsonSafe<T>(v: T): unknown {
  return v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as unknown);
}

export function createLoopback(dispatch: RemoteDispatch): Loopback {
  const sent: ClientFrame[] = [];
  const received: HostFrame[] = [];

  const mux = createRemoteMux({
    send(frame) {
      sent.push(frame);
      void host(frame);
    },
  });

  async function host(frame: ClientFrame): Promise<void> {
    const decoded = decodeClientFrame(encodeFrame(frame));
    if (!decoded || decoded.t !== 'req') return;             // the loopback only serves calls; lanes, acks and pings are Phase 2
    let answer: HostFrame;
    try {
      answer = { t: 'res', id: decoded.id, ok: true, v: await dispatch({ ch: decoded.ch, args: decoded.a }) };
    } catch (e) {
      // The dispatch already turns a handler failure into HANDLER_ERROR; anything else reaching here is a bug, not a refusal.
      const error = isRemoteError(e) ? e : new RemoteError('HANDLER_ERROR', e instanceof Error ? e.message : String(e));
      answer = { t: 'res', id: decoded.id, ok: false, e: error.toFrameError() };
    }
    const back = decodeHostFrame(encodeFrame(answer));
    if (back) {
      received.push(back);
      mux.receive(back);
    }
  }

  return { mux: mux.api, sent, received, inflight: () => mux.inflight };
}
