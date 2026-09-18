// The router from a channel name to a handler (docs/ARCHITECTURE.md §5.10), extracted from registerIpc so that there is exactly one
// of it. `registerIpc` calls it for a renderer's `ipcMain.invoke`, and the remote bridge (src/main/remote/dispatch.ts) calls it for a
// paired phone, which is what stops the two callers from drifting apart: a phone runs the identical handler, with the identical
// guards, as the window on the Mac (docs/REMOTE.md §7).

import { splitChannel } from '@shared/ipc';
import type { IpcChannel, MuxHandlers } from '@shared/ipc';

/**
 * Calls `handlers[group][method](...args)` for `ch`, with `this` bound to the group (the handler objects use `this` nowhere today,
 * but they are plain objects and a method may).
 *
 * Throws synchronously when the channel has no handler, exactly as the ipcMain listener did before the extraction; a handler's own
 * rejection comes back through the promise.
 */
export function dispatchChannel(handlers: MuxHandlers, ch: IpcChannel, args: readonly unknown[]): Promise<unknown> {
  const { group, method } = splitChannel(ch);
  const target = handlers[group] as unknown as Record<string, (...a: unknown[]) => unknown> | undefined;
  const fn = target?.[method];
  if (typeof fn !== 'function') throw new Error(`no handler for ${ch}`);
  return Promise.resolve(fn.apply(target, args as unknown[]));
}
