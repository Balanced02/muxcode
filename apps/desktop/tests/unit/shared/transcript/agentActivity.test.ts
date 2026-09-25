// The per-agent activity fold (shared/transcript/agentActivity.ts) over real-shaped sub-agent records (TF 5.8: the main chain-record
// shape with isSidechain:true and the agentId on every record; one assistant record per content block; no toolUseResult). Placeholder
// data only (/Users/alex/Projects/harbor).
import { describe, expect, it } from 'vitest';
import {
  AGENT_IDLE_MS, AGENT_RECENT_MAX, PREVIEW_LINE_CHARS, PREVIEW_MAX_LINES, PREVIEW_OUTPUT_LINES, PREVIEW_RESULT_LINES,
  READ_CONTEXT_BEFORE, READ_WINDOW_LINES, WEB_PROMPT_CHARS, WEB_RESULT_CHARS, WEB_RESULT_LINES, WEB_URL_MAX, WEBSEARCH_DOMAINS_MAX,
  WEBSEARCH_RESULTS_MAX, WEBSEARCH_TITLE_CHARS, WEBSEARCH_URL_CHARS,
  agentActivityView, applyAgentRecord, createAgentActivityFold, readWindowRange, type AgentActivityFold, type AgentToolPreview,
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
    expect(previewOf(f, 'search')).toEqual({ kind: 'search', tool: 'Grep', pattern: 'syncAvailability', glob: '*.ts', path: 'src', mode: 'files_with_matches' });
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
    const f = fold([prompt(0), call(1, 'toolu_f', 'mcp__linear__get_issue', { id: 'HAR-12' })]);
    expect(view(f, 2).current).toMatchObject({ tool: 'mcp__linear__get_issue' });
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

// ---------------------------------------------------------------------------------------------------------------------
// §5.8f monitor previews: WebFetch, WebSearch (TF 5.16 result texts), Grep's mode, the read window

describe('WebFetch previews (TF 5.16)', () => {
  const fetchCall = (input: unknown) => fold([prompt(0), call(1, 'toolu_wf', 'WebFetch', input)]);

  it('while running: the url, its domain without www., the lock, the prompt on one line', () => {
    const f = fetchCall({ url: ' https://www.docs.example.com/berths?len=12#rates ', prompt: 'What does a 12 m berth\n  cost per night?' });
    expect(previewOf(f, 'web')).toEqual({
      kind: 'web', url: 'https://www.docs.example.com/berths?len=12#rates', domain: 'docs.example.com', secure: true,
      prompt: 'What does a 12 m berth cost per night?',
    });
    expect(view(f, 2).current).toMatchObject({ tool: 'WebFetch', status: 'running' });
    expect(view(fetchCall({ url: 'https://docs.example.com/guide' }), 2).current?.text).toBe('fetch docs.example.com');

    const http = previewOf(fetchCall({ url: 'http://example.org/fees' }), 'web');
    expect(http).toEqual({ kind: 'web', url: 'http://example.org/fees', domain: 'example.org', secure: false });
    // Not a URL: kept as given, no domain; no prompt at all when there is none.
    expect(previewOf(fetchCall({ url: 'not a url', prompt: '   ' }), 'web')).toEqual({ kind: 'web', url: 'not a url', domain: '', secure: false });
    expect(previewOf(fetchCall({}), 'web')).toEqual({ kind: 'web', url: '', domain: '', secure: false });
  });

  it('caps the url and the prompt', () => {
    const p = previewOf(fetchCall({ url: `https://example.com/${'a'.repeat(WEB_URL_MAX * 2)}`, prompt: 'p'.repeat(WEB_PROMPT_CHARS * 2) }), 'web');
    expect(p.url).toHaveLength(WEB_URL_MAX);
    expect(p.url.endsWith('…')).toBe(true);
    expect(p.domain).toBe('example.com');
    expect(p.prompt).toHaveLength(WEB_PROMPT_CHARS);
  });

  it('once the result lands: the model\'s markdown as plain text', () => {
    const f = fetchCall({ url: 'https://example.com/berths', prompt: 'Price?' });
    applyAgentRecord(f, result(3, 'toolu_wf', [
      '# Berth prices', '', 'A **12 m berth** costs 42 per night in high season.', '', '', '', '- Low season: 30 per night',
      '* Power hook-up __included__', '+ See [the rate card](https://example.com/rates) and `RATES.md`', '```', 'code line', '```',
      '![a harbour](https://example.com/h.png)',
    ].join('\n')));
    const p = previewOf(f, 'web');
    expect(p.result).toBe([
      'Berth prices', '', 'A 12 m berth costs 42 per night in high season.', '', '• Low season: 30 per night', '• Power hook-up included',
      '• See the rate card and RATES.md', 'code line', 'a harbour',
    ].join('\n'));
    expect(p.truncated).toBeUndefined();
    expect(p.status).toBeUndefined();
    expect(view(f, 4).state).toBe('thinking');
  });

  it('keeps WEB_RESULT_LINES lines of PREVIEW_LINE_CHARS, WEB_RESULT_CHARS in all', () => {
    const many = fetchCall({ url: 'https://example.com' });
    applyAgentRecord(many, result(2, 'toolu_wf', Array.from({ length: WEB_RESULT_LINES + 5 }, (_, i) => `line ${i + 1}`).join('\n')));
    const p = previewOf(many, 'web');
    expect(p.result!.split('\n')).toHaveLength(WEB_RESULT_LINES);
    expect(p.truncated).toBe(true);

    const wide = fetchCall({ url: 'https://example.com' });
    applyAgentRecord(wide, result(2, 'toolu_wf', 'w'.repeat(PREVIEW_LINE_CHARS + 10)));
    expect(previewOf(wide, 'web').result).toHaveLength(PREVIEW_LINE_CHARS);
    expect(previewOf(wide, 'web').truncated).toBe(true);

    const long = fetchCall({ url: 'https://example.com' });
    applyAgentRecord(long, result(2, 'toolu_wf', Array.from({ length: 12 }, () => 'x'.repeat(150)).join('\n')));
    expect(previewOf(long, 'web').result).toHaveLength(WEB_RESULT_CHARS);
    expect(previewOf(long, 'web').truncated).toBe(true);

    const empty = fetchCall({ url: 'https://example.com' });
    applyAgentRecord(empty, result(2, 'toolu_wf', '  \n'));
    expect(previewOf(empty, 'web').result).toBe('');
  });

  it('reads the HTTP status: the structured code, the CLI\'s error text, a redirect\'s status and host', () => {
    const structured = fetchCall({ url: 'https://example.com' });
    applyAgentRecord(structured, result(2, 'toolu_wf', 'ignored', {
      extra: { toolUseResult: { bytes: 1200, code: 200, codeText: 'OK', result: 'The page lists **three** rates.', durationMs: 900, url: 'https://example.com' } },
    }));
    expect(previewOf(structured, 'web')).toMatchObject({ status: 200, result: 'The page lists three rates.' });

    const missing = fetchCall({ url: 'https://example.com/gone' });
    applyAgentRecord(missing, result(2, 'toolu_wf', 'The server returned HTTP 404 Not Found.\n\nThe response body was not retrieved. Check the URL.'));
    expect(previewOf(missing, 'web')).toMatchObject({ status: 404 });
    expect(previewOf(missing, 'web').result!.startsWith('The server returned HTTP 404 Not Found.')).toBe(true);

    const moved = fetchCall({ url: 'https://example.com/old' });
    applyAgentRecord(moved, result(2, 'toolu_wf', [
      'REDIRECT DETECTED: The URL redirects to a location that was not fetched automatically.', '',
      'Original URL: https://example.com/old',
      'Redirect URL (from the server\'s Location header — server-supplied, not verified): https://www.example.net/new',
      'Status: 301 Moved Permanently',
    ].join('\n')));
    expect(previewOf(moved, 'web')).toMatchObject({ status: 301, redirect: 'example.net' });

    const withheld = fetchCall({ url: 'https://example.com/old' });
    applyAgentRecord(withheld, result(2, 'toolu_wf', 'REDIRECT DETECTED: The URL redirects elsewhere.\nRedirect URL: (withheld for safety)\nStatus: 302 Found'));
    expect(previewOf(withheld, 'web').status).toBe(302);
    expect(previewOf(withheld, 'web').redirect).toBeUndefined();

    // A "Status:" line outside a redirect report, or a code out of range, is no status.
    const plain = fetchCall({ url: 'https://example.com' });
    applyAgentRecord(plain, result(2, 'toolu_wf', 'Status: 500 of the fleet is docked.'));
    expect(previewOf(plain, 'web').status).toBeUndefined();
    const odd = fetchCall({ url: 'https://example.com' });
    applyAgentRecord(odd, result(2, 'toolu_wf', 'x', { extra: { toolUseResult: { code: 999, result: 'x' } } }));
    expect(previewOf(odd, 'web').status).toBeUndefined();
  });

  it('an error keeps its text without the tags; a denied call has no result', () => {
    const failed = fetchCall({ url: 'http://192.168.1.1/admin', prompt: 'Read the router page.' });
    applyAgentRecord(failed, result(2, 'toolu_wf', '<tool_use_error>Could not fetch http://192.168.1.1/admin</tool_use_error>', { isError: true }));
    expect(view(failed, 3).current?.status).toBe('error');
    expect(previewOf(failed, 'web')).toEqual({
      kind: 'web', url: 'http://192.168.1.1/admin', domain: '192.168.1.1', secure: false, prompt: 'Read the router page.',
      result: 'Could not fetch http://192.168.1.1/admin',
    });

    const denied = fetchCall({ url: 'https://example.com/x', prompt: 'Read it' });
    applyAgentRecord(denied, result(2, 'toolu_wf', "The user doesn't want to proceed with this tool use.", { isError: true }));
    expect(view(denied, 3).current?.status).toBe('denied');
    expect(previewOf(denied, 'web')).toEqual({ kind: 'web', url: 'https://example.com/x', domain: 'example.com', secure: true, prompt: 'Read it' });
  });
});

describe('WebSearch previews (TF 5.16)', () => {
  const searchCall = (input: unknown) => fold([prompt(0), call(1, 'toolu_ws', 'WebSearch', input)]);
  const links = (list: unknown[]) => `Links: ${JSON.stringify(list)}`;
  const cliText = (query: string, ...entries: string[]) =>
    `Web search results for query: "${query}"\n\n${entries.map((e) => `${e}\n\n`).join('')}\nREMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.`;

  it('while running: the query and the domain lists, capped', () => {
    const f = searchCall({ query: 'harbor  berth\npricing', allowed_domains: ['example.com', 3, '', 'x'.repeat(150), ...Array.from({ length: 10 }, (_, i) => `d${i}.example.com`)] });
    const p = previewOf(f, 'websearch');
    expect(p.query).toBe('harbor berth pricing');
    expect(p.allowedDomains).toHaveLength(WEBSEARCH_DOMAINS_MAX);
    expect(p.allowedDomains!.slice(0, 2)).toEqual(['example.com', `${'x'.repeat(99)}…`]);
    expect(p.blockedDomains).toBeUndefined();
    expect(p.results).toBeUndefined();
    expect(previewOf(searchCall({ query: 'q', blocked_domains: ['spam.example'] }), 'websearch')).toEqual({ kind: 'websearch', query: 'q', blockedDomains: ['spam.example'] });
  });

  it('reads the CLI\'s text: one or two Links blocks, in order, deduped by url, http(s) only', () => {
    const one = searchCall({ query: 'harbor berth pricing' });
    applyAgentRecord(one, result(2, 'toolu_ws', cliText('harbor berth pricing',
      links([{ title: 'Berth pricing guide', url: 'https://docs.example.com/berths' }, { title: 'Harbor fees', url: 'https://example.org/fees' },
        { title: 'Marina rates', url: 'https://www.example.net/rates' }]),
      'The berth pricing guide lists nightly rates by length.')));
    expect(previewOf(one, 'websearch')).toEqual({
      kind: 'websearch', query: 'harbor berth pricing', count: 3,
      results: [
        { title: 'Berth pricing guide', url: 'https://docs.example.com/berths', domain: 'docs.example.com' },
        { title: 'Harbor fees', url: 'https://example.org/fees', domain: 'example.org' },
        { title: 'Marina rates', url: 'https://www.example.net/rates', domain: 'example.net' },
      ],
    });

    const two = searchCall({ query: 'q' });
    applyAgentRecord(two, result(2, 'toolu_ws', cliText('q',
      links([{ title: 'A', url: 'https://a.example.com/' }, { title: 'Bad', url: 'javascript:alert(1)' }, { title: 'File', url: 'file:///etc/hosts' }]),
      'Some commentary.',
      links([{ title: 'A again', url: 'https://a.example.com/' }, { title: '', url: 'http://b.example.com/x' }, { title: 'No url' }]),
      'No links found.')));
    expect(previewOf(two, 'websearch').results).toEqual([
      { title: 'A', url: 'https://a.example.com/', domain: 'a.example.com' },
      { title: 'b.example.com', url: 'http://b.example.com/x', domain: 'b.example.com' },
    ]);
    expect(previewOf(two, 'websearch').count).toBe(2);
  });

  it('falls back to the title/url pairs of a Links line that does not parse (cut short)', () => {
    const f = searchCall({ query: 'q' });
    const full = JSON.stringify([{ title: 'Quote \\"in\\" title', url: 'https://example.com/a' }, { title: 'Second', url: 'https://example.com/b' }]);
    applyAgentRecord(f, result(2, 'toolu_ws', cliText('q', `Links: ${full.slice(0, -40)}`)));
    expect(previewOf(f, 'websearch').results).toEqual([{ title: 'Quote \\"in\\" title', url: 'https://example.com/a', domain: 'example.com' }]);
  });

  it('prefers the structured results (string entries are commentary)', () => {
    const f = searchCall({ query: 'q' });
    applyAgentRecord(f, result(2, 'toolu_ws', 'Links: [{"title":"From text","url":"https://text.example.com/"}]', {
      extra: { toolUseResult: { query: 'q', durationSeconds: 1.2, results: [
        'Some commentary.',
        { tool_use_id: 'srvtoolu_1', content: [{ title: 'One', url: 'https://one.example.com/' }, { title: 'Two', url: 'https://two.example.com/' }] },
        { tool_use_id: 'srvtoolu_2', content: [{ title: 'Three', url: 'https://three.example.com/' }] },
      ] } },
    }));
    expect(previewOf(f, 'websearch').results!.map((r) => r.title)).toEqual(['One', 'Two', 'Three']);
  });

  it(`keeps ${WEBSEARCH_RESULTS_MAX} results with the full count, and caps titles and urls`, () => {
    const f = searchCall({ query: 'q' });
    const list = Array.from({ length: WEBSEARCH_RESULTS_MAX + 4 }, (_, i) => ({ title: `T${i}`, url: `https://e${i}.example.com/` }));
    list[0] = { title: 'T'.repeat(WEBSEARCH_TITLE_CHARS + 20), url: `https://e0.example.com/${'p'.repeat(WEBSEARCH_URL_CHARS)}` };
    applyAgentRecord(f, result(2, 'toolu_ws', cliText('q', links(list))));
    const p = previewOf(f, 'websearch');
    expect(p.results).toHaveLength(WEBSEARCH_RESULTS_MAX);
    expect(p.count).toBe(WEBSEARCH_RESULTS_MAX + 4);
    expect(p.truncated).toBe(true);
    expect(p.results![0]!.title).toHaveLength(WEBSEARCH_TITLE_CHARS);
    expect(p.results![0]!.url).toHaveLength(WEBSEARCH_URL_CHARS);
  });

  it('no links: an empty list; an error or a denial: none at all', () => {
    const none = searchCall({ query: 'q' });
    applyAgentRecord(none, result(2, 'toolu_ws', cliText('q', 'No links found.')));
    expect(previewOf(none, 'websearch')).toEqual({ kind: 'websearch', query: 'q', results: [], count: 0 });
    const failed = searchCall({ query: 'q' });
    applyAgentRecord(failed, result(2, 'toolu_ws', '<tool_use_error>Search failed</tool_use_error>', { isError: true }));
    expect(previewOf(failed, 'websearch')).toEqual({ kind: 'websearch', query: 'q' });
  });
});

describe('Grep mode and the read window', () => {
  it('Grep carries the output_mode it asked for (Glob never does)', () => {
    for (const mode of ['content', 'files_with_matches', 'count'] as const) {
      expect(previewOf(fold([prompt(0), call(1, 'toolu_g', 'Grep', { pattern: 'x', output_mode: mode })]), 'search').mode).toBe(mode);
    }
    expect(previewOf(fold([prompt(0), call(1, 'toolu_g', 'Grep', { pattern: 'x', output_mode: 'lines' })]), 'search').mode).toBeUndefined();
    expect(previewOf(fold([prompt(0), call(1, 'toolu_g', 'Glob', { pattern: 'x', output_mode: 'content' })]), 'search').mode).toBeUndefined();
  });

  it(`Grep and Glob keep ${PREVIEW_RESULT_LINES} result lines`, () => {
    expect(PREVIEW_RESULT_LINES).toBe(16);
  });

  it('readWindowRange: from a few lines above the range for READ_WINDOW_LINES, clamped to the file', () => {
    expect(READ_CONTEXT_BEFORE).toBe(3);
    expect(readWindowRange(undefined, 100)).toEqual({ first: 1, last: READ_WINDOW_LINES });
    expect(readWindowRange(1, 100)).toEqual({ first: 1, last: 40 });
    expect(readWindowRange(2, 100)).toEqual({ first: 1, last: 40 });
    expect(readWindowRange(3, 100)).toEqual({ first: 1, last: 40 });
    expect(readWindowRange(4, 100)).toEqual({ first: 1, last: 40 });
    expect(readWindowRange(5, 100)).toEqual({ first: 2, last: 41 });
    expect(readWindowRange(50, 100)).toEqual({ first: 47, last: 86 });
    // Near the end the window starts higher, so it is still full; a short file is shown whole.
    expect(readWindowRange(90, 100)).toEqual({ first: 61, last: 100 });
    expect(readWindowRange(62, 100)).toEqual({ first: 59, last: 98 });
    expect(readWindowRange(6, 10)).toEqual({ first: 1, last: 10 });
    expect(readWindowRange(6, 8)).toEqual({ first: 1, last: 8 });
    expect(readWindowRange(undefined, 0)).toEqual({ first: 1, last: 0 });   // empty: last < first
    expect(readWindowRange(0, 5)).toEqual({ first: 1, last: 5 });
  });

  it('a worst-case web or web-search preview stays small: activity events are broadcast to every window (and a watching phone)', () => {
    const long = (c: string, n: number) => c.repeat(n);
    const web = fold([
      prompt(0), call(1, 'toolu_wf', 'WebFetch', { url: `https://example.com/${long('a', 20_000)}`, prompt: long('p', 20_000) }),
      result(2, 'toolu_wf', Array.from({ length: 200 }, (_, i) => `${i} ${long('r', 2_000)}`).join('\n')),
    ]);
    const webSize = JSON.stringify(previewOf(web, 'web')).length;
    expect(webSize).toBeLessThan(4_600);
    const hits = Array.from({ length: 200 }, (_, i) => ({ title: long('t', 5_000), url: `https://h${i}.example.com/${long('u', 5_000)}` }));
    const search = fold([
      prompt(0),
      call(1, 'toolu_ws', 'WebSearch', { query: long('q', 20_000), allowed_domains: Array.from({ length: 50 }, (_, i) => `${long('d', 500)}${i}.example.com`) }),
      result(2, 'toolu_ws', `Web search results for query: "q"\n\nLinks: ${JSON.stringify(hits)}\n\n`),
    ]);
    const searchSize = JSON.stringify(previewOf(search, 'websearch')).length;
    expect(searchSize).toBeLessThan(7_000);
  });

  it('the fold never holds a page picture or a file\'s lines', () => {
    const f = fold([
      prompt(0), call(1, 'toolu_wf', 'WebFetch', { url: 'https://example.com', prompt: 'p' }), result(2, 'toolu_wf', 'ok'),
    ]);
    expect(previewOf(f, 'web')).not.toHaveProperty('snapshot');
    const g = fold([prompt(0), call(1, 'toolu_r', 'Read', { file_path: `${CWD}/src/a.ts` }), result(2, 'toolu_r', '     1\tone')]);
    expect(previewOf(g, 'read')).not.toHaveProperty('content');
  });
});
