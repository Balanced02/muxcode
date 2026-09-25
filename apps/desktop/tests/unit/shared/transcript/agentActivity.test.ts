// The per-agent activity fold (shared/transcript/agentActivity.ts) over real-shaped sub-agent records (TF 5.8: the main chain-record
// shape with isSidechain:true and the agentId on every record; one assistant record per content block; no toolUseResult). Placeholder
// data only (/Users/alex/Projects/harbor).
import { describe, expect, it } from 'vitest';
import {
  AGENT_IDLE_MS, AGENT_RECENT_MAX, PREVIEW_LINE_CHARS, PREVIEW_MAX_LINES, PREVIEW_OUTPUT_LINES, PREVIEW_RESULT_LINES,
  agentActivityView, applyAgentRecord, createAgentActivityFold, type AgentActivityFold, type AgentToolPreview,
} from '@shared/transcript/agentActivity';
import type { StringDiff } from '@shared/transcript/tools';
import { CWD, assistantRecord, attachmentRecord, text, thinking, toolUse, u, userRecord } from './frames';

const AGENT = 'a0f1e2d3c4b5a6978';
const side = { isSidechain: true, agentId: AGENT };
const T0 = Date.UTC(2026, 8, 24, 10, 0, 0);
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

const prompt = (s: number, body = 'Add the repeat helper and run its tests') => userRecord(body, { timestamp: at(s), extra: { ...side, promptId: 'p1' } });
const call = (s: number, id: string, name: string, input: unknown) =>
  assistantRecord(`msg_${id}`, [toolUse(id, name, input)], { timestamp: at(s), extra: side });
const say = (s: number, body: string, stop: string | null = null) => {
  const r = assistantRecord(`msg_say_${s}`, [text(body)], { timestamp: at(s), extra: side });
  (r.message as Record<string, unknown>).stop_reason = stop;
  return r;
};
const think = (s: number) => assistantRecord(`msg_think_${s}`, [thinking('Checking how the helper is used first.')], { timestamp: at(s), extra: side });
const result = (s: number, id: string, content: unknown, o: { isError?: boolean; extra?: Record<string, unknown> } = {}) =>
  userRecord([{ tool_use_id: id, type: 'tool_result', content, ...(o.isError ? { is_error: true } : {}) }],
    { timestamp: at(s), extra: { ...side, sourceToolAssistantUUID: u(), ...o.extra } });

function fold(records: unknown[], o: { runId?: string; stringDiff?: StringDiff } = {}): AgentActivityFold {
  const f = createAgentActivityFold(AGENT, o.runId);
  for (const r of records) applyAgentRecord(f, r, o.stringDiff ? { stringDiff: o.stringDiff } : {});
  return f;
}
const view = (f: AgentActivityFold, s = 0) => agentActivityView(f, T0 + s * 1000);
const previewOf = <K extends AgentToolPreview['kind']>(f: AgentActivityFold, kind: K) => {
  const p = view(f).current?.preview;
  expect(p?.kind).toBe(kind);
  return p as Extract<AgentToolPreview, { kind: K }>;
};

describe('state', () => {
  it('goes thinking → tool → thinking → done over a Bash call, with its output and test run', () => {
    const f = createAgentActivityFold(AGENT);
    expect(applyAgentRecord(f, prompt(0))).toBe(true);
    expect(view(f, 1)).toMatchObject({ agentId: AGENT, state: 'thinking', recent: [], updatedAt: T0 });
    expect(view(f, 1).runId).toBeUndefined();

    applyAgentRecord(f, think(2));
    applyAgentRecord(f, call(3, 'toolu_bash', 'Bash', { command: 'npm test -- repeat', description: 'Run the repeat tests' }));
    let v = view(f, 4);
    expect(v.state).toBe('tool');
    expect(v.current).toMatchObject({
      toolUseId: 'toolu_bash', tool: 'Bash', target: 'npm test -- repeat', status: 'running', at: T0 + 3000, text: 'bash npm test -- repeat',
      preview: { kind: 'bash', command: 'npm test -- repeat', description: 'Run the repeat tests' },
    });
    expect(v.current?.preview).not.toHaveProperty('output');

    const out = [' RUN  v3.2.4 /Users/alex/Projects/harbor', '', ' ✓ src/lib/repeat.test.ts (3 tests | 1 failed) 6ms', '',
      ' Test Files  1 failed (1)', '      Tests  1 failed | 2 passed (3)', '   Duration  210ms'].join('\n');
    applyAgentRecord(f, result(9, 'toolu_bash', `Exit code 1\n${out}`, { isError: true }));
    v = view(f, 10);
    expect(v.state).toBe('thinking');
    expect(v.current).toMatchObject({ toolUseId: 'toolu_bash', status: 'error', endedAt: T0 + 9000 });
    expect(v.current?.preview).toMatchObject({
      kind: 'bash', outputLines: 8, test: { framework: 'vitest', passed: 2, failed: 1 },
    });
    expect((v.current?.preview as { output: string }).output.split('\n').at(-1)).toBe('   Duration  210ms');
    expect(v.testSummary).toEqual({ framework: 'vitest', passed: 2, failed: 1, at: T0 + 9000 });
    expect(v.recent).toEqual([{ toolUseId: 'toolu_bash', tool: 'Bash', target: 'npm test -- repeat', status: 'error', at: T0 + 3000, endedAt: T0 + 9000 }]);

    applyAgentRecord(f, think(11));
    applyAgentRecord(f, say(12, 'Fixed the helper; all three tests pass.', 'end_turn'));
    v = view(f, 13);
    expect(v.state).toBe('done');
    expect(v.updatedAt).toBe(T0 + 12_000);
    // The last call stays on the monitor after the agent finished.
    expect(v.current?.toolUseId).toBe('toolu_bash');
  });

  it('reads idle after AGENT_IDLE_MS without a record, and never while a call is open or once done', () => {
    const f = fold([prompt(0), think(1)]);
    expect(view(f, 1 + AGENT_IDLE_MS / 1000 - 1).state).toBe('thinking');
    expect(view(f, 1 + AGENT_IDLE_MS / 1000).state).toBe('idle');
    applyAgentRecord(f, call(2, 'toolu_long', 'Bash', { command: 'npm run e2e' }));
    expect(view(f, 2 + AGENT_IDLE_MS / 1000 * 3).state).toBe('tool');
    applyAgentRecord(f, result(3, 'toolu_long', 'ok'));
    applyAgentRecord(f, say(4, 'Done.', 'end_turn'));
    expect(view(f, 4 + AGENT_IDLE_MS / 1000 * 3).state).toBe('done');
  });

  it('the CLI\'s synthetic API-error record (a usage limit) ends the agent, with no call left open', () => {
    const limit = assistantRecord('msg_limit', [text("You've hit your session limit · resets 2pm (UTC)")], {
      timestamp: at(3), extra: { ...side, isApiErrorMessage: true, error: 'rate_limit', apiErrorStatus: 429 },
    });
    Object.assign(limit.message as Record<string, unknown>, { model: '<synthetic>', stop_reason: 'stop_sequence' });
    const f = fold([prompt(0), call(1, 'toolu_r', 'Read', { file_path: `${CWD}/a.ts` }), result(2, 'toolu_r', '     1\tx'), limit]);
    expect(view(f, 4)).toMatchObject({ state: 'done', updatedAt: T0 + 3000, current: { toolUseId: 'toolu_r', status: 'ok' } });
    // The same record with no stop reason (an older shape) says nothing about whether it goes on: the state it had stands.
    const g = fold([prompt(0), say(1, 'Done.', 'end_turn')]);
    const bare = assistantRecord('msg_err', [text('API Error: 500')], { timestamp: at(2), extra: { ...side, isApiErrorMessage: true } });
    applyAgentRecord(g, bare);
    expect(view(g, 3).state).toBe('done');
  });

  it('a text record that is still streaming (no stop reason) is not the end', () => {
    const f = fold([prompt(0), say(1, 'Looking at the helper')]);
    expect(view(f, 2).state).toBe('thinking');
  });

  it('a message sent to a finished agent (a prompt, or a queued command) makes it work again', () => {
    const f = fold([prompt(0), say(1, 'Done.', 'end_turn')]);
    expect(view(f, 2).state).toBe('done');
    applyAgentRecord(f, prompt(3, 'Also cover the monthly case'));
    expect(view(f, 4).state).toBe('thinking');
    const g = fold([prompt(0), say(1, 'Done.', 'end_turn')]);
    applyAgentRecord(g, attachmentRecord({ type: 'queued_command', prompt: 'And the yearly one', commandMode: 'prompt' }, { timestamp: at(5), extra: side }));
    expect(view(g, 6).state).toBe('thinking');
  });

  it('an interrupt ends the agent and closes what it had open as failed', () => {
    const f = fold([prompt(0), call(1, 'toolu_a', 'Bash', { command: 'sleep 100' }), userRecord([{ type: 'text', text: '[Request interrupted by user for tool use]' }], { timestamp: at(2), extra: side })]);
    const v = view(f, 3);
    expect(v.state).toBe('done');
    expect(v.recent[0]).toMatchObject({ toolUseId: 'toolu_a', status: 'error', endedAt: T0 + 2000 });
    expect(v.current).toMatchObject({ toolUseId: 'toolu_a', status: 'error' });
  });

  it('a workflow agent ends with its StructuredOutput call, which is not activity', () => {
    const f = fold([
      prompt(0),
      call(1, 'toolu_read', 'Read', { file_path: `${CWD}/src/lib/repeat.ts` }),
      result(2, 'toolu_read', '     1\texport function nextRepeat() {}'),
      call(3, 'toolu_final', 'StructuredOutput', { summary: 'Added the helper.', filesChanged: ['src/lib/repeat.ts'] }),
    ], { runId: 'wf_0a1b2c3d-4e5' });
    expect(view(f, 4)).toMatchObject({ runId: 'wf_0a1b2c3d-4e5', state: 'thinking' });
    expect(view(f, 4).current?.tool).toBe('Read');
    applyAgentRecord(f, attachmentRecord({ type: 'structured_output', data: { summary: 'Added the helper.' } }, { timestamp: at(4), extra: side }));
    applyAgentRecord(f, result(4, 'toolu_final', 'Structured output provided successfully'));
    const v = view(f, 5);
    expect(v.state).toBe('done');
    expect(v.recent.map((c) => c.tool)).toEqual(['Read']);
    expect(v.current?.tool).toBe('Read');

    // Without the attachment (an older CLI), the call's own successful result ends it; a rejected one does not.
    const g = fold([prompt(0), call(1, 'toolu_f1', 'StructuredOutput', {}), result(2, 'toolu_f1', 'Output does not match the schema', { isError: true })]);
    expect(view(g, 3).state).toBe('thinking');
    applyAgentRecord(g, call(4, 'toolu_f2', 'StructuredOutput', { summary: 'ok' }));
    applyAgentRecord(g, result(5, 'toolu_f2', 'Structured output provided successfully'));
    expect(view(g, 6).state).toBe('done');
  });
});

describe('current and recent', () => {
  it('follows the newest open call through a parallel batch, then shows the last one to finish', () => {
    const f = fold([
      prompt(0),
      call(1, 'toolu_1', 'Read', { file_path: `${CWD}/src/a.ts` }),
      call(1, 'toolu_2', 'Read', { file_path: `${CWD}/src/b.ts` }),
      call(1, 'toolu_3', 'Grep', { pattern: 'nextRepeat' }),
    ]);
    expect(view(f, 2)).toMatchObject({ state: 'tool', current: { toolUseId: 'toolu_3' } });
    applyAgentRecord(f, result(2, 'toolu_3', 'Found 1 file\n/Users/alex/Projects/harbor/src/lib/repeat.ts'));
    // toolu_3 finished while two reads are still open: the monitor moves to the newest open one.
    expect(view(f, 3)).toMatchObject({ state: 'tool', current: { toolUseId: 'toolu_2', status: 'running' } });
    applyAgentRecord(f, result(3, 'toolu_1', '     1\tconst a = 1;'));
    expect(view(f, 4).current?.toolUseId).toBe('toolu_2');
    applyAgentRecord(f, result(4, 'toolu_2', '     1\tconst b = 2;'));
    expect(view(f, 5)).toMatchObject({ state: 'thinking', current: { toolUseId: 'toolu_2', status: 'ok' } });
    expect(view(f, 5).recent.map((c) => [c.toolUseId, c.status])).toEqual([['toolu_1', 'ok'], ['toolu_2', 'ok'], ['toolu_3', 'ok']]);
  });

  it(`keeps the newest ${AGENT_RECENT_MAX} calls, with targets relative to the agent's cwd`, () => {
    const records: unknown[] = [prompt(0)];
    for (let i = 0; i < AGENT_RECENT_MAX + 5; i++) {
      records.push(call(i + 1, `toolu_${i}`, 'Read', { file_path: `${CWD}/src/file${i}.ts` }), result(i + 1, `toolu_${i}`, '     1\tx'));
    }
    const v = view(fold(records), 60);
    expect(v.recent).toHaveLength(AGENT_RECENT_MAX);
    expect(v.recent[0]!.target).toBe('src/file5.ts');
    expect(v.recent.at(-1)!.target).toBe(`src/file${AGENT_RECENT_MAX + 4}.ts`);
  });

  it('tells denied from failed calls', () => {
    const v = view(fold([
      prompt(0),
      call(1, 'toolu_w', 'Write', { file_path: `${CWD}/.env`, content: 'X=1' }),
      result(2, 'toolu_w', 'Permission to use Write has been denied.', { isError: true, extra: { toolDenialKind: 'permission-rule' } }),
      call(3, 'toolu_e', 'Edit', { file_path: `${CWD}/a.ts`, old_string: 'a', new_string: 'b' }),
      result(4, 'toolu_e', '<tool_use_error>String to replace not found in file.</tool_use_error>', { isError: true }),
      call(5, 'toolu_b', 'Bash', { command: 'rm -rf build' }),
      result(6, 'toolu_b', "The user doesn't want to proceed with this tool use.", { isError: true }),
    ]), 7);
    expect(v.recent.map((c) => c.status)).toEqual(['denied', 'error', 'denied']);
    // A denied command never ran: no output, no test run.
    expect(v.current?.preview).toEqual({ kind: 'bash', command: 'rm -rf build' });
  });

  it('applies a record once, and ignores results of calls from before its window', () => {
    const records = [prompt(0), call(1, 'toolu_1', 'Bash', { command: 'ls' })];
    const f = fold(records);
    expect(applyAgentRecord(f, records[1])).toBe(false);
    expect(view(f, 2).recent).toHaveLength(1);
    // A seed that starts mid-file: a result whose call it never saw closes nothing, but it is still a sign of life (updatedAt).
    expect(applyAgentRecord(f, result(3, 'toolu_before_the_window', 'ok'))).toBe(true);
    expect(view(f, 3)).toMatchObject({ state: 'tool', updatedAt: T0 + 3000, current: { toolUseId: 'toolu_1', status: 'running' } });
    expect(view(f, 3).recent).toHaveLength(1);
    const done = result(4, 'toolu_1', 'README.md');
    expect(applyAgentRecord(f, done)).toBe(true);
    expect(applyAgentRecord(f, { ...done, uuid: u() })).toBe(false);   // the same result again (a new uuid) closes nothing twice
  });

  it('ignores everything that is not activity, and never throws on malformed records', () => {
    const f = fold([prompt(0)]);
    const before = view(f, 1);
    for (const junk of [
      null, 42, 'x', [], {}, { type: 'assistant' }, { type: 'assistant', message: 'nope' }, { type: 'user', message: { content: 7 } },
      { type: 'system', subtype: 'api_error', uuid: u() }, { type: 'progress', uuid: u() },
      attachmentRecord({ type: 'total_tokens_reminder', totalTokens: 1000 }, { extra: side }),
      assistantRecord('msg_bad', [{ type: 'tool_use', name: 'Bash', input: {} }], { extra: side }),   // no id
      userRecord([{ type: 'tool_result', content: 'no id' }], { extra: side }),
    ]) {
      expect(() => applyAgentRecord(f, junk)).not.toThrow();
    }
    expect(view(f, 1)).toEqual(before);
  });
});

describe('previews', () => {
  it('Edit: hunks from the input (the desktop injects its line diff), with the totals', () => {
    const myers: StringDiff = () => [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' export function nextRepeat(day: Day) {', '-  return day;', '+  return addDays(day, 7);', ' }'] }];
    const f = fold([prompt(0), call(1, 'toolu_e', 'Edit', {
      file_path: `${CWD}/src/lib/repeat.ts`, old_string: 'export function nextRepeat(day: Day) {\n  return day;\n}',
      new_string: 'export function nextRepeat(day: Day) {\n  return addDays(day, 7);\n}',
    })], { stringDiff: myers });
    expect(view(f, 2).current).toMatchObject({ text: 'edit lib/repeat.ts', target: 'src/lib/repeat.ts' });
    expect(previewOf(f, 'edit')).toEqual({
      kind: 'edit', path: 'src/lib/repeat.ts', additions: 1, deletions: 1,
      hunks: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' export function nextRepeat(day: Day) {', '-  return day;', '+  return addDays(day, 7);', ' }'] }],
    });
    // Without an injected diff, the whole block is replaced (tools.replacementDiff) — never a crash.
    const g = fold([prompt(0), call(1, 'toolu_e', 'Edit', { file_path: `${CWD}/a.ts`, old_string: 'a\nb', new_string: 'a\nc' })]);
    expect(previewOf(g, 'edit')).toMatchObject({ additions: 2, deletions: 2 });
  });

  it('Write and MultiEdit, and a large change is capped with its totals intact', () => {
    const content = Array.from({ length: 80 }, (_, i) => `line ${i} ${'x'.repeat(i === 3 ? PREVIEW_LINE_CHARS + 50 : 5)}`).join('\n');
    const f = fold([prompt(0), call(1, 'toolu_w', 'Write', { file_path: `${CWD}/src/sync/migration.test.ts`, content })]);
    const p = previewOf(f, 'edit');
    expect(p).toMatchObject({ path: 'src/sync/migration.test.ts', additions: 80, deletions: 0, truncated: true });
    expect(p.hunks).toHaveLength(1);
    expect(p.hunks[0]!.lines).toHaveLength(PREVIEW_MAX_LINES);
    expect(p.hunks[0]!.newLines).toBe(PREVIEW_MAX_LINES);   // counts follow the kept lines
    expect(p.hunks[0]!.lines[3]!.length).toBe(PREVIEW_LINE_CHARS);
    expect(p.hunks[0]!.lines[3]!.endsWith('…')).toBe(true);

    const m = fold([prompt(0), call(1, 'toolu_m', 'MultiEdit', {
      file_path: `${CWD}/src/a.ts`, edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }],
    })]);
    expect(previewOf(m, 'edit')).toMatchObject({ additions: 2, deletions: 2 });
    expect(previewOf(m, 'edit').hunks).toHaveLength(2);
  });

  it('Edit: a structuredPatch in the result wins over the input (real line numbers)', () => {
    const f = fold([
      prompt(0),
      call(1, 'toolu_e', 'Edit', { file_path: `${CWD}/a.ts`, old_string: 'x', new_string: 'y' }),
      result(2, 'toolu_e', 'The file has been updated.', { extra: { toolUseResult: { filePath: `${CWD}/a.ts`, structuredPatch: [{ oldStart: 40, oldLines: 1, newStart: 40, newLines: 1, lines: ['-x', '+y'] }] } } }),
    ]);
    expect(previewOf(f, 'edit').hunks[0]).toMatchObject({ oldStart: 40, newStart: 40 });
  });

  it('Bash: the command capped to a few lines, and the tail of a long output', () => {
    const output = Array.from({ length: 40 }, (_, i) => `row ${i}`).join('\n');
    const f = fold([
      prompt(0),
      call(1, 'toolu_b', 'Bash', { command: 'for f in a b c d e f; do\n  echo $f\ndone\nexit 0\necho never\n' }),
      result(2, 'toolu_b', `${ESC_COLOR}${output}\n\n`),
    ]);
    const p = previewOf(f, 'bash');
    expect(p.command.split('\n')).toHaveLength(4);
    expect(p.outputLines).toBe(40);
    expect(p.output!.split('\n')).toHaveLength(PREVIEW_OUTPUT_LINES);
    expect(p.output!.split('\n').at(-1)).toBe('row 39');
    expect(p.output!.split('\n')[0]).toBe(`row ${40 - PREVIEW_OUTPUT_LINES}`);
    expect(p.truncated).toBe(true);
    expect(p.test).toBeUndefined();
    // No output at all: nothing to show but the count.
    const g = fold([prompt(0), call(1, 'toolu_t', 'Bash', { command: 'npx tsc --noEmit' }), result(2, 'toolu_t', '')]);
    expect(previewOf(g, 'bash')).toEqual({ kind: 'bash', command: 'npx tsc --noEmit', outputLines: 0 });
  });

  it('Read: the requested range, then the range the result shows (tab or arrow numbering, or the structured file)', () => {
    const f = fold([prompt(0), call(1, 'toolu_r', 'Read', { file_path: `${CWD}/src/sync/queue.ts`, offset: 40, limit: 30 })]);
    expect(previewOf(f, 'read')).toEqual({ kind: 'read', path: 'src/sync/queue.ts', startLine: 40, endLine: 69 });
    applyAgentRecord(f, result(2, 'toolu_r', '    40\texport const queue = {\n    41\t  push() {},\n    42\t};'));
    expect(previewOf(f, 'read')).toEqual({ kind: 'read', path: 'src/sync/queue.ts', startLine: 40, endLine: 42 });

    const g = fold([prompt(0), call(1, 'toolu_r', 'Read', { file_path: `${CWD}/a.ts` }), result(2, 'toolu_r', '     1→one\n     2→two')]);
    expect(previewOf(g, 'read')).toEqual({ kind: 'read', path: 'a.ts', startLine: 1, endLine: 2 });

    const h = fold([prompt(0), call(1, 'toolu_r', 'Read', { file_path: `${CWD}/a.ts` }),
      result(2, 'toolu_r', '...', { extra: { toolUseResult: { type: 'text', file: { filePath: `${CWD}/a.ts`, startLine: 1, numLines: 142, totalLines: 300 } } } })]);
    expect(previewOf(h, 'read')).toEqual({ kind: 'read', path: 'a.ts', startLine: 1, endLine: 142, totalLines: 300 });
  });

  it('Grep and Glob: the pattern, then the count in the transcript\'s own words and the first result lines', () => {
    const files = Array.from({ length: PREVIEW_RESULT_LINES + 3 }, (_, i) => `${CWD}/src/f${i}.ts`).join('\n');
    const f = fold([
      prompt(0),
      call(1, 'toolu_g', 'Grep', { pattern: 'syncAvailability', path: `${CWD}/src`, glob: '*.ts', output_mode: 'files_with_matches' }),
    ]);
    expect(previewOf(f, 'search')).toEqual({ kind: 'search', tool: 'Grep', pattern: 'syncAvailability', glob: '*.ts', path: 'src' });
    applyAgentRecord(f, result(2, 'toolu_g', `Found ${PREVIEW_RESULT_LINES + 3} files\n${files}`));
    const p = previewOf(f, 'search');
    expect(p.meta).toBe(`${PREVIEW_RESULT_LINES + 3} files`);
    expect(p.lines).toHaveLength(PREVIEW_RESULT_LINES);
    expect(p.lines![0]).toBe('src/f0.ts');
    expect(p.truncated).toBe(true);

    const g = fold([prompt(0), call(1, 'toolu_gl', 'Glob', { pattern: 'src/**/*.test.ts' }), result(2, 'toolu_gl', 'No files found')]);
    expect(previewOf(g, 'search')).toEqual({ kind: 'search', tool: 'Glob', pattern: 'src/**/*.test.ts', meta: '0 files' });
  });

  it('other tools have a target and a text but no preview', () => {
    const f = fold([prompt(0), call(1, 'toolu_f', 'WebFetch', { url: 'https://docs.example.com/guide', prompt: 'Summarise' })]);
    expect(view(f, 2).current).toMatchObject({ tool: 'WebFetch', target: 'docs.example.com/guide', text: 'fetch docs.example.com' });
    expect(view(f, 2).current?.preview).toBeUndefined();
  });
});

describe('views', () => {
  it('are copies: changing one never changes the fold', () => {
    const f = fold([prompt(0), call(1, 'toolu_1', 'Bash', { command: 'ls' })]);
    const v = view(f, 2);
    v.recent[0]!.status = 'ok';
    v.current!.target = 'changed';
    expect(view(f, 2).recent[0]!.status).toBe('running');
    expect(view(f, 2).current!.target).toBe('ls');
  });
});

const ESC_COLOR = '\x1b[32m';
