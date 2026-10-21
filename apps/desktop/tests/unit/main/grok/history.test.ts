// Grok segment history (main/grok/history.ts; docs/ARCHITECTURE.md §5.8 "Loading history", grok design §5): the session's updates.jsonl
// through the ACP reducer, summary.json for the title, and nothing else of the home. Everything in a temp HOME; the fixture is the one
// fake-grok recorded (tests/fixtures/acp/updates.jsonl, summary.json).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Segment } from '@shared/models';
import { grokToolView } from '@shared/grok/tools';
import { itemsFromAcpLines } from '@shared/transcript/acp';
import {
  GROK_SUMMARY_MAX_BYTES, grokContextTokens, grokSegmentReader, readGrokSummary, readGrokUpdates,
} from '../../../../src/main/grok/history';
import { makeTempDir } from '../../../fixtures/home.mjs';

const SID = '00000000-0000-7000-8000-000000000001';
const FIXTURES = path.join(__dirname, '../../../fixtures/acp');

let home: string;
let cwd: string;
let dir: string;

beforeEach(() => {
  home = makeTempDir('mg-hist-');
  cwd = path.join(home, 'Projects', 'harbor');
  fs.mkdirSync(cwd, { recursive: true });
  dir = path.join(home, '.grok', 'sessions', encodeURIComponent(cwd), SID);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(FIXTURES, 'updates.jsonl'), path.join(dir, 'updates.jsonl'));
  fs.copyFileSync(path.join(FIXTURES, 'summary.json'), path.join(dir, 'summary.json'));
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

function segment(over: Partial<Segment> = {}): Segment {
  return {
    id: 'seg-1', index: 1, accountId: 'acc-grok', configDir: null, claudeSessionId: SID, transcriptPath: path.join(dir, 'updates.jsonl'),
    startedAt: 1_792_000_000_000, provider: 'grok', grokCwd: cwd, handoffMode: 'summary', ...over,
  };
}

const lines = () => fs.readFileSync(path.join(FIXTURES, 'updates.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

describe('items', () => {
  it('are the reducer\'s items of every line, the summary segment\'s first prompt flagged, no uuids (never a fork)', async () => {
    const { items, uuids } = await grokSegmentReader.items(segment(), new Set(['ignored']), {});
    expect(uuids).toEqual([]);
    const expected = itemsFromAcpLines(lines(), { segmentIndex: 1, sessionId: SID, normaliseTool: grokToolView, agentName: 'Grok' });
    expect(items.map((i) => i.id)).toEqual(expected.map((i) => i.id));
    expect(items[0]).toMatchObject({ kind: 'user', text: 'Plan the Tempo release', handoffSummary: true, segmentIndex: 1 });
    expect(items.filter((i) => i.kind === 'user' && i.handoffSummary)).toHaveLength(1);
  });

  it('a segment that ended on a limit gets the limit item at its end, as a Claude one does', async () => {
    const { items } = await grokSegmentReader.items(segment({ endReason: 'limit_week', endedAt: 1_792_000_900_000, handoffMode: 'clean' }), new Set(), {});
    expect(items.at(-1)).toMatchObject({ kind: 'limit', id: 'limit:seg-1', ts: 1_792_000_900_000, block: { accountId: 'acc-grok', kind: 'seven_day', scope: 'account' } });
  });

  it('tolerates a partial last line (grok still writing), blank and broken lines, and a missing file', async () => {
    const file = path.join(dir, 'updates.jsonl');
    const whole = (await grokSegmentReader.items(segment(), new Set(), {})).items;
    fs.appendFileSync(file, '\nnot json\n{"timestamp":1792000999,"method":"session/update","params":{"sessionId":"');
    expect((await grokSegmentReader.items(segment(), new Set(), {})).items).toEqual(whole);
    fs.rmSync(file);
    expect(await grokSegmentReader.items(segment(), new Set(), {})).toEqual({ items: [], uuids: [] });
  });

  it('opens nothing that is not a Grok session\'s updates.jsonl, or that a symlink leads to', async () => {
    const elsewhere = path.join(home, 'elsewhere.jsonl');
    fs.copyFileSync(path.join(dir, 'updates.jsonl'), elsewhere);
    expect(await readGrokUpdates(elsewhere)).toEqual([]);
    expect(await readGrokUpdates(path.join(home, '.grok', 'auth.json'))).toEqual([]);
    const linked = path.join(home, '.grok', 'sessions', encodeURIComponent(cwd), '00000000-0000-7000-8000-000000000002');
    fs.mkdirSync(linked);
    fs.symlinkSync(elsewhere, path.join(linked, 'updates.jsonl'));
    expect(await readGrokUpdates(path.join(linked, 'updates.jsonl'))).toEqual([]);
    const linkedDir = path.join(home, '.grok', 'sessions', encodeURIComponent(cwd), '00000000-0000-7000-8000-000000000003');
    fs.symlinkSync(dir, linkedDir);
    expect(await readGrokUpdates(path.join(linkedDir, 'updates.jsonl'))).toEqual([]);
    expect(await readGrokSummary(path.join(linkedDir, 'updates.jsonl'))).toBeUndefined();
    expect(await readGrokSummary(path.join(dir, 'updates.jsonl'))).toMatchObject({ generated_title: 'Title: Name this session' });
  });

  it('summary.json over GROK_SUMMARY_MAX_BYTES is not read, valid JSON or not; one just under it is', async () => {
    const file = path.join(dir, 'summary.json');
    const sized = (bytes: number) => {
      const head = JSON.stringify({ generated_title: 'Tempo', pad: '' });
      return JSON.stringify({ generated_title: 'Tempo', pad: 'x'.repeat(bytes - head.length) });
    };
    fs.writeFileSync(file, sized(GROK_SUMMARY_MAX_BYTES + 1));
    expect(fs.statSync(file).size).toBe(GROK_SUMMARY_MAX_BYTES + 1);
    expect(await readGrokSummary(path.join(dir, 'updates.jsonl'))).toBeUndefined();
    fs.writeFileSync(file, sized(GROK_SUMMARY_MAX_BYTES));
    expect(await readGrokSummary(path.join(dir, 'updates.jsonl'))).toMatchObject({ generated_title: 'Tempo' });
  });
});

describe('tail', () => {
  it('summary.json gives the title and the model; title_is_manual is the owner\'s title', async () => {
    expect(await grokSegmentReader.tail(segment())).toEqual({ title: 'Title: Name this session', model: 'grok-4.7', contextTokens: 15_830 });
    const summary = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ ...summary, generated_title: 'Berth  screen\nplan', title_is_manual: true }));
    expect(await grokSegmentReader.tail(segment())).toMatchObject({ title: 'Berth screen plan', titleIsUser: true });
    fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ ...summary, generated_title: null, current_model_id: '' }));
    expect(await grokSegmentReader.tail(segment())).toEqual({ contextTokens: 15_830 });
    fs.rmSync(path.join(dir, 'summary.json'));
    expect(await grokSegmentReader.tail(segment())).toEqual({ contextTokens: 15_830 });
  });

  it('with items, the tail\'s items (the last prompt, cut off, reads as an interrupted write)', async () => {
    const { items } = await grokSegmentReader.tail(segment({ handoffMode: 'clean' }), { items: true });
    expect(items?.at(-1)).toMatchObject({ kind: 'tool_use', name: 'Write', status: 'error' });
    expect(items?.at(-2)).toMatchObject({ kind: 'user', text: 'Create probe.txt one more time' });
  });

  it('the context size is the newest prompt\'s largest totalTokens (response_completed is not persisted, TF 10.12)', async () => {
    const at = (promptId: string, totalTokens: number) => ({ method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } }, _meta: { promptId, totalTokens } } });
    expect(grokContextTokens([at('a', 31_000), at('b', 1_398), at('b', 15_640), at('b', 15_669), { method: '_x.ai/session/update', params: { sessionId: SID, update: { sessionUpdate: 'turn_completed' } } }])).toBe(15_669);
    expect(grokContextTokens([])).toBeUndefined();
    // As grok persists it: every thought, message and tool line of a prompt carries the size (the recorded session's last prompt, cut off).
    const last = lines().filter((l) => l.params._meta?.promptId !== undefined).at(-1).params._meta;
    expect(last.totalTokens).toBe(15_830);
    expect(grokContextTokens(lines())).toBe(15_830);
    expect((await grokSegmentReader.tail(segment())).contextTokens).toBe(15_830);
    fs.appendFileSync(path.join(dir, 'updates.jsonl'), `${JSON.stringify(at('c', 16_000))}\n`);
    expect((await grokSegmentReader.tail(segment())).contextTokens).toBe(16_000);
  });
});

describe('statKey and locate', () => {
  it('statKey follows updates.jsonl only; locate finds the session by its id in the account\'s home', async () => {
    const seg = segment();
    const before = await grokSegmentReader.statKey(seg);
    expect(before).toMatch(/^\d+:[\d.]+$/);
    expect(grokSegmentReader.statKeySync(seg)).toBe(before);
    fs.writeFileSync(path.join(dir, 'summary.json'), '{}');
    expect(await grokSegmentReader.statKey(seg)).toBe(before);
    fs.appendFileSync(seg.transcriptPath, '\n');
    expect(await grokSegmentReader.statKey(seg)).not.toBe(before);
    expect(await grokSegmentReader.statKey({ ...seg, transcriptPath: path.join(home, 'x.jsonl') })).toBe('-');

    expect(await grokSegmentReader.locate(seg, home)).toBe(seg.transcriptPath);
    // Recorded under another cwd spelling: found by its id under sessions/ (configDir null = <home>/.grok).
    const moved = { ...seg, transcriptPath: path.join(home, '.grok', 'sessions', encodeURIComponent('/Users/alex/elsewhere'), SID, 'updates.jsonl') };
    expect(await grokSegmentReader.locate(moved, home)).toBe(seg.transcriptPath);
    const other = path.join(home, '.gk');
    expect(await grokSegmentReader.locate({ ...moved, configDir: other }, home)).toBeUndefined();
  });
});
