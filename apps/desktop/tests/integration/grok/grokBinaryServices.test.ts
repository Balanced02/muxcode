// The Grok binary in the service graph (ARCHITECTURE §5.3b, §5.10): resolved only with MUXCODE_EXPERIMENTAL_GROK=1, beside the claude
// binary, and sent as AppInfo.grokBinary by app.getInfo then only; `--version` runs fake-grok with GROK_HOME at
// <userData>/grok-version-home and leaves it unwritten; a Settings change of the Grok binary resolves it again. Temp HOME and userData;
// the fake Grok CLI only.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppSettings, BinaryInfo } from '@shared/models';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { createServices, type ElectronBindings, type Services } from '../../../src/main/services';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import { FAKE_CLAUDE_BIN, FAKE_GROK_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, readGrokLog, type TempHome } from '../../fixtures/home.mjs';

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const saved = {
  home: process.env.MUXCODE_HOME, flag: process.env.MUXCODE_EXPERIMENTAL_GROK, bin: process.env.MUXCODE_GROK_BIN, log: process.env.FAKE_GROK_LOG,
};
const restore = (key: string, value: string | undefined) => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

let h: TempHome;
let outside: string;
let userData: string;
let s: Services | undefined;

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
    baseEnv: { ...fakeClaudeEnv(h.home), SHELL: '/bin/sh', ...o.extraEnv },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.292', source: 'env' }),
    resolveGrokBinary: o.resolveGrokBinary,
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, storeDebounceMs: 5,
  });
}

beforeEach(() => {
  h = makeTempHome({ prefix: 'muxcode-grokbin-' });
  outside = makeTempDir('muxcode-grokbin-out-');
  userData = path.join(outside, 'userData');
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  process.env.MUXCODE_HOME = h.home;
});

afterEach(async () => {
  await s?.dispose();
  s = undefined;
  h.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  restore('MUXCODE_HOME', saved.home);
  restore('MUXCODE_EXPERIMENTAL_GROK', saved.flag);
  restore('MUXCODE_GROK_BIN', saved.bin);
  restore('FAKE_GROK_LOG', saved.log);
});

describe('Services.grokBinary', () => {
  it('is undefined without the flag, and nothing is resolved: app.getInfo carries no grokBinary', async () => {
    delete process.env.MUXCODE_EXPERIMENTAL_GROK;
    process.env.MUXCODE_GROK_BIN = FAKE_GROK_BIN;
    let calls = 0;
    s = await start({ resolveGrokBinary: async () => { calls++; return { path: FAKE_GROK_BIN, version: '1.0.62', source: 'env' }; } });
    expect(s.grokBinary()).toBeUndefined();
    expect(await s.handlersFor('window-1').app.getInfo()).not.toHaveProperty('grokBinary');
    await s.updateSettings({ grokBinary: 'custom', customGrokBinaryPath: '/opt/grok-native' });
    expect(calls).toBe(0);
    expect(s.grokBinary()).toBeUndefined();
    expect(await s.handlersFor('window-1').app.getInfo()).not.toHaveProperty('grokBinary');
  });

  it('with the flag: MUXCODE_GROK_BIN, its version from `--version` with the scratch GROK_HOME, which stays unwritten', async () => {
    process.env.MUXCODE_EXPERIMENTAL_GROK = '1';
    process.env.MUXCODE_GROK_BIN = FAKE_GROK_BIN;
    const log = path.join(outside, 'grok.log');
    s = await start({ extraEnv: { FAKE_GROK_LOG: log } });
    expect(s.grokBinary()).toEqual({ path: FAKE_GROK_BIN, version: '1.0.62', source: 'env' });
    // §4 AppInfo.grokBinary: what a window (or the phone, `app:getInfo` is allow) reads, the Claude binary beside it unchanged.
    const info = await s.handlersFor('window-1').app.getInfo();
    expect(info.grokBinary).toEqual({ path: FAKE_GROK_BIN, version: '1.0.62', source: 'env' });
    expect(info.binary).toMatchObject({ path: FAKE_CLAUDE_BIN, version: '2.1.292' });
    const [line] = readGrokLog(log);
    expect(line).toMatchObject({ event: 'start', argv: ['--version'], grokHome: path.join(userData, 'grok-version-home'), leakedKeys: [], compatOff: true });
    expect(fs.existsSync(path.join(userData, 'grok-version-home'))).toBe(false);
  });

  it('a change of the Grok binary setting resolves it again; another setting does not', async () => {
    process.env.MUXCODE_EXPERIMENTAL_GROK = '1';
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

  it('a resolver that throws leaves it undefined and the app starts', async () => {
    process.env.MUXCODE_EXPERIMENTAL_GROK = '1';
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
