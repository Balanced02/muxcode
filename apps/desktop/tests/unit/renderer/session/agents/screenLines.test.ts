// A ScreenModel as monitor rows (DESIGN §6.1 "Agents view styles"): shared by the Graph's DOM monitors and the Office's canvas
// screens. Per kind, and never more rows than asked for. Also the edit preview → unified patch used by the panel's DiffView.
import { describe, expect, it } from 'vitest';
import { parseUnifiedPatch } from '@shared/diff';
import type { ScreenModel } from '@shared/agents/viewModel';
import { hunksToPatch } from '../../../../../src/renderer/src/components/session/agents/monitor/hunksToPatch';
import { READ_HIDDEN_TEXT, screenLines, webFrame } from '../../../../../src/renderer/src/components/session/agents/monitor/screenLines';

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

  it('read without lines from main: the path and the range, never invented content', () => {
    const s = screenLines({ kind: 'read', path: 'src/berths/types.ts', startLine: 40, endLine: 70, totalLines: 212 }, 7, NOW);
    expect(s.rows).toEqual([{ kind: 'text', text: 'src/berths/types.ts' }, { kind: 'meta', text: 'Lines 40–70 of 212' }]);
    expect(screenLines({ kind: 'read', path: 'a.ts' }, 7, NOW).rows[1]).toEqual({ kind: 'meta', text: 'Whole file' });
    // One line reads "Line 1"; a range with no end runs on from its first line.
    expect(screenLines({ kind: 'read', path: '.env', startLine: 1, endLine: 1 }, 7, NOW).rows[1]).toEqual({ kind: 'meta', text: 'Line 1' });
    expect(screenLines({ kind: 'read', path: 'a.ts', startLine: 9, endLine: 9, totalLines: 40 }, 7, NOW).rows[1]).toEqual({ kind: 'meta', text: 'Line 9 of 40' });
    expect(screenLines({ kind: 'read', path: 'a.ts', startLine: 9 }, 7, NOW).rows[1]).toEqual({ kind: 'meta', text: 'From line 9' });
  });

  it('search: the pattern box, then the files that fit and a "more" row when some were cut', () => {
    const s = screenLines({ kind: 'search', tool: 'Grep', pattern: 'allocateBerth', meta: '3 matches', lines: ['a.ts', 'b.ts', 'c.ts'] }, 4, NOW);
    // Four rows: the box and the three files (the count gives way on the standard card).
    expect(s.rows.map((r) => r.text)).toEqual(['allocateBerth', 'a.ts', 'b.ts', 'c.ts']);
    expect(screenLines({ kind: 'search', tool: 'Grep', pattern: 'allocateBerth', meta: '3 matches', lines: ['a.ts', 'b.ts', 'c.ts'] }, 3, NOW).rows.map((r) => r.text))
      .toEqual(['allocateBerth', 'a.ts', 'More in the full result']);
    expect(screenLines({ kind: 'search', tool: 'Grep', pattern: 'allocateBerth', meta: '3 matches', lines: ['a.ts', 'b.ts', 'c.ts'] }, 7, NOW).rows.map((r) => r.text))
      .toEqual(['allocateBerth', '3 matches', 'a.ts', 'b.ts', 'c.ts']);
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

// ---- the monitor enrichments (§5.8f; DESIGN §6.1 "Monitor screens") ---------------------------------------------------------------

type Read = Extract<ScreenModel, { kind: 'read' }>;
type Search = Extract<ScreenModel, { kind: 'search' }>;
type WebSearch = Extract<ScreenModel, { kind: 'websearch' }>;
type Web = Extract<ScreenModel, { kind: 'web' }>;

const SIZES = [4, 7, 18, 40];
/** A 40-line file window from line 1: "line 1" … "line 40". */
const fileLines = (from: number, n: number) => Array.from({ length: n }, (_, i) => `line ${from + i}`);
const readOf = (p: Partial<Read> = {}): Read => ({
  kind: 'read', path: 'src/reports/dues.ts', startLine: 10, endLine: 15, totalLines: 27,
  content: { state: 'lines', firstLine: 7, lines: fileLines(7, 21), totalLines: 27 }, ...p,
});

describe('read with its lines from disk: an editor', () => {
  it('a tab row only at 12 rows or more, then numbered code rows, never more than asked', () => {
    for (const n of SIZES) {
      const s = screenLines(readOf(), n, NOW);
      expect(s.rows.length, `${n}`).toBeLessThanOrEqual(n);
      expect(s.rows[0]!.kind, `${n}`).toBe(n >= 12 ? 'tab' : 'code');
      if (n >= 12) expect(s.rows[0]!.text).toBe('dues.ts');
      expect(s.rows.filter((r) => r.kind === 'tab').length).toBe(n >= 12 ? 1 : 0);
      for (const r of s.rows.filter((r) => r.kind === 'code')) expect(r.text).toBe(`line ${r.no}`);
    }
  });

  it('highlights the range it asked for, starting two lines above it', () => {
    const rows = screenLines(readOf(), 7, NOW).rows;
    expect(rows.map((r) => r.no)).toEqual([8, 9, 10, 11, 12, 13, 14]);
    expect(rows.filter((r) => r.hl).map((r) => r.no)).toEqual([10, 11, 12, 13, 14]);
    // All of it on a screen with room: 10–15, and nothing outside it.
    const big = screenLines(readOf(), 18, NOW).rows.filter((r) => r.kind === 'code');
    expect(big.filter((r) => r.hl).map((r) => r.no)).toEqual([10, 11, 12, 13, 14, 15]);
    expect(big[0]!.no).toBe(8);
    expect(screenLines(readOf(), 18, NOW).footer).toBe('Read dues.ts · Lines 10–15 of 27');
  });

  it('moves the window up when too few rows would be left below it (never above the first line read)', () => {
    // Asked for lines 24–27 of a 27-line file, window from line 21: 7 rows show 21–27.
    const end = readOf({ startLine: 24, endLine: 27, content: { state: 'lines', firstLine: 21, lines: fileLines(21, 7), totalLines: 27 } });
    expect(screenLines(end, 7, NOW).rows.map((r) => r.no)).toEqual([21, 22, 23, 24, 25, 26, 27]);
    // More rows than lines: all of them, from the first line read.
    expect(screenLines(end, 18, NOW).rows.filter((r) => r.kind === 'code').map((r) => r.no)).toEqual([21, 22, 23, 24, 25, 26, 27]);
  });

  it('a whole-file read highlights nothing and says how long the file is', () => {
    const whole = [
      readOf({ startLine: undefined, endLine: undefined, content: { state: 'lines', firstLine: 1, lines: fileLines(1, 8), totalLines: 8 } }),
      readOf({ startLine: 1, endLine: 60, content: { state: 'lines', firstLine: 1, lines: fileLines(1, 8), totalLines: 8 } }),
      readOf({ startLine: 1, endLine: undefined, content: { state: 'lines', firstLine: 1, lines: fileLines(1, 8), totalLines: 8 } }),
    ];
    for (const m of whole) {
      const s = screenLines(m, 18, NOW);
      expect(s.rows.some((r) => r.hl)).toBe(false);
      expect(s.rows.filter((r) => r.kind === 'code').map((r) => r.no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(s.footer).toBe('Read dues.ts · 8 lines');
    }
    // A range from line 1 that stops short of the end is a range.
    expect(screenLines(readOf({ startLine: 1, endLine: 3 }), 18, NOW).rows.filter((r) => r.hl).map((r) => r.no)).toEqual([]);
    const head = readOf({ startLine: 1, endLine: 3, content: { state: 'lines', firstLine: 1, lines: fileLines(1, 27), totalLines: 27 } });
    expect(screenLines(head, 18, NOW).rows.filter((r) => r.hl).map((r) => r.no)).toEqual([1, 2, 3]);
    // A one-line read, and an empty file.
    expect(screenLines(readOf({ startLine: 12, endLine: 12 }), 18, NOW).footer).toBe('Read dues.ts · Line 12 of 27');
    const empty = screenLines(readOf({ startLine: undefined, endLine: undefined, content: { state: 'lines', firstLine: 1, lines: [], totalLines: 0 } }), 18, NOW);
    expect(empty.rows.map((r) => r.text)).toEqual(['dues.ts', 'Empty file']);
  });

  it('keeps a line\'s indentation and tabs', () => {
    const m = readOf({ content: { state: 'lines', firstLine: 1, lines: ['function a() {', '\treturn 1;', '}'], totalLines: 3 }, startLine: undefined, endLine: undefined });
    expect(screenLines(m, 7, NOW).rows.map((r) => r.text)).toEqual(['function a() {', '\treturn 1;', '}']);
  });

  it('hidden: says why, with the range under it, and never a line of the file', () => {
    for (const reason of ['secret', 'outside', 'binary', 'large', 'unreadable'] as const) {
      for (const n of SIZES) {
        const s = screenLines(readOf({ path: '.env', content: { state: 'hidden', reason } }), n, NOW);
        expect(s.rows.map((r) => r.text)).toEqual([...(n >= 12 ? ['.env'] : []), READ_HIDDEN_TEXT[reason], 'Lines 10–15 of 27'].slice(0, n));
        expect(s.rows.some((r) => r.kind === 'code')).toBe(false);
        expect(s.footer).toBe('Read .env · contents hidden');
      }
    }
    expect(READ_HIDDEN_TEXT).toEqual({
      secret: 'Contents hidden: this looks like a secrets file', outside: "Contents hidden: outside this session's project",
      binary: 'Binary file: contents not shown', large: 'Too large to show here', unreadable: "Couldn't read this file",
    });
    // A reason a newer main may send is still "hidden".
    const odd = screenLines(readOf({ content: { state: 'hidden', reason: 'quarantined' as 'secret' } }), 7, NOW);
    expect(odd.rows[0]!.text).toBe('Contents hidden');
  });
});

describe('search: a search panel', () => {
  const grep = (p: Partial<Search> = {}): Search => ({
    kind: 'search', tool: 'Grep', pattern: 'duesFor', path: 'src', meta: '5 matches', running: false, lines: [
      'src/reports/dues.ts:10:export function duesFor(berth) {',
      'src/reports/dues.ts:20:    total: sum + duesFor(berth),',
      '--',
      'src/screens/BerthDetail.tsx:48:  const tonight = duesFor(berth);',
    ], ...p,
  });

  it('the pattern in a box (glob and path as its note), the count, each file once with its numbered matches', () => {
    const s = screenLines(grep({ glob: '*.ts' }), 18, NOW);
    expect(s.rows).toEqual([
      { kind: 'query', text: 'duesFor', note: '*.ts · in src' },
      { kind: 'meta', text: '5 matches' },
      { kind: 'file', text: 'src/reports/dues.ts' },
      { kind: 'match', no: 10, text: 'export function duesFor(berth) {' },
      { kind: 'match', no: 20, text: '    total: sum + duesFor(berth),' },
      { kind: 'file', text: 'src/screens/BerthDetail.tsx' },
      { kind: 'match', no: 48, text: '  const tonight = duesFor(berth);' },
    ]);
    expect(s.bar).toEqual({ icon: 'search', title: '"duesFor"' });
    expect(s.footer).toBe('Grep "duesFor" · 5 matches');
    expect(screenLines(grep({ glob: undefined, path: undefined }), 18, NOW).rows[0]).toEqual({ kind: 'query', text: 'duesFor' });
  });

  it('context lines ("-") and a single-file grep ("12:text") are matches under the right file', () => {
    const s = screenLines(grep({ path: 'src/reports/dues.ts', lines: ['9-', '10:export function duesFor(berth) {', '11-  const season = seasonOf(night);'] }), 18, NOW);
    expect(s.rows.slice(2)).toEqual([
      { kind: 'file', text: 'src/reports/dues.ts' },
      { kind: 'match', no: 9, text: '' },
      { kind: 'match', no: 10, text: 'export function duesFor(berth) {' },
      { kind: 'match', no: 11, text: '  const season = seasonOf(night);' },
    ]);
  });

  it('files mode and Glob: file rows only', () => {
    const files = screenLines(grep({ mode: 'files_with_matches', meta: '2 files', lines: ['src/a.ts', 'src/b.ts'] }), 18, NOW);
    expect(files.rows.slice(2)).toEqual([{ kind: 'file', text: 'src/a.ts' }, { kind: 'file', text: 'src/b.ts' }]);
    const glob = screenLines({ kind: 'search', tool: 'Glob', pattern: 'src/**/*.ts', meta: '3 files', lines: ['src/a.ts', 'src/b.ts', 'src/c.ts'] }, 7, NOW);
    expect(glob.rows.map((r) => r.kind)).toEqual(['query', 'meta', 'file', 'file', 'file']);
    expect(glob.footer).toBe('Glob "src/**/*.ts" · 3 files');
  });

  it('running, and no matches', () => {
    const running = screenLines(grep({ running: true, meta: undefined, lines: [] }), 7, NOW);
    expect(running.rows).toEqual([{ kind: 'query', text: 'duesFor', note: 'in src' }, { kind: 'meta', text: 'Searching…' }]);
    expect(running.footer).toBe('Grep "duesFor" · searching…');
    expect(screenLines(grep({ meta: undefined, lines: [] }), 4, NOW).rows[1]).toEqual({ kind: 'meta', text: 'No matches' });
    expect(screenLines(grep({ meta: undefined, lines: [] }), 4, NOW).footer).toBe('Grep "duesFor" · no matches');
  });

  it('"More in the full result" when rows were cut or the preview was', () => {
    for (const n of SIZES) {
      const many = screenLines(grep({ lines: Array.from({ length: 30 }, (_, i) => `src/f${i}.ts:${i + 1}:hit`) }), n, NOW).rows;
      expect(many.length).toBe(n);
      expect(many.at(-1)).toEqual({ kind: 'meta', text: 'More in the full result' });
    }
    const cut = screenLines(grep({ truncated: true }), 18, NOW).rows;
    expect(cut.at(-1)).toEqual({ kind: 'meta', text: 'More in the full result' });
    expect(cut).toHaveLength(8);
    expect(screenLines(grep(), 18, NOW).rows.some((r) => r.text === 'More in the full result')).toBe(false);
  });
});

describe('websearch: a results page', () => {
  const ws = (p: Partial<WebSearch> = {}): WebSearch => ({
    kind: 'websearch', query: 'harbor berth pricing', callStatus: 'ok', at: NOW - 3_000, count: 3, results: [
      { title: 'Berth pricing guide', url: 'https://docs.example.com/berths', domain: 'docs.example.com' },
      { title: 'Harbor fees', url: 'https://example.org/fees/2026/summer', domain: 'example.org' },
      { title: 'Marina rates', url: 'https://www.example.net/', domain: 'example.net' },
    ], ...p,
  });

  it('two rows a result (title, then the address) with room, one row (title, domain as note) without', () => {
    const big = screenLines(ws(), 18, NOW);
    expect(big.rows).toEqual([
      { kind: 'query', text: 'harbor berth pricing' },
      { kind: 'meta', text: '3 results' },
      { kind: 'result', text: 'Berth pricing guide' },
      { kind: 'url', text: 'docs.example.com › berths' },
      { kind: 'result', text: 'Harbor fees' },
      { kind: 'url', text: 'example.org › fees › 2026' },
      { kind: 'result', text: 'Marina rates' },
      { kind: 'url', text: 'example.net' },
    ]);
    expect(big.bar).toEqual({ icon: 'web', title: '"harbor berth pricing"' });
    expect(big.footer).toBe('search "harbor berth pricing" · 3 results');
    expect(screenLines(ws(), 7, NOW).rows).toEqual([
      { kind: 'query', text: 'harbor berth pricing' },
      { kind: 'meta', text: '3 results' },
      { kind: 'result', text: 'Berth pricing guide', note: 'docs.example.com' },
      { kind: 'result', text: 'Harbor fees', note: 'example.org' },
      { kind: 'result', text: 'Marina rates', note: 'example.net' },
    ]);
    // The standard card: the box and the results (the count gives way).
    expect(screenLines(ws(), 4, NOW).rows.map((r) => r.kind)).toEqual(['query', 'result', 'result', 'result']);
    // Ten results at 18 rows: the box, the count and eight whole pairs.
    const ten = ws({ count: 12, results: Array.from({ length: 10 }, (_, i) => ({ title: `R${i}`, url: `https://e${i}.example.com/p`, domain: `e${i}.example.com` })) });
    const rows = screenLines(ten, 18, NOW).rows;
    expect(rows).toHaveLength(18);
    expect(rows.filter((r) => r.kind === 'result')).toHaveLength(8);
    expect(rows[1]).toEqual({ kind: 'meta', text: '12 results' });
    for (const n of SIZES) expect(screenLines(ten, n, NOW).rows.length).toBeLessThanOrEqual(n);
  });

  it('allowed or blocked domains as the box\'s note', () => {
    expect(screenLines(ws({ allowedDomains: ['example.com', 'example.org'] }), 7, NOW).rows[0]).toEqual({ kind: 'query', text: 'harbor berth pricing', note: 'only example.com, example.org' });
    expect(screenLines(ws({ blockedDomains: ['example.net'] }), 7, NOW).rows[0]!.note).toBe('not example.net');
  });

  it('running, failed, denied, and no results', () => {
    const running = screenLines(ws({ callStatus: 'running', results: [], count: undefined }), 4, NOW);
    expect(running.rows).toEqual([{ kind: 'query', text: 'harbor berth pricing' }, { kind: 'meta', text: 'Searching the web…' }]);
    expect(running.footer).toBe('search "harbor berth pricing" · searching 0:03');
    const failed = screenLines(ws({ callStatus: 'error', results: [], count: undefined }), 7, NOW);
    expect(failed.rows[1]).toEqual({ kind: 'err', text: 'The search failed' });
    expect(failed.footer).toBe('search "harbor berth pricing" · error');
    expect(screenLines(ws({ callStatus: 'denied', results: [], count: undefined }), 7, NOW).rows[1]).toEqual({ kind: 'meta', text: 'Denied' });
    const none = screenLines(ws({ results: [], count: 0 }), 7, NOW);
    expect(none.rows[1]).toEqual({ kind: 'meta', text: 'No results' });
    expect(none.footer).toBe('search "harbor berth pricing" · 0 results');
  });
});

describe('web: the browser frame (webFrame)', () => {
  const SRC = `muxcode-image://snapshot/${'a'.repeat(32)}.jpg`;
  const web = (p: Partial<Web> = {}): Web => ({
    kind: 'web', url: 'https://www.example.com/berths?len=12#rates', domain: 'example.com', secure: true,
    prompt: 'What does a 12 m berth cost per night?', callStatus: 'running', at: NOW - 5_000, ...p,
  });

  it('the address: host with www. and its port, path with the query, never a user or password', () => {
    expect(webFrame(web()).address).toEqual({ secure: true, host: 'www.example.com', path: '/berths?len=12' });
    expect(webFrame(web({ url: 'http://alex:hunter2@127.0.0.1:8080/', secure: false })).address).toEqual({ secure: false, host: '127.0.0.1:8080', path: '' });
    expect(webFrame(web({ url: 'not a url', domain: '' })).address).toEqual({ secure: true, host: 'not a url', path: '' });
  });

  it('the picture only when ready and MuxCode\'s own; loading; and every notice (PART 4.2)', () => {
    expect(webFrame(web({ snapshot: { state: 'ready', id: 'a'.repeat(32), src: SRC, width: 1024, height: 640 } }))).toMatchObject({
      loading: false, image: { src: SRC, width: 1024, height: 640 },
    });
    expect(webFrame(web({ snapshot: { state: 'ready', src: SRC } })).image).toEqual({ src: SRC, width: 1024, height: 640 });
    expect(webFrame(web({ snapshot: { state: 'ready', src: SRC } })).notice).toBeUndefined();
    const loading = webFrame(web({ snapshot: { state: 'loading', id: 'a'.repeat(32) } }));
    expect(loading).toMatchObject({ loading: true, notice: { text: 'Loading the page…', tone: 'muted', icon: 'loading', detail: 'MuxCode loads it itself, without scripts or cookies.' } });
    expect(loading.image).toBeUndefined();
    // Each notice: its exact text (the E2E matches them), its tone, the placard's icon and a one-line detail (MuxCode's rule or the
    // failure, never a guess about the page).
    const notices: [NonNullable<Web['snapshot']>, string, 'muted' | 'error', string, boolean][] = [
      [{ state: 'blocked', reason: 'off' }, 'Snapshots are off', 'muted', 'off', true],
      [{ state: 'blocked', reason: 'local' }, 'Local address: not loaded', 'muted', 'blocked', true],
      [{ state: 'blocked', reason: 'scheme' }, 'Not a web address: not loaded', 'muted', 'blocked', true],
      [{ state: 'blocked', reason: 'approval' }, 'Waiting until the fetch is allowed', 'muted', 'approval', true],
      [{ state: 'failed', reason: 'timeout' }, "Couldn't load: timeout", 'error', 'failed', true],
      [{ state: 'failed', reason: 'not-page' }, 'Not a web page: nothing to show', 'muted', 'not-page', true],
      [{ state: 'failed', reason: 'blank' }, 'Blank without scripts: nothing to show', 'muted', 'blank', true],
      [{ state: 'failed', reason: 'crashed' }, "Couldn't load: the page crashed", 'error', 'failed', true],
      [{ state: 'failed', reason: 'skipped' }, 'Not loaded: too many pages at once', 'muted', 'skipped', true],
      [{ state: 'failed', reason: 'error' }, "Couldn't load the page", 'error', 'failed', true],
      [{ state: 'failed' }, "Couldn't load the page", 'error', 'failed', true],
      [{ state: 'blocked' }, 'Not loaded', 'muted', 'blocked', false],
    ];
    for (const [snapshot, text, tone, icon, detail] of notices) {
      const f = webFrame(web({ snapshot }));
      expect(f.notice, `${snapshot.state} ${snapshot.reason}`).toMatchObject({ text, tone, icon });
      expect(!!f.notice?.detail, `${snapshot.state} ${snapshot.reason} detail`).toBe(detail);
      expect(f.notice?.detail ?? '').not.toMatch(/undefined|NaN/);
      expect(f.image).toBeUndefined();
      expect(f.loading).toBe(false);
    }
    // No snapshot at all (the fold alone, a phone): no notice, no picture.
    expect(webFrame(web())).toEqual({ address: expect.anything(), loading: false, sheet: expect.anything() });
  });

  it('an unsafe src never becomes the picture', () => {
    for (const src of [
      'https://evil.example/p.jpg', 'http://127.0.0.1/p.jpg', 'file:///Users/alex/p.jpg', `muxcode-image://snapshot/${'A'.repeat(32)}.jpg`,
      `muxcode-image://snapshot/${'a'.repeat(31)}.jpg`, `muxcode-image://snapshot/../${'a'.repeat(32)}.jpg`, `muxcode-image://tool/${'a'.repeat(32)}.jpg`,
      `muxcode-image://snapshot/${'a'.repeat(32)}.png`, 'data:text/html;base64,PHNjcmlwdD4=', 'data:image/svg+xml;base64,PHN2Zz4=', 'javascript:alert(1)', '',
    ]) {
      const f = webFrame(web({ snapshot: { state: 'ready', src } }));
      expect(f.image, src).toBeUndefined();
      expect(f.notice, src).toEqual({ text: "Couldn't show the picture", tone: 'muted', icon: 'picture' });
    }
    expect(webFrame(web({ snapshot: { state: 'ready', src: 'data:image/jpeg;base64,/9j/4AAQ' } })).image?.src).toBe('data:image/jpeg;base64,/9j/4AAQ');
  });

  it('the sheet for every call status (PART 4.3), and the footer', () => {
    const at = NOW - 5_000;
    expect(webFrame(web()).sheet).toEqual({ title: 'Asked of the page', body: 'What does a 12 m berth cost per night?', tone: 'muted' });
    expect(webFrame(web({ prompt: undefined })).sheet).toBeUndefined();
    expect(webFrame(web({ callStatus: 'ok', result: 'A 12 m berth costs 42.\n\n• Low season: 30' })).sheet)
      .toEqual({ title: 'What Claude found', body: 'A 12 m berth costs 42.\n• Low season: 30', tone: 'default' });
    expect(webFrame(web({ callStatus: 'ok', result: '' })).sheet).toEqual({ title: 'What Claude found', body: 'Nothing came back.', tone: 'default' });
    expect(webFrame(web({ callStatus: 'ok', status: 404, result: 'The server returned HTTP 404 Not Found.' })).sheet)
      .toEqual({ title: 'The server answered 404', body: 'The server returned HTTP 404 Not Found.', tone: 'error' });
    expect(webFrame(web({ callStatus: 'ok', status: 301, redirect: 'example.org', result: 'REDIRECT DETECTED' })).sheet)
      .toEqual({ title: 'Redirected to example.org, not followed', body: 'REDIRECT DETECTED', tone: 'muted' });
    expect(webFrame(web({ callStatus: 'error', result: 'Could not fetch the page' })).sheet).toEqual({ title: 'The fetch failed', body: 'Could not fetch the page', tone: 'error' });
    expect(webFrame(web({ callStatus: 'denied' })).sheet).toEqual({ title: 'Denied', body: '', tone: 'muted' });

    expect(screenLines(web(), 7, NOW).footer).toBe('fetch example.com · fetching 0:05');
    expect(screenLines(web({ callStatus: 'ok', status: 200 }), 7, NOW).footer).toBe('fetch example.com · 200 · done');
    expect(screenLines(web({ callStatus: 'ok' }), 7, NOW).footer).toBe('fetch example.com · done');
    expect(screenLines(web({ callStatus: 'error' }), 7, NOW).footer).toBe('fetch example.com · failed');
    expect(screenLines(web({ callStatus: 'denied', domain: '', url: 'weird' }), 7, NOW).footer).toBe('fetch weird · denied');
    expect(screenLines(web(), 7, at).bar).toEqual({ icon: 'web', title: 'example.com' });
  });

  it('its rows are the notice and the sheet, as text (the signature and tests read them)', () => {
    const s = screenLines(web({ callStatus: 'error', result: 'Could not fetch', snapshot: { state: 'blocked', reason: 'local' } }), 18, NOW);
    expect(s.rows).toEqual([
      { kind: 'meta', text: 'Local address: not loaded' },
      { kind: 'text', text: 'The fetch failed', tone: 'error' },
      { kind: 'out', text: 'Could not fetch' },
    ]);
    for (const n of SIZES) expect(screenLines(web({ callStatus: 'ok', result: Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n') }), n, NOW).rows.length).toBeLessThanOrEqual(n);
  });
});
