// NdjsonDecoder fuzz: random chunking (including inside multi-byte UTF-8 sequences), CRLF, blank lines, non-JSON lines,
// and lines larger than 5 MB (ARCHITECTURE §5.4, TF 5.6 "Framing").
import { describe, expect, it } from 'vitest';
import { NdjsonDecoder } from '../../../../src/main/claude/ClaudeProcess';

/** mulberry32: deterministic PRNG so a failure is reproducible from its seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = ['a', 'Z', '0', ' ', '"', '\\', '\n', '\r', '\t', '{', '}', 'é', 'ß', '€', '中', '文', '😀', '🧪', ' ', '\u0000', ' '];

function randomString(r: () => number, max: number): string {
  const n = Math.floor(r() * max);
  let s = '';
  for (let i = 0; i < n; i++) s += ALPHABET[Math.floor(r() * ALPHABET.length)];
  return s;
}

function randomFrame(r: () => number, i: number): Record<string, unknown> {
  const types = ['assistant', 'stream_event', 'system', 'result', 'control_request', 'user', 'rate_limit_event'];
  return {
    type: types[Math.floor(r() * types.length)],
    i,
    text: randomString(r, 60),
    nested: { list: [randomString(r, 8), Math.floor(r() * 1e6), r() < 0.5, null], deep: { k: randomString(r, 5) } },
  };
}

function feed(bytes: Buffer, r: () => number, maxChunk: number): { frames: unknown[]; invalid: string[] } {
  const frames: unknown[] = [];
  const invalid: string[] = [];
  const d = new NdjsonDecoder((f) => frames.push(f), (l) => invalid.push(l));
  let pos = 0;
  while (pos < bytes.length) {
    const size = 1 + Math.floor(r() * maxChunk);
    d.push(bytes.subarray(pos, pos + size));
    pos += size;
  }
  d.end();
  return { frames, invalid };
}

describe('NdjsonDecoder', () => {
  for (const seed of [1, 7, 42, 1337, 2024, 99991]) {
    it(`fuzz seed ${seed}: random chunking reproduces every frame`, () => {
      const r = rng(seed);
      const expected: unknown[] = [];
      const expectedInvalid: string[] = [];
      let text = '';
      for (let i = 0; i < 300; i++) {
        const roll = r();
        if (roll < 0.08) text += r() < 0.5 ? '\n' : '   \r\n';                   // blank lines
        else if (roll < 0.14) {
          const junk = `not json ${randomString(r, 20).replace(/[\r\n]/g, '')} 😀`;
          text += `${junk}\n`;
          expectedInvalid.push(junk);
        } else {
          const f = randomFrame(r, i);
          expected.push(f);
          text += JSON.stringify(f) + (r() < 0.3 ? '\r\n' : '\n');
        }
      }
      const bytes = Buffer.from(text, 'utf8');
      for (const maxChunk of [1, 2, 3, 7, 64, 4096]) {
        const out = feed(bytes, rng(seed * 31 + maxChunk), maxChunk);
        expect(out.frames).toEqual(expected);
        expect(out.invalid.map((l) => l.trim())).toEqual(expectedInvalid.map((l) => l.trim()));
      }
    });
  }

  it('every split point inside a 4-byte character', () => {
    const line = Buffer.from(`${JSON.stringify({ type: 'x', s: '🧪中é' })}\n`, 'utf8');
    for (let cut = 0; cut <= line.length; cut++) {
      const frames: unknown[] = [];
      const d = new NdjsonDecoder((f) => frames.push(f), () => { throw new Error('invalid'); });
      d.push(line.subarray(0, cut));
      d.push(line.subarray(cut));
      expect(frames, `cut ${cut}`).toEqual([{ type: 'x', s: '🧪中é' }]);
    }
  });

  it('non-object JSON and garbage go to onInvalid; a final line without newline is flushed by end()', () => {
    const frames: unknown[] = [];
    const invalid: string[] = [];
    const d = new NdjsonDecoder((f) => frames.push(f), (l) => invalid.push(l));
    d.push(Buffer.from('42\n"str"\n[1,2]\nnull\n{"type":"ok"}\n{"type":"trunc'));
    expect(frames).toEqual([{ type: 'ok' }]);
    d.push(Buffer.from('ated"}'));
    expect(frames).toHaveLength(1);
    d.end();
    expect(frames).toEqual([{ type: 'ok' }, { type: 'truncated' }]);
    expect(invalid).toEqual(['42', '"str"', '[1,2]', 'null']);
    d.end();   // idempotent
    expect(frames).toHaveLength(2);
  });

  it('lines larger than 5 MB, fed in small chunks', () => {
    const big = '中😀x'.repeat(800_000);                     // ~6.4 MB of UTF-8
    const payload = Buffer.from(`${JSON.stringify({ type: 'user', big })}\n${JSON.stringify({ type: 'after' })}\n`, 'utf8');
    expect(payload.length).toBeGreaterThan(5 * 1024 * 1024);
    const frames: any[] = [];
    const d = new NdjsonDecoder((f) => frames.push(f), () => { throw new Error('invalid'); });
    for (let pos = 0; pos < payload.length; pos += 65_537) d.push(payload.subarray(pos, pos + 65_537));
    expect(frames).toHaveLength(2);
    expect(frames[0].big).toBe(big);
    expect(frames[1]).toEqual({ type: 'after' });
  });
});
