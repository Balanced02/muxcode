// homeMutex (ARCHITECTURE §5.3b, D14): probe, login and engine start run one at a time per Grok home, keyed on configDir byte for
// byte with null as '<grok-default>'; other homes run at once; a failure never blocks the next caller.
import { describe, expect, it } from 'vitest';
import { GROK_DEFAULT_HOME_KEY, HomeMutex, grokHomeKey, homeMutex, withHome } from '../../../../src/main/grok/homeMutex';

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

describe('HomeMutex', () => {
  it('keys null as <grok-default> and a dir byte for byte', () => {
    expect(grokHomeKey(null)).toBe(GROK_DEFAULT_HOME_KEY);
    expect(GROK_DEFAULT_HOME_KEY).toBe('<grok-default>');
    expect(grokHomeKey('/Users/alex/.grok-work')).toBe('/Users/alex/.grok-work');
  });

  it('serialises one home in call order; never overlaps', async () => {
    const m = new HomeMutex();
    const log: string[] = [];
    let running = 0;
    let maxRunning = 0;
    const job = (name: string, ms: number) => m.withHome('/Users/alex/.grok-work', async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      log.push(`start ${name}`);
      await tick(ms);
      log.push(`end ${name}`);
      running--;
      return name;
    });
    const results = await Promise.all([job('probe', 20), job('login', 5), job('engine', 1)]);
    expect(results).toEqual(['probe', 'login', 'engine']);
    expect(log).toEqual(['start probe', 'end probe', 'start login', 'end login', 'start engine', 'end engine']);
    expect(maxRunning).toBe(1);
  });

  it('runs different homes at once (the default home is its own key)', async () => {
    const m = new HomeMutex();
    const log: string[] = [];
    let release!: () => void;
    const held = m.withHome(null, () => new Promise<void>((r) => { release = r; }));
    await tick();
    await m.withHome('/Users/alex/.grok-work', () => log.push('work ran'));
    expect(log).toEqual(['work ran']);
    expect(m.held(null)).toBe(true);
    expect(m.held('/Users/alex/.grok-work')).toBe(false);
    release();
    await held;
    expect(m.held(null)).toBe(false);
  });

  it('a caller that throws (or rejects) does not block the next one, and its error reaches its own caller', async () => {
    const m = new HomeMutex();
    const first = m.withHome(null, () => { throw new Error('probe failed'); });
    const second = m.withHome(null, async () => { throw new Error('login failed'); });
    const third = m.withHome(null, () => 'engine');
    await expect(first).rejects.toThrow('probe failed');
    await expect(second).rejects.toThrow('login failed');
    await expect(third).resolves.toBe('engine');
    expect(m.held(null)).toBe(false);
  });

  it('held() is true for a waiter as well as the runner', async () => {
    const m = new HomeMutex();
    let release!: () => void;
    const a = m.withHome('/h', () => new Promise<void>((r) => { release = r; }));
    const b = m.withHome('/h', () => 'b');
    await tick();
    expect(m.held('/h')).toBe(true);
    release();
    await a;
    await b;
    expect(m.held('/h')).toBe(false);
  });

  it('withHome uses the app\'s one mutex', async () => {
    let release!: () => void;
    const a = withHome('/shared-home', () => new Promise<void>((r) => { release = r; }));
    await tick();
    expect(homeMutex.held('/shared-home')).toBe(true);
    release();
    await a;
  });
});
