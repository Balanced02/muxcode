// The owner's keys as CDP key events (ARCHITECTURE §5.19a, TF 5.14): text only on a typing down, the Mac's editing commands that Chrome needs
// to act on a key sent over DevTools (Backspace, ⌘A, ⌘Z, …), the letter-based lookup that keeps ⌘A working on other layouts, and the clipboard
// combos that never go to the page as keys.
import { describe, expect, it } from 'vitest';
import type { BrowserInputEvent } from '@shared/browser';
import { cdpKeyParams, commandCodeOf, isClipboardCombo, MAC_EDITING_COMMANDS, macCommandsFor } from '../../../../src/main/browser/keys';

type Key = Extract<BrowserInputEvent, { kind: 'key' }>;
const key = (o: Partial<Key> & Pick<Key, 'key' | 'code'>): Key => ({ kind: 'key', type: 'down', keyCode: 0, location: 0, repeat: false, modifiers: 0, ...o });

describe('cdpKeyParams', () => {
  it('types a letter: keyDown with its text', () => {
    expect(cdpKeyParams(key({ key: 'a', code: 'KeyA', keyCode: 65, text: 'a' }))).toEqual({
      type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 0, location: 0, isKeypad: false, autoRepeat: false, text: 'a', unmodifiedText: 'a',
    });
  });

  it('sends Enter with its carriage return and no command (the text does it)', () => {
    const p = cdpKeyParams(key({ key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' }))!;
    expect(p).toMatchObject({ type: 'keyDown', text: '\r' });
    expect(p.commands).toBeUndefined();
  });

  it('sends Backspace raw with deleteBackward (exactly one character, TF 5.14)', () => {
    expect(cdpKeyParams(key({ key: 'Backspace', code: 'Backspace', keyCode: 8 }))).toMatchObject({ type: 'rawKeyDown', commands: ['deleteBackward'] });
  });

  it('extends a selection with Shift+arrows and moves by line with ⌘ arrows', () => {
    expect(cdpKeyParams(key({ key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, modifiers: 8 }))!.commands).toEqual(['moveLeftAndModifySelection']);
    expect(cdpKeyParams(key({ key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, modifiers: 4 }))!.commands).toEqual(['moveToLeftEndOfLine']);
    expect(cdpKeyParams(key({ key: 'Backspace', code: 'Backspace', keyCode: 8, modifiers: 1 }))!.commands).toEqual(['deleteWordBackward']);
  });

  it('selects all, undoes and redoes with ⌘A, ⌘Z and ⇧⌘Z', () => {
    expect(cdpKeyParams(key({ key: 'a', code: 'KeyA', keyCode: 65, modifiers: 4 }))).toMatchObject({ type: 'rawKeyDown', commands: ['selectAll'] });
    expect(cdpKeyParams(key({ key: 'z', code: 'KeyZ', keyCode: 90, modifiers: 4 }))!.commands).toEqual(['undo']);
    expect(cdpKeyParams(key({ key: 'Z', code: 'KeyZ', keyCode: 90, modifiers: 12 }))!.commands).toEqual(['redo']);
  });

  it('looks commands up by the letter typed, so ⌘A selects all on AZERTY (the A key sits on KeyQ)', () => {
    expect(commandCodeOf({ key: 'a', code: 'KeyQ' })).toBe('KeyA');
    expect(cdpKeyParams(key({ key: 'a', code: 'KeyQ', keyCode: 65, modifiers: 4 }))!.commands).toEqual(['selectAll']);
    expect(commandCodeOf({ key: 'ArrowUp', code: 'ArrowUp' })).toBe('ArrowUp');
    expect(commandCodeOf({ key: 'Unidentified', code: '' })).toBe('Unidentified');
  });

  it('never sends ⌘C, ⌘X or ⌘V as keys: the clipboard channel owns them', () => {
    for (const [k, code] of [['c', 'KeyC'], ['x', 'KeyX'], ['v', 'KeyV'], ['v', 'KeyV']] as const) {
      expect(cdpKeyParams(key({ key: k, code, keyCode: 67, modifiers: 4 })), k).toBeUndefined();
      expect(isClipboardCombo({ key: k, code, modifiers: 4 })).toBe(true);
    }
    expect(isClipboardCombo({ key: 'c', code: 'KeyC', modifiers: 0 })).toBe(false);
    expect(isClipboardCombo({ key: 'c', code: 'KeyC', modifiers: 6 })).toBe(false);   // ⌃⌘C is the page's
    expect(cdpKeyParams(key({ key: 'c', code: 'KeyC', keyCode: 67, text: 'c' }))).toMatchObject({ type: 'keyDown', text: 'c' });
    for (const commands of MAC_EDITING_COMMANDS.values()) for (const c of commands) expect(['copy', 'cut', 'paste']).not.toContain(c);
  });

  it('lets a key up carry no text and no commands', () => {
    expect(cdpKeyParams(key({ type: 'up', key: 'Backspace', code: 'Backspace', keyCode: 8, modifiers: 4 }))).toEqual({
      type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, modifiers: 4, location: 0, isKeypad: false, autoRepeat: false,
    });
  });

  it('keeps the modifier mask, the location, the keypad and repeats', () => {
    expect(cdpKeyParams(key({ key: '5', code: 'Numpad5', keyCode: 101, text: '5', location: 3, repeat: true, modifiers: 8 }))).toMatchObject({
      modifiers: 8, location: 3, isKeypad: true, autoRepeat: true,
    });
    expect(cdpKeyParams(key({ key: 'Shift', code: 'ShiftRight', keyCode: 16, location: 2, modifiers: 8 }))).toMatchObject({ type: 'rawKeyDown', location: 2, isKeypad: false });
  });
});

describe('macCommandsFor', () => {
  it('builds the shortcut Shift, Control, Alt, Meta, then the code, and drops text inserts', () => {
    expect(macCommandsFor('KeyZ', 12)).toEqual(['redo']);
    expect(macCommandsFor('ArrowUp', 1)).toEqual(['moveBackward', 'moveToBeginningOfParagraph']);
    expect(macCommandsFor('KeyO', 2)).toEqual(['moveBackward']);   // insertNewlineIgnoringFieldEditor dropped
    expect(macCommandsFor('Enter', 0)).toEqual([]);
    expect(macCommandsFor('KeyB', 0)).toEqual([]);
    expect(macCommandsFor('KeyF', 7)).toEqual([]);
    expect([...MAC_EDITING_COMMANDS.keys()].some((k) => k.endsWith(':'))).toBe(false);
    for (const commands of MAC_EDITING_COMMANDS.values()) for (const c of commands) expect(c.endsWith(':') || c.startsWith('insert')).toBe(false);
  });
});
