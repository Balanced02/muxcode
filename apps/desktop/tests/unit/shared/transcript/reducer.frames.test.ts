import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import {
  CONTINUE_PROMPT, MAX_TOOL_RESULT_CHARS, applyFrame, createTranscriptState, type TranscriptState,
} from '@shared/transcript/reducer';
import {
  SID, assistant, blockStart, blockStop, jsonDelta, messageDelta, messageStart, messageStop, result, text, textDelta, thinking,
  thinkingDelta, toolResultFrame, toolUse, u,
} from './frames';

const T0 = Date.UTC(2026, 8, 16, 10, 0, 0);

/** Applies frames one per millisecond; returns every call's changed items. */
function run(frames: unknown[], s: TranscriptState = createTranscriptState(), segmentIndex = 0, start = T0): { s: TranscriptState; changes: ChatItem[][] } {
  const changes = frames.map((f, i) => applyFrame(s, f, { segmentIndex, now: start + i }));
  return { s, changes };
}

const ids = (s: TranscriptState) => s.items.map((i) => i.id);
const byId = (s: TranscriptState, id: string) => s.items.find((i) => i.id === id);

describe('applyFrame: streaming then commit', () => {
  it('upserts one streaming item and replaces it with the committed block in place (commit before content_block_stop)', () => {
    const s = createTranscriptState();
    applyFrame(s, messageStart('msg_01'), { segmentIndex: 0, now: T0 });
    applyFrame(s, blockStart(0, { type: 'text', text: '' }), { segmentIndex: 0, now: T0 + 1 });
    expect(s.items).toEqual([]);                                     // empty text renders nothing yet
    const c1 = applyFrame(s, textDelta(0, 'Hello '), { segmentIndex: 0, now: T0 + 2 });
    expect(c1).toEqual([{ kind: 'assistant_text', id: 'msg_01:0', messageId: 'msg_01', text: 'Hello ', streaming: true, ts: T0 + 2, segmentIndex: 0, parentToolUseId: null }]);
    applyFrame(s, textDelta(0, 'world'), { segmentIndex: 0, now: T0 + 3 });
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({ text: 'Hello world', streaming: true, ts: T0 + 2 });

    const c2 = applyFrame(s, assistant('msg_01', text('Hello world')), { segmentIndex: 0, now: T0 + 4 });
    expect(c2).toEqual([{ kind: 'assistant_text', id: 'msg_01:0', messageId: 'msg_01', text: 'Hello world', ts: T0 + 2, segmentIndex: 0, parentToolUseId: null }]);
    expect(s.items).toEqual(c2);
    expect('streaming' in s.items[0]!).toBe(false);

    // late stream events for a committed block change nothing
    expect(applyFrame(s, textDelta(0, ' again'), { segmentIndex: 0, now: T0 + 5 })).toEqual([]);
    expect(applyFrame(s, blockStop(0), { segmentIndex: 0, now: T0 + 6 })).toEqual([]);
    expect(applyFrame(s, messageDelta(), { segmentIndex: 0, now: T0 + 7 })).toEqual([]);
    expect(applyFrame(s, messageStop(), { segmentIndex: 0, now: T0 + 8 })).toEqual([]);
    expect(s.items).toEqual(c2);
    expect(s.index.get('msg_01:0')).toBe(0);
  });

  it('also handles content_block_stop before the committed frame', () => {
    const { s } = run([
      messageStart('msg_02'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'Done.'), blockStop(0), messageDelta(), messageStop(),
      assistant('msg_02', text('Done.')),
    ]);
    expect(s.items).toEqual([{ kind: 'assistant_text', id: 'msg_02:0', messageId: 'msg_02', text: 'Done.', ts: T0 + 2, segmentIndex: 0, parentToolUseId: null }]);
  });

  it('streams thinking + text + tool_use blocks of one message and commits each onto its own stream item', () => {
    const input = { command: 'npm test -- CarerHome', description: 'Run tests' };
    const json = JSON.stringify(input);
    const { s } = run([
      messageStart('msg_03'),
      blockStart(0, { type: 'thinking', thinking: '', signature: '' }), thinkingDelta(0, 'Plan: '), thinkingDelta(0, 'run tests'),
      assistant('msg_03', thinking('Plan: run tests')), blockStop(0),
      blockStart(1, { type: 'text', text: '' }), textDelta(1, 'Running the tests.'),
      assistant('msg_03', text('Running the tests.')), blockStop(1),
      blockStart(2, { type: 'tool_use', id: 'toolu_bash_1', name: 'Bash', input: {} }),
    ]);
    expect(ids(s)).toEqual(['msg_03:0', 'msg_03:1', 'msg_03:2']);
    expect(byId(s, 'msg_03:2')).toMatchObject({ kind: 'tool_use', toolUseId: 'toolu_bash_1', name: 'Bash', input: {}, status: 'running', parentToolUseId: null });

    run([jsonDelta(2, json.slice(0, 10))], s);
    expect(byId(s, 'msg_03:2')).toMatchObject({ input: {} });      // incomplete JSON keeps the last good input
    run([jsonDelta(2, json.slice(10))], s);
    expect(byId(s, 'msg_03:2')).toMatchObject({ input });
    run([assistant('msg_03', toolUse('toolu_bash_1', 'Bash', input)), blockStop(2), messageDelta('tool_use'), messageStop()], s);
    expect(ids(s)).toEqual(['msg_03:0', 'msg_03:1', 'msg_03:2']);
    expect(s.items.map((i) => ('streaming' in i ? i.streaming : undefined))).toEqual([undefined, undefined, undefined]);
    expect(byId(s, 'msg_03:0')).toMatchObject({ kind: 'thinking', text: 'Plan: run tests' });
  });

  it('keeps streamed thinking text when the committed block carries only a signature', () => {
    const { s } = run([messageStart('msg_04'), blockStart(0, { type: 'thinking', thinking: '' }), thinkingDelta(0, 'hmm'), assistant('msg_04', thinking(''))]);
    expect(s.items).toEqual([{ kind: 'thinking', id: 'msg_04:0', text: 'hmm', ts: T0 + 2, segmentIndex: 0, parentToolUseId: null }]);
  });

  it('matches a committed block to its stream block by text when an earlier streamed block never commits', () => {
    const { s } = run([
      messageStart('msg_05'),
      blockStart(0, { type: 'text', text: '' }), textDelta(0, 'first'), blockStop(0),
      blockStart(1, { type: 'text', text: '' }), textDelta(1, 'second'), assistant('msg_05', text('second')), blockStop(1),
    ]);
    expect(byId(s, 'msg_05:1')).toMatchObject({ text: 'second' });
    expect(byId(s, 'msg_05:1')).not.toHaveProperty('streaming');
    expect(byId(s, 'msg_05:0')).toMatchObject({ text: 'first', streaming: true });
    run([messageStop()], s);
    expect(byId(s, 'msg_05:0')).not.toHaveProperty('streaming');
    expect(s.items).toHaveLength(2);
  });

  it('drops the streaming flag when a turn ends without a committed frame (interrupt)', () => {
    const { s } = run([messageStart('msg_06'), blockStart(0, { type: 'text', text: '' }), textDelta(0, 'partial'),
      result({ subtype: 'error_during_execution', is_error: true, errors: [], result: undefined })]);
    expect(s.items[0]).toEqual({ kind: 'assistant_text', id: 'msg_06:0', messageId: 'msg_06', text: 'partial', ts: T0 + 2, segmentIndex: 0, parentToolUseId: null });
    expect(s.items[1]).toMatchObject({ kind: 'turn_result', isError: true });
  });
});

describe('applyFrame: committed frames without partial messages', () => {
  it('numbers blocks of one message by arrival (TF 5.3 one frame per block)', () => {
    const { s } = run([
      assistant('msg_10', text('Let me look.')),
      assistant('msg_10', toolUse('toolu_read_1', 'Read', { file_path: '/Users/alex/Projects/harbor/src/app.tsx' })),
      assistant('msg_10', toolUse('toolu_grep_1', 'Grep', { pattern: 'styles.header' })),
    ]);
    expect(ids(s)).toEqual(['msg_10:0', 'msg_10:1', 'msg_10:2']);
    expect(s.items.map((i) => i.kind)).toEqual(['assistant_text', 'tool_use', 'tool_use']);
  });
});

describe('applyFrame: tool loop', () => {
  it('attaches tool results by tool_use_id and sets done / error, keeping structured results', () => {
    const structured = { stdout: 'ok', stderr: '', interrupted: false };
    const { s, changes } = run([
      assistant('msg_20', toolUse('toolu_a', 'Bash', { command: 'npm test' })),
      assistant('msg_20', toolUse('toolu_b', 'Read', { file_path: '/Users/alex/Projects/harbor/missing.ts' })),
      toolResultFrame('toolu_a', 'ok', { structured }),
      toolResultFrame('toolu_b', '<tool_use_error>File does not exist.</tool_use_error>', { isError: true, structured: 'Error: File does not exist.' }),
      assistant('msg_21', text('Tests pass.')),
      result(),
    ]);
    expect(changes[2]).toEqual([{ kind: 'tool_use', id: 'msg_20:0', toolUseId: 'toolu_a', name: 'Bash', input: { command: 'npm test' }, status: 'done',
      result: { text: 'ok', isError: false, structured }, parentToolUseId: null, ts: T0, segmentIndex: 0 }]);
    expect(byId(s, 'msg_20:1')).toMatchObject({ status: 'error', result: { text: '<tool_use_error>File does not exist.</tool_use_error>', isError: true, structured: 'Error: File does not exist.' } });
    expect(s.items.map((i) => i.kind)).toEqual(['tool_use', 'tool_use', 'assistant_text', 'turn_result']);
    expect(s.items[3]).toEqual({ kind: 'turn_result', id: expect.any(String), durationMs: 1200, costUsd: 0.0123, isError: false, ts: T0 + 5, segmentIndex: 0 });
    expect(s.items.filter((i) => i.kind === 'user')).toEqual([]);   // tool_result-only user frames are not human text
  });

  it('renders array content (text + image blocks) and truncates text over 200 KB', () => {
    const big = 'x'.repeat(MAX_TOOL_RESULT_CHARS + 10);
    const { s } = run([
      assistant('msg_22', toolUse('toolu_shot', 'mcp__browser__screenshot', {})),
      assistant('msg_22', toolUse('toolu_big', 'Bash', { command: 'cat big.log' })),
      toolResultFrame('toolu_shot', [{ type: 'text', text: 'Captured' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }]),
      toolResultFrame('toolu_big', [{ type: 'text', text: big }]),
    ]);
    expect(byId(s, 'msg_22:0')).toMatchObject({ status: 'done', result: { text: 'Captured\n[image]', isError: false } });
    const r = (byId(s, 'msg_22:1') as Extract<ChatItem, { kind: 'tool_use' }>).result!;
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBe(MAX_TOOL_RESULT_CHARS);
  });

  it('never splits a surrogate pair when truncating', () => {
    const text = `${'a'.repeat(MAX_TOOL_RESULT_CHARS - 1)}😀tail`;
    const { s } = run([assistant('msg_23', toolUse('toolu_e', 'Bash', {})), toolResultFrame('toolu_e', text)]);
    const r = (s.items[0] as Extract<ChatItem, { kind: 'tool_use' }>).result!;
    expect(r.text.length).toBe(MAX_TOOL_RESULT_CHARS - 1);
    expect(r.truncated).toBe(true);
  });

  it('holds a result that arrives before its tool_use and applies it when the tool appears', () => {
    const { s } = run([toolResultFrame('toolu_late', 'fine'), assistant('msg_24', toolUse('toolu_late', 'Glob', { pattern: '*.ts' }))]);
    expect(s.items).toEqual([expect.objectContaining({ id: 'msg_24:0', status: 'done', result: { text: 'fine', isError: false } })]);
  });
});

describe('applyFrame: permission denied', () => {
  it('system/permission_denied marks the tool denied and the following error tool_result keeps it denied', () => {
    const deny = 'Permission to use Write has been denied because Claude Code is running in a non-interactive mode.';
    const { s, changes } = run([
      assistant('msg_30', text("I'll create fake-output.txt.")),
      assistant('msg_30', toolUse('toolu_w', 'Write', { file_path: '/Users/alex/Projects/harbor/fake-output.txt', content: 'x' })),
      { type: 'system', subtype: 'permission_denied', tool_name: 'Write', tool_use_id: 'toolu_w', message: deny, session_id: SID, uuid: u() },
      toolResultFrame('toolu_w', deny, { isError: true, structured: `Error: ${deny}` }),
      assistant('msg_31', text("Understood, I won't write the file.")),
      result({ permission_denials: [{ tool_name: 'Write', tool_use_id: 'toolu_w', tool_input: {} }] }),
    ]);
    expect(changes[2]).toEqual([expect.objectContaining({ id: 'msg_30:1', status: 'denied', result: { text: deny, isError: true } })]);
    expect(byId(s, 'msg_30:1')).toMatchObject({ status: 'denied', result: { text: deny, isError: true, structured: `Error: ${deny}` } });
  });

  it('a denial before the tool item exists is applied when it appears; the user-rejection text alone also means denied', () => {
    const { s } = run([
      { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: 'toolu_early', message: 'Denied by rule', uuid: u() },
      assistant('msg_32', toolUse('toolu_early', 'Bash', { command: 'rm -rf build' })),
      assistant('msg_32', toolUse('toolu_rej', 'Edit', { file_path: 'a.ts' })),
      toolResultFrame('toolu_rej', "The user doesn't want to proceed with this tool use. The tool use was rejected.", { isError: true }),
    ]);
    expect(byId(s, 'msg_32:0')).toMatchObject({ status: 'denied', result: { text: 'Denied by rule', isError: true } });
    expect(byId(s, 'msg_32:1')).toMatchObject({ status: 'denied' });
  });
});

describe('applyFrame: subagents', () => {
  it('tags subagent content with parentToolUseId and nests its tool results; subagent prompts are not user items', () => {
    const { s } = run([
      assistant('msg_40', toolUse('toolu_task', 'Task', { description: 'Find usages', prompt: 'Find usages of ShiftCard', subagent_type: 'Explore' })),
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Find usages of ShiftCard' }] }, parent_tool_use_id: 'toolu_task', session_id: SID, uuid: u() },
      messageStart('msg_sub_1', 'toolu_task'), blockStart(0, { type: 'text', text: '' }, 'toolu_task'), textDelta(0, 'Searching', 'toolu_task'),
      assistant('msg_sub_1', text('Searching'), { parent: 'toolu_task' }), blockStop(0, 'toolu_task'),
      assistant('msg_sub_1', toolUse('toolu_sub_grep', 'Grep', { pattern: 'ShiftCard' }), { parent: 'toolu_task' }),
      messageStop('toolu_task'),
      toolResultFrame('toolu_sub_grep', 'src/components/ShiftCard.tsx', { parent: 'toolu_task' }),
      assistant('msg_sub_2', thinking('done'), { parent: 'toolu_task', extra: { error: 'rate_limit' } }),   // subagent errors surface via the Task result
      toolResultFrame('toolu_task', [{ type: 'text', text: 'Found 1 usage.' }], { structured: { status: 'completed' } }),
    ]);
    expect(s.items.map((i) => [i.kind, 'parentToolUseId' in i ? i.parentToolUseId : '-'])).toEqual([
      ['tool_use', null], ['assistant_text', 'toolu_task'], ['tool_use', 'toolu_task'],
    ]);
    expect(byId(s, 'msg_sub_1:1')).toMatchObject({ status: 'done', result: { text: 'src/components/ShiftCard.tsx' } });
    expect(byId(s, 'msg_40:0')).toMatchObject({ status: 'done', result: { text: 'Found 1 usage.', structured: { status: 'completed' } } });
  });

  it('2.1.292 sub-agent frames (agent_id, subagent_type, task_description) still nest by parent_tool_use_id, a nested agent\'s under the inner call (TF 5.8)', () => {
    const tag = (agentId: string, description: string) => ({ agent_id: agentId, subagent_type: 'general-purpose', task_description: description });
    const { s } = run([
      assistant('msg_50', toolUse('toolu_agent_a', 'Agent', { description: 'Agent A', prompt: 'p', run_in_background: true, effort: 'high' })),
      assistant('msg_sub_a', toolUse('toolu_agent_b', 'Agent', { description: 'Agent B', prompt: 'p', run_in_background: true }), { parent: 'toolu_agent_a', extra: tag('a00000000000000a1', 'Agent A') }),
      assistant('msg_sub_b', toolUse('toolu_b_bash', 'Bash', { command: 'echo nested-B' }), { parent: 'toolu_agent_b', extra: tag('a00000000000000b2', 'Agent B') }),
      { ...toolResultFrame('toolu_b_bash', 'nested-B', { parent: 'toolu_agent_b' }), ...tag('a00000000000000b2', 'Agent B') },
    ]);
    expect(s.items.map((i) => [i.id, 'parentToolUseId' in i ? i.parentToolUseId : '-'])).toEqual([
      ['msg_50:0', null], ['msg_sub_a:0', 'toolu_agent_a'], ['msg_sub_b:0', 'toolu_agent_b'],
    ]);
    expect(byId(s, 'msg_sub_b:0')).toMatchObject({ status: 'done', result: { text: 'nested-B' } });
  });
});

describe('applyFrame: limits, errors, compaction, retries', () => {
  it('limit hit: rate_limit_event ignored, error assistant frame -> error note, result -> error turn_result (TF 4.2)', () => {
    const limitText = "You've hit your session limit · resets 2:10pm (UTC)";
    const msgId = '00000000-0000-4000-8000-00000000b001';
    const { s, changes } = run([
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1789566000, rateLimitType: 'five_hour' }, uuid: u(), session_id: SID },
      { type: 'assistant', message: { id: msgId, model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: limitText }],
        usage: { input_tokens: 0, output_tokens: 0 } }, error: 'rate_limit', request_id: 'req_placeholder', parent_tool_use_id: null, session_id: SID, uuid: u() },
      result({ is_error: true, api_error_status: 429, result: limitText, stop_reason: 'stop_sequence', terminal_reason: 'api_error' }),
    ]);
    expect(changes[0]).toEqual([]);
    expect(s.items).toEqual([
      { kind: 'system_note', id: `${msgId}:0`, level: 'error', text: limitText, ts: T0 + 1, segmentIndex: 0 },
      expect.objectContaining({ kind: 'turn_result', isError: true, ts: T0 + 2 }),
    ]);
  });

  it('an error frame without text still gives a readable note', () => {
    const { s } = run([{ type: 'assistant', message: { id: 'msg_err', content: [] }, error: 'authentication_failed', parent_tool_use_id: null, uuid: u() }]);
    expect(s.items).toEqual([expect.objectContaining({ kind: 'system_note', level: 'error', text: 'API error: authentication_failed' })]);
  });

  it('error results with errors[] add an error note before the turn result (TF 3.3 not found)', () => {
    const { s } = run([result({ subtype: 'error_during_execution', is_error: true, num_turns: 0, errors: ['No conversation found with session ID: abc'] })]);
    expect(s.items.map((i) => [i.kind, i.kind === 'system_note' ? i.text : ''])).toEqual([
      ['system_note', 'No conversation found with session ID: abc'], ['turn_result', ''],
    ]);
  });

  it('system/compact_boundary -> divider with preTokens', () => {
    const id = u();
    const { s } = run([{ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 182_004, post_tokens: 9_000 }, uuid: id, session_id: SID }]);
    expect(s.items).toEqual([{ kind: 'compact_boundary', id, preTokens: 182_004, ts: T0, segmentIndex: 0 }]);
  });

  it('system/api_retry -> one warn note per turn, updated by later attempts', () => {
    const retry = (attempt: number) => ({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, retry_delay_ms: 500, error_status: 529, error: 'overloaded', uuid: u(), session_id: SID });
    const { s } = run([retry(1), retry(2), assistant('msg_50', text('ok')), result(), retry(1)]);
    const notes = s.items.filter((i) => i.kind === 'system_note');
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatchObject({ level: 'warn', text: 'Retrying after API error 529 · attempt 2 of 10', ts: T0 });
    expect(notes[1]).toMatchObject({ level: 'warn', text: 'Retrying after API error 529 · attempt 1 of 10', ts: T0 + 4 });
    expect(s.items.map((i) => i.kind)).toEqual(['system_note', 'assistant_text', 'turn_result', 'system_note']);
  });

  it('system/local_command_output -> info note', () => {
    const { s } = run([{ type: 'system', subtype: 'local_command_output', content: '<local-command-stdout>Total cost: $0.12</local-command-stdout>', uuid: u(), session_id: SID }]);
    expect(s.items).toEqual([expect.objectContaining({ kind: 'system_note', level: 'info', text: 'Total cost: $0.12' })]);
  });
});

describe('applyFrame: user frames', () => {
  it('human text -> user item (images counted); the synthetic continuation prompt is kept with synthetic: true', () => {
    const { s } = run([
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Fix the header' }, { type: 'image', source: { type: 'base64', data: 'AA' } }] }, parent_tool_use_id: null, uuid: 'uu-1', timestamp: '2026-09-16T09:00:00.000Z' },
      { type: 'user', message: { role: 'user', content: CONTINUE_PROMPT }, parent_tool_use_id: null, session_id: SID, uuid: 'uu-2' },
      { type: 'user', message: { role: 'user', content: 'Base directory for this skill: …' }, parent_tool_use_id: null, isSynthetic: true, uuid: 'uu-3' },
      { type: 'user', message: { role: 'user', content: '<task-notification><task-id>1</task-id></task-notification>' }, parent_tool_use_id: null, origin: { kind: 'task-notification' }, uuid: 'uu-4' },
      { type: 'user', message: { role: 'user', content: 'from another session' }, parent_tool_use_id: null, origin: { kind: 'peer', from: 'x' }, uuid: 'uu-5' },
    ]);
    expect(s.items).toEqual([
      { kind: 'user', id: 'uu-1', text: 'Fix the header', imageCount: 1, ts: Date.UTC(2026, 8, 16, 9, 0, 0), segmentIndex: 0 },
      { kind: 'user', id: 'uu-2', text: CONTINUE_PROMPT, synthetic: true, ts: T0 + 1, segmentIndex: 0 },
    ]);
  });

  it('host-sent frames without uuid get distinct segment-scoped ids', () => {
    const s = createTranscriptState();
    applyFrame(s, { type: 'user', message: { role: 'user', content: 'one' }, parent_tool_use_id: null, session_id: '' }, { segmentIndex: 2, now: T0 });
    applyFrame(s, { type: 'user', message: { role: 'user', content: 'two' }, parent_tool_use_id: null, session_id: '' }, { segmentIndex: 2, now: T0 + 1 });
    expect(s.items.map((i) => [i.id, i.segmentIndex])).toEqual([['user:2:0', 2], ['user:2:1', 2]]);
  });
});

describe('applyFrame: robustness', () => {
  it('ignores unknown and malformed frames without throwing', () => {
    const junk: unknown[] = [
      null, undefined, 42, 'text', [], {}, { type: 'keep_alive' }, { type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool' } },
      { type: 'control_response', response: { subtype: 'success', request_id: 'r1' } },
      { type: 'system', subtype: 'init', session_id: SID, cwd: '/Users/alex/Projects/harbor', mcp_servers: [] },
      { type: 'system', subtype: 'status', status: 'requesting' }, { type: 'system', subtype: 'session_state_changed', state: 'idle' },
      { type: 'system', subtype: 'future_thing' }, { type: 'tool_progress', tool_use_id: 'x' }, { type: 'prompt_suggestion' },
      { type: 'stream_event' }, { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'orphan' } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 'zero', content_block: null } },
      { type: 'assistant' }, { type: 'assistant', message: { id: 7, content: 'plain string content' } }, { type: 'assistant', message: { content: [null, 3, { type: 'mystery' }] } },
      { type: 'user', message: null }, { type: 'user', message: { content: [{ type: 'tool_result' }] } }, { type: 'result', duration_ms: 'slow' },
      { type: 'system', subtype: 'permission_denied' }, { type: 'system', subtype: 'api_retry', attempt: 'x' },
    ];
    const s = createTranscriptState();
    expect(() => junk.forEach((f, i) => applyFrame(s, f, { segmentIndex: 0, now: T0 + i }))).not.toThrow();
    expect(s.items.map((i) => i.kind)).toEqual(['assistant_text', 'turn_result', 'system_note']);
    expect(s.items[0]).toMatchObject({ text: 'plain string content' });
    expect(s.items[1]).toMatchObject({ isError: false });
    expect(s.items[1]).not.toHaveProperty('durationMs');
    expect(s.items[2]).toMatchObject({ level: 'warn', text: 'Retrying after API error' });
  });

  it('re-applying committed, user and result frames is idempotent', () => {
    const frames = [
      assistant('msg_60', text('Checking.')),
      assistant('msg_60', toolUse('toolu_60', 'Bash', { command: 'ls' })),
      toolResultFrame('toolu_60', 'a\nb'),
      { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 5 }, uuid: u() },
      { type: 'user', message: { role: 'user', content: 'next' }, parent_tool_use_id: null, uuid: u() },
      result(),
    ];
    const { s } = run(frames);
    const snapshot = structuredClone(s.items);
    run(frames, s, 0, T0 + 100);
    expect(s.items).toEqual(snapshot);
    expect(s.index.size).toBe(s.items.length);
  });

  it('rebuilds its bookkeeping for a hand-built state (tool results still attach)', () => {
    const items: ChatItem[] = [{ kind: 'tool_use', id: 'r1:0', toolUseId: 'toolu_x', name: 'Bash', input: {}, status: 'running', ts: T0, segmentIndex: 0 }];
    const s: TranscriptState = { items, index: new Map() };
    applyFrame(s, toolResultFrame('toolu_x', 'ok'), { segmentIndex: 0, now: T0 + 1 });
    expect(s.items).toEqual([expect.objectContaining({ id: 'r1:0', status: 'done' })]);
    expect(s.index.get('r1:0')).toBe(0);
  });
});
