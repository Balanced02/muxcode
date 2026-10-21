import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { ActivityEntry } from '@shared/models';
import { ActivityLog, type ActivityFile } from '../../../../src/main/activity/ActivityLog';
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
const makeLog = (store = makeStore(), max?: number) => new ActivityLog({ store, max, now: () => clock, newId: () => `act-${++seq}` });

beforeEach(() => {
  dir = makeTempDir('muxcode-activity-');
  file = path.join(dir, 'activity.json');
  clock = 1_000;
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

describe('ActivityLog', () => {
  it('fills id/ts, emits added, lists newest first with a default limit of 50', async () => {
    const log = makeLog();
    await log.load();
    const added: ActivityEntry[] = [];
    log.on('added', (e: ActivityEntry) => added.push(e));

    const e1 = log.add({ kind: 'workspace_created', text: 'Created workspace Lumen Studio', projectId: 'proj-lumen' });
    expect(e1).toEqual({ id: 'act-1', ts: 1_000, kind: 'workspace_created', text: 'Created workspace Lumen Studio', projectId: 'proj-lumen' });
    clock = 2_000;
    const e2 = log.add({ kind: 'account_switched', text: 'Switched Harbor to claude-work', projectId: 'proj-harbor', conversationId: 'conv-1', accountId: 'acc-claude-work' });
    const e3 = log.add({ kind: 'committed', text: 'Committed 4 files on feat/routines', ts: 1_500, conversationId: undefined });
    expect(e3.ts).toBe(1_500);
    expect('conversationId' in e3).toBe(false);
    expect(added).toEqual([e1, e2, e3]);
    added[0].text = 'mutated';

    expect(log.list()).toEqual([e2, e3, e1]);
    expect(log.list(1)).toEqual([e2]);
    expect(log.list(0)).toEqual([]);
    expect(log.list(-3)).toEqual([]);

    for (let i = 0; i < 60; i++) log.add({ kind: 'session_created', text: `Session ${i}` });
    expect(log.list()).toHaveLength(50);
    expect(log.list(1000)).toHaveLength(63);
  });

  it(`caps at the newest entries (default 500) and persists oldest first`, async () => {
    const log = makeLog();
    await log.load();
    for (let i = 0; i < 510; i++) {
      clock = 10_000 + i;
      log.add({ kind: 'session_created', text: `Session ${i}` });
    }
    expect(log.list(1000)).toHaveLength(500);
    expect(log.list(1)[0].text).toBe('Session 509');
    expect(log.list(1000).at(-1)!.text).toBe('Session 10');
    await log.flush();

    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as ActivityFile;
    expect(onDisk.version).toBe(1);
    expect(onDisk.entries).toHaveLength(500);
    expect(onDisk.entries[0].text).toBe('Session 10');
    expect(onDisk.entries.at(-1)!.text).toBe('Session 509');

    const reloaded = makeLog();
    await reloaded.load();
    expect(reloaded.list(1000)).toEqual(log.list(1000));

    const small = makeLog(makeStore(), 3);
    await small.load();
    expect(small.list(10).map((e) => e.text)).toEqual(['Session 509', 'Session 508', 'Session 507']);
  });

  it('saves on its own (debounced) and normalises a damaged file on load', async () => {
    const log = makeLog();
    await log.load();
    log.add({ kind: 'account_connected', text: 'Connected claude-client', accountId: 'acc-claude-client' });
    // No flush(): the debounced save lands on its own. Polled rather than given a fixed 50 ms, which a loaded machine (the full
    // suite) can spend before the atomic write and rename finish.
    await vi.waitFor(() => expect(JSON.parse(fs.readFileSync(file, 'utf8')).entries).toHaveLength(1), { timeout: 5_000, interval: 10 });

    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      entries: [
        { id: 'b', ts: 20, kind: 'limit_hit', text: 'claude-work hit its limit' },
        { id: 'bad', ts: 'x', kind: 'limit_hit', text: 'bad ts' },
        null,
        { id: 'a', ts: 10, kind: 'account_disconnected', text: 'Disconnected claude-ops', extra: 'dropped' },
      ],
    }));
    const damaged = makeLog();
    await damaged.load();
    expect(damaged.list()).toEqual([
      { id: 'b', ts: 20, kind: 'limit_hit', text: 'claude-work hit its limit' },
      { id: 'a', ts: 10, kind: 'account_disconnected', text: 'Disconnected claude-ops' },
    ]);
    await damaged.flush();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).entries.map((e: ActivityEntry) => e.id)).toEqual(['a', 'b']);

    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: 'nope' }));
    const wrongShape = makeLog();
    await wrongShape.load();
    expect(wrongShape.list()).toEqual([]);
    wrongShape.add({ kind: 'handoff_summarised', text: 'Summarised session for handoff' });
    expect(wrongShape.list()).toHaveLength(1);

    fs.writeFileSync(file, '{corrupt');
    const corrupt = makeLog();
    await corrupt.load();
    expect(corrupt.list()).toEqual([]);
  });

  it('forgetConversation drops every entry about that session and keeps the rest', async () => {
    const log = makeLog();
    await log.load();
    log.add({ kind: 'account_switched', text: 'Switched Harbor to claude-work', conversationId: 'c1' });
    log.add({ kind: 'workspace_created', text: 'Added project Harbor', projectId: 'p1' });
    log.add({ kind: 'account_switched', text: 'Switched Tempo to claude', conversationId: 'c2' });
    log.add({ kind: 'account_switched', text: 'Switched Harbor back', conversationId: 'c1' });

    expect(log.forgetConversation('c1')).toBe(2);
    expect(log.list().map((e) => e.text)).toEqual(['Switched Tempo to claude', 'Added project Harbor']);
    expect(log.forgetConversation('c1')).toBe(0);
  });
});
