// packages/shared/src/transcript/items.ts (ARCHITECTURE §3, §4 `session.items`): upsert by id, reset replaces all, removedIds drop
// retracted output, and the `earlier` filter that keeps an unloaded older item out of the end of the list.
// Moved here from tests/unit/renderer/session/* with the functions themselves: every client folds `session.items` with these.
// Placeholder data only.
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { EarlierHistory } from '@shared/ipc';
import { applyItemsEvent, removeItems, upsertItems } from '@shared/transcript/items';

let seq = 0;
const base = () => ({ ts: 1_000 + ++seq, segmentIndex: 0 });

const user = (id: string, text: string): ChatItem => ({ kind: 'user', id, text, ...base() });
const text = (id: string, body: string, extra: Partial<Extract<ChatItem, { kind: 'assistant_text' }>> = {}): ChatItem =>
  ({ kind: 'assistant_text', id, text: body, ...base(), ...extra });
const tool = (id: string, name: string, input: unknown): ChatItem =>
  ({ kind: 'tool_use', id, toolUseId: `toolu_${id}`, name, input, status: 'done', ...base() });

const ids = (items: ChatItem[]) => items.map((i) => i.id);

/** Tiny deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('upsertItems', () => {
  it('replaces an existing id in place and appends new ids', () => {
    const a = user('a', 'hi');
    const b = text('b', 'Work', { streaming: true });
    let s = upsertItems([], {}, [a, b]);
    const committed = text('b', 'Working on it');
    s = upsertItems(s.items, s.index, [committed, text('c', 'more')]);
    expect(ids(s.items)).toEqual(['a', 'b', 'c']);
    expect(s.items[1]).toBe(committed);
    expect(s.index).toEqual({ a: 0, b: 1, c: 2 });
  });

  it('collapses duplicate ids inside one batch and returns the same arrays when nothing changed', () => {
    const b1 = text('b', 'W', { streaming: true });
    const b2 = text('b', 'Wo', { streaming: true });
    const s = upsertItems([], {}, [b1, b2, b2]);
    expect(s.items).toEqual([b2]);
    const same = upsertItems(s.items, s.index, [b2]);
    expect(same.items).toBe(s.items);
    expect(same.index).toBe(s.index);
  });

  it('reset replaces everything (and dedupes)', () => {
    const s = upsertItems([user('a', 'x')], { a: 0 }, [text('z', '1'), text('z', '2'), user('y', 'q')], true);
    expect(ids(s.items)).toEqual(['z', 'y']);
    expect((s.items[0] as Extract<ChatItem, { kind: 'assistant_text' }>).text).toBe('2');
  });

  it('recovers from a stale index without duplicating the item', () => {
    const list = [user('a', 'x'), text('b', 'y')];
    const s = upsertItems(list, { a: 1, b: 0 }, [text('b', 'y2')]);
    expect(ids(s.items)).toEqual(['a', 'b']);
    expect(s.index.b).toBe(1);
  });

  it('never duplicates ids and matches Map semantics across random upserts and resets', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed);
      let state = upsertItems([], {}, []);
      let model = new Map<string, ChatItem>();
      for (let step = 0; step < 120; step++) {
        const n = Math.floor(r() * 6);
        const batch = Array.from({ length: n }, (_, k) => text(`i${Math.floor(r() * 12)}`, `s${seed}-${step}-${k}`));
        const reset = r() < 0.08;
        state = upsertItems(state.items, state.index, batch, reset);
        if (reset) model = new Map();
        for (const it of batch) model.set(it.id, it);   // Map keeps the first insertion position, the last value wins
        expect(ids(state.items)).toEqual([...model.keys()]);
        expect(state.items).toEqual([...model.values()]);
        expect(new Set(ids(state.items)).size).toBe(state.items.length);
        for (const [id, at] of Object.entries(state.index)) expect(state.items[at]?.id).toBe(id);
        expect(Object.keys(state.index)).toHaveLength(state.items.length);
      }
    }
  });
});

describe('removeItems', () => {
  it('returns the same arrays when no id is present and reindexes what is left', () => {
    const items = [user('a', 'x'), text('b', 'y'), tool('c', 'Read', {})];
    const index = { a: 0, b: 1, c: 2 };
    const same = removeItems(items, index, ['nope']);
    expect(same.items).toBe(items);
    expect(same.index).toBe(index);
    expect(removeItems(items, index, undefined).items).toBe(items);
    const gone = removeItems(items, index, ['b']);
    expect(ids(gone.items)).toEqual(['a', 'c']);
    expect(gone.index).toEqual({ a: 0, c: 1 });
  });
});

describe('applyItemsEvent', () => {
  const earlier: EarlierHistory = { count: 40, messages: 25, taskItems: [] };

  it('removes retracted items before applying the upsert', () => {
    const entry = { items: [user('u1', 'Question'), text('r0', 'Let me'), tool('r1', 'Read', {})], index: { u1: 0, r0: 1, r1: 2 } };
    const next = applyItemsEvent(entry, { items: [text('retry', 'The answer.')], removedIds: ['r0', 'r1'] });
    expect(ids(next.items)).toEqual(['u1', 'retry']);
    expect(next.index).toEqual({ u1: 0, retry: 1 });
  });

  it('while older history is not loaded, drops an unknown item older than the first loaded one but keeps known ids and newer items', () => {
    const page = [{ ...user('p1', 'Next step'), ts: 500 }, { ...text('p2', 'On it.'), ts: 600 }];
    const entry = { items: page, index: { p1: 0, p2: 1 }, earlier };
    const old = { ...tool('old', 'Bash', { command: 'npm test' }), ts: 1 };
    const known = { ...text('p2', 'On it. Done.'), ts: 600 };
    const fresh = { ...text('p3', 'Done.'), ts: 700 };
    const next = applyItemsEvent(entry, { items: [old, known, fresh] });
    expect(ids(next.items)).toEqual(['p1', 'p2', 'p3']);
    expect(next.items[1]).toBe(known);
  });

  it('applies an older item once the whole history is loaded (no `earlier`)', () => {
    const entry = { items: [{ ...user('p1', 'Next step'), ts: 500 }], index: { p1: 0 } };
    const next = applyItemsEvent(entry, { items: [{ ...tool('old', 'Bash', {}), ts: 1 }] });
    expect(ids(next.items)).toEqual(['p1', 'old']);
  });

  it('reset replaces the list and ignores the entry entirely', () => {
    const entry = { items: [user('p1', 'x')], index: { p1: 0 }, earlier };
    const next = applyItemsEvent(entry, { items: [{ ...user('t1', 'Typed in the terminal'), ts: 1 }], reset: true, removedIds: ['t1'] });
    expect(ids(next.items)).toEqual(['t1']);
  });
});
