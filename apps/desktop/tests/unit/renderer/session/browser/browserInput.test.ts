// @vitest-environment jsdom
// The in-app browser's pure input mapping (components/session/browser/browserInput.ts; ARCHITECTURE §5.19a, DESIGN §6.14 · §7, TF 5.14):
// points and wheel deltas into page CSS px, buttons and modifiers into CDP's, and the keyboard routing table — the browser's own keys,
// the clipboard channel, what MuxCode keeps, and what the page gets (with which text).
import { describe, expect, it } from 'vitest';
import {
  appKeepsCombo, browserCommandFor, buttonsOf, clickCountOf, clipboardActionFor, isImeKey, keyEventFor, modifiersOf, mouseButtonOf, pagePoint,
  wheelDelta, WHEEL_LINE_PX, type FrameSpace,
} from '../../../../../src/renderer/src/components/session/browser/browserInput';

const MAC = true;
const k = (key: string, o: Partial<{ code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; keyCode: number; location: number; repeat: boolean }> = {}) => ({
  key, code: o.code ?? (key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key), metaKey: false, ctrlKey: false, altKey: false,
  shiftKey: false, keyCode: 0, location: 0, repeat: false, ...o,
});
const cmd = (key: string, o: Parameters<typeof k>[1] = {}) => k(key, { metaKey: true, ...o });

describe('pointer and wheel mapping', () => {
  const space = (o: Partial<FrameSpace> = {}): FrameSpace => ({ left: 100, top: 50, width: 800, height: 500, viewportWidth: 800, viewportHeight: 500, ...o });

  it('maps a point 1:1, scaled (a narrow dock drawing an 800 px page in 360 px) and letterboxed (the canvas offset in the stage)', () => {
    expect(pagePoint(500, 300, space())).toEqual({ x: 400, y: 250 });
    // 0.45: 800 page px drawn 360 wide.
    expect(pagePoint(100 + 180, 50 + 90, space({ width: 360, height: 225 }))).toEqual({ x: 400, y: 200 });
    // Letterboxed: the canvas starts at 260 in the stage; the stage's own offset is irrelevant, only the canvas rect counts.
    expect(pagePoint(260, 50, space({ left: 260 }))).toEqual({ x: 0, y: 0 });
    // Unclamped: a drag that leaves the canvas keeps its direction.
    expect(pagePoint(50, 20, space())).toEqual({ x: -50, y: -30 });
  });

  it('is zoom-independent: the rect and clientX are both MuxCode CSS px, so only their ratio to the viewport matters', () => {
    // At 125 % UI zoom a 1000-page-px viewport lays out in an 800-MuxCode-px canvas.
    expect(pagePoint(100 + 400, 50 + 250, space({ viewportWidth: 1000, viewportHeight: 625 }))).toEqual({ x: 500, y: 312.5 });
  });

  it('wheel: pixels, lines (40 px) and pages (the canvas height), then the same ratio as a point', () => {
    expect(wheelDelta({ deltaX: 3, deltaY: 120, deltaMode: 0 }, space())).toEqual({ deltaX: 3, deltaY: 120 });
    expect(wheelDelta({ deltaX: 0, deltaY: 3, deltaMode: 1 }, space())).toEqual({ deltaX: 0, deltaY: 3 * WHEEL_LINE_PX });
    expect(wheelDelta({ deltaX: 0, deltaY: 1, deltaMode: 2 }, space())).toEqual({ deltaX: 0, deltaY: 500 });
    expect(wheelDelta({ deltaX: 0, deltaY: 90, deltaMode: 0 }, space({ width: 360, height: 225 }))).toEqual({ deltaX: 0, deltaY: 200 });
    expect(wheelDelta({ deltaX: Number.NaN, deltaY: 10, deltaMode: 0 }, space())).toEqual({ deltaX: 0, deltaY: 10 });
  });

  it('buttons, click counts and modifiers in CDP terms', () => {
    expect([0, 1, 2, 3, 4, 5, -1].map(mouseButtonOf)).toEqual(['left', 'middle', 'right', 'back', 'forward', 'none', 'none']);
    expect([0, 1, 2, 3, 4, 7].map(clickCountOf)).toEqual([1, 1, 2, 3, 4, 4]);
    expect(buttonsOf(1)).toBe(1);
    expect(buttonsOf(64 + 3)).toBe(3);
    expect(modifiersOf({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false })).toBe(1);
    expect(modifiersOf({ altKey: false, ctrlKey: true, metaKey: false, shiftKey: false })).toBe(2);
    expect(modifiersOf({ altKey: false, ctrlKey: false, metaKey: true, shiftKey: false })).toBe(4);
    expect(modifiersOf({ altKey: true, ctrlKey: true, metaKey: true, shiftKey: true })).toBe(15);
  });
});

describe('keyboard routing (DESIGN §7)', () => {
  it('the browser keeps ⌘L, ⌘R, ⌘⇧R, ⌘T, ⌘W, ⌘[ and ⌘], and F6 / ⇧F6', () => {
    expect(browserCommandFor(cmd('l'), MAC)).toBe('focusAddress');
    expect(browserCommandFor(cmd('r'), MAC)).toBe('reload');
    expect(browserCommandFor(cmd('R', { shiftKey: true, code: 'KeyR' }), MAC)).toBe('hardReload');
    expect(browserCommandFor(cmd('t'), MAC)).toBe('newTab');
    expect(browserCommandFor(cmd('w'), MAC)).toBe('closeTab');
    expect(browserCommandFor(cmd('[', { code: 'BracketLeft' }), MAC)).toBe('back');
    expect(browserCommandFor(cmd(']', { code: 'BracketRight' }), MAC)).toBe('forward');
    expect(browserCommandFor(k('F6'), MAC)).toBe('focusAddress');
    expect(browserCommandFor(k('F6', { shiftKey: true }), MAC)).toBe('focusAddress');
    // Not commands: without ⌘, with ⌥ or ⌃ as well, ⇧ on anything but R.
    expect(browserCommandFor(k('l'), MAC)).toBeUndefined();
    expect(browserCommandFor(cmd('l', { altKey: true }), MAC)).toBeUndefined();
    expect(browserCommandFor(cmd('w', { ctrlKey: true }), MAC)).toBeUndefined();
    expect(browserCommandFor(cmd('W', { shiftKey: true, code: 'KeyW' }), MAC)).toBeUndefined();
    expect(browserCommandFor(cmd('{', { shiftKey: true, code: 'BracketLeft' }), MAC)).toBeUndefined();
  });

  it('matches by the typed character first, then the physical key (AZERTY, Cyrillic)', () => {
    // AZERTY: the key labelled W sits on KeyZ; ⌘ + that key is ⌘W.
    expect(browserCommandFor(cmd('w', { code: 'KeyZ' }), MAC)).toBe('closeTab');
    // Cyrillic: "д" on KeyL is still ⌘L by position.
    expect(browserCommandFor(cmd('д', { code: 'KeyL' }), MAC)).toBe('focusAddress');
    expect(clipboardActionFor(cmd('с', { code: 'KeyC' }), MAC)).toBe('copy');
  });

  it('⌘C / ⌘X / ⌘V and ⌥⇧⌘V go to the clipboard channel; nothing else does', () => {
    expect(clipboardActionFor(cmd('c'), MAC)).toBe('copy');
    expect(clipboardActionFor(cmd('x'), MAC)).toBe('cut');
    expect(clipboardActionFor(cmd('v'), MAC)).toBe('paste');
    expect(clipboardActionFor(cmd('√', { altKey: true, shiftKey: true, code: 'KeyV' }), MAC)).toBe('paste');
    expect(clipboardActionFor(cmd('V', { shiftKey: true, code: 'KeyV' }), MAC)).toBeUndefined();
    expect(clipboardActionFor(k('c'), MAC)).toBeUndefined();
    expect(clipboardActionFor(k('c', { ctrlKey: true }), MAC)).toBeUndefined();
  });

  it('MuxCode keeps its registry shortcuts except the page-owned ones, and the system combos', () => {
    // Registry, kept: ⌘1–7, ⌘J, ⌘⇧J, ⌘⇧C, ⌘O, ⌘,, ⌘⇧A, ⌘N, ⌘⇧N, zoom.
    for (const e of [
      cmd('1', { code: 'Digit1' }), cmd('7', { code: 'Digit7' }), cmd('j'), cmd('J', { shiftKey: true, code: 'KeyJ' }), cmd('C', { shiftKey: true, code: 'KeyC' }),
      cmd('o'), cmd(',', { code: 'Comma' }), cmd('A', { shiftKey: true, code: 'KeyA' }), cmd('n'), cmd('N', { shiftKey: true, code: 'KeyN' }),
      cmd('=', { code: 'Equal' }), cmd('-', { code: 'Minus' }), cmd('0', { code: 'Digit0' }),
    ]) expect(appKeepsCombo(e, MAC), `${e.shiftKey ? '⇧' : ''}⌘${e.key}`).toBe(true);
    // System: ⌘Q ⌘H ⌥⌘H ⌘M ⇧⌘W ⌃⌘F ⌘` and ⌃⌘Space (Emoji & Symbols: never prevented, C17).
    for (const e of [
      cmd('q'), cmd('h'), cmd('˙', { altKey: true, code: 'KeyH' }), cmd('m'), cmd('W', { shiftKey: true, code: 'KeyW' }), cmd('f', { ctrlKey: true }),
      cmd('`', { code: 'Backquote' }), cmd(' ', { ctrlKey: true, code: 'Space' }),
    ]) expect(appKeepsCombo(e, MAC), JSON.stringify(e)).toBe(true);
    // The page's: ⌘[ ⌘F ⌘K (a web app's own back, find and palette), and everything else.
    for (const e of [cmd('[', { code: 'BracketLeft' }), cmd('f'), cmd('k'), cmd('a'), cmd('z'), cmd('Z', { shiftKey: true, code: 'KeyZ' }), cmd('s'), cmd('p'),
      k('a'), k('Enter'), k('Escape'), k('Tab'), k('ArrowLeft', { shiftKey: true })]) {
      expect(appKeepsCombo(e, MAC), JSON.stringify(e)).toBe(false);
    }
  });

  it('keyEventFor: text only on a press, "\\r" for Enter, the character for one printable key without ⌘ or ⌃', () => {
    expect(keyEventFor(k('a', { keyCode: 65 }), 'down')).toEqual({ kind: 'key', type: 'down', key: 'a', code: 'KeyA', keyCode: 65, location: 0, repeat: false, modifiers: 0, text: 'a' });
    expect(keyEventFor(k('a', { keyCode: 65 }), 'up')).not.toHaveProperty('text');
    expect(keyEventFor(k('A', { shiftKey: true, code: 'KeyA' }), 'down')?.text).toBe('A');
    expect(keyEventFor(k('å', { altKey: true, code: 'KeyA' }), 'down')?.text).toBe('å');
    expect(keyEventFor(k(' ', { code: 'Space' }), 'down')?.text).toBe(' ');
    expect(keyEventFor(k('Enter', { code: 'Enter' }), 'down')?.text).toBe('\r');
    expect(keyEventFor(k('Enter', { code: 'NumpadEnter', location: 3 }), 'down')).toMatchObject({ text: '\r', location: 3 });
    for (const named of ['Backspace', 'Tab', 'ArrowLeft', 'Escape', 'Dead', 'F2', 'Meta']) expect(keyEventFor(k(named), 'down')?.text, named).toBeUndefined();
    expect(keyEventFor(cmd('a'), 'down')).toMatchObject({ modifiers: 4 });
    expect(keyEventFor(cmd('a'), 'down')?.text).toBeUndefined();
    expect(keyEventFor(k('a', { ctrlKey: true }), 'down')?.text).toBeUndefined();
    expect(keyEventFor(k('a', { repeat: true }), 'down')?.repeat).toBe(true);
    expect(keyEventFor(k(''), 'down')).toBeUndefined();
  });

  it('the IME\'s keys never reach the page as keys', () => {
    expect(isImeKey({ keyCode: 229, key: 'a' })).toBe(true);
    expect(isImeKey({ key: 'Process' })).toBe(true);
    expect(isImeKey({ isComposing: true, key: 'n' })).toBe(true);
    expect(isImeKey({ key: 'Dead', keyCode: 0 })).toBe(false);
    expect(isImeKey({ key: 'a', keyCode: 65 })).toBe(false);
  });
});
