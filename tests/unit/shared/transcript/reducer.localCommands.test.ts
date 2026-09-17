// Local slash command output (TF 5.6): a command such as /context runs without a model call; live, the CLI echoes its output as a replayed
// <local-command-stdout> user message and ends the turn with result{num_turns:0, result}. Either shows it once, as an info note.
import { describe, expect, it } from 'vitest';
import { applyFrame, createTranscriptState, type TranscriptState } from '@shared/transcript/reducer';
import { SID, result, u } from './frames';

const T0 = Date.UTC(2026, 8, 17, 9, 0, 0);
const run = (frames: unknown[], s: TranscriptState = createTranscriptState()) => {
  frames.forEach((f, i) => applyFrame(s, f, { segmentIndex: 0, now: T0 + i }));
  return s;
};
const replay = (content: string, uuid = u()) =>
  ({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: SID, uuid, isReplay: true });
const notes = (s: TranscriptState) => s.items.filter((i) => i.kind === 'system_note').map((i) => (i.kind === 'system_note' ? [i.level, i.text] : []));

describe('local slash command output', () => {
  it('a replayed <local-command-stdout> message is an info note, without terminal colour codes; its result adds no second note', () => {
    const text = '## Context Usage\n\n**Tokens:** \u001b[1m13.6k\u001b[22m / 200k';
    const s = run([replay(`<local-command-stdout>${text}</local-command-stdout>`), result({ num_turns: 0, result: text, total_cost_usd: 0 })]);
    expect(notes(s)).toEqual([['info', '## Context Usage\n\n**Tokens:** 13.6k / 200k']]);
    expect(s.items[0]).toMatchObject({ kind: 'system_note', markdown: true });   // command output is Markdown; a command name note is not
    expect(s.items.map((i) => i.kind)).toEqual(['system_note', 'turn_result']);
  });

  it('without a replayed message, a result of num_turns 0 shows its text; stderr output and unknown commands too', () => {
    const r = result({ num_turns: 0, result: 'Unknown command: /nosuch' });
    const s = run([r]);
    expect(notes(s)).toEqual([['info', 'Unknown command: /nosuch']]);
    expect(s.items[0]!.id).toBe(`${r.uuid}:output`);
    expect(notes(run([replay('<local-command-stderr>Error: not a git repository</local-command-stderr>')]))).toEqual([['info', 'Error: not a git repository']]);
  });

  it('the fallback is per turn: a later local command still shows; a model turn, an error or empty output adds nothing', () => {
    const s = run([
      replay('<local-command-stdout>Total cost: $0.10</local-command-stdout>'), result({ num_turns: 0, result: 'Total cost: $0.10' }),
      result({ num_turns: 0, result: 'Compacted' }),
    ]);
    expect(notes(s)).toEqual([['info', 'Total cost: $0.10'], ['info', 'Compacted']]);
    expect(notes(run([result({ num_turns: 1, result: 'Echo: hello' })]))).toEqual([]);
    expect(notes(run([result({ num_turns: 0, is_error: true, subtype: 'error_during_execution', result: 'x' })]))).toEqual([]);
    expect(notes(run([replay('<local-command-stdout>  </local-command-stdout>'), result({ num_turns: 0, result: '' })]))).toEqual([]);
  });
});
