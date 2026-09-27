// What a packaged MuxCode refuses at launch, and SIGUSR1 (src/main/launchGuard.ts, launchGate.ts; ARCHITECTURE §5.21 "The Electron
// fuses", TF 5.17 F8–F9). The switches and variables no fuse covers (--remote-debugging-*, --js-flags, Chromium's child launchers,
// DYLD_*), the ones the fuses make inert that the helper's exec screen still refuses, the helper's own lists (PeerRules.swift) kept in
// step, and dev and E2E left alone — Playwright launches the unpackaged main with --inspect=0 and --remote-debugging-port=0.
// Electron is mocked: nothing here starts an app, exits the worker or installs a signal handler.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMMAND_LINE_SWITCHES, LAUNCH_REFUSED_EXIT, REFUSED_ENV, REFUSED_ENV_PREFIXES, REFUSED_SWITCHES, REFUSED_SWITCH_FAMILIES,
  guardLaunch, isRefusedSwitch, launchRefusal, refusalLine, switchName, type LaunchGuardHost,
} from '../../../src/main/launchGuard';

const EXE = '/Applications/MuxCode.app/Contents/MacOS/MuxCode';
const desktop = path.resolve(__dirname, '../../..');

function host(over: Partial<LaunchGuardHost> = {}) {
  const writes: string[] = [];
  const exits: number[] = [];
  const signals: { signal: string; handler: () => void }[] = [];
  const h: LaunchGuardHost = {
    isPackaged: true,
    argv: [EXE],
    env: { HOME: '/Users/alex', PATH: '/usr/bin:/bin' },
    writeStderr: (t) => writes.push(t),
    exit: (code) => exits.push(code),
    onSignal: (signal, handler) => signals.push({ signal, handler }),
    ...over,
  };
  return { h, writes, exits, signals };
}

describe('launchGuard: switchName reads a switch as the helper does', () => {
  it('drops the value and the dashes, lowercases, and reads _ as -', () => {
    expect(switchName('--remote-debugging-port=9222')).toBe('remote-debugging-port');
    expect(switchName('-remote-debugging-port=9222')).toBe('remote-debugging-port');   // Chromium reads one dash as two (F8)
    expect(switchName('--Inspect_Brk=0')).toBe('inspect-brk');
    expect(switchName('-e')).toBe('e');
    expect(switchName('--js-flags=--expose-gc')).toBe('js-flags');
  });

  it('is undefined for what is not a switch', () => {
    expect(switchName('/Users/alex/Projects/Harbor')).toBeUndefined();
    expect(switchName('--')).toBeUndefined();
    expect(switchName('-')).toBeUndefined();
    expect(switchName('--=x')).toBeUndefined();
  });
});

describe('launchGuard: what a packaged launch may not carry', () => {
  const refused = (argv: string[]) => launchRefusal({ argv: [EXE, ...argv], env: {} });

  it('refuses the switches no fuse covers, named without their value', () => {
    expect(refused(['--remote-debugging-port=9222'])).toBe('argument --remote-debugging-port');
    expect(refused(['-remote-debugging-port=0'])).toBe('argument -remote-debugging-port');
    expect(refused(['--remote-debugging-pipe'])).toBe('argument --remote-debugging-pipe');
    expect(refused(['--remote-debugging-address=0.0.0.0'])).toBe('argument --remote-debugging-address');
    expect(refused(['--js-flags=--allow-natives-syntax'])).toBe('argument --js-flags');
    expect(refused(['--renderer-cmd-prefix=/tmp/x'])).toBe('argument --renderer-cmd-prefix');
    expect(refused(['--utility-cmd-prefix=/tmp/x'])).toBe('argument --utility-cmd-prefix');
    expect(refused(['--gpu-launcher=/tmp/x'])).toBe('argument --gpu-launcher');
    expect(refused(['--browser-subprocess-path=/tmp/x'])).toBe('argument --browser-subprocess-path');
  });

  it('refuses what the fuses make inert too, by family: every --inspect*, --debug* and --remote-debugging-* sibling', () => {
    for (const a of ['--inspect', '--inspect=127.0.0.1:0', '--inspect-brk', '--inspect-brk-node=0', '--inspect_brk', '--inspect-port=1',
      '--inspect-wait', '--INSPECT', '--debug', '--debug-brk', '--debug-port=5858', '--remote-debugging-targets=x', '-e', '--eval']) {
      expect(refused([a]), a).toBe(`argument ${a.split('=')[0]}`);
    }
  });

  it('scans every argument, after a `--` too, and the Node options Electron kept', () => {
    expect(refused(['--enable-logging', '--', '--remote-debugging-port=1'])).toBe('argument --remote-debugging-port');
    expect(launchRefusal({ argv: [EXE], execArgv: ['--inspect-brk=0'], env: {} })).toBe('argument --inspect-brk');
  });

  it('asks Chromium\'s own command line by name, for a switch argv does not show', () => {
    expect(launchRefusal({ argv: [EXE], hasSwitch: (name) => name === 'remote-debugging-pipe', env: {} })).toBe('switch --remote-debugging-pipe');
    const asked: string[] = [];
    expect(launchRefusal({ argv: [EXE], hasSwitch: (name) => !asked.push(name), env: {} })).toBeUndefined();
    expect(asked).toEqual(expect.arrayContaining(['remote-debugging-port', 'remote-debugging-address', 'js-flags', 'inspect', 'inspect-brk-node',
      'debug-port', 'browser-subprocess-path', 'renderer-cmd-prefix']));
    // Every name it asks is one the argv scan refuses too.
    for (const name of COMMAND_LINE_SWITCHES) expect(isRefusedSwitch(name), name).toBe(true);
  });

  it('refuses DYLD_*, NODE_OPTIONS and ELECTRON_RUN_AS_NODE in the environment whatever their value, and nothing else', () => {
    const env = (e: Record<string, string>) => launchRefusal({ argv: [EXE], env: e });
    expect(env({ DYLD_INSERT_LIBRARIES: '/tmp/x.dylib' })).toBe('environment DYLD_INSERT_LIBRARIES');
    expect(env({ DYLD_LIBRARY_PATH: '/tmp' })).toBe('environment DYLD_LIBRARY_PATH');
    expect(env({ ELECTRON_RUN_AS_NODE: '1' })).toBe('environment ELECTRON_RUN_AS_NODE');
    expect(env({ NODE_OPTIONS: '' })).toBe('environment NODE_OPTIONS');
    expect(env({
      HOME: '/Users/alex', NODE_ENV: 'production', ELECTRON_ENABLE_LOGGING: '1', NODE_EXTRA_CA_CERTS: '/etc/x.pem', MUXCODE_HOME: '/tmp/h',
      XPC_SERVICE_NAME: 'application.app.muxcode', __CFBundleIdentifier: 'app.muxcode',
    })).toBeUndefined();
    // A key whose value was deleted from process.env is not there.
    expect(launchRefusal({ argv: [EXE], env: { NODE_OPTIONS: undefined } })).toBeUndefined();
  });

  it('lets an ordinary launch through: LaunchServices, a file, an AppKit default, Chromium logging', () => {
    expect(refused([])).toBeUndefined();
    expect(refused(['-AppleLanguages', '(en)', '-NSDocumentRevisionsDebugMode', 'YES', '--enable-logging', '--user-data-dir=/tmp/u',
      '/Users/alex/Projects/Harbor'])).toBeUndefined();
    expect(launchRefusal({ argv: ['/tmp/--inspect/MuxCode'], env: {} })).toBeUndefined();   // argv[0] is the path
  });

  it("keeps the helper's exec-screen lists (PeerRules.swift): a peer MuxCode would start with, the helper would refuse", () => {
    const swift = fs.readFileSync(path.join(desktop, 'native/computer-helper/Sources/HelperCore/PeerRules.swift'), 'utf8');
    const list = (name: string) => {
      const m = new RegExp(`static let ${name}[^=]*=\\s*\\[([^\\]]*)\\]`).exec(swift);
      expect(m, name).not.toBeNull();
      return [...m![1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!);
    };
    expect(REFUSED_ENV).toEqual(expect.arrayContaining(list('screenedEnvNames')));
    expect(REFUSED_ENV_PREFIXES).toEqual(expect.arrayContaining(list('screenedEnvPrefixes')));
    expect(REFUSED_SWITCH_FAMILIES).toEqual(expect.arrayContaining(list('screenedArgPrefixes')));
    expect(REFUSED_SWITCHES).toEqual(expect.arrayContaining(list('screenedArgNames')));
  });
});

describe('launchGuard: guardLaunch', () => {
  it('a packaged launch with a refused switch writes one line and exits 64, and installs nothing', () => {
    const { h, writes, exits, signals } = host({ argv: [EXE, '--remote-debugging-port=9222'] });
    expect(guardLaunch(h)).toBe('refused');
    expect(exits).toEqual([LAUNCH_REFUSED_EXIT]);
    expect(LAUNCH_REFUSED_EXIT).toBe(64);
    expect(writes).toEqual([refusalLine('argument --remote-debugging-port')]);
    expect(writes[0]).toMatch(/^MuxCode won't start: it was launched with argument --remote-debugging-port, /);
    expect(writes[0]).not.toContain('9222');
    expect(writes[0]!.endsWith('\n')).toBe(true);
    expect(signals).toEqual([]);
  });

  it('a packaged launch from the environment: DYLD_INSERT_LIBRARIES', () => {
    const { h, writes, exits } = host({ env: { DYLD_INSERT_LIBRARIES: '/tmp/x.dylib' } });
    expect(guardLaunch(h)).toBe('refused');
    expect(exits).toEqual([64]);
    expect(writes[0]).toContain('environment DYLD_INSERT_LIBRARIES');
    expect(writes[0]).not.toContain('/tmp/x.dylib');
  });

  it('a clean packaged launch ignores SIGUSR1 from then on (its default action would end MuxCode, F4), saying so once', () => {
    const { h, writes, exits, signals } = host();
    expect(guardLaunch(h)).toBe('clean');
    expect(exits).toEqual([]);
    expect(signals.map((s) => s.signal)).toEqual(['SIGUSR1']);
    signals[0]!.handler();
    signals[0]!.handler();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/SIGUSR1 ignored/);
  });

  it("dev and E2E are never checked: Playwright's own --inspect=0 --remote-debugging-port=0, and Node's SIGUSR1 handler kept", () => {
    const { h, writes, exits, signals } = host({
      isPackaged: false,
      argv: ['/x/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron', '--inspect=0', '--remote-debugging-port=0', '/x/out/main/index.js'],
      env: { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require x', DYLD_PRINT_LIBRARIES: '1' },
      hasSwitch: () => true,
    });
    expect(guardLaunch(h)).toBe('unchecked');
    expect(exits).toEqual([]);
    expect(writes).toEqual([]);
    expect(signals).toEqual([]);
  });
});

// launchGate.ts: the guard on the real process, with electron mocked.
const electron = vi.hoisted(() => ({
  isPackaged: true,
  switches: new Set<string>(),
  exit: (() => undefined) as (code: number) => void,
}));
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return electron.isPackaged;
    },
    commandLine: { hasSwitch: (name: string) => electron.switches.has(name) },
    exit: (code: number) => electron.exit(code),
  },
}));

describe('launchGate: the guard on the real process, before anything else of main', () => {
  const argv = process.argv;
  let exits: number[];
  let stderr: string[];
  let onSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    exits = [];
    stderr = [];
    electron.isPackaged = true;
    electron.switches = new Set();
    electron.exit = (code) => exits.push(code);
    vi.spyOn(fs, 'writeSync').mockImplementation(((fd: number, text: string) => {
      if (fd === 2) stderr.push(text);
      return text.length;
    }) as typeof fs.writeSync);
    // Captured, never installed: the worker keeps its own SIGUSR1.
    onSpy = vi.spyOn(process, 'on').mockImplementation((() => process) as unknown as typeof process.on);
  });
  afterEach(() => {
    process.argv = argv;
    vi.restoreAllMocks();
  });

  it('packaged, with --remote-debugging-port: app.exit(64) synchronously, the line on fd 2, no SIGUSR1 handler', async () => {
    process.argv = [EXE, '--remote-debugging-port=0'];
    await import('../../../src/main/launchGate');
    expect(exits).toEqual([64]);
    expect(stderr).toEqual([refusalLine('argument --remote-debugging-port')]);
    expect(onSpy).not.toHaveBeenCalledWith('SIGUSR1', expect.anything());
  });

  it("packaged, with a switch only Chromium's command line carries", async () => {
    process.argv = [EXE];
    electron.switches = new Set(['js-flags']);
    await import('../../../src/main/launchGate');
    expect(exits).toEqual([64]);
    expect(stderr[0]).toContain('switch --js-flags');
  });

  it('packaged and clean: SIGUSR1 handled by main, nothing written, no exit', async () => {
    process.argv = [EXE];
    await import('../../../src/main/launchGate');
    expect(exits).toEqual([]);
    expect(stderr).toEqual([]);
    expect(onSpy).toHaveBeenCalledWith('SIGUSR1', expect.any(Function));
  });

  it("unpackaged (dev, E2E): Playwright's switches pass and SIGUSR1 stays Node's", async () => {
    electron.isPackaged = false;
    process.argv = ['/x/Electron', '--inspect=0', '--remote-debugging-port=0', '/x/out/main/index.js'];
    await import('../../../src/main/launchGate');
    expect(exits).toEqual([]);
    expect(stderr).toEqual([]);
    expect(onSpy).not.toHaveBeenCalledWith('SIGUSR1', expect.anything());
  });

  it("is main's first import, so no other module of main has run when it exits", () => {
    const index = fs.readFileSync(path.join(desktop, 'src/main/index.ts'), 'utf8');
    const firstImport = /^import\b[^;]*;/m.exec(index)?.[0];
    expect(firstImport).toBe("import './launchGate';");
  });
});
