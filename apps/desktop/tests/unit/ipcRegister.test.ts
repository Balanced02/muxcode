// src/main/ipc/register.ts and ipc/dispatch.ts (ARCHITECTURE §5.10): one handler per IPC_CHANNELS entry, routed to
// handlers[group][method] by the one dispatcher the remote bridge uses too.
import { describe, expect, it } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { EVENT_CHANNEL, IPC_CHANNELS, splitChannel } from '@shared/ipc';
import type { MuxEvent, MuxHandlers } from '@shared/ipc';
import { dispatchChannel } from '../../src/main/ipc/dispatch';
import { createEventSender, registerIpc } from '../../src/main/ipc/register';
import type { EventTarget, IpcMainLike } from '../../src/main/ipc/register';

type Listener = (event: IpcMainInvokeEvent, ...args: any[]) => unknown;

function fakeIpc() {
  const handlers = new Map<string, Listener>();
  const ipc: IpcMainLike = {
    handle(channel, listener) {
      if (handlers.has(channel)) throw new Error(`duplicate handler ${channel}`);
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };
  return { ipc, handlers };
}

/** Handlers object whose every method echoes its channel and args. */
function echoHandlers(calls: { channel: string; self: unknown; args: unknown[] }[]): MuxHandlers {
  const groups: Record<string, Record<string, unknown>> = {};
  for (const channel of IPC_CHANNELS) {
    const { group, method } = splitChannel(channel);
    const g = (groups[group] ??= {});
    g[method] = function (this: unknown, ...args: unknown[]) {
      calls.push({ channel, self: this, args });
      return Promise.resolve(channel);
    };
  }
  return groups as unknown as MuxHandlers;
}

const event = {} as IpcMainInvokeEvent;

describe('registerIpc', () => {
  it('registers every channel exactly once and routes to handlers[group][method] with `this` bound', async () => {
    const { ipc, handlers } = fakeIpc();
    const calls: { channel: string; self: unknown; args: unknown[] }[] = [];
    const muxHandlers = echoHandlers(calls);
    const unregister = registerIpc(ipc, muxHandlers);
    expect([...handlers.keys()].sort()).toEqual([...IPC_CHANNELS].sort());

    await expect(handlers.get('accounts:update')!(event, 'acc-1', { alias: 'Work' })).resolves.toBe('accounts:update');
    expect(calls.at(-1)).toEqual({ channel: 'accounts:update', self: muxHandlers.accounts, args: ['acc-1', { alias: 'Work' }] });

    unregister();
    expect(handlers.size).toBe(0);
  });

  it('rejects untrusted senders before calling the handler', async () => {
    const { ipc, handlers } = fakeIpc();
    const calls: { channel: string; self: unknown; args: unknown[] }[] = [];
    registerIpc(ipc, echoHandlers(calls), { isTrustedSender: () => false });
    expect(() => handlers.get('app:getInfo')!(event)).toThrow(/untrusted IPC sender/);
    expect(calls).toHaveLength(0);
  });
});

describe('dispatchChannel', () => {
  it('routes to handlers[group][method] with `this` bound, and says which channel has no handler', async () => {
    const calls: { channel: string; self: unknown; args: unknown[] }[] = [];
    const handlers = echoHandlers(calls);
    await expect(dispatchChannel(handlers, 'files:read', ['/Users/alex/Projects/harbor', 'README.md'])).resolves.toBe('files:read');
    expect(calls.at(-1)).toEqual({ channel: 'files:read', self: handlers.files, args: ['/Users/alex/Projects/harbor', 'README.md'] });

    // Synchronously, as the ipcMain listener threw before the extraction.
    expect(() => dispatchChannel({} as MuxHandlers, 'app:getInfo', [])).toThrow(/no handler for app:getInfo/);
    const halfBuilt = { app: {} } as unknown as MuxHandlers;
    expect(() => dispatchChannel(halfBuilt, 'app:getInfo', [])).toThrow(/no handler for app:getInfo/);
  });

  it('always returns a promise, even for a handler that returned a plain value or threw', async () => {
    const handlers = { app: { getInfo: () => 'sync' as unknown, updateSettings: () => { throw new Error('nope'); } } } as unknown as MuxHandlers;
    await expect(dispatchChannel(handlers, 'app:getInfo', [])).resolves.toBe('sync');
    expect(() => dispatchChannel(handlers, 'app:updateSettings', [{}])).toThrow('nope');
  });
});

describe('createEventSender', () => {
  it('sends on EVENT_CHANNEL to live targets only', () => {
    const sent: unknown[][] = [];
    const live: EventTarget = { send: (...a) => void sent.push(a), isDestroyed: () => false };
    const dead: EventTarget = { send: () => { throw new Error('sent to destroyed target'); }, isDestroyed: () => true };
    const e: MuxEvent = { type: 'notice', level: 'info', message: 'hi' };
    createEventSender(() => [live, dead])(e);
    expect(sent).toEqual([[EVENT_CHANNEL, e]]);
  });
});

describe('registerIpc with a per-sender resolver', () => {
  it('resolves handlers per invocation after the trust check (per-window handlers)', async () => {
    const { ipc, handlers } = fakeIpc();
    const calls: { channel: string; self: unknown; args: unknown[] }[] = [];
    const perSender = new Map<number, MuxHandlers>([[1, echoHandlers(calls)], [2, echoHandlers(calls)]]);
    const resolved: number[] = [];
    let trusted = true;
    registerIpc(ipc, (e) => {
      const id = (e.sender as unknown as { id: number }).id;
      resolved.push(id);
      return perSender.get(id)!;
    }, { isTrustedSender: () => trusted });
    const from = (id: number) => ({ sender: { id } }) as unknown as IpcMainInvokeEvent;

    await expect(handlers.get('git:watch')!(from(2), '/Users/alex/Projects/harbor')).resolves.toBe('git:watch');
    expect(calls.at(-1)).toEqual({ channel: 'git:watch', self: perSender.get(2)!.git, args: ['/Users/alex/Projects/harbor'] });
    trusted = false;
    expect(() => handlers.get('git:watch')!(from(1), '/')).toThrow(/untrusted IPC sender/);
    expect(resolved).toEqual([2]);
  });
});
