// Adversarial review tests for activity/ActivityLog.ts (cap under out-of-order inserts, hostile timestamps and limits, persistence).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { ActivityEntry } from '@shared/models';
import { ActivityLog, ACTIVITY_MAX, type ActivityFile } from '../../../../src/main/activity/ActivityLog';
import { JsonStore } from '../../../../src/main/store/jsonStore';
import { makeTempDir } from '../../../fixtures/home.mjs';

let dir: string;
let file: string;
let clock: number;
let seq: number;

const stores: JsonStore<ActivityFile>[] = [];
const makeStore = () => {
  const store = new JsonStore<ActivityFile>({ path: file, defaults: () => ({ version: 1, entries: [] }), debounceMs: 5 });
  stores.push(store);
  return store;
};
const makeLog = (max?: number) => new ActivityLog({ store: makeStore(), max, now: () => clock, newId: () => `act-${++seq}` });

beforeEach(() => {
  dir = makeTempDir('muxcode-activity-adv-');
  file = path.join(dir, 'activity.json');
  clock = 1_000_000;
  seq = 0;
});
afterEach(async () => {
  // A debounced save firing after the rm would recreate the temp dir (writeJsonAtomic mkdir -p): settle every store first.
  for (const s of stores.splice(0)) {
    await s.flush().catch(() => undefined);
    s.dispose();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('ActivityLog adversarial', () => {
  it('a non-finite explicit ts falls back to now (NaN would persist as null and vanish on reload)', async () => {
    const log = makeLog();
    await log.load();
    for (const ts of [Number.NaN, Number.POSITIVE_INFINITY, '5' as unknown as number, null as unknown as number]) {
      expect(log.add({ kind: 'committed', text: 'Committed 2 files on main', ts }).ts).toBe(1_000_000);
    }
    await log.flush();
    const reloaded = makeLog();
    await reloaded.load();
    expect(reloaded.list()).toHaveLength(4);
  });

  it('keeps exactly the newest `max` by ts, also when older entries arrive late', async () => {
    const log = makeLog(ACTIVITY_MAX);
    await log.load();
    for (let i = 0; i < ACTIVITY_MAX; i++) log.add({ kind: 'session_created', text: `Session ${i}`, ts: 10_000 + i * 10 });
    // Older than everything kept: inserted then trimmed straight away.
    log.add({ kind: 'limit_hit', text: 'too old', ts: 1 });
    expect(log.list(ACTIVITY_MAX + 10)).toHaveLength(ACTIVITY_MAX);
    expect(log.list(ACTIVITY_MAX + 10).some((e) => e.text === 'too old')).toBe(false);
    // In the middle: kept, the oldest one goes.
    log.add({ kind: 'limit_hit', text: 'middle', ts: 10_000 + 250 * 10 + 5 });
    const all = log.list(ACTIVITY_MAX + 10);
    expect(all).toHaveLength(ACTIVITY_MAX);
    expect(all.at(-1)!.text).toBe('Session 1');
    expect(all.map((e) => e.ts)).toEqual([...all.map((e) => e.ts)].sort((a, b) => b - a));
    await log.flush();
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as ActivityFile;
    expect(onDisk.entries).toHaveLength(ACTIVITY_MAX);
    expect(onDisk.entries.map((e) => e.ts)).toEqual([...onDisk.entries.map((e) => e.ts)].sort((a, b) => a - b));
  });

  it('equal timestamps keep insertion order (newest-added first in list)', async () => {
    const log = makeLog();
    await log.load();
    log.add({ kind: 'session_created', text: 'a', ts: 5 });
    log.add({ kind: 'session_created', text: 'b', ts: 5 });
    log.add({ kind: 'session_created', text: 'c', ts: 5 });
    expect(log.list().map((e) => e.text)).toEqual(['c', 'b', 'a']);
  });

  it('list tolerates hostile limits from IPC', async () => {
    const log = makeLog();
    await log.load();
    for (let i = 0; i < 60; i++) log.add({ kind: 'session_created', text: `s${i}`, ts: i });
    expect(log.list(undefined)).toHaveLength(50);
    expect(log.list(null as unknown as number)).toHaveLength(50);
    expect(log.list(Number.NaN)).toHaveLength(50);
    expect(log.list('7' as unknown as number)).toHaveLength(50);
    expect(log.list(2.9)).toHaveLength(2);
    expect(log.list(-1)).toEqual([]);
  });

  it('entries handed out (return value, event, list) are copies; unknown fields in the input are not stored', async () => {
    const log = makeLog();
    await log.load();
    let evt: ActivityEntry | undefined;
    log.on('added', (e: ActivityEntry) => {
      evt = e;
    });
    const e = log.add({ kind: 'account_connected', text: 'Connected claude-ops', accountId: 'acc-claude-ops', secret: 'x' } as unknown as Parameters<ActivityLog['add']>[0]);
    e.text = 'mutated';
    evt!.text = 'mutated';
    log.list()[0].text = 'mutated';
    expect(log.list()[0]).toEqual({ id: 'act-1', ts: 1_000_000, kind: 'account_connected', text: 'Connected claude-ops', accountId: 'acc-claude-ops' });
    await log.flush();
    expect(fs.readFileSync(file, 'utf8')).not.toContain('secret');
  });

  it('load trims an oversized file to the newest max and a non-positive max falls back to the default', async () => {
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: Array.from({ length: 700 }, (_, i) => ({ id: `e${i}`, ts: 700 - i, kind: 'session_created', text: `t${i}` })) }));
    const log = makeLog(0);
    await log.load();
    const all = log.list(1000);
    expect(all).toHaveLength(ACTIVITY_MAX);
    expect(all[0].id).toBe('e0');
    expect(all.at(-1)!.ts).toBe(201);
  });
});
