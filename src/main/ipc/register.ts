// ipcMain handlers <-> services; event forwarding (docs/ARCHITECTURE.md §5.10).
// Generic glue: every channel in IPC_CHANNELS is routed to handlers[group][method](...args).
// The MuxHandlers object is built from the services by src/main/services.ts (createServices → handlersFor(owner)); index.ts
// passes a resolver so each window gets handlers that track its own git watches and terminals.

import type { IpcMainInvokeEvent } from 'electron';
import { EVENT_CHANNEL, IPC_CHANNELS, splitChannel } from '@shared/ipc';
import type { MuxEvent, MuxHandlers } from '@shared/ipc';

/** The subset of Electron's ipcMain used here (injectable for tests). */
export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void;
  removeHandler(channel: string): void;
}

/** The subset of WebContents used for event forwarding. */
export interface EventTarget {
  send(channel: string, ...args: unknown[]): void;
  isDestroyed(): boolean;
}

export interface RegisterIpcOptions {
  /** Reject invocations from unexpected frames (e.g. navigated-away content). Default: accept all. */
  isTrustedSender?: (event: IpcMainInvokeEvent) => boolean;
}

/**
 * Registers one `ipcMain.handle` per IPC_CHANNELS entry, routed to `handlers[group][method]`. `handlers` is either one object for
 * every sender or (additive) a resolver called per invocation after the trust check, e.g. per-window handlers.
 * Returns a function that removes every handler.
 */
export function registerIpc(ipc: IpcMainLike, handlers: MuxHandlers | ((event: IpcMainInvokeEvent) => MuxHandlers), o: RegisterIpcOptions = {}): () => void {
  for (const channel of IPC_CHANNELS) {
    const { group, method } = splitChannel(channel);
    ipc.handle(channel, (event, ...args) => {
      if (o.isTrustedSender && !o.isTrustedSender(event)) {
        throw new Error(`untrusted IPC sender for ${channel}`);
      }
      const resolved = typeof handlers === 'function' ? handlers(event) : handlers;
      const target = resolved[group] as unknown as Record<string, (...a: unknown[]) => unknown>;
      const fn = target?.[method];
      if (typeof fn !== 'function') throw new Error(`no handler for ${channel}`);
      return fn.apply(target, args);
    });
  }
  return () => {
    for (const channel of IPC_CHANNELS) ipc.removeHandler(channel);
  };
}

/** Returns a function that sends a MuxEvent to every live target on EVENT_CHANNEL. */
export function createEventSender(targets: () => EventTarget[]): (e: MuxEvent) => void {
  return (e) => {
    for (const t of targets()) {
      if (!t.isDestroyed()) t.send(EVENT_CHANNEL, e);
    }
  };
}
