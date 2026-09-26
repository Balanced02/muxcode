// Which helper main uses (docs/ARCHITECTURE.md §5.21): the one inside a packaged app, whatever the environment says; the fake or the
// dev helper only in an unpackaged build; and a sentence when there is none.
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
const everything = () => true;
const nothing = () => false;
const fakeEnv = {
  MUXCODE_COMPUTER_HELPER: 'fake:tests/fixtures/fake-computer-helper.mjs',
  MUXCODE_COMPUTER_SOCKET: '/tmp/mcc-1234abcd.sock',
  FAKE_HELPER_WORLD: '/tmp/world.json',
  FAKE_HELPER_LOG: '/tmp/helper.jsonl',
};

describe('selectHelper', () => {
  it('uses the helper inside the packaged app, with its socket in the per-user temp dir', () => {
    expect(selectHelper({ isPackaged: true, execPath: EXEC, devRoot: DEV_ROOT, env: {}, userTempDir: TEMP, exists: everything })).toEqual({
      kind: 'app',
      build: 'release',
      bundleId: 'app.muxcode.computer',
      appPath: `${APP}/Contents/Helpers/MuxCode Computer Helper.app`,
      executablePath: `${APP}/Contents/Helpers/MuxCode Computer Helper.app/Contents/MacOS/MuxCodeComputerHelper`,
      peercheckPath: `${APP}/Contents/Helpers/muxcode-peercheck`,
      socketPath: `${TEMP}app.muxcode.computer/ctl.sock`,
    });
  });

  it('ignores the fake and the test socket in a packaged build', () => {
    const s = selectHelper({ isPackaged: true, execPath: EXEC, devRoot: DEV_ROOT, env: fakeEnv, userTempDir: TEMP, exists: everything });
    expect(s.kind).toBe('app');
    if (s.kind === 'app') expect(s.socketPath).toBe(`${TEMP}app.muxcode.computer/ctl.sock`);
  });

  it('says so when a packaged build has no helper (MUXCODE_SKIP_HELPER)', () => {
    expect(selectHelper({ isPackaged: true, execPath: EXEC, devRoot: DEV_ROOT, env: {}, userTempDir: TEMP, exists: nothing }))
      .toEqual({ kind: 'missing', reason: NOT_INCLUDED_MESSAGE });
  });

  it('uses the fake in an unpackaged build when asked, passing its world and log through', () => {
    expect(selectHelper({ isPackaged: false, execPath: '/x/Electron', devRoot: DEV_ROOT, env: fakeEnv, userTempDir: TEMP, exists: nothing })).toEqual({
      kind: 'fake',
      script: `${DEV_ROOT}/tests/fixtures/fake-computer-helper.mjs`,
      socketPath: '/tmp/mcc-1234abcd.sock',
      fakeEnv: { FAKE_HELPER_WORLD: '/tmp/world.json', FAKE_HELPER_LOG: '/tmp/helper.jsonl' },
    });
  });

  it('uses the dev helper when one was built, with its own bundle id and socket', () => {
    const s = selectHelper({ isPackaged: false, execPath: '/x/Electron', devRoot: DEV_ROOT, env: {}, userTempDir: TEMP, exists: everything });
    expect(s).toMatchObject({ kind: 'app', build: 'dev', bundleId: 'app.muxcode.computer.dev', appPath: DEV_APP,
      peercheckPath: `${DEV_ROOT}/native/computer-helper/dist/dev/muxcode-peercheck`, socketPath: `${TEMP}app.muxcode.computer.dev/ctl.sock` });
  });

  it('says how to build the dev helper when there is none', () => {
    expect(selectHelper({ isPackaged: false, execPath: '/x/Electron', devRoot: DEV_ROOT, env: {}, userTempDir: TEMP, exists: nothing }))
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
