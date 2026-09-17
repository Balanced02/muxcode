import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractFirstPrompt, extractTitle, HEAD_MAX_LINE_BYTES, projectSlug, readHeadTail, readJsonlRecords, singleLine, TITLE_MAX_CHARS,
} from '../../../../src/main/sessions/jsonl';
import { makeTempDir, projectSlug as fixtureSlug, writeTranscript } from '../../../fixtures/home.mjs';

let dir: string;
beforeEach(() => {
  dir = makeTempDir('muxcode-jsonl-');
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const write = (name: string, content: string | Buffer): string => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
};
const line = (o: object): string => `${JSON.stringify(o)}\n`;

describe('projectSlug (TF 3.2)', () => {
  it('replaces every non-alphanumeric UTF-16 code unit and keeps case', () => {
    expect(projectSlug('/Users/alex/Projects/harbor')).toBe('-Users-alex-Projects-harbor');
    expect(projectSlug('/Users/alex/Projects/Lumen Studio')).toBe('-Users-alex-Projects-Lumen-Studio');
    expect(projectSlug('/private/tmp/CaseDir_1.x')).toBe('-private-tmp-CaseDir-1-x');
    expect(projectSlug('é')).toBe('-');
    expect(projectSlug('🚀')).toBe('--');
    expect(projectSlug('/tmp/é🚀')).toBe('-tmp----');
  });

  it('keeps a 200-char slug as is', () => {
    const p = `/${'a'.repeat(199)}`;
    expect(projectSlug(p)).toBe(`-${'a'.repeat(199)}`);
  });

  it('cuts long slugs to 200 + "-" + base-36 |hash| of the ORIGINAL path', () => {
    const p = `/Users/alex/Projects/${'nimbus-api/'.repeat(20)}harbor-v2`;
    expect(p.length).toBe(250);
    const slug = projectSlug(p);
    expect(slug.length).toBe(206);
    expect(slug).toBe(`${p.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200)}-u0t31`);
    // Same replaced string, different original -> different hash suffix.
    const q = p.replace(/harbor-v2$/, 'harbor.v2');
    expect(q.replace(/[^a-zA-Z0-9]/g, '-')).toBe(p.replace(/[^a-zA-Z0-9]/g, '-'));
    expect(projectSlug(q)).toBe(`${p.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200)}-u0scc`);
    // Negative 32-bit hash -> absolute value.
    const n = `/Users/alex/Projects/${'lumen-studio/'.repeat(15)}x`;
    expect(projectSlug(n).slice(200)).toBe('-ddopwn');
  });

  it('agrees with the fixture implementation used by the fake CLI', () => {
    for (const p of ['/Users/alex/Projects/tempo', `/Users/alex/${'x/'.repeat(150)}`, '/Users/alex/Прoекты/😀', '']) {
      expect(projectSlug(p)).toBe(fixtureSlug(p));
    }
  });
});

describe('readJsonlRecords', () => {
  it('skips blank, invalid and non-object lines and a partial last line', async () => {
    const p = write('a.jsonl', `${line({ a: 1 })}\n   \nnot json\n[1,2]\n42\r\n${line({ b: 2 }).replace('\n', '\r\n')}{"c":`);
    expect(await readJsonlRecords(p)).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('keeps a complete last line without a trailing newline and strips a BOM', async () => {
    const p = write('b.jsonl', `\uFEFF${line({ a: 1 })}{"z":true}`);
    expect(await readJsonlRecords(p)).toEqual([{ a: 1 }, { z: true }]);
  });

  it('honours limitBytes (a line cut by the limit is dropped)', async () => {
    const l1 = line({ n: 1 });
    const p = write('c.jsonl', `${l1}${line({ n: 2, pad: 'x'.repeat(100) })}${line({ n: 3 })}`);
    expect(await readJsonlRecords(p, { limitBytes: l1.length })).toEqual([{ n: 1 }]);
    expect(await readJsonlRecords(p, { limitBytes: l1.length + 20 })).toEqual([{ n: 1 }]);
    expect(await readJsonlRecords(p, { limitBytes: 0 })).toEqual([]);
    expect(await readJsonlRecords(p)).toHaveLength(3);
  });

  it('handles lines spanning many stream chunks and multibyte text across chunk boundaries', async () => {
    const big = 'é🚀'.repeat(100_000);   // ~600 KB
    const p = write('d.jsonl', `${line({ big })}${line({ after: 1 })}`);
    const recs = await readJsonlRecords(p);
    expect(recs).toHaveLength(2);
    expect(recs[0].big).toBe(big);
    expect(recs[1]).toEqual({ after: 1 });
  });

  it('rejects for a missing file', async () => {
    await expect(readJsonlRecords(path.join(dir, 'missing.jsonl'))).rejects.toThrow();
  });
});

describe('readHeadTail', () => {
  it('returns the first N lines and the complete lines of the last bytes', async () => {
    const lines = Array.from({ length: 50 }, (_, i) => line({ i }));
    const p = write('e.jsonl', lines.join(''));
    const tailBytes = lines.slice(-3).join('').length;
    const { head, tail } = await readHeadTail(p, 5, tailBytes);
    expect(head.map((r) => r.i)).toEqual([0, 1, 2, 3, 4]);
    expect(tail.map((r) => r.i)).toEqual([47, 48, 49]);
    // One byte more: the window starts mid-line, which is dropped.
    expect((await readHeadTail(p, 0, tailBytes + 1)).tail.map((r) => r.i)).toEqual([47, 48, 49]);
    // One byte less: line 47 is partial.
    expect((await readHeadTail(p, 0, tailBytes - 1)).tail.map((r) => r.i)).toEqual([48, 49]);
  });

  it('small files: head and tail both cover the whole file; empty file gives nothing', async () => {
    const p = write('f.jsonl', `${line({ i: 0 })}${line({ i: 1 })}{"partial":`);
    expect(await readHeadTail(p, 10, 1 << 20)).toEqual({ head: [{ i: 0 }, { i: 1 }], tail: [{ i: 0 }, { i: 1 }] });
    const empty = write('g.jsonl', '');
    expect(await readHeadTail(empty, 10, 100)).toEqual({ head: [], tail: [] });
    expect(await readHeadTail(p, 0, 0)).toEqual({ head: [], tail: [] });
  });

  it('counts invalid head lines and skips over-long head lines without buffering them', async () => {
    const huge = line({ huge: 'x'.repeat(HEAD_MAX_LINE_BYTES + 10) });
    const p = write('h.jsonl', `garbage\n${huge}${line({ i: 2 })}${line({ i: 3 })}`);
    const { head } = await readHeadTail(p, 3, 10);
    expect(head.map((r) => Object.keys(r).join())).toEqual(['i']);
    expect(head[0].i).toBe(2);
    // A line exactly at the cap is still parsed.
    const atCap = `{"s":"${'x'.repeat(HEAD_MAX_LINE_BYTES - 8)}"}`;
    expect(atCap.length).toBe(HEAD_MAX_LINE_BYTES);
    const q = write('h2.jsonl', `${atCap}\n${line({ i: 1 })}`);
    expect((await readHeadTail(q, 2, 10)).head.map((r) => Object.keys(r).join())).toEqual(['s', 'i']);
  });

  it('reads head and tail of a 100+ MB transcript quickly without loading it', async () => {
    const p = path.join(dir, 'big.jsonl');
    const fd = fs.openSync(p, 'w');
    try {
      fs.writeSync(fd, line({ type: 'user', i: 'first', cwd: '/Users/alex/Projects/harbor' }));
      const filler = line({ type: 'assistant', pad: 'y'.repeat(4000) });
      const block = filler.repeat(256);   // ~1 MB
      for (let i = 0; i < 110; i++) fs.writeSync(fd, block);
      fs.writeSync(fd, line({ type: 'custom-title', customTitle: 'Carer home' }));
    } finally {
      fs.closeSync(fd);
    }
    expect(fs.statSync(p).size).toBeGreaterThan(100 * 1024 * 1024);
    const t0 = performance.now();
    const { head, tail } = await readHeadTail(p, 2, 64 * 1024);
    const ms = performance.now() - t0;
    expect(head[0].i).toBe('first');
    expect(head.map((r) => r.type)).toEqual(['user', 'assistant']);
    expect(tail.at(-1)).toEqual({ type: 'custom-title', customTitle: 'Carer home' });
    expect(tail.length).toBeLessThanOrEqual(17);
    expect(ms).toBeLessThan(500);
  });
});

describe('extractTitle', () => {
  const user = (content: unknown, extra: object = {}) => ({ type: 'user', uuid: 'u', message: { role: 'user', content }, ...extra });

  it('prefers custom-title > ai-title > last-prompt > first human text, newest first', () => {
    const first = user('Fix the carer home screen');
    const last = { type: 'last-prompt', lastPrompt: 'run the tests again' };
    const ai = { type: 'ai-title', aiTitle: 'Carer home fixes' };
    const custom1 = { type: 'custom-title', customTitle: 'Old name' };
    const custom2 = { type: 'custom-title', customTitle: 'Availability sync' };
    expect(extractTitle([first], [last, ai, custom1, custom2])).toBe('Availability sync');
    expect(extractTitle([custom1, first], [last, ai])).toBe('Old name');
    expect(extractTitle([first], [ai, last])).toBe('Carer home fixes');
    expect(extractTitle([first], [last])).toBe('run the tests again');
    expect(extractTitle([first], [])).toBe('Fix the carer home screen');
    expect(extractTitle([], [first])).toBe('Fix the carer home screen');
    expect(extractTitle([], [])).toBe('');
  });

  it('ignores blank titles and falls through', () => {
    expect(extractTitle([user('hello')], [{ type: 'custom-title', customTitle: '   ' }, { type: 'ai-title', aiTitle: 42 }])).toBe('hello');
  });

  it('skips meta, commands, tool results, sidechains, compact summaries and synthetic prompts', () => {
    const head = [
      { type: 'file-history-snapshot', snapshot: {} },
      user('Caveat: generated by local commands', { isMeta: true }),
      user('<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>'),
      user('<local-command-stdout>Set model</local-command-stdout>'),
      user('<bash-input>ls</bash-input>'),
      user([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]),
      user('tool output', { toolUseResult: { stdout: '' } }),
      user('from a subagent', { isSidechain: true }),
      user('This session is being continued from a previous conversation', { isCompactSummary: true }),
      user('Continue from where you left off.'),
      user('[Request interrupted by user]'),
      user([{ type: 'image', source: {} }]),
      user([{ type: 'text', text: '<system-reminder>ignore me</system-reminder>' }, { type: 'image', source: {} },
        { type: 'text', text: '  Build the\n\n  availability   sync  ' }]),
    ];
    expect(extractTitle(head, [])).toBe('Build the availability sync');
    expect(extractFirstPrompt(head, [])).toBe('Build the availability sync');
  });

  it('does not use a last-prompt that is a command wrapper', () => {
    expect(extractTitle([user('real prompt')], [{ type: 'last-prompt', lastPrompt: '<command-name>/clear</command-name>' }])).toBe('real prompt');
  });

  it('returns one line of at most 120 characters', () => {
    const long = `${'word '.repeat(60)}\nsecond line`;
    const t = extractTitle([], [{ type: 'ai-title', aiTitle: long }]);
    expect(t).not.toMatch(/\n/);
    expect(Array.from(t).length).toBe(TITLE_MAX_CHARS);
    expect(t.endsWith('…')).toBe(true);
    expect(singleLine('🚀'.repeat(200), 120)).toBe(`${'🚀'.repeat(119)}…`);
    expect(singleLine('short', 120)).toBe('short');
  });

  it('works on a fixture transcript read with readHeadTail', async () => {
    const cwd = '/Users/alex/Projects/harbor';
    const t = writeTranscript(path.join(dir, 'profile'), { cwd, turns: [{ user: 'Plan the Tempo release', assistant: 'Sure.' }, { user: 'Now ship it' }] });
    let { head, tail } = await readHeadTail(t.path, 20, 64 * 1024);
    expect(extractTitle(head, tail)).toBe('Now ship it');   // last-prompt
    expect(extractFirstPrompt(head, tail)).toBe('Plan the Tempo release');
    const t2 = writeTranscript(path.join(dir, 'profile'), { cwd, turns: [{ user: 'x' }], aiTitle: 'Tempo release plan', customTitle: 'Release' });
    ({ head, tail } = await readHeadTail(t2.path, 20, 64 * 1024));
    expect(extractTitle(head, tail)).toBe('Release');
  });
});
