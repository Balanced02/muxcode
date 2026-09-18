// Just enough Markdown for an assistant turn (DESIGN §6.1: "assistant text uses markdown").
//
// The renderer has a full Markdown component built on remark and shiki. Neither belongs on a phone: shiki ships megabytes of
// grammars and remark's plugin chain costs more per delta than the layout it feeds. What the transcript actually uses is a
// short list — headings, fenced code, bullets, numbered steps, quotes, rules, and inline code and emphasis — so this is a
// block splitter for exactly that, and everything it does not know stays plain text rather than being mangled.
//
// The one rule that matters for a streaming reply: an **unclosed** fence is still a code block. Claude writes the opening
// ``` several hundred milliseconds before the closing one, and a splitter that waited for the pair would reflow the whole
// paragraph into monospace the moment the fence closed.
//
// Pure TypeScript: no React, no React Native.

export type MarkdownBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; spans: InlineSpan[] }
  | { kind: 'paragraph'; spans: InlineSpan[] }
  | { kind: 'bullet'; marker: string; spans: InlineSpan[]; depth: number }
  | { kind: 'quote'; spans: InlineSpan[] }
  | { kind: 'code'; language?: string; text: string; open: boolean }
  | { kind: 'rule' };

export type InlineSpan =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'emphasis'; text: string }
  | { kind: 'link'; text: string; href: string };

const FENCE = /^\s{0,3}(```+|~~~+)\s*([^\s`]*)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const BULLET = /^(\s*)([-*+])\s+(.*)$/;
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;

/** Two spaces of indent per nesting level, capped: a deeply indented list still has to fit a 390 pt screen. */
const MAX_DEPTH = 3;

export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];

  const flush = () => {
    if (paragraph.length === 0) return;
    const text = paragraph.join('\n').trim();
    paragraph = [];
    if (text) blocks.push({ kind: 'paragraph', spans: parseInline(text) });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const marker = fence[1]![0]!;
      const body: string[] = [];
      let closed = false;
      for (i++; i < lines.length; i++) {
        const next = lines[i]!;
        // A closing fence is the same character, at least as long, and carries no info string.
        const end = FENCE.exec(next);
        if (end && end[1]![0] === marker && end[1]!.length >= fence[1]!.length && !end[2]) {
          closed = true;
          break;
        }
        body.push(next);
      }
      const language = fence[2] ? fence[2] : undefined;
      blocks.push({ kind: 'code', text: body.join('\n'), open: !closed, ...(language ? { language } : {}) });
      continue;
    }

    if (line.trim() === '') {
      flush();
      continue;
    }

    if (RULE.test(line)) {
      flush();
      blocks.push({ kind: 'rule' });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', level: heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6, spans: parseInline(heading[2]!.replace(/\s+#+\s*$/, '')) });
      continue;
    }

    const quote = QUOTE.exec(line);
    if (quote) {
      flush();
      blocks.push({ kind: 'quote', spans: parseInline(quote[1]!) });
      continue;
    }

    const bullet = BULLET.exec(line);
    if (bullet) {
      flush();
      blocks.push({ kind: 'bullet', marker: '•', depth: depthOf(bullet[1]!), spans: parseInline(bullet[3]!) });
      continue;
    }

    const ordered = ORDERED.exec(line);
    if (ordered) {
      flush();
      blocks.push({ kind: 'bullet', marker: `${Number(ordered[2])}.`, depth: depthOf(ordered[1]!), spans: parseInline(ordered[3]!) });
      continue;
    }

    paragraph.push(line);
  }
  flush();
  return blocks;
}

function depthOf(indent: string): number {
  return Math.min(MAX_DEPTH, Math.floor(indent.replace(/\t/g, '  ').length / 2));
}

// `code`, **strong**, *emphasis*, _emphasis_ and [text](href). Ordered so a backtick run wins: a ** inside code stays literal.
// A link's href may hold no bracket of its own, so `[x](javascript:alert(1))` matches nothing at all and stays plain text — a
// href that has to be repaired before it is safe is one this renderer should not be recognising in the first place.
const INLINE = /(`+)([\s\S]*?)\1|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])|(?<![\w_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\w_])|\[([^\]\n]*)\]\(([^()\s]+)\)/g;

/** Only safe schemes are kept as links; anything else renders as its own text, which is the honest thing to show. */
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

export function parseInline(source: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let at = 0;
  INLINE.lastIndex = 0;
  for (let m = INLINE.exec(source); m !== null; m = INLINE.exec(source)) {
    if (m.index > at) spans.push({ kind: 'text', text: source.slice(at, m.index) });
    if (m[2] !== undefined) spans.push({ kind: 'code', text: m[2].replace(/^ (.*) $/, '$1') });
    else if (m[3] !== undefined) spans.push({ kind: 'strong', text: m[3] });
    else if (m[4] !== undefined) spans.push({ kind: 'strong', text: m[4] });
    else if (m[5] !== undefined) spans.push({ kind: 'emphasis', text: m[5] });
    else if (m[6] !== undefined) spans.push({ kind: 'emphasis', text: m[6] });
    else if (m[7] !== undefined && m[8] !== undefined) {
      const text = m[7] || m[8];
      spans.push(SAFE_HREF.test(m[8]) ? { kind: 'link', text, href: m[8] } : { kind: 'text', text: m[0] });
    }
    at = m.index + m[0].length;
  }
  if (at < source.length) spans.push({ kind: 'text', text: source.slice(at) });
  return spans.length > 0 ? spans : [{ kind: 'text', text: source }];
}
