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
// MuxCode has more than one window (the main window and a window per session taken out of it, §5.10), so a quit called off can leave some
// of them closed: the main window, or session windows whose sessions went back to it. onCalledOff lets the window manager put that back
// (windows/manager.ts quitCalledOff); a window the quit asked that closes after it was called off is the manager's to handle too.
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
}

export interface QuitSequenceOptions {
  /** app.quit(): the final pass, once everything has stopped. */
  quit(): void;
  /** Every open window (BrowserWindow.getAllWindows()). */
  windows(): readonly QuitWindow[];
  /** A quit was asked for, before any window is: save the window state. Runs again for each new ask. */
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
  phase(): QuitPhase;
  /** True once the services are stopping: no window may open any more (the Dock icon, a notification, a menu action, a second launch). */
  committed(): boolean;
}

export function createQuitSequence(o: QuitSequenceOptions): QuitSequence {
  let phase: QuitPhase = 'idle';
  let answerTimer: ReturnType<typeof setTimeout> | undefined;
  let exited = false;

  const clearAnswerTimer = (): void => {
    if (answerTimer !== undefined) clearTimeout(answerTimer);
    answerTimer = undefined;
  };

  const ask = (): void => {
    clearAnswerTimer();
    phase = 'asking';
    o.onAsk?.();
    answerTimer = setTimeout(() => {
      answerTimer = undefined;
      if (phase !== 'asking') return;
      // Every window was asked at before-quit, and any refusal would have ended the ask: these never answered.
      for (const w of o.windows()) if (!w.isDestroyed()) w.destroy();
    }, o.answerTimeoutMs);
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
      // idle, or asking (a new before-quit means the last ask ended, whether or not its refusal was seen): ask now.
      ask();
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
        clearAnswerTimer();
        phase = 'idle';
        try {
          o.onCalledOff?.();
        } catch (err) {
          o.log?.('[muxcode] putting the windows back after a quit was called off failed', err);
        }
      });
    },
  };
}
