// Builders for synthetic stream-json frames (TF 5.3) and JSONL records (TF 3.1, 4.2). Placeholder data only.

export const SID = '00000000-0000-4000-8000-00000000a001';
export const CWD = '/Users/alex/Projects/harbor';

let n = 0;
/** Deterministic uuid-shaped ids: u(1) -> 00000000-0000-4000-8000-000000000001. */
export const u = (i: number = ++n): string => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

export const messageStart = (id: string, parent: string | null = null) =>
  ({ type: 'stream_event', event: { type: 'message_start', message: { id, type: 'message', role: 'assistant', content: [], stop_reason: null } },
    parent_tool_use_id: parent, session_id: SID, uuid: u() });
export const blockStart = (index: number, content_block: Record<string, unknown>, parent: string | null = null) =>
  ({ type: 'stream_event', event: { type: 'content_block_start', index, content_block }, parent_tool_use_id: parent, session_id: SID, uuid: u() });
export const textDelta = (index: number, text: string, parent: string | null = null) =>
  ({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text } }, parent_tool_use_id: parent, session_id: SID, uuid: u() });
export const thinkingDelta = (index: number, thinking: string) =>
  ({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking, estimated_tokens: 3 } }, parent_tool_use_id: null, session_id: SID, uuid: u() });
export const jsonDelta = (index: number, partial_json: string) =>
  ({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } }, parent_tool_use_id: null, session_id: SID, uuid: u() });
export const blockStop = (index: number, parent: string | null = null) =>
  ({ type: 'stream_event', event: { type: 'content_block_stop', index }, parent_tool_use_id: parent, session_id: SID, uuid: u() });
export const messageDelta = (stop_reason = 'end_turn') =>
  ({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 12 } }, parent_tool_use_id: null, session_id: SID, uuid: u() });
export const messageStop = (parent: string | null = null) =>
  ({ type: 'stream_event', event: { type: 'message_stop' }, parent_tool_use_id: parent, session_id: SID, uuid: u() });

/** Committed assistant frame carrying one content block (TF 5.3: one frame per completed block, shared message.id). */
export const assistant = (id: string, block: Record<string, unknown>, o: { parent?: string | null; uuid?: string; extra?: Record<string, unknown> } = {}) =>
  ({ type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [block], stop_reason: null,
    usage: { input_tokens: 4, output_tokens: 1 } }, parent_tool_use_id: o.parent ?? null, session_id: SID, uuid: o.uuid ?? u(), ...o.extra });

export const text = (t: string) => ({ type: 'text', text: t });
export const thinking = (t: string) => ({ type: 'thinking', thinking: t, signature: 'sig' });
export const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });

export const toolResultFrame = (toolUseId: string, content: unknown, o: { isError?: boolean; structured?: unknown; parent?: string | null; uuid?: string } = {}) =>
  ({ type: 'user', message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content, ...(o.isError ? { is_error: true } : {}) }] },
    parent_tool_use_id: o.parent ?? null, session_id: SID, uuid: o.uuid ?? u(), timestamp: '2026-09-16T10:00:00.000Z',
    ...(o.structured !== undefined ? { tool_use_result: o.structured } : {}) });

export const result = (o: Record<string, unknown> = {}) =>
  ({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1200, duration_api_ms: 1100, num_turns: 1, result: 'ok',
    stop_reason: 'end_turn', session_id: SID, total_cost_usd: 0.0123, usage: { input_tokens: 4, output_tokens: 12 }, modelUsage: {},
    permission_denials: [], uuid: u(), ...o });

// ---- JSONL records (TF 3.1 chain records) ----

export interface RecordOpts { uuid?: string; parentUuid?: string | null; timestamp?: string; extra?: Record<string, unknown> }
const base = (type: string, o: RecordOpts) => ({
  parentUuid: o.parentUuid ?? null, isSidechain: false, userType: 'external', cwd: CWD, sessionId: SID, version: '2.1.273',
  gitBranch: 'main', entrypoint: 'sdk-ts', type, uuid: o.uuid ?? u(), timestamp: o.timestamp ?? '2026-09-16T10:00:00.000Z',
});
export const userRecord = (content: unknown, o: RecordOpts = {}) =>
  ({ ...base('user', o), message: { role: 'user', content }, ...o.extra });
export const assistantRecord = (messageId: string, content: unknown[], o: RecordOpts = {}) =>
  ({ ...base('assistant', o), message: { id: messageId, type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content,
    stop_reason: null, usage: { input_tokens: 4, output_tokens: 1 } }, requestId: 'req_placeholder', ...o.extra });
export const systemRecord = (subtype: string, fields: Record<string, unknown>, o: RecordOpts = {}) =>
  ({ ...base('system', o), subtype, ...fields, ...o.extra });
export const attachmentRecord = (attachment: Record<string, unknown>, o: RecordOpts = {}) =>
  ({ ...base('attachment', o), attachment, ...o.extra });
