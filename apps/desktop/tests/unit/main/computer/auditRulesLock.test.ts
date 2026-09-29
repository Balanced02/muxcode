// The audit log, the standing rules, the one-session lock and the Stop key (ARCHITECTURE §5.21). The audit never holds typed text (a
// random marker is searched for in every byte written) nor a picture; the rules refuse what the owner's decisions refuse and nothing else;
// the lock is held by one session, released on idle; two Esc within 400 ms stop, one does not.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputerAudit } from '../../../../src/main/computer/audit';
import { ComputerLock } from '../../../../src/main/computer/lock';
import { ComputerRules, migrateRules, neverRuleMessage, unsignedRuleMessage } from '../../../../src/main/computer/rules';
import { DoubleEsc } from '../../../../src/main/computer/stopKey';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'mcc-unit-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('ComputerAudit', () => {
  it('writes one JSON line per entry, 0600 in a 0700 folder, and reads the newest first', () => {
    const a = new ComputerAudit({ dir: path.join(dir, 'computer'), now: () => 1_000 });
    a.append({ outcome: 'granted', detail: 'by the user', app: { bundleId: 'com.apple.Preview', teamId: null, name: 'Preview' }, level: 'see' });
    a.append({ outcome: 'screenshot', detail: 'Preview on display 1', sha256: 'f'.repeat(64) });
    expect(statSync(path.join(dir, 'computer')).mode & 0o777).toBe(0o700);
    expect(statSync(a.file).mode & 0o777).toBe(0o600);
    expect(a.read(10).map((e) => e.outcome)).toEqual(['screenshot', 'granted']);
    expect(a.read(1)).toHaveLength(1);
  });

  it('never stores typed text: an HMAC under its own key and the length, stable per key, different per key', () => {
    const encrypted: string[] = [];
    const a = new ComputerAudit({ dir, encryptSecret: (p) => { encrypted.push(p); return `enc:${p}`; }, decryptSecret: (c) => c.slice(4) });
    const marker = `marker-${randomBytes(9).toString('hex')}`;
    const d = a.textDigest(marker);
    a.append({ outcome: 'done', detail: 'typed', ...d });
    expect(d.length).toBe(marker.length);
    expect(d.textHmac).toMatch(/^[0-9a-f]{64}$/);
    expect(a.textDigest(marker)).toEqual(d);
    // The key is kept encrypted, and a second log reading the same key digests the same way.
    expect(encrypted).toHaveLength(1);
    const again = new ComputerAudit({ dir, decryptSecret: (c) => c.slice(4) });
    expect(again.textDigest(marker)).toEqual(d);
    expect(new ComputerAudit({ dir: path.join(dir, 'other') }).textDigest(marker).textHmac).not.toBe(d.textHmac);
    for (const f of readdirSync(dir)) expect(readFileSync(path.join(dir, f), 'utf8')).not.toContain(marker);
  });

  it('rotates at the size limit, keeping one old file, and still reads across both', () => {
    const a = new ComputerAudit({ dir, maxBytes: 400 });
    for (let i = 0; i < 30; i++) a.append({ outcome: 'done', detail: `entry ${i}` });
    expect(readdirSync(dir).sort()).toEqual(['audit.1.jsonl', 'audit.jsonl']);
    expect(statSync(path.join(dir, 'audit.1.jsonl')).mode & 0o777).toBe(0o600);
    const newest = a.read(200).map((e) => e.detail);
    expect(newest[0]).toBe('entry 29');
    expect(newest.length).toBeLessThan(30);   // what rotated out twice is gone: one old file is kept
    expect(newest).toEqual([...newest].sort((x, y) => Number(y.split(' ')[1]) - Number(x.split(' ')[1])));
  });

  it('skips a torn or foreign line instead of failing', () => {
    const a = new ComputerAudit({ dir });
    a.append({ outcome: 'done', detail: 'ok' });
    writeFileSync(a.file, `${readFileSync(a.file, 'utf8')}{"ts":1,"outc\n{"ts":2,"outcome":"exploded","detail":"x"}\n`);
    expect(a.read().map((e) => e.detail)).toEqual(['ok']);
  });
});

describe('ComputerRules', () => {
  const FIGMA = { bundleId: 'com.figma.Desktop', teamId: 'T3AM000001', name: 'Figma', signed: true };
  const rulesAt = async () => {
    const r = new ComputerRules({ path: path.join(dir, 'computer-rules.json'), debounceMs: 0 });
    await r.load();
    return r;
  };

  it('a rule may allow any level of a non-never app, browsers and terminals included (owner decision 1)', async () => {
    const r = await rulesAt();
    r.set({ bundleId: 'com.apple.Terminal', teamId: null, name: 'Terminal', signed: true }, { mode: 'allow', level: 'type' });
    r.set({ bundleId: 'com.apple.Safari', teamId: null, name: 'Safari', signed: true }, { mode: 'allow', level: 'type' });
    r.set({ bundleId: 'net.metaquotes.wine.MetaTrader5', teamId: 'T3AM000003', name: 'MetaTrader 5', signed: true }, { mode: 'allow', level: 'see' });
    expect(r.list().map((x) => [x.app.bundleId, x.mode === 'allow' ? x.level : 'never'])).toEqual([
      ['com.apple.Terminal', 'type'], ['com.apple.Safari', 'type'], ['net.metaquotes.wine.MetaTrader5', 'see'],
    ]);
  });

  it('refuses a rule for a never-listed app, and an allow for an unsigned one', async () => {
    const r = await rulesAt();
    expect(() => r.set({ bundleId: 'com.1password.1password', teamId: 'T3AM000004', name: '1Password' }, { mode: 'allow', level: 'see' }))
      .toThrow(neverRuleMessage('1Password', 'password manager or keychain'));
    expect(() => r.set({ bundleId: 'com.apple.systempreferences', teamId: null, name: 'System Settings' }, { mode: 'never' }))
      .toThrow(/never available/);
    expect(() => r.set({ bundleId: 'org.example.tool', teamId: null, name: 'Tool', signed: false }, { mode: 'allow', level: 'see' }))
      .toThrow(unsignedRuleMessage('Tool'));
    // Never is always allowed for an unsigned app: blocking is the safe direction.
    r.set({ bundleId: 'org.example.tool', teamId: null, name: 'Tool', signed: false }, { mode: 'never' });
    expect(r.ownerNever()).toEqual(new Set(['org.example.tool']));
  });

  it('keys by bundle id AND team, clears with null, rejects junk, and survives a reload', async () => {
    const r = await rulesAt();
    r.set(FIGMA, { mode: 'allow', level: 'see' });
    expect(r.get(FIGMA)).toMatchObject({ mode: 'allow', level: 'see' });
    expect(r.get({ bundleId: FIGMA.bundleId, teamId: 'T3AM000002' })).toBeUndefined();
    expect(() => r.set({ bundleId: '../../etc', teamId: null }, { mode: 'never' })).toThrow('That is not an app MuxCode knows.');
    expect(() => r.set({ bundleId: 'com.x.y', teamId: 'lower-case-team' }, { mode: 'never' })).toThrow('That is not an app MuxCode knows.');
    expect(() => r.set(FIGMA, { mode: 'allow', level: 'everything' })).toThrow(/allow with a level/);
    await r.flush();
    const again = await rulesAt();
    expect(again.get(FIGMA)).toMatchObject({ mode: 'allow', level: 'see' });
    again.set(FIGMA, null);
    expect(again.list()).toEqual([]);
    expect(migrateRules({ rules: [{ app: FIGMA, mode: 'allow', level: 'see' }, { app: FIGMA, mode: 'never' }, { nonsense: true }] }).rules).toHaveLength(1);
  });
});

describe('ComputerLock', () => {
  it('one holder at a time across sessions; refreshed by its own calls; let go on idle or release', () => {
    vi.useFakeTimers();
    try {
      const released: [string, string][] = [];
      const lock = new ComputerLock((id, why) => released.push([id, why]), undefined, 1_000);
      expect(lock.acquire('c1')).toBe(true);
      expect(lock.acquire('c2')).toBe(false);
      vi.advanceTimersByTime(900);
      expect(lock.acquire('c1')).toBe(true);   // touched: the idle clock starts over
      vi.advanceTimersByTime(900);
      expect(lock.holder()?.conversationId).toBe('c1');
      vi.advanceTimersByTime(200);
      expect(lock.holder()).toBeUndefined();
      expect(released).toEqual([['c1', 'idle']]);
      expect(lock.acquire('c2')).toBe(true);
      expect(lock.release('c1')).toBe(false);
      expect(lock.release('c2')).toBe(true);
      expect(released).toEqual([['c1', 'idle'], ['c2', 'released']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('any call of the holder touches it, never another session’s; a call in flight when the idle comes due keeps it (the review)', () => {
    vi.useFakeTimers();
    try {
      const released: string[] = [];
      let busy = false;
      const lock = new ComputerLock((id) => released.push(id), undefined, 1_000, (id) => id === 'c1' && busy);
      expect(lock.touch('c1')).toBe(false);   // nobody holds it: nothing to touch
      lock.acquire('c1');
      vi.advanceTimersByTime(900);
      expect(lock.touch('c2')).toBe(false);   // another session's call does not keep c1's lock
      vi.advanceTimersByTime(200);
      expect(released).toEqual(['c1']);
      lock.acquire('c1');
      vi.advanceTimersByTime(900);
      expect(lock.touch('c1')).toBe(true);   // a screenshot, a wait, a menu list: the 60 s start over
      vi.advanceTimersByTime(900);
      busy = true;   // a long wait in flight across the idle mark
      vi.advanceTimersByTime(2_500);
      expect(lock.holder()?.conversationId).toBe('c1');
      busy = false;
      vi.advanceTimersByTime(1_000);
      expect(lock.holder()).toBeUndefined();
      expect(released).toEqual(['c1', 'c1']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the Stop key: a double Esc (owner decision 4)', () => {
  it('two presses within 400 ms stop; one does not; slow pairs do not; a third starts a new pair', () => {
    let t = 0;
    const stops = vi.fn();
    const esc = new DoubleEsc(stops, () => t);
    esc.press();
    expect(stops).not.toHaveBeenCalled();
    t += 450;
    esc.press();
    expect(stops).not.toHaveBeenCalled();
    t += 399;
    esc.press();
    expect(stops).toHaveBeenCalledTimes(1);
    t += 100;
    esc.press();
    expect(stops).toHaveBeenCalledTimes(1);
    t += 100;
    esc.press();
    expect(stops).toHaveBeenCalledTimes(2);
    esc.reset();
    t += 50;
    esc.press();
    expect(stops).toHaveBeenCalledTimes(2);
  });
});
