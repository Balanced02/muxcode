import { describe, expect, expectTypeOf, it } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import {
  MAX_FRAME_BYTES, MUX_EVENT_TYPES, PING_INTERVAL_MS, RemoteError, RESERVED_LANES, WINDOW_BYTES,
  decodeClientFrame, decodeHostFrame, encodeFrame, isKnownEventType, isRemoteError, laneForClientFrame, laneForEvent, laneForHostFrame,
} from '@protocol/frames';
import type { ClientFrame, HostFrame, RemotePairingInvite, RemoteState, SubscriptionFrame } from '@protocol/frames';
import { buildPolicyView, noCaps } from '@protocol/policy';

const device = { id: 'dev-1', name: 'Alex iPhone', platform: 'ios' as const, app: '1.0.0 (1)' };

const clientFrames: ClientFrame[] = [
  { t: 'hello', v: 1, device },
  { t: 'req', id: 7, ch: 'conversations:send', a: ['conv-1', 'hello'], msgId: 'msg-1' },
  { t: 'req', id: 8, ch: 'accounts:list', a: [] },
  { t: 'cancel', id: 7 },
  { t: 'sub', focus: 'conv-1', also: ['conv-2'], cwds: ['/Users/alex/Projects/harbor'], terminals: ['term-a'], agents: ['conv-1'], lowData: true },
  { t: 'sub', focus: null },
  { t: 'ack', bytes: 65_536 },
  { t: 'blobreq', ref: `muxblob://${'ab'.repeat(32)}`, offset: 0, maxPx: 1024 },
  { t: 'termattach', terminalId: 'term-a' },
  { t: 'ping', n: 3 },
];

const hostFrames: HostFrame[] = [
  { t: 'welcome', v: 1, appVersion: '0.1.0', caps: noCaps(), capsUntil: 1_700_000_000_000, policy: buildPolicyView(1) },
  { t: 'res', id: 7, ok: true, v: { ok: 1 } },
  { t: 'res', id: 8, ok: true },
  { t: 'res', id: 9, ok: false, e: { message: 'Refusing to open this link', code: 'REMOTE_DENIED' } },
  { t: 'ev', seq: 12, e: { type: 'notice', level: 'warn', message: 'An account hit its limit' } },
  {
    t: 'items', seq: 13, conversationId: 'conv-1',
    deltas: [{ op: 'append', id: 'm1:0', add: ' world' }, { op: 'put', item: { kind: 'user', id: 'u1', text: 'hi', ts: 5, segmentIndex: 0 } }],
    reset: true, removedIds: ['gone-1'], earlier: { count: 40, messages: 9, taskItems: [] },
  },
  { t: 'resync', conversationId: 'conv-1' },
  { t: 'blob', ref: `muxblob://${'cd'.repeat(32)}`, mediaType: 'image/jpeg', total: 100, offset: 0, bytes: 'AAAA', done: true },
  { t: 'term', terminalId: 'term-a', snapshot: 'screen', data: 'ls\r\n' },
  { t: 'bye', reason: 'sleep', message: 'Your Mac went to sleep' },
  { t: 'pong', n: 3 },
];

describe('frame codec', () => {
  it('round-trips every client frame', () => {
    for (const f of clientFrames) expect(decodeClientFrame(encodeFrame(f))).toEqual(f);
  });

  it('round-trips every host frame', () => {
    for (const f of hostFrames) expect(decodeHostFrame(encodeFrame(f))).toEqual(f);
  });

  it('the sub frame is the subscription REMOTE.md §2 lists: each streamed thing a device wants is named, not implied', () => {
    expectTypeOf<SubscriptionFrame>().toEqualTypeOf<{
      focus: string | null; also?: string[]; cwds?: string[]; terminals?: string[]; agents?: string[]; lowData?: boolean }>();
    expect(decodeClientFrame('{"t":"sub","focus":null,"agents":["conv-1",7,null]}')).toEqual({ t: 'sub', focus: null, agents: ['conv-1'] });
  });

  it('decodes an already-parsed object as well as JSON text', () => {
    const f = clientFrames[0]!;
    expect(decodeClientFrame(JSON.parse(encodeFrame(f)))).toEqual(f);
  });
});

describe('lenient decoding', () => {
  it('ignores an unknown frame type instead of failing', () => {
    expect(decodeClientFrame('{"t":"teleport","x":1}')).toBeUndefined();
    expect(decodeHostFrame('{"t":"teleport","x":1}')).toBeUndefined();
  });

  it('ignores malformed input', () => {
    for (const bad of ['', 'null', '[]', '{', 'not json', undefined, null, 42, []]) {
      expect(decodeClientFrame(bad)).toBeUndefined();
      expect(decodeHostFrame(bad)).toBeUndefined();
    }
  });

  it('drops unknown envelope fields, so nothing rides along into a handler argument', () => {
    const decoded = decodeClientFrame('{"t":"req","id":1,"ch":"accounts:list","a":[],"owner":"remote:evil","extra":{"x":1}}');
    expect(decoded).toEqual({ t: 'req', id: 1, ch: 'accounts:list', a: [] });
    expect(decoded && Object.keys(decoded)).toEqual(['t', 'id', 'ch', 'a']);
  });

  it('keeps an unknown channel so the dispatch can answer UNKNOWN_CHANNEL rather than leave the phone waiting', () => {
    expect(decodeClientFrame('{"t":"req","id":1,"ch":"mystery:method","a":[]}')).toEqual({ t: 'req', id: 1, ch: 'mystery:method', a: [] });
  });

  it('drops a req whose arguments are not a list, but accepts an absent list', () => {
    expect(decodeClientFrame('{"t":"req","id":1,"ch":"accounts:list","a":{"0":"x"}}')).toBeUndefined();
    expect(decodeClientFrame('{"t":"req","id":1,"ch":"accounts:list"}')).toEqual({ t: 'req', id: 1, ch: 'accounts:list', a: [] });
  });

  it('keeps an event whose type is unknown, so seq accounting survives, and reports it as unknown', () => {
    const frame = decodeHostFrame('{"t":"ev","seq":4,"e":{"type":"session.telepathy","x":1}}');
    expect(frame).toBeDefined();
    expect(frame?.t === 'ev' && isKnownEventType(frame.e.type)).toBe(false);
    expect(isKnownEventType('session.items')).toBe(true);
  });

  it('drops an unknown item delta op but keeps the rest of the frame', () => {
    const frame = decodeHostFrame('{"t":"items","seq":1,"conversationId":"conv-1","deltas":[{"op":"prepend","id":"a","add":"x"},{"op":"append","id":"b","add":"y"}]}');
    expect(frame?.t === 'items' && frame.deltas).toEqual([{ op: 'append', id: 'b', add: 'y' }]);
  });

  it('drops an unknown error code but keeps the message', () => {
    const frame = decodeHostFrame('{"t":"res","id":1,"ok":false,"e":{"message":"nope","code":"WAT"}}');
    expect(frame).toEqual({ t: 'res', id: 1, ok: false, e: { message: 'nope' } });
  });

  it('reads a bye reason it does not know as `other`, keeping the text the app shows', () => {
    expect(decodeHostFrame('{"t":"bye","reason":"solar-flare","message":"Something new"}')).toEqual({ t: 'bye', reason: 'other', message: 'Something new' });
  });

  it('refuses a hello from a platform it cannot render', () => {
    expect(decodeClientFrame('{"t":"hello","v":1,"device":{"id":"d","name":"n","platform":"toaster","app":"1"}}')).toBeUndefined();
  });

  it('never leaves an optional field present but undefined', () => {
    const frame = decodeClientFrame('{"t":"sub","focus":null}');
    expect(Object.keys(frame ?? {})).toEqual(['t', 'focus']);
  });
});

describe("a summary's background time limit (SessionSummary.backgroundLimit, optional: no version bump)", () => {
  const summary = {
    conversation: { id: 'conv-1', projectId: 'p-harbor', title: 'Wire up the berth booking page', cwd: '/Users/alex/Projects/harbor', createdAt: 1, updatedAt: 2, permissionMode: 'default', segments: [], origin: 'app' },
    status: 'running', accountId: 'acc-1', backgroundTasks: { running: 1, total: 1 },
    backgroundLimit: {
      state: 'soon', taskId: 'bdevsrv01', name: { title: 'The dev server', phrase: 'the dev server', mono: false }, command: 'npm run dev',
      stopAt: 1_700_001_800_000, startAt: 1_700_000_000_000, timeoutMs: 1_800_000, fromCall: false, moved: false, at: 1_700_001_500_000,
    },
  };

  it('rides the live lane inside summaries.changed, byte for byte, as every summary field does', () => {
    const frame = { t: 'ev', seq: 21, e: { type: 'summaries.changed', summaries: [summary] } } as unknown as HostFrame;
    expect(decodeHostFrame(encodeFrame(frame))).toEqual(frame);
    expect(laneForHostFrame(frame)).toBe('live');
  });

  it('passes a shape this build does not know through untouched: the phone reads the field leniently, not the transport', () => {
    const newer = { ...summary, backgroundLimit: { ...summary.backgroundLimit, state: 'paused', extra: { why: 'a newer Mac' } } };
    const frame = { t: 'ev', seq: 22, e: { type: 'summaries.changed', summaries: [newer] } } as unknown as HostFrame;
    expect(decodeHostFrame(encodeFrame(frame))).toEqual(frame);
    const older = { ...summary };
    delete (older as { backgroundLimit?: unknown }).backgroundLimit;
    expect(decodeHostFrame(encodeFrame({ t: 'ev', seq: 23, e: { type: 'summaries.changed', summaries: [older] } } as unknown as HostFrame))).toBeDefined();
  });
});

describe('lanes and limits', () => {
  it('puts transcript and task churn on bulk, terminals on term, state on live', () => {
    const items: MuxEvent = { type: 'session.items', conversationId: 'conv-1', items: [] };
    const data: MuxEvent = { type: 'terminal.data', terminalId: 'term-a', data: 'x' };
    const notice: MuxEvent = { type: 'notice', level: 'info', message: 'hi' };
    expect(laneForEvent(items)).toBe('bulk');
    expect(laneForEvent(data)).toBe('term');
    expect(laneForEvent(notice)).toBe('live');
    expect(laneForHostFrame({ t: 'ev', seq: 1, e: notice })).toBe('live');
    expect(laneForHostFrame({ t: 'res', id: 1, ok: true })).toBe('rpc');
    expect(laneForHostFrame({ t: 'bye', reason: 'quit' })).toBe('ctrl');
    expect(laneForClientFrame({ t: 'req', id: 1, ch: 'accounts:list', a: [] })).toBe('rpc');
    expect(laneForClientFrame({ t: 'ping', n: 1 })).toBe('ctrl');
  });

  it('never lets a control lane yield, and keeps the heartbeat under Heroku\'s 55 s idle close', () => {
    expect([...RESERVED_LANES].sort()).toEqual(['ctrl', 'live', 'rpc']);
    expect(PING_INTERVAL_MS).toBeLessThan(55_000);
    expect(MAX_FRAME_BYTES).toBeLessThan(WINDOW_BYTES);
  });

  it('lists every MuxEvent type once', () => {
    expect(new Set(MUX_EVENT_TYPES).size).toBe(MUX_EVENT_TYPES.length);
  });

  it("lists the session windows' events (the coalescer drops them all before the socket)", () => {
    for (const t of ['windows.changed', 'window.navigate', 'window.quitRefused', 'settings.changed'] as const) expect(MUX_EVENT_TYPES, t).toContain(t);
    expect(MUX_EVENT_TYPES).toHaveLength(34);
  });

  it("lists the in-app browser's events (the coalescer drops them all before the socket)", () => {
    for (const t of ['browser.view', 'browser.frame', 'browser.cursor', 'browser.favicon', 'browser.activity'] as const) {
      expect(MUX_EVENT_TYPES, t).toContain(t);
    }
  });
});

describe('the remote view types', () => {
  // These are the `remote` IPC group's view types, declared in @shared/models and re-exported here. They are built in a test to keep
  // them typechecked and to pin the one detail that matters: a pairing state carries the claiming device, never the six digits the
  // owner types at the Mac.
  it('describes a paired device and a pairing attempt without carrying the SAS', () => {
    const invite: RemotePairingInvite = {
      attemptId: 'pair-1', url: 'muxcode://pair?v=1&h=192.168.1.24&p=7845&s=pub&k=psk', expiresAt: 1_700_000_090_000,
    };
    const state: RemoteState = {
      enabled: true,
      host: '192.168.1.24',
      port: 7845,
      tailscale: false,
      addresses: ['192.168.1.24', 'tempo.local'],
      phase: 'listening',
      devices: [{ id: 'dev-1', name: 'Alex iPhone', platform: 'ios', pairedAt: 1_700_000_000_000, connected: true, caps: noCaps(), notify: true }],
      pairing: { attemptId: invite.attemptId, expiresAt: invite.expiresAt, claim: { device, from: '192.168.1.31' } },
    };
    expect(state.devices[0]?.caps.shell).toBe(false);
    expect(Object.keys(state.pairing?.claim ?? {})).not.toContain('sas');
    expect(JSON.stringify(state)).not.toContain('psk');
  });
});

describe('RemoteError', () => {
  it('carries a code the phone can branch on, across module copies', () => {
    const e = new RemoteError('NEEDS_CAP', 'Turn on Terminals');
    expect(isRemoteError(e)).toBe(true);
    expect(e.toFrameError()).toEqual({ message: 'Turn on Terminals', code: 'NEEDS_CAP' });
    expect(isRemoteError({ name: 'RemoteError', code: 'BAD_ARGS', message: 'x' })).toBe(true);
    expect(isRemoteError(new Error('plain'))).toBe(false);
    expect(isRemoteError({ name: 'RemoteError', code: 'MADE_UP' })).toBe(false);
  });
});
