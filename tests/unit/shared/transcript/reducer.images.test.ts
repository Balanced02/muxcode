// Tool-result images (ARCHITECTURE §5.8 Tool images, TF 5.13 screenshots): a base64 image block goes through the state's sink and only the
// URL it returns stays on the item; without a sink the result keeps its "[image]" text only.
import { describe, expect, it } from 'vitest';
import type { ChatItem, ToolResultImage } from '@shared/chat';
import { MAX_RESULT_IMAGES, applyFrame, createTranscriptState, itemsFromRecords, type ToolImageSink } from '@shared/transcript/reducer';
import { assistant, toolResultFrame, toolUse } from './frames';

const T0 = Date.UTC(2026, 8, 17, 10, 0, 0);
const image = (data: string, mediaType = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
const tool = (items: ChatItem[]) => items.find((i): i is Extract<ChatItem, { kind: 'tool_use' }> => i.kind === 'tool_use');

function sink(): { fn: ToolImageSink; seen: { mediaType: string; data: string }[] } {
  const seen: { mediaType: string; data: string }[] = [];
  return {
    seen,
    fn: (img) => {
      seen.push(img);
      return img.mediaType === 'image/bmp' ? undefined : { src: `muxcode-image://tool/${img.data}.png`, mediaType: img.mediaType };
    },
  };
}

describe('tool result images', () => {
  it('live frames: images reach the sink in order and the item carries only their URLs; text blocks stay the result text', () => {
    const { fn, seen } = sink();
    const s = createTranscriptState({ images: fn });
    applyFrame(s, assistant('msg_1', toolUse('toolu_1', 'mcp__claude-in-chrome__computer', { action: 'screenshot', tabId: 7 })), { segmentIndex: 0, now: T0 });
    applyFrame(s, toolResultFrame('toolu_1', [{ type: 'text', text: 'Captured' }, image('aaaa'), image('bbbb', 'image/jpeg'), image('cccc', 'image/bmp')]), { segmentIndex: 0, now: T0 + 1 });
    const item = tool(s.items)!;
    expect(item.status).toBe('done');
    expect(item.result).toMatchObject({ text: 'Captured\n[image]\n[image]\n[image]', isError: false });
    expect(item.result!.images).toEqual<ToolResultImage[]>([
      { src: 'muxcode-image://tool/aaaa.png', mediaType: 'image/png' },
      { src: 'muxcode-image://tool/bbbb.png', mediaType: 'image/jpeg' },
    ]);
    expect(seen.map((x) => x.data)).toEqual(['aaaa', 'bbbb', 'cccc']);
    expect(JSON.stringify(s.items)).not.toContain('"data"');
  });

  it('without a sink (or a url/non-base64 source) nothing is kept but the text; at most MAX_RESULT_IMAGES per result', () => {
    const plain = createTranscriptState();
    applyFrame(plain, assistant('msg_1', toolUse('toolu_1', 'mcp__x__shot', {})), { segmentIndex: 0, now: T0 });
    applyFrame(plain, toolResultFrame('toolu_1', [image('aaaa')]), { segmentIndex: 0, now: T0 + 1 });
    expect(tool(plain.items)!.result).toEqual({ text: '[image]', isError: false });

    const { fn } = sink();
    const s = createTranscriptState({ images: fn });
    applyFrame(s, assistant('msg_2', toolUse('toolu_2', 'mcp__x__shots', {})), { segmentIndex: 0, now: T0 });
    const many = Array.from({ length: MAX_RESULT_IMAGES + 5 }, (_, i) => image(`img${i}`));
    applyFrame(s, toolResultFrame('toolu_2', [{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }, ...many]), { segmentIndex: 0, now: T0 + 1 });
    expect(tool(s.items)!.result!.images).toHaveLength(MAX_RESULT_IMAGES);
  });

  it('transcript records (history) use the sink passed to itemsFromRecords', () => {
    const { fn } = sink();
    const records = [
      { type: 'assistant', uuid: '00000000-0000-4000-8000-000000000001', timestamp: '2026-09-17T10:00:00.000Z',
        message: { id: 'msg_h', role: 'assistant', content: [toolUse('toolu_h', 'mcp__claude-in-chrome__computer', { action: 'screenshot' })] } },
      { type: 'user', uuid: '00000000-0000-4000-8000-000000000002', timestamp: '2026-09-17T10:00:01.000Z',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_h', content: [image('hist')] }] } },
    ];
    expect(tool(itemsFromRecords(records, { segmentIndex: 0 }, { images: fn }))!.result!.images).toEqual([{ src: 'muxcode-image://tool/hist.png', mediaType: 'image/png' }]);
    expect(tool(itemsFromRecords(records, { segmentIndex: 0 }))!.result!.images).toBeUndefined();
  });
});
