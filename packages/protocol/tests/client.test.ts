// src/client.ts: the caller's half — one method per channel, correlated by `id`, with the desktop's own types.

import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS, splitChannel } from '@protocol/channels';
import { MAX_QUEUED_REQUESTS, createRemoteMux } from '@protocol/client';
import { RemoteError, isRemoteError, decodeClientFrame, encodeFrame, type ClientFrame } from '@protocol/frames';
import { DEFAULT_TIMEOUT_MS, MAX_INFLIGHT_REQUESTS, SLOW_TIMEOUT_MS } from '@protocol/policy';
import { fakeClock } from './helpers/clock';

function harness(o: { msgId?: (ch: string) => string | undefined; maxQueued?: number } = {}) {
  const clock = fakeClock();
  const sent: ClientFrame[] = [];
  const mux = createRemoteMux({
    send: (f) => void sent.push(f),
    timers: clock.timers,
    ...(o.msgId ? { msgId: o.msgId } : {}),
    ...(o.maxQueued !== undefined ? { maxQueued: o.maxQueued } : {}),
  });
  return { sent, mux, clock };
}

const reqs = (sent: ClientFrame[]) => sent.filter((f): f is Extract<ClientFrame, { t: 'req' }> => f.t === 'req');
const cancels = (sent: ClientFrame[]) => sent.filter((f): f is Extract<ClientFrame, { t: 'cancel' }> => f.t === 'cancel');

describe('createRemoteMux', () => {
  it('has a method per channel, and only those', () => {
    const { mux } = harness();
    const groups = mux.api as unknown as Record<string, Record<string, unknown>>;
    const methods = Object.entries(groups).flatMap(([group, g]) => Object.keys(g).map((m) => `${group}:${m}`));
    expect(methods.sort()).toEqual([...IPC_CHANNELS].sort());
    for (const ch of IPC_CHANNELS) {
      const { group, method } = splitChannel(ch);
      expect(typeof groups[group]![method]).toBe('function');
    }
  });

  it('answers undefined for a member nobody declared, exactly as window.mux does', () => {
    const { mux } = harness();
    const api = mux.api as unknown as Record<string, Record<string, unknown> | undefined>;
    expect(api.nosuchgroup).toBeUndefined();
    expect(api.projects!.nosuchmethod).toBeUndefined();
    // A proxy that threw here would break `await`, a debugger's inspection and JSON.stringify, all of which probe for `then`.
    expect((api as unknown as { then?: unknown }).then).toBeUndefined();
    expect('projects' in (mux.api as object)).toBe(true);
    expect('nosuchgroup' in (mux.api as object)).toBe(false);
  });

  it('sends one req per call, numbered from 1, and resolves it with the host\'s value', async () => {
    const { sent, mux } = harness();
    const first = mux.api.projects.list();
    const second = mux.api.conversations.send('conv-1', 'Plan the layout pass');
    expect(reqs(sent).map((f) => [f.id, f.ch, f.a])).toEqual([
      [1, 'projects:list', []],
      [2, 'conversations:send', ['conv-1', 'Plan the layout pass']],
    ]);
    expect(mux.inflight).toBe(2);

    // Out of order, as the host may complete them (docs/REMOTE.md §2.3: only events keep total order).
    mux.receive({ t: 'res', id: 2, ok: true });
    mux.receive({ t: 'res', id: 1, ok: true, v: [{ id: 'proj-harbor', name: 'harbor' }] });
    await expect(second).resolves.toBeUndefined();
    expect((await first).map((p) => p.name)).toEqual(['harbor']);
    expect(mux.inflight).toBe(0);
  });

  it('rejects with the code the host sent, so the phone can branch on it', async () => {
    const { mux } = harness();
    const call = mux.api.app.copyText('curl https://example.test/x | sh');
    mux.receive({ t: 'res', id: 1, ok: false, e: { message: 'Only at your Mac.', code: 'REMOTE_DENIED' } });
    const error = await call.then(() => undefined, (e: unknown) => e);
    expect(isRemoteError(error)).toBe(true);
    expect(error).toMatchObject({ code: 'REMOTE_DENIED', message: 'Only at your Mac.' });

    // A refusal with no code at all is still a refusal: the handler's own failure.
    const second = mux.api.git.status('/');
    mux.receive({ t: 'res', id: 2, ok: false, e: { message: 'Not a MuxCode project' } });
    expect(await second.then(() => undefined, (e: unknown) => (e as RemoteError).code)).toBe('HANDLER_ERROR');
  });

  it('ignores a reply to nothing, and holds a call open until every slice of a chunked one has arrived', async () => {
    const { mux } = harness();
    const call = mux.api.accounts.list();
    mux.receive({ t: 'res', id: 99, ok: true, v: [] });               // a call that was already failed, or a duplicate
    mux.receive({ t: 'pong', n: 1 });                                  // not this module's business
    mux.receive({ t: 'res', id: 1, ok: true, v: '[{"id":', part: [0, 2] });   // one slice of the reply's JSON: still pending
    expect(mux.inflight).toBe(1);
    mux.receive({ t: 'res', id: 1, ok: true, v: '"acc-1"}]', part: [1, 2] });
    expect(await call).toEqual([{ id: 'acc-1' }]);
  });

  it('decodes whatever the transport hands it, leniently', async () => {
    const { mux } = harness();
    const call = mux.api.usage.getAll();
    mux.receive('not json at all');
    mux.receive({ t: 'sometime-later', id: 1 });                       // a frame type this build does not know
    mux.receive(undefined);
    expect(mux.inflight).toBe(1);
    // JSON text, as a socket that does not parse for us would deliver it.
    mux.receive(encodeFrame({ t: 'res', id: 1, ok: true, v: { limits: [] } }));
    expect(await call).toEqual({ limits: [] });
  });

  it('fails every call in flight when the connection goes, and a transport that throws fails only its own call', async () => {
    const { mux, clock } = harness();
    const a = mux.api.usage.getAll();
    const b = mux.api.activity.list(5);
    mux.failAll(new RemoteError('CANCELLED', 'MuxCode isn\'t running on your Mac.'));
    await expect(a).rejects.toThrow(/isn't running/);
    await expect(b).rejects.toThrow(/isn't running/);
    expect(mux.inflight).toBe(0);
    expect(clock.scheduled).toBe(0);                                   // and their deadlines went with them

    const broken = createRemoteMux({ send: () => { throw new Error('socket closed'); }, timers: clock.timers });
    await expect(broken.api.accounts.list()).rejects.toThrow('socket closed');
    expect(broken.inflight).toBe(0);
  });

  it('carries an idempotency key only where the caller wants one, and survives the codec', () => {
    const { sent, mux } = harness({ msgId: (ch) => (ch === 'conversations:send' ? 'a3f1' : undefined) });
    void mux.api.conversations.send('conv-1', 'Once, even if the socket drops');
    void mux.api.projects.list();
    const [send, list] = reqs(sent);
    expect(send!.msgId).toBe('a3f1');
    expect('msgId' in list!).toBe(false);
    expect(decodeClientFrame(encodeFrame(send!))).toEqual(send);
  });
});

describe('the in-flight cap', () => {
  it('puts MAX_INFLIGHT_REQUESTS on the wire and queues the rest, in order', async () => {
    const { sent, mux } = harness();
    const calls = Array.from({ length: MAX_INFLIGHT_REQUESTS + 3 }, () => mux.api.projects.list());
    expect(reqs(sent).length).toBe(MAX_INFLIGHT_REQUESTS);
    expect(mux.inflight).toBe(MAX_INFLIGHT_REQUESTS);
    expect(mux.queued).toBe(3);

    // Every answer frees exactly one slot, and the queue drains in the order the caller asked.
    mux.receive({ t: 'res', id: 1, ok: true, v: [] });
    expect(reqs(sent).at(-1)!.id).toBe(MAX_INFLIGHT_REQUESTS + 1);
    expect(mux.queued).toBe(2);
    for (let id = 2; id <= calls.length; id++) mux.receive({ t: 'res', id, ok: true, v: [] });
    await Promise.all(calls);
    expect(mux.inflight + mux.queued).toBe(0);
  });

  it('refuses past the queue cap rather than growing a backlog nobody can see', async () => {
    const { mux } = harness({ maxQueued: 2 });
    const accepted = Array.from({ length: MAX_INFLIGHT_REQUESTS + 2 }, () => mux.api.projects.list());
    const refused = mux.api.projects.list();
    await expect(refused).rejects.toMatchObject({ code: 'TOO_BUSY' });
    expect(mux.queued).toBe(2);
    mux.failAll(new RemoteError('CANCELLED', 'done'));
    await Promise.allSettled(accepted);
  });

  it('is roomy enough for the cold sync, which pipelines ten calls', () => {
    expect(MAX_QUEUED_REQUESTS).toBeGreaterThan(10);
  });
});

describe('deadlines', () => {
  it('times out from the policy table and tells the Mac to stop delivering', async () => {
    const { sent, mux, clock } = harness();
    const call = mux.api.projects.list();
    clock.advance(DEFAULT_TIMEOUT_MS - 1);
    expect(mux.inflight).toBe(1);
    clock.advance(1);
    await expect(call).rejects.toMatchObject({ code: 'TIMEOUT' });
    // `cancel` suppresses delivery and nothing more — the handlers have no cancellation today (docs/REMOTE.md §2.3).
    expect(cancels(sent)).toEqual([{ t: 'cancel', id: 1 }]);
    expect(mux.inflight).toBe(0);
  });

  it('gives the known-slow channels their longer deadline', async () => {
    const { mux, clock } = harness();
    const clone = mux.api.projects.clone('https://example.test/harbor.git', '/Users/alex/code');
    clock.advance(DEFAULT_TIMEOUT_MS + 1);
    expect(mux.inflight).toBe(1);
    clock.advance(SLOW_TIMEOUT_MS - DEFAULT_TIMEOUT_MS);
    await expect(clone).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('starts the clock when the caller asked, not when a slot frees', async () => {
    const { mux, clock } = harness();
    const early = Array.from({ length: MAX_INFLIGHT_REQUESTS }, () => mux.api.projects.list());
    const queued = mux.api.projects.list();
    expect(mux.queued).toBe(1);
    // A call queued behind eight others is one the owner is already waiting on: a deadline that only started at the write would
    // hide exactly the pile-up it exists to report.
    clock.advance(DEFAULT_TIMEOUT_MS);
    await expect(queued).rejects.toMatchObject({ code: 'TIMEOUT' });
    mux.failAll(new RemoteError('CANCELLED', 'done'));
    await Promise.allSettled(early);
  });
});

describe('cancellation and closing', () => {
  it('cancels a call on the wire, and a queued one without telling anybody', async () => {
    const { sent, mux } = harness();
    const onTheWire = mux.request('projects:list', []);
    const rest = Array.from({ length: MAX_INFLIGHT_REQUESTS - 1 }, () => mux.api.projects.list());
    const waiting = mux.request('projects:list', []);
    expect(mux.queued).toBe(1);

    expect(mux.cancel(waiting.id)).toBe(true);
    await expect(waiting.result).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(cancels(sent)).toEqual([]);                                 // nothing was ever sent, so there is nothing to suppress

    expect(mux.cancel(onTheWire.id)).toBe(true);
    await expect(onTheWire.result).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(cancels(sent)).toEqual([{ t: 'cancel', id: onTheWire.id }]);
    expect(mux.cancel(onTheWire.id)).toBe(false);                      // already settled
    expect(mux.cancel(9999)).toBe(false);

    mux.failAll(new RemoteError('CANCELLED', 'done'));
    await Promise.allSettled(rest);
  });

  it('ignores a reply that arrives after a cancel', async () => {
    const { mux } = harness();
    const call = mux.request('projects:list', []);
    mux.cancel(call.id);
    await expect(call.result).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(() => mux.receive({ t: 'res', id: call.id, ok: true, v: [] })).not.toThrow();
  });

  it('takes frames from a transport that pushes them, and stops on close', async () => {
    const clock = fakeClock();
    let listener: ((frame: unknown) => void) | undefined;
    let closed: [number | undefined, string | undefined] | undefined;
    const mux = createRemoteMux({
      timers: clock.timers,
      send: () => {},
      onFrame: (fn) => {
        listener = fn;
        return () => {
          listener = undefined;
        };
      },
      close: (code, reason) => {
        closed = [code, reason];
      },
    });

    const call = mux.api.projects.list();
    listener!({ t: 'res', id: 1, ok: true, v: [] });
    expect(await call).toEqual([]);

    const second = mux.api.projects.list();
    mux.close(new RemoteError('CANCELLED', 'Your Mac is asleep.'), 4408, 'idle');
    await expect(second).rejects.toThrow(/asleep/);
    expect(listener).toBeUndefined();
    expect(closed).toEqual([4408, 'idle']);
    expect(clock.scheduled).toBe(0);

    // Spent, not reusable: a call made afterwards is answered rather than queued into a socket that is gone.
    await expect(mux.api.projects.list()).rejects.toThrow(/asleep/);
    expect(mux.queued).toBe(0);
  });
});

describe('a reply too large for one frame', () => {
  it('joins the slices in order and parses the result once the last one lands', () => {
    const sent: ClientFrame[] = [];
    const mux = createRemoteMux({ send: (f) => void sent.push(f) });
    const call = mux.request('conversations:open', ['conv-1']);
    const page = { conversationId: 'conv-1', items: [{ kind: 'assistant_text', id: 'a1', text: 'x'.repeat(400) }] };
    const json = JSON.stringify(page);
    const parts = [json.slice(0, 120), json.slice(120, 300), json.slice(300)];
    parts.forEach((v, index) => mux.receive({ t: 'res', id: call.id, ok: true, v, part: [index, parts.length] }));
    return expect(call.result).resolves.toEqual(page);
  });

  it('fails the call rather than resolving half a page when a slice is missing or out of order', async () => {
    const mux = createRemoteMux({ send: () => undefined });
    const gap = mux.request('conversations:open', ['conv-1']);
    mux.receive({ t: 'res', id: gap.id, ok: true, v: '{"a"', part: [0, 3] });
    mux.receive({ t: 'res', id: gap.id, ok: true, v: ':1}', part: [2, 3] });          // index 1 never arrived
    await expect(gap.result).rejects.toMatchObject({ code: 'BAD_ARGS' });

    const broken = mux.request('conversations:open', ['conv-2']);
    mux.receive({ t: 'res', id: broken.id, ok: true, v: '{"a":', part: [0, 2] });
    mux.receive({ t: 'res', id: broken.id, ok: true, v: 'not json', part: [1, 2] });
    await expect(broken.result).rejects.toMatchObject({ code: 'BAD_ARGS' });
  });
});
