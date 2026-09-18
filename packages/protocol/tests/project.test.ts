// The projection (docs/REMOTE.md §2.4 step 4): a transcript small enough for a phone, and the desktop's own items untouched.

import { describe, expect, it } from 'vitest';
import type { ChatItem, ToolResultView } from '@shared/chat';
import { MAX_STRUCTURED_CHARS, MAX_TOOL_RESULT_CHARS } from '@shared/transcript/reducer';
import {
  WIRE_STRUCTURED_CHARS, WIRE_THINKING_CHARS, WIRE_TOOL_TEXT_CHARS, projectItem, projectItems,
} from '@protocol/project';
import type { KeptBytes } from '@protocol/project';

const SHA = 'ab'.repeat(32);
const OTHER_SHA = 'cd'.repeat(32);

const tool = (result: ToolResultView | undefined, id = 'tu-item-1'): ChatItem =>
  ({ kind: 'tool_use', id, toolUseId: 'tu-1', name: 'Read', input: { file_path: '/Users/alex/Projects/harbor/src/main.ts' }, status: 'done', result, ts: 10, segmentIndex: 0 });

describe('trimming', () => {
  it('is far below the desktop caps, which is the whole point', () => {
    expect(WIRE_TOOL_TEXT_CHARS).toBeLessThan(MAX_TOOL_RESULT_CHARS);
    expect(WIRE_STRUCTURED_CHARS).toBeLessThan(MAX_STRUCTURED_CHARS);
  });

  it('trims a tool result and flags it, keeping the full bytes for the host', () => {
    const text = 'x'.repeat(MAX_TOOL_RESULT_CHARS);
    const item = tool({ text, isError: false });
    const kept: KeptBytes[] = [];
    const out = projectItem(item, { keep: (k) => kept.push(k) });
    expect(out).not.toBe(item);
    expect(out.kind === 'tool_use' && out.result?.text.length).toBe(WIRE_TOOL_TEXT_CHARS);
    expect(out.kind === 'tool_use' && out.result?.truncated).toBe(true);
    expect(kept).toEqual([{ itemId: 'tu-item-1', part: 'result.text', value: text }]);
    // the desktop's own item is untouched
    expect(item.kind === 'tool_use' && item.result?.text.length).toBe(MAX_TOOL_RESULT_CHARS);
    expect(item.kind === 'tool_use' && item.result?.truncated).toBeUndefined();
  });

  it('leaves a small result exactly as it is, same object', () => {
    const item = tool({ text: 'export const a = 1;\n', isError: false, structured: { lines: 1 } });
    expect(projectItem(item)).toBe(item);
    expect(projectItems([item])[0]).toBe(item);
  });

  it('drops a large structured result rather than shipping half a shape', () => {
    const structured = { file: { content: 'y'.repeat(WIRE_STRUCTURED_CHARS * 2) } };
    const item = tool({ text: 'ok', isError: false, structured });
    const kept: KeptBytes[] = [];
    const out = projectItem(item, { keep: (k) => kept.push(k) });
    expect(out.kind === 'tool_use' && out.result?.structured).toBeUndefined();
    expect(out.kind === 'tool_use' && out.result && 'structured' in out.result).toBe(false);
    expect(out.kind === 'tool_use' && out.result?.structuredTruncated).toBe(true);
    expect(kept.map((k) => k.part)).toEqual(['result.structured']);
    expect(item.kind === 'tool_use' && item.result?.structured).toBe(structured);
  });

  it('keeps a small structured result', () => {
    const item = tool({ text: 'ok', isError: false, structured: { lines: 3 } });
    expect(projectItem(item)).toBe(item);
  });

  it('trims thinking', () => {
    const text = 'z'.repeat(WIRE_THINKING_CHARS + 10);
    const item: ChatItem = { kind: 'thinking', id: 'th-1', text, ts: 1, segmentIndex: 0 };
    const kept: KeptBytes[] = [];
    const out = projectItem(item, { keep: (k) => kept.push(k) });
    expect(out.kind === 'thinking' && out.text.length).toBe(WIRE_THINKING_CHARS);
    expect(kept).toEqual([{ itemId: 'th-1', part: 'thinking', value: text }]);
  });

  it('honours caps the caller chooses (a low-data connection can trim harder)', () => {
    const item = tool({ text: 'abcdefghij', isError: false });
    const out = projectItem(item, { toolTextChars: 4 });
    expect(out.kind === 'tool_use' && out.result?.text).toBe('abcd');
  });
});

describe('images', () => {
  it('rewrites a content-addressed tool image to a blob ref', () => {
    const item = tool({ text: 'screenshot', isError: false, images: [{ src: `muxcode-image://tool/${SHA}.png`, mediaType: 'image/png' }] });
    const out = projectItem(item);
    expect(out.kind === 'tool_use' && out.result?.images).toEqual([{ src: `muxblob://${SHA}`, mediaType: 'image/png' }]);
    expect(item.kind === 'tool_use' && item.result?.images?.[0]?.src).toBe(`muxcode-image://tool/${SHA}.png`);
  });

  it('drops an image this connection cannot serve, rather than leaving one that will never load', () => {
    const item = tool({ text: 'inline', isError: false, images: [{ src: 'data:image/png;base64,AAAA', mediaType: 'image/png' }] });
    const out = projectItem(item);
    expect(out.kind === 'tool_use' && out.result && 'images' in out.result).toBe(false);
  });

  it('lets the host decide the ref, so the connection serves only what it registered', () => {
    const item = tool({
      text: 'two shots',
      isError: false,
      images: [{ src: `muxcode-image://tool/${SHA}.png`, mediaType: 'image/png' }, { src: `muxcode-image://tool/${OTHER_SHA}.png`, mediaType: 'image/png' }],
    });
    const out = projectItem(item, { imageRef: (src) => (src.includes(SHA) ? `muxblob://${SHA}` : undefined) });
    expect(out.kind === 'tool_use' && out.result?.images).toEqual([{ src: `muxblob://${SHA}`, mediaType: 'image/png' }]);
  });
});

describe('projectItems', () => {
  it('clones only what it touched', () => {
    const small = tool({ text: 'ok', isError: false }, 'tu-small');
    const big = tool({ text: 'x'.repeat(WIRE_TOOL_TEXT_CHARS + 1), isError: false }, 'tu-big');
    const user: ChatItem = { kind: 'user', id: 'u-1', text: 'read main.ts', ts: 1, segmentIndex: 0 };
    const out = projectItems([user, small, big]);
    expect(out[0]).toBe(user);
    expect(out[1]).toBe(small);
    expect(out[2]).not.toBe(big);
  });

  it('leaves a tool call with no result alone', () => {
    const item = tool(undefined);
    expect(projectItem(item)).toBe(item);
  });
});
