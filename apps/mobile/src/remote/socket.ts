// The byte pipe under the record layer, behind an interface small enough to fake.
//
// React Native's `WebSocket` is the real implementation, and it is close enough to the browser's that one adapter covers both —
// which is what lets `tests/connection.test.ts` drive the whole handshake against a fake Mac with no native module in sight. The
// constructor is passed in rather than read off the global here, because this module has to stay importable in a plain node test.
//
// Two details of RN's WebSocket are load-bearing and easy to lose:
//
//  1. **`binaryType = 'arraybuffer'`.** The default on React Native is `'blob'`, which arrives as an object the record layer
//     cannot read and which would have to be round-tripped through a FileReader. Every frame on this link is binary.
//  2. **The close code has to be one the runtime will send.** RFC 6455 allows 1000 and 3000–4999 from an endpoint, which is why
//     the Mac's own codes are 44xx (docs/REMOTE.md §2.2). A code outside that range throws inside the socket rather than closing it,
//     so `close()` falls back to a plain close instead of taking the app with it.

/** The slice of the WebSocket API this app uses. Structural on purpose: RN's, the browser's and a fake all satisfy it. */
export interface WebSocketLike {
  binaryType: string;
  readyState: number;
  send(data: ArrayBuffer | ArrayBufferView | string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
}

export type WebSocketCtor = new (url: string) => WebSocketLike;

export const WS_OPEN = 1;

/** What the connection needs from the socket. Each is called at most once for `onOpen`, `onClose` and `onError`. */
export interface SocketHandlers {
  onOpen(): void;
  onMessage(bytes: Uint8Array): void;
  /** The socket is gone. `code` is 0 when the runtime gave none, which reads as "dropped" rather than as any of the Mac's codes. */
  onClose(code: number): void;
}

export interface RemoteSocket {
  send(bytes: Uint8Array): void;
  close(code?: number): void;
  readonly open: boolean;
}

export type SocketFactory = (url: string, handlers: SocketHandlers) => RemoteSocket;

/**
 * The adapter. An `error` event is **not** reported separately: on every runtime it is either followed by a `close` or it is the
 * connect failing, and both of those are already "the socket is gone" — a second path would only invite the caller to handle the
 * same event twice.
 */
export function webSocketFactory(ctor: WebSocketCtor): SocketFactory {
  return (url, handlers) => {
    const ws = new ctor(url);
    ws.binaryType = 'arraybuffer';
    let closed = false;

    const finish = (code: number): void => {
      if (closed) return;
      closed = true;
      handlers.onClose(code);
    };

    ws.onopen = () => handlers.onOpen();
    ws.onmessage = (event) => {
      const bytes = toBytes(event.data);
      // A text frame, or a Blob from a runtime that ignored `binaryType`. This protocol has no text frames, so there is nothing
      // to salvage and the connection is not one this build understands.
      if (!bytes) {
        try {
          ws.close(1003);
        } catch {
          /* already gone */
        }
        finish(0);
        return;
      }
      handlers.onMessage(bytes);
    };
    ws.onerror = () => {
      // Deliberately silent: `onclose` follows, and it carries the code. An error with no close is a connect that never opened,
      // and the connection's own deadline reports that.
    };
    ws.onclose = (event) => finish(typeof event?.code === 'number' ? event.code : 0);

    return {
      send(bytes) {
        if (closed || ws.readyState !== WS_OPEN) return;
        // `.slice()` rather than `.buffer`: a Uint8Array from the record layer is often a view into a larger buffer, and handing
        // the whole buffer over would send the bytes either side of it.
        ws.send(bytes.slice().buffer);
      },
      close(code) {
        if (closed) {
          return;
        }
        try {
          ws.close(closeCodeFor(code));
        } catch {
          /* already gone */
        }
        finish(code ?? 0);
      },
      get open(): boolean {
        return !closed && ws.readyState === WS_OPEN;
      },
    };
  };
}

/** 1000, or one of the Mac's own 4xxx codes. Anything else is sent as a normal close, because the socket would refuse it. */
export function closeCodeFor(code: number | undefined): number {
  if (code === undefined) return 1000;
  if (code === 1000) return 1000;
  return Number.isInteger(code) && code >= 3000 && code <= 4999 ? code : 1000;
}

/** An `ArrayBuffer`, a typed-array view, or neither. Anything else — a string, a Blob — is not this protocol. */
export function toBytes(data: unknown): Uint8Array | undefined {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return undefined;
}
