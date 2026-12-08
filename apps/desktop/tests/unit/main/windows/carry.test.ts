// The carries waiting between windows (main/windows/carry.ts, ARCHITECTURE §2d, §5.10): checked on the way in, read once, bounded, and
// held in memory only.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SessionCarry } from '@shared/sessionWindows';
import { CARRY_STORE_MAX, createCarryStore, holdsNothing } from '../../../../src/main/windows/carry';

const carry = (draft: string): SessionCarry => ({ v: 1, draft, attachments: [{ path: 'README.md', kind: 'file' }] });

describe('carry store', () => {
  it('makes room only by dropping a carry that holds nothing; a carry with something in it is never dropped, the new one refused instead', () => {
    const store = createCarryStore(3);
    const empty: SessionCarry = { v: 1, draft: '  ', attachments: [], hash: '#/s/a', terminal: { tabs: [], dockOpen: true } };   // a route and a dock: nothing
    expect(holdsNothing(empty)).toBe(true);
    expect(holdsNothing(carry('x'))).toBe(false);
    expect(holdsNothing({ v: 1, draft: '', attachments: [], commitMessage: 'Tidy' })).toBe(false);
    expect(store.set('a', carry('a'), 'w1')).toBe(true);     // a stash with a draft
    expect(store.set('b', empty, 'w2')).toBe(true);           // a stash of the session on screen: its route only
    expect(store.set('c', carry('c'))).toBe(true);            // a pop-out's hand-over
    expect(store.set('d', carry('d'))).toBe(true);            // over the bound: b, which holds nothing, goes — never a or c
    expect(store.ids()).toEqual(['a', 'c', 'd']);
    expect(store.set('e', carry('e'), 'w3')).toBe(false);     // every carry holds something: e is refused, none dropped
    expect(store.ids()).toEqual(['a', 'c', 'd']);
    expect(store.has('e')).toBe(false);
    expect(store.set('a', carry('a again'), 'w1')).toBe(true);   // replacing one never needs room
    expect(store.ids()).toEqual(['c', 'd', 'a']);
    store.take('c');
    expect(store.set('e', carry('e'), 'w3')).toBe(true);      // room again
  });

  it('releases what a window stashed so its next page takes it like any hand-over, and peeks without taking', () => {
    const store = createCarryStore();
    store.set('conv-1', carry('mine'), '20');
    store.set('conv-2', carry('another window'), '30');
    store.set('conv-3', carry('a pop-out'));
    expect(store.waiting(() => '20')).toEqual(['conv-2', 'conv-3']);
    expect(store.release('20')).toEqual(['conv-1']);
    expect(store.from('conv-1')).toBeUndefined();
    expect(store.waiting(() => '20')).toEqual(['conv-1', 'conv-2', 'conv-3']);
    expect(store.peek('conv-1')?.draft).toBe('mine');
    expect(store.take('conv-1')?.draft).toBe('mine');
    expect(store.peek('conv-1')).toBeUndefined();
  });

  it('is read once', () => {
    const store = createCarryStore();
    expect(store.set('conv-1', carry('first'))).toBe(true);
    expect(store.set('conv-1', carry('second'))).toBe(true);   // replaces the one that waited
    expect(store.has('conv-1')).toBe(true);
    expect(store.take('conv-1')).toEqual(carry('second'));
    expect(store.take('conv-1')).toBeNull();
    expect(store.has('conv-1')).toBe(false);
    expect(store.take('conv-2')).toBeNull();
  });

  it('refuses what is not a carry, keeping the one that waited', () => {
    const store = createCarryStore();
    store.set('conv-1', carry('kept'));
    expect(store.set('conv-1', { v: 1, draft: 'x'.repeat(300_000), attachments: [] })).toBe(false);
    expect(store.set('conv-1', { v: 1, draft: 'x', attachments: 'no' })).toBe(false);
    expect(store.set('conv-2', null)).toBe(false);
    expect(store.ids()).toEqual(['conv-1']);
    expect(store.take('conv-1')).toEqual(carry('kept'));
    // What is held is a copy: the caller's object changing later changes nothing.
    const mine = carry('mine');
    store.set('conv-3', mine);
    mine.draft = 'changed';
    expect(store.take('conv-3')!.draft).toBe('mine');
  });

  it('holds at most CARRY_STORE_MAX sessions: past it the oldest that holds nothing goes, and with none such the new one is refused', () => {
    const store = createCarryStore();
    const nothing: SessionCarry = { v: 1, draft: '', attachments: [] };
    for (let i = 0; i < 3; i++) store.set(`conv-${i}`, nothing);
    for (let i = 3; i < CARRY_STORE_MAX + 3; i++) expect(store.set(`conv-${i}`, carry(String(i)))).toBe(true);
    expect(store.ids()).toHaveLength(CARRY_STORE_MAX);
    expect(store.has('conv-0')).toBe(false);
    expect(store.has('conv-2')).toBe(false);
    expect(store.ids()[0]).toBe('conv-3');
    expect(store.set('conv-x', carry('one more'))).toBe(false);   // all hold something: refused, none dropped
    expect(store.ids()).toHaveLength(CARRY_STORE_MAX);
    store.set('conv-3', carry('again'));   // set again: the newest now
    expect(store.ids().at(-1)).toBe('conv-3');
    store.drop('conv-3');
    expect(store.has('conv-3')).toBe(false);
  });

  it('a stash waits for nobody while the window that left it still holds the session (§5.10)', () => {
    const store = createCarryStore();
    const hosts = new Map<string, string | null>([['conv-1', 'win-7'], ['conv-2', 'win-8']]);
    const hostOf = (id: string) => hosts.get(id) ?? 'win-main';
    store.set('conv-1', carry('stashed'), 'win-7');   // the session window's own stash, as it types
    store.set('conv-2', carry('popped'));              // a pop-out's: for the session's next window
    expect(store.from('conv-1')).toBe('win-7');
    expect(store.from('conv-2')).toBeUndefined();
    expect(store.waiting(hostOf)).toEqual(['conv-2']);
    // The window closes: the session is main's again, and the stash waits for it.
    hosts.delete('conv-1');
    expect(store.waiting(hostOf)).toEqual(['conv-1', 'conv-2']);
    // A pop-out's carry waits whoever holds the session, even the window that popped it out (its window failed to open).
    hosts.delete('conv-2');
    expect(store.waiting(hostOf)).toEqual(['conv-1', 'conv-2']);
    // The owner key is what counts: a set without `from` forgets the stash's window.
    store.set('conv-1', carry('again'));
    expect(store.from('conv-1')).toBeUndefined();
    expect(store.take('conv-1')!.draft).toBe('again');
  });

  it('is never written to disk: the module imports nothing that could', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../../../src/main/windows/carry.ts'), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports).toEqual(['@shared/sessionWindows']);
  });
});
