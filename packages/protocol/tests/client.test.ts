// src/client.ts: the caller's half — one method per channel, correlated by `id`, with the desktop's own types.
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS, splitChannel } from '@protocol/channels';
import { createRelayMux } from '@protocol/client';
import { RemoteError, isRemoteError, decodeClientFrame, encodeFrame, type ClientFrame } from '@protocol/frames';

function harness(o: { msgId?: (ch: string) => string | undefined } = {}) {
  const sent: ClientFrame[] = [];
  const mux = createRelayMux({ send: (f) => void sent.push(f), ...(o.msgId ? { msgId: o.msgId } : {}) });
  return { sent, mux };
}

const reqs = (sent: ClientFrame[]) => sent.filter((f): f is Extract<ClientFrame, { t: 'req' }> => f.t === 'req');

describe('createRelayMux', () => {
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

  it('sends one req per call, numbered from 1, and resolves it with the host\'s value', async () => {
    const { sent, mux } = harness();
    const first = mux.api.projects.list();
    const second = mux.api.conversations.send('conv-1', 'Plan the layout pass');
    expect(reqs(sent).map((f) => [f.id, f.ch, f.a])).toEqual([
      [1, 'projects:list', []],
      [2, 'conversations:send', ['conv-1', 'Plan the layout pass']],
    ]);
    expect(mux.inflight).toBe(2);

    // Out of order, as a relay may deliver them.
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

  it('ignores a reply to nothing, and leaves a partial reply pending', async () => {
    const { mux } = harness();
    const call = mux.api.accounts.list();
    mux.receive({ t: 'res', id: 99, ok: true, v: [] });               // a call that was already failed, or a duplicate
    mux.receive({ t: 'pong', n: 1 });                                  // not this module's business
    mux.receive({ t: 'res', id: 1, ok: true, v: [], part: [0, 2] });    // half a value: Phase 2 reassembles chunks
    expect(mux.inflight).toBe(1);
    mux.receive({ t: 'res', id: 1, ok: true, v: [] });
    expect(await call).toEqual([]);
  });

  it('fails every call in flight when the connection goes, and a transport that throws fails only its own call', async () => {
    const { mux } = harness();
    const a = mux.api.usage.getAll();
    const b = mux.api.activity.list(5);
    mux.failAll(new RemoteError('CANCELLED', 'MuxCode isn\'t running on your Mac.'));
    await expect(a).rejects.toThrow(/isn't running/);
    await expect(b).rejects.toThrow(/isn't running/);
    expect(mux.inflight).toBe(0);

    const broken = createRelayMux({ send: () => { throw new Error('socket closed'); } });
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
