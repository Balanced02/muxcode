// Local slash command output (TF 5.6): a command such as /context runs without a model call. Live, CLI 2.1.280 and 2.1.284 send its output
// as an `assistant` frame of model <synthetic> carrying `local_command_source` (the <local-command-stdout> wrapper) and the uuid of the
// transcript's system/local_command record, then end the turn with result{num_turns:0, result}. An older CLI's replayed user message is
// read the same way. Whichever arrives shows the output once, as an info note — never as a reply from Claude.
import { describe, expect, it } from 'vitest';
import { applyFrame, applyRecord, createTranscriptState, type TranscriptState } from '@shared/transcript/reducer';
import { SID, result, u } from './frames';

const T0 = Date.UTC(2026, 8, 17, 9, 0, 0);
const run = (frames: unknown[], s: TranscriptState = createTranscriptState()) => {
  frames.forEach((f, i) => applyFrame(s, f, { segmentIndex: 0, now: T0 + i }));
  return s;
};
const replay = (content: string, uuid = u()) =>
  ({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: SID, uuid, isReplay: true });
/** The frame 2.1.284 sends for a local command's output (captured offline from the pinned binary; ids are placeholders). */
const synthetic = (output: string, uuid = u(), run: { command: string; args: string } | undefined = { command: 'effort', args: 'low' },
  outcome: Record<string, unknown> = { kind: 'unavailable_headless' }) => ({
  type: 'assistant',
  message: {
    id: u(), type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: output }], stop_reason: 'end_turn',
    stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  },
  parent_tool_use_id: null, local_command_source: `<local-command-stdout>${output}</local-command-stdout>`,
  ...(run ? { local_command_run: run } : { local_command_outcome: outcome }), session_id: SID, uuid,
});
const notes = (s: TranscriptState) => s.items.filter((i) => i.kind === 'system_note').map((i) => (i.kind === 'system_note' ? [i.level, i.text] : []));

describe('local slash command output', () => {
  it("the <synthetic> assistant frame 2.1.284 sends is ONE info note, not a reply from Claude; its result adds no second note", () => {
    const text = 'Set effort level to low (this session only): Quick, straightforward implementation with minimal overhead';
    const s = run([synthetic(text), result({ num_turns: 0, result: text, total_cost_usd: 0, stop_reason: null })]);
    expect(notes(s)).toEqual([['info', text]]);
    expect(s.items.map((i) => i.kind)).toEqual(['system_note', 'turn_result']);   // no assistant_text
    expect(s.items[0]).toMatchObject({ kind: 'system_note', markdown: true });
    // A terminal-only command's frame carries local_command_outcome instead of local_command_run: the same note.
    const unavailable = "/theme isn't available in this environment.";
    expect(notes(run([synthetic(unavailable, u(), undefined), result({ num_turns: 0, result: unavailable })]))).toEqual([['info', unavailable]]);
    // So does 2.1.284's reply to an unknown name while the server kill switch turns the fallback to the model off (TF 5.6).
    const unknown = 'Unknown command: /contxt. Did you mean /context?';
    expect(notes(run([synthetic(unknown, u(), undefined, { kind: 'unknown', suggestion: 'context' }), result({ num_turns: 0, result: unknown })])))
      .toEqual([['info', unknown]]);
  });

  it('the live frame and the transcript record share a uuid, so a record applied after it is the same note, not a second one', () => {
    const id = u();
    const text = 'Session renamed to: Berth planner';
    const s = run([synthetic(text, id, { command: 'rename', args: 'Berth planner' }), result({ num_turns: 0, result: text })]);
    applyRecord(s, { type: 'system', subtype: 'local_command', uuid: id, content: `<local-command-stdout>${text}</local-command-stdout>`,
      commandRun: { command: 'rename', args: 'Berth planner' }, timestamp: new Date(T0).toISOString() }, { segmentIndex: 0 });
    expect(notes(s)).toEqual([['info', text]]);
    expect(s.items[0]!.id).toBe(id);
  });

  it('a replayed <local-command-stdout> message is an info note, without terminal colour codes; its result adds no second note', () => {
    const text = '## Context Usage\n\n**Tokens:** \u001b[1m13.6k\u001b[22m / 200k';
    const s = run([replay(`<local-command-stdout>${text}</local-command-stdout>`), result({ num_turns: 0, result: text, total_cost_usd: 0 })]);
    expect(notes(s)).toEqual([['info', '## Context Usage\n\n**Tokens:** 13.6k / 200k']]);
    expect(s.items[0]).toMatchObject({ kind: 'system_note', markdown: true });   // command output is Markdown; a command name note is not
    expect(s.items.map((i) => i.kind)).toEqual(['system_note', 'turn_result']);
  });

  it('without an output frame, a result of num_turns 0 shows its text; stderr output too', () => {
    const r = result({ num_turns: 0, result: 'Compacted. ctrl+o to see full summary' });
    const s = run([r]);
    expect(notes(s)).toEqual([['info', 'Compacted. ctrl+o to see full summary']]);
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

  it("a reload of a command that did not run shows what the owner typed and the CLI's answer, from 2.1.284's system/local_command records", () => {
    // The pinned 2.1.284 writes both rows with one builder, {type:'system', subtype:'local_command', content, level:'info'}: the typed line
    // as plain text, then the output with commandOutcome (seen for /theme offline, 2026-09-30; the kill switch's unknown name is the same
    // code path, read from the binary). Live, the typed line is the user item MuxCode drew when it sent it: a reload must agree.
    const record = (content: string, extra: Record<string, unknown> = {}) =>
      ({ type: 'system', subtype: 'local_command', content, level: 'info', isMeta: false, uuid: u(), timestamp: new Date(T0).toISOString(), ...extra });
    const load = (records: unknown[]) => {
      const s = createTranscriptState();
      for (const r of records) applyRecord(s, r, { segmentIndex: 0 });
      return s.items.map((i) => (i.kind === 'user' || i.kind === 'system_note' ? [i.kind, i.text] : [i.kind]));
    };
    const unavailable = "/theme isn't available in this environment.";
    expect(load([
      record('/theme dark'),
      record(`<local-command-stdout>${unavailable}</local-command-stdout>`, { commandOutcome: { kind: 'unavailable_headless' } }),
    ])).toEqual([['user', '/theme dark'], ['system_note', unavailable]]);
    const unknown = 'Unknown command: /contxt. Did you mean /context?';
    expect(load([
      record('/contxt'),
      record(`<local-command-stdout>${unknown}</local-command-stdout>`, { commandOutcome: { kind: 'unknown', suggestion: 'context' } }),
    ])).toEqual([['user', '/contxt'], ['system_note', unknown]]);
  });

  it('a reload of a command that ran shows its wrapper and its output as notes, as 2.1.284 writes them over stream-json and in a terminal', () => {
    const load = (records: unknown[]) => {
      const s = createTranscriptState();
      for (const r of records) applyRecord(s, r, { segmentIndex: 0 });
      return s.items.map((i) => (i.kind === 'user' || i.kind === 'system_note' ? [i.kind, i.text] : [i.kind]));
    };
    const at = new Date(T0).toISOString();
    const output = { type: 'system', subtype: 'local_command', content: '<local-command-stdout>Total cost: $0.10</local-command-stdout>', level: 'info',
      isMeta: false, commandRun: { command: 'usage', args: '' }, uuid: u(), timestamp: at };
    // Over stream-json (MuxCode's sessions) the typed line is two user records, an isMeta caveat and the <command-name> wrapper (seen for
    // /context, /effort low and /cost on the pinned 2.1.284, 2026-09-30).
    const userRec = (content: string, extra: Record<string, unknown> = {}) =>
      ({ type: 'user', message: { role: 'user', content }, uuid: u(), timestamp: at, ...extra });
    expect(load([
      userRec('<local-command-caveat>Caveat: The messages below were generated by the user while running local commands.</local-command-caveat>', { isMeta: true }),
      userRec('<command-name>/usage</command-name>\n            <command-message>usage</command-message>\n            <command-args></command-args>'),
      output,
    ])).toEqual([['system_note', '/usage'], ['system_note', 'Total cost: $0.10']]);
    // An interactive terminal session writes the typed line as a system/local_command <command-name> record instead (the binary's `ft`: a
    // user record only when the session is not interactive): the same notes.
    expect(load([
      { type: 'system', subtype: 'local_command', content: '<command-name>/usage</command-name>\n<command-message>usage</command-message>\n<command-args></command-args>',
        level: 'info', isMeta: false, uuid: u(), timestamp: at },
      { ...output, uuid: u() },
    ])).toEqual([['system_note', '/usage'], ['system_note', 'Total cost: $0.10']]);
  });
});
