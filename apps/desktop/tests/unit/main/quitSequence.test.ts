// The quit sequence (ARCHITECTURE §5.10): nothing stops until the quit can no longer be called off. FakeElectron below plays Electron 44's
// quit exactly as the real binary was seen to run it (a scratch app logging every event, for app.quit(), the quit Apple event the Dock and
// logout send, SIGTERM, SIGINT and SIGHUP alike):
//   - app.quit() emits before-quit; unless prevented, every window is asked (its `close`, then its page's beforeunload, answered later);
//   - a page that agrees closes its window; the last window closed emits will-quit, and unless that is prevented, quit;
//   - a page that refuses emits will-prevent-unload, and unless a listener prevents THAT, the quit is called off (no will-quit);
//   - app.quit() while a quit is under way does nothing at all; with no window, before-quit is followed at once by will-quit;
//   - a prevented will-quit drops Electron's quit, so the next app.quit() starts again at before-quit;
//   - a renderer that never answers keeps its window open for good (with a debugger attached, as in Playwright); destroy() closes it.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQuitSequence, type QuitEvent, type QuitSequence } from '../../../src/main/quitSequence';

const ANSWER_MS = 5_000;
const STOP_MS = 10_000;

type Answer = 'agree' | 'refuse' | 'hang';

class FakeEvent implements QuitEvent {
  defaultPrevented = false;
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

class FakeWindow extends EventEmitter {
  private destroyed = false;
  constructor(private readonly electron: FakeElectron, readonly name: string, public answer: Answer) {
    super();
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.electron.log.push(`${this.name} closed`);
    this.electron.windowGone(this);
  }
  /** win.close() outside Electron's own quit (the first pass): the same guarded close. */
  close(): void {
    this.requestClose();
  }
  /** Electron's close: the page's beforeunload runs in the renderer, which answers later (or never). */
  requestClose(): void {
    this.electron.log.push(`${this.name} asked`);
    setTimeout(() => this.respond(), 1);
  }
  private respond(): void {
    if (this.destroyed || this.answer === 'hang') return;
    if (this.answer === 'agree') return this.destroy();
    const e = new FakeEvent();
    this.emit('will-prevent-unload', e);
    if (e.defaultPrevented) return this.destroy();   // Electron reads it once every listener has run
    this.electron.log.push(`${this.name} refused`);
    this.electron.closeCancelled();
  }
}

class FakeElectron extends EventEmitter {
  readonly log: string[] = [];
  windows: FakeWindow[] = [];
  private quitting = false;
  exited = false;

  addWindow(name: string, answer: Answer): FakeWindow {
    const w = new FakeWindow(this, name, answer);
    this.windows.push(w);
    return w;
  }
  quit(): void {
    if (this.quitting || this.exited) return;
    this.log.push('before-quit');
    const e = new FakeEvent();
    this.emit('before-quit', e);
    if (e.defaultPrevented) return;
    this.quitting = true;
    if (this.windows.length === 0) return this.notifyAndShutdown();
    for (const w of [...this.windows].reverse()) w.requestClose();
  }
  windowGone(w: FakeWindow): void {
    this.windows = this.windows.filter((x) => x !== w);
    this.emit('closed', w);
    if (this.windows.length > 0) return;
    if (this.quitting) this.notifyAndShutdown();
    else this.log.push('window-all-closed');
  }
  closeCancelled(): void {
    this.quitting = false;
  }
  private notifyAndShutdown(): void {
    this.log.push('will-quit');
    const e = new FakeEvent();
    this.emit('will-quit', e);
    if (e.defaultPrevented) {
      this.quitting = false;
      return;
    }
    this.exited = true;
    this.log.push('quit');
  }
}

interface Rig {
  electron: FakeElectron;
  seq: QuitSequence;
  stop: ReturnType<typeof vi.fn>;
  onExit: ReturnType<typeof vi.fn>;
  window(name: string, answer: Answer): FakeWindow;
}

function rig(o: { stop?: () => Promise<unknown>; onCalledOff?: () => void; firstPass?: boolean; quit?: (electron: FakeElectron) => void } = {}): Rig {
  const electron = new FakeElectron();
  const stop = vi.fn(async () => {
    electron.log.push('stop');
    await o.stop?.();
    electron.log.push('stopped');
  });
  const onExit = vi.fn(() => electron.log.push('watchdog armed'));
  const seq = createQuitSequence({
    quit: () => (o.quit ? o.quit(electron) : electron.quit()),
    windows: () => electron.windows,
    // index.ts: the session windows, while the main window is open.
    ...(o.firstPass ? { firstPass: () => (electron.windows.some((w) => w.name === 'main') ? electron.windows.filter((w) => w.name.startsWith('session')) : []) } : {}),
    onAsk: () => electron.log.push('window state saved'),
    ...(o.onCalledOff ? { onCalledOff: o.onCalledOff } : {}),
    stop,
    onExit,
    answerTimeoutMs: ANSWER_MS,
    stopTimeoutMs: STOP_MS,
    log: () => electron.log.push('stop failed'),
  });
  electron.on('before-quit', (e: FakeEvent) => seq.beforeQuit(e));
  electron.on('will-quit', (e: FakeEvent) => seq.willQuit(e));
  electron.on('closed', (w: FakeWindow) => seq.windowClosed(w));
  const window = (name: string, answer: Answer): FakeWindow => {
    const w = electron.addWindow(name, answer);
    w.on('will-prevent-unload', (e: FakeEvent) => seq.pageRefused(e));
    return w;
  };
  return { electron, seq, stop, onExit, window };
}

/** A promise the test resolves. */
function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const FULL_QUIT = [
  'before-quit', 'window state saved', 'main asked', 'main closed', 'will-quit', 'stop', 'stopped',
  'before-quit', 'will-quit', 'watchdog armed', 'quit',
];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createQuitSequence', () => {
  it('a quit asks the windows first; only once every window has closed does anything stop, and the watchdog comes last', async () => {
    const r = rig();
    r.window('main', 'agree');
    r.electron.quit();
    expect(r.stop).not.toHaveBeenCalled();                     // the windows are being asked: a page may still call it off
    expect(r.seq.phase()).toBe('asking');
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.log).toEqual(FULL_QUIT);
    expect(r.electron.exited).toBe(true);
    expect(r.stop).toHaveBeenCalledTimes(1);
    expect(r.onExit).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a page that refuses calls the quit off: nothing stops, nothing is armed, no timer is left, and nothing is stuck', async () => {
    const r = rig();
    r.window('main', 'refuse');
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.log).toEqual(['before-quit', 'window state saved', 'main asked', 'main refused']);
    expect(r.seq.phase()).toBe('idle');
    expect(r.seq.committed()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);                          // no answer timer, no stop bound, no watchdog
    await vi.advanceTimersByTimeAsync(60_000);                   // long past every bound: still nothing
    expect(r.stop).not.toHaveBeenCalled();
    expect(r.onExit).not.toHaveBeenCalled();
    expect(r.electron.exited).toBe(false);
    expect(r.electron.windows.map((w) => w.name)).toEqual(['main']);
  });

  it('cancel, then quit again: the second quit asks again, and once the page agrees it stops once and exits', async () => {
    const r = rig();
    const main = r.window('main', 'refuse');
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    r.electron.quit();                                           // still dirty: asked again, refused again
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.log.filter((l) => l === 'main refused')).toHaveLength(2);
    expect(r.stop).not.toHaveBeenCalled();
    main.answer = 'agree';                                       // saved (or discarded)
    r.electron.log.length = 0;
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.log).toEqual(FULL_QUIT);
    expect(r.stop).toHaveBeenCalledTimes(1);
    expect(r.onExit).toHaveBeenCalledTimes(1);
  });

  it('quit twice quickly, and again while stopping (the Dock\'s Quit, a second ⌘Q): one stop, and no exit before it is done', async () => {
    const stopping = deferred();
    const r = rig({ stop: () => stopping.promise });
    r.window('main', 'agree');
    r.electron.quit();
    r.electron.quit();                                           // Electron ignores it: a quit is under way
    await vi.advanceTimersByTimeAsync(1);
    expect(r.seq.phase()).toBe('stopping');
    expect(r.seq.committed()).toBe(true);                        // index.ts opens no window from here on
    r.electron.quit();
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(r.stop).toHaveBeenCalledTimes(1);
    expect(r.onExit).not.toHaveBeenCalled();
    expect(r.electron.exited).toBe(false);
    stopping.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.electron.exited).toBe(true);
    expect(r.onExit).toHaveBeenCalledTimes(1);
    expect(r.electron.log.filter((l) => l === 'watchdog armed')).toHaveLength(1);
  });

  it('a renderer that never answers (a debugger attached) cannot hold the quit: its window is destroyed after the answer time', async () => {
    const r = rig();
    r.window('main', 'hang');
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(ANSWER_MS - 1);
    expect(r.stop).not.toHaveBeenCalled();
    expect(r.electron.windows).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.log).toEqual(FULL_QUIT);
    expect(r.electron.exited).toBe(true);
  });

  it('a stop that hangs is bounded: the quit goes on after the stop time, and the watchdog is armed then', async () => {
    const r = rig({ stop: () => new Promise(() => undefined) });
    r.window('main', 'agree');
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.seq.phase()).toBe('stopping');
    await vi.advanceTimersByTimeAsync(STOP_MS - 1);
    expect(r.electron.exited).toBe(false);
    expect(r.onExit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.exited).toBe(true);
    expect(r.onExit).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a stop that fails still ends the quit', async () => {
    const r = rig({ stop: () => Promise.reject(new Error('git would not stop')) });
    r.window('main', 'agree');
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.log).toContain('stop failed');
    expect(r.electron.exited).toBe(true);
    expect(r.onExit).toHaveBeenCalledTimes(1);
  });

  it('two windows, one of them dirty: the quit is called off and nothing stops (the clean one has closed: Electron asks all at once)', async () => {
    const r = rig();
    r.window('clean', 'agree');
    const dirty = r.window('dirty', 'refuse');
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.log).toEqual(['before-quit', 'window state saved', 'dirty asked', 'clean asked', 'dirty refused', 'clean closed']);
    expect(r.electron.windows).toEqual([dirty]);
    expect(r.seq.phase()).toBe('idle');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.stop).not.toHaveBeenCalled();
    expect(r.onExit).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    // the one left open still quits normally once it agrees
    dirty.answer = 'agree';
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.exited).toBe(true);
    expect(r.stop).toHaveBeenCalledTimes(1);
  });

  it('a refused quit leaves no half-state for a hung window either: the answer timer is gone with the ask', async () => {
    const r = rig();
    r.window('dirty', 'refuse');
    const hung = r.window('hung', 'hang');
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.seq.phase()).toBe('idle');
    await vi.advanceTimersByTimeAsync(ANSWER_MS * 2);
    expect(hung.isDestroyed()).toBe(false);                      // not destroyed by a quit that was called off
    expect(r.stop).not.toHaveBeenCalled();
  });

  it('a refusal a later listener overrides does not call the quit off: the quit goes on, still bounded, and stops once', async () => {
    const r = rig();
    const main = r.window('main', 'refuse');
    main.on('will-prevent-unload', (e: FakeEvent) => e.preventDefault());   // e.g. a journey's afterAll forcing the close
    r.window('hung', 'hang');
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.log).toEqual(['before-quit', 'window state saved', 'hung asked', 'main asked', 'main closed']);
    expect(r.seq.phase()).toBe('asking');                        // still asking: the other window has not answered
    await vi.advanceTimersByTimeAsync(ANSWER_MS);
    expect(r.electron.log.slice(5)).toEqual(['hung closed', 'will-quit', 'stop', 'stopped', 'before-quit', 'will-quit', 'watchdog armed', 'quit']);
    expect(r.stop).toHaveBeenCalledTimes(1);
  });

  it('with no window open, before-quit is followed at once by will-quit: everything stops, then the final pass', async () => {
    const r = rig();
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.electron.log).toEqual(['before-quit', 'window state saved', 'will-quit', 'stop', 'stopped', 'before-quit', 'will-quit', 'watchdog armed', 'quit']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('past asking, a page that refuses is overridden (a window left open would show services that are gone)', async () => {
    const stopping = deferred();
    const r = rig({ stop: () => stopping.promise });
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.seq.committed()).toBe(true);
    const e = new FakeEvent();
    r.seq.pageRefused(e);
    expect(e.defaultPrevented).toBe(true);
    // a window that somehow opened meanwhile is closed by the final pass even though its page refuses
    r.window('late', 'refuse');
    stopping.resolve();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.electron.log.slice(-6)).toEqual(['before-quit', 'late asked', 'late closed', 'will-quit', 'watchdog armed', 'quit']);
    expect(r.electron.exited).toBe(true);
    expect(r.stop).toHaveBeenCalledTimes(1);
  });

  it('onCalledOff runs once when a refusal stands, with the quit already off, and never for an overridden refusal or outside a quit (§5.10)', async () => {
    const phases: string[] = [];
    const r = rig({ onCalledOff: () => phases.push(r.seq.phase()) });
    r.window('clean', 'agree');
    const dirty = r.window('dirty', 'refuse');
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(phases).toEqual(['idle']);                            // the session windows the quit closed can go back now
    await vi.advanceTimersByTimeAsync(60_000);
    expect(phases).toHaveLength(1);
    // Overridden by a later listener: the quit goes on, nothing is called off.
    const forced = rig({ onCalledOff: () => phases.push('forced') });
    forced.window('main', 'refuse').on('will-prevent-unload', (e: FakeEvent) => e.preventDefault());
    forced.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(phases).toEqual(['idle']);
    expect(forced.electron.exited).toBe(true);
    // Outside a quit, and past asking: never.
    const outside = rig({ onCalledOff: () => phases.push('outside') });
    outside.seq.pageRefused(new FakeEvent());
    await vi.advanceTimersByTimeAsync(0);
    expect(phases).toEqual(['idle']);
    // Asked again and refused again: once more.
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(phases).toEqual(['idle', 'idle']);
    dirty.answer = 'agree';
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(phases).toHaveLength(2);
    expect(r.electron.exited).toBe(true);
  });

  it('an onCalledOff that throws is logged, and the quit is still off', async () => {
    const r = rig({
      onCalledOff: () => {
        throw new Error('boom');
      },
    });
    r.window('dirty', 'refuse');
    r.electron.quit();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.seq.phase()).toBe('idle');
    expect(r.electron.log.at(-1)).toBe('stop failed');           // the rig's log()
    expect(r.stop).not.toHaveBeenCalled();
  });

  describe('the session windows first (firstPass, while the main window is open)', () => {
    it('a session window that refuses calls the quit off before the main window is ever asked: main keeps its page and its desktop', async () => {
      const calledOff: string[] = [];
      const r = rig({ firstPass: true, onCalledOff: () => calledOff.push(r.seq.phase()) });
      const main = r.window('main', 'agree');
      r.window('session-clean', 'agree');
      const dirty = r.window('session-dirty', 'refuse');
      r.electron.quit();
      expect(r.seq.phase()).toBe('asking');
      await vi.advanceTimersByTimeAsync(1);
      expect(r.electron.log).toEqual([
        'before-quit', 'window state saved', 'session-clean asked', 'session-dirty asked', 'session-clean closed', 'session-dirty refused',
      ]);
      expect(main.isDestroyed()).toBe(false);                   // never asked, never closed: nothing of it to make again
      expect(r.electron.windows).toEqual([main, dirty]);
      expect(r.seq.phase()).toBe('idle');
      expect(calledOff).toEqual(['idle']);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(r.stop).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      // The next quit, the edits saved: the session window first, then the main window, one ask.
      dirty.answer = 'agree';
      r.electron.log.length = 0;
      r.electron.quit();
      await vi.advanceTimersByTimeAsync(5);
      expect(r.electron.log).toEqual([
        'before-quit', 'window state saved', 'session-dirty asked', 'session-dirty closed',
        'before-quit', 'main asked', 'main closed', 'will-quit', 'stop', 'stopped', 'before-quit', 'will-quit', 'watchdog armed', 'quit',
      ]);
      expect(r.stop).toHaveBeenCalledTimes(1);
      expect(r.onExit).toHaveBeenCalledTimes(1);
    });

    it('the main window refusing once the session windows have closed calls it off too (their sessions are in main already)', async () => {
      const calledOff: string[] = [];
      const r = rig({ firstPass: true, onCalledOff: () => calledOff.push('off') });
      const main = r.window('main', 'refuse');
      r.window('session-a', 'agree');
      r.electron.quit();
      await vi.advanceTimersByTimeAsync(5);
      expect(r.electron.log).toEqual(['before-quit', 'window state saved', 'session-a asked', 'session-a closed', 'before-quit', 'main asked', 'main refused']);
      expect(r.electron.windows).toEqual([main]);
      expect(r.seq.phase()).toBe('idle');
      expect(calledOff).toEqual(['off']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('a second ⌘Q while the session windows answer asks nobody again; one that never answers is destroyed after the answer time', async () => {
      const r = rig({ firstPass: true });
      r.window('main', 'agree');
      r.window('session-hung', 'hang');
      r.electron.quit();
      r.electron.quit();
      await vi.advanceTimersByTimeAsync(1);
      expect(r.electron.log).toEqual(['before-quit', 'window state saved', 'before-quit', 'session-hung asked']);
      await vi.advanceTimersByTimeAsync(ANSWER_MS - 2);
      expect(r.electron.log.includes('main asked')).toBe(false);
      await vi.advanceTimersByTimeAsync(5);
      expect(r.electron.log.slice(4)).toEqual([
        'session-hung closed', 'before-quit', 'main asked', 'main closed', 'will-quit', 'stop', 'stopped', 'before-quit', 'will-quit', 'watchdog armed', 'quit',
      ]);
      expect(r.electron.exited).toBe(true);
    });

    it('closes no window inside before-quit: a close there can run a nested run loop in which the pass ends and quits again', async () => {
      const r = rig({ firstPass: true });
      r.window('main', 'agree');
      r.window('session-a', 'agree');
      r.electron.quit();
      expect(r.electron.log).toEqual(['before-quit', 'window state saved']);   // nothing asked yet: Electron is still in before-quit
      await vi.advanceTimersByTimeAsync(10);
      expect(r.electron.log.slice(2, 5)).toEqual(['session-a asked', 'session-a closed', 'before-quit']);
      expect(r.electron.exited).toBe(true);
    });

    it('without a main window, or without session windows, every window is asked at once as before', async () => {
      const r = rig({ firstPass: true });
      r.window('session-a', 'agree');
      r.window('session-b', 'refuse');
      r.electron.quit();
      await vi.advanceTimersByTimeAsync(1);
      expect(r.electron.log).toEqual(['before-quit', 'window state saved', 'session-b asked', 'session-a asked', 'session-b refused', 'session-a closed']);
      const alone = rig({ firstPass: true });
      alone.window('main', 'agree');
      alone.electron.quit();
      await vi.advanceTimersByTimeAsync(1);
      expect(alone.electron.log).toEqual(FULL_QUIT);
    });

    it("a first pass whose app.quit() starts nothing (no before-quit) ends the ask: nothing stopped, and the next quit asks afresh", async () => {
      let swallow = true;
      const calledOff: string[] = [];
      const r = rig({ firstPass: true, onCalledOff: () => calledOff.push('off'), quit: (electron) => (swallow ? undefined : electron.quit()) });
      r.window('main', 'agree');
      r.window('session-a', 'agree');
      r.electron.quit();
      await vi.advanceTimersByTimeAsync(5);
      expect(r.seq.phase()).toBe('idle');
      expect(calledOff).toEqual(['off']);
      expect(r.electron.log).toContain('stop failed');            // logged (the rig's log)
      expect(r.stop).not.toHaveBeenCalled();
      swallow = false;
      r.electron.quit();
      await vi.advanceTimersByTimeAsync(1);
      expect(r.electron.exited).toBe(true);
    });
  });

  it('outside a quit, a refusal (a window closed by hand, a reload) is none of its business', async () => {
    const r = rig();
    const e = new FakeEvent();
    r.seq.pageRefused(e);
    await vi.advanceTimersByTimeAsync(0);
    expect(e.defaultPrevented).toBe(false);
    expect(r.seq.phase()).toBe('idle');
    expect(r.seq.committed()).toBe(false);
  });
});
