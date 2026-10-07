// What a send now does to the transcript (ARCHITECTURE §3, TF 5.4; CLI 2.1.292): a WebFetch/WebSearch that steps aside settles at once as
// moved to the background (the live stream never names it again; read back from disk, its tool_call <task-notification> brings the
// result), and a Bash or an agent moved to the background reads "moved to background", not done.
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { applyFrame, applyRecord, createTranscriptState, type TranscriptState } from '@shared/transcript/reducer';
import { SID, assistant, assistantRecord, toolResultFrame, toolUse, u, userRecord } from './frames';

const T0 = Date.UTC(2026, 9, 7, 10, 0, 0);
type Tool = Extract<ChatItem, { kind: 'tool_use' }>;
const tool = (s: TranscriptState, toolUseId: string) => s.items.find((i): i is Tool => i.kind === 'tool_use' && i.toolUseId === toolUseId)!;
function run(frames: unknown[], s: TranscriptState = createTranscriptState()): TranscriptState {
  frames.forEach((f, i) => applyFrame(s, f, { segmentIndex: 0, now: T0 + i }));
  return s;
}
const sys = (subtype: string, fields: Record<string, unknown>) => ({ type: 'system', subtype, session_id: SID, uuid: u(), ...fields });
const STILL_RUNNING = '[Still running. The user sent a message while this call loads, and that message follows so you can answer it now. This WebFetch call was not interrupted.]';
const notification = (toolUseId: string, status: string, body?: string) =>
  `<task-notification>\n<tool-use-id>${toolUseId}</tool-use-id>\n<task-type>tool_call</task-type>\n<status>${status}</status>\n<summary>The WebFetch call finished; its result follows.</summary>${body !== undefined ? `\n<result>\n${body}\n</result>` : ''}\n</task-notification>`;

describe('a detached call (tool_use_result.detachedToolCall)', () => {
  it('settles at once as moved to the background, live: the CLI queues its result for Claude and no frame names the call again', () => {
    const s = run([
      assistant('msg_1', toolUse('toolu_fetch', 'WebFetch', { url: 'https://example.com/berths' })),
      toolResultFrame('toolu_fetch', STILL_RUNNING, { structured: { detachedToolCall: true } }),
    ]);
    // Neither running (nothing live would end it: the process's exit would call it "Interrupted") nor the text meant for Claude.
    expect(tool(s, 'toolu_fetch')).toMatchObject({ status: 'done', result: { text: '', isError: false, movedToBackground: true } });
  });

  it('a user frame with its tool_call <task-notification> still brings the result (not sent live by 2.1.292)', () => {
    const s = run([
      assistant('msg_1', toolUse('toolu_fetch', 'WebFetch', { url: 'https://example.com/berths' })),
      toolResultFrame('toolu_fetch', STILL_RUNNING, { structured: { detachedToolCall: true } }),
      { type: 'user', message: { role: 'user', content: notification('toolu_fetch', 'completed', '# Berth fees\nA page of fees.') }, parent_tool_use_id: null,
        session_id: SID, uuid: u(), origin: { kind: 'task-notification' } },
    ]);
    expect(tool(s, 'toolu_fetch')).toMatchObject({ status: 'done', result: { text: '# Berth fees\nA page of fees.', isError: false } });
    expect(tool(s, 'toolu_fetch').result?.movedToBackground).toBeUndefined();
    expect(s.items.filter((i) => i.kind === 'user')).toEqual([]);   // the notification is no message of the owner's
  });

  it('a task_notification frame naming it (defensive: 2.1.292 sends none for a detach) ends it; one that failed is an error', () => {
    const s = run([
      assistant('msg_1', toolUse('toolu_search', 'WebSearch', { query: 'harbor berth pricing' })),
      toolResultFrame('toolu_search', STILL_RUNNING, { structured: { detachedToolCall: true } }),
      sys('task_notification', { task_id: 'k12345678', tool_use_id: 'toolu_search', status: 'failed', summary: 'The WebSearch call ended without a result.' }),
    ]);
    expect(tool(s, 'toolu_search')).toMatchObject({ status: 'error', result: { isError: true } });
  });

  it('reads the same from the transcript', () => {
    const s = createTranscriptState();
    const recs = [
      assistantRecord('msg_r', [toolUse('toolu_fetch', 'WebFetch', { url: 'https://example.com/berths' })]),
      userRecord([{ type: 'tool_result', tool_use_id: 'toolu_fetch', content: STILL_RUNNING }], { extra: { toolUseResult: { detachedToolCall: true } } }),
    ];
    for (const r of recs) applyRecord(s, r, { segmentIndex: 0 });
    expect(tool(s, 'toolu_fetch')).toMatchObject({ status: 'done', result: { movedToBackground: true } });
    applyRecord(s, userRecord(notification('toolu_fetch', 'completed', 'Fees: 40 per night.'), { extra: { origin: { kind: 'task-notification' } } }), { segmentIndex: 0 });
    expect(tool(s, 'toolu_fetch')).toMatchObject({ status: 'done', result: { text: 'Fees: 40 per night.' } });
  });

  it("another task's notification, or an agent's tool_call-less one, changes nothing", () => {
    const s = run([
      assistant('msg_1', toolUse('toolu_fetch', 'WebFetch', { url: 'https://example.com/berths' })),
      toolResultFrame('toolu_fetch', STILL_RUNNING, { structured: { detachedToolCall: true } }),
      sys('task_notification', { task_id: 'a0123456789abcdef', tool_use_id: 'toolu_agent', status: 'completed', summary: 'done' }),
      { type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>a0123456789abcdef</task-id>\n<status>completed</status>\n</task-notification>' },
        parent_tool_use_id: null, session_id: SID, uuid: u(), origin: { kind: 'task-notification' } },
    ]);
    expect(tool(s, 'toolu_fetch')).toMatchObject({ status: 'done', result: { text: '', movedToBackground: true } });
  });
});

describe('moved to the background (a send now from a person)', () => {
  it("a Bash's backgroundedToDeliverMessage result reads moved to background", () => {
    const s = run([
      assistant('msg_1', toolUse('toolu_bash', 'Bash', { command: 'sleep 21', description: 'Run the import' })),
      sys('task_started', { task_id: 'b5jdun5kp', tool_use_id: 'toolu_bash', description: 'Run the import', is_backgrounded: false, task_type: 'local_bash' }),
      sys('task_updated', { task_id: 'b5jdun5kp', patch: { is_backgrounded: true } }),
      toolResultFrame('toolu_bash', 'Command was moved to the background (ID: b5jdun5kp) so that a message that arrived while it was running can reach you; it was not interrupted.',
        { structured: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b5jdun5kp', backgroundedToDeliverMessage: true } }),
    ]);
    expect(tool(s, 'toolu_bash')).toMatchObject({ status: 'done', result: { movedToBackground: true } });
  });

  it('an Agent that started in the foreground and moved: its async_launched result reads moved, in either order', () => {
    const launched = { status: 'async_launched', agentId: 'af26082773c2ff5e1', description: 'Index the berths' };
    const a = run([
      assistant('msg_1', toolUse('toolu_agent', 'Agent', { description: 'Index the berths', prompt: 'p', subagent_type: 'general-purpose' })),
      sys('task_started', { task_id: 'af26082773c2ff5e1', tool_use_id: 'toolu_agent', is_backgrounded: false, task_type: 'local_agent' }),
      sys('task_updated', { task_id: 'af26082773c2ff5e1', patch: { is_backgrounded: true } }),
      toolResultFrame('toolu_agent', 'Async agent launched successfully.', { structured: launched }),
    ]);
    expect(tool(a, 'toolu_agent').result?.movedToBackground).toBe(true);
    const b = run([
      assistant('msg_1', toolUse('toolu_agent', 'Agent', { description: 'Index the berths', prompt: 'p', subagent_type: 'general-purpose' })),
      sys('task_started', { task_id: 'af26082773c2ff5e1', tool_use_id: 'toolu_agent', is_backgrounded: false, task_type: 'local_agent' }),
      toolResultFrame('toolu_agent', 'Async agent launched successfully.', { structured: launched }),
      sys('task_updated', { task_id: 'af26082773c2ff5e1', patch: { is_backgrounded: true } }),
    ]);
    expect(tool(b, 'toolu_agent').result?.movedToBackground).toBe(true);
  });

  it('an agent launched in the background from the start is not "moved"', () => {
    const s = run([
      assistant('msg_1', toolUse('toolu_agent', 'Agent', { description: 'Index the berths', prompt: 'p', run_in_background: true })),
      sys('task_started', { task_id: 'af26082773c2ff5e1', tool_use_id: 'toolu_agent', is_backgrounded: true, task_type: 'local_agent' }),
      toolResultFrame('toolu_agent', 'Async agent launched successfully.', { structured: { status: 'async_launched', agentId: 'af26082773c2ff5e1' } }),
    ]);
    expect(tool(s, 'toolu_agent').result?.movedToBackground).toBeUndefined();
  });
});
