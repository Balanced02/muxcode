// Adversarial review tests for sessions/jsonl.ts (slug exactness, head/tail edge cases, title skip rules).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractFirstPrompt, extractTitle, HEAD_MAX_SCAN_BYTES, humanPromptText, projectSlug, readHeadTail, readJsonlRecords,
} from '../../../../src/main/sessions/jsonl';
import { makeTempDir } from '../../../fixtures/home.mjs';

let dir: string;
beforeEach(() => {
  dir = makeTempDir('muxcode-jsonl-adv-');
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const write = (name: string, content: string | Buffer): string => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
};

// ---- a literal port of the TF 3.2 functions k / bk / P8 (kept deliberately close to the minified source) ----
/* eslint-disable */
function k(e: string) { return e.replace(/[^a-zA-Z0-9]/g, '-'); }
function P8(e: string) { let r = 0; for (let n = 0; n < e.length; n++) r = (r << 5) - r + e.charCodeAt(n) | 0; return r; }
function bk(e: string) { const n = k(e); if (n.length <= 200) return n; return `${n.slice(0, 200)}-${Math.abs(P8(e)).toString(36)}`; }
/* eslint-enable */

/** Deterministic PRNG so failures reproduce. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('projectSlug vs a literal port of TF 3.2', () => {
  it('agrees on 3000 random paths (ASCII, separators, BMP, astral, lone surrogates, lengths around 200)', () => {
    const rand = rng(0xc0ffee);
    const alphabet = ['a', 'Z', '0', '9', '/', '-', '_', '.', ' ', 'é', 'ß', 'Ж', '中', '🚀', '😀', '\ud800', '\udfff', '~', '\t'];
    for (let i = 0; i < 3000; i++) {
      const len = i % 3 === 0 ? 180 + Math.floor(rand() * 60) : Math.floor(rand() * 260);
      let p = '/';
      while (p.length < len) p += alphabet[Math.floor(rand() * alphabet.length)];
      expect(projectSlug(p), `case ${i}`).toBe(bk(p));
    }
  });

  it('pins the 200/201 boundary, INT32_MIN-style hashes and surrogate halves', () => {
    const at200 = `/${'x'.repeat(199)}`;
    expect(projectSlug(at200)).toBe(k(at200));
    const at201 = `/${'x'.repeat(200)}`;
    expect(projectSlug(at201)).toMatch(/^-x{199}-[0-9a-z]+$/);
    // 200 code units where the last one is half of an emoji: each half becomes '-'.
    const split = `/${'a'.repeat(198)}🚀`;
    expect(split.length).toBe(201);
    expect(projectSlug(split)).toBe(bk(split));
    expect(projectSlug(split).slice(0, 201)).toBe(`-${'a'.repeat(198)}--`);
    // A lone surrogate is one code unit.
    expect(projectSlug('\ud83d')).toBe('-');
  });
});

describe('readHeadTail edge cases', () => {
  const rec = (i: number) => JSON.stringify({ i });

  it('CRLF line endings in head and tail', async () => {
    const p = write('crlf.jsonl', [0, 1, 2, 3].map((i) => `${rec(i)}\r\n`).join(''));
    expect(await readHeadTail(p, 2, 1 << 16)).toEqual({ head: [{ i: 0 }, { i: 1 }], tail: [{ i: 0 }, { i: 1 }, { i: 2 }, { i: 3 }] });
    // Window starting right after an LF of a CRLF pair.
    const lastTwo = `${rec(2)}\r\n${rec(3)}\r\n`;
    expect((await readHeadTail(p, 0, Buffer.byteLength(lastTwo))).tail).toEqual([{ i: 2 }, { i: 3 }]);
    // Window starting on the CR: the rest of that line is partial and dropped.
    expect((await readHeadTail(p, 0, Buffer.byteLength(lastTwo) + 1)).tail).toEqual([{ i: 2 }, { i: 3 }]);
  });

  it('no trailing newline: the complete last line is kept in head and tail, a partial one is not', async () => {
    const p = write('nonl.jsonl', `${rec(0)}\n${rec(1)}`);
    expect(await readHeadTail(p, 5, 1 << 16)).toEqual({ head: [{ i: 0 }, { i: 1 }], tail: [{ i: 0 }, { i: 1 }] });
    expect((await readHeadTail(p, 0, Buffer.byteLength(rec(1)))).tail).toEqual([{ i: 1 }]);
    const q = write('partial.jsonl', `${rec(0)}\n{"i":`);
    expect(await readHeadTail(q, 5, 1 << 16)).toEqual({ head: [{ i: 0 }], tail: [{ i: 0 }] });
  });

  it('a line longer than the tail window gives an empty tail (never a fragment)', async () => {
    const long = JSON.stringify({ pad: 'z'.repeat(10_000), inner: { i: 9 } });
    const p = write('long.jsonl', `${rec(0)}\n${long}\n`);
    expect((await readHeadTail(p, 0, 5_000)).tail).toEqual([]);
    const q = write('long-nonl.jsonl', `${rec(0)}\n${long}`);
    expect((await readHeadTail(q, 0, 5_000)).tail).toEqual([]);
    // A fragment that happens to be valid JSON on its own must not leak into the tail.
    const fragment = '{"i":42}\n';
    const r = write('tricky.jsonl', `${rec(0)}\n["${'x'.repeat(1000)}",${fragment}`);
    expect((await readHeadTail(r, 0, Buffer.byteLength(fragment))).tail).toEqual([]);
  });

  it('empty, newline-only and whitespace-only files', async () => {
    for (const [name, content] of [['e0', ''], ['e1', '\n'], ['e2', '\n\n\r\n'], ['e3', '   ']] as const) {
      expect(await readHeadTail(write(`${name}.jsonl`, content), 10, 100), name).toEqual({ head: [], tail: [] });
      expect(await readJsonlRecords(path.join(dir, `${name}.jsonl`)), name).toEqual([]);
    }
  });

  it('matches a naive reference on random files (multibyte, blanks, garbage, partial lines, CRLF, BOM)', async () => {
    const rand = rng(42);
    const pieces = (): string => {
      const r = rand();
      if (r < 0.45) return JSON.stringify({ n: Math.floor(rand() * 1000), s: 'é🚀x'.repeat(Math.floor(rand() * 40)) });
      if (r < 0.55) return '';
      if (r < 0.65) return 'garbage {';
      if (r < 0.72) return '[1,2]';
      if (r < 0.8) return `${JSON.stringify({ crlf: true })}\r`;
      return JSON.stringify({ big: 'y'.repeat(Math.floor(rand() * 5000)) });
    };
    const parse = (b: Buffer, first: boolean): unknown => {
      let t = b.toString('utf8');
      if (first && t.charCodeAt(0) === 0xfeff) t = t.slice(1);
      if (t.endsWith('\r')) t = t.slice(0, -1);
      try {
        const v = JSON.parse(t);
        return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
      } catch {
        return undefined;
      }
    };
    const splitLines = (buf: Buffer, offset: number): { b: Buffer; at: number }[] => {
      const out: { b: Buffer; at: number }[] = [];
      let s = 0;
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] === 0x0a) {
          out.push({ b: buf.subarray(s, i), at: offset + s });
          s = i + 1;
        }
      }
      if (s < buf.length) out.push({ b: buf.subarray(s), at: offset + s });
      return out;
    };
    for (let iter = 0; iter < 120; iter++) {
      const lines = Array.from({ length: Math.floor(rand() * 60) }, pieces);
      let text = lines.join('\n');
      if (rand() < 0.6) text += '\n';
      if (rand() < 0.2) text += '{"cut":';
      if (rand() < 0.1) text = `\uFEFF${text}`;
      const buf = Buffer.from(text, 'utf8');
      const p = write(`r${iter}.jsonl`, buf);
      const headLines = Math.floor(rand() * 30);
      const tailBytes = Math.floor(rand() * (buf.length + 50));

      const all = splitLines(buf, 0);
      const expHead = all.slice(0, headLines).map((l) => parse(l.b, l.at === 0)).filter((v) => v !== undefined);
      let expTail: unknown[] = [];
      if (tailBytes > 0 && buf.length > 0) {
        const start = Math.max(0, buf.length - tailBytes);
        let win = buf.subarray(start);
        let base = start;
        if (start > 0 && buf[start - 1] !== 0x0a) {
          const nl = win.indexOf(0x0a);
          win = nl === -1 ? Buffer.alloc(0) : win.subarray(nl + 1);
          base = nl === -1 ? buf.length : start + nl + 1;
        }
        expTail = splitLines(win, base).map((l) => parse(l.b, l.at === 0)).filter((v) => v !== undefined);
      }
      const got = await readHeadTail(p, headLines, tailBytes);
      expect(got.head, `head iter ${iter}`).toEqual(expHead);
      expect(got.tail, `tail iter ${iter}`).toEqual(expTail);
      expect(await readJsonlRecords(p), `all iter ${iter}`).toEqual(all.map((l) => parse(l.b, l.at === 0)).filter((v) => v !== undefined));
    }
  });

  it('rejects for a missing file and a directory', async () => {
    await expect(readHeadTail(path.join(dir, 'missing.jsonl'), 1, 1)).rejects.toThrow();
    await expect(readHeadTail(dir, 1, 1)).rejects.toThrow();
  });
});

describe('title and prompt skip rules (real CLI record shapes, placeholder text)', () => {
  const user = (content: unknown, extra: object = {}) => ({ type: 'user', uuid: 'u', message: { role: 'user', content }, ...extra });

  it('skips records whose origin.kind is not human (task notifications, peer messages, auto-continuation)', () => {
    const head = [
      user('<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>', { origin: { kind: 'task-notification' } }),
      user('Message from a peer session', { origin: { kind: 'peer', name: 'tempo' } }),
      user('keep going', { origin: { kind: 'auto-continuation' } }),
      user('<task-notification><status>failed</status></task-notification>'),   // older record without origin
      user('Plan the Harbor release', { origin: { kind: 'human' } }),
    ];
    expect(extractTitle(head, [])).toBe('Plan the Harbor release');
    expect(extractFirstPrompt(head, [])).toBe('Plan the Harbor release');
    expect(humanPromptText(user('typed', { origin: { kind: 'human' } }))).toBe('typed');
    expect(humanPromptText(user('typed', { origin: 'weird' }))).toBe('typed');
  });

  it('a last-prompt that is a bare slash command falls through; a path-like prompt does not', () => {
    const first = user('Fix the Tempo build');
    expect(extractTitle([first], [{ type: 'last-prompt', lastPrompt: '/clear' }])).toBe('Fix the Tempo build');
    expect(extractTitle([first], [{ type: 'last-prompt', lastPrompt: '  /model opus' }])).toBe('Fix the Tempo build');
    expect(extractTitle([first], [{ type: 'last-prompt', lastPrompt: '/plugin:skill-name arg' }])).toBe('Fix the Tempo build');
    expect(extractTitle([first], [{ type: 'last-prompt', lastPrompt: '/Users/alex/Projects/harbor fails to build' }]))
      .toBe('/Users/alex/Projects/harbor fails to build');
    // An older real last-prompt wins over a newer slash command.
    expect(extractTitle([first], [{ type: 'last-prompt', lastPrompt: 'ship it' }, { type: 'last-prompt', lastPrompt: '/compact' }])).toBe('ship it');
    // last-prompt without lastPrompt (seen in real transcripts) is ignored.
    expect(extractTitle([first], [{ type: 'last-prompt', leafUuid: 'x' }])).toBe('Fix the Tempo build');
  });

  it('never throws on hostile records', () => {
    const junk: any[] = [null, undefined, 42, 'str', [], { type: 'user' }, { type: 'user', message: null }, { type: 'user', message: { content: [null, 1, { type: 'text' }] } },
      { type: 'custom-title', customTitle: { nested: true } }, { type: 'ai-title', aiTitle: null }, { type: 'last-prompt', lastPrompt: 7 }, { type: 'user', origin: null, message: { content: 'ok' } }];
    expect(extractTitle(junk, junk)).toBe('ok');
    expect(extractFirstPrompt(junk, [])).toBe('ok');
  });

  it('a system-reminder-only prompt is not a title; whitespace-only titles are ignored', () => {
    expect(extractTitle([user('<system-reminder>ctx</system-reminder>\n  ')], [])).toBe('');
    expect(extractTitle([user('real')], [{ type: 'custom-title', customTitle: '\n\t ' }])).toBe('real');
  });
});

describe('readHeadTail: bounded head scan', () => {
  it('a transcript of a few huge lines is not read in full (HEAD_MAX_SCAN_BYTES)', async () => {
    const p = path.join(dir, 'images.jsonl');
    const img = `${JSON.stringify({ type: 'user', message: { content: [{ type: 'image', source: { data: 'A'.repeat(3 * 1024 * 1024) } }] } })}\n`;
    fs.writeFileSync(p, `${JSON.stringify({ type: 'user', uuid: 'u0', cwd: '/Users/alex/Projects/harbor' })}\n${img.repeat(8)}${JSON.stringify({ type: 'ai-title', aiTitle: 'Screenshots' })}\n`);
    const size = fs.statSync(p).size;
    expect(size).toBeGreaterThan(24 * 1024 * 1024);
    let bytes = 0;
    const realOpen = fs.promises.open.bind(fs.promises);
    const spy = vi.spyOn(fs.promises, 'open').mockImplementation(async (...args: Parameters<typeof fs.promises.open>) => {
      const fh = await realOpen(...args);
      const realRead = fh.read.bind(fh) as (...a: unknown[]) => Promise<{ bytesRead: number }>;
      (fh as unknown as { read: (...a: unknown[]) => Promise<{ bytesRead: number }> }).read = async (...a: unknown[]) => {
        const r = await realRead(...a);
        bytes += r.bytesRead;
        return r;
      };
      return fh;
    });
    try {
      const { head, tail } = await readHeadTail(p, 40, 64 * 1024);
      expect(head[0]).toMatchObject({ uuid: 'u0' });
      expect(head.length).toBeGreaterThanOrEqual(2);   // the 3 MB lines under the 4 MiB cap are parsed
      expect(tail.at(-1)).toEqual({ type: 'ai-title', aiTitle: 'Screenshots' });
      expect(bytes).toBeGreaterThan(0);
      expect(bytes).toBeLessThanOrEqual(HEAD_MAX_SCAN_BYTES + 64 * 1024 + 64 * 1024 + 1);
      expect(bytes).toBeLessThan(size / 2);
    } finally {
      spy.mockRestore();
    }
  });
});
