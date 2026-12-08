// The projection (docs/REMOTE.md §2.4 step 4): a transcript small enough for a phone, and the desktop's own items untouched.

import { describe, expect, it } from 'vitest';
import type { ChatItem, ToolResultView } from '@shared/chat';
import { MAX_STRUCTURED_CHARS, MAX_TOOL_RESULT_CHARS } from '@shared/transcript/reducer';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import {
  WIRE_STRUCTURED_CHARS, WIRE_THINKING_CHARS, WIRE_TOOL_TEXT_CHARS, projectAgentActivity, projectItem, projectItems,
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

  it('never sends a picture of the Mac: a muxcode-computer screenshot loses its images before any ref is made (ARCHITECTURE §5.21)', () => {
    const shot: ChatItem = {
      kind: 'tool_use', id: 'tu-shot', toolUseId: 'tu-2', name: 'mcp__muxcode-computer__screenshot', input: { app: 'com.apple.Preview' }, status: 'done', ts: 11,
      segmentIndex: 0, result: { text: 'Screenshot 1 of Preview on display 1', isError: false, images: [{ src: `muxcode-image://tool/${SHA}.png`, mediaType: 'image/png' }] },
    };
    const pageShot = tool({ text: 'page', isError: false, images: [{ src: `muxcode-image://tool/${OTHER_SHA}.png`, mediaType: 'image/png' }] }, 'tu-page');
    const asked: string[] = [];
    const out = projectItems([shot, { ...pageShot, name: 'mcp__playwright__browser_take_screenshot' } as ChatItem], {
      imageRef: (src) => {
        asked.push(src);
        return `muxblob://${src.slice(-68, -4)}`;
      },
    });
    const [computer, page] = out;
    expect(computer!.kind === 'tool_use' && computer!.result).toEqual({ text: 'Screenshot 1 of Preview on display 1', isError: false });
    // Another server's picture beside it is a picture of a web page, not of the Mac: it still goes as a blob ref.
    expect(page!.kind === 'tool_use' && page!.result?.images).toEqual([{ src: `muxblob://${OTHER_SHA}`, mediaType: 'image/png' }]);
    expect(asked).toEqual([`muxcode-image://tool/${OTHER_SHA}.png`]);
    // The desktop's own item is untouched.
    expect(shot.kind === 'tool_use' && shot.result?.images).toHaveLength(1);
    // A nested one (an agent's own call) is stripped the same way.
    const nested = { ...shot, id: 'tu-nested', parentToolUseId: 'tu-agent' } as ChatItem;
    const n = projectItem(nested);
    expect(n.kind === 'tool_use' && n.result && 'images' in n.result).toBe(false);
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

describe('projectAgentActivity (ARCHITECTURE §5.8f)', () => {
  const base = { recent: [], updatedAt: 10 };
  const call = { toolUseId: 'toolu_1', tool: 'WebFetch', target: 'example.com/berths', status: 'ok' as const, at: 5, text: 'fetch example.com' };
  const agents: AgentActivity[] = [
    {
      ...base, agentId: 'a1', state: 'thinking',
      current: {
        ...call, preview: {
          kind: 'web', url: 'https://example.com/berths', domain: 'example.com', secure: true, prompt: 'Price?', result: 'A berth costs 42.',
          snapshot: { state: 'ready', id: 'ab'.repeat(16), src: `muxcode-image://snapshot/${'ab'.repeat(16)}.jpg`, width: 1024, height: 640 },
        },
      },
    },
    {
      ...base, agentId: 'a2', state: 'tool',
      current: {
        ...call, tool: 'Read', status: 'running', text: 'read src/berths.ts', preview: {
          kind: 'read', path: 'src/berths.ts', startLine: 6, endLine: 8,
          content: { state: 'lines', firstLine: 3, lines: ['// three', 'export function freeBerths() {}'], totalLines: 20 },
        },
      },
    },
    { ...base, agentId: 'a3', state: 'tool', current: { ...call, tool: 'Bash', text: 'bash ls', preview: { kind: 'bash', command: 'ls' } } },
    { ...base, agentId: 'a4', state: 'thinking' },
  ];

  it('drops the page picture and the file lines, keeps everything else, and never mutates its input', () => {
    const before = JSON.stringify(agents);
    const out = projectAgentActivity(agents);
    expect(JSON.stringify(agents)).toBe(before);
    expect(out).toHaveLength(4);
    expect(out[0]!.current!.preview).toEqual({
      kind: 'web', url: 'https://example.com/berths', domain: 'example.com', secure: true, prompt: 'Price?', result: 'A berth costs 42.',
    });
    expect(out[0]).toMatchObject({ agentId: 'a1', state: 'thinking', current: { toolUseId: 'toolu_1', status: 'ok' } });
    expect(out[1]!.current!.preview).toEqual({ kind: 'read', path: 'src/berths.ts', startLine: 6, endLine: 8 });
    expect(out[2]).toBe(agents[2]);   // nothing to drop: the same object
    expect(out[3]).toBe(agents[3]);
    expect(JSON.stringify(out)).not.toContain('muxcode-image');
    expect(JSON.stringify(out)).not.toContain('freeBerths');
  });
});
