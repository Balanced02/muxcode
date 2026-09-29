// Which window hosts which session (main/windows/registry.ts, ARCHITECTURE §5.10 session windows).
import { describe, expect, it, vi } from 'vitest';
import { createWindowRegistry } from '../../../../src/main/windows/registry';

describe('window registry', () => {
  it('knows the main window and at most one window per session', () => {
    const r = createWindowRegistry();
    expect(r.mainOwner()).toBeNull();
    expect(r.hostOwner('conv-1')).toBeNull();   // no main window and not out: nobody hosts it
    r.setMain('1');
    expect(r.roleOf('1')).toEqual({ kind: 'main' });
    expect(r.hostOwner('conv-1')).toBe('1');
    expect(r.hostOf('conv-1')).toBeUndefined();

    r.addSession('7', 'conv-1');
    expect(r.roleOf('7')).toEqual({ kind: 'session', conversationId: 'conv-1' });
    expect(r.hostOf('conv-1')).toBe('7');
    expect(r.hostOwner('conv-1')).toBe('7');
    expect(r.hostOwner('conv-2')).toBe('1');
    expect(() => r.addSession('9', 'conv-1')).toThrow('already in a window of its own');
    expect(() => r.addSession('7', 'conv-2')).toThrow('already has a role');
    expect(() => r.addSession('1', 'conv-2')).toThrow('already has a role');
    expect(() => r.setMain('7')).toThrow('already shows a session');
    r.addSession('9', 'conv-2');
    expect(r.popped()).toEqual(['conv-1', 'conv-2']);
    expect(r.roleOf('42')).toBeUndefined();
  });

  it('a window that goes away gives its session back to main, and main closed hosts nothing', () => {
    const r = createWindowRegistry();
    r.setMain('1');
    r.addSession('7', 'conv-1');
    expect(r.remove('7')).toEqual({ kind: 'session', conversationId: 'conv-1' });
    expect(r.hostOwner('conv-1')).toBe('1');
    expect(r.popped()).toEqual([]);
    r.addSession('8', 'conv-1');   // it may go out again
    expect(r.remove('1')).toEqual({ kind: 'main' });
    expect(r.mainOwner()).toBeNull();
    expect(r.hostOwner('conv-1')).toBe('8');
    expect(r.hostOwner('conv-2')).toBeNull();
    expect(r.remove('404')).toBeUndefined();
    r.setMain('2');                // a re-created main
    expect(r.hostOwner('conv-2')).toBe('2');
  });

  it('remembers the last focused window that is still open', () => {
    const r = createWindowRegistry();
    expect(r.lastFocused()).toBeNull();
    r.setMain('1');
    r.addSession('7', 'conv-1');
    r.addSession('8', 'conv-2');
    r.noteFocus('1');
    r.noteFocus('8');
    r.noteFocus('7');
    r.noteFocus('99');   // not an app window: ignored
    expect(r.lastFocused()).toBe('7');
    r.remove('7');
    expect(r.lastFocused()).toBe('8');
    r.noteFocus('1');
    r.remove('8');
    expect(r.lastFocused()).toBe('1');
    r.remove('1');
    expect(r.lastFocused()).toBeNull();
  });

  it('says once per change, and never for focus', () => {
    const r = createWindowRegistry();
    const cb = vi.fn();
    const off = r.onChange(cb);
    r.setMain('1');
    r.setMain('1');           // no change
    r.addSession('7', 'conv-1');
    r.noteFocus('7');
    r.remove('404');          // no change
    r.remove('7');
    expect(cb).toHaveBeenCalledTimes(3);
    expect(() => r.addSession('7', 'conv-1')).not.toThrow();
    expect(cb).toHaveBeenCalledTimes(4);
    try {
      r.addSession('8', 'conv-1');
    } catch {
      /* refused: no change */
    }
    expect(cb).toHaveBeenCalledTimes(4);
    off();
    r.remove('1');
    expect(cb).toHaveBeenCalledTimes(4);
  });
});
