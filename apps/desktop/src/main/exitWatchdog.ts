// The exit watchdog: the last step of the quit sequence (docs/ARCHITECTURE.md §5.10).
//
// MuxCode's own quit sequence has its own bound (QUIT_TIMEOUT_MS in index.ts). Once every window has closed, though, Electron and
// Chromium shut down natively, and no timer of ours can run there: Node is torn down by then. That shutdown waits for work already
// running on Chromium's thread-pool workers, and the best-effort ones run at background QoS (priority 4). When every core is busy with
// ordinary-priority work (a big build, a test suite), those threads get no CPU at all, and the process outlives its windows by more than
// a minute. Measured with 28 busy processes on 16 cores: the quit sequence was done in under a second, `quit` fired, and the process was
// still running 60 s later, its main thread waiting and six background threads runnable at priority 4 with no CPU.
//
// The watchdog is a separate process, so it runs whatever state this one is in: a /bin/sh that ends MuxCode with SIGKILL if MuxCode
// is still running when its time is up. Chromium's helper processes (GPU, network service, renderers: the helper apps in the bundle's
// Frameworks folder) are killed with it; left alone they are orphans that can starve just the same. Nothing else MuxCode started is
// touched: the CLI and terminals (stopped by the quit sequence), the agent's Chrome and a sign-in Chrome (which the quit leaves running)
// all run from their own paths. index.ts arms it on the final `will-quit` (quitSequence.ts): every window has closed (so no "Save your
// changes?" can still keep the app open), every store is flushed, and so is Chromium's DOM storage. A kill can only cut Chromium's own
// shutdown work short.
//
// It has no stdio and no pipe to MuxCode (Node closes its handles while it tears down, which would look like an exit). It watches its
// own parent instead: while that is still MuxCode's pid, MuxCode is alive; when MuxCode exits, launchd adopts the watchdog at once.
// So it exits within a tick of MuxCode exiting (it never lingers as an orphan), and it can never kill a pid the system handed on.

import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

/** How often the watchdog checks that MuxCode is still its parent (it goes within about this long of MuxCode exiting). */
export const EXIT_WATCHDOG_TICK_MS = 250;

/**
 * $1 = MuxCode's pid (the shell's parent), $2 = seconds before the kill, $3 = the folder of Chromium's helper apps. POSIX sh only: /bin/sh
 * may be bash, dash or zsh. The time is one `sleep` (wall-clock, whatever the load); a poller in the background ends it early once MuxCode
 * is no longer the shell's parent. `ps` right-aligns numbers, hence the `##* ` strip. The helpers are MuxCode's children (`pgrep -P`, a
 * few lines: a `while read` over every process on the Mac cost seconds under load) whose `comm`, the executable's full path, spaces and
 * all, lies in $3. They are picked while still MuxCode's children (once it is gone launchd adopts them), then MuxCode goes; with no
 * folder (an empty $3 would make the pattern `/*`, every child) only MuxCode does. A `ps` that fails ends the watchdog, killing nothing.
 */
export const EXIT_WATCHDOG_SCRIPT = [
  'mine() { p=$(ps -o ppid= -p $$) && [ "${p##* }" = "$1" ]; }',
  'sleep "$2" &',
  't=$!',
  `( while mine "$1"; do sleep ${EXIT_WATCHDOG_TICK_MS / 1000}; done; kill "$t" ) 2>/dev/null &`,
  'wait "$t" || exit 0',
  'mine "$1" || exit 0',
  '[ -z "$3" ] || { k=$(pgrep -d , -P "$1"); [ -z "$k" ] || ps -o pid= -o comm= -p "$k"; } | while read -r pid comm; do',
  '  case $comm in "$3"/*) kill -s KILL "$pid" ;; esac',
  'done',
  'kill -s KILL "$1"',
].join('\n');

/** Where Electron keeps its helper apps: <App>.app/Contents/Frameworks, next to Contents/MacOS/<App>. */
export function helperAppsDir(execPath = process.execPath): string {
  return path.resolve(path.dirname(execPath), '..', 'Frameworks');
}

/**
 * Starts the watchdog: this process, and its children running from `helpersDir`, get SIGKILL if this process is still running about
 * `ms` from now. Returns the watchdog, or undefined when it could not be started (the quit then goes on unguarded, as before). Only for
 * a process that is quitting and can no longer be kept open.
 */
export function armExitWatchdog(ms: number, helpersDir = helperAppsDir()): ChildProcess | undefined {
  const seconds = String(Math.max(0, ms) / 1000);
  try {
    const child = spawn('/bin/sh', ['-c', EXIT_WATCHDOG_SCRIPT, 'muxcode-exit-watchdog', String(process.pid), seconds, helpersDir], {
      stdio: 'ignore',
      env: { PATH: '/usr/bin:/bin' },   // nothing inherited (no CLAUDE*/ANTHROPIC_*): it runs sh, ps, sleep and kill only
    });
    child.on('error', () => { /* no /bin/sh: the quit goes on unguarded */ });
    child.unref();
    return child.pid === undefined ? undefined : child;
  } catch {
    return undefined;
  }
}
