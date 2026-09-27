// What a packaged MuxCode refuses at launch, and the one signal it ignores (docs/ARCHITECTURE.md §5.21 "What no fuse covers: the launch
// guard", TF 5.17 F7–F10). launchGate.ts runs it on the real process, as the first thing index.ts imports.
//
// The fuses (build/fuses.cjs) close RunAsNode, NODE_OPTIONS and the --inspect family for good. Nothing closes what else a program on the
// Mac can hand MuxCode's binary when it starts it:
//   - Chromium's --remote-debugging-* (DevTools over a port or a pipe: every page MuxCode opens, and so window.mux) and --js-flags (the
//     V8 flags of main itself);
//   - Chromium's child launchers, --renderer-cmd-prefix, --utility-cmd-prefix, --gpu-launcher and --browser-subprocess-path: a program of
//     the caller's choosing run as MuxCode's own child, so with MuxCode as its responsible process and MuxCode's folder grants (TF 5.17 P2);
//   - dyld's DYLD_* variables. MuxCode has no hardened runtime, so dyld honours DYLD_INSERT_LIBRARIES, and the library runs before any
//     JS: refusing to go on is all main can do there. The hardened runtime is what would close it.
// So a PACKAGED main reads its argv, Chromium's command line and its environment before anything else, and when any of these is there it
// writes one line to stderr and exits at once: before any window, service, single-instance hand-off (the running MuxCode is never told)
// or DevTools server (TF 5.17 F8). It refuses what the fuses already make inert too (--inspect*, --debug*, -e/--eval, NODE_OPTIONS,
// ELECTRON_RUN_AS_NODE): these are the helper's exec-screen lists (PeerRules.swift screenExec), which refuses a peer launched with any
// of them, so MuxCode says so when it starts instead of computer control failing later. (NODE_OPTIONS itself never gets this far in a
// packaged build: with its fuse off Electron removes it from the environment before main runs, while the exec-time environment the helper
// reads keeps it, F10. It stays listed for a build whose fuse was left open.)
//
// SIGUSR1: with NodeCliInspect off nothing handles it any more, and its default action ends the process at once (exit 158, TF 5.17 F4),
// with none of the quit sequence: no store flushed, no child stopped, the helper never told. A packaged main ignores it (F9).
//
// Dev and E2E (unpackaged) are left exactly as they were: Playwright's _electron launches main with --inspect=0 and
// --remote-debugging-port=0, and Node's own SIGUSR1 handler opens the inspector there, which inspectorWatch.ts watches for.

/** Switch families refused by prefix, as the helper's exec screen matches them (`--inspect-brk-node` is a sibling, not a list entry). */
export const REFUSED_SWITCH_FAMILIES: readonly string[] = ['inspect', 'debug', 'remote-debugging'];
/** Switches refused by exact name: the helper's (--js-flags, -e, --eval) and Chromium's child launchers. */
export const REFUSED_SWITCHES: readonly string[] = [
  'js-flags', 'e', 'eval',
  'renderer-cmd-prefix', 'utility-cmd-prefix', 'gpu-launcher', 'browser-subprocess-path',
];
/** Environment variables refused whatever their value (an empty one included, as the helper does). */
export const REFUSED_ENV: readonly string[] = ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS'];
export const REFUSED_ENV_PREFIXES: readonly string[] = ['DYLD_'];
/**
 * What Chromium's own command line (app.commandLine) is asked, by exact name, because it can't be listed: the refused switches, and every
 * member of the families Node or Chromium defines. On macOS it is built from argv (which is scanned whole), so this is the second look.
 */
export const COMMAND_LINE_SWITCHES: readonly string[] = [
  ...REFUSED_SWITCHES,
  'remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-debugging-targets', 'remote-debugging-io-pipes',
  'inspect', 'inspect-brk', 'inspect-brk-node', 'inspect-port', 'inspect-publish-uid', 'inspect-wait',
  'debug', 'debug-brk', 'debug-port',
];
/** A refused launch's exit status (sysexits EX_USAGE: the command was used wrongly). */
export const LAUNCH_REFUSED_EXIT = 64;

/**
 * A switch's name as the guard compares it, the helper's `switchName` exactly: without its value, its leading dashes (Chromium reads
 * `-switch` as `--switch`), its case, and with `_` read as `-` (Node reads `--inspect_brk` as `--inspect-brk`). undefined for an
 * argument that is not a switch. Pure.
 */
export function switchName(arg: string): string | undefined {
  if (!arg.startsWith('-')) return undefined;
  const eq = arg.indexOf('=');
  const bare = (eq < 0 ? arg : arg.slice(0, eq)).replace(/^-+/, '');
  return bare === '' ? undefined : bare.toLowerCase().replace(/_/g, '-');
}

/** Whether a switch name (switchName's form) is refused. Pure. */
export function isRefusedSwitch(name: string): boolean {
  return REFUSED_SWITCHES.includes(name) || REFUSED_SWITCH_FAMILIES.some((f) => name.startsWith(f));
}

export interface LaunchFacts {
  /** process.argv: argv[0] is the executable, the rest is scanned whole (a `--` ends nothing here). */
  argv: readonly string[];
  /** process.execArgv: the Node options Electron kept. */
  execArgv?: readonly string[];
  /** app.commandLine.hasSwitch. */
  hasSwitch?: (name: string) => boolean;
  env: Readonly<Record<string, string | undefined>>;
}

/**
 * The first thing that makes this launch unsafe, named without its value (`argument --remote-debugging-port`, `environment
 * DYLD_INSERT_LIBRARIES`); undefined when there is none. Pure.
 */
export function launchRefusal(f: LaunchFacts): string | undefined {
  for (const arg of [...f.argv.slice(1), ...(f.execArgv ?? [])]) {
    const name = switchName(arg);
    if (name !== undefined && isRefusedSwitch(name)) return `argument ${arg.split('=', 1)[0]}`;
  }
  for (const name of COMMAND_LINE_SWITCHES) {
    if (f.hasSwitch?.(name)) return `switch --${name}`;
  }
  for (const name of Object.keys(f.env)) {
    if (f.env[name] === undefined) continue;
    if (REFUSED_ENV.includes(name) || REFUSED_ENV_PREFIXES.some((p) => name.startsWith(p))) return `environment ${name}`;
  }
  return undefined;
}

/** The one stderr line a refused launch writes. */
export function refusalLine(found: string): string {
  return `MuxCode won't start: it was launched with ${found}, which would let another program run its own code as MuxCode. `
    + 'Open MuxCode from the Finder or the Dock (TF 5.17 F8).\n';
}

export interface LaunchGuardHost extends LaunchFacts {
  /** app.isPackaged: false in dev and E2E, which are never checked. */
  isPackaged: boolean;
  writeStderr: (text: string) => void;
  /** Ends the process at once, synchronously, before Chromium's main loop starts (launchGate.ts; TF 5.17 F8). */
  exit: (code: number) => void;
  /** process.on for SIGUSR1. */
  onSignal: (signal: 'SIGUSR1', handler: () => void) => void;
}

export type LaunchGuardResult = 'unchecked' | 'clean' | 'refused';

/**
 * Dev and E2E: nothing (`unchecked`). Packaged: a refused launch writes its line and exits (`refused`, in a test whose exit returns);
 * a clean one ignores SIGUSR1 from now on (`clean`).
 */
export function guardLaunch(h: LaunchGuardHost): LaunchGuardResult {
  if (!h.isPackaged) return 'unchecked';
  const found = launchRefusal(h);
  if (found !== undefined) {
    h.writeStderr(refusalLine(found));
    h.exit(LAUNCH_REFUSED_EXIT);
    return 'refused';
  }
  let told = false;
  h.onSignal('SIGUSR1', () => {
    if (told) return;
    told = true;
    h.writeStderr('[muxcode] SIGUSR1 ignored: a packaged MuxCode opens no debugger, and quits only through its quit sequence\n');
  });
  return 'clean';
}
