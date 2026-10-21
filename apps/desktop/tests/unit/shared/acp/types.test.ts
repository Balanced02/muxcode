// @shared/acp/types: the JSON-RPC predicates (ARCHITECTURE §5.4b, TF 10.5). An id of 0 is an id; nothing tests one for truthiness.
import { describe, expect, it } from 'vitest';
import {
  isJsonRpcId, isNotification, isRequest, isResponse, permissionOptionsOf, responseError, sessionIdOf,
} from '@shared/acp/types';

describe('the predicates', () => {
  it.each([
    [{ jsonrpc: '2.0', id: 0, method: 'session/request_permission', params: {} }, 'request'],
    [{ jsonrpc: '2.0', id: 'req-a', method: 'x' }, 'request'],
    [{ id: 7, method: 'fs/read_text_file' }, 'request'],                         // jsonrpc missing: tolerated
    [{ jsonrpc: '1.0', id: 1, method: 'x' }, 'request'],
    [{ jsonrpc: '2.0', method: 'session/update', params: {} }, 'notification'],
    [{ jsonrpc: '2.0', id: null, method: 'session/update' }, 'notification'],
    [{ jsonrpc: '2.0', id: 0, result: null }, 'response'],
    [{ jsonrpc: '2.0', id: 'x', result: {} }, 'response'],
    [{ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 'response'],
    [{ jsonrpc: '2.0', id: 1 }, 'none'],
    [{ jsonrpc: '2.0', id: {}, method: 'x' }, 'none'],
    [{ jsonrpc: '2.0', id: true, result: {} }, 'none'],
    [{ jsonrpc: '2.0', method: 3 }, 'none'],
    [[1, 2], 'none'],
    [null, 'none'],
  ])('%j is a %s', (m, kind) => {
    expect(isRequest(m)).toBe(kind === 'request');
    expect(isNotification(m)).toBe(kind === 'notification');
    expect(isResponse(m)).toBe(kind === 'response');
  });

  it('isJsonRpcId: numbers (0 included) and strings (empty included); not null, NaN or objects', () => {
    expect([0, -1, 1.5, '', 'a'].every(isJsonRpcId)).toBe(true);
    expect([null, undefined, Number.NaN, Infinity, {}, [], true].some(isJsonRpcId)).toBe(false);
  });
});

describe('responseError', () => {
  it('reads an error leniently; undefined for a success', () => {
    expect(responseError({ id: 1, error: { code: -32601, message: 'Method not found' } })).toEqual({ code: -32601, message: 'Method not found' });
    expect(responseError({ id: 1, error: { code: -32603, message: 'Internal error', data: 'Billing service error: x' } }))
      .toEqual({ code: -32603, message: 'Internal error', data: 'Billing service error: x' });
    expect(responseError({ id: 1, error: 'boom' } as never)).toEqual({ code: -32603, message: '' });
    expect(responseError({ id: 1, result: {} })).toBeUndefined();
    expect(responseError({ id: 1, result: {}, error: undefined } as never)).toBeUndefined();
  });

  it('a result beside error: null is a success (JSON-RPC 1.0\'s shape); error: null alone is still a failure', () => {
    const ok = JSON.parse('{"jsonrpc":"2.0","id":3,"result":{"ok":1},"error":null}');
    expect(isResponse(ok)).toBe(true);
    expect(responseError(ok)).toBeUndefined();
    expect(responseError(JSON.parse('{"jsonrpc":"2.0","id":3,"result":null,"error":null}'))).toBeUndefined();
    const bare = JSON.parse('{"jsonrpc":"2.0","id":3,"error":null}');
    expect(isResponse(bare)).toBe(true);
    expect(responseError(bare)).toEqual({ code: -32603, message: '' });
  });
});

describe('ACP helpers', () => {
  it('permissionOptionsOf keeps the well-formed options only', () => {
    expect(permissionOptionsOf({
      options: [
        { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
        { optionId: 'x', name: 'No kind' },
        null,
        { optionId: 'reject-once', name: 'No', kind: 'reject_once', extra: 1 },
      ],
    })).toEqual([{ optionId: 'allow-once', name: 'Yes', kind: 'allow_once' }, { optionId: 'reject-once', name: 'No', kind: 'reject_once' }]);
    expect(permissionOptionsOf({})).toEqual([]);
  });

  it('sessionIdOf', () => {
    expect(sessionIdOf({ sessionId: 's' })).toBe('s');
    expect(sessionIdOf({ sessionId: 1 })).toBeUndefined();
    expect(sessionIdOf(undefined)).toBeUndefined();
  });
});
