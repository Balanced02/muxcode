// The Grok binary in the service graph (ARCHITECTURE §5.3b, §5.10): resolved at every start beside the claude binary, and sent as
// AppInfo.grokBinary by app.getInfo; `--version` runs fake-grok with GROK_HOME at <userData>/grok-version-home and leaves it unwritten; a
// Settings change of the Grok binary resolves it again, and so does a login-shell env that only the background retry captured. A test
// reaches a grok only by choosing one: a home that is not the OS user's own
// never has its login-shell PATH searched (§0 rule 8), so a grok-native stub on the PATH — where `npm i -g` puts the real one, beside
// node — is never run unless MUXCODE_GROK_BIN or the custom path names it. Temp HOME and userData; the fake Grok CLI and a stub only.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppSettings, BinaryInfo } from '@shared/models';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { createServices, type ElectronBindings, type Services } from '../../../src/main/services';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import type { ShellEnvCaptureResult } from '../../../src/main/env/shellEnv';
import { GROK_PATH_NOT_SEARCHED, resolveGrokBinary } from '../../../src/main/grok/binary';
import { FAKE_CLAUDE_BIN, FAKE_GROK_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, readGrokLog, type TempHome } from '../../fixtures/home.mjs';

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const saved = { home: process.env.MUXCODE_HOME, bin: process.env.MUXCODE_GROK_BIN, log: process.env.FAKE_GROK_LOG };
const restore = (key: string, value: string | undefined) => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

let h: TempHome;
let outside: string;
let userData: string;
let s: Services | undefined;
/** The base env every start gets: the fake CLIs' (temp HOME, a PATH with node's folder on it). */
let baseEnv: () => Record<string, string>;

function electron(): ElectronBindings {
  return {
    appVersion: '0.1.0-test', platform: 'darwin',
    openExternal: async () => {}, pickDirectory: async () => h.home, revealPath: () => {}, copyText: () => {},
    trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
  };
}

function start(o: { resolveGrokBinary?: (settings: AppSettings) => Promise<BinaryInfo>; extraEnv?: Record<string, string> } = {}): Promise<Services> {
  return createServices({
    home: h.home, userData, user: 'alex', electron: electron(), keychain,
    baseEnv: { ...baseEnv(), ...o.extraEnv },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.292', source: 'env' }),
    resolveGrokBinary: o.resolveGrokBinary,
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, storeDebounceMs: 5,
  });
}

async function waitFor(fn: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(() => {
  h = makeTempHome({ prefix: 'muxcode-grokbin-' });
  outside = makeTempDir('muxcode-grokbin-out-');
  userData = path.join(outside, 'userData');
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  process.env.MUXCODE_HOME = h.home;
  baseEnv = () => ({ ...fakeClaudeEnv(h.home), SHELL: '/bin/sh' });
});

afterEach(async () => {
  await s?.dispose();
  s = undefined;
  h.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  restore('MUXCODE_HOME', saved.home);
  restore('MUXCODE_GROK_BIN', saved.bin);
  restore('FAKE_GROK_LOG', saved.log);
});

/**
 * A grok the PATH would offer: `<outside>/npm/bin/grok` linked to `<outside>/npm/lib/grok/bin/grok-native`, as `npm i -g` lays the real one
 * out (TF 10.1). A shell script, so it needs no node: each run appends its argv to `ran`, and `--version` answers as grok 1.0.77.
 */
function grokStub(): { bin: string; native: string; ran: string } {
  const lib = path.join(outside, 'npm', 'lib', 'grok', 'bin');
  const bin = path.join(outside, 'npm', 'bin');
  fs.mkdirSync(lib, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  const native = path.join(lib, 'grok-native');
  const ran = path.join(outside, 'grok-stub-ran');
  fs.writeFileSync(native, `#!/bin/sh\necho "$@" >> '${ran}'\necho 'grok 1.0.77 (stub)'\n`, { mode: 0o755 });
  fs.symlinkSync(path.relative(bin, native), path.join(bin, 'grok'));
  return { bin, native, ran };
}

describe('Services.grokBinary', () => {
  it('nothing chosen: a grok-native on the PATH of a test home is never run; app.getInfo says why there is none', async () => {
    const stub = grokStub();
    baseEnv = () => ({ ...fakeClaudeEnv(h.home), SHELL: '/bin/sh', PATH: `${stub.bin}:${fakeClaudeEnv(h.home).PATH}` });
    delete process.env.MUXCODE_GROK_BIN;
    s = await start();
    expect(s.grokBinary()).toEqual({ path: '', version: null, source: 'system', warning: GROK_PATH_NOT_SEARCHED });
    expect(await s.handlersFor('window-1').app.getInfo()).toMatchObject({ grokBinary: { path: '', source: 'system' } });
    // Nothing that needs a grok runs one: Grok's account probes, its sign-in and the scan's Grok homes all need a path.
    await expect(s.accounts.beginLogin({ provider: 'grok' })).rejects.toThrow(GROK_PATH_NOT_SEARCHED);
    await s.updateSettings({ theme: 'dark' });
    expect(fs.existsSync(stub.ran)).toBe(false);
    // The same stub is a grok the PATH search would take (so the case above is not vacuous): only `searchPath` stood between them.
    const found = await resolveGrokBinary(s.settings(), {
      baseEnv: baseEnv(), home: h.home, scratchHome: path.join(userData, 'grok-version-home'), searchPath: true,
    });
    expect(found).toMatchObject({ path: stub.native, version: '1.0.77', source: 'system', systemPath: stub.native });
    expect(fs.readFileSync(stub.ran, 'utf8')).toBe('--version\n');
  });

  it('a test opts in by naming the grok: MUXCODE_GROK_BIN, or the custom path in Settings', async () => {
    const stub = grokStub();
    process.env.MUXCODE_GROK_BIN = stub.native;
    s = await start();
    expect(s.grokBinary()).toEqual({ path: stub.native, version: '1.0.77', source: 'env' });
    expect(fs.readFileSync(stub.ran, 'utf8')).toBe('--version\n');
    await s.dispose();
    s = undefined;
    fs.rmSync(stub.ran);
    delete process.env.MUXCODE_GROK_BIN;
    s = await start();
    expect(fs.existsSync(stub.ran)).toBe(false);
    await s.updateSettings({ grokBinary: 'custom', customGrokBinaryPath: stub.native });
    expect(s.grokBinary()).toMatchObject({ path: stub.native, version: '1.0.77', source: 'custom' });
    expect(fs.readFileSync(stub.ran, 'utf8')).toBe('--version\n');
  });

  it('MUXCODE_GROK_BIN: its version from `--version` with the scratch GROK_HOME, which stays unwritten', async () => {
    process.env.MUXCODE_GROK_BIN = FAKE_GROK_BIN;
    const log = path.join(outside, 'grok.log');
    s = await start({ extraEnv: { FAKE_GROK_LOG: log } });
    expect(s.grokBinary()).toEqual({ path: FAKE_GROK_BIN, version: '1.0.77', source: 'env' });
    // §4 AppInfo.grokBinary: what a window (or the phone, `app:getInfo` is allow) reads, the Claude binary beside it unchanged.
    const info = await s.handlersFor('window-1').app.getInfo();
    expect(info.grokBinary).toEqual({ path: FAKE_GROK_BIN, version: '1.0.77', source: 'env' });
    expect(info.binary).toMatchObject({ path: FAKE_CLAUDE_BIN, version: '2.1.292' });
    const [line] = readGrokLog(log);
    expect(line).toMatchObject({ event: 'start', argv: ['--version'], grokHome: path.join(userData, 'grok-version-home'), leakedKeys: [], compatOff: true });
    expect(fs.existsSync(path.join(userData, 'grok-version-home'))).toBe(false);
  });

  it('a change of the Grok binary setting resolves it again; another setting does not', async () => {
    const seen: (string | undefined)[] = [];
    s = await start({
      resolveGrokBinary: async (settings) => {
        seen.push(settings.customGrokBinaryPath);
        return { path: settings.customGrokBinaryPath ?? '', version: null, source: settings.grokBinary === 'custom' ? 'custom' : 'system' };
      },
    });
    expect(s.grokBinary()).toEqual({ path: '', version: null, source: 'system' });
    await s.updateSettings({ grokBinary: 'custom', customGrokBinaryPath: '/opt/grok-native' });
    expect(s.grokBinary()).toEqual({ path: '/opt/grok-native', version: null, source: 'custom' });
    await s.updateSettings({ theme: 'dark' });
    expect(seen).toEqual([undefined, '/opt/grok-native']);
    expect((await s.handlersFor('window-1').app.getInfo()).grokBinary).toEqual({ path: '/opt/grok-native', version: null, source: 'custom' });
  });

  describe('a login-shell env that only the background retry captured (§5.2, §5.3b)', () => {
    /** launchd's PATH, what a Finder launch's own env has: no npm or nvm bin, so no grok. */
    const LAUNCHD_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

    /**
     * Services whose first capture falls back to a launchd-PATH env and whose retry answers `retry` once released, with the app's own
     * resolver on the env services hands it and the PATH searched as for the OS user's own home. Never node's folder on a PATH here: the
     * real grok `npm i -g` puts beside node would be found.
     */
    async function startSlowShell(retry: (env: Record<string, string>) => ShellEnvCaptureResult) {
      const env = { ...fakeClaudeEnv(h.home), SHELL: '/bin/sh', PATH: LAUNCHD_PATH };
      const captures: (number | undefined)[] = [];
      const searched: (string | undefined)[] = [];
      let release!: () => void;
      const released = new Promise<void>((r) => { release = r; });
      let retried = false;
      delete process.env.MUXCODE_GROK_BIN;
      s = await createServices({
        home: h.home, userData, user: 'alex', electron: electron(), keychain,
        captureShellEnv: async ({ timeoutMs }): Promise<ShellEnvCaptureResult> => {
          captures.push(timeoutMs);
          if (captures.length === 1) return { env, source: 'fallback', error: 'timed out', durationMs: 5_000 };
          await released;
          retried = true;
          return retry(env);
        },
        resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.292', source: 'env' }),
        resolveGrokBinary: (settings, baseEnv) => {
          searched.push(baseEnv.PATH);
          return resolveGrokBinary(settings, { baseEnv, home: h.home, scratchHome: path.join(userData, 'grok-version-home'), searchPath: true });
        },
        gitBinary: '/usr/bin/git',
        probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
        gitWatch: () => () => {}, storeDebounceMs: 5,
      });
      return { captures, searched, release, retried: () => retried };
    }

    it('grok is resolved again on the retried env, whose PATH has the npm bin: found, and app.getInfo says so', async () => {
      const stub = grokStub();
      const slow = await startSlowShell((env) => ({ env: { ...env, PATH: `${stub.bin}:${LAUNCHD_PATH}` }, source: 'shell', durationMs: 7_000 }));
      expect(slow.captures).toEqual([undefined, 20_000]);
      // The first answer, on the fallback env: none found, and nothing run.
      expect(s!.grokBinary()).toMatchObject({ path: '', source: 'system', warning: expect.stringContaining('No grok-native was found on the login-shell PATH') });
      expect(fs.existsSync(stub.ran)).toBe(false);
      slow.release();
      await waitFor(() => s!.grokBinary()?.path === stub.native, 'grok resolved on the retried env');
      expect(s!.grokBinary()).toEqual({ path: stub.native, version: '1.0.77', source: 'system', systemPath: stub.native, systemVersion: '1.0.77' });
      expect(slow.searched).toEqual([LAUNCHD_PATH, `${stub.bin}:${LAUNCHD_PATH}`]);
      expect(s!.baseEnv().PATH).toBe(`${stub.bin}:${LAUNCHD_PATH}`);
      expect(fs.readFileSync(stub.ran, 'utf8')).toBe('--version\n');
      // What a window that loads now reads (one already open keeps what it read, §5.3b).
      expect((await s!.handlersFor('window-1').app.getInfo()).grokBinary).toMatchObject({ path: stub.native, source: 'system' });
    });

    it('a retry that fails too resolves nothing again', async () => {
      const slow = await startSlowShell((env) => ({ env, source: 'fallback', error: 'timed out', durationMs: 20_000 }));
      const warn = console.warn;
      console.warn = () => {};
      try {
        slow.release();
        await waitFor(slow.retried, 'the retry');
        await new Promise((r) => setTimeout(r, 50));
      } finally {
        console.warn = warn;
      }
      expect(slow.searched).toEqual([LAUNCHD_PATH]);
      expect(s!.grokBinary()).toMatchObject({ path: '', source: 'system' });
    });
  });

  it('a resolver that throws leaves it undefined and the app starts', async () => {
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...a: unknown[]) => { errors.push(a); };
    try {
      s = await start({ resolveGrokBinary: async () => { throw new Error('boom'); } });
    } finally {
      console.error = original;
    }
    expect(s.grokBinary()).toBeUndefined();
    expect(await s.handlersFor('window-1').app.getInfo()).not.toHaveProperty('grokBinary');
    expect(errors).toHaveLength(1);
  });
});
