// The helper wire's codec and budgets (docs/ARCHITECTURE.md §5.21). The Swift twin is tested by `npm run test:helper`.
import { describe, expect, it } from 'vitest';
import {
  ACCESSIBILITY_METHODS, classifyInbound, CLICK_FEATURES, MENU_FEATURES, encodeFrame, FrameDecoder, FrameError, HELPER_PROTOCOL, HELPER_TIMEOUTS_MS, MAX_FRAME_BYTES,
  REQUIRED_FEATURES, timeoutFor, VIEW_FEATURES,
} from '../../../../src/main/computer/wire';

const frame = (json: string): Buffer => {
  const body = Buffer.from(json, 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
};

describe('frames', () => {
  it('round-trips a request', () => {
    const d = new FrameDecoder();
    expect(d.push(encodeFrame({ id: 1, m: 'hello', p: { protocol: HELPER_PROTOCOL, appVersion: '0.1.0' } }))).toEqual([
      { id: 1, m: 'hello', p: { protocol: 1, appVersion: '0.1.0' } },
    ]);
    expect(d.pending).toBe(0);
  });

  it('reassembles a frame split across chunks and splits several in one chunk', () => {
    const d = new FrameDecoder();
    const both = Buffer.concat([frame('{"id":1,"ok":true}'), frame('{"ev":"tcc","d":{}}')]);
    expect(d.push(both.subarray(0, 3))).toEqual([]);
    expect(d.push(both.subarray(3, 10))).toEqual([]);
    expect(d.push(both.subarray(10))).toEqual([{ id: 1, ok: true }, { ev: 'tcc', d: {} }]);
  });

  it('refuses an oversize frame from its header alone', () => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    expect(() => new FrameDecoder().push(head)).toThrow(FrameError);
    try {
      new FrameDecoder().push(head);
    } catch (e) {
      expect((e as FrameError).code).toBe('oversize');
    }
    // Exactly the limit is not oversize (the body just has not arrived).
    const edge = Buffer.alloc(4);
    edge.writeUInt32BE(MAX_FRAME_BYTES, 0);
    expect(new FrameDecoder().push(edge)).toEqual([]);
  });

  it('refuses JSON that is not an object, and bytes that are not JSON', () => {
    expect(() => new FrameDecoder().push(frame('[1]'))).toThrow(/not a JSON object/);
    expect(() => new FrameDecoder().push(frame('"x"'))).toThrow(/not a JSON object/);
    expect(() => new FrameDecoder().push(frame('null'))).toThrow(/not a JSON object/);
    expect(() => new FrameDecoder().push(frame('{nope'))).toThrow(/not valid JSON/);
  });

  it('will not encode an object over the limit', () => {
    expect(() => encodeFrame({ data: 'x'.repeat(MAX_FRAME_BYTES) })).toThrow(FrameError);
  });
});

describe('inbound frames, read leniently', () => {
  it('reads responses and events and ignores unknown fields', () => {
    expect(classifyInbound({ id: 3, ok: true, r: { a: 1 }, extra: 1 })).toEqual({ kind: 'response', frame: { id: 3, ok: true, r: { a: 1 } } });
    expect(classifyInbound({ id: 3, ok: false, e: { code: 'busy', message: 'm' } })).toEqual({
      kind: 'response', frame: { id: 3, ok: false, e: { code: 'busy', message: 'm' } },
    });
    expect(classifyInbound({ id: 3, ok: false })).toEqual({ kind: 'response', frame: { id: 3, ok: false, e: { code: 'internal', message: '' } } });
    // Phase C: a refusal may say what the helper found; anything but an object there is dropped.
    expect(classifyInbound({ id: 4, ok: false, e: { code: 'covered', message: 'm', data: { hit: { kind: 'window' } } } })).toEqual({
      kind: 'response', frame: { id: 4, ok: false, e: { code: 'covered', message: 'm', data: { hit: { kind: 'window' } } } },
    });
    expect(classifyInbound({ id: 4, ok: false, e: { code: 'covered', message: 'm', data: 'x' } })).toEqual({
      kind: 'response', frame: { id: 4, ok: false, e: { code: 'covered', message: 'm' } },
    });
    // A null result is kept (elementAt: nothing there).
    expect(classifyInbound({ id: 5, ok: true, r: null })).toEqual({ kind: 'response', frame: { id: 5, ok: true, r: null } });
    expect(classifyInbound({ ev: 'tcc', d: { screenRecording: 'granted' } })).toEqual({ kind: 'event', frame: { ev: 'tcc', d: { screenRecording: 'granted' } } });
    expect(classifyInbound({ ev: 'owner', d: 'nope' })).toEqual({ kind: 'event', frame: { ev: 'owner', d: {} } });
  });

  it('ignores what is neither', () => {
    expect(classifyInbound({ id: '3', ok: true })).toEqual({ kind: 'other' });
    expect(classifyInbound({ hello: 1 })).toEqual({ kind: 'other' });
  });
});

describe('budgets', () => {
  it('gives each method its timeout', () => {
    expect(timeoutFor('screenshot')).toBe(HELPER_TIMEOUTS_MS.screenshot);
    expect(timeoutFor('patch')).toBe(HELPER_TIMEOUTS_MS.screenshot);
    expect(timeoutFor('drag')).toBe(HELPER_TIMEOUTS_MS.input);
    expect(timeoutFor('scroll')).toBe(HELPER_TIMEOUTS_MS.input);
    expect(timeoutFor('hitTest')).toBe(3_000);
    expect(timeoutFor('click')).toBe(HELPER_TIMEOUTS_MS.input);
    expect(timeoutFor('type')).toBe(HELPER_TIMEOUTS_MS.input);
    expect(timeoutFor('requestPermission')).toBe(60_000);
    expect(timeoutFor('status')).toBe(3_000);
    expect(timeoutFor('ping')).toBe(3_000);
  });

  it('needs ping, status and quit of a Phase A helper', () => {
    expect([...REQUIRED_FEATURES].sort()).toEqual(['ping', 'quit', 'status']);
  });

  it('names what clicking needs, and which of it needs Accessibility', () => {
    expect(CLICK_FEATURES).toEqual(['hitTest', 'elementAt', 'focused', 'patch', 'activity', 'click', 'drag', 'scroll']);
    expect(ACCESSIBILITY_METHODS).toEqual(['elementAt', 'focused', 'click', 'drag', 'scroll', 'menuList', 'menuChoose']);
    // An app's own menus (the owner's decision of 2026-09-28): read and chosen through the helper's Accessibility, never a pointer event.
    expect(MENU_FEATURES).toEqual(['menuList', 'menuChoose']);
    expect(ACCESSIBILITY_METHODS.every((m) => CLICK_FEATURES.includes(m) || MENU_FEATURES.includes(m))).toBe(true);
    expect(CLICK_FEATURES.some((m) => VIEW_FEATURES.includes(m) || MENU_FEATURES.includes(m))).toBe(false);
    expect(timeoutFor('menuChoose')).toBe(HELPER_TIMEOUTS_MS.input);
    expect(timeoutFor('menuList')).toBe(HELPER_TIMEOUTS_MS.input);
  });
});
