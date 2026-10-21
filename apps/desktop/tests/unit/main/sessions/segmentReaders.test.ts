// Segment readers (docs/ARCHITECTURE.md §5.8 "The agent seam", grok design §5): a segment's transcript is read by its provider's reader.
// Claude's is today's history.ts reading, unchanged; a Grok segment's reads its `updates.jsonl` through the ACP reducer and never through
// the Claude parser — an ACP file holding Claude-shaped lines gives no Claude items, and the Claude readers refuse its path.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Segment } from '@shared/models';
import {
  loadConversationItems, readSegmentRecords, readSubagentRecords, readTailInfo, segmentItems,
} from '../../../../src/main/sessions/history';
import { grokSegmentReader } from '../../../../src/main/grok/history';
import { claudeSegmentReader, readerFor } from '../../../../src/main/sessions/segmentReaders';
import { makeTempDir, writeTranscript } from '../../../fixtures/home.mjs';

const GROK_SID = '00000000-0000-7000-8000-000000000001';

let home: string;
let cwd: string;
let profile: string;

beforeEach(() => {
  home = makeTempDir('muxcode-readers-');
  cwd = path.join(home, 'Projects', 'harbor');
  fs.mkdirSync(cwd, { recursive: true });
  profile = path.join(home, '.claude');
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

function claudeSegment(over: Partial<Segment> = {}): { seg: Segment; records: any[] } {
  const t = writeTranscript(profile, { cwd, turns: [{ user: 'Plan the Tempo release', assistant: 'Here is the plan.' }], aiTitle: 'Tempo release plan' });
  return {
    seg: { id: 'seg-0', index: 0, accountId: 'acc-personal', configDir: null, claudeSessionId: t.sessionId, transcriptPath: t.path, startedAt: 1_789_000_000_000, ...over },
    records: t.records,
  };
}

/** A Grok segment whose `updates.jsonl` holds Claude transcript lines: a Claude reader would turn them into items. */
function grokSegment(): Segment {
  const claude = writeTranscript(profile, { cwd, turns: [{ user: 'Not a Grok line', assistant: 'Parsed as Claude' }], aiTitle: 'Wrong reader' });
  const dir = path.join(home, '.grok', 'sessions', encodeURIComponent(cwd), GROK_SID);
  fs.mkdirSync(dir, { recursive: true });
  const updates = path.join(dir, 'updates.jsonl');
  fs.copyFileSync(claude.path, updates);
  return {
    id: 'seg-1', index: 1, accountId: 'acc-grok', configDir: null, claudeSessionId: GROK_SID, transcriptPath: updates, startedAt: 1_789_000_100_000,
    provider: 'grok', grokCwd: cwd, handoffMode: 'clean',
  };
}

describe('readerFor', () => {
  it('reads a Claude segment (no provider) with the Claude reader and a Grok segment with the Grok one', () => {
    expect(readerFor({})).toBe(claudeSegmentReader);
    expect(readerFor({ provider: undefined })).toBe(claudeSegmentReader);
    expect(readerFor({ provider: 'grok' })).toBe(grokSegmentReader);
    expect(readerFor({ provider: 'cursor' } as never)).toBe(claudeSegmentReader);   // anything but 'grok' is Claude (providerOf)
  });
});

describe('the Claude reader', () => {
  it('tail is readTailInfo: the ai-title, the newest real model and context size, and with items the tail\'s items', async () => {
    const { seg } = claudeSegment();
    const info = await readTailInfo(seg.transcriptPath);
    const tail = await claudeSegmentReader.tail(seg);
    expect(tail).toEqual({ title: info.aiTitle, model: info.model, contextTokens: info.contextTokens });
    expect(tail).toMatchObject({ title: 'Tempo release plan', model: 'claude-sonnet-4-6', contextTokens: 4 + 100 + 13000 + 20 });
    expect((await claudeSegmentReader.tail(seg, { items: true })).items).toEqual(segmentItems(seg, info.records, new Set()));
    expect(await claudeSegmentReader.tail({ ...seg, transcriptPath: path.join(home, 'missing.jsonl') })).toEqual({});
  });

  it('items are the segment\'s own, less the skipped uuids, with every record uuid for the next fork', async () => {
    const { seg, records } = claudeSegment();
    const all = await claudeSegmentReader.items(seg, new Set(), {});
    expect(all.uuids).toEqual(records.map((r) => r.uuid));
    expect(all.items.map((i) => i.kind)).toEqual(['user', 'assistant_text']);
    const skipped = await claudeSegmentReader.items(seg, new Set([records[0].uuid]), {});
    expect(skipped.items.map((i) => i.kind)).toEqual(['assistant_text']);
    expect(await loadConversationItems([seg], undefined, undefined, { readerFor })).toEqual(await loadConversationItems([seg]));
  });

  it('statKey changes with the transcript, and locate finds a moved transcript by its id in the profile', async () => {
    const { seg } = claudeSegment();
    const before = await claudeSegmentReader.statKey(seg);
    expect(JSON.parse(before)).toEqual([expect.stringMatching(/^\d+:[\d.]+$/), '-']);
    expect(claudeSegmentReader.statKeySync(seg)).toBe(before);
    fs.appendFileSync(seg.transcriptPath, `${JSON.stringify({ type: 'ai-title', aiTitle: 'Renamed', sessionId: seg.claudeSessionId })}\n`);
    expect(await claudeSegmentReader.statKey(seg)).not.toBe(before);
    expect(claudeSegmentReader.statKeySync(seg)).toBe(await claudeSegmentReader.statKey(seg));
    expect(await claudeSegmentReader.locate(seg, home)).toBe(seg.transcriptPath);
    const moved = path.join(profile, 'projects', 'elsewhere', `${seg.claudeSessionId}.jsonl`);
    fs.mkdirSync(path.dirname(moved), { recursive: true });
    fs.renameSync(seg.transcriptPath, moved);
    expect(await claudeSegmentReader.locate(seg, home)).toBe(moved);
  });
});

describe('a Grok segment', () => {
  it('never parses its updates.jsonl as Claude JSONL: Claude-shaped lines give no items, and the Claude readers refuse the path', async () => {
    const seg = grokSegment();
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    expect(await readerFor(seg).items(seg, new Set(), {})).toEqual({ items: [], uuids: [] });
    expect((await readerFor(seg).tail(seg, { items: true })).items).toEqual([]);
    expect(await readTailInfo(seg.transcriptPath)).toEqual({ records: [] });
    expect(await readSegmentRecords(seg.transcriptPath)).toEqual([]);
    expect(await readSubagentRecords(seg.transcriptPath)).toEqual([]);
    // statKey is the file's own; the history key changes with it.
    expect(await readerFor(seg).statKey(seg)).toMatch(/^\d+:[\d.]+$/);
    expect(readerFor(seg).statKeySync(seg)).toBe(await readerFor(seg).statKey(seg));
    expect(await readerFor(seg).locate(seg, home)).toBe(seg.transcriptPath);
  });

  it("adds its divider to a conversation's history, after the Claude segment's items", async () => {
    const { seg } = claudeSegment();
    const grok = grokSegment();
    const items = await loadConversationItems([seg, grok], undefined, undefined, { readerFor });
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant_text', 'account_switch']);
    expect(items[2]).toMatchObject({ id: 'switch:seg-1', fromAccountId: 'acc-personal', toAccountId: 'acc-grok', handoffMode: 'clean' });
  });
});
