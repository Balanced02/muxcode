// The ACP reducer (@shared/transcript/acp; docs/ARCHITECTURE.md §3 "ACP to ChatItem", grok design D5) over Grok's tool mapping, on the
// fixtures fake-grok recorded (tests/fixtures/acp/record.mjs: live.jsonl, replay.jsonl, updates.jsonl) and on frames in the shapes the
// TF 10.12 capture saw. Placeholders only.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { grokToolView } from '@shared/grok/tools';
import { tasksFromItems } from '@shared/transcript/tasks';
import { historyWindow } from '@shared/transcript/window';
import {
  ACP_TICKS_PER_USD, ACP_UPDATE_METHODS, acpContentText, acpDeniedNote, applyAcpUpdate, echoAcpPrompt, itemsFromAcpLines, releaseAcpCursor,
  type AcpContext, type AcpTranscriptState,
} from '@shared/transcript/acp';

const SID = '00000000-0000-7000-8000-000000000001';
const FIXTURES = path.join(__dirname, '../../../fixtures/acp');
const CTX: AcpContext = { segmentIndex: 2, sessionId: SID, normaliseTool: grokToolView, agentName: 'Grok' };

const fixture = (name: string): any[] => fs.readFileSync(path.join(FIXTURES, name), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const state = (): AcpTranscriptState => ({ items: [], index: new Map() });
const ofKind = <K extends ChatItem['kind']>(items: ChatItem[], kind: K) => items.filter((i): i is Extract<ChatItem, { kind: K }> => i.kind === kind);

/** Applies frames as a live driver does, echoing each prompt's blocks (from the persisted user chunks) when its turn starts (sessions/changed working). */
function live(frames: any[], prompts: string[][], now = 1_792_000_500_000): AcpTranscriptState {
  const s = state();
  const started = new Set<unknown>();
  let turn = 0;
  for (const f of frames) {
    if (f.method === '_x.ai/sessions/changed' && f.params?.upserted?.[0]?.activity === 'working' && !started.has(f)) {
      started.add(f);
      echoAcpPrompt(s, (prompts[turn] ?? []).map((text, k) => ({ uuid: `queue-${turn}-${k}`, text })), { segmentIndex: CTX.segmentIndex, now });
      turn++;
    }
    applyAcpUpdate(s, f, { ...CTX, now });
  }
  return s;
}

/** The persisted prompts: each prompt's blocks, by promptIndex. */
function promptsOf(lines: any[]): string[][] {
  const out: string[][] = [];
  for (const l of lines) {
    const u = l.params?.update;
    if (u?.sessionUpdate !== 'user_message_chunk') continue;
    (out[u._meta.promptIndex] ??= []).push(u.content.text);
  }
  return out;
}

/** Items modulo user ids and times: a live prompt is drawn with its queue ids, a reloaded one with acp:<sid>:u<n>; a merged chunk carries its last piece's time. */
const modulo = (items: ChatItem[]) => items.map(({ ts: _ts, ...rest }) => (rest.kind === 'user' ? { ...rest, id: 'user' } : rest));

describe('the recorded session (fake-grok, TF 10.12 shapes)', () => {
  const updates = fixture('updates.jsonl');
  const replay = fixture('replay.jsonl');
  const frames = fixture('live.jsonl');
  const prompts = promptsOf(updates);

  it('updates.jsonl: user blocks, thinking, merged text, tool cards, notes and turn results, in order', () => {
    const items = itemsFromAcpLines(updates, CTX);
    expect(items.every((i) => i.segmentIndex === 2)).toBe(true);
    expect(ofKind(items, 'user').map((u) => [u.id, u.text])).toEqual([
      [`acp:${SID}:u0`, 'Plan the Tempo release'],
      [`acp:${SID}:u1`, 'Part 1 of 2: the codeword is KIWI.'],
      [`acp:${SID}:u1.1`, 'Part 2 of 2: reply with the codeword.'],
      [`acp:${SID}:u2`, 'Create probe.txt containing hi'],
      [`acp:${SID}:u3`, 'Print hi in the shell'],
      [`acp:${SID}:u4`, 'Create probe.txt again'],
      [`acp:${SID}:u5`, 'Fetch example.com'],
      [`acp:${SID}:u6`, 'Name this session'],
      [`acp:${SID}:u7`, 'Mark the first line of src/app.ts as edited'],
      [`acp:${SID}:u8`, 'Explain the berth screen'],
      [`acp:${SID}:u9`, 'Print hi in the shell and fetch example.com'],
      [`acp:${SID}:u10`, 'Create probe.txt one more time'],
    ]);
    expect(ofKind(items, 'thinking').map((t) => t.text)).toEqual(['Thinking about the request. ']);
    expect(ofKind(items, 'assistant_text').find((t) => t.text.startsWith('A longer answer'))?.text)
      .toBe('A longer answer to: Explain the berth screen. It arrives in eight chunks, one after another, as a stream would.');
    expect(items.some((i) => (i.kind === 'assistant_text' || i.kind === 'thinking') && i.streaming)).toBe(false);
    expect(ofKind(items, 'tool_use').map((t) => [t.id, t.name, t.status])).toEqual([
      ['acp:tool:call-00000001-0', 'Write', 'done'],
      ['acp:tool:call-00000002-0', 'Bash', 'done'],
      ['acp:tool:call-00000003-0', 'Write', 'denied'],
      ['acp:tool:call-00000004-0', 'WebFetch', 'error'],
      ['acp:tool:call-00000005-0', 'Edit', 'done'],
      ['acp:tool:call-00000006-0', 'Bash', 'done'],
      ['acp:tool:call-00000006-1', 'WebFetch', 'error'],
      ['acp:tool:call-00000007-0', 'Write', 'error'],
    ]);
    // A tool call splits the prompt's text: before it n = 0, after it n = 1.
    const writeTurn = items.slice(items.findIndex((i) => i.id === `acp:${SID}:u2`), items.findIndex((i) => i.id === `acp:${SID}:u3`));
    expect(writeTurn.map((i) => i.kind)).toEqual(['user', 'tool_use', 'assistant_text', 'turn_result']);
    expect(writeTurn[2]!.id).toMatch(new RegExp(`^acp:${SID}:t:.+:1$`));
    expect(ofKind(items, 'turn_result')).toHaveLength(10);   // the eleventh prompt was cut off: no turn_completed (TF 10.12)
  });

  it('a write is Write {file_path, content} with the old text as originalFile; a shell command is Bash with its output; an edit is Edit', () => {
    const tools = ofKind(itemsFromAcpLines(updates, CTX), 'tool_use');
    expect(tools[0]).toMatchObject({
      toolUseId: 'call-00000001-0', input: { file_path: '/Users/alex/Projects/harbor/probe.txt', content: 'hi' },
      result: { text: '', isError: false, structured: { type: 'create', filePath: '/Users/alex/Projects/harbor/probe.txt', originalFile: '' } },
    });
    expect(tools[1]).toMatchObject({
      input: { command: 'printf hi', description: 'Print hi' },
      result: { text: 'hi', isError: false, structured: { stdout: 'hi', stderr: '', interrupted: false, exitCode: 0 } },
    });
    expect(tools[4]).toMatchObject({
      name: 'Edit', input: { file_path: '/Users/alex/Projects/harbor/src/app.ts', old_string: 'export const app = 1;', new_string: 'export const app = 1; // edited' },
    });
  });

  it('rejected → denied with its turn note; cancelled → "Interrupted" and "Interrupted by user"; an interrupted write keeps grok\'s reason', () => {
    const items = itemsFromAcpLines(updates, CTX);
    const tools = ofKind(items, 'tool_use');
    expect(tools[2]).toMatchObject({ status: 'denied', result: { text: 'User rejected the execution for tool `write`', isError: true } });
    expect(tools[3]).toMatchObject({ status: 'error', result: { text: 'Interrupted', isError: true } });
    expect(tools[7]).toMatchObject({ status: 'error', result: { text: 'Failed to request permission from user: failed to request permission for tool `write`', isError: true } });
    expect(ofKind(items, 'system_note').map((n) => [n.level, n.text])).toEqual([
      ['info', 'Grok stopped this turn because a tool was denied.'],
      ['info', 'Interrupted by user'],
      ['info', 'Interrupted by user'],
    ]);
    expect(acpDeniedNote('Grok')).toBe('Grok stopped this turn because a tool was denied.');
  });

  it('turn_completed → turn_result: elapsed_ms, costUsdTicks at 1e-10 USD, never an error', () => {
    const results = ofKind(itemsFromAcpLines(updates, CTX), 'turn_result');
    expect(results.every((r) => r.costUsd === 638_960_000 / ACP_TICKS_PER_USD && r.isError === false)).toBe(true);
    expect(results[0]!.costUsd).toBe(0.063896);
    expect(results.every((r) => typeof r.durationMs === 'number')).toBe(true);
    expect(results[0]!.id).toBe(`acp:${SID}:r:${updates.find((l) => l.params.update.sessionUpdate === 'turn_completed').params.update.prompt_id}`);
  });

  it('live frames and the file give the same items, modulo user ids (and times); the session/load replay the same ones, its parallel calls in the order they ended', () => {
    const fromLive = live(frames, prompts).items;
    const r = state();
    for (const f of replay) applyAcpUpdate(r, f, { ...CTX, now: 1 });
    const fromDiskBeforeLastTurn = itemsFromAcpLines(updates.slice(0, updates.findIndex((l) => l.params.update._meta?.promptIndex === 10)), CTX);
    expect(modulo(fromLive)).toEqual(modulo(fromDiskBeforeLastTurn));
    // A replayed call comes where its last update was (TF 10.12): the parallel turn's shell call, asked first, ended after the fetch.
    const toolIds = (items: ChatItem[]) => ofKind(items, 'tool_use').map((t) => t.id);
    expect(toolIds(fromLive).slice(-2)).toEqual(['acp:tool:call-00000006-0', 'acp:tool:call-00000006-1']);
    expect(toolIds(r.items).slice(-2)).toEqual(['acp:tool:call-00000006-1', 'acp:tool:call-00000006-0']);
    // Otherwise the same items, in the same order, each tool card the same (named by x.ai/tool, kept beside toolNotRun on a replay).
    const inOrder = (items: ChatItem[]) => modulo(items).filter((i) => i.kind !== 'tool_use');
    const byId = (items: ChatItem[]) => modulo(items).filter((i) => i.kind === 'tool_use').sort((a, b) => a.id.localeCompare(b.id));
    expect(inOrder(r.items)).toEqual(inOrder(fromLive));
    expect(byId(r.items)).toEqual(byId(fromLive));
    expect(replay.filter((f) => f.params.update.status === 'failed').every((f) => f.params.update._meta['x.ai/tool'].name && f.params.update._meta.toolNotRun)).toBe(true);
    // Tool ids are the same live and reloaded (§5 "Item ids"); user items are drawn with the queue ids live.
    expect(ofKind(fromLive, 'user').map((u) => u.id)).toEqual(['queue-0-0', 'queue-1-0', 'queue-1-1', ...prompts.slice(2, 10).map((_, i) => `queue-${i + 2}-0`)]);
  });

  it('live text streams until the tool call or the turn end; a replayed or persisted chunk never streams', () => {
    const s = state();
    const turn = frames.slice(frames.findIndex((f) => f.params?.update?.sessionUpdate === 'agent_message_chunk' && f.params.update.content.text.startsWith('A longer')));
    const firstChunk = applyAcpUpdate(s, turn[0], { ...CTX, now: 1 });
    expect(firstChunk.changed).toEqual([expect.objectContaining({ kind: 'assistant_text', streaming: true })]);
    const second = applyAcpUpdate(s, turn[1], { ...CTX, now: 2 });
    expect(second.changed[0]).toMatchObject({ id: firstChunk.changed[0]!.id, streaming: true });
    expect((second.changed[0] as Extract<ChatItem, { kind: 'assistant_text' }>).text).toBe(`${turn[0].params.update.content.text}${turn[1].params.update.content.text}`);
    const done = applyAcpUpdate(s, turn.find((f) => f.params?.update?.sessionUpdate === 'response_completed'), { ...CTX, now: 3 });
    expect(done.changed).toEqual([expect.not.objectContaining({ streaming: true })]);
    expect(done.contextTokens).toBe(1500 + 13000 + 30);
    const replayed = state();
    for (const f of replay.slice(0, 3)) applyAcpUpdate(replayed, f, { ...CTX, now: 1 });
    expect(replayed.items.some((i) => 'streaming' in i)).toBe(false);
  });

  it('a write streams: the text before the call stops streaming at the call, and the call runs until its update says done', () => {
    const s = state();
    const changes: ChatItem[][] = [];
    for (const f of frames) changes.push(applyAcpUpdate(s, f, { ...CTX, now: 1 }).changed);
    const tool = ofKind(s.items, 'tool_use')[0]!;
    const seen = changes.flat().filter((i) => i.id === tool.id);
    expect(seen.map((i) => (i as typeof tool).status)).toEqual(['running', 'running', 'done']);
  });

  it('re-applying is idempotent: the file twice, every live frame twice, the replay twice', () => {
    const once = itemsFromAcpLines(updates, CTX);
    expect(itemsFromAcpLines([...updates, ...updates], CTX)).toEqual(once);
    const twice = live(frames.flatMap((f) => [f, f]), prompts).items;
    expect(twice).toEqual(live(frames, prompts).items);
    const r1 = state();
    const r2 = state();
    for (const f of replay) applyAcpUpdate(r1, f, CTX);
    for (const f of [...replay, ...replay]) applyAcpUpdate(r2, f, CTX);
    expect(r2.items).toEqual(r1.items);
  });

  it('a call\'s frames are let go once it ends (the item holds the capped result); a frame of it applied again returns the item as it is', () => {
    const s = live(frames, prompts);
    expect(s.acp!.calls.size).toBe(0);
    expect(s.acp!.ended.size).toBe(ofKind(s.items, 'tool_use').length);
    const write = frames.find((f) => f.params?.update?.sessionUpdate === 'tool_call');
    const item = ofKind(s.items, 'tool_use')[0]!;
    const again = applyAcpUpdate(s, write, { ...CTX, now: 9 });
    expect(again.changed).toEqual([item]);
    expect(s.acp!.calls.size).toBe(0);
  });

  it('a state rebuilt from items (SessionManager resets it on reload) keeps adding to the same items', () => {
    const items = itemsFromAcpLines(updates.slice(0, 20), CTX);
    const s: AcpTranscriptState = { items: [...items], index: new Map() };
    for (const l of updates.slice(20)) applyAcpUpdate(s, l, { ...CTX, persisted: true });
    expect(s.items.map((i) => i.id)).toEqual(itemsFromAcpLines(updates, CTX).map((i) => i.id));
    // An update for a call the rebuilt state knows only as an item keeps that item's card.
    const write = ofKind(items, 'tool_use')[0]!;
    const rebuilt: AcpTranscriptState = { items: [{ ...write, status: 'running' }], index: new Map() };
    const done = applyAcpUpdate(rebuilt, { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call_update', toolCallId: write.toolUseId, status: 'completed' } } }, CTX);
    expect(done.changed).toEqual([expect.objectContaining({ id: write.id, name: 'Write', input: write.input, status: 'done' })]);
  });

  it('a rebuilt call keeps its card through every update, not only the first, until a tool_call frame names it again', () => {
    const bash = ofKind(itemsFromAcpLines(updates, CTX), 'tool_use').find((t) => t.name === 'Bash')!;
    const s: AcpTranscriptState = { items: [{ ...bash, status: 'running' }], index: new Map() };
    const update = (fields: Record<string, unknown>) => ({ method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call_update', toolCallId: bash.toolUseId, ...fields } } });
    expect(applyAcpUpdate(s, update({ status: 'in_progress' }), CTX).changed).toEqual([expect.objectContaining({ name: 'Bash', input: bash.input, status: 'running' })]);
    const done = applyAcpUpdate(s, update({ status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'hi' } }], rawOutput: { type: 'Bash', output: 'hi', exit_code: 0 } }), CTX);
    expect(done.changed).toEqual([expect.objectContaining({ name: 'Bash', input: bash.input, status: 'done', result: expect.objectContaining({ text: 'hi' }) })]);
  });

  it('a rebuilt state never touches another provider\'s items: a Claude call left running and Claude text still streaming stay as loaded', () => {
    const claude: ChatItem[] = [
      { kind: 'user', id: 'msg_user_1', text: 'Plan the berth screen', ts: 1_792_000_000_000, segmentIndex: 0 },
      { kind: 'assistant_text', id: 'msg_claude_1:0', text: 'Looking', ts: 1_792_000_000_001, segmentIndex: 0, streaming: true },
      { kind: 'tool_use', id: 'msg_claude_1:1', toolUseId: 'toolu_00000001', name: 'Bash', input: { command: 'ls' }, status: 'running', ts: 1_792_000_000_002, segmentIndex: 0 },
    ];
    const s: AcpTranscriptState = { items: structuredClone(claude), index: new Map() };
    echoAcpPrompt(s, [{ uuid: 'queue-1-0', text: 'Continue on Grok' }], { segmentIndex: 1, now: 1_792_000_100_000 });
    applyAcpUpdate(s, { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'On it.' } }, _meta: { promptId: 'p1' } } }, { ...CTX, segmentIndex: 1, now: 1_792_000_100_001 });
    const ended = applyAcpUpdate(s, { method: '_x.ai/session_notification', params: { sessionId: SID, update: { sessionUpdate: 'turn_completed', prompt_id: 'p1', stop_reason: 'end_turn' } } }, { ...CTX, segmentIndex: 1, now: 1_792_000_100_002 });
    expect(s.items.slice(0, 3)).toEqual(claude);
    expect(ended.changed.map((i) => i.id)).toEqual([`acp:${SID}:t:p1:0`, `acp:${SID}:r:p1`]);
    expect([...s.acp!.tools.keys()]).toEqual([]);
  });

  it('both nestings: params.update (every frame TF 10.12 saw) and the flat params read the same', () => {
    const flat = updates.map((l) => {
      const { update, _meta, ...rest } = l.params;
      const { _meta: own, ...fields } = update;
      return { ...l, params: { ...rest, ...fields, _meta: { ...(_meta ?? {}), ...(own ?? {}) } } };
    });
    expect(itemsFromAcpLines(flat, CTX)).toEqual(itemsFromAcpLines(updates, CTX));
  });
});

describe('a merging todo_write (TF 10.12: merge defaults to true, todos matched by id)', () => {
  const todo = (n: number, input: Record<string, unknown>, status = 'completed', segmentIndex = CTX.segmentIndex) => [
    {
      method: 'session/update',
      params: {
        sessionId: SID, _meta: { promptId: 'p1', agentTimestampMs: 1_792_000_000_000 + n },
        update: { sessionUpdate: 'tool_call', toolCallId: `call-00000000-${n}`, title: 'todo_write', rawInput: input, _meta: { 'x.ai/tool': { version: 1, name: 'todo_write', kind: 'other', namespace: 'grok_build', label: 'Todos', read_only: false } } },
      },
      ctx: segmentIndex,
    },
    { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call_update', toolCallId: `call-00000000-${n}`, status }, _meta: { promptId: 'p1' } }, ctx: segmentIndex },
  ];
  const full = todo(1, { merge: false, todos: [{ id: '1', content: 'Plan the release', status: 'in_progress' }, { id: '2', content: 'Write the notes', status: 'pending' }] });
  const statusOnly = todo(2, { todos: [{ id: '1', status: 'completed' }] });                 // merge left out: true
  const added = todo(3, { merge: true, todos: [{ id: '2', status: 'in_progress' }, { id: '3', content: 'Tag v1', status: 'pending' }, { id: '9', status: 'completed' }] });
  const apply = (frames: { ctx: number }[][], s = state()) => {
    for (const f of frames.flat()) applyAcpUpdate(s, f, { ...CTX, segmentIndex: f.ctx, now: 1 });
    return s;
  };
  const WHOLE = [
    { id: '1', content: 'Plan the release', status: 'completed' },
    { id: '2', content: 'Write the notes', status: 'in_progress' },
    { id: '3', content: 'Tag v1', status: 'pending' },
  ];

  it('each TodoWrite item carries the whole list, so tasks, the history window\'s seed and the handoff read it unchanged', () => {
    const s = apply([full, statusOnly, added]);
    const todos = ofKind(s.items, 'tool_use').map((t) => t.input);
    expect(todos[1]).toEqual({ todos: [{ id: '1', content: 'Plan the release', status: 'completed' }, { id: '2', content: 'Write the notes', status: 'pending' }] });
    expect(todos[2]).toEqual({ todos: WHOLE });
    expect(tasksFromItems(s.items)).toEqual(WHOLE);
    // A page that leaves the TodoWrite calls before it: the earlier seed (its newest TodoWrite) still gives the whole list.
    const page = historyWindow(s.items, s.items.length, 1);
    expect(tasksFromItems([...page.earlier!.taskItems, ...page.items])).toEqual(WHOLE);
    // Reloaded and re-applied, the same.
    expect(itemsFromAcpLines([full, statusOnly, added].flat(), CTX)).toEqual(s.items);
    expect(apply([full, statusOnly, added], s).items).toEqual(s.items);
  });

  it('a failed update is not the list the next one merges into; a new segment (a new grok session) starts a list of its own', () => {
    const failed = todo(2, { todos: [{ id: '1', content: 'Plan the release', status: 'completed' }] }, 'failed');
    expect(tasksFromItems(apply([full, failed, todo(3, { todos: [{ id: '2', status: 'completed' }] })]).items)).toEqual([
      { id: '1', content: 'Plan the release', status: 'in_progress' },
      { id: '2', content: 'Write the notes', status: 'completed' },
    ]);
    const next = todo(4, { todos: [{ id: '1', status: 'completed' }, { id: '7', content: 'Ship', status: 'pending' }] }, 'completed', CTX.segmentIndex + 1);
    expect(tasksFromItems(apply([full, next]).items)).toEqual([{ id: '7', content: 'Ship', status: 'pending' }]);
  });
});

describe('timestamps', () => {
  const chunk = (meta: Record<string, unknown>, timestamp?: unknown, text = 'hi') => ({
    ...(timestamp !== undefined ? { timestamp } : {}), method: 'session/update',
    params: { sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, _meta: { promptId: 'p', ...meta } },
  });

  it('agentTimestampMs first; else the file\'s epoch seconds; ms and ISO read as such; else ctx.now; else the newest time seen', () => {
    const at = (line: unknown, now?: number) => {
      const s = state();
      applyAcpUpdate(s, line, { ...CTX, now });
      return s.items[0]?.ts;
    };
    expect(at(chunk({ agentTimestampMs: 1_792_000_000_123 }, 1_792_000_999))).toBe(1_792_000_000_123);
    expect(at(chunk({}, 1_792_000_001))).toBe(1_792_000_001_000);
    expect(at(chunk({}, 1_792_000_001_234))).toBe(1_792_000_001_234);
    expect(at(chunk({}, '2026-10-14T00:00:01.000Z'))).toBe(Date.parse('2026-10-14T00:00:01.000Z'));
    expect(at(chunk({}), 1_792_000_005_000)).toBe(1_792_000_005_000);
    const lines = [chunk({ eventId: 'a' }, 1_792_000_002), { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call', toolCallId: 'call-00000001-0', title: 'write' }, _meta: { promptId: 'p' } } }];
    expect(itemsFromAcpLines(lines, CTX).map((i) => i.ts)).toEqual([1_792_000_002_000, 1_792_000_002_000]);
  });
});

describe('what the reducer ignores', () => {
  it('unknown kinds and methods, another session\'s frames, malformed envelopes', () => {
    const s = state();
    const before = itemsFromAcpLines(fixture('updates.jsonl'), CTX);
    for (const l of fixture('updates.jsonl')) applyAcpUpdate(s, l, { ...CTX, persisted: true });
    const noise = [
      { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'plan', entries: [{ content: 'x' }] } } },
      { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'usage_update', used: 1 } } },
      { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'available_commands_update', availableCommands: [] } } },
      { method: '_x.ai/session_notification', params: { sessionId: SID, update: { sessionUpdate: 'tool_call_delta_chunk', tool_index: 0, arguments_delta: '{' } } },
      { method: '_x.ai/session_notification', params: { sessionId: SID, update: { sessionUpdate: 'pending_interaction', tool_call_id: 'call-00000001-0', kind: 'permission' } } },
      { method: '_x.ai/session_notification', params: { sessionId: SID, update: { sessionUpdate: 'retry_state', is_rate_limited: true } } },
      { method: '_x.ai/session_notification', params: { sessionId: SID, update: { sessionUpdate: 'some_future_kind', text: 'x' } } },
      { method: '_x.ai/sessions/changed', params: { upserted: [], removed: [] } },
      { method: 'session/request_permission', id: 0, params: { sessionId: SID, toolCall: { toolCallId: 'call-00000009-0' } } },
      { method: 'session/update', params: { sessionId: '00000000-0000-7000-8000-000000000002', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a subagent' } } } },
      { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 42 } } },
      { method: 'session/update', params: null }, { method: 'session/update' }, null, 'text', [], { params: {} },
    ];
    for (const n of noise) expect(applyAcpUpdate(s, n, { ...CTX, now: 1 }).changed).toEqual([]);
    expect(s.items).toEqual(before);
    expect([...ACP_UPDATE_METHODS].sort()).toEqual(['_x.ai/session/update', '_x.ai/session_notification', 'session/update']);
  });

  it('session_info_update gives the title; nothing else of it is an item', () => {
    const s = state();
    const applied = applyAcpUpdate(s, { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'session_info_update', title: '  Tempo release plan ' } } }, CTX);
    expect(applied).toEqual({ changed: [], removed: [], title: 'Tempo release plan' });
  });
});

describe('frames in the shapes the real CLI sends (TF 10.12)', () => {
  // Grok's own eventIds are `<sessionId>-<n>` and restart with every process (TF 10.12): two prompts of two processes can share one.
  const user = (text: string, eventId: string, ms: number, promptIndex?: number) => ({
    timestamp: Math.floor(ms / 1000), method: 'session/update',
    params: { sessionId: SID, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, ...(promptIndex !== undefined ? { _meta: { modelId: 'grok-4.5', promptIndex } } : {}) }, _meta: { eventId, agentTimestampMs: ms } },
  });

  it('a reused eventId in another process is another prompt; a missing promptIndex continues the numbering', () => {
    const items = itemsFromAcpLines([
      user('first', `${SID}-4`, 1_792_000_000_000, 0),
      { timestamp: 1_792_000_001, method: '_x.ai/session/update', params: { sessionId: SID, update: { sessionUpdate: 'background_tasks', tasks: [] } } },
      user('second', `${SID}-4`, 1_792_000_100_000, 1),
      { timestamp: 1_792_000_101, method: '_x.ai/session/update', params: { sessionId: SID, update: { sessionUpdate: 'turn_completed', prompt_id: 'p', stop_reason: 'end_turn' } } },
      user('third, block one', `${SID}-9`, 1_792_000_200_000),
      user('third, block two', `${SID}-10`, 1_792_000_200_000),
    ], CTX);
    expect(ofKind(items, 'user').map((i) => [i.id, i.text])).toEqual([
      [`acp:${SID}:u0`, 'first'], [`acp:${SID}:u1`, 'second'], [`acp:${SID}:u2`, 'third, block one'], [`acp:${SID}:u2.1`, 'third, block two'],
    ]);
  });

  it('a shell call: no status on its first update, in_progress without an envelope _meta, completed with output [] and exit 0', () => {
    const id = 'call-00000000-aaaa-4aaa-8aaa-aaaaaaaaaaaa-1';
    const tool = { 'x.ai/tool': { version: 1, name: 'run_terminal_command', kind: 'execute', namespace: 'grok_build', label: 'Run Command', read_only: false } };
    const frames = [
      { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call', toolCallId: id, title: 'run_terminal_command', rawInput: { command: 'printf hi > b.txt', description: 'Write hi' }, _meta: tool }, _meta: { promptId: 'p1', agentTimestampMs: 1_792_000_000_000, eventId: `${SID}-46` } } },
      { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call_update', toolCallId: id, kind: 'execute', title: 'Execute `printf hi > b.txt`', content: [{ type: 'content', content: { type: 'text', text: 'Write hi' } }], locations: [], rawInput: { variant: 'Bash', command: 'printf hi > b.txt', description: 'Write hi', is_background: false }, _meta: tool }, _meta: { promptId: 'p1', eventId: `${SID}-47` } } },
      { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress', content: [{ type: 'content', content: { type: 'text', text: '' } }], rawOutput: { type: 'Bash', output: [], output_for_prompt: '', exit_code: 0 } } } },
      { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '' } }], rawOutput: { type: 'Bash', output: [], output_for_prompt: 'exit: 0\n', exit_code: 0, command: 'printf hi > b.txt', truncated: false, signal: null, timed_out: false } }, _meta: { promptId: 'p1', eventId: `${SID}-51` } } },
    ];
    const s = state();
    const statuses = frames.map((f) => (applyAcpUpdate(s, f, { ...CTX, now: 5 }).changed[0] as Extract<ChatItem, { kind: 'tool_use' }>).status);
    expect(statuses).toEqual(['running', 'running', 'running', 'done']);
    expect(s.items[0]).toMatchObject({
      name: 'Bash', input: { command: 'printf hi > b.txt', description: 'Write hi' }, ts: 1_792_000_000_000,
      result: { text: 'exit: 0\n', isError: false, structured: { stdout: '', stderr: '', interrupted: false, exitCode: 0 } },
    });
  });

  it('a replayed call is one tool_call with its final status; failed + toolNotRun cancelled is "Interrupted", rejected is denied', () => {
    const replayed = (n: number, notRun: string) => ({
      method: 'session/update',
      params: {
        sessionId: SID,
        update: {
          sessionUpdate: 'tool_call', toolCallId: `call-0000000${n}-0`, title: 'Fetch: https://example.com', kind: 'fetch', status: 'failed',
          content: [{ type: 'content', content: { type: 'text', text: `User ${notRun} the execution for tool \`web_fetch\`` } }],
          rawInput: { variant: 'WebFetch', url: 'https://example.com' },
          _meta: { 'x.ai/tool': { version: 1, name: 'web_fetch', kind: 'web_fetch', namespace: 'grok_build', label: 'Web Fetch', read_only: true }, toolNotRun: notRun },
        },
        _meta: { promptId: 'p2', isReplay: true },
      },
    });
    const s = state();
    applyAcpUpdate(s, replayed(1, 'cancelled'), CTX);
    applyAcpUpdate(s, replayed(2, 'rejected'), CTX);
    expect(ofKind(s.items, 'tool_use').map((t) => [t.name, t.input, t.status, t.result?.text])).toEqual([
      ['WebFetch', { url: 'https://example.com' }, 'error', 'Interrupted'],
      ['WebFetch', { url: 'https://example.com' }, 'denied', 'User rejected the execution for tool `web_fetch`'],
    ]);
  });

  it('a running call left at the end of the file is "Interrupted"; a turn_completed interrupts what still runs and says why it stopped', () => {
    const call = { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call', toolCallId: 'call-00000001-0', title: 'write', rawInput: { file_path: '/Users/alex/a.txt', content: 'a' } }, _meta: { promptId: 'p3' } } };
    expect(itemsFromAcpLines([call], CTX)[0]).toMatchObject({ status: 'error', result: { text: 'Interrupted', isError: true } });
    const s = state();
    applyAcpUpdate(s, call, { ...CTX, now: 1 });
    const done = applyAcpUpdate(s, {
      method: '_x.ai/session_notification',
      params: {
        sessionId: SID, update: { sessionUpdate: 'turn_completed', prompt_id: 'p3', stop_reason: 'cancelled', usage: { inputTokens: 15449, outputTokens: 110, cachedReadTokens: 640, reasoningTokens: 46, totalTokens: 15559, costUsdTicks: 304_700_000 }, elapsed_ms: 3183 },
        _meta: { agentTimestampMs: 1_792_000_000_500, cancellationCategory: 'MidTurnAbort' },
      },
    }, { ...CTX, now: 2 });
    expect(done.turn).toEqual({
      promptId: 'p3', stopReason: 'cancelled', cancellationCategory: 'MidTurnAbort', durationMs: 3183, costUsd: 0.03047,
      usage: { inputTokens: 15449, outputTokens: 110, cachedReadTokens: 640, reasoningTokens: 46, totalTokens: 15559 },
    });
    expect(done.changed.map((i) => i.kind)).toEqual(['tool_use', 'system_note', 'turn_result']);
    expect(done.changed[0]).toMatchObject({ status: 'error', result: { text: 'Interrupted' } });
    expect(done.changed[1]).toMatchObject({ id: `acp:${SID}:r:p3:stopped`, text: 'Interrupted by user' });
    expect(done.changed[2]).toMatchObject({ id: `acp:${SID}:r:p3`, durationMs: 3183, costUsd: 0.03047, isError: false, ts: 1_792_000_000_500 });
  });

  it("an interrupted call's frames are let go (they may hold whole files); a late update still lands on its card", () => {
    const big = 'x'.repeat(300_000);
    const call = (n: number) => ({ method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call', toolCallId: `call-0000000${n}-0`, title: 'write', rawInput: { file_path: `/Users/alex/${n}.txt`, content: big } }, _meta: { promptId: `p${n}` } } });
    const completed = (n: number) => ({ method: '_x.ai/session_notification', params: { sessionId: SID, update: { sessionUpdate: 'turn_completed', prompt_id: `p${n}`, stop_reason: 'cancelled' } } });
    const s = state();
    applyAcpUpdate(s, call(1), { ...CTX, now: 1 });
    applyAcpUpdate(s, completed(1), { ...CTX, now: 2 });
    expect(s.acp!.calls.size).toBe(0);
    const write = ofKind(s.items, 'tool_use')[0]!;
    expect(write).toMatchObject({ name: 'Write', status: 'error', result: { text: 'Interrupted' } });
    // A late end of that call (never seen, TF 10.12) keeps its name and input, as a rebuilt state's call does.
    const late = applyAcpUpdate(s, { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-00000001-0', status: 'completed' } } }, CTX);
    expect(late.changed).toEqual([expect.objectContaining({ id: write.id, name: 'Write', input: write.input, status: 'done' })]);
    expect(s.acp!.calls.size).toBe(0);

    // A process gone mid-call and mid-prompt (EOF, SIGTERM: no turn_completed, TF 10.12): releaseAcpCursor drops its frames and chunk keys.
    applyAcpUpdate(s, { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Writing' } }, _meta: { promptId: 'p2', eventId: `${SID}-7` } } }, { ...CTX, now: 3 });
    applyAcpUpdate(s, call(2), { ...CTX, now: 4 });
    expect(s.acp!.calls.size).toBe(1);
    expect(s.acp!.prompts.size).toBe(1);
    const items = structuredClone(s.items);
    releaseAcpCursor(s);
    expect(s.items).toEqual(items);   // the items are SessionManager's to finish (finishOpenItems)
    expect([s.acp!.calls.size, s.acp!.prompts.size, s.acp!.running.size, s.acp!.open.size]).toEqual([0, 0, 0, 0]);
    expect(s.acp!.adopted.has('call-00000002-0')).toBe(true);
    // A Claude transcript state (no cursor) is left alone.
    const claude = state();
    releaseAcpCursor(claude);
    expect(claude).toEqual(state());
  });

  it('max_tokens, max_turn_requests and refusal end the turn with a warning naming the agent', () => {
    for (const [reason, text] of [['max_tokens', 'Grok stopped: the reply reached its length limit.'], ['max_turn_requests', 'Grok stopped: this turn reached its limit of model requests.'], ['refusal', 'Grok declined to continue.']]) {
      const s = state();
      applyAcpUpdate(s, { method: '_x.ai/session/update', params: { sessionId: SID, update: { sessionUpdate: 'turn_completed', prompt_id: 'p', stop_reason: reason } } }, { ...CTX, now: 1 });
      expect(s.items.map((i) => [i.kind, i.kind === 'system_note' ? `${i.level}:${i.text}` : ''])).toEqual([['system_note', `warn:${text}`], ['turn_result', '']]);
    }
    const s = state();
    applyAcpUpdate(s, { method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'turn_completed', stop_reason: 'cancelled' }, _meta: { cancellationCategory: 'PermissionRejected' } } }, { ...CTX, agentName: undefined, now: 1 });
    expect(s.items[0]).toMatchObject({ text: 'The agent stopped this turn because a tool was denied.' });
  });
});

describe('echoAcpPrompt', () => {
  it('draws one user item per part, with its queue id, at ctx.now; the continuation prompt is synthetic', () => {
    const s = state();
    const echoed = echoAcpPrompt(s, [{ uuid: 'q1', text: 'Plan the Tempo release' }, { uuid: 'q2', text: 'Continue from where you left off.' }], { segmentIndex: 1, now: 1_792_000_000_000 });
    expect(echoed).toEqual([
      { kind: 'user', id: 'q1', text: 'Plan the Tempo release', ts: 1_792_000_000_000, segmentIndex: 1 },
      { kind: 'user', id: 'q2', text: 'Continue from where you left off.', ts: 1_792_000_000_000, segmentIndex: 1, synthetic: true },
    ]);
    expect(s.items).toEqual(echoed);
    expect(echoAcpPrompt(s, [{ uuid: 'q1', text: 'Plan the Tempo release' }], { segmentIndex: 1, now: 5 })).toEqual([echoed[0]]);
    expect(s.items).toHaveLength(2);
  });
});

describe('acpContentText', () => {
  it('reads a text block, content blocks and strings; skips diffs and everything else', () => {
    expect(acpContentText({ type: 'text', text: 'a' })).toBe('a');
    expect(acpContentText([{ type: 'content', content: { type: 'text', text: 'a' } }, { type: 'diff', path: '/x' }, { type: 'content', content: { type: 'text', text: 'b' } }])).toBe('a\nb');
    expect(acpContentText('plain')).toBe('plain');
    expect(acpContentText([{ type: 'terminal', terminalId: 't' }, null, 3])).toBe('');
  });
});
