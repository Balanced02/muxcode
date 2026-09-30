// Hook blocks and CLI warnings (TF 5.3; frames and records captured offline from CLI 2.1.280, 2.1.283 and 2.1.284 against a mock API;
// hook paths, texts and ids are placeholders). Before, the reducer dropped every one of them: a prompt a UserPromptSubmit hook blocked
// showed only as the num_turns 0 result's neutral note and vanished on reload; a hook's systemMessage, a Stop hook's feedback to Claude
// and a hook's `continue: false` never showed at all.
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { applyFrame, applyRecord, createTranscriptState, itemsFromRecords, type TranscriptState } from '@shared/transcript/reducer';
import { SID, assistant, result, systemRecord, text, u, userRecord } from './frames';

const T0 = Date.UTC(2026, 8, 29, 10, 0, 0);
const run = (frames: unknown[], s: TranscriptState = createTranscriptState()) => {
  frames.forEach((f, i) => applyFrame(s, f, { segmentIndex: 0, now: T0 + i }));
  return s;
};
const notes = (items: ChatItem[]) => items.flatMap((i) => (i.kind === 'system_note' ? [[i.level, i.text]] : []));
const informational = (content: string, level: string, o: { uuid?: string; prevent?: boolean } = {}) => ({
  type: 'system', subtype: 'informational', content, level, ...(o.prevent ? { prevent_continuation: true } : {}), uuid: o.uuid ?? u(), session_id: SID,
});
/** What MuxCode draws itself when it sends a prompt (SessionManager.writeUser applies its own user frame). */
const sent = (prompt: string, uuid = u()) =>
  ({ type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null, session_id: '', uuid, priority: 'later' });

const PROMPT = 'Deploy the berth planner';
const BLOCK = `UserPromptSubmit operation blocked by hook:\n[~/.claude/hooks/guard.sh]: Deploys need a ticket number\n\n\nOriginal prompt: ${PROMPT}`;

describe('a UserPromptSubmit hook that blocks the prompt', () => {
  it('live: one warn note with the reason; the num_turns 0 result carrying the same text adds none, and the prompt stays drawn', () => {
    const s = run([
      sent(PROMPT),
      informational(BLOCK, 'warning', { prevent: true }),
      result({ num_turns: 0, result: BLOCK, total_cost_usd: 0, stop_reason: null, duration_api_ms: 0 }),
    ]);
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'system_note', 'turn_result']);
    // The "Original prompt:" tail is cut live: the user item above is that prompt.
    expect(notes(s.items)).toEqual([['warn', 'UserPromptSubmit operation blocked by hook:\n[~/.claude/hooks/guard.sh]: Deploys need a ticket number']]);
  });

  it('reload: the prompt has no record of its own, so the informational record is the note, with the prompt it names', () => {
    const items = itemsFromRecords([
      systemRecord('informational', { content: BLOCK, level: 'warning', preventContinuation: true, isMeta: false }),
    ], { segmentIndex: 0 });
    expect(notes(items)).toEqual([['warn', BLOCK]]);
    expect(items.some((i) => i.kind === 'user')).toBe(false);
  });

  it('the live frame and its record share a uuid: the same note, not a second one', () => {
    const id = u();
    const s = run([sent(PROMPT), informational(BLOCK, 'warning', { uuid: id, prevent: true }), result({ num_turns: 0, result: BLOCK })]);
    applyRecord(s, systemRecord('informational', { content: BLOCK, level: 'warning', preventContinuation: true }, { uuid: id }), { segmentIndex: 0 });
    expect(notes(s.items)).toHaveLength(1);
  });

  it('a later turn that only runs a local command still gets its output note (the suppression is per turn)', () => {
    const s = run([
      informational(BLOCK, 'warning', { prevent: true }), result({ num_turns: 0, result: BLOCK }),
      result({ num_turns: 0, result: 'Total cost: $0.0000' }),
    ]);
    expect(notes(s.items).map((n) => n[1])).toEqual([expect.stringContaining('Deploys need a ticket number'), 'Total cost: $0.0000']);
  });
});

describe("a hook's systemMessage and the CLI's own warnings", () => {
  it('a notice is an info note, a warning or a suggestion a warn note, and an info-level frame shows nothing', () => {
    const s = run([
      informational('PreToolUse:Bash says: Mind the production database', 'notice'),
      informational("The session's working directory /Users/alex/Projects/harbor no longer exists; shell commands cannot start there and relative file paths that use it will fail until it is restored.", 'warning'),
      informational('Try /compact to free some context', 'suggestion'),
      informational('Background refresh finished', 'info'),
    ]);
    expect(notes(s.items)).toEqual([
      ['info', 'PreToolUse:Bash says: Mind the production database'],
      ['warn', expect.stringContaining('no longer exists')],
      ['warn', 'Try /compact to free some context'],
    ]);
  });

  it("reload: a hook_system_message attachment is the live notice's record (same uuid, same text)", () => {
    const id = u();
    const live = run([informational('PostToolUse:Bash says: Lint passed', 'notice', { uuid: id })]);
    const items = itemsFromRecords([{
      type: 'attachment', uuid: id, parentUuid: null, isSidechain: false, sessionId: SID, timestamp: '2026-09-29T10:00:00.000Z',
      attachment: { type: 'hook_system_message', content: 'Lint passed', hookName: 'PostToolUse:Bash', toolUseID: 'toolu_1', hookEvent: 'PostToolUse' },
    }], { segmentIndex: 0 });
    expect(items.map((i) => [i.id, i.kind === 'system_note' ? i.text : ''])).toEqual(live.items.map((i) => [i.id, i.kind === 'system_note' ? i.text : '']));
  });

  it('a subagent\'s informational stays in its agent (not the main transcript)', () => {
    expect(run([{ ...informational('Explore says: done', 'notice'), parent_tool_use_id: 'toolu_agent' }]).items).toEqual([]);
  });
});

describe('a Stop hook that blocks the stop', () => {
  const FEEDBACK = 'Stop hook feedback:\n[~/.claude/hooks/tests.sh]: Run the tests before finishing\n';

  it('live: the synthetic user frame with its reason is a warn note, never a user message; the TUI pointer beside it is not shown', () => {
    const s = run([
      assistant('msg_1', text('Done.')),
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: FEEDBACK }] }, parent_tool_use_id: null, session_id: SID, uuid: u(), isSynthetic: true },
      { type: 'system', subtype: 'notification', key: 'stop-hook-error', text: 'Stop hook error occurred · ctrl+o to see', priority: 'immediate', session_id: SID, uuid: u() },
      assistant('msg_2', text('Tests pass now.')),
      result(),
    ]);
    expect(s.items.map((i) => i.kind)).toEqual(['assistant_text', 'system_note', 'assistant_text', 'turn_result']);
    expect(notes(s.items)).toEqual([['warn', FEEDBACK.trim()]]);
  });

  it('reload: its isMeta record is the same note (same uuid); a human prompt that happens to start the same way stays a prompt', () => {
    const id = u();
    const items = itemsFromRecords([
      userRecord([{ type: 'text', text: FEEDBACK }], { uuid: id, extra: { isMeta: true } }),
      userRecord('Stop hook feedback: what is that?'),
    ], { segmentIndex: 0 });
    expect(items.map((i) => [i.id === id, i.kind])).toEqual([[true, 'system_note'], [false, 'user']]);
    // Other isMeta records are still skipped.
    expect(itemsFromRecords([userRecord('Caveat: the messages below were generated by the user', { extra: { isMeta: true } })], { segmentIndex: 0 })).toEqual([]);
  });
});

describe("a hook's continue: false", () => {
  it('live: terminal_reason names it, the only trace on the wire; a PostToolUse stop is a warn note, a Stop hook\'s an info note', () => {
    expect(notes(run([result({ terminal_reason: 'hook_stopped', stop_reason: 'tool_use', result: '' })]).items))
      .toEqual([['warn', 'A hook stopped Claude.']]);
    expect(notes(run([result({ terminal_reason: 'stop_hook_prevented' })]).items)).toEqual([['info', 'A Stop hook stopped Claude from continuing.']]);
    expect(notes(run([result({ terminal_reason: 'completed' })]).items)).toEqual([]);
  });

  it('reload: the hook_stopped_continuation attachment names the hook and its stopReason', () => {
    const attachment = (a: Record<string, unknown>) => ({ type: 'attachment', uuid: u(), parentUuid: null, isSidechain: false, sessionId: SID,
      timestamp: '2026-09-29T10:00:00.000Z', attachment: a });
    const items = itemsFromRecords([
      attachment({ type: 'hook_stopped_continuation', message: 'Lint failed: fix it by hand', hookName: 'PostToolUse:Bash', toolUseID: 'toolu_1', hookEvent: 'PostToolUse' }),
      attachment({ type: 'hook_stopped_continuation', message: 'Session budget reached', hookName: 'Stop', hookEvent: 'Stop' }),
      // A hook_blocking_error is not shown: a Stop block's reason is the feedback record already, and a PostToolUse one only told Claude.
      attachment({ type: 'hook_blocking_error', hookName: 'PostToolUse:Bash', hookEvent: 'PostToolUse', blockingError: { blockingError: 'lint failed' } }),
    ], { segmentIndex: 0 });
    expect(notes(items)).toEqual([
      ['warn', 'PostToolUse:Bash hook stopped Claude: Lint failed: fix it by hand'],
      ['info', 'Stop hook stopped Claude: Session budget reached'],
    ]);
  });
});
