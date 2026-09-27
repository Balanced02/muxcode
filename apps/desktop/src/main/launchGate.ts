// launchGuard.ts on the real process. index.ts imports this module FIRST, so it runs before any other module of main is evaluated, and
// so before any window, service, single-instance hand-off, or the DevTools server Chromium starts ahead of `ready` (TF 5.17 F8).
//
// The exit must be synchronous. app.exit() before `ready` ends the process on the spot, as process.exit() does (exit 64 in ~80 ms, no
// DevTools server, nothing after it runs); app.quit() does not: Chromium carries on, starts the DevTools server a --remote-debugging-port
// asked for, and even reaches `ready` (measured, F8). The line goes to fd 2 with a synchronous write: process.stderr is asynchronous on a
// pipe on macOS, and the process is gone before a queued write would land.

import fs from 'node:fs';
import { app } from 'electron';
import { guardLaunch } from './launchGuard';

guardLaunch({
  isPackaged: app.isPackaged,
  argv: process.argv,
  execArgv: process.execArgv,
  hasSwitch: (name) => app.commandLine.hasSwitch(name),
  env: process.env,
  writeStderr: (text) => {
    try {
      fs.writeSync(2, text);
    } catch {
      // no stderr (a LaunchServices launch has /dev/null there anyway): the exit still happens
    }
  },
  exit: (code) => app.exit(code),
  onSignal: (signal, handler) => {
    process.on(signal, handler);
  },
});
