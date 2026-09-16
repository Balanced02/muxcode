import { describe, expect, it } from 'vitest';
import { LiveLock } from '../../../../src/main/sessions/liveLock';

describe('LiveLock', () => {
  it('allows one owner per session id, re-entrant for the same owner', () => {
    const lock = new LiveLock();
    expect(lock.holder('sid-1')).toBeUndefined();
    expect(lock.acquire('sid-1', 'chat:conv-1')).toBe(true);
    expect(lock.acquire('sid-1', 'chat:conv-1')).toBe(true);
    expect(lock.acquire('sid-1', 'terminal:t-1')).toBe(false);
    expect(lock.holder('sid-1')).toBe('chat:conv-1');
    expect(lock.acquire('sid-2', 'terminal:t-1')).toBe(true);
  });

  it('only the holder can release', () => {
    const lock = new LiveLock();
    lock.acquire('sid-1', 'chat:conv-1');
    lock.release('sid-1', 'terminal:t-1');
    expect(lock.holder('sid-1')).toBe('chat:conv-1');
    lock.release('sid-1', 'chat:conv-1');
    expect(lock.holder('sid-1')).toBeUndefined();
    expect(lock.acquire('sid-1', 'terminal:t-1')).toBe(true);
    lock.release('unknown', 'x');
  });
});
