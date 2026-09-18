// The append codec, and the property the whole compression stage rests on: expanding deltas reproduces the original items exactly
// (docs/REMOTE.md §2.4 step 3). Byte-identity, not deep equality: the JSON the Mac would have sent equals the JSON the phone rebuilds,
// so no second contract can grow above the transport.

import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { DeltaEncoder, DeltaExpander } from '@protocol/deltas';
import type { SessionItemsEvent } from '@protocol/coalesce';
import { decodeHostFrame, encodeFrame } from '@protocol/frames';

const streaming = (id: string, text: string): ChatItem =>
  ({ kind: 'assistant_text', id, messageId: 'm1', text, streaming: true, ts: 1_000, segmentIndex: 0, parentToolUseId: null });

/** What `withoutStreaming` leaves behind at the end of a block: the same item with the flag gone. */
const settled = (id: string, text: string): ChatItem =>
  ({ kind: 'assistant_text', id, messageId: 'm1', text, ts: 1_000, segmentIndex: 0, parentToolUseId: null });

const thinking = (id: string, text: string): ChatItem =>
  ({ kind: 'thinking', id, text, streaming: true, ts: 900, segmentIndex: 0, parentToolUseId: null });

const items = (list: ChatItem[], extra: Partial<SessionItemsEvent> = {}): SessionItemsEvent =>
  ({ type: 'session.items', conversationId: 'conv-1', items: list, ...extra });

/** Runs a whole turn through encode -> the wire -> decode -> expand, and returns the ops used and what the phone saw. */
function driveTurn(turn: SessionItemsEvent[]): { ops: string[][]; seen: SessionItemsEvent[]; resyncs: number } {
  const encoder = new DeltaEncoder();
  const expander = new DeltaExpander();
  const ops: string[][] = [];
  const seen: SessionItemsEvent[] = [];
  let resyncs = 0;
  let seq = 0;
  for (const event of turn) {
    const body = encoder.encode(event);
    ops.push(body.deltas.map((d) => d.op));
    // Through the real codec, so a frame that cannot survive JSON cannot pass this test either.
    const frame = decodeHostFrame(encodeFrame({ t: 'items', seq: seq++, ...body }));
    if (frame?.t !== 'items') throw new Error('the items frame did not survive the codec');
    const { t: _t, seq: _seq, ...decoded } = frame;
    const out = expander.expand(decoded);
    if (out.resync) resyncs += 1;
    seen.push(out.event);
  }
  return { ops, seen, resyncs };
}

describe('delta round trip', () => {
  it('expands a streaming turn byte-identically, and only appends what was added', () => {
    const turn: SessionItemsEvent[] = [
      items([streaming('m1:0', 'Let')]),
      items([streaming('m1:0', 'Let me')]),
      items([streaming('m1:0', 'Let me look at that file.')]),
      items([settled('m1:0', 'Let me look at that file.')]),          // withoutStreaming: the shape changed, so the whole item goes
      items([thinking('m1:1', 'The reducer')]),
      items([thinking('m1:1', 'The reducer rewrites text wholesale')]),
    ];
    const { ops, seen } = driveTurn(turn);
    expect(ops).toEqual([['put'], ['append'], ['append'], ['put'], ['put'], ['append']]);
    expect(seen.map((e) => JSON.stringify(e))).toEqual(turn.map((e) => JSON.stringify(e)));
  });

  it('sends the whole item when the text is rewritten rather than extended', () => {
    const turn: SessionItemsEvent[] = [
      items([streaming('m1:0', 'I will read src/main.ts')]),
      items([streaming('m1:0', 'I will read src/main.ts and')]),
      items([streaming('m1:0', 'Actually, let me search first.')]),    // not a prefix: a full put, never a corrupt append
      items([streaming('m1:0', 'Actually, let me search first. Done.')]),
    ];
    const { ops, seen } = driveTurn(turn);
    expect(ops).toEqual([['put'], ['append'], ['put'], ['append']]);
    expect(seen.map((e) => JSON.stringify(e))).toEqual(turn.map((e) => JSON.stringify(e)));
  });

  it('never appends across a change to any other field of the item', () => {
    const encoder = new DeltaEncoder();
    encoder.encode(items([streaming('m1:0', 'one')]));
    const moved: ChatItem = { kind: 'assistant_text', id: 'm1:0', messageId: 'm2', text: 'one two', streaming: true, ts: 1_000, segmentIndex: 0, parentToolUseId: null };
    expect(encoder.encode(items([moved])).deltas.map((d) => d.op)).toEqual(['put']);
  });

  it('never appends to an item that stopped being a text item', () => {
    const encoder = new DeltaEncoder();
    encoder.encode(items([streaming('same-id', 'text')]));
    const tool: ChatItem = { kind: 'tool_use', id: 'same-id', toolUseId: 'tu-1', name: 'Bash', input: {}, status: 'running', ts: 1_001, segmentIndex: 0 };
    expect(encoder.encode(items([tool])).deltas.map((d) => d.op)).toEqual(['put']);
    // and the text it used to hold is forgotten, so a later text item with that id starts again with a put
    expect(encoder.encode(items([streaming('same-id', 'text and more')])).deltas.map((d) => d.op)).toEqual(['put']);
  });

  it('carries reset, removedIds and earlier through unchanged', () => {
    const turn: SessionItemsEvent[] = [
      items([streaming('a', 'one'), streaming('b', 'two')]),
      items([streaming('b', 'two three')], { removedIds: ['a'] }),
      items([settled('z', 'fresh history')], { reset: true, earlier: { count: 300, messages: 42, taskItems: [] } }),
    ];
    const { ops, seen } = driveTurn(turn);
    expect(ops).toEqual([['put', 'put'], ['append'], ['put']]);
    expect(seen.map((e) => JSON.stringify(e))).toEqual(turn.map((e) => JSON.stringify(e)));
  });

  it('starts again after a reset, so a reset never leaves an append hanging off a discarded item', () => {
    const encoder = new DeltaEncoder();
    encoder.encode(items([streaming('m1:0', 'one')]));
    const body = encoder.encode(items([streaming('m1:0', 'one two')], { reset: true }));
    expect(body.deltas.map((d) => d.op)).toEqual(['put']);
    expect(body.reset).toBe(true);
  });

  it('forgets a removed id, so its reuse is a put', () => {
    const encoder = new DeltaEncoder();
    encoder.encode(items([streaming('a', 'one')]));
    encoder.encode(items([], { removedIds: ['a'] }));
    expect(encoder.encode(items([streaming('a', 'one two')])).deltas.map((d) => d.op)).toEqual(['put']);
  });
});

describe('expander safety', () => {
  it('asks for a resync instead of fabricating an item when an append has no base', () => {
    const expander = new DeltaExpander();
    const out = expander.expand({ conversationId: 'conv-1', deltas: [{ op: 'append', id: 'unknown', add: 'x' }] });
    expect(out.resync).toBe(true);
    expect(out.event.items).toEqual([]);
  });

  it('keeps per-conversation state apart', () => {
    const encoder = new DeltaEncoder();
    const expander = new DeltaExpander();
    encoder.encode({ type: 'session.items', conversationId: 'conv-1', items: [streaming('m1:0', 'one')] });
    const body = encoder.encode({ type: 'session.items', conversationId: 'conv-2', items: [streaming('m1:0', 'one two')] });
    expect(body.deltas.map((d) => d.op)).toEqual(['put']);
    expander.expand({ conversationId: 'conv-1', deltas: [{ op: 'put', item: streaming('m1:0', 'one') }] });
    expect(expander.expand({ conversationId: 'conv-2', deltas: [{ op: 'append', id: 'm1:0', add: '!' }] }).resync).toBe(true);
  });

  it('is per connection: a new encoder and expander pair never inherits a prefix', () => {
    const first = new DeltaEncoder();
    first.encode(items([streaming('m1:0', 'one')]));
    first.clear();
    expect(first.encode(items([streaming('m1:0', 'one two')])).deltas.map((d) => d.op)).toEqual(['put']);
  });

  it('shrinks a long turn to the bytes that were added', () => {
    const encoder = new DeltaEncoder();
    let text = '';
    let full = 0;
    let wire = 0;
    for (let i = 0; i < 200; i += 1) {
      text += 'a token of streamed assistant text. ';
      const event = items([streaming('m1:0', text)]);
      full += JSON.stringify(event).length;
      wire += JSON.stringify(encoder.encode(event)).length;
    }
    expect(wire).toBeLessThan(full / 10);
  });
});
