// The quit sequence (docs/ARCHITECTURE.md §5.10): nothing stops until the quit can no longer be called off. Pure: index.ts hands it the
// Electron pieces (app.quit, the windows, the services' dispose), so the ordering is unit-tested without Electron.
//
// Electron 44, checked against the real binary: every way to quit runs the same order. ⌘Q and the app menu's Quit (role 'quit' is
// app.quit()), the Dock's Quit and the quit Apple event macOS sends every app at logout, restart and shutdown (NSApp terminate:, the
// same Browser::Quit), SIGTERM / SIGINT / SIGHUP (launchd's at shutdown), and Playwright's app.close() (app.quit()) all go
//   before-quit → every window's `close`, then its page's beforeunload (all windows at once) → each window closes as its page agrees →
//   the last window closed → will-quit → quit.
// A page that refuses (UnsavedChangesGuard: "Save your changes before closing?") makes its webContents emit `will-prevent-unload`, and
// Electron calls the whole quit off there: no will-quit, and the next app.quit() starts again at before-quit. A window whose page already
// agreed has closed by then, and one that agrees later still closes: every window was asked at once. An app.quit() made while a quit is
// under way does nothing at all, not even before-quit. With no window open, before-quit is followed at once by will-quit.
//
// MuxCode has more than one window (the main window and a window per session taken out of it, §5.10). Asked all at once, a session window
// whose page refuses would find the main window already closed if its page agreed: made again, it would be an empty page — its drafts,
// its commit messages, its open files and its route gone — and on the desktop the owner is on, not its own. So the session windows are
// asked first (`firstPass`, while the main window is open): before-quit is prevented (Electron asks nobody), the sequence closes them
// itself, and only once every one has closed (none can call the quit off any more) does it run Electron's own quit, app.quit(), which
// asks what is left: the main window. A session window that refuses calls the quit off with the main window never asked. A call-off can
// still leave session windows closed (those that agreed before one refused: their sessions are back in the main window, which, when it
// was closed before the quit, is needed again for them), and a main window the owner closed by hand while the first pass asked — never
// one the quit closed: whenever the main window is asked it is the only window left that can refuse, so if it agrees nothing can call
// the quit off. onCalledOff lets the window manager put that back (windows/manager.ts quitCalledOff); a window the quit asked that
// closes after it was called off is the manager's to handle too.
//
// So the veto lands after before-quit and before will-quit, and before-quit is the wrong place to stop anything: stopped there, a refused
// quit left the app open with its sessions, terminals, agent browser and remote listener gone. The services stop on the first will-quit,
// which is prevented while they go (Electron then drops its quit), and app.quit() is called again for the final pass: before-quit and
// will-quit with no window left to ask, then quit. Only that last will-quit arms the exit watchdog (exitWatchdog.ts).
//
// A window whose renderer never answers: Chromium proceeds with the close after about a second by itself, but not while a debugger is
// attached (DevTools, Playwright), and then it waits forever (Electron only emits `unresponsive`, 5 s in). A Mac shutting down would wait
// with it, so a quit gives the windows ANSWER time: those still open are destroyed then (no beforeunload), which ends the ask.

/** Where a quit is. `asking`: the windows are closing, and a page may still call it off. `stopping` and `exiting` are past that point. */
export type QuitPhase = 'idle' | 'asking' | 'stopping' | 'exiting';

/** An Electron event's cancellable part. */
export interface QuitEvent {
  preventDefault(): void;
  readonly defaultPrevented?: boolean;
}

/** The part of a BrowserWindow the sequence touches. */
export interface QuitWindow {
  isDestroyed(): boolean;
  destroy(): void;
  /** The guarded close (its `close`, then its page's beforeunload): how the first pass asks its windows. */
  close(): void;
}

export interface QuitSequenceOptions {
  /** app.quit(): the final pass, once everything has stopped. */
  quit(): void;
  /** Every open window (BrowserWindow.getAllWindows()). */
  windows(): readonly QuitWindow[];
  /**
   * The windows asked one pass ahead of the rest (index.ts: the session windows, while the main window is open; none otherwise). While any
   * is open, before-quit is prevented and only they are closed; once every one has (windowClosed), app.quit() asks the rest.
   */
  firstPass?(): readonly QuitWindow[];
  /** A quit was asked for, before any window is: save the window state. Runs again for each new ask (not for a first pass's second). */
  onAsk?(): void;
  /**
   * A page's refusal stood: the quit is called off (the phase is `idle` again) and nothing was stopped. Windows that agreed have closed,
   * or will as they answer. Runs once per ask that ends this way.
   */
  onCalledOff?(): void;
  /** Stop everything (the services' dispose, the window-state flush). Runs once, only when the quit can no longer be called off. */
  stop(): Promise<unknown>;
  /** The final will-quit, after stop(): nothing of ours runs after it (the DOM storage flush and the exit watchdog). Runs once. */
  onExit(): void;
  /** How long the windows get to close or refuse; still open after that, they are destroyed. */
  answerTimeoutMs: number;
  /** How long stop() gets before the quit goes on anyway. */
  stopTimeoutMs: number;
  /** Logs a stop() that failed (the quit goes on), or an onCalledOff that threw. */
  log?(message: string, err: unknown): void;
}

export interface QuitSequence {
  /** app 'before-quit'. */
  beforeQuit(e: QuitEvent): void;
  /** app 'will-quit'. */
  willQuit(e: QuitEvent): void;
  /**
   * A window's webContents 'will-prevent-unload' (its page refused to close). While asking, the quit is called off, as Electron calls
   * off its own. Past that point the refusal is overridden (preventDefault): a window kept open then would show services that are gone.
   * Outside a quit (a window closed by hand, a reload) it is none of the sequence's business.
   */
  pageRefused(e: QuitEvent): void;
  /** A window closed (BrowserWindow 'closed'), whatever closed it: the first pass goes on once none of its windows is left. */
  windowClosed(w: QuitWindow): void;
  phase(): QuitPhase;
  /** True once the services are stopping: no window may open any more (the Dock icon, a notification, a menu action, a second launch). */
  committed(): boolean;
}

export function createQuitSequence(o: QuitSequenceOptions): QuitSequence {
  let phase: QuitPhase = 'idle';
  let answerTimer: ReturnType<typeof setTimeout> | undefined;
  let exited = false;
  /** The first pass's windows still open, while it asks them (undefined otherwise). */
  let firstPass: Set<QuitWindow> | undefined;
  /** The first pass is over and its app.quit() is on its way: that before-quit asks the rest, as part of the same ask. */
  let continuing = false;

  const clearAnswerTimer = (): void => {
    if (answerTimer !== undefined) clearTimeout(answerTimer);
    answerTimer = undefined;
  };

  /** `targets`: what the answer timer destroys if still open (every window was asked, and any refusal would have ended the ask). */
  const ask = (targets: () => Iterable<QuitWindow>, fresh: boolean): void => {
    clearAnswerTimer();
    phase = 'asking';
    if (fresh) o.onAsk?.();
    answerTimer = setTimeout(() => {
      answerTimer = undefined;
      if (phase !== 'asking') return;
      for (const w of [...targets()]) if (!w.isDestroyed()) w.destroy();
    }, o.answerTimeoutMs);
  };

  const calledOff = (): void => {
    clearAnswerTimer();
    phase = 'idle';
    firstPass = undefined;
    continuing = false;
    try {
      o.onCalledOff?.();
    } catch (err) {
      o.log?.('[muxcode] putting the windows back after a quit was called off failed', err);
    }
  };

  /** Every window of the first pass has closed: nothing it asked can call the quit off now, so Electron's own quit asks the rest. */
  const firstPassDone = (): void => {
    if (!firstPass || phase !== 'asking' || [...firstPass].some((w) => !w.isDestroyed())) return;
    firstPass = undefined;
    clearAnswerTimer();
    continuing = true;
    // Out of the 'closed' listener that got here first.
    setTimeout(() => {
      if (!continuing || phase !== 'asking') return;
      o.quit();
      // app.quit() emits before-quit at once; one that never came means Electron started nothing: the quit is over, and nothing stopped.
      if (continuing) {
        o.log?.('[muxcode] the quit did not go on after the session windows closed', new Error('no before-quit'));
        calledOff();
      }
    }, 0);
  };

  const stop = (): void => {
    clearAnswerTimer();
    phase = 'stopping';
    let bound: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<void>((resolve) => {
      bound = setTimeout(resolve, o.stopTimeoutMs);
    });
    const stopped = Promise.resolve()
      .then(() => o.stop())
      .catch((err: unknown) => o.log?.('[muxcode] the quit sequence failed', err));
    void Promise.race([stopped, timedOut]).then(() => {
      clearTimeout(bound);
      phase = 'exiting';
      o.quit();
    });
  };

  return {
    phase: () => phase,
    committed: () => phase === 'stopping' || phase === 'exiting',

    beforeQuit(e) {
      if (phase === 'exiting') return;   // the final pass
      if (phase === 'stopping') {
        e.preventDefault();              // a second ⌘Q or the Dock's Quit while stopping: already on its way out
        return;
      }
      if (firstPass) {
        e.preventDefault();              // a second ⌘Q while the session windows answer: they are being asked already
        return;
      }
      if (continuing) {
        // The first pass is over: Electron asks the rest (the main window), and the ask goes on.
        continuing = false;
        ask(() => o.windows(), false);
        return;
      }
      // idle, or asking (a new before-quit means the last ask ended, whether or not its refusal was seen): ask now — the first pass's
      // windows alone when there are any, else every window at once (Electron's own quit).
      const first = (o.firstPass?.() ?? []).filter((w) => !w.isDestroyed());
      if (first.length === 0) {
        ask(() => o.windows(), true);
        return;
      }
      e.preventDefault();                // Electron asks nobody yet
      const pass = new Set(first);
      firstPass = pass;
      ask(() => firstPass ?? [], true);
      // A turn later, never inside this before-quit: on macOS a window's close can run a nested run loop, in which the pass could end
      // and its app.quit() start Electron's quit while Electron is still reading this prevented before-quit — which then clears the
      // quit Electron just began (the quit Apple event of the Dock and a logout, seen in journey 23: no will-quit, and the app stays
      // with no window).
      setTimeout(() => {
        if (firstPass !== pass || phase !== 'asking') return;
        for (const w of first) if (!w.isDestroyed()) w.close();
        firstPassDone();                 // none left to wait for (each closed at once)
      }, 0);
    },

    willQuit(e) {
      if (phase === 'exiting') {
        if (!exited) {
          exited = true;
          o.onExit();
        }
        return;
      }
      e.preventDefault();
      if (phase === 'stopping') return;
      // Every window has closed (or there was none): nothing can call the quit off any more.
      stop();
    },

    pageRefused(e) {
      if (phase === 'stopping' || phase === 'exiting') {
        e.preventDefault();
        return;
      }
      if (phase !== 'asking') return;
      // Electron reads the answer after every listener has run: a later listener may still override the refusal (and the quit goes on).
      queueMicrotask(() => {
        if (e.defaultPrevented || phase !== 'asking') return;
        calledOff();
      });
    },

    windowClosed(w) {
      if (!firstPass?.delete(w)) return;
      firstPassDone();
    },
  };
}
