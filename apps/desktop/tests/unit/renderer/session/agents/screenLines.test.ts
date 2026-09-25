// A ScreenModel as monitor rows (DESIGN §6.1 "Agents view styles"): shared by the Graph's DOM monitors and the Office's canvas
// screens. Per kind, and never more rows than asked for. Also the edit preview → unified patch used by the panel's DiffView.
import { describe, expect, it } from 'vitest';
import { parseUnifiedPatch } from '@shared/diff';
import type { ScreenModel } from '../../../../../src/renderer/src/components/session/agents/agentsViewModel';
import { hunksToPatch } from '../../../../../src/renderer/src/components/session/agents/monitor/hunksToPatch';
import { screenLines } from '../../../../../src/renderer/src/components/session/agents/monitor/screenLines';

const NOW = 1_800_000_000_000;

describe('screenLines', () => {
  it('edit: the last hunk, numbered, windowed from just before its first change; footer with counts and the hunk', () => {
    const m: ScreenModel = {
      kind: 'edit', path: 'src/berths/schedule.ts', additions: 3, deletions: 1, truncated: false, running: true,
      hunks: [
        { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-x', '+y'] },
        { oldStart: 30, oldLines: 5, newStart: 30, newLines: 7, lines: [' a', ' b', ' c', '-d', '+e', '+f', '+g', ' h'] },
      ],
    };
    const s = screenLines(m, 5, NOW);
    expect(s.bar).toEqual({ icon: 'edit', title: 'src/berths/schedule.ts' });
    expect(s.rows).toEqual([
      { kind: 'ctx', no: 32, text: 'c' },
      { kind: 'del', no: 33, text: 'd' },
      { kind: 'add', no: 33, text: 'e' },
      { kind: 'add', no: 34, text: 'f' },
      { kind: 'add', no: 35, text: 'g' },
    ]);
    expect(s.footer).toBe('Edit schedule.ts · +3 −1 · hunk 2 of 2');
    expect(screenLines(m, 20, NOW).rows).toHaveLength(8);
  });

  it('bash: the command, the output tail, a coloured test line, and a running clock', () => {
    const m: ScreenModel = {
      kind: 'bash', command: 'npm test -- berths', output: 'line 1\nline 2\nline 3\nline 4\n', outputLines: 40, stderr: false, running: false, at: NOW - 12_000,
      test: { framework: 'vitest', passed: 14, failed: 1 },
    };
    const s = screenLines(m, 4, NOW);
    expect(s.rows).toEqual([
      { kind: 'cmd', text: '$ npm test -- berths' },
      { kind: 'out', text: 'line 3' },
      { kind: 'out', text: 'line 4' },
      { kind: 'meta', text: '✗ 14 passed, 1 failed', tone: 'error' },
    ]);
    expect(s.footer).toBe('$ npm test -- berths · done · 40 lines');
    const running = screenLines({ ...m, running: true, output: undefined, test: undefined }, 7, NOW);
    expect(running.rows).toEqual([{ kind: 'cmd', text: '$ npm test -- berths' }, { kind: 'meta', text: 'running…' }]);
    expect(running.footer).toBe('$ npm test -- berths · running 0:12 · 40 lines');
    expect(screenLines({ ...m, stderr: true, test: undefined, output: 'boom' }, 7, NOW).rows[1]).toEqual({ kind: 'err', text: 'boom' });
  });

  it('read: the path and the range, never file content', () => {
    const s = screenLines({ kind: 'read', path: 'src/berths/types.ts', startLine: 40, endLine: 70, totalLines: 212 }, 7, NOW);
    expect(s.rows).toEqual([{ kind: 'text', text: 'src/berths/types.ts' }, { kind: 'meta', text: 'Lines 40–70 of 212' }]);
    expect(screenLines({ kind: 'read', path: 'a.ts' }, 7, NOW).rows[1]).toEqual({ kind: 'meta', text: 'Whole file' });
  });

  it('search: the pattern, the count, the matches that fit', () => {
    const s = screenLines({ kind: 'search', tool: 'Grep', pattern: 'allocateBerth', meta: '3 matches', lines: ['a.ts', 'b.ts', 'c.ts'] }, 4, NOW);
    expect(s.rows.map((r) => r.text)).toEqual(['Grep "allocateBerth"', '3 matches', 'a.ts', 'b.ts']);
  });

  it('prose, queued, starting, thinking, quiet, done, failed, halted', () => {
    expect(screenLines({ kind: 'prose', text: 'Searching for syncCalendar', tool: 'Grep', updatedAt: NOW - 8_000 }, 7, NOW).rows)
      .toEqual([{ kind: 'text', text: 'Searching for syncCalendar' }, { kind: 'meta', text: 'updated 8s ago' }]);
    expect(screenLines({ kind: 'queued', queuedAt: NOW - 42_000 }, 7, NOW).rows.map((r) => r.text)).toEqual(['Queued · waiting to start', 'for 0:42']);
    expect(screenLines({ kind: 'starting' }, 7, NOW).rows.map((r) => r.text)).toEqual(['Starting…']);
    expect(screenLines({ kind: 'thinking', last: 'edit src/a.ts' }, 7, NOW).rows.map((r) => r.text)).toEqual(['Thinking…', 'last: edit src/a.ts']);
    // Reading a test run's output: the run's counts stay under the call that printed them, coloured by the outcome.
    expect(screenLines({ kind: 'thinking', last: 'bash npm test', test: { framework: 'vitest', passed: 14, failed: 1 } }, 7, NOW).rows).toEqual([
      { kind: 'text', text: 'Thinking…' },
      { kind: 'meta', text: 'last: bash npm test' },
      { kind: 'meta', text: '✗ 14 passed, 1 failed', tone: 'error' },
    ]);
    expect(screenLines({ kind: 'quiet', since: NOW - 240_000 }, 7, NOW).rows[0]!.text).toBe('No activity for 4m');
    const done = screenLines({ kind: 'done', cached: false, durationMs: 112_000, toolCalls: 7, tokens: 18_400, test: { framework: 'vitest', passed: 15, failed: 0 } }, 7, NOW);
    expect(done.rows).toEqual([
      { kind: 'text', text: 'Finished in 1m 52s' },
      { kind: 'meta', text: '7 tool calls · 18.4k tokens' },
      { kind: 'meta', text: '✓ 15 passed', tone: 'success' },
    ]);
    expect(screenLines({ kind: 'done', cached: true }, 7, NOW).rows[0]!.text).toBe('Reused a cached result');
    expect(screenLines({ kind: 'failed', error: 'Lint failed: 3 errors\nsrc/a.ts:1' }, 1, NOW).rows).toEqual([{ kind: 'err', text: 'Lint failed: 3 errors' }]);
    expect(screenLines({ kind: 'halted', state: 'unfinished' }, 7, NOW).rows[0]!.text).toBe("Didn't finish");
  });

  it('never returns more rows than asked', () => {
    const many: ScreenModel = { kind: 'search', tool: 'Glob', pattern: '**/*.ts', lines: Array.from({ length: 50 }, (_, i) => `f${i}.ts`) };
    for (const max of [1, 3, 7, 20]) expect(screenLines(many, max, NOW).rows.length).toBeLessThanOrEqual(max);
  });
});

describe('hunksToPatch', () => {
  it('writes a patch DiffView parses, with counts recounted from the (capped) lines', () => {
    const patch = hunksToPatch('src/a.ts', [
      { oldStart: 10, oldLines: 99, newStart: 10, newLines: 99, lines: [' a', '-b', '+c'] },
      { oldStart: 40, oldLines: 1, newStart: 40, newLines: 2, lines: [' x', '+y'] },
    ]);
    expect(patch).toBe('--- a/src/a.ts\n+++ b/src/a.ts\n@@ -10,2 +10,2 @@\n a\n-b\n+c\n@@ -40,1 +40,2 @@\n x\n+y\n');
    const parsed = parseUnifiedPatch(patch);
    expect(parsed.additions).toBe(2);
    expect(parsed.deletions).toBe(1);
    expect(parsed.rows.filter((r) => r.kind === 'hunk')).toHaveLength(2);
    expect(hunksToPatch('a', [])).toBe('');
  });
});
