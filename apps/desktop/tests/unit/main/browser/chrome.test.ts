// chrome.ts (ARCHITECTURE §5.19, TF 5.14): finding Google Chrome (/Applications, ~/Applications, then Spotlight; Chrome's bundle id and an
// executable required; version and tooOld), the launch flags MuxCode always uses (never the keychain, extension, sandbox or automation
// flags that would change a profile), and whether a profile folder is open in a live Chrome on this host (SingletonLock).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIN_CHROME_MAJOR } from '@shared/browser';
import { agentChromeArgs, CHROME_BUNDLE_ID, chromeUserAgent, findChrome, profileInUse, signInChromeArgs } from '../../../../src/main/browser/chrome';
import { makeTempDir } from '../../../fixtures/home.mjs';

const HOME = '/Users/alex';
const SYSTEM_APP = '/Applications/Google Chrome.app';
const USER_APP = '/Users/alex/Applications/Google Chrome.app';
const SPOTLIGHT_APP = '/Volumes/Tools/Browsers/Google Chrome.app';
const plistOf = (app: string) => path.join(app, 'Contents', 'Info.plist');
const exeOf = (app: string, name = 'Google Chrome') => path.join(app, 'Contents', 'MacOS', name);
const chromePlist = (o: Record<string, unknown> = {}) => ({
  CFBundleIdentifier: CHROME_BUNDLE_ID, CFBundleExecutable: 'Google Chrome', CFBundleShortVersionString: '152.0.7977.83', ...o,
});

/** Injected lookups over a fake disk: plists by app path, executables by path, Spotlight results; every call recorded. */
function fakeDisk(o: {
  plists?: Record<string, Record<string, unknown> | undefined | Error>;
  executables?: string[];
  spotlight?: string[] | Error;
} = {}) {
  const calls = { plists: [] as string[], spotlight: [] as string[], executables: [] as string[] };
  return {
    calls,
    options: {
      home: HOME,
      readPlist: async (file: string) => {
        calls.plists.push(file);
        const app = Object.keys(o.plists ?? {}).find((a) => plistOf(a) === file);
        const v = app ? o.plists![app] : undefined;
        if (v instanceof Error) throw v;
        return v;
      },
      findByBundleId: async (bundleId: string) => {
        calls.spotlight.push(bundleId);
        if (o.spotlight instanceof Error) throw o.spotlight;
        return o.spotlight ?? [];
      },
      isExecutable: async (file: string) => {
        calls.executables.push(file);
        return (o.executables ?? []).includes(file);
      },
    },
  };
}

describe('findChrome', () => {
  it('uses /Applications first and does not look any further', async () => {
    const d = fakeDisk({
      plists: { [SYSTEM_APP]: chromePlist(), [USER_APP]: chromePlist({ CFBundleShortVersionString: '153.0.1.1' }) },
      executables: [exeOf(SYSTEM_APP), exeOf(USER_APP)],
      spotlight: [SPOTLIGHT_APP],
    });
    expect(await findChrome(d.options)).toStrictEqual({
      found: true, appPath: SYSTEM_APP, executablePath: exeOf(SYSTEM_APP), version: '152.0.7977.83',
    });
    expect(d.calls.plists).toEqual([plistOf(SYSTEM_APP)]);
    expect(d.calls.executables).toEqual([exeOf(SYSTEM_APP)]);
    expect(d.calls.spotlight).toEqual([]);
  });

  it('falls back to ~/Applications (under the given home), then Spotlight, in that order', async () => {
    const user = fakeDisk({ plists: { [USER_APP]: chromePlist() }, executables: [exeOf(USER_APP)], spotlight: [SPOTLIGHT_APP] });
    expect(await findChrome(user.options)).toMatchObject({ found: true, appPath: USER_APP, executablePath: exeOf(USER_APP) });
    expect(user.calls.plists).toEqual([plistOf(SYSTEM_APP), plistOf(USER_APP)]);
    expect(user.calls.spotlight).toEqual([]);

    const spot = fakeDisk({ plists: { [SPOTLIGHT_APP]: chromePlist() }, executables: [exeOf(SPOTLIGHT_APP)], spotlight: [SPOTLIGHT_APP] });
    expect(await findChrome(spot.options)).toMatchObject({ found: true, appPath: SPOTLIGHT_APP, executablePath: exeOf(SPOTLIGHT_APP) });
    expect(spot.calls.plists).toEqual([plistOf(SYSTEM_APP), plistOf(USER_APP), plistOf(SPOTLIGHT_APP)]);
    expect(spot.calls.spotlight).toEqual([CHROME_BUNDLE_ID]);
    expect(CHROME_BUNDLE_ID).toBe('com.google.Chrome');
  });

  it('skips apps with another bundle id (Canary, Chromium, a look-alike, different case) and a missing plist', async () => {
    const canary = '/Applications/Google Chrome Canary.app';
    const chromium = '/Applications/Chromium.app';
    const lookalike = '/Users/alex/Downloads/Google Chrome.app';
    const d = fakeDisk({
      plists: {
        [SYSTEM_APP]: chromePlist({ CFBundleIdentifier: 'com.google.Chrome.canary' }),
        [USER_APP]: chromePlist({ CFBundleIdentifier: 'com.google.chrome' }),
        [chromium]: chromePlist({ CFBundleIdentifier: 'org.chromium.Chromium' }),
        [lookalike]: chromePlist({ CFBundleIdentifier: undefined }),
        [SPOTLIGHT_APP]: chromePlist(),
      },
      executables: [exeOf(SYSTEM_APP), exeOf(USER_APP), exeOf(chromium), exeOf(lookalike), exeOf(SPOTLIGHT_APP)],
      spotlight: [canary, chromium, lookalike, SPOTLIGHT_APP],
    });
    expect(await findChrome(d.options)).toMatchObject({ found: true, appPath: SPOTLIGHT_APP });
    // A wrong bundle id is rejected before its executable is even checked.
    expect(d.calls.executables).toEqual([exeOf(SPOTLIGHT_APP)]);
  });

  it('skips an app whose executable is missing or not executable', async () => {
    const d = fakeDisk({
      plists: { [SYSTEM_APP]: chromePlist(), [USER_APP]: chromePlist(), [SPOTLIGHT_APP]: chromePlist() },
      executables: [exeOf(SPOTLIGHT_APP)],
      spotlight: [SPOTLIGHT_APP],
    });
    expect(await findChrome(d.options)).toMatchObject({ found: true, appPath: SPOTLIGHT_APP, executablePath: exeOf(SPOTLIGHT_APP) });
    expect(d.calls.executables).toEqual([exeOf(SYSTEM_APP), exeOf(USER_APP), exeOf(SPOTLIGHT_APP)]);
  });

  it("uses the plist's CFBundleExecutable, and 'Google Chrome' when it is missing, empty or not a string", async () => {
    const custom = fakeDisk({ plists: { [SYSTEM_APP]: chromePlist({ CFBundleExecutable: 'Chrome Helper Launcher' }) }, executables: [exeOf(SYSTEM_APP, 'Chrome Helper Launcher')] });
    expect(await findChrome(custom.options)).toMatchObject({ found: true, executablePath: exeOf(SYSTEM_APP, 'Chrome Helper Launcher') });
    expect(custom.calls.executables).toEqual([exeOf(SYSTEM_APP, 'Chrome Helper Launcher')]);

    for (const CFBundleExecutable of [undefined, '', 42, null, ['Google Chrome']]) {
      const d = fakeDisk({ plists: { [SYSTEM_APP]: chromePlist({ CFBundleExecutable }) }, executables: [exeOf(SYSTEM_APP)] });
      expect(await findChrome(d.options)).toMatchObject({ found: true, executablePath: exeOf(SYSTEM_APP) });
    }
  });

  it('reads the version; tooOld only below MIN_CHROME_MAJOR; no version key when the plist has none', async () => {
    const find = (version: unknown) =>
      findChrome(fakeDisk({ plists: { [SYSTEM_APP]: chromePlist({ CFBundleShortVersionString: version }) }, executables: [exeOf(SYSTEM_APP)] }).options);
    const base = { found: true, appPath: SYSTEM_APP, executablePath: exeOf(SYSTEM_APP) };

    expect(MIN_CHROME_MAJOR).toBe(136);
    expect(await find('136.0.7103.49')).toStrictEqual({ ...base, version: '136.0.7103.49' });
    expect(await find('152.0.7977.83')).toStrictEqual({ ...base, version: '152.0.7977.83' });
    expect(await find('1000.0')).toStrictEqual({ ...base, version: '1000.0' });
    expect(await find('135.0.7049.115')).toStrictEqual({ ...base, version: '135.0.7049.115', tooOld: true });
    expect(await find('99')).toStrictEqual({ ...base, version: '99', tooOld: true });
    expect(await find('0.1')).toStrictEqual({ ...base, version: '0.1', tooOld: true });
    // An unparseable version is kept but never marks the install too old.
    expect(await find('beta')).toStrictEqual({ ...base, version: 'beta' });
    // No usable version string: no version, no tooOld.
    expect(await find(undefined)).toStrictEqual(base);
    expect(await find('')).toStrictEqual(base);
    expect(await find(152)).toStrictEqual(base);
  });

  it('returns { found: false } when nothing matches', async () => {
    const empty = fakeDisk();
    expect(await findChrome(empty.options)).toStrictEqual({ found: false });
    expect(empty.calls.plists).toEqual([plistOf(SYSTEM_APP), plistOf(USER_APP)]);
    expect(empty.calls.spotlight).toEqual([CHROME_BUNDLE_ID]);

    const wrong = fakeDisk({
      plists: { [SYSTEM_APP]: chromePlist({ CFBundleIdentifier: 'com.microsoft.edgemac' }), [SPOTLIGHT_APP]: chromePlist() },
      executables: [exeOf(SYSTEM_APP)],
      spotlight: [SPOTLIGHT_APP],
    });
    expect(await findChrome(wrong.options)).toStrictEqual({ found: false });
  });

  it('reads each app once even when Spotlight lists /Applications or ~/Applications again', async () => {
    const d = fakeDisk({ plists: {}, spotlight: [SYSTEM_APP, USER_APP, SYSTEM_APP, SPOTLIGHT_APP, SPOTLIGHT_APP] });
    expect(await findChrome(d.options)).toStrictEqual({ found: false });
    expect(d.calls.plists).toEqual([plistOf(SYSTEM_APP), plistOf(USER_APP), plistOf(SPOTLIGHT_APP)]);
  });

  it('tolerates a readPlist that rejects (that app is skipped) and a findByBundleId that rejects (no Spotlight results)', async () => {
    const plistFails = fakeDisk({
      plists: { [SYSTEM_APP]: new Error('plutil: permission denied'), [USER_APP]: chromePlist() },
      executables: [exeOf(SYSTEM_APP), exeOf(USER_APP)],
    });
    expect(await findChrome(plistFails.options)).toMatchObject({ found: true, appPath: USER_APP });

    const spotlightFails = fakeDisk({ plists: { [SYSTEM_APP]: new Error('unreadable') }, spotlight: new Error('mdfind timed out') });
    expect(await findChrome(spotlightFails.options)).toStrictEqual({ found: false });
    expect(spotlightFails.calls.spotlight).toEqual([CHROME_BUNDLE_ID]);
  });

  it('treats a plist that is not the expected object shape as not Chrome', async () => {
    for (const plist of [undefined, {}, { CFBundleIdentifier: ['com.google.Chrome'] }, { CFBundleIdentifier: ' com.google.Chrome' }]) {
      const d = fakeDisk({ plists: { [SYSTEM_APP]: plist as Record<string, unknown> | undefined }, executables: [exeOf(SYSTEM_APP)] });
      expect(await findChrome(d.options)).toStrictEqual({ found: false });
      expect(d.calls.executables).toEqual([]);
    }
  });
});

const FORBIDDEN_FLAGS = [
  '--use-mock-keychain', '--password-store', '--disable-extensions', '--no-sandbox', '--enable-automation', '--remote-debugging-port',
];
const hasForbidden = (args: string[]) => args.filter((a) => FORBIDDEN_FLAGS.some((f) => a.startsWith(f)));

describe('agentChromeArgs', () => {
  const DIR = '/Users/alex/Library/Application Support/MuxCode/browser-profiles/0b6f2c3e-1d2a-4c5b-9e8f-7a6b5c4d3e2f';

  it('is exactly the profile folder, the DevTools pipe, no prompts, and no startup window', () => {
    expect(agentChromeArgs(DIR, { headless: false })).toEqual([
      `--user-data-dir=${DIR}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--no-startup-window',
    ]);
  });

  it('opens no window and no start page, so a launch never takes the focus off what the owner is doing', () => {
    for (const headless of [false, true]) {
      const args = agentChromeArgs(DIR, { headless });
      expect(args).toContain('--no-startup-window');
      // A start URL would give Chrome a window to open, which is exactly what --no-startup-window is there to prevent.
      expect(args.filter((a) => !a.startsWith('--'))).toEqual([]);
    }
  });

  it('only the tests-only mock keychain flag adds --use-mock-keychain, and never by default', () => {
    // A throwaway HOME has no login keychain, so Chrome would ask macOS for one; a real profile must never be opened this way (TF 5.14).
    expect(agentChromeArgs(DIR, { headless: true, mockKeychain: undefined })).not.toContain('--use-mock-keychain');
    expect(agentChromeArgs(DIR, { headless: true, mockKeychain: false })).not.toContain('--use-mock-keychain');
    expect(agentChromeArgs(DIR, { headless: true, mockKeychain: true })).toEqual([
      `--user-data-dir=${DIR}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--no-startup-window',
      '--headless=new', '--window-size=1280,900', '--use-mock-keychain',
    ]);
    expect(signInChromeArgs(DIR, 'https://example.com', { mockKeychain: true })).toEqual([
      `--user-data-dir=${DIR}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', 'https://example.com',
    ]);
    expect(signInChromeArgs(DIR)).not.toContain('--use-mock-keychain');
  });

  it('headless adds --headless=new and a window size, because its default would put pages in a 756x469 viewport', () => {
    expect(agentChromeArgs(DIR, { headless: true })).toEqual([
      `--user-data-dir=${DIR}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--no-startup-window',
      '--headless=new', '--window-size=1280,900',
    ]);
    // A visible window keeps whatever size the owner last gave it.
    expect(agentChromeArgs(DIR, { headless: false }).some((a) => a.startsWith('--window-size'))).toBe(false);
  });

  it('renders a headless Chrome at the Mac\'s display scale (2) with a launch flag, never an emulated one (TF 5.14); 1 and a window pass none', () => {
    expect(agentChromeArgs(DIR, { headless: true, deviceScale: 2 })).toEqual([
      `--user-data-dir=${DIR}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--no-startup-window',
      '--headless=new', '--window-size=1280,900', '--force-device-scale-factor=2',
    ]);
    expect(agentChromeArgs(DIR, { headless: true, deviceScale: 3 })).toContain('--force-device-scale-factor=2');
    for (const o of [{ headless: true, deviceScale: 1 }, { headless: true }, { headless: false, deviceScale: 2 }, { headless: true, deviceScale: 1.4 }]) {
      expect(agentChromeArgs(DIR, o).some((a) => a.startsWith('--force-device-scale-factor')), JSON.stringify(o)).toBe(false);
    }
  });

  it('gives a headless Chrome the User-Agent its windowed self sends (CloudFront refuses HeadlessChrome, TF 5.14); a window passes none', () => {
    const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
    expect(agentChromeArgs(DIR, { headless: true, deviceScale: 2, version: '154.0.8037.92' })).toEqual([
      `--user-data-dir=${DIR}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--no-startup-window',
      '--headless=new', '--window-size=1280,900', '--force-device-scale-factor=2', `--user-agent=${ua}`,
    ]);
    expect(agentChromeArgs(DIR, { headless: false, version: '154.0.8037.92' }).some((a) => a.startsWith('--user-agent'))).toBe(false);
    for (const version of [undefined, '', 'beta', '.1', '0.1']) {
      expect(agentChromeArgs(DIR, { headless: true, version }).some((a) => a.startsWith('--user-agent')), String(version)).toBe(false);
    }
  });

  it('builds the reduced User-Agent from the major version alone, never the word Headless', () => {
    expect(chromeUserAgent('154.0.8037.92')).toBe('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36');
    expect(chromeUserAgent('155')).toContain(' Chrome/155.0.0.0 ');
    expect(chromeUserAgent('154.0.8037.92')).not.toMatch(/headless/i);
    for (const v of [undefined, '', 'Chrome 154', 'x154', '0']) expect(chromeUserAgent(v), String(v)).toBeUndefined();
  });

  it('keeps a folder with spaces as one argument and never includes the flags that change keychain, extensions, sandbox or automation', () => {
    for (const headless of [false, true]) {
      const args = agentChromeArgs(DIR, { headless });
      expect(args.filter((a) => a.startsWith('--user-data-dir='))).toEqual([`--user-data-dir=${DIR}`]);
      expect(hasForbidden(args)).toEqual([]);
      expect(args.some((a) => a.startsWith('--remote-debugging-address'))).toBe(false);
      expect(args.filter((a) => a.startsWith('--headless'))).toEqual(headless ? ['--headless=new'] : []);
    }
  });
});

describe('signInChromeArgs', () => {
  const DIR = '/Users/alex/Library/Application Support/MuxCode/browser-profiles/0b6f2c3e-1d2a-4c5b-9e8f-7a6b5c4d3e2f';

  it('is the same folder and prompts flags with no DevTools pipe; the URL (if any) goes last', () => {
    expect(signInChromeArgs(DIR)).toEqual([`--user-data-dir=${DIR}`, '--no-first-run', '--no-default-browser-check']);
    expect(signInChromeArgs(DIR, 'https://portal.example.com/login')).toEqual([
      `--user-data-dir=${DIR}`, '--no-first-run', '--no-default-browser-check', 'https://portal.example.com/login',
    ]);
    expect(signInChromeArgs(DIR, '')).toEqual([`--user-data-dir=${DIR}`, '--no-first-run', '--no-default-browser-check']);
  });

  it('never uses the pipe, headless or any flag that would change how the profile stores sign-ins', () => {
    for (const args of [signInChromeArgs(DIR), signInChromeArgs(DIR, 'https://portal.example.com')]) {
      expect(args.some((a) => a.startsWith('--remote-debugging'))).toBe(false);
      expect(args.some((a) => a.startsWith('--headless'))).toBe(false);
      expect(hasForbidden(args)).toEqual([]);
    }
  });

  it("uses the same --user-data-dir and keychain mode as the agent's launch (only the pipe, headless and start page differ)", () => {
    const agent = agentChromeArgs(DIR, { headless: false });
    const signIn = signInChromeArgs(DIR);
    expect(agent.filter((a) => !['--remote-debugging-pipe', '--no-startup-window'].includes(a))).toEqual(signIn);
  });
});

describe('profileInUse', () => {
  const HOST = 'alex-mbp.local';
  let dir: string;
  const lock = (target: string) => fs.symlinkSync(target, path.join(dir, 'SingletonLock'));

  beforeEach(() => {
    dir = makeTempDir('muxcode-chrome-lock-');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('is true for a lock on this host whose process is alive (hostnames may contain dashes)', async () => {
    lock(`${HOST}-4242`);
    const asked: number[] = [];
    expect(await profileInUse(dir, { hostname: HOST, alive: (pid) => (asked.push(pid), true) })).toBe(true);
    expect(asked).toEqual([4242]);
  });

  it('is false for a lock left by a dead process', async () => {
    lock(`${HOST}-4242`);
    expect(await profileInUse(dir, { hostname: HOST, alive: () => false })).toBe(false);
  });

  it("is false for another host's lock without asking whether the pid is alive", async () => {
    lock('tempo-build-01.local-4242');
    let asked = false;
    expect(await profileInUse(dir, { hostname: HOST, alive: () => (asked = true) })).toBe(false);
    expect(asked).toBe(false);
    // A host whose name merely ends with ours is another host.
    fs.rmSync(path.join(dir, 'SingletonLock'));
    lock(`build-${HOST}-4242`);
    expect(await profileInUse(dir, { hostname: HOST, alive: () => true })).toBe(false);
  });

  it('is false for a malformed lock target or pid 0', async () => {
    const targets = [HOST, `${HOST}-`, `${HOST}-12a`, `${HOST}-4242 `, `${HOST}-4242\n`, `4242-${HOST}`, '/tmp/SingletonLock', `${HOST}-0`, `${HOST}-00`];
    for (const target of targets) {
      fs.rmSync(path.join(dir, 'SingletonLock'), { force: true });
      lock(target);
      expect(await profileInUse(dir, { hostname: HOST, alive: () => true }), target).toBe(false);
    }
  });

  it('is false with no lock, a regular file named SingletonLock, or a missing folder', async () => {
    expect(await profileInUse(dir, { hostname: HOST, alive: () => true })).toBe(false);
    fs.writeFileSync(path.join(dir, 'SingletonLock'), `${HOST}-4242`);
    expect(await profileInUse(dir, { hostname: HOST, alive: () => true })).toBe(false);
    expect(await profileInUse(path.join(dir, 'does-not-exist'), { hostname: HOST, alive: () => true })).toBe(false);
  });

  it("defaults to this machine's hostname and a real liveness check", async () => {
    lock(`${os.hostname()}-${process.pid}`);
    expect(await profileInUse(dir)).toBe(true);

    // A process that has already exited.
    const exited = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore' });
    expect(exited.pid).toBeGreaterThan(0);
    fs.rmSync(path.join(dir, 'SingletonLock'));
    lock(`${os.hostname()}-${exited.pid}`);
    expect(await profileInUse(dir)).toBe(false);

    // Another user's process (launchd, pid 1): kill(pid, 0) fails with EPERM, which still means alive.
    fs.rmSync(path.join(dir, 'SingletonLock'));
    lock(`${os.hostname()}-1`);
    expect(await profileInUse(dir)).toBe(true);

    // The right pid on another host.
    fs.rmSync(path.join(dir, 'SingletonLock'));
    lock(`not-${os.hostname()}-x-${process.pid}`);
    expect(await profileInUse(dir)).toBe(false);
  });
});

describe('findChrome hardening', () => {
  const chromePlist = (o: Record<string, unknown> = {}) => ({ CFBundleIdentifier: CHROME_BUNDLE_ID, CFBundleShortVersionString: '152.0.7977.83', ...o });

  it('refuses a CFBundleExecutable that is a path, and survives lookups that throw synchronously or reject', async () => {
    for (const bad of ['../../../bin/sh', 'MacOS/Google Chrome', '..', '.', 'a\\b']) {
      const found = await findChrome({ home: '/Users/alex', readPlist: async () => chromePlist({ CFBundleExecutable: bad }), findByBundleId: async () => [], isExecutable: async () => true });
      expect(found, bad).toEqual({ found: false });
    }
    const throwing = await findChrome({
      home: '/Users/alex',
      readPlist: (() => { throw new Error('plutil exploded'); }) as never,
      findByBundleId: (() => { throw new Error('mdfind exploded'); }) as never,
      isExecutable: async () => true,
    });
    expect(throwing).toEqual({ found: false });
    const rejectingExec = await findChrome({ home: '/Users/alex', readPlist: async () => chromePlist(), findByBundleId: async () => [], isExecutable: () => Promise.reject(new Error('EACCES')) });
    expect(rejectingExec).toEqual({ found: false });
    const odd = await findChrome({ home: '/Users/alex', readPlist: async () => undefined, findByBundleId: async () => 'not a list' as never, isExecutable: async () => true });
    expect(odd).toEqual({ found: false });
  });
});
