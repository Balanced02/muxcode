// ipcMain handlers <-> services; event forwarding (docs/ARCHITECTURE.md §5.10).
// Generic glue: every channel in IPC_CHANNELS is routed to handlers[group][method](...args) by ipc/dispatch.ts, which the remote
// bridge calls too, so a phone and a window run the identical handler.
// The MuxHandlers object is built from the services by src/main/services.ts (createServices → handlersFor(owner)); index.ts
// passes a resolver so each window gets handlers that track its own git watches and terminals.

import type { IpcMainInvokeEvent } from 'electron';
import { EVENT_CHANNEL, IPC_CHANNELS } from '@shared/ipc';
import type { MuxEvent, MuxHandlers } from '@shared/ipc';
import { hears, type Audience } from '../windows/audience';
import { dispatchChannel } from './dispatch';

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

/** A window events may go to: its owner key (String(webContents.id), HandlerScope's key) and its page. */
export interface AudienceTarget {
  owner: string;
  contents: EventTarget;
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
    ipc.handle(channel, (event, ...args) => {
      if (o.isTrustedSender && !o.isTrustedSender(event)) {
        throw new Error(`untrusted IPC sender for ${channel}`);
      }
      const resolved = typeof handlers === 'function' ? handlers(event) : handlers;
      return dispatchChannel(resolved, channel, args);
    });
  }
  return () => {
    for (const channel of IPC_CHANNELS) ipc.removeHandler(channel);
  };
}

/**
 * Returns a function that sends a MuxEvent on EVENT_CHANNEL to the live targets that hear it: `audience(e)` (windows/audience.ts, §5.10
 * Who hears what), asked once per event; without one, or when it answers 'all', every live target.
 */
export function createEventSender(targets: () => readonly AudienceTarget[], audience?: (e: MuxEvent) => Audience): (e: MuxEvent) => void {
  return (e) => {
    const to = audience ? audience(e) : 'all';
    if (to !== 'all' && to.size === 0) return;
    for (const t of targets()) {
      if (hears(to, t.owner) && !t.contents.isDestroyed()) t.contents.send(EVENT_CHANNEL, e);
    }
  };
}
