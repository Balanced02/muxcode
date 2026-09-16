// History stitching across segments (ARCHITECTURE §5.8 "Loading history") and imported sessions, without any process.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { Segment } from '@shared/models';
import {
  crossesOrgBoundary, endReasonForBlock, limitLabel, loadConversationItems, promptTitle, readTailInfo, shellQuote,
} from '../../../../src/main/sessions/history';
import { ConversationStore } from '../../../../src/main/sessions/ConversationStore';
import { countMessages } from '@shared/transcript/window';
import { tasksFromItems } from '@shared/transcript/tasks';
import { makeTempDir, writeTranscript } from '../../../fixtures/home.mjs';
import { makeHarness, type Harness } from '../../../integration/sessions/harness';

let H: Harness;

beforeEach(async () => {
  H = await makeHarness();
});

afterEach(async () => {
  await H.cleanup();
});

type Kind<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;
const ofKind = <K extends ChatItem['kind']>(items: ChatItem[], kind: K) => items.filter((i): i is Kind<K> => i.kind === kind);

function segment(over: Partial<Segment> & Pick<Segment, 'index' | 'accountId' | 'configDir' | 'claudeSessionId' | 'transcriptPath'>): Segment {
  return { id: `seg-${over.index}`, startedAt: 1_789_000_000_000 + over.index * 1000, ...over };
}

/** Writes `records` as a compact JSONL transcript of `sessionId` in `profileDir`. */
function writeRecords(profileDir: string, cwd: string, sessionId: string, records: object[]): string {
  const src = writeTranscript(profileDir, { cwd, sessionId, turns: [] });
  fs.writeFileSync(src.path, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
  return src.path;
}

describe('loadConversationItems', () => {
  it('stitches fork, summary and missing segments: no duplicates, dividers, handoff summary flag, limit items', async () => {
    const cwd = H.repo;
    // segment 0 on the Team profile: codeword turn, then a limit record (quotaLimits, TF 4.2)
    const s0 = writeTranscript(H.workProfile.dir, {
      cwd, turns: [{ user: 'Remember the codeword PAPAYA-42', assistant: 'Noted.' }],
      limit: { rateLimitType: 'five_hour', resetsAt: 1_789_010_000 },
    });
    // segment 1 on the default profile: a --fork-session copy (uuids kept, sessionId rewritten) + the API-error tail + a new turn
    const sid1 = randomUUID();
    const copied = s0.records.map((r) => ({ ...r, sessionId: sid1 }));
    let parent = copied[copied.length - 1].uuid;
    const t = Date.parse(copied[copied.length - 1].timestamp);
    const rec = (type: string, fields: object, i: number) => {
      const r = { parentUuid: parent, isSidechain: false, type, cwd, sessionId: sid1, uuid: randomUUID(), timestamp: new Date(t + i * 1000).toISOString(), ...fields };
      parent = r.uuid;
      return r;
    };
    const fork = [
      ...copied,
      rec('user', { message: { role: 'user', content: 'Continue from where you left off.' } }, 1),
      rec('assistant', { message: { id: 'x', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } }, 2),
      rec('user', { message: { role: 'user', content: 'What was the codeword?' } }, 3),
      rec('assistant', { message: { id: 'msg_2', role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'The codeword is PAPAYA-42.' }], usage: { input_tokens: 4, cache_creation_input_tokens: 9485, cache_read_input_tokens: 13607, output_tokens: 9 } } }, 4),
    ];
    const p1 = writeRecords(H.defaultProfile.dir, cwd, sid1, fork);
    // segment 2 back on the Team profile as a summary
    const s2 = writeTranscript(H.workProfile.dir, { cwd, turns: [{ user: 'Continuing a session from another account. Handoff summary:\n\nPROJECT\nharbor', assistant: 'On it.' }, { user: 'Thanks', assistant: 'Done.' }] });
    const segments: Segment[] = [
      segment({ index: 0, accountId: H.work.id, configDir: H.work.configDir, claudeSessionId: s0.sessionId, transcriptPath: s0.path, endedAt: 1, endReason: 'limit_5h' }),
      segment({ index: 1, accountId: H.personal.id, configDir: null, claudeSessionId: sid1, transcriptPath: p1, handoffMode: 'full_history', forkedFromSegmentId: 'seg-0', firstTurnCacheCreationTokens: 9485, endedAt: 2, endReason: 'manual' }),
      segment({ index: 2, accountId: H.work.id, configDir: H.work.configDir, claudeSessionId: s2.sessionId, transcriptPath: s2.path, handoffMode: 'summary', endedAt: 3, endReason: 'limit_week' }),
      segment({ index: 3, accountId: H.personal.id, configDir: null, claudeSessionId: randomUUID(), transcriptPath: path.join(H.home, 'missing.jsonl'), handoffMode: 'clean' }),
    ];

    const items = await loadConversationItems(segments);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    expect(ofKind(items, 'user').map((u) => [u.segmentIndex, u.text.split('\n')[0], !!u.synthetic, !!u.handoffSummary])).toEqual([
      [0, 'Remember the codeword PAPAYA-42', false, false],
      [1, 'Continue from where you left off.', true, false],
      [1, 'What was the codeword?', false, false],
      [2, 'Continuing a session from another account. Handoff summary:', false, true],
      [2, 'Thanks', false, false],
    ]);
    const dividers = ofKind(items, 'account_switch');
    expect(dividers.map((d) => [d.id, d.fromAccountId, d.toAccountId, d.handoffMode, d.cacheCreationTokens, d.segmentIndex])).toEqual([
      ['switch:seg-1', H.work.id, H.personal.id, 'full_history', 9485, 1],
      ['switch:seg-2', H.personal.id, H.work.id, 'summary', undefined, 2],
      ['switch:seg-3', H.work.id, H.personal.id, 'clean', undefined, 3],
    ]);
    expect(items[items.length - 1]!.kind).toBe('account_switch');       // the missing transcript adds nothing after its divider

    const limits = ofKind(items, 'limit');
    expect(limits.map((l) => [l.segmentIndex, l.block.kind, l.block.resetsAt])).toEqual([
      [0, 'five_hour', 1_789_010_000_000],                               // from the quotaLimits record, once (the fork copy is dropped)
      [2, 'seven_day', null],                                           // synthesized for a segment that ended on a limit without a record
    ]);
    const errorRecord = s0.records[s0.records.length - 1];
    const at = items.findIndex((i) => i.id === errorRecord.uuid);
    expect(items[at]!.kind).toBe('system_note');
    expect(items[at + 1]).toMatchObject({ kind: 'limit', id: `limit:${errorRecord.uuid}` });
    expect(items.every((it, i) => i === 0 || it.segmentIndex >= items[i - 1]!.segmentIndex)).toBe(true);

    const tail = await readTailInfo(p1);
    expect(tail).toMatchObject({ model: 'claude-sonnet-4-6', contextTokens: 4 + 9485 + 13607 + 9 });
    expect((await readTailInfo(path.join(H.home, 'nope.jsonl'))).records).toEqual([]);
  });
});

describe('subagent transcripts', () => {
  it('nests <sid>/subagents/agent-*.jsonl under the Task tool call by .meta.json toolUseId, merged by time', async () => {
    const sid = randomUUID();
    const t0 = Date.parse('2026-09-16T10:00:00.000Z');
    const at = (s: number) => new Date(t0 + s * 1000).toISOString();
    const base = { isSidechain: false, cwd: H.repo, sessionId: sid };
    const main = [
      { ...base, type: 'user', uuid: randomUUID(), timestamp: at(0), message: { role: 'user', content: 'Review the diff' } },
      { ...base, type: 'assistant', uuid: randomUUID(), timestamp: at(1), message: { id: 'msg_1', role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'tool_use', id: 'toolu_task', name: 'Task', input: { description: 'Review the diff' } }] } },
      { ...base, type: 'user', uuid: randomUUID(), timestamp: at(9), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_task', content: 'Looks good.' }] } },
      { ...base, type: 'assistant', uuid: randomUUID(), timestamp: at(10), message: { id: 'msg_2', role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'The reviewer found nothing.' }] } },
    ];
    const transcript = writeRecords(H.defaultProfile.dir, H.repo, sid, main);
    const subDir = path.join(path.dirname(transcript), sid, 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    const side = [
      { isSidechain: true, cwd: H.repo, sessionId: sid, type: 'user', uuid: randomUUID(), timestamp: at(2), message: { role: 'user', content: 'Review the diff' } },
      { isSidechain: true, cwd: H.repo, sessionId: sid, type: 'assistant', uuid: randomUUID(), timestamp: at(5), message: { id: 'msg_s', role: 'assistant', model: 'claude-haiku-4-5', content: [{ type: 'text', text: 'Checking the files.' }] } },
    ];
    fs.writeFileSync(path.join(subDir, 'agent-a1.jsonl'), `${side.map((r) => JSON.stringify(r)).join('\n')}\n`);
    fs.writeFileSync(path.join(subDir, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Review the diff', toolUseId: 'toolu_task', spawnDepth: 1 }));
    fs.writeFileSync(path.join(subDir, 'agent-b2.jsonl'), `${JSON.stringify({ ...side[1], uuid: randomUUID() })}\n`);   // no meta: skipped

    const items = await loadConversationItems([segment({ index: 0, accountId: H.personal.id, configDir: null, claudeSessionId: sid, transcriptPath: transcript })]);
    expect(items.map((i) => [i.kind, 'parentToolUseId' in i ? i.parentToolUseId ?? null : null])).toEqual([
      ['user', null], ['tool_use', null], ['assistant_text', 'toolu_task'], ['assistant_text', null],
    ]);
    expect(ofKind(items, 'tool_use')[0]).toMatchObject({ status: 'done', result: { text: 'Looks good.' } });
  });
});

describe('imported sessions', () => {
  it('imports a discovered session once, keeps a custom title as a user title, and opens it like any other', async () => {
    const plain = writeTranscript(H.defaultProfile.dir, { cwd: H.repo, turns: [{ user: 'Tidy the routine editor', assistant: 'Tidied.' }], aiTitle: 'Routine editor tidy' });
    const custom = writeTranscript(H.workProfile.dir, { cwd: H.repo, turns: [{ user: 'Review the PR', assistant: 'Reviewed.' }], customTitle: 'PR review and merge preparation' });
    const discovered = await H.index.scanProject(H.repo);
    expect(discovered).toHaveLength(2);

    const a = await H.sm.importDiscovered(H.project.id, discovered.find((d) => d.sessionId === plain.sessionId)!);
    expect(a).toMatchObject({ origin: 'imported', title: 'Routine editor tidy', cwd: H.repo, initialAccountId: H.personal.id });
    expect(a.titleSource).toBeUndefined();
    expect(a.segments).toMatchObject([{ index: 0, accountId: H.personal.id, configDir: null, claudeSessionId: plain.sessionId, transcriptPath: plain.path }]);
    expect(await H.sm.importDiscovered(H.project.id, discovered.find((d) => d.sessionId === plain.sessionId)!)).toMatchObject({ id: a.id });
    // renderer input is not trusted: only a transcript the project scan finds can be imported, with the scanned cwd/configDir
    const customFound = discovered.find((d) => d.sessionId === custom.sessionId)!;
    await expect(H.sm.importDiscovered(H.project.id, { ...customFound, transcriptPath: '/etc/hosts' })).rejects.toThrow(/not found/);
    const forged = await H.sm.importDiscovered(H.project.id, { ...customFound, cwd: '/', configDir: null, accountId: H.personal.id });
    expect(forged).toMatchObject({ cwd: H.repo, initialAccountId: H.work.id });
    H.store.removeConversation(forged.id);

    const b = await H.sm.importDiscovered(H.project.id, discovered.find((d) => d.sessionId === custom.sessionId)!);
    expect(b).toMatchObject({ title: 'PR review and merge preparation', titleSource: 'user', initialAccountId: H.work.id });

    const opened = await H.sm.open(b.id);
    expect(opened.items.map((i) => (i.kind === 'user' || i.kind === 'assistant_text' ? i.text : i.kind))).toEqual(['Review the PR', 'Reviewed.']);
    expect(opened.live).toMatchObject({ phase: 'closed', accountId: H.work.id, pendingPermissions: [] });
    expect(await H.sm.tasks(b.id)).toEqual([]);
    expect(H.sm.terminalCommand(b.id)).toBe(`cd ${H.repo} && CLAUDE_CONFIG_DIR=${H.work.configDir} claude --resume ${custom.sessionId}`);
    const summaries = await H.sm.summaries();
    expect(summaries.map((s) => s.conversation.id).sort()).toEqual([a.id, b.id].sort());

    // resume of an imported session: --resume <sid> in its own profile
    await H.sendAndWait(b.id, 'Anything left?');
    const line = H.log()[0]!;
    expect(line.CLAUDE_CONFIG_DIR).toBe(H.work.configDir);
    expect(line.argv[line.argv.indexOf('--resume') + 1]).toBe(custom.sessionId);
    expect(H.store.getConversation(b.id)!.segments).toHaveLength(1);
  });
});

describe('long histories (conversations.open limit, loadEarlier)', () => {
  it('opens the newest page with what is left before it; the pages add up to the whole conversation; big structured results are capped', async () => {
    const src = writeTranscript(H.defaultProfile.dir, { cwd: H.repo, turns: Array.from({ length: 400 }, (_, i) => ({ user: `Question ${i}`, assistant: `Answer ${i}` })) });
    // an early TodoWrite (the checklist must survive paging) and a Read whose structured result carries a 200 KB file
    const t = Date.parse(src.records[0].timestamp) - 10_000;
    const base = { isSidechain: false, cwd: H.repo, sessionId: src.sessionId, parentUuid: null };
    const todos = [{ content: 'Map the berth schedule', status: 'completed' }, { content: 'Add availability', status: 'in_progress' }];
    const early = [
      { ...base, type: 'user', uuid: randomUUID(), timestamp: new Date(t).toISOString(), message: { role: 'user', content: 'Plan the work' } },
      { ...base, type: 'assistant', uuid: randomUUID(), timestamp: new Date(t + 1000).toISOString(), message: { id: 'msg_todo', role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'tool_use', id: 'toolu_todo', name: 'TodoWrite', input: { todos } }] } },
      { ...base, type: 'user', uuid: randomUUID(), timestamp: new Date(t + 2000).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_todo', content: 'Todos updated' }] }, toolUseResult: { oldTodos: [], newTodos: todos } },
      { ...base, type: 'assistant', uuid: randomUUID(), timestamp: new Date(t + 3000).toISOString(), message: { id: 'msg_read', role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: `${H.repo}/big.log` } }] } },
      { ...base, type: 'user', uuid: randomUUID(), timestamp: new Date(t + 4000).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_read', content: 'big' }] }, toolUseResult: { type: 'text', file: { filePath: `${H.repo}/big.log`, content: 'x'.repeat(200_000), numLines: 1 } } },
    ];
    fs.writeFileSync(src.path, `${[...early, ...src.records].map((r) => JSON.stringify(r)).join('\n')}\n`);
    const [found] = await H.index.scanProject(H.repo);
    const conv = await H.sm.importDiscovered(H.project.id, found!);

    const all = (await H.sm.open(conv.id)).items;
    expect(all).toHaveLength(3 + 800);
    expect(JSON.stringify(all).length).toBeLessThan(200_000);          // the 200 KB structured file content is not kept
    expect(all[2]).toMatchObject({ kind: 'tool_use', name: 'Read', result: { structured: { type: 'text', file: { numLines: 1 } }, structuredTruncated: true } });

    const first = await H.sm.open(conv.id, { limit: 300 });
    expect(first.items.length).toBeLessThanOrEqual(300 + 75);
    expect(first.items.at(-1)).toEqual(all.at(-1));
    expect(first.earlier!.count + first.items.length).toBe(all.length);
    expect(first.earlier!.messages + countMessages(first.items)).toBe(countMessages(all));
    expect(tasksFromItems([...first.earlier!.taskItems, ...first.items])).toEqual(tasksFromItems(all));
    expect(tasksFromItems(all).map((x) => x.content)).toEqual(['Map the berth schedule', 'Add availability']);

    const pages = [first.items];
    let earlier = first.earlier;
    while (earlier) {
      const page = await H.sm.loadEarlier(conv.id, pages[0]![0]!.id, 300);
      pages.unshift(page.items);
      earlier = page.earlier;
    }
    expect(pages.flat()).toEqual(all);
    await expect(H.sm.loadEarlier(conv.id, 'not-an-item')).rejects.toThrow(/changed/);
    expect((await H.sm.open(conv.id, { limit: 0 })).items).toHaveLength(all.length);   // not a usable limit: everything
  });

  it('an idle open re-reads the transcripts only when a segment or its transcript changed', async () => {
    const src = writeTranscript(H.defaultProfile.dir, { cwd: H.repo, turns: [{ user: 'Tidy the routine editor', assistant: 'Tidied.' }] });
    const [found] = await H.index.scanProject(H.repo);
    const conv = await H.sm.importDiscovered(H.project.id, found!);
    const a = await H.sm.open(conv.id);
    const b = await H.sm.open(conv.id);
    expect(b.items[0]).toBe(a.items[0]);                                 // same objects: nothing was parsed again
    const last = src.records[src.records.length - 1];
    fs.appendFileSync(src.path, `${JSON.stringify({ ...last, uuid: randomUUID(), parentUuid: last.uuid, type: 'user', message: { role: 'user', content: 'Typed in a terminal' }, timestamp: new Date().toISOString() })}\n`);
    const c = await H.sm.open(conv.id);
    expect(c.items[0]).not.toBe(a.items[0]);
    expect(c.items.at(-1)).toMatchObject({ kind: 'user', text: 'Typed in a terminal' });
    H.store.endSegment(conv.id, H.store.latestSegment(conv.id)!.id, 'manual');   // segment metadata counts too
    expect((await H.sm.open(conv.id)).items[0]).not.toBe(c.items[0]);
  });
});

describe('ConversationStore titleSource (additive, §9.4)', () => {
  it('keeps only auto | user on load, renames as user, and auto-titles only non-user titles', async () => {
    const dir = makeTempDir('muxcode-titles-');
    try {
      const base = { projectId: 'p1', cwd: '/Users/alex/Projects/harbor', createdAt: 1, updatedAt: 1, permissionMode: 'default', segments: [], origin: 'app' };
      fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ version: 1, projects: [{ id: 'p1', path: '/Users/alex/Projects/harbor', name: 'harbor', addedAt: 1 }] }));
      fs.writeFileSync(path.join(dir, 'conversations.json'), JSON.stringify({ version: 1, conversations: [
        { ...base, id: 'c1', title: 'A', titleSource: 'user' },
        { ...base, id: 'c2', title: 'B', titleSource: 'robot' },
        { ...base, id: 'c3', title: 'C' },
      ] }));
      const store = new ConversationStore({ dir, debounceMs: 5, realpath: async (p) => p });
      await store.load();
      expect(store.getConversation('c1')!.titleSource).toBe('user');
      expect('titleSource' in store.getConversation('c2')!).toBe(false);
      expect(store.setAutoTitle('c1', 'Generated')).toBeUndefined();
      expect(store.setAutoTitle('c3', '  Generated\n title ')).toMatchObject({ title: 'Generated title' });
      expect(store.setAutoTitle('c3', 'Generated title')).toBeUndefined();
      expect(store.setAutoTitle('c3', '   ')).toBeUndefined();
      expect(store.renameConversation('c3', 'Mine')).toMatchObject({ title: 'Mine', titleSource: 'user' });
      expect(store.setAutoTitle('c3', 'Generated again')).toBeUndefined();
      expect(() => store.setAutoTitle('nope', 'x')).toThrow(/Unknown conversation/);
      await store.flush();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('helpers', () => {
  it('org boundary, end reasons, labels, prompt titles, quoting', () => {
    expect(crossesOrgBoundary(H.work, H.personal)).toBe(true);
    expect(crossesOrgBoundary(H.personal, { ...H.personal, id: 'other' })).toBe(false);
    expect(crossesOrgBoundary(undefined, H.personal)).toBe(true);
    expect(crossesOrgBoundary(H.work, { ...H.work, identity: { ...H.work.identity, organizationUuid: undefined } })).toBe(true);
    const block = (kind: any, scope: any = 'account') => ({ accountId: 'a', kind, scope, resetsAt: null, observedAt: 0 });
    expect(endReasonForBlock(block('five_hour'))).toBe('limit_5h');
    expect(endReasonForBlock(block('seven_day'))).toBe('limit_week');
    expect(endReasonForBlock(block('seven_day_opus', 'model'))).toBe('limit_model');
    expect(endReasonForBlock(block('unknown'))).toBe('limit_5h');
    expect(endReasonForBlock(block('unknown', 'model'))).toBe('limit_model');
    expect(limitLabel('five_hour')).toBe('session limit');
    expect(limitLabel('model:Fable')).toBe('Fable limit');
    expect(promptTitle('  first   line \n second')).toBe('first line');
    expect(Array.from(promptTitle('é'.repeat(100)))).toHaveLength(80);
    expect(shellQuote('/Users/alex/Projects/harbor')).toBe('/Users/alex/Projects/harbor');
    expect(shellQuote("/Users/alex/My Projects/it's")).toBe(`'/Users/alex/My Projects/it'\\''s'`);
  });
});
