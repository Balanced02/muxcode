import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { TranscriptTail } from '../../../../src/main/terminal/transcriptTail';
import { makeTempDir } from '../../../fixtures/home.mjs';
import { sleep, waitFor } from './childPty';

let root: string;
let dir: string;
let file: string;
const tails: TranscriptTail[] = [];

function tail(o: Partial<ConstructorParameters<typeof TranscriptTail>[0]> = {}) {
  const records: { record: Record<string, unknown>; file: string }[] = [];
  const t = new TranscriptTail({ transcriptPath: file, pollMs: 25, onRecord: (record, f) => records.push({ record, file: f }), ...o });
  tails.push(t);
  return { t, records };
}

const line = (o: object) => `${JSON.stringify(o)}\n`;

beforeEach(() => {
  root = makeTempDir('muxcode-tail-');
  dir = path.join(root, '.claude-work', 'projects', '-Users-alex-Projects-Harbor');
  file = path.join(dir, '5f0c6a8e-4a51-4c1e-9d0e-6b2f7f1a2b3c.jsonl');
});

afterEach(() => {
  for (const t of tails.splice(0)) t.stop();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('TranscriptTail', () => {
  it('skips history, then reads appended records split across writes (inside a multi-byte character) exactly once', async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, line({ uuid: 'old-1', text: 'history' }) + line({ uuid: 'old-2', text: 'history' }));
    const { t, records } = tail();
    t.start();

    const bytes = Buffer.from(line({ uuid: 'new-1', text: 'resets 3pm · 15:00 — ok' }));
    const dot = bytes.indexOf(Buffer.from('·'));
    const parts = [bytes.subarray(0, dot + 1), bytes.subarray(dot + 1, dot + 5), bytes.subarray(dot + 5)];   // first cut splits "·" (C2 B7)
    for (const p of parts) {
      fs.appendFileSync(file, p);
      await sleep(80);
      await t.poll();
    }
    await waitFor(() => records.length === 1, 'one record');
    expect(records[0]).toEqual({ record: { uuid: 'new-1', text: 'resets 3pm · 15:00 — ok' }, file });
    await sleep(120);
    expect(records).toHaveLength(1);
  });

  it('follows a transcript that does not exist yet, skips blank/invalid/non-object lines, handles CRLF', async () => {
    const { t, records } = tail();
    t.start();
    await sleep(60);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `\n{not json}\n[1,2]\n"str"\n{"uuid":"a"}\r\n${line({ uuid: 'b' })}`);
    await waitFor(() => records.length === 2, 'two records');
    expect(records.map((r) => r.record.uuid)).toEqual(['a', 'b']);
  });

  it('starts over after truncation and after the file is replaced', async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, line({ uuid: 'h1' }) + line({ uuid: 'h2' }) + line({ uuid: 'h3' }));
    const { t, records } = tail();
    t.start();
    fs.truncateSync(file, 0);
    await t.poll();
    fs.appendFileSync(file, line({ uuid: 'after-truncate' }));
    await waitFor(() => records.some((r) => r.record.uuid === 'after-truncate'), 'record after truncation');

    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, line({ uuid: 'rewritten-1' }) + line({ uuid: 'rewritten-2' }) + line({ uuid: 'rewritten-3' }) + line({ uuid: 'rewritten-4' }));
    fs.renameSync(tmp, file);
    await waitFor(() => records.filter((r) => String(r.record.uuid).startsWith('rewritten')).length === 4, 'rewritten records');
  });

  it('starts reading mid-line history at the next line boundary', async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${line({ uuid: 'h1' })}{"uuid":"partial-`);
    const { t, records } = tail();
    t.start();
    fs.appendFileSync(file, `rest"}\n${line({ uuid: 'next' })}`);
    await waitFor(() => records.length >= 1, 'record');
    await t.poll();
    expect(records.map((r) => r.record.uuid)).toEqual(['next']);
  });

  it('includes <sid>/subagents/**/*.jsonl, and a line filter prevents parsing', async () => {
    fs.mkdirSync(dir, { recursive: true });
    const sub = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
    fs.mkdirSync(path.join(sub, 'workflows', 'wf_1'), { recursive: true });
    fs.writeFileSync(path.join(sub, 'agent-old.jsonl'), line({ uuid: 'sub-history' }));
    const parse = vi.spyOn(JSON, 'parse');
    const { t, records } = tail({ lineFilter: (l) => l.includes('"keep"') });
    t.start();
    fs.appendFileSync(path.join(sub, 'agent-old.jsonl'), line({ uuid: 'sub-new', keep: 1 }));
    fs.writeFileSync(path.join(sub, 'workflows', 'wf_1', 'agent-x.jsonl'), line({ uuid: 'nested', keep: 1 }) + line({ uuid: 'filtered' }));
    fs.writeFileSync(path.join(sub, 'agent-x.meta.json'), '{"keep":1}\n');
    await waitFor(() => records.length === 2, 'subagent records');
    expect(records.map((r) => r.record.uuid).sort()).toEqual(['nested', 'sub-new']);
    expect(records.find((r) => r.record.uuid === 'nested')!.file).toBe(path.join(sub, 'workflows', 'wf_1', 'agent-x.jsonl'));
    expect(parse.mock.calls.some(([s]) => typeof s === 'string' && s.includes('filtered'))).toBe(false);
  });

  it('offsets(): right after start() it is where the tail begins in each file present, then how far it has read', async () => {
    const sub = path.join(file.replace(/\.jsonl$/, ''), 'subagents', 'agent-a0f1e2d3c4b5a6978.jsonl');
    fs.mkdirSync(path.dirname(sub), { recursive: true });
    fs.writeFileSync(file, line({ uuid: 'old-1' }));
    fs.writeFileSync(sub, line({ uuid: 'agent-1' }) + line({ uuid: 'agent-2' }));
    const { t } = tail();
    expect(t.offsets()).toEqual(new Map());   // nothing followed before start()
    t.start();
    const started = t.offsets();
    expect(started).toEqual(new Map([[file, fs.statSync(file).size], [sub, fs.statSync(sub).size]]));
    fs.appendFileSync(sub, line({ uuid: 'agent-3' }));
    await t.poll();
    expect(t.offsets().get(sub)).toBe(fs.statSync(sub).size);
    expect(started.get(sub)).toBeLessThan(fs.statSync(sub).size);   // a copy: the caller's snapshot does not move with the tail
  });

  it('polls when fs.watch is unavailable', async () => {
    vi.spyOn(fs, 'watch').mockImplementation(() => {
      throw new Error('watch unavailable');
    });
    fs.mkdirSync(dir, { recursive: true });
    const { t, records } = tail();
    t.start();
    expect(t.watcherCount).toBe(0);
    fs.appendFileSync(file, line({ uuid: 'polled' }));
    await waitFor(() => records.length === 1, 'polled record');
  });

  it('watches the project dir and the session dir, and stop() closes the watchers and ends reading', async () => {
    fs.mkdirSync(path.join(file.replace(/\.jsonl$/, ''), 'subagents'), { recursive: true });
    const created: fs.FSWatcher[] = [];
    const realWatch = fs.watch.bind(fs) as (...a: unknown[]) => fs.FSWatcher;
    vi.spyOn(fs, 'watch').mockImplementation(((...a: unknown[]) => {
      const w = realWatch(...a);
      vi.spyOn(w, 'close');
      created.push(w);
      return w;
    }) as typeof fs.watch);
    const { t, records } = tail({ pollMs: 60_000 });   // only the watchers can trigger a pass
    t.start();
    expect(t.watcherCount).toBe(2);
    // FSEvents may drop an event written right after the stream is created (seen under parallel test load), so keep
    // appending a fresh record until a watcher-triggered pass picks one up.
    for (let n = 0; records.length === 0; n++) {
      if (n >= 16) throw new Error('timed out waiting for record via fs.watch');
      fs.appendFileSync(file, line({ uuid: `watched-${n}` }));
      await waitFor(() => records.length > 0, 'record via fs.watch', 500).catch(() => undefined);
    }
    expect(records.every((r) => String(r.record.uuid).startsWith('watched-'))).toBe(true);
    t.stop();
    const seen = records.length;
    expect(t.watcherCount).toBe(0);
    expect(created.every((w) => vi.mocked(w.close).mock.calls.length > 0)).toBe(true);
    fs.appendFileSync(file, line({ uuid: 'after-stop' }));
    await t.poll();
    await sleep(80);
    expect(records).toHaveLength(seen);
  });

  it('drops an oversized line and resyncs at the next newline', async () => {
    fs.mkdirSync(dir, { recursive: true });
    const { t, records } = tail();
    t.start();
    const mod = await import('../../../../src/main/terminal/transcriptTail');
    const big = Buffer.alloc(mod.TAIL_MAX_LINE_BYTES + 10, 0x61);
    fs.appendFileSync(file, big);
    await t.poll();
    fs.appendFileSync(file, `tail-of-big\n${line({ uuid: 'after-big' })}`);
    await waitFor(() => records.length === 1, 'record after the oversized line');
    expect(records[0].record.uuid).toBe('after-big');
  });
});

describe('TranscriptTail adversarial', () => {
  it('reads a record written one byte at a time (4-byte emoji, CRLF split between writes) exactly once', async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, '');
    const { t, records } = tail({ pollMs: 60_000 });
    t.start();
    const bytes = Buffer.from(`${JSON.stringify({ uuid: 'bytewise', text: 'limit 🚀 · résumé' })}\r\n`);
    for (let i = 0; i < bytes.length; i++) {
      fs.appendFileSync(file, bytes.subarray(i, i + 1));
      await t.poll();
    }
    await t.poll();
    expect(records.map((r) => r.record)).toEqual([{ uuid: 'bytewise', text: 'limit 🚀 · résumé' }]);
  });

  it('a truncation that grows past the old offset before the next pass starts over instead of gluing stale bytes', async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, '');
    const { t, records } = tail({ pollMs: 60_000 });
    vi.spyOn(fs, 'watch').mockImplementation(() => {
      throw new Error('watch unavailable');   // only explicit passes
    });
    t.start();
    fs.appendFileSync(file, '{"uuid":"stale-partial"');   // an unfinished line
    await t.poll();
    fs.writeFileSync(file, `${line({ uuid: 'fresh-1', pad: 'xxxxxxxxxxxxxxxxxxxxxxxx' })}${line({ uuid: 'fresh-2' })}`);   // truncated and rewritten in place
    await t.poll();
    expect(records.map((r) => r.record.uuid)).toEqual(['fresh-1', 'fresh-2']);
  });

  it('a file deleted and recreated is read from the start; a BOM on the first line is tolerated', async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, line({ uuid: 'history' }));
    const { t, records } = tail({ pollMs: 60_000 });
    t.start();
    fs.rmSync(file);
    await t.poll();
    fs.writeFileSync(file, `﻿${line({ uuid: 'recreated-1' })}${line({ uuid: 'recreated-2' })}`);
    await t.poll();
    expect(records.map((r) => r.record.uuid)).toEqual(['recreated-1', 'recreated-2']);
  });

  it('attaches the watchers once the dirs exist, never twice; start() is idempotent; stop() during a pass ends it without leaks', async () => {
    const { t, records } = tail({ pollMs: 60_000 });
    t.start();
    t.start();
    expect(t.watcherCount).toBe(0);   // neither the project dir nor the session dir exists yet
    fs.mkdirSync(path.join(file.replace(/\.jsonl$/, ''), 'subagents'), { recursive: true });
    await t.poll();
    expect(t.watcherCount).toBe(2);
    await t.poll();
    expect(t.watcherCount).toBe(2);
    fs.writeFileSync(file, Array.from({ length: 2000 }, (_, i) => line({ uuid: `r-${i}` })).join(''));
    const pass = t.poll();
    t.stop();
    await pass;
    await t.poll();
    expect(t.watcherCount).toBe(0);
    expect(t.isStopped).toBe(true);
    const n = records.length;
    fs.appendFileSync(file, line({ uuid: 'after-stop' }));
    await sleep(80);
    expect(records).toHaveLength(n);
  });
});
