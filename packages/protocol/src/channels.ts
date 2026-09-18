// The remote call surface, derived from the IPC contract (docs/ARCHITECTURE.md §4, docs/REMOTE.md §2.1). Pure TS.
//
// Argument and result types are derived from `MuxHandlers`, never restated: a second schema is a second thing to keep in step, and
// the whole point of carrying `MuxApi` verbatim is that adding a desktop method makes it remotely callable for free.

import { IPC_CHANNELS, splitChannel } from '@shared/ipc';
import type { IpcChannel, MuxApiGroup, MuxEvent, MuxHandlers } from '@shared/ipc';

export { IPC_CHANNELS, splitChannel };
export type { IpcChannel, MuxApiGroup, MuxEvent, MuxHandlers };

type H = MuxHandlers;

/** The argument tuple of a channel's handler, e.g. ArgsOf<'conversations:send'> = [string, string, SendOptions?]. */
export type ArgsOf<C extends IpcChannel> = C extends `${infer G}:${infer M}`
  ? G extends MuxApiGroup
    ? M extends keyof H[G]
      ? H[G][M] extends (...a: infer A) => unknown ? A : never
      : never
    : never
  : never;

/** The awaited result of a channel's handler, e.g. ResultOf<'accounts:list'> = Account[]. */
export type ResultOf<C extends IpcChannel> = C extends `${infer G}:${infer M}`
  ? G extends MuxApiGroup
    ? M extends keyof H[G]
      ? H[G][M] extends (...a: never[]) => infer R ? Awaited<R> : never
      : never
    : never
  : never;

/** One remote call, as the phone builds it and the Mac's dispatch receives it. */
export interface RemoteCall<C extends IpcChannel = IpcChannel> {
  ch: C;
  a: ArgsOf<C>;
  /** uuid v4 on every mutating call: the Mac replays the stored result instead of re-executing (REMOTE.md §2.3). */
  msgId?: string;
}

const CHANNEL_SET: ReadonlySet<string> = new Set<string>(IPC_CHANNELS);

/**
 * True for a string that is one of the channels this build knows. The frame decoder deliberately does NOT use this (an unknown
 * channel has to reach the dispatch so it can be answered with UNKNOWN_CHANNEL instead of leaving the phone waiting for a reply).
 */
export function isIpcChannel(v: unknown): v is IpcChannel {
  return typeof v === 'string' && CHANNEL_SET.has(v);
}
