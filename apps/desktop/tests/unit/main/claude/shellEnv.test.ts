// captureLoginShellEnv (ARCHITECTURE §5.2, TF 1.5). Uses fake shells in a temp dir, and real zsh/bash with a temp HOME/ZDOTDIR,
// so the developer's own rc files are never read.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  captureLoginShellEnv, parseMarkedEnv, resetLoginShellEnvCache, runShellEnvCapture,
} from '../../../../src/main/env/shellEnv';
import { makeTempDir } from '../../../fixtures/home.mjs';

const tmp = makeTempDir('muxcode-shellenv-');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => resetLoginShellEnvCache());

/** A "shell" that prints noise, runs the -c script with /bin/sh, then prints more noise. argv: -lic <script> */
function fakeShell(name: string, body: string): string {
  const p = path.join(tmp, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return p;
}

const cleanEnv = (extra: Record<string, string> = {}) => ({ PATH: '/usr/bin:/bin', HOME: tmp, ...extra });

describe('parseMarkedEnv', () => {
  it('parses only between the markers, NUL-separated, values with = and newlines', () => {
    const out = Buffer.concat([
      Buffer.from('banner line\nS__MARK_A__'),
      Buffer.from('A=1\0MULTI=line1\nline2\0EQ=a=b=c\0EMPTY=\0_=/usr/bin/env\0PWD=/x\0SHLVL=2\0OLDPWD=/y\0UNI=café ☃\0'),
      Buffer.from('__MARK_B__trailing A=2\0'),
    ]);
    expect(parseMarkedEnv(out, '__MARK_A__', '__MARK_B__')).toEqual({
      A: '1', MULTI: 'line1\nline2', EQ: 'a=b=c', EMPTY: '', UNI: 'café ☃',
    });
  });

  it('undefined when a marker is missing', () => {
    expect(parseMarkedEnv(Buffer.from('__MARK_A__A=1\0'), '__MARK_A__', '__MARK_B__')).toBeUndefined();
    expect(parseMarkedEnv(Buffer.from('A=1\0__MARK_B__'), '__MARK_A__', '__MARK_B__')).toBeUndefined();
  });
});

describe('runShellEnvCapture', () => {
  it('ignores rc noise before and after the markers', async () => {
    const shell = fakeShell('noisy.sh', [
      'echo "Welcome to the fake shell"',
      'printf "__MUXCODE_ENV_START_deadbeef__ fake marker from rc\\n"',
      'FAKE_FROM_RC="with spaces = and\nnewline"; export FAKE_FROM_RC',
      '/bin/sh -c "$2"',
      'echo "logout noise"',
    ].join('\n'));
    const r = await runShellEnvCapture({ shell, timeoutMs: 5000, env: cleanEnv({ KEEP_ME: 'yes' }) });
    expect(r.source).toBe('shell');
    expect(r.env.KEEP_ME).toBe('yes');
    expect(r.env.FAKE_FROM_RC).toBe('with spaces = and\nnewline');
    expect(r.env.PATH).toBe('/usr/bin:/bin');
    expect(r.env).not.toHaveProperty('PWD');
    expect(r.env).not.toHaveProperty('SHLVL');
  });

  it('passes -lic and the script as argv', async () => {
    const argvFile = path.join(tmp, 'argv.txt');
    const shell = fakeShell('argv.sh', `printf '%s\\n' "$1" > '${argvFile}'\n/bin/sh -c "$2"`);
    const r = await runShellEnvCapture({ shell, env: cleanEnv() });
    expect(r.source).toBe('shell');
    expect(readFileSync(argvFile, 'utf8').trim()).toBe('-lic');
  });

  it('finishes at the end marker even if a background job keeps stdout open', async () => {
    const pidFile = path.join(tmp, 'bg.pid');
    const shell = fakeShell('bg.sh', `sleep 30 &\necho $! > '${pidFile}'\n/bin/sh -c "$2"`);
    const t0 = Date.now();
    try {
      const r = await runShellEnvCapture({ shell, timeoutMs: 8000, env: cleanEnv() });
      expect(r.source).toBe('shell');
      expect(Date.now() - t0).toBeLessThan(6000);
    } finally {
      try { process.kill(Number(readFileSync(pidFile, 'utf8').trim()), 'SIGKILL'); } catch { /* already gone */ }
    }
  });

  it('falls back to process.env on timeout', async () => {
    const shell = fakeShell('hang.sh', 'sleep 30');
    const t0 = Date.now();
    const r = await runShellEnvCapture({ shell, timeoutMs: 300, env: cleanEnv() });
    expect(r.source).toBe('fallback');
    expect(r.error).toMatch(/within 300 ms/);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.env.PATH).toBe(process.env.PATH);
  });

  it('falls back when the shell is missing, exits early, or prints no markers', async () => {
    for (const shell of [path.join(tmp, 'no-such-shell'), fakeShell('exit1.sh', 'exit 1'), fakeShell('nomarkers.sh', 'env')]) {
      const r = await runShellEnvCapture({ shell, timeoutMs: 3000, env: cleanEnv() });
      expect(r.source, shell).toBe('fallback');
      expect(r.env).toEqual(Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string')));
    }
  });

  for (const shellBin of ['/bin/zsh', '/bin/bash']) {
    it.skipIf(!existsSync(shellBin))(`real ${path.basename(shellBin)} -lic with a temp HOME`, async () => {
      const home = path.join(tmp, `home-${path.basename(shellBin)}`);
      mkdirSync(home, { recursive: true });
      const rc = 'echo "rc noise"\nexport MUX_RC_VAR="from rc"\n';
      for (const f of ['.zshrc', '.zprofile', '.zshenv', '.bashrc', '.bash_profile', '.profile']) writeFileSync(path.join(home, f), rc);
      const r = await runShellEnvCapture({ shell: shellBin, timeoutMs: 5000, env: { PATH: '/usr/bin:/bin', HOME: home, ZDOTDIR: home, TERM: 'dumb' } });
      expect(r.source).toBe('shell');
      expect(r.env.MUX_RC_VAR).toBe('from rc');
      expect(r.env.HOME).toBe(home);
    });
  }
});

describe('captureLoginShellEnv', () => {
  it('caches the promise per shell and never throws', async () => {
    const shell = path.join(tmp, 'missing-shell');
    const a = captureLoginShellEnv({ shell, timeoutMs: 1000 });
    const b = captureLoginShellEnv({ shell, timeoutMs: 1000 });
    expect(a).toBe(b);
    await expect(a).resolves.toHaveProperty('PATH');
    resetLoginShellEnvCache();
    expect(captureLoginShellEnv({ shell, timeoutMs: 1000 })).not.toBe(a);
  });
});
