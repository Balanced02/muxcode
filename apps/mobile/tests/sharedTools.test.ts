// The tools extraction (docs/REMOTE.md §7): the phone describes a tool row in the desktop's own words, out of
// `@shared/transcript/tools` rather than a copy of it.
//
// The renderer's own tests (apps/desktop/tests/unit/renderer/session) cover the same module through its re-export, with the npm
// `diff` package injected. What these assert is the half the phone actually runs: the shared wording, and the dependency-free
// line diff that stands in when a structured patch did not survive the wire.

import { beforeEach, describe, expect, it } from 'vitest';

import { CHROME_TOOL_PREFIX } from '@shared/chrome';
import { plural, timeAgo } from '@shared/format';
import {
  bashOutput,
  editHunks,
  hunksToPatch,
  patchStats,
  replacementDiff,
  toolErrorLine,
  toolMeta,
  toolTarget,
  toolVerb,
} from '@shared/transcript/tools';

import { resetIds, result, tool } from './fixtures';

beforeEach(resetIds);

const CWD = '/Users/alex/Projects/harbor';

/** A newline and the two control characters, built rather than written, so the source of this file stays printable. */
const BREAK = '\n';
const ESC = String.fromCharCode(0x1b);
const CARRIAGE = String.fromCharCode(0x0d);


describe('the verb and the target', () => {
  it('names the tool and what it acts on, cwd-relative', () => {
    expect(toolVerb(tool('Read', {}))).toBe('Read');
    expect(toolTarget(tool('Read', { file_path: `${CWD}/src/screens/CarerHome.tsx` }), CWD)).toBe('src/screens/CarerHome.tsx');
    expect(toolTarget(tool('Bash', { command: 'npm test -- CarerHome' + BREAK + 'second line' }))).toBe('npm test -- CarerHome');
    expect(toolTarget(tool('Grep', { pattern: 'useEffect', glob: '*.tsx' }))).toBe('useEffect  *.tsx');
    expect(toolTarget(tool('WebFetch', { url: 'https://example.com/pricing' }))).toBe('example.com/pricing');
  });

  it('keeps the MCP and browser vocabulary', () => {
    expect(toolVerb(tool('mcp__linear__get_issue', {}))).toBe('linear');
    expect(toolVerb(tool(`${CHROME_TOOL_PREFIX}computer`, {}))).toBe('Chrome');
    expect(toolTarget(tool(`${CHROME_TOOL_PREFIX}computer`, { action: 'left_click', coordinate: [412, 318] }))).toBe('click (412, 318)');
  });

  it('is the same string the phone will show: nothing here is mobile-specific', () => {
    // A path outside the session folder stays absolute, on both clients, because shortening it would hide where it went.
    expect(toolTarget(tool('Read', { file_path: '/etc/hosts' }), CWD)).toBe('/etc/hosts');
  });
});

describe('the meta column', () => {
  it('counts what each tool counts', () => {
    expect(toolMeta(tool('Read', {}, { result: result('142 lines') }))).toEqual({ text: '142 lines' });
    expect(toolMeta(tool('Grep', {}, { result: result('', { structured: { numMatches: 3 } }) }))).toEqual({ text: '3 matches' });
    expect(toolMeta(tool('Bash', {}, { result: result('one' + BREAK + 'two') }))).toEqual({ text: '2 lines' });
    expect(toolMeta(tool('Bash', {}, { result: result('') }))).toEqual({ text: 'no output' });
    expect(toolMeta(tool('Read', {}, { status: 'running' }))).toEqual({});
    expect(toolMeta(tool('Read', {}, { status: 'denied' }))).toEqual({ text: 'denied' });
  });

  it('counts an edit from the hunks it is given, so a row and its diff card never disagree', () => {
    const edit = tool('Edit', { file_path: 'a.ts', old_string: 'one' + BREAK + 'two', new_string: 'one' + BREAK + 'three' }, {
      result: result('ok', { structured: { structuredPatch: [{ oldStart: 1, newStart: 1, lines: [' one', '-two', '+three'] }] } }),
    });
    const hunks = editHunks(edit);
    expect(patchStats(hunks)).toEqual({ additions: 1, deletions: 1 });
    expect(toolMeta(edit, { hunks })).toEqual({ additions: 1, deletions: 1 });
    expect(toolMeta(edit)).toEqual({ additions: 1, deletions: 1 });
  });

  it('counts subagent calls only when it is told how many', () => {
    const agent = tool('Task', { description: 'Review the diff' });
    expect(toolMeta(agent)).toEqual({});
    expect(toolMeta(agent, { childCount: 4 })).toEqual({ text: '4 tool uses' });
  });
});

describe('the dependency-free line diff', () => {
  it('is what the phone gets when the Mac trimmed the structured result away', () => {
    const edit = tool('Edit', { file_path: 'a.ts', old_string: 'one' + BREAK + 'two', new_string: 'one' + BREAK + 'three' }, { result: result('ok') });
    const hunks = editHunks(edit);
    // A whole-block replacement: every old line out, every new line in. The same shape the renderer already falls back to.
    expect(hunksToPatch(hunks)).toBe(['@@ -1,2 +1,2 @@', '-one', '-two', '+one', '+three'].join(BREAK));
    expect(patchStats(hunks)).toEqual({ additions: 2, deletions: 2 });
  });

  it('reports no change for identical text, whatever the trailing newline', () => {
    expect(replacementDiff('a' + BREAK, 'a')).toEqual([]);
    expect(replacementDiff('', '')).toEqual([]);
  });

  it('treats a new file as all additions', () => {
    const write = tool('Write', { file_path: 'a.ts', content: 'one' + BREAK + 'two' + BREAK }, { result: result('ok') });
    expect(patchStats(editHunks(write))).toEqual({ additions: 2, deletions: 0 });
  });
});

describe('output and errors', () => {
  it('strips ANSI and redrawn lines from Bash output, and caches per item', () => {
    const noisy = `${ESC}[32mok${ESC}[0m${BREAK}building…${CARRIAGE}done${BREAK}`;
    const bash = tool('Bash', { command: 'npm test' }, { result: result(noisy) });
    expect(bashOutput(bash)).toEqual({ text: 'ok' + BREAK + 'done', stderr: false });
    expect(bashOutput(bash)).toBe(bashOutput(bash));
  });

  it('shows a denial reason the owner typed, and swallows the CLI boilerplate', () => {
    expect(toolErrorLine(tool('Bash', {}, { status: 'denied', result: result("The user doesn't want to proceed with this tool use") }))).toBe('');
    expect(toolErrorLine(tool('Bash', {}, { status: 'denied', result: result('Not on the production database') }))).toBe('Not on the production database');
    expect(toolErrorLine(tool('Bash', {}, { status: 'error', result: result('<tool_use_error>command not found: pnpm</tool_use_error>') }))).toBe('command not found: pnpm');
  });
});

describe('the shared formatters', () => {
  it('are the ones the phone shows beside a session and under a turn', () => {
    expect(plural(1, 'line')).toBe('1 line');
    expect(plural(2, 'match', 'matches')).toBe('2 matches');
    expect(timeAgo(1_000, 1_000 + 18 * 60_000, 'short')).toBe('18m');
    expect(timeAgo(1_000, 1_000 + 18 * 60_000, 'long')).toBe('18 min ago');
  });
});
