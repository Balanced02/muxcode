// Assistant markdown, and the one rule a streaming reply depends on: an unclosed fence is still a code block.

import { describe, expect, it } from 'vitest';

import { parseInline, parseMarkdown } from '@mobile/session/markdown';

/** Written rather than typed, so the source of this file has no literal newline inside a string. */
const BREAK = '\n';

const lines = (...parts: string[]) => parts.join(BREAK);

describe('blocks', () => {
  it('reads headings, paragraphs, bullets, numbers, quotes and rules', () => {
    const blocks = parseMarkdown(
      lines('## What I changed', '', 'Two files.', '', '- the reducer', '- the test', '', '1. run it', '', '> careful', '', '---'),
    );
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'bullet', 'bullet', 'bullet', 'quote', 'rule']);
    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 2 });
    expect(blocks[2]).toMatchObject({ kind: 'bullet', marker: '\u2022', depth: 0 });
    expect(blocks[4]).toMatchObject({ kind: 'bullet', marker: '1.' });
    expect(blocks[5]).toMatchObject({ kind: 'quote' });
  });

  it('nests an indented bullet, and caps how far it may go', () => {
    const blocks = parseMarkdown(lines('- one', '  - two', '            - deep'));
    expect(blocks.map((b) => (b.kind === 'bullet' ? b.depth : -1))).toEqual([0, 1, 3]);
  });

  it('joins the lines of a paragraph and separates on a blank line', () => {
    const blocks = parseMarkdown(lines('one', 'two', '', 'three'));
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ kind: 'paragraph' });
  });

  it('keeps a fenced block whole, with its language, and marks an unclosed one open', () => {
    const closed = parseMarkdown(lines('```ts', 'const a = 1;', '```', 'after'));
    expect(closed[0]).toEqual({ kind: 'code', language: 'ts', text: 'const a = 1;', open: false });
    expect(closed[1]).toMatchObject({ kind: 'paragraph' });

    // Mid-stream: Claude has written the opening fence and half the body. It must already read as code.
    const streaming = parseMarkdown(lines('```ts', 'const a = 1;'));
    expect(streaming).toEqual([{ kind: 'code', language: 'ts', text: 'const a = 1;', open: true }]);
  });

  it('does not treat a heading or a bullet inside a fence as one', () => {
    const blocks = parseMarkdown(lines('```', '# not a heading', '- not a bullet', '```'));
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ kind: 'code', text: lines('# not a heading', '- not a bullet') });
  });

  it('is empty for empty text, and never throws on rubbish', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(() => parseMarkdown('*'.repeat(500))).not.toThrow();
    expect(() => parseMarkdown(lines('```', '`'))).not.toThrow();
  });
});

describe('inline spans', () => {
  it('reads code, strong and emphasis', () => {
    expect(parseInline('run `npm test` now')).toEqual([
      { kind: 'text', text: 'run ' },
      { kind: 'code', text: 'npm test' },
      { kind: 'text', text: ' now' },
    ]);
    expect(parseInline('**bold** and *soft*')).toEqual([
      { kind: 'strong', text: 'bold' },
      { kind: 'text', text: ' and ' },
      { kind: 'emphasis', text: 'soft' },
    ]);
  });

  it('lets a backtick run win, so punctuation inside code stays literal', () => {
    expect(parseInline('`a ** b`')).toEqual([{ kind: 'code', text: 'a ** b' }]);
  });

  it('leaves a snake_case identifier alone', () => {
    expect(parseInline('call some_long_name here')).toEqual([{ kind: 'text', text: 'call some_long_name here' }]);
  });

  it('keeps a safe link and renders an unsafe one as its own text', () => {
    expect(parseInline('[docs](https://example.com/a)')).toEqual([{ kind: 'link', text: 'docs', href: 'https://example.com/a' }]);
    expect(parseInline('[x](javascript:alert(1))')).toEqual([{ kind: 'text', text: '[x](javascript:alert(1))' }]);
  });

  it('always returns at least the text it was given', () => {
    expect(parseInline('plain')).toEqual([{ kind: 'text', text: 'plain' }]);
  });
});
