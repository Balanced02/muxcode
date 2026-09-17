// PromptHistory (ARCHITECTURE §5.18, TF 5.12): what a composer's ↑ recalls — recorded per project (trimmed, blank and oversized messages
// skipped, a repeat of the newest not doubled, the newest 100 kept), listed this session first then the project's other sessions, newest
// first — forgotten with its project, and persisted in <userData>/prompt-history.json (unreadable entries dropped on load).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { historyOrder, isRepeatOf, PROMPT_HISTORY_MAX_CHARS, PROMPT_HISTORY_PER_PROJECT, promptAttachments } from '@shared/promptHistory';
import { PromptHistory, type PromptHistoryFile } from '../../../../src/main/prompts/PromptHistory';
import { JsonStore } from '../../../../src/main/store/jsonStore';
import { makeTempDir } from '../../../fixtures/home.mjs';

const HARBOR = 'proj-harbor';
const TEMPO = 'proj-tempo';

let dir: string;
let file: string;
let clock: number;
let stores: JsonStore<PromptHistoryFile>[];

async function history() {
  const store = new JsonStore<PromptHistoryFile>({ path: file, defaults: () => ({ version: 1, entries: [] }), debounceMs: 5 });
  stores.push(store);
  const h = new PromptHistory({ store, now: () => clock });
  await h.load();
  return { h, store };
}

const texts = (list: { text: string }[]) => list.map((e) => e.text);

beforeEach(() => {
  dir = makeTempDir('muxcode-prompts-');
  file = path.join(dir, 'prompt-history.json');
  clock = 1_000_000;
  stores = [];
});
afterEach(async () => {
  for (const s of stores.splice(0)) {
    await s.flush().catch(() => undefined);
    s.dispose();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('PromptHistory', () => {
  it("lists this session's messages first, then the project's other sessions', newest first; other projects stay apart", async () => {
    const { h } = await history();
    const say = (conversationId: string, text: string, projectId = HARBOR) => {
      clock += 1000;
      h.record({ projectId, conversationId, text });
    };
    say('conv-a', 'Plan the carer home layout pass');
    say('conv-b', 'Fix the header spacing');
    say('conv-a', 'Run the snapshot tests');
    say('conv-t', 'Profile the timeline', TEMPO);
    say('conv-b', 'Commit it');
    expect(texts(h.list(HARBOR, 'conv-a'))).toEqual(['Run the snapshot tests', 'Plan the carer home layout pass', 'Commit it', 'Fix the header spacing']);
    expect(texts(h.list(HARBOR, 'conv-new'))).toEqual(['Commit it', 'Run the snapshot tests', 'Fix the header spacing', 'Plan the carer home layout pass']);
    expect(texts(h.list(TEMPO, 'conv-a'))).toEqual(['Profile the timeline']);
    expect(h.list(HARBOR, 'conv-a')[0]).toEqual({ text: 'Run the snapshot tests', projectId: HARBOR, conversationId: 'conv-a', at: 1_003_000 });
  });

  it('trims; skips blank and oversized messages and an immediate repeat in the same session; keeps attachments, sanitised', async () => {
    const { h } = await history();
    h.record({ projectId: HARBOR, conversationId: 'conv-a', text: '  Run the tests \n' });
    h.record({ projectId: HARBOR, conversationId: 'conv-a', text: 'Run the tests' });                  // a repeat
    h.record({ projectId: HARBOR, conversationId: 'conv-b', text: 'Run the tests' });                  // another session: kept
    h.record({ projectId: HARBOR, conversationId: 'conv-b', text: ' \n ' });
    h.record({ projectId: HARBOR, conversationId: 'conv-b', text: 7 });
    h.record({ projectId: HARBOR, conversationId: 'conv-b', text: 'x'.repeat(PROMPT_HISTORY_MAX_CHARS + 1) });
    h.record({
      projectId: HARBOR, conversationId: 'conv-b', text: 'Check these',
      attachments: [{ path: 'src/a.ts', kind: 'file' }, { path: 'src/a.ts', kind: 'file' }, { path: '/Users/alex/shot.png', kind: 'image' }, { path: '', kind: 'file' }, { path: 'x', kind: 'video' }, 'nope'],
    });
    h.record({ projectId: HARBOR, conversationId: 'conv-b', text: '', attachments: [{ path: 'README.md', kind: 'file' }] });   // chips alone count
    h.record({ projectId: HARBOR, conversationId: 'conv-a', text: 'Check these', attachments: [{ path: 'src/a.ts', kind: 'file' }] });
    expect(h.list(HARBOR, 'conv-b').map((e) => [e.conversationId, e.text, e.attachments])).toEqual([
      ['conv-b', '', [{ path: 'README.md', kind: 'file' }]],
      ['conv-b', 'Check these', [{ path: 'src/a.ts', kind: 'file' }, { path: '/Users/alex/shot.png', kind: 'image' }]],
      ['conv-b', 'Run the tests', undefined],
      ['conv-a', 'Check these', [{ path: 'src/a.ts', kind: 'file' }]],
      ['conv-a', 'Run the tests', undefined],
    ]);
    const ats = h.list(HARBOR, 'conv-x').map((e) => e.at);
    expect(ats).toEqual([...ats].sort((a, b) => b - a));                                                 // strictly newest first
    expect(new Set(ats).size).toBe(ats.length);                                                          // same millisecond, still ordered
  });

  it('keeps the newest 100 per project; forgetting a project drops only its messages; lists are copies', async () => {
    const { h } = await history();
    for (let i = 1; i <= PROMPT_HISTORY_PER_PROJECT + 5; i++) h.record({ projectId: HARBOR, conversationId: `conv-${i % 3}`, text: `message ${i}` });
    h.record({ projectId: TEMPO, conversationId: 'conv-t', text: 'Profile the timeline' });
    const listed = h.list(HARBOR, 'conv-none');
    expect(listed).toHaveLength(PROMPT_HISTORY_PER_PROJECT);
    expect(listed[0]!.text).toBe('message 105');
    expect(listed.at(-1)!.text).toBe('message 6');
    listed[0]!.text = 'mutated';
    expect(h.list(HARBOR, 'conv-none')[0]!.text).toBe('message 105');

    h.forgetProject(HARBOR);
    expect(h.list(HARBOR, 'conv-1')).toEqual([]);
    expect(texts(h.list(TEMPO, 'conv-t'))).toEqual(['Profile the timeline']);
  });

  it('persists to prompt-history.json and drops unreadable entries on load', async () => {
    const first = await history();
    first.h.record({ projectId: HARBOR, conversationId: 'conv-a', text: 'Run the snapshot tests', attachments: [{ path: 'src/a.ts', kind: 'file' }] });
    await first.store.flush();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as PromptHistoryFile;
    expect(saved).toEqual({ version: 1, entries: [{ text: 'Run the snapshot tests', attachments: [{ path: 'src/a.ts', kind: 'file' }], projectId: HARBOR, conversationId: 'conv-a', at: clock }] });

    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: [
      ...saved.entries,
      { text: 'no project', conversationId: 'conv-a', at: 1 },
      { text: '  ', projectId: HARBOR, conversationId: 'conv-a', at: 2 },
      { text: 'Bad chips dropped', attachments: 'src/a.ts', projectId: HARBOR, conversationId: 'conv-a', at: 3 },
      null,
    ] }));
    const again = await history();
    expect(again.h.list(HARBOR, 'conv-a').map((e) => [e.text, e.attachments])).toEqual([
      ['Bad chips dropped', undefined], ['Run the snapshot tests', [{ path: 'src/a.ts', kind: 'file' }]],
    ]);
  });
});

describe('shared prompt history rules', () => {
  it('promptAttachments, isRepeatOf and historyOrder', () => {
    expect(promptAttachments(undefined)).toBeUndefined();
    expect(promptAttachments([])).toBeUndefined();
    expect(promptAttachments(Array.from({ length: 60 }, (_, i) => ({ path: `f${i}.ts`, kind: 'file' })))).toHaveLength(50);
    const e = { text: 'Run the tests', projectId: HARBOR, conversationId: 'conv-a', at: 1 };
    expect(isRepeatOf(e, { conversationId: 'conv-a', text: 'Run the tests' })).toBe(true);
    expect(isRepeatOf(e, { conversationId: 'conv-a', text: 'Run the tests', attachments: [{ path: 'a.ts', kind: 'file' }] })).toBe(false);
    expect(isRepeatOf(undefined, { conversationId: 'conv-a', text: 'Run the tests' })).toBe(false);
    expect(historyOrder([e, { ...e, text: 'Other', conversationId: 'conv-b', at: 2 }], HARBOR, 'conv-b').map((x) => x.text)).toEqual(['Other', 'Run the tests']);
  });
});
