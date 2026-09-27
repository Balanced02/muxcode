// Which helper main uses (docs/ARCHITECTURE.md §5.21): a packaged app's helper runs from ~/Applications — installed from the payload
// in Contents/Resources, never run from inside MuxCode.app (TF 5.17: TCC names the outer app for a nested one) — whatever the
// environment says; the fake (with an install step only into an isolated MUXCODE_HOME) or the dev helper, run in place, only in an
// unpackaged build; and a sentence when there is none.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEV_HELPER_MISSING_MESSAGE, helperSocketPath, MAX_SOCKET_PATH, NOT_INCLUDED_MESSAGE, selectHelper,
} from '../../../../src/main/computer/helperPaths';

const TEMP = '/var/folders/ab/cdefghijklmnopqrstuvwxyz0000gn/T/';
const APP = '/Applications/MuxCode.app';
const EXEC = `${APP}/Contents/MacOS/MuxCode`;
const DEV_ROOT = '/Users/alex/muxcode/apps/desktop';
const DEV_APP = `${DEV_ROOT}/native/computer-helper/dist/dev/MuxCode Computer Helper (Dev).app`;
const HOME = '/Users/alex';
const INSTALLED = `${HOME}/Applications/MuxCode Computer Helper.app`;
const everything = () => true;
const nothing = () => false;
const fakeEnv = {
  MUXCODE_COMPUTER_HELPER: 'fake:tests/fixtures/fake-computer-helper.mjs',
  MUXCODE_COMPUTER_SOCKET: '/tmp/mcc-1234abcd.sock',
  FAKE_HELPER_WORLD: '/tmp/world.json',
  FAKE_HELPER_LOG: '/tmp/helper.jsonl',
};

describe('selectHelper', () => {
  it('runs the packaged app’s helper from ~/Applications, installed from the payload in its Resources; peercheck stays inside', () => {
    expect(selectHelper({ isPackaged: true, execPath: EXEC, devRoot: DEV_ROOT, home: HOME, env: {}, userTempDir: TEMP, exists: everything })).toEqual({
      kind: 'app',
      build: 'release',
      bundleId: 'app.muxcode.computer',
      appPath: INSTALLED,
      executablePath: `${INSTALLED}/Contents/MacOS/MuxCodeComputerHelper`,
      peercheckPath: `${APP}/Contents/Helpers/muxcode-peercheck`,
      socketPath: `${TEMP}app.muxcode.computer/ctl.sock`,
      install: { payloadDir: `${APP}/Contents/Resources/computer-helper`, installDir: `${HOME}/Applications`, signing: 'codesign' },
    });
  });

  it('never selects a helper nested in MuxCode.app, even when an old build left one in Contents/Helpers', () => {
    const only = new Set([`${APP}/Contents/Helpers/MuxCode Computer Helper.app`, `${APP}/Contents/Helpers/muxcode-peercheck`]);
    // Without the payload the build has no helper — the nested copy is not a fallback.
    expect(selectHelper({ isPackaged: true, execPath: EXEC, devRoot: DEV_ROOT, home: HOME, env: {}, userTempDir: TEMP, exists: (p) => only.has(p) }))
      .toEqual({ kind: 'missing', reason: NOT_INCLUDED_MESSAGE });
    const s = selectHelper({ isPackaged: true, execPath: EXEC, devRoot: DEV_ROOT, home: HOME, env: {}, userTempDir: TEMP, exists: everything });
    expect(s.kind === 'app' && s.appPath.startsWith(`${APP}/`)).toBe(false);
  });

  it('a packaged build without the payload or without peercheck has no helper', () => {
    const payload = [`${APP}/Contents/Resources/computer-helper/MuxCode Computer Helper.app.zip`, `${APP}/Contents/Resources/computer-helper/manifest.json`];
    const without = (missing: string) => (p: string) => p !== missing;
    for (const missing of [...payload, `${APP}/Contents/Helpers/muxcode-peercheck`]) {
      expect(selectHelper({ isPackaged: true, execPath: EXEC, devRoot: DEV_ROOT, home: HOME, env: {}, userTempDir: TEMP, exists: without(missing) }).kind).toBe('missing');
    }
  });

  it('ignores the fake, its payload and the test socket in a packaged build', () => {
    const env = { ...fakeEnv, MUXCODE_COMPUTER_PAYLOAD: '/tmp/payload', MUXCODE_HOME: '/tmp/home' };
    const s = selectHelper({ isPackaged: true, execPath: EXEC, devRoot: DEV_ROOT, home: HOME, env, userTempDir: TEMP, exists: everything });
    expect(s.kind).toBe('app');
    if (s.kind === 'app') {
      expect(s.socketPath).toBe(`${TEMP}app.muxcode.computer/ctl.sock`);
      expect(s.install).toEqual({ payloadDir: `${APP}/Contents/Resources/computer-helper`, installDir: `${HOME}/Applications`, signing: 'codesign' });
    }
  });

  it('says so when a packaged build has no helper (MUXCODE_SKIP_HELPER)', () => {
    expect(selectHelper({ isPackaged: true, execPath: EXEC, devRoot: DEV_ROOT, home: HOME, env: {}, userTempDir: TEMP, exists: nothing }))
      .toEqual({ kind: 'missing', reason: NOT_INCLUDED_MESSAGE });
  });

  it('uses the fake in an unpackaged build when asked, passing its world and log through', () => {
    expect(selectHelper({ isPackaged: false, execPath: '/x/Electron', devRoot: DEV_ROOT, home: HOME, env: fakeEnv, userTempDir: TEMP, exists: nothing })).toEqual({
      kind: 'fake',
      script: `${DEV_ROOT}/tests/fixtures/fake-computer-helper.mjs`,
      socketPath: '/tmp/mcc-1234abcd.sock',
      fakeEnv: { FAKE_HELPER_WORLD: '/tmp/world.json', FAKE_HELPER_LOG: '/tmp/helper.jsonl' },
    });
  });

  it('gives the fake an install step only into an isolated MUXCODE_HOME, never the real ~/Applications', () => {
    const withPayload = { ...fakeEnv, MUXCODE_COMPUTER_PAYLOAD: '/tmp/world/payload' };
    // No MUXCODE_HOME: no install plan at all, whatever `home` main would otherwise use.
    const plain = selectHelper({ isPackaged: false, execPath: '/x/Electron', devRoot: DEV_ROOT, home: HOME, env: withPayload, userTempDir: TEMP, exists: nothing });
    expect(plain.kind === 'fake' && plain.install).toBe(undefined);
    const isolated = selectHelper({ isPackaged: false, execPath: '/x/Electron', devRoot: DEV_ROOT, home: HOME,
      env: { ...withPayload, MUXCODE_HOME: '/tmp/world/home' }, userTempDir: TEMP, exists: nothing });
    expect(isolated).toMatchObject({ kind: 'fake', install: { payloadDir: '/tmp/world/payload', installDir: '/tmp/world/home/Applications', signing: 'fake' } });
  });

  it('uses the dev helper when one was built, run in place (not inside any app bundle), with its own bundle id and socket', () => {
    const s = selectHelper({ isPackaged: false, execPath: '/x/Electron', devRoot: DEV_ROOT, home: HOME, env: {}, userTempDir: TEMP, exists: everything });
    expect(s).toMatchObject({ kind: 'app', build: 'dev', bundleId: 'app.muxcode.computer.dev', appPath: DEV_APP,
      peercheckPath: `${DEV_ROOT}/native/computer-helper/dist/dev/muxcode-peercheck`, socketPath: `${TEMP}app.muxcode.computer.dev/ctl.sock` });
    expect(s.kind === 'app' && s.install).toBe(undefined);
    // No folder between the checkout and the dev helper is an app bundle: macOS attributes it to itself (TF 5.17).
    const parents = path.dirname(DEV_APP).split('/').filter(Boolean);
    expect(parents.filter((c) => c.toLowerCase().endsWith('.app'))).toEqual([]);
  });

  it('says how to build the dev helper when there is none', () => {
    expect(selectHelper({ isPackaged: false, execPath: '/x/Electron', devRoot: DEV_ROOT, home: HOME, env: {}, userTempDir: TEMP, exists: nothing }))
      .toEqual({ kind: 'missing', reason: DEV_HELPER_MISSING_MESSAGE });
  });

  it('keeps the socket path under the 104-byte sun_path limit for a typical temp dir', () => {
    const p = helperSocketPath('/var/folders/zz/zyxwvutsrqponmlkjihgfedcba0000gp/T/', 'app.muxcode.computer.dev');
    expect(Buffer.byteLength(p)).toBeLessThanOrEqual(MAX_SOCKET_PATH);
    expect(path.basename(p)).toBe('ctl.sock');
  });
});

describe('helperChildEnv', () => {
  it('is buildChildEnv without the CLI’s keys: `open` hands it to the helper itself', async () => {
    const { helperChildEnv } = await import('../../../../src/main/computer/helperEnv');
    const env = helperChildEnv({ HOME: '/Users/alex', USER: 'alex', PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/Users/alex/.claude-work',
      CLAUDECODE: '1', ANTHROPIC_API_KEY: 'sk-fake-0123456789', NODE_OPTIONS: '--inspect', AI_AGENT: 'x', DEBUG: '*', LANG: 'en_US.UTF-8' }, '/Users/alex');
    expect(Object.keys(env).filter((k) => /^(CLAUDE|ANTHROPIC_)|^(AI_AGENT|NODE_OPTIONS|DEBUG)$/.test(k))).toEqual([]);
    expect(env).toMatchObject({ HOME: '/Users/alex', USER: 'alex', LANG: 'en_US.UTF-8' });
    expect(env.PATH?.startsWith('/usr/bin')).toBe(true);
  });
});
