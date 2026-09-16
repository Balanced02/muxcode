// Retracted output (TF 5.3; SDK `supersedes`, `system/model_refusal_fallback.retracted_message_uuids`) and the structured tool result
// cap (MAX_STRUCTURED_CHARS). Placeholder data only.
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import {
  MAX_STRUCTURED_CHARS, applyFrame, applyRecord, capStructured, createTranscriptState, itemsFromRecords, takeRemovedIds,
  type TranscriptState,
} from '@shared/transcript/reducer';
import {
  SID, assistant, assistantRecord, blockStart, messageStart, messageStop, result, text, textDelta, toolResultFrame, toolUse, u, userRecord,
} from './frames';

const T0 = Date.UTC(2026, 8, 16, 10, 0, 0);
let tick = 0;
const apply = (s: TranscriptState, frame: unknown) => applyFrame(s, frame, { segmentIndex: 0, now: T0 + tick++ });
const ids = (s: TranscriptState) => s.items.map((i) => i.id);
const userFrame = (content: string, uuid = u()) => ({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: SID, uuid });
const fallback = (retracted: string[], o: Record<string, unknown> = {}) => ({
  type: 'system', subtype: 'model_refusal_fallback', trigger: 'refusal', direction: 'retry', scope: 'session', original_model: 'claude-opus-4-5',
  fallback_model: 'claude-sonnet-4-5', request_id: null, retracted_message_uuids: retracted, content: 'Opus declined this request. Retrying with Sonnet.',
  uuid: u(), session_id: SID, ...o,
});

/** A refused leg: text + a tool call, its tombstoned tool_result. Returns the frame uuids. */
function refusedLeg(s: TranscriptState) {
  const uText = u();
  const uTool = u();
  const uResult = u();
  apply(s, userFrame('Summarise the incident report'));
  apply(s, messageStart('msg_refused'));
  apply(s, blockStart(0, { type: 'text', text: '' }));
  apply(s, textDelta(0, 'Let me look'));
  apply(s, assistant('msg_refused', text('Let me look at the report.'), { uuid: uText }));
  apply(s, assistant('msg_refused', toolUse('toolu_refused', 'Read', { file_path: '/Users/alex/Projects/harbor/incident.md' }), { uuid: uTool }));
  apply(s, messageStop());
  apply(s, toolResultFrame('toolu_refused', 'Tool use was cancelled', { isError: true, uuid: uResult }));
  return { uText, uTool, uResult };
}

describe('retracted output', () => {
  it('model_refusal_fallback evicts the refused message and the tool calls of its tombstoned results, once, with a note', () => {
    const s = createTranscriptState();
    const leg = refusedLeg(s);
    expect(ids(s)).toEqual([expect.any(String), 'msg_refused:0', 'msg_refused:1']);
    expect(takeRemovedIds(s)).toEqual([]);

    const frame = fallback([leg.uText, leg.uTool, leg.uResult]);
    const changed = apply(s, frame);
    expect(takeRemovedIds(s).sort()).toEqual(['msg_refused:0', 'msg_refused:1']);
    expect(ids(s)).toHaveLength(2);
    expect(s.items[0]).toMatchObject({ kind: 'user', text: 'Summarise the incident report' });
    expect(changed).toEqual([{ kind: 'system_note', id: frame.uuid, level: 'info', text: 'Opus declined this request. Retrying with Sonnet.', ts: expect.any(Number), segmentIndex: 0 }]);
    expect(s.index.get(frame.uuid)).toBe(1);

    // idempotent: the same uuids again (or an assistant frame that supersedes them) remove nothing more
    apply(s, fallback([leg.uText, leg.uTool, leg.uResult], { uuid: frame.uuid }));
    expect(takeRemovedIds(s)).toEqual([]);
    expect(ids(s)).toHaveLength(2);

    // the retry streams and commits a new message normally
    apply(s, messageStart('msg_retry'));
    apply(s, blockStart(0, { type: 'text', text: '' }));
    apply(s, textDelta(0, 'The incident'));
    apply(s, assistant('msg_retry', text('The incident was a stale cache.'), { uuid: u(), extra: { supersedes: [leg.uText] } }));
    apply(s, result());
    expect(takeRemovedIds(s)).toEqual([]);
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'system_note', 'assistant_text', 'turn_result']);
    expect(s.items[2]).toMatchObject({ id: 'msg_retry:0', text: 'The incident was a stale cache.' });
    expect([...s.index.entries()].every(([id, at]) => s.items[at]!.id === id)).toBe(true);
    // a late result for the evicted tool call does not bring it back
    apply(s, toolResultFrame('toolu_refused', 'late', { uuid: u() }));
    expect(s.items.some((i) => i.kind === 'tool_use')).toBe(false);
  });

  it('`supersedes` on the replacement assistant frame evicts before it is applied; a local (subagent) fallback adds no note', () => {
    const s = createTranscriptState();
    const leg = refusedLeg(s);
    const changed = apply(s, assistant('msg_retry', text('Here is the summary.'), { uuid: u(), extra: { supersedes: [leg.uText, leg.uTool, leg.uResult] } }));
    expect(changed.map((i) => i.id)).toEqual(['msg_retry:0']);
    expect(takeRemovedIds(s).sort()).toEqual(['msg_refused:0', 'msg_refused:1']);
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'assistant_text']);
    expect(apply(s, fallback([leg.uText], { scope: 'local' }))).toEqual([]);
    expect(takeRemovedIds(s)).toEqual([]);
  });

  it('unknown or malformed uuids are a no-op; a removed id that comes back is not reported', () => {
    const s = createTranscriptState();
    apply(s, userFrame('hi'));
    const uuid = u();
    apply(s, assistant('msg_1', text('Hello.'), { uuid }));
    apply(s, fallback(['00000000-0000-4000-8000-00000000ffff', 42 as unknown as string, ''], { content: '' , fallback_model: undefined }));
    apply(s, { type: 'system', subtype: 'model_refusal_fallback', retracted_message_uuids: 'nope', uuid: u() });
    expect(takeRemovedIds(s)).toEqual([]);
    expect(s.items).toHaveLength(2);

    apply(s, fallback([uuid], { content: '' }));
    expect(s.items.find((i) => i.kind === 'system_note')).toMatchObject({ text: 'The response was declined and is retried with claude-sonnet-4-5' });
    apply(s, assistant('msg_1', text('Hello again.'), { uuid: u() }));   // same message id: the item id returns
    expect(takeRemovedIds(s)).toEqual([]);
    expect(s.items.find((i) => i.id === 'msg_1:0')).toMatchObject({ text: 'Hello again.' });
  });

  it('records: `supersedes` evicts JSONL items by uuid, including multi-block records in a state rebuilt from items', () => {
    const refused = assistantRecord('msg_A', [text('Part one.'), toolUse('toolu_A', 'Bash', { command: 'ls' })]);
    const tombstone = userRecord([{ type: 'tool_result', tool_use_id: 'toolu_A', content: 'cancelled', is_error: true }]);
    const records = [userRecord('Explain the build'), refused, tombstone, assistantRecord('msg_B', [text('The build uses vite.')], { extra: { supersedes: [refused.uuid, tombstone.uuid] } })];
    expect(itemsFromRecords(records, { segmentIndex: 0 }).map((i) => i.kind)).toEqual(['user', 'assistant_text']);

    // history loaded by hand (no reducer internals: SessionManager.loadHistory), then a live retraction naming the records
    const items: ChatItem[] = itemsFromRecords(records.slice(0, 3), { segmentIndex: 0 });
    expect(items.map((i) => i.id)).toEqual([records[0]!.uuid, `${refused.uuid}:0`, `${refused.uuid}:1`]);
    const s: TranscriptState = { items, index: new Map(items.map((it, i) => [it.id, i])) };
    apply(s, fallback([refused.uuid]));
    expect(takeRemovedIds(s).sort()).toEqual([`${refused.uuid}:0`, `${refused.uuid}:1`]);
    const s2 = createTranscriptState();
    for (const r of records.slice(0, 3)) applyRecord(s2, r, { segmentIndex: 0 });
    applyRecord(s2, { type: 'system', subtype: 'model_refusal_fallback', retracted_message_uuids: [refused.uuid, tombstone.uuid], uuid: u(), content: 'Retried.' }, { segmentIndex: 0 });
    expect(s2.items.map((i) => i.kind)).toEqual(['user', 'system_note']);
  });
});

describe('structured tool results are capped (MAX_STRUCTURED_CHARS)', () => {
  const big = 'x'.repeat(MAX_STRUCTURED_CHARS + 10);

  it('keeps small values as they are', () => {
    const v = { type: 'text', file: { filePath: '/Users/alex/a.ts', numLines: 3 } };
    expect(capStructured(v)).toEqual({ value: v, truncated: false });
    expect(capStructured(undefined)).toEqual({ value: undefined, truncated: false });
    expect(capStructured('short')).toEqual({ value: 'short', truncated: false });
  });

  it('keeps the small fields of a large object in order (nested objects too) and drops large non-objects', () => {
    const read = { type: 'text', file: { filePath: '/Users/alex/Projects/harbor/big.log', content: big, numLines: 90_000, startLine: 1, totalLines: 90_000 } };
    expect(capStructured(read)).toEqual({
      value: { type: 'text', file: { filePath: '/Users/alex/Projects/harbor/big.log', numLines: 90_000, startLine: 1, totalLines: 90_000 } }, truncated: true,
    });
    const patch = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }];
    const edit = { filePath: '/Users/alex/Projects/harbor/big.ts', originalFile: big, structuredPatch: patch, userModified: false };
    const capped = capStructured(edit);
    expect(capped).toEqual({ value: { filePath: edit.filePath, structuredPatch: patch, userModified: false }, truncated: true });
    expect(Object.keys(capped.value as object)).toEqual(['filePath', 'structuredPatch', 'userModified']);
    expect(capStructured(big)).toEqual({ value: undefined, truncated: true });
    expect(capStructured([big])).toEqual({ value: undefined, truncated: true });
    expect(JSON.stringify(capStructured({ a: big, b: big, c: 1 }).value)).toBe('{"c":1}');
  });

  it('tool results from frames and records carry the capped value and the flag; text is untouched', () => {
    const s = createTranscriptState();
    apply(s, assistant('msg_R', toolUse('toolu_R', 'Read', { file_path: '/Users/alex/Projects/harbor/big.log' }), { uuid: u() }));
    apply(s, toolResultFrame('toolu_R', 'line 1\nline 2', { structured: { type: 'text', file: { content: big, numLines: 2 } } }));
    expect(s.items[0]).toMatchObject({ status: 'done', result: { text: 'line 1\nline 2', isError: false, structured: { type: 'text', file: { numLines: 2 } }, structuredTruncated: true } });

    const items = itemsFromRecords([
      assistantRecord('msg_S', [toolUse('toolu_S', 'Bash', { command: 'cat big.log' })]),
      userRecord([{ type: 'tool_result', tool_use_id: 'toolu_S', content: 'ok' }], { extra: { toolUseResult: { stdout: big, stderr: '', interrupted: false } } }),
    ], { segmentIndex: 0 });
    expect(items[0]).toMatchObject({ result: { text: 'ok', structured: { stderr: '', interrupted: false }, structuredTruncated: true } });
    expect(JSON.stringify(items).length).toBeLessThan(10_000);
  });
});
