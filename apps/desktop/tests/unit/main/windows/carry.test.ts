// The carries waiting between windows (main/windows/carry.ts, ARCHITECTURE §2d, §5.10): checked on the way in, read once, bounded, and
// held in memory only.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SessionCarry } from '@shared/sessionWindows';
import { CARRY_STORE_MAX, createCarryStore } from '../../../../src/main/windows/carry';

const carry = (draft: string): SessionCarry => ({ v: 1, draft, attachments: [{ path: 'README.md', kind: 'file' }] });

describe('carry store', () => {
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

  it('holds at most CARRY_STORE_MAX sessions, dropping the one that waited longest', () => {
    const store = createCarryStore();
    for (let i = 0; i < CARRY_STORE_MAX + 3; i++) store.set(`conv-${i}`, carry(String(i)));
    expect(store.ids()).toHaveLength(CARRY_STORE_MAX);
    expect(store.has('conv-0')).toBe(false);
    expect(store.has('conv-2')).toBe(false);
    expect(store.ids()[0]).toBe('conv-3');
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
