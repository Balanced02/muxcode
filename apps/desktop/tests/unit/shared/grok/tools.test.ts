// @shared/grok/tools: a Grok tool call as Claude's canonical tool (docs/ARCHITECTURE.md §3 "ACP to ChatItem"; grok design D5). Names
// and parameter keys from TF 10.12's tool_definitions.json and capture; placeholders only.
import { describe, expect, it } from 'vitest';
import { GROK_TOOL_NAMES, grokResultView, grokToolName, grokToolView, normaliseGrokTool } from '@shared/grok/tools';
import type { AcpToolCall } from '@shared/transcript/acp';
import { bashOutput, editHunks, toolMeta, toolTarget, type ToolItem } from '@shared/transcript/tools';

const xai = (name: string, o: Record<string, unknown> = {}) => ({ 'x.ai/tool': { version: 1, name, kind: name, namespace: 'grok_build', label: name, read_only: false, ...o } });
/** A call as its first `tool_call` frame leaves it: the tool's own name as the title, the model's input (TF 10.12). */
const first = (name: string, rawInput: Record<string, unknown>, meta: Record<string, unknown> = {}): AcpToolCall => ({
  toolCallId: 'call-00000001-0', firstTitle: name, title: name, rawInput, _meta: xai(name, meta),
});
const card = (call: AcpToolCall, status: ToolItem['status'] = 'done'): ToolItem => {
  const v = grokToolView(call);
  return { kind: 'tool_use', id: 'acp:tool:x', toolUseId: call.toolCallId, name: v.name, input: v.input, status, ...(v.result ? { result: v.result } : {}), ts: 0, segmentIndex: 0 };
};

describe('normaliseGrokTool: the table', () => {
  it('pins write exactly: Write {file_path, content}, nothing else', () => {
    expect(normaliseGrokTool(first('write', { file_path: '/Users/alex/Projects/harbor/a.txt', content: 'KIWI\n' })))
      .toStrictEqual({ name: 'Write', input: { file_path: '/Users/alex/Projects/harbor/a.txt', content: 'KIWI\n' } });
    // After the update the input carries Grok's `variant` and the title reads "Write `<path>`": still exactly the same.
    expect(normaliseGrokTool({
      ...first('write', { variant: 'Write', file_path: '/Users/alex/Projects/harbor/a.txt', content: 'KIWI\n' }),
      title: 'Write `/Users/alex/Projects/harbor/a.txt`', kind: 'edit',
      content: [{ type: 'diff', path: '/Users/alex/Projects/harbor/a.txt', oldText: '', newText: 'KIWI\n' }],
    })).toStrictEqual({ name: 'Write', input: { file_path: '/Users/alex/Projects/harbor/a.txt', content: 'KIWI\n' } });
    expect(GROK_TOOL_NAMES.write).toBe('Write');
  });

  it.each([
    ['search_replace', { file_path: '/Users/alex/a.ts', old_string: 'a', new_string: 'b', replace_all: false }, 'Edit', { file_path: '/Users/alex/a.ts', old_string: 'a', new_string: 'b' }],
    ['search_replace', { file_path: '/Users/alex/a.ts', old_string: 'a', new_string: 'b', replace_all: true }, 'Edit', { file_path: '/Users/alex/a.ts', old_string: 'a', new_string: 'b', replace_all: true }],
    ['read_file', { target_file: '/Users/alex/a.ts', offset: 10, limit: 20, format: 'text' }, 'Read', { file_path: '/Users/alex/a.ts', offset: 10, limit: 20 }],
    ['grep', { pattern: 'useEffect', path: 'src', glob: '*.tsx', '-i': true, head_limit: 5 }, 'Grep', { pattern: 'useEffect', path: 'src', glob: '*.tsx', '-i': true, head_limit: 5 }],
    ['list_dir', { target_directory: '/Users/alex/Projects/harbor/src' }, 'Glob', { pattern: '/Users/alex/Projects/harbor/src' }],
    ['run_terminal_command', { command: 'npm test', block_until_ms: 30000, description: 'Run the tests' }, 'Bash', { command: 'npm test', description: 'Run the tests' }],
    ['run_terminal_command', { command: 'npm run dev', block_until_ms: 0 }, 'Bash', { command: 'npm run dev', run_in_background: true }],
    ['web_fetch', { url: 'https://example.com' }, 'WebFetch', { url: 'https://example.com' }],
    ['web_search', { query: 'tide tables' }, 'WebSearch', { query: 'tide tables' }],
    ['todo_write', { merge: false, todos: [{ id: '1', content: 'Plan', status: 'pending' }] }, 'TodoWrite', { todos: [{ id: '1', content: 'Plan', status: 'pending' }] }],
    // `merge` defaults to true (TF 10.12): only `false` is the whole list; the reducer folds a merge into it (acp.test.ts).
    ['todo_write', { todos: [{ id: '1', status: 'completed' }] }, 'TodoWrite', { todos: [{ id: '1', status: 'completed' }], merge: true }],
    ['todo_write', { merge: true, todos: [{ id: '1', status: 'completed' }] }, 'TodoWrite', { todos: [{ id: '1', status: 'completed' }], merge: true }],
    ['spawn_subagent', { prompt: 'Find the berth screen\nand report', description: 'Explore', background: true }, 'Agent', { description: 'Explore', prompt: 'Find the berth screen\nand report', run_in_background: true }],
    ['spawn_subagent', { prompt: 'Find the berth screen\nand report' }, 'Agent', { description: 'Find the berth screen', prompt: 'Find the berth screen\nand report' }],
  ])('%s → %s', (grok, rawInput, name, input) => {
    expect(normaliseGrokTool(first(grok, rawInput as Record<string, unknown>))).toStrictEqual({ name, input });
  });

  it('an edit without the model\'s strings comes from the diff: one detail is Edit, several are MultiEdit, else the whole texts', () => {
    const diff = (details?: unknown[]) => ({
      ...first('hashline_edit', { file_path: '/Users/alex/a.ts' }),
      content: [{ type: 'diff', path: '/Users/alex/a.ts', oldText: 'a\nb\n', newText: 'A\nB\n', ...(details ? { _meta: { details } } : {}) }],
    });
    expect(normaliseGrokTool(diff([{ old_string: 'a', new_string: 'A', old_line: 1 }]))).toEqual({ name: 'Edit', input: { file_path: '/Users/alex/a.ts', old_string: 'a', new_string: 'A' } });
    expect(normaliseGrokTool(diff([{ old_string: 'a', new_string: 'A' }, { old_string: 'b', new_string: 'B' }])))
      .toEqual({ name: 'MultiEdit', input: { file_path: '/Users/alex/a.ts', edits: [{ old_string: 'a', new_string: 'A' }, { old_string: 'b', new_string: 'B' }] } });
    expect(normaliseGrokTool(diff())).toEqual({ name: 'Edit', input: { file_path: '/Users/alex/a.ts', old_string: 'a\nb\n', new_string: 'A\nB\n' } });
  });

  it('an MCP server\'s tool is mcp__<server>__<tool>; an unknown tool passes through under its label, never a Claude tool\'s name', () => {
    expect(normaliseGrokTool(first('get_issue', { id: 'HAR-1' }, { namespace: 'linear' }))).toEqual({ name: 'mcp__linear__get_issue', input: { id: 'HAR-1' } });
    expect(normaliseGrokTool(first('linear__get_issue', { id: 'HAR-1' }))).toEqual({ name: 'mcp__linear__get_issue', input: { id: 'HAR-1' } });
    expect(normaliseGrokTool(first('monitor', { command: 'tail -f log', persistent: true }, { label: 'Monitor' }))).toEqual({ name: 'Monitor', input: { command: 'tail -f log', persistent: true } });
    expect(normaliseGrokTool(first('exit_plan_mode', {}, { label: 'ExitPlanMode' }))).toEqual({ name: 'exit_plan_mode', input: {} });
    expect(normaliseGrokTool(first('ask_user_question', { questions: [] }, { label: '' }))).toEqual({ name: 'ask_user_question', input: { questions: [] } });
  });

  it('a call that names no Grok tool: the first title, then the variant, then ACP\'s kind', () => {
    expect(grokToolName({ toolCallId: 'c', firstTitle: 'write' })).toBe('write');
    expect(grokToolName({ toolCallId: 'c', title: 'Execute `ls`', rawInput: { variant: 'Bash', command: 'ls' } })).toBe('run_terminal_command');
    expect(grokToolName({ toolCallId: 'c', firstTitle: 'Write `/a`' })).toBeUndefined();
    expect(normaliseGrokTool({ toolCallId: 'c', title: 'Run', kind: 'execute', rawInput: { command: 'ls' } })).toEqual({ name: 'Bash', input: { command: 'ls' } });
    expect(normaliseGrokTool({ toolCallId: 'c', title: 'Create', kind: 'edit', content: [{ type: 'diff', path: '/Users/alex/n.txt', oldText: null, newText: 'n' }] }))
      .toEqual({ name: 'Write', input: { file_path: '/Users/alex/n.txt', content: 'n' } });
    expect(normaliseGrokTool({ toolCallId: 'c', title: 'Fetch: https://example.com', kind: 'fetch', rawInput: { url: 'https://example.com' } })).toEqual({ name: 'WebFetch', input: { url: 'https://example.com' } });
    expect(normaliseGrokTool({ toolCallId: 'c', title: 'Think' })).toEqual({ name: 'Think', input: {} });
    expect(normaliseGrokTool({ toolCallId: 'c' })).toEqual({ name: 'Tool', input: {} });
  });
});

describe('grokResultView', () => {
  it('nothing while the call runs; the reason it never ran', () => {
    expect(grokResultView(first('write', { file_path: '/a', content: 'a' }))).toEqual({});
    expect(grokResultView({ ...first('write', {}), status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'User rejected the execution for tool `write`' } }], _meta: { ...xai('write'), toolNotRun: 'rejected' } }))
      .toEqual({ notRun: 'rejected', result: { text: 'User rejected the execution for tool `write`', isError: true } });
  });

  it('a completed write: the diff\'s old text is originalFile, so the Write card diffs against the file as it was (TF 10.12 shapes)', () => {
    const call: AcpToolCall = {
      ...first('write', { variant: 'Write', file_path: '/Users/alex/a.txt', content: 'new\n' }), status: 'completed',
      content: [{ type: 'diff', path: '/Users/alex/a.txt', oldText: 'old\n', newText: 'new\n', _meta: { details: [] } }],
      rawOutput: { type: 'SearchReplace', EditsApplied: { tool_output_for_prompt_concise: 'The file /Users/alex/a.txt has been updated.' } },
    };
    expect(grokResultView(call)).toEqual({ result: { text: 'The file /Users/alex/a.txt has been updated.', isError: false, structured: { type: 'update', filePath: '/Users/alex/a.txt', originalFile: 'old\n' } } });
    const item = card(call);
    expect(editHunks(item)).toEqual([{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] }]);
    expect(toolMeta(item)).toEqual({ additions: 1, deletions: 1 });
    expect(toolTarget(item, '/Users/alex')).toBe('a.txt');
  });

  it('a shell command: the output card\'s stdout, an error on a non-zero exit or a timeout', () => {
    const run = (rawOutput: Record<string, unknown>): AcpToolCall => ({ ...first('run_terminal_command', { command: 'npm test' }), status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '' } }], rawOutput: { type: 'Bash', ...rawOutput } });
    const ok = card(run({ output: 'PASS 12 tests\n', output_for_prompt: 'exit: 0\n', exit_code: 0, signal: null, timed_out: false }));
    expect(ok.result).toEqual({ text: 'PASS 12 tests\n', isError: false, structured: { stdout: 'PASS 12 tests\n', stderr: '', interrupted: false, exitCode: 0 } });
    expect(bashOutput(ok)).toEqual({ text: 'PASS 12 tests', stderr: false });
    expect(toolMeta(ok)).toEqual({ text: '1 line' });
    expect(grokResultView(run({ output: ['a\n', 'b\n'], exit_code: 1 })).result).toMatchObject({ text: 'a\nb\n', isError: true });
    expect(grokResultView(run({ output: [], output_for_prompt: 'exit: 0\n', exit_code: 0 })).result).toMatchObject({ text: 'exit: 0\n', isError: false, structured: { stdout: '' } });
    expect(grokResultView(run({ output: 'partial', timed_out: true })).result).toMatchObject({ isError: true, structured: { interrupted: true } });
  });

  it('a fetch or a read: the content\'s text', () => {
    expect(grokResultView({ ...first('web_fetch', { url: 'https://example.com' }), status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Example Domain' } }] }))
      .toEqual({ result: { text: 'Example Domain', isError: false } });
  });
});
