// ArgsOf/ResultOf are the reason the wire types cannot drift from the IPC contract, so most of this file is compile-time: it is
// checked by `npm run typecheck` (tsconfig.test.json includes tests/), not at runtime.

import { describe, expect, it } from 'vitest';
import type { Account, AppSettings, PermissionMode } from '@shared/models';
import type { OpenConversationResult, SendOptions } from '@shared/ipc';
import { IPC_CHANNELS, isIpcChannel, splitChannel } from '@protocol/channels';
import type { ArgsOf, RemoteCall, ResultOf } from '@protocol/channels';

type Assert<T extends true> = T;

// A channel's arguments are its handler's arguments, down to the optional third one.
type _sendArgs = Assert<ArgsOf<'conversations:send'> extends [string, string, SendOptions?] ? true : false>;
type _sendArgsBack = Assert<[string, string, SendOptions?] extends ArgsOf<'conversations:send'> ? true : false>;
type _modeArgs = Assert<ArgsOf<'conversations:setPermissionMode'> extends [string, PermissionMode] ? true : false>;
type _noArgs = Assert<ArgsOf<'accounts:list'> extends [] ? true : false>;
type _patchArgs = Assert<ArgsOf<'app:updateSettings'> extends [Partial<AppSettings>] ? true : false>;

// A channel's result is its handler's awaited result.
type _listResult = Assert<ResultOf<'accounts:list'> extends Account[] ? true : false>;
type _openResult = Assert<ResultOf<'conversations:open'> extends OpenConversationResult ? true : false>;
type _voidResult = Assert<ResultOf<'conversations:interrupt'> extends void ? true : false>;
type _settingsResult = Assert<ResultOf<'app:updateSettings'> extends AppSettings ? true : false>;

// A call carries the arguments of its own channel and nothing else.
const send: RemoteCall<'conversations:send'> = { ch: 'conversations:send', a: ['conv-1', 'go on', { interrupt: true }], msgId: 'msg-1' };
// @ts-expect-error a string is not a SendOptions
const wrong: RemoteCall<'conversations:send'> = { ch: 'conversations:send', a: ['conv-1', 'go on', 'now'] };

void wrong;

describe('channels', () => {
  it('derives the call types from MuxHandlers (checked by tsc, asserted here so the file runs)', () => {
    expect(send.a[0]).toBe('conv-1');
  });

  it('knows a channel from a made-up one', () => {
    expect(isIpcChannel('conversations:send')).toBe(true);
    expect(isIpcChannel('conversations:sendMoney')).toBe(false);
    expect(isIpcChannel('remote:enable')).toBe(false);          // Phase 3 adds the group; until then it is not a channel
    expect(isIpcChannel(undefined)).toBe(false);
    expect(isIpcChannel(['accounts:list'])).toBe(false);
  });

  it('re-exports the contract itself, so nothing here keeps a second list', () => {
    expect(IPC_CHANNELS).toContain('conversations:respondPermission');
    expect(splitChannel('conversations:respondPermission')).toEqual({ group: 'conversations', method: 'respondPermission' });
  });
});
