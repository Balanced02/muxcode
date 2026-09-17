// Adversarial cases for the transcript reducer (review pass): duplicates around streaming, abandoned / retried streams, record vs
// frame order, tool_result shapes and ordering, denial texts, malformed input, caller-mutated state, purity. Placeholder data only.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import {
  CONTINUE_PROMPT, MAX_TOOL_RESULT_CHARS, applyFrame, applyRecord, createTranscriptState, itemsFromRecords, type TranscriptState,
} from '@shared/transcript/reducer';
import {
  SID, assistant, assistantRecord, attachmentRecord, blockStart, blockStop, jsonDelta, messageDelta, messageStart, messageStop, result,
  text, textDelta, thinking, thinkingDelta, toolResultFrame, toolUse, u, userRecord,
} from './frames';

type ToolItem = Extract<ChatItem, { kind: 'tool_use' }>;
const T0 = Date.UTC(2026, 8, 16, 10, 0, 0);

function run(frames: unknown[], s: TranscriptState = createTranscriptState(), start = T0): TranscriptState {
  frames.forEach((f, i) => applyFrame(s, f, { segmentIndex: 0, now: start + i }));
  return s;
}
const ids = (s: TranscriptState) => s.items.map((i) => i.id);
const byId = (s: TranscriptState, id: string) => s.items.find((i) => i.id === id);
/** Every item id is unique and the index points at it. */
function expectConsistent(s: TranscriptState) {
  expect(new Set(ids(s)).size).toBe(s.items.length);
  s.items.forEach((item, i) => expect(s.index.get(item.id)).toBe(i));
}
const apiRetry = () => ({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 529, error: 'overloaded', uuid: u(), session_id: SID });

describe('streaming: no duplicates', () => {
  it('a replayed stream of a finished block does not turn it back into a streaming partial', () => {
    const frames = [messageStart('msg_r1'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'Hello'), assistant('msg_r1', text('Hello')),
      blockStop(0), messageStop(), result()];
    const s = run(frames);
    const before = structuredClone(s.items);
    run(frames.slice(0, 3), s, T0 + 100);                       // replay without the committed frame
    expect(s.items).toEqual(before);
    run(frames, s, T0 + 200);
    expect(s.items).toEqual(before);
    expectConsistent(s);
  });

  it('a retry that restarts the stream (new message_start, no message_stop) replaces the partial items in place', () => {
    const s = run([
      messageStart('msg_try1'),
      blockStart(0, { type: 'thinking', thinking: '' }), thinkingDelta(0, 'Plan the'),
      assistant('msg_try1', thinking('Plan the')), blockStop(0),                 // block 0 committed before the stream broke
      blockStart(1, { type: 'text', text: '' }), textDelta(1, 'I will upd'),      // block 1 partial
      apiRetry(),
      messageStart('msg_try2'),
      blockStart(0, { type: 'text', text: '' }), textDelta(0, 'I will update '), textDelta(0, 'the header.'),
    ]);
    expect(ids(s)).toEqual(['msg_try1:0', 'msg_try1:1', expect.stringMatching(/^retry:/)]);
    expect(byId(s, 'msg_try1:1')).toMatchObject({ kind: 'assistant_text', text: 'I will update the header.', streaming: true, messageId: 'msg_try2', ts: T0 + 6 });
    run([assistant('msg_try2', text('I will update the header.')), blockStop(0), messageDelta(), messageStop(), result()], s, T0 + 20);
    expect(ids(s)).toEqual(['msg_try1:0', 'msg_try1:1', expect.stringMatching(/^retry:/), expect.any(String)]);
    expect(byId(s, 'msg_try1:1')).toEqual({ kind: 'assistant_text', id: 'msg_try1:1', messageId: 'msg_try2', text: 'I will update the header.', ts: T0 + 6, segmentIndex: 0, parentToolUseId: null });
    expectConsistent(s);
  });

  it('a stream closed by the CLI (message_stop without commit) and retried with streaming reuses the partial item', () => {
    const s = run([
      messageStart('msg_a'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'Partial ans'), blockStop(0), messageStop(),
      apiRetry(),
      messageStart('msg_b'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'Full answer.'), assistant('msg_b', text('Full answer.')), blockStop(0), messageStop(),
    ]);
    expect(s.items.filter((i) => i.kind === 'assistant_text')).toEqual([
      { kind: 'assistant_text', id: 'msg_a:0', messageId: 'msg_b', text: 'Full answer.', ts: T0 + 2, segmentIndex: 0, parentToolUseId: null },
    ]);
  });

  it('a non-streaming fallback (committed frame of another message while a stream is open) replaces the partial item', () => {
    const s = run([
      messageStart('msg_s'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'Partial ans'),
      assistant('msg_ns', text('Partial answer, complete.')),
      assistant('msg_ns', toolUse('toolu_ns', 'Bash', { command: 'npm test' })),
    ]);
    expect(s.items).toEqual([
      { kind: 'assistant_text', id: 'msg_s:0', messageId: 'msg_ns', text: 'Partial answer, complete.', ts: T0 + 2, segmentIndex: 0, parentToolUseId: null },
      expect.objectContaining({ kind: 'tool_use', id: 'msg_ns:1', toolUseId: 'toolu_ns', status: 'running' }),
    ]);
  });

  it('a retried tool call takes over the stream-only tool item of the abandoned attempt, without its tool id', () => {
    const s = run([
      messageStart('msg_t1'), blockStart(0, { type: 'tool_use', id: 'toolu_old', name: 'Bash', input: {} }), jsonDelta(0, '{"command":"np'),
      messageStart('msg_t2'), blockStart(0, { type: 'tool_use', id: 'toolu_new', name: 'Bash', input: {} }), jsonDelta(0, '{"command":"npm test"}'),
      assistant('msg_t2', toolUse('toolu_new', 'Bash', { command: 'npm test' })), blockStop(0), messageStop(),
      toolResultFrame('toolu_old', 'stale', { isError: true }),                 // unknown now: held, never attached to the new call
      toolResultFrame('toolu_new', 'ok'),
    ]);
    expect(s.items).toEqual([{ kind: 'tool_use', id: 'msg_t1:0', toolUseId: 'toolu_new', name: 'Bash', input: { command: 'npm test' }, status: 'done',
      result: { text: 'ok', isError: false }, parentToolUseId: null, ts: T0 + 1, segmentIndex: 0 }]);
  });

  it('never adopts across a user frame or a result: an interrupted partial stays, the next message gets its own item', () => {
    const s = run([
      messageStart('msg_i1'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'Checking'), assistant('msg_i1', text('Checking')), blockStop(0),
      blockStart(1, { type: 'tool_use', id: 'toolu_i1', name: 'Read', input: {} }), assistant('msg_i1', toolUse('toolu_i1', 'Read', { file_path: 'a.ts' })),
      blockStart(2, { type: 'text', text: '' }), textDelta(2, 'never committed'), messageStop(),
      toolResultFrame('toolu_i1', 'file'),
      messageStart('msg_i2'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'Next step'),
      assistant('msg_i2', text('Next step')), messageStop(), result(),
      messageStart('msg_i3'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'New turn'), assistant('msg_i3', text('New turn')), messageStop(),
    ]);
    expect(s.items.filter((i) => i.kind === 'assistant_text').map((i) => [i.id, (i as { text: string }).text])).toEqual([
      ['msg_i1:0', 'Checking'], ['msg_i1:2', 'never committed'], ['msg_i2:0', 'Next step'], ['msg_i3:0', 'New turn'],
    ]);
    expect(s.items.some((i) => 'streaming' in i && i.streaming)).toBe(false);
    expectConsistent(s);
  });

  it('an aborted committed frame after message_stop commits the partial in place and is not adopted later', () => {
    const s = run([
      messageStart('msg_ab'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'Half a sen'), messageStop(),
      assistant('msg_ab', text('Half a sen'), { extra: { aborted: true } }),
      messageStart('msg_next'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'Other'), assistant('msg_next', text('Other')),
    ]);
    expect(s.items.map((i) => [i.id, (i as { text?: string }).text])).toEqual([['msg_ab:0', 'Half a sen'], ['msg_next:0', 'Other']]);
  });

  it('a tool block that was only streamed never ran: running -> error at the end of the turn', () => {
    const s = run([
      messageStart('msg_st'), blockStart(0, { type: 'tool_use', id: 'toolu_st', name: 'Bash', input: {} }), jsonDelta(0, '{"command":"ls"}'),
      result({ subtype: 'error_during_execution', is_error: true, errors: [] }),
    ]);
    expect(s.items[0]).toMatchObject({ kind: 'tool_use', status: 'error', input: { command: 'ls' } });
  });

  it('main-thread and subagent streams interleave without sharing items', () => {
    const P = 'toolu_task_1';
    const s = run([
      assistant('msg_main', toolUse(P, 'Task', { description: 'Explore', prompt: 'Find it' })),
      messageStart('msg_sub', P), blockStart(0, { type: 'text', text: '' }, P), textDelta(0, 'sub text', P),
      messageStart('msg_main2'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'main text'),
      assistant('msg_sub', text('sub text'), { parent: P }), blockStop(0, P), messageStop(P),
      assistant('msg_main2', text('main text')), blockStop(0), messageStop(),
    ]);
    expect(s.items.map((i) => [i.id, 'parentToolUseId' in i ? i.parentToolUseId : '-', 'streaming' in i ? i.streaming : undefined])).toEqual([
      ['msg_main:0', null, undefined], ['msg_sub:0', P, undefined], ['msg_main2:0', null, undefined],
    ]);
  });

  it('a JSONL record applied while its block is still streaming (before the committed frame) does not duplicate it', () => {
    const recUuid = u();
    const s = run([messageStart('msg_rs'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'Hello wor')]);
    applyRecord(s, assistantRecord('msg_rs', [text('Hello world')], { uuid: recUuid, timestamp: '2026-09-16T10:00:05.000Z' }), { segmentIndex: 0 });
    expect(s.items).toEqual([expect.objectContaining({ id: 'msg_rs:0', text: 'Hello world' })]);
    expect(s.items[0]).not.toHaveProperty('streaming');
    run([textDelta(0, 'ld'), assistant('msg_rs', text('Hello world'), { uuid: recUuid }), blockStop(0), messageStop(), result()], s, T0 + 10);
    expect(s.items.map((i) => i.kind)).toEqual(['assistant_text', 'turn_result']);
    expect(s.items[0]).toMatchObject({ id: 'msg_rs:0', text: 'Hello world', ts: T0 + 2 });
    expectConsistent(s);
  });

  it('a JSONL record applied before its committed frame (no partial messages) keeps one item', () => {
    const recUuid = u();
    const s = createTranscriptState();
    applyRecord(s, assistantRecord('msg_rf', [text('Done.')], { uuid: recUuid }), { segmentIndex: 0 });
    applyRecord(s, assistantRecord('msg_rf', [thinking('')], { uuid: u() }), { segmentIndex: 0 });
    run([assistant('msg_rf', text('Done.'), { uuid: recUuid })], s);
    expect(ids(s)).toEqual([recUuid]);
  });

  it('survives a caller that inserts items without updating the index (no duplicate ids)', () => {
    const s = run([messageStart('msg_x'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'a')]);
    s.items.unshift({ kind: 'account_switch', id: 'switch-1', fromAccountId: 'acc-claude', toAccountId: 'acc-claude-work', ts: T0, segmentIndex: 1 });
    run([textDelta(0, 'b'), assistant('msg_x', text('ab'))], s, T0 + 10);
    s.items.push({ kind: 'limit', id: 'limit-1', ts: T0, segmentIndex: 1, block: { accountId: 'acc-claude', kind: 'five_hour', scope: 'account', resetsAt: null, observedAt: T0 } });
    run([toolResultFrame('toolu_nowhere', 'x'), assistant('msg_y', text('later'))], s, T0 + 20);
    expect(ids(s)).toEqual(['switch-1', 'msg_x:0', 'limit-1', 'msg_y:0']);
    expect(byId(s, 'msg_x:0')).toMatchObject({ text: 'ab' });
    expectConsistent(s);
  });
});

describe('tool results', () => {
  const withTool = (content: unknown, o: Parameters<typeof toolResultFrame>[2] = {}) =>
    run([assistant('msg_tr', toolUse('toolu_tr', 'Bash', { command: 'x' })), toolResultFrame('toolu_tr', content, o)]).items[0] as ToolItem;

  it('accepts every content shape without throwing', () => {
    expect(withTool(undefined).result).toEqual({ text: '', isError: false });
    expect(withTool(null).result).toEqual({ text: '', isError: false });
    expect(withTool({ type: 'text', text: 'object, not array' }).result).toEqual({ text: '', isError: false });
    expect(withTool(42).result).toEqual({ text: '', isError: false });
    expect(withTool([{ type: 'tool_reference', tool_name: 'WebFetch' }, 'bare', 7, null, { type: 'document', source: {} }, { type: 'text', text: 'end' }]).result)
      .toEqual({ text: 'bare\n[document]\nend', isError: false });
    expect(withTool('boom', { isError: true })).toMatchObject({ status: 'error', result: { text: 'boom', isError: true } });
  });

  it('truncates at exactly MAX_TOOL_RESULT_CHARS, counting joined blocks', () => {
    expect(withTool('y'.repeat(MAX_TOOL_RESULT_CHARS)).result).toEqual({ text: 'y'.repeat(MAX_TOOL_RESULT_CHARS), isError: false });
    const half = 'z'.repeat(MAX_TOOL_RESULT_CHARS / 2);
    const r = withTool([{ type: 'text', text: half }, { type: 'text', text: half }]).result!;
    expect(r.truncated).toBe(true);
    expect(r.text).toHaveLength(MAX_TOOL_RESULT_CHARS);
  });

  it('several results in one user message attach to their own tools; structured is only kept for a single result', () => {
    const s = run([
      assistant('msg_p', toolUse('toolu_p1', 'Read', { file_path: 'a.ts' })), assistant('msg_p', toolUse('toolu_p2', 'Read', { file_path: 'b.ts' })),
      { type: 'user', message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'toolu_p2', content: 'B' }, { type: 'text', text: '<system-reminder>x</system-reminder>' },
        { type: 'tool_result', tool_use_id: 'toolu_p1', content: 'A', is_error: true },
      ] }, parent_tool_use_id: null, tool_use_result: { file: {} }, uuid: u() },
    ]);
    expect(s.items.map((i) => [(i as ToolItem).status, (i as ToolItem).result])).toEqual([
      ['error', { text: 'A', isError: true }], ['done', { text: 'B', isError: false }],
    ]);
    expect(s.items.some((i) => i.kind === 'user')).toBe(false);
  });

  it('results and denials for unknown tool ids are held; a later tool with that id picks up the latest result', () => {
    const s = run([
      toolResultFrame('toolu_h', 'first'), toolResultFrame('toolu_h', 'second', { isError: true }),
      { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 'toolu_h', message: 'Denied by rule', uuid: u() },
      toolResultFrame('toolu_never', 'orphan'),
    ]);
    expect(s.items).toEqual([]);
    run([assistant('msg_h', toolUse('toolu_h', 'Bash', { command: 'rm -rf build' }))], s, T0 + 10);
    expect(s.items).toEqual([expect.objectContaining({ status: 'denied', result: { text: 'second', isError: true } })]);
  });

  it('recognises every CLI denial text in JSONL tool results', () => {
    const texts = [
      "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\nuse pnpm",
      'Permission to use Bash has been denied because Claude Code is running in don\'t ask mode.',
      'Permission for this tool use was denied. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). Try a different approach or report the limitation to complete your task.',
      "Claude requested permissions to write to /Users/alex/Projects/harbor/out.txt, but you haven't granted it yet.",
    ];
    for (const t of texts) {
      const items = itemsFromRecords([
        assistantRecord('msg_d', [toolUse('toolu_d', 'Write', {})]),
        userRecord([{ type: 'tool_result', tool_use_id: 'toolu_d', is_error: true, content: t }]),
      ], { segmentIndex: 0 });
      expect(items[0]).toMatchObject({ status: 'denied' });
    }
    const notDenied = itemsFromRecords([
      assistantRecord('msg_e', [toolUse('toolu_e', 'Bash', {})]),
      userRecord([{ type: 'tool_result', tool_use_id: 'toolu_e', is_error: true, content: 'Exit code 1\nPermission to use this port has been denied' }]),
    ], { segmentIndex: 0 });
    expect(notDenied[0]).toMatchObject({ status: 'error' });
  });
});

describe('records: what is and is not a user item', () => {
  it('skips meta, wrappers and tool-result-only records; keeps human text and local command output; flags only the continuation prompt', () => {
    const items = itemsFromRecords([
      userRecord('<command-message>review is running…</command-message>\n<command-name>/review</command-name>'),
      userRecord('<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>'),
      userRecord('<command-name></command-name>'),
      userRecord('<local-command-stderr>oops</local-command-stderr>'),
      userRecord('[Request interrupted by user for tool use]\n'),
      userRecord('Please continue', { extra: { isMeta: true } }),
      userRecord([{ type: 'tool_result', tool_use_id: 'toolu_zz', content: 'x' }]),
      userRecord([{ type: 'text', text: '<system-reminder>only a reminder</system-reminder>' }]),
      userRecord('<div> overlaps the header'),
      userRecord(`  ${CONTINUE_PROMPT}\n`),
    ], { segmentIndex: 0 });
    expect(items.map((i) => [i.kind, 'text' in i ? i.text : '', i.kind === 'user' ? i.synthetic === true : '-'])).toEqual([
      ['system_note', '/review', '-'], ['system_note', '/clear', '-'], ['system_note', 'oops', '-'], ['system_note', 'Interrupted by user', '-'],
      ['user', '<div> overlaps the header', false], ['user', `  ${CONTINUE_PROMPT}\n`, true],
    ]);
  });

  it('API error records become error notes, never user or assistant items; subagent API errors are skipped', () => {
    const err = (extra: Record<string, unknown>) => assistantRecord('00000000-0000-4000-8000-00000000d001',
      [text('API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}')], { extra: { isApiErrorMessage: true, error: 'overloaded', ...extra } });
    const items = itemsFromRecords([err({}), err({ uuid: u(), isSidechain: true, parentToolUseId: 'toolu_task' }),
      { ...assistantRecord('m', []), message: { model: '<synthetic>', content: [] }, error: 'unknown', uuid: u() }], { segmentIndex: 0 });
    expect(items.map((i) => [i.kind, 'level' in i ? i.level : '', 'text' in i ? i.text : ''])).toEqual([
      ['system_note', 'error', 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}'],
      ['system_note', 'error', 'API error: unknown'],
    ]);
  });

  it('queued prompts: only human prompt-mode attachments, text + images', () => {
    const items = itemsFromRecords([
      attachmentRecord({ type: 'queued_command', prompt: [{ type: 'text', text: 'also this' }, { type: 'image', source: {} }], commandMode: 'prompt' }),
      attachmentRecord({ type: 'queued_command', prompt: 'ls', commandMode: 'bash' }),
      attachmentRecord({ type: 'queued_command', prompt: 'meta', commandMode: 'prompt', isMeta: true }),
      attachmentRecord({ type: 'queued_command', prompt: 'peer', commandMode: 'prompt', origin: { kind: 'peer', from: 'x' } }),
      attachmentRecord({ type: 'queued_command', prompt: 'no mode' }),
      attachmentRecord({ type: 'queued_command', prompt: 'side', commandMode: 'prompt' }, { extra: { isSidechain: true } }),
    ], { segmentIndex: 0 });
    expect(items).toEqual([expect.objectContaining({ kind: 'user', text: 'also this', imageCount: 1 })]);
  });

  it('never throws on malformed message shapes', () => {
    const junk: unknown[] = [
      userRecord(null), userRecord(5), userRecord({ nested: true }), userRecord([null, 1, 'x', { type: 'tool_result', tool_use_id: 9 }]),
      { ...assistantRecord('m', []), message: null }, { ...assistantRecord('m', []), message: { content: 7 } },
      { ...assistantRecord('m', []), message: { id: { not: 'a string' }, content: [{ type: 'tool_use', id: 5, name: 3, input: null }] } },
      { type: 'system', uuid: u(), subtype: 'compact_boundary', compactMetadata: { preTokens: 'many' } },
      { type: 'attachment', uuid: u(), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: null } },
      { type: 'user', uuid: u(), isSidechain: true, parentToolUseId: 42, message: { content: 'x' } },
      Object.create(null), { type: 'assistant', uuid: u(), message: { content: [{ type: 'text', text: 'ok' }] }, timestamp: { not: 'a date' } },
    ];
    let items: ChatItem[] = [];
    expect(() => { items = itemsFromRecords(junk, { segmentIndex: 0 }); }).not.toThrow();
    expect(items.map((i) => i.kind)).toEqual(['compact_boundary', 'assistant_text']);
    expect(items[0]).not.toHaveProperty('preTokens');
  });
});

describe('purity', () => {
  it('transcript modules import nothing from node, electron or the main process', () => {
    const dir = path.resolve(__dirname, '../../../../../../packages/shared/src/transcript');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      const imports = [...src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
      expect(imports.filter((spec) => !spec.startsWith('../') && !spec.startsWith('./')), file).toEqual([]);
      expect(src, file).not.toMatch(/\b(Date\.now|Math\.random|process\.|require\()/);
    }
  });

  it('applyFrame output does not depend on the wall clock or on earlier states', () => {
    const frames = [messageStart('msg_det'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'x'), assistant('msg_det', text('x'), { uuid: 'fixed-uuid' }), result({ uuid: 'fixed-result' })];
    expect(run(frames).items).toEqual(run(frames).items);
  });
});
