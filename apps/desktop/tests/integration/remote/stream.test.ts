// The event pipeline over the real socket (docs/REMOTE.md §2.4, §2.5): a fake-CLI turn streaming to the probe as it runs, the
// append deltas rebuilding the transcript byte for byte, the subscription filter, and what happens when the phone stops acking.
//
// This is where Phase 2's numbers come from. Each test prints a `[measured]` line — time to the first streamed item, bytes for a
// whole turn, frames per turn — because the mobile budget of §9 is supposed to be measured here rather than assumed, and because
// the binding constraint on a LAN is the phone's own decoding rather than the bandwidth.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { WINDOW_BYTES } from '@protocol/frames';
import type { ChatItem } from '@shared/chat';
import type { MuxEvent } from '@shared/ipc';
import { measured, startHarness, seedProject, waitFor, type RemoteHarness } from './harness';

let h: RemoteHarness;

beforeEach(async () => {
  // A turn that really streams: the fake CLI's `slow` scenario replies word by word, which is what the delta encoder sees from a
  // real one. The default reply arrives inside a single flush window and would only ever produce `put` deltas.
  h = await startHarness({ claudeEnv: { FAKE_CLAUDE_SLOW_MS: '900', FAKE_CLAUDE_SLOW_TICK_MS: '60' } });
});

afterEach(async () => {
  await h?.cleanup();
});

/** The items the phone holds for a conversation, by id, so they can be compared with the desktop's own. */
function byId(items: readonly ChatItem[]): Map<string, ChatItem> {
  return new Map(items.map((i) => [i.id, i]));
}

describe('streaming a turn', () => {
  it('streams while the turn runs, and the deltas re-expand to the desktop\'s own items byte for byte', async () => {
    await h.startRemote({ clock: 'real' });
    const { conversationId } = await seedProject(h);
    fs.writeFileSync(path.join(h.home.home, '.claude', '.fake-scenario'), 'slow');
    const { probe } = await h.pair();

    // The cold sync of §2.5: open the conversation, then subscribe. `conversations.open` is authoritative and the stream is applied
    // on top of it, which is exactly the order the phone will use.
    const opened = await probe.api.conversations.open(conversationId, { limit: 60 });
    probe.seed(conversationId, { items: opened.items, earlier: opened.earlier });
    probe.subscribe({ focus: conversationId });

    const ops = { put: 0, append: 0 };
    let itemFrames = 0;
    probe.on((f) => {
      if (f.t !== 'items') return;
      itemFrames++;
      for (const d of f.deltas) ops[d.op]++;
    });

    const before = probe.stats;
    const startedAt = Date.now();
    probe.markSent();
    await probe.api.conversations.send(conversationId, 'Summarise the layout pass in a couple of sentences');

    await waitFor(() => probe.items(conversationId).some((i) => i.kind === 'turn_result'), "the turn to finish on the phone", 30_000);
    const turnMs = Date.now() - startedAt;
    // The desktop keeps flushing for a beat after `turn_result`; give the last `items` frame time to land before comparing.
    await new Promise((r) => setTimeout(r, 400));

    // The guarded append is what makes a streaming reply cheap; a turn that produced none would mean the encoder never fired.
    expect(ops.append).toBeGreaterThan(0);
    expect(itemFrames).toBeGreaterThan(3);

    const desktop = byId((await h.api.conversations.open(conversationId)).items);
    const phone = byId(probe.items(conversationId));
    let compared = 0;
    for (const [id, item] of phone) {
      const mine = desktop.get(id);
      if (!mine) continue;
      // Byte for byte, not merely deep-equal: the expander rebuilds an item by spreading the previous one, so even the key order
      // survives — which is what keeps the delta codec from leaking upward into a second contract (§2.4 step 3).
      expect(JSON.stringify(item), `item ${id} (${item.kind})`).toBe(JSON.stringify(mine));
      compared++;
    }
    expect(compared).toBeGreaterThanOrEqual(3);
    expect(phone.size).toBe(desktop.size);
    const reply = [...phone.values()].find((i) => i.kind === 'assistant_text');
    expect(reply && 'text' in reply ? reply.text.length : 0).toBeGreaterThan(20);

    // `session.state` is never filtered out: it drives every badge and the Approvals inbox (§2.4 step 1).
    expect(probe.events.some((e) => e.type === 'session.state' && e.state.conversationId === conversationId)).toBe(true);

    const bytes = probe.stats.bytesIn - before.bytesIn;
    const frames = probe.stats.framesIn - before.framesIn;
    measured(
      `one streaming turn: first item ${probe.firstStreamedItemMs} ms after send · ${turnMs} ms end to end · ` +
        `${bytes} bytes in over ${frames} frames (${ops.put} put, ${ops.append} append deltas) · ${probe.stats.bytesOut - before.bytesOut} bytes out`,
    );
    expect(probe.firstStreamedItemMs).toBeLessThan(5_000);
  }, 60_000);

  it('sends nothing for a conversation the device is not watching, and still sends its state', async () => {
    await h.startRemote({ clock: 'real' });
    const { projectId, conversationId, accountId } = await seedProject(h);
    const other = await h.api.conversations.create(projectId, { accountId });
    const { probe } = await h.pair();
    probe.subscribe({ focus: conversationId });

    // A turn started at the Mac, in a conversation the phone is not looking at.
    await h.api.conversations.send(other.id, 'Plan the layout pass');
    await waitFor(
      () => h.events.some((e) => e.type === 'session.items' && e.conversationId === other.id && e.items.some((i) => i.kind === 'turn_result')),
      "the window's turn",
      30_000,
    );
    await new Promise((r) => setTimeout(r, 300));

    // Its transcript is scoped away before it ever reaches the socket, but its state is not: the phone still shows the session as
    // busy, and the Approvals inbox still works for it (§2.4 step 1).
    expect(probe.items(other.id)).toHaveLength(0);
    expect(probe.events.some((e) => e.type === 'session.state' && e.state.conversationId === other.id)).toBe(true);
  }, 60_000);

  it('sends live agent activity only for a conversation the device names in `agents`, not because a Mac window watches it', async () => {
    await h.startRemote({ clock: 'real' });
    const { conversationId } = await seedProject(h);
    const { probe } = await h.pair();
    probe.subscribe({ focus: conversationId });
    await h.api.conversations.send(conversationId, 'Plan the layout pass');   // a conversation has a transcript from its first turn
    const transcript = await waitFor(() => h.services.store.getConversation(conversationId)?.segments.at(-1)?.transcriptPath, 'the transcript');
    // A sub-agent of the session writing its transcript (TF 5.8 layout), in the temp profile the harness made.
    const agentFile = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents', 'agent-a5555555555555555.jsonl');
    let n = 0;
    const write = () => {
      fs.mkdirSync(path.dirname(agentFile), { recursive: true });
      fs.appendFileSync(agentFile, `${JSON.stringify({
        type: 'user', isSidechain: true, agentId: 'a5555555555555555', uuid: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
        timestamp: new Date().toISOString(), cwd: h.repo, message: { role: 'user', content: `Check the layout pass, part ${n}` },
      })}\n`);
    };
    const reached = (events: readonly MuxEvent[]) =>
      events.some((e) => e.type === 'session.agentActivity' && e.agents.some((a) => a.agentId === 'a5555555555555555'));

    await h.api.conversations.watchAgents(conversationId);   // the window's Agents tab
    write();
    await waitFor(() => reached(h.events), "the window's agent activity");
    await new Promise((r) => setTimeout(r, 400));
    expect(probe.events.some((e) => e.type === 'session.agentActivity')).toBe(false);

    probe.subscribe({ agents: [conversationId] });
    expect((await probe.api.conversations.watchAgents(conversationId)).map((a) => a.agentId)).toEqual(['a5555555555555555']);
    expect(h.services.agentActivity.refs(conversationId)).toBe(2);   // one per owner, one tail
    write();
    await waitFor(() => reached(probe.events), "the phone's agent activity");

    await probe.api.conversations.unwatchAgents(conversationId);
    await h.api.conversations.unwatchAgents(conversationId);
    expect(h.services.agentActivity.refs(conversationId)).toBe(0);
  });

  it('never gives a phone the desktop\'s page pictures or a Read\'s lines from disk (§5.8f), in events or in the watch reply', async () => {
    await h.cleanup();
    const captured: string[] = [];
    h = await startHarness({
      pageCapturer: {
        capture: async (url) => {
          captured.push(url);
          return { ok: true, jpeg: Buffer.alloc(64, 1), width: 1024, height: 640 };
        },
        owns: () => false,
        dispose: () => undefined,
      },
    });
    await h.startRemote({ clock: 'real' });
    const { conversationId } = await seedProject(h);
    const { probe } = await h.pair();
    probe.subscribe({ focus: conversationId, agents: [conversationId] });
    await h.api.conversations.send(conversationId, 'Research the berths');
    const transcript = await waitFor(() => h.services.store.getConversation(conversationId)?.segments.at(-1)?.transcriptPath, 'the transcript');
    const subagents = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
    fs.mkdirSync(subagents, { recursive: true });
    let n = 0;
    const record = (agentId: string, type: 'user' | 'assistant', message: unknown) => `${JSON.stringify({
      type, isSidechain: true, agentId, uuid: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, timestamp: new Date().toISOString(),
      cwd: h.repo, message,
    })}\n`;
    // One agent thinking after a WebFetch (its page is loaded), one reading a project file (its lines are read from disk).
    fs.appendFileSync(path.join(subagents, 'agent-a6666666666666666.jsonl'), [
      record('a6666666666666666', 'user', { role: 'user', content: 'Find the berth price.' }),
      record('a6666666666666666', 'assistant', { id: 'msg_w', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_w', name: 'WebFetch', input: { url: 'https://example.com/berths', prompt: 'Price?' } }] }),
      record('a6666666666666666', 'user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_w', content: 'A berth costs 42.' }] }),
    ].join(''));
    fs.appendFileSync(path.join(subagents, 'agent-a7777777777777777.jsonl'), [
      record('a7777777777777777', 'user', { role: 'user', content: 'Read the app.' }),
      record('a7777777777777777', 'assistant', { id: 'msg_r', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_r', name: 'Read', input: { file_path: path.join(h.repo, 'src', 'app.ts') } }] }),
    ].join(''));
    const enriched = (events: readonly MuxEvent[]) => events.some((e) => e.type === 'session.agentActivity'
      && e.agents.some((a) => a.current?.preview?.kind === 'web' && a.current.preview.snapshot?.state === 'ready')
      && e.agents.some((a) => a.current?.preview?.kind === 'read' && a.current.preview.content?.state === 'lines'));

    await h.api.conversations.watchAgents(conversationId);   // the window's Agents tab: pictures and lines
    await waitFor(() => enriched(h.events), 'the desktop\'s decorated monitors');
    expect(captured).toEqual(['https://example.com/berths']);

    const seed = await probe.api.conversations.watchAgents(conversationId);
    expect(seed.map((a) => a.agentId).sort()).toEqual(['a6666666666666666', 'a7777777777777777']);
    expect(seed.find((a) => a.agentId === 'a6666666666666666')?.current?.preview).toMatchObject({ kind: 'web', result: 'A berth costs 42.' });
    expect(seed.find((a) => a.agentId === 'a7777777777777777')?.current?.preview).toMatchObject({ kind: 'read', path: 'src/app.ts' });
    fs.appendFileSync(path.join(subagents, 'agent-a6666666666666666.jsonl'), record('a6666666666666666', 'user', { role: 'user', content: 'And the fees?' }));
    await waitFor(() => probe.events.some((e) => e.type === 'session.agentActivity' && e.agents.length === 2), 'the phone\'s agent activity');
    const phone = JSON.stringify([seed, probe.events.filter((e) => e.type === 'session.agentActivity')]);
    expect(phone).not.toContain('"snapshot"');
    expect(phone).not.toContain('"content"');
    expect(phone).not.toContain('muxcode-image://snapshot');
    expect(phone).not.toContain('export const app');
    // The desktop still has both.
    expect(enriched(h.events)).toBe(true);

    await probe.api.conversations.unwatchAgents(conversationId);
    await h.api.conversations.unwatchAgents(conversationId);
  });

  it('moves a phone that is on the Sessions list within one live flush, with no conversation focused', async () => {
    await h.startRemote({ clock: 'real' });
    const { conversationId } = await seedProject(h);
    const { probe } = await h.pair();
    // The screen the complaint was about: the owner is on the Sessions list, so nothing is focused and every status frame is live-lane.
    // That used to mean FLUSH_OTHER_MS (1 s) for the whole device — the slowest cadence in the pipeline, on the one screen where the
    // owner is watching status.
    probe.subscribe({ focus: null });

    // Measured from the Mac's own emit, taken synchronously off the bus, so this is hop 2 alone and not the fake CLI's spawn.
    let macAt = 0;
    let phoneAt = 0;
    const stop = h.services.onEvent((e) => { if (e.type === 'summaries.changed' && macAt === 0) macAt = Date.now(); });
    probe.on((f) => { if (phoneAt === 0 && f.t === 'ev' && f.e.type === 'summaries.changed') phoneAt = Date.now(); });

    void probe.api.conversations.send(conversationId, 'Summarise the layout pass in a couple of sentences');
    await waitFor(() => macAt > 0 && phoneAt > 0, 'the Sessions list to hear that the turn started', 15_000);
    stop?.();
    measured(`Sessions-list latency: ${phoneAt - macAt} ms on the wire, with nothing focused`);
    // FLUSH_LIVE_MS is 125; the margin is for a loaded CI box rather than for a second cadence hiding behind it.
    expect(phoneAt - macAt).toBeLessThan(400);
  });
});

describe('backpressure', () => {
  it('holds the yielding lanes when the phone stops acking, keeps answering on the reserved ones, and resumes on the next ack', async () => {
    await h.startRemote({ clock: 'real' });
    const { conversationId } = await seedProject(h);
    const { probe, deviceId } = await h.pair();

    // A terminal is the cheapest way to produce a few hundred kilobytes of `term`-lane traffic. `shell` is the capability §3.2 puts
    // it behind, and the ownership the guard checks is the owner scope's, which the harness stands in for.
    await h.arm(deviceId, { shell: true });
    const { terminalId } = await probe.api.terminal.open(conversationId, { cols: 80, rows: 24, kind: 'shell' });
    h.ownTerminal(terminalId);
    probe.subscribe({ focus: conversationId, terminals: [terminalId] });

    // Count what the shell produced and what actually reached the phone, so the assertion is "the Mac held output back" rather than
    // a byte threshold that would only be true on one machine.
    let produced = 0;
    let arrived = 0;
    h.services.onEvent((e) => {
      if (e.type === 'terminal.data' && e.terminalId === terminalId) produced += e.data.length;
    });
    probe.on((f) => {
      if (f.t === 'ev' && f.e.type === 'terminal.data') arrived += f.e.data.length;
    });

    probe.setAutoAck(false);                       // the phone stops acking: the Mac's 256 KB window fills and stays full
    const before = probe.stats.bytesIn;
    // Twelve 50 KB bursts of base64 — incompressible, so the record layer's DEFLATE cannot shrink them and 600 KB on the wire really
    // is 600 KB. A quarter of a second apart, so the coalescer does not merge them into one frame above the 160 KB cap.
    const total = 12 * 50_001;
    await probe.api.terminal.write(terminalId, "i=0; while [ $i -lt 12 ]; do head -c 50000 /dev/urandom | base64 | tr -d '\\n' | head -c 50000; echo; sleep 0.3; i=$((i+1)); done\n");
    await waitFor(() => produced >= total, 'the shell to produce its output', 40_000);

    let last = -1;
    let stable = 0;
    await waitFor(() => {
      const now = probe.stats.bytesIn;
      stable = now === last ? stable + 1 : 0;
      last = now;
      return stable >= 25;                          // half a second with nothing arriving: the window is full, not the shell slow
    }, 'the stream to stall against a full window', 30_000);

    const stalled = probe.stats.bytesIn - before;
    const arrivedAtStall = arrived;
    expect(arrived).toBeGreaterThan(64 * 1024);     // it streamed…
    expect(arrived).toBeLessThan(produced);         // …and then the `term` lane gave way, holding the rest (§2.5)
    expect(stalled).toBeLessThan(WINDOW_BYTES * 1.6);

    // `ctrl` and `rpc` hold a reserve and never yield: an approval and its answer must not queue behind transcript bytes (§2.5).
    const answeredAt = Date.now();
    expect((await probe.api.app.getInfo()).name).toBe('MuxCode');
    const rpcMs = Date.now() - answeredAt;
    expect(rpcMs).toBeLessThan(5_000);
    expect(probe.closed).toBe(false);

    // One ack is enough, because it is cumulative: the lanes come back in the reverse of the order they gave way in.
    probe.setAutoAck(true);
    await waitFor(() => arrived >= produced, 'the held lane to drain once the ack lands', 30_000);

    measured(
      `backpressure: ${stalled} sealed bytes reached the phone before the ${WINDOW_BYTES} B window filled ` +
        `(${arrivedAtStall} of ${produced} raw bytes had arrived), rpc still answered in ${rpcMs} ms, and all ${produced} arrived after one ack`,
    );
    await probe.api.terminal.close(terminalId);
  }, 60_000);
});
