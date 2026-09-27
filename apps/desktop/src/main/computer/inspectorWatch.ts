// The one impersonation path the helper's peer checks cannot see while MuxCode's Electron fuses are open (docs/ARCHITECTURE.md §5.21,
// TF 5.17): a same-user program sending SIGUSR1 to the RUNNING main process opens Node's inspector in it, and through the inspector
// it could drive the helper as MuxCode itself. So while a release helper is connected, main looks at `inspector.url()` once a second;
// if a debugger has been opened, main drops the helper, turns computer control off until MuxCode restarts, and says why.
//
// Release helpers only. The dev helper accepts any process running the stock dev Electron binary (the exec screen only withholds its
// grant methods from one launched as node, with -e or a debugger flag: CC-SEC-2), and the E2E harness drives the app through that very
// inspector (Playwright's _electron), so watching there would only switch the fake off.
//
// A packaged MuxCode ships with NodeCliInspect off (build/fuses.cjs, run by build/sign.cjs): SIGUSR1 opens no inspector there, and main
// ignores the signal (launchGuard.ts, TF 5.17 F9; left alone, its default action would end the process, F4) — so this watch never fires
// in a packaged build. It stays, as defence in depth, for a build whose fuses were left open (Settings then says "Electron fuses open").

import inspector from 'node:inspector';

export const INSPECTOR_OPENED_NOTICE = "MuxCode's debugger was opened by another program, so computer control is off until MuxCode restarts.";
export const INSPECTOR_POLL_MS = 1_000;

export interface InspectorWatchOptions {
  onOpened: () => void;
  /** node:inspector's url(): undefined while no inspector is open. */
  url?: () => string | undefined;
  everyMs?: number;
}

/** Calls onOpened once, the first time an inspector is open (checked now and then every second). Returns the stop function. */
export function watchInspector(o: InspectorWatchOptions): () => void {
  const url = o.url ?? (() => inspector.url());
  let fired = false;
  const check = () => {
    if (fired || !url()) return;
    fired = true;
    stop();
    o.onOpened();
  };
  const timer = setInterval(check, o.everyMs ?? INSPECTOR_POLL_MS);
  const stop = () => clearInterval(timer);
  check();
  return stop;
}
