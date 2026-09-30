// Adversarial env checks (ARCHITECTURE §0 rules 2-3, §5.2, TF 1.3, TF 1.5): inherited profile selectors, spellings of
// <home>/.claude, unusable PATHs, rc aliases that shadow `env`, and background jobs that keep writing after the capture.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertValidConfigDir, buildChildEnv, sanitizePathFor } from '../../../../src/main/env/childEnv';
import { resetLoginShellEnvCache, runShellEnvCapture } from '../../../../src/main/env/shellEnv';
import { makeTempDir } from '../../../fixtures/home.mjs';

const HOME = '/Users/alex';
const tmp = makeTempDir('muxcode-env-adv-');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let savedMuxHome: string | undefined;
beforeEach(() => {
  savedMuxHome = process.env.MUXCODE_HOME;
  delete process.env.MUXCODE_HOME;
  resetLoginShellEnvCache();
});
afterEach(() => {
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
});

describe('buildChildEnv: risk checklist', () => {
  const selectors = {
    CLAUDE_CONFIG_DIR: '/Users/alex/.claude-other', CLAUDE_CODE_RETRY_WATCHDOG: '1', CLAUDE_CODE_PROJECT_DIR_NAME: 'renamed',
    CLAUDE_SECURESTORAGE_CONFIG_DIR: '/Users/alex/.claude-other', CLAUDECODE: '1', ANTHROPIC_API_KEY: 'fake-not-a-key',
  };

  it('the default account never gets CLAUDE_CONFIG_DIR, whatever was inherited (including "")', () => {
    for (const inherited of [selectors, { ...selectors, CLAUDE_CONFIG_DIR: '' }, { CLAUDE_CONFIG_DIR: '/Users/alex/.claude' }]) {
      const env = buildChildEnv({ HOME, USER: 'alex', PATH: '/usr/bin', ...inherited }, { configDir: null }, { extra: { TERM: 'xterm-256color' } });
      expect(Object.keys(env).filter((k) => /^(CLAUDE|ANTHROPIC_)/.test(k)).sort()).toEqual(['CLAUDE_AGENT_SDK_CLIENT_APP', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_STARTUP_FAILURE_RESULTS']);
    }
  });

  it('a custom account gets exactly its own dir, never the inherited selectors', () => {
    const env = buildChildEnv({ HOME, USER: 'alex', PATH: '/usr/bin', ...selectors }, { configDir: '/Users/alex/.claude-work' });
    expect(env.CLAUDE_CONFIG_DIR).toBe('/Users/alex/.claude-work');
    for (const k of Object.keys(selectors).filter((k) => k !== 'CLAUDE_CONFIG_DIR')) expect(env).not.toHaveProperty(k);
  });

  it('extra cannot set CLAUDE_CONFIG_DIR, not even to "" for the default account', () => {
    expect(() => buildChildEnv({ HOME }, { configDir: null }, { extra: { CLAUDE_CONFIG_DIR: '' } })).toThrow(/account\.configDir/);
  });

  it('rejects other spellings of <home>/.claude (same files, different keychain hash)', () => {
    for (const dir of ['/Users/alex//.claude', '/Users/alex/./.claude', '/Users/alex/.claude/.', '/Users/alex/.claude-work/../.claude', '/Users//alex/.claude']) {
      expect(() => assertValidConfigDir(dir, HOME), dir).toThrow(/configDir null/);
    }
    expect(() => assertValidConfigDir('/Users/alex/.claude/../.claude-work', HOME)).not.toThrow();   // byte-for-byte identity is the caller's
    expect(() => assertValidConfigDir('/Users/alex/.claudex', HOME)).not.toThrow();
    expect(() => assertValidConfigDir('/Users/alex/.claude', '/Users/alex//')).toThrow(/configDir null/);
  });

  it('non-string configDir values from malformed data are rejected, not treated as the default', () => {
    expect(() => buildChildEnv({ HOME }, { configDir: undefined as unknown as null })).toThrow(/must not be empty/);
  });

  it('HOME and USER are present even when base, opts and process env are all empty', () => {
    const savedUser = process.env.USER;
    delete process.env.USER;
    try {
      const env = buildChildEnv({ HOME: '', USER: '' }, { configDir: null }, { home: '', user: '' });
      expect(env.HOME).toMatch(/^\//);
      expect(env.USER.length).toBeGreaterThan(0);
    } finally {
      if (savedUser !== undefined) process.env.USER = savedUser;
    }
  });
});

describe('sanitizePath: unusable input', () => {
  it('a PATH with no usable entry falls back to the launchd default instead of losing /bin', () => {
    for (const p of [':', '::', '.', 'bin:.:', '~alex/bin']) {
      expect(sanitizePathFor(p, HOME), p).toBe('/usr/bin:/bin:/usr/sbin:/sbin:/Users/alex/.local/bin:/opt/homebrew/bin:/usr/local/bin');
    }
  });

  it('/usr/bin is first even when listed last or with a trailing slash, and appears once', () => {
    const parts = sanitizePathFor('/Users/alex/shims:/usr/local/bin:/usr/bin/', HOME).split(':');
    expect(parts[0]).toBe('/usr/bin');
    expect(parts.filter((d) => d === '/usr/bin')).toHaveLength(1);
    expect(parts.indexOf('/Users/alex/shims')).toBeGreaterThan(0);
  });
});

describe('captureLoginShellEnv: hostile rc files', () => {
  it.skipIf(!existsSync('/bin/zsh'))('an rc alias named env does not break the capture (real zsh, temp ZDOTDIR)', async () => {
    const home = path.join(tmp, 'alias-home');
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, '.zshrc'), "alias env='env | sort'\nexport MUX_ALIAS_TEST=kept\n");
    const r = await runShellEnvCapture({ shell: '/bin/zsh', timeoutMs: 5000, env: { PATH: '/usr/bin:/bin', HOME: home, ZDOTDIR: home, TERM: 'dumb' } });
    expect(r.error).toBeUndefined();
    expect(r.source).toBe('shell');
    expect(r.env.MUX_ALIAS_TEST).toBe('kept');
  });

  it('a background job that keeps writing after the markers does not delay the capture and is not SIGPIPEd', async () => {
    const pidFile = path.join(tmp, 'spew.pid');
    const shell = path.join(tmp, 'spew.sh');
    // The job writes ~64 KB every 20 ms to the capture pipe for as long as it lives.
    writeFileSync(shell, `#!/bin/sh\n/bin/sh -c "$2"\n(while :; do head -c 65536 /dev/zero | tr '\\\\0' x; sleep 0.02; done) &\necho $! > '${pidFile}'\n`, { mode: 0o755 });
    let jobPid = 0;
    try {
      const t0 = Date.now();
      const r = await runShellEnvCapture({ shell, timeoutMs: 5000, env: { PATH: '/usr/bin:/bin', HOME: tmp } });
      expect(r.source).toBe('shell');
      expect(Date.now() - t0).toBeLessThan(3000);
      const readPid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : 0);
      for (let i = 0; i < 100 && !readPid(); i++) await new Promise((res) => setTimeout(res, 20));
      jobPid = readPid();
      expect(jobPid).toBeGreaterThan(0);
      await new Promise((res) => setTimeout(res, 400));
      // Still alive: the read end was not closed under it (which would SIGPIPE it).
      expect(execFileSync('/bin/ps', ['-o', 'pid=', '-p', String(jobPid)], { encoding: 'utf8' }).trim()).toBe(String(jobPid));
    } finally {
      if (jobPid) try { process.kill(jobPid, 'SIGKILL'); } catch { /* gone */ }
    }
  });
});

describe('runShellEnvCapture: timeouts beyond setTimeout range', () => {
  it('timeoutMs Infinity / NaN still captures instead of timing out after 1 ms', async () => {
    const shell = path.join(tmp, 'slowish.sh');
    writeFileSync(shell, '#!/bin/sh\nsleep 0.1\n/bin/sh -c "$2"\n', { mode: 0o755 });
    for (const timeoutMs of [Infinity, Number.NaN, 2 ** 40]) {
      const r = await runShellEnvCapture({ shell, timeoutMs, env: { PATH: '/usr/bin:/bin', HOME: tmp, MARK: 'x' } });
      expect(r.source, String(timeoutMs)).toBe('shell');
      expect(r.env.MARK).toBe('x');
    }
  });
});
