// runAuthStatus (TF 1.6) and LoginRunner (TF 1.8) against the fake CLI in a temp HOME. Never touches real profiles; the fake
// refuses real ~/.claude* paths and BROWSER is always our per-attempt helper.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { LoginAttemptInfo } from '@shared/ipc';
import { parseAuthStatusOutput, runAuthStatus, runAuthStatusWith } from '../../../src/main/accounts/authStatus';
import { LoginRunner, parseLoginStdout, stripTerminalEscapes } from '../../../src/main/accounts/LoginRunner';
import {
  addProfile, FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, readInvocationLog, writeDefaultProfile, type TempHome,
} from '../../fixtures/home.mjs';

let h: TempHome;
let logFile: string;
let cwd: string;
const savedMuxHome = process.env.MUXCODE_HOME;

const LEAK_BAIT = {
  CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ANTHROPIC_API_KEY: 'fake-not-a-key', CLAUDE_CONFIG_DIR: '/Users/alex/.claude-other',
  CLAUDE_CODE_OAUTH_TOKEN: 'fake-not-a-token', AI_AGENT: 'claude', NODE_OPTIONS: '--max-old-space-size=4096', TERM_PROGRAM: 'iTerm.app',
};
const baseEnv = (extra: Record<string, string> = {}) => ({ ...LEAK_BAIT, ...fakeClaudeEnv(h.home, { extra: { FAKE_CLAUDE_LOG: logFile, ...extra } }) });

beforeAll(() => {
  h = makeTempHome();
  process.env.MUXCODE_HOME = h.home;
  logFile = h.path('fake-claude.log');
  cwd = h.path('Library/Application Support/MuxCode/probe');
  mkdirSync(cwd, { recursive: true });
});
afterAll(() => {
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
  h.cleanup();
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('runAuthStatus', () => {
  it('default profile signed in: JSON fields, exit 0, clean env, CLAUDE_CONFIG_DIR unset', async () => {
    writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' } });
    const s = await runAuthStatus({ binary: FAKE_CLAUDE_BIN, configDir: null, baseEnv: baseEnv(), cwd });
    expect(s).toMatchObject({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'alex@example.com', subscriptionType: 'max', exitCode: 0 });
    expect(s.loginExpiresAt).toBe(Date.parse('2099-06-15T12:00:00.000Z'));   // 2.1.318+: the fake's placeholder end, as epoch ms (TF 1.6)
    expect(s.error).toBeUndefined();
    const line = readInvocationLog(logFile).filter((l) => l.argv.join(' ') === 'auth status').pop()!;
    expect(line.leakedKeys).toEqual([]);
    expect(line.CLAUDE_CONFIG_DIR).toBeNull();
    expect(line.cwd).toBe(cwd);
  });

  it('custom profile signed out: loggedIn false, exit 1, exact CLAUDE_CONFIG_DIR', async () => {
    const work = addProfile(h.home, 'status-out', { account: { email: 'work@example.com' }, loggedOut: true });
    const s = await runAuthStatus({ binary: FAKE_CLAUDE_BIN, configDir: work.dir, baseEnv: baseEnv(), cwd });
    expect(s).toMatchObject({ loggedIn: false, authMethod: 'none', exitCode: 1, configDirectory: work.dir, projectsDirectory: path.join(work.dir, 'projects') });
    expect(s.loginExpiresAt).toBeNull();
    expect(readInvocationLog(logFile).pop()!.CLAUDE_CONFIG_DIR).toBe(work.dir);
  });

  it('never runs where no global config exists (would create .claude.json, TF 1.6)', async () => {
    const dir = h.path('.claude-empty');
    mkdirSync(dir);
    const before = readInvocationLog(logFile).length;
    expect(await runAuthStatus({ binary: FAKE_CLAUDE_BIN, configDir: dir, baseEnv: baseEnv(), cwd }))
      .toEqual({ loggedIn: false, exitCode: -1, error: 'profile not initialised' });
    expect(readdirSync(dir)).toEqual([]);
    expect(readInvocationLog(logFile).length).toBe(before);
  });

  it('invalid config dirs and missing binaries give exitCode -1 without spawning', async () => {
    for (const configDir of [h.path('.claude'), '~/.claude-work', `${h.path('.claude-work')}/`]) {
      const s = await runAuthStatus({ binary: FAKE_CLAUDE_BIN, configDir, baseEnv: baseEnv(), cwd });
      expect(s.loggedIn).toBe(false);
      expect(s.exitCode).toBe(-1);
      expect(s.error).toBeTruthy();
    }
    const work = addProfile(h.home, 'status-bin', {});
    expect((await runAuthStatus({ binary: h.path('no-such-claude'), configDir: work.dir, baseEnv: baseEnv(), cwd })).exitCode).toBe(-1);
  });

  it('times out and kills a hanging CLI', async () => {
    const work = addProfile(h.home, 'status-hang', {});
    const bin = h.path('hang-claude.sh');
    const pidFile = h.path('hang.pid');
    writeFileSync(bin, `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 30\n`, { mode: 0o755 });
    const started = Date.now();
    const s = await runAuthStatusWith({ binary: bin, configDir: work.dir, baseEnv: baseEnv(), cwd }, { timeoutMs: 300 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(s).toMatchObject({ loggedIn: false, exitCode: -1 });
    expect(s.error).toMatch(/timed out/);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise((r) => setTimeout(r, 100));
    expect(alive(pid)).toBe(false);
  });

  it('parses lenient output', () => {
    expect(parseAuthStatusOutput('noise\n{"loggedIn":true,"subscriptionType":null,"projectsDirectory":null,"extra":1}\n', 0))
      .toEqual({ loggedIn: true, exitCode: 0, projectsDirectory: null });
    expect(parseAuthStatusOutput('Not logged in.', 1)).toEqual({ loggedIn: false, exitCode: 1, error: 'unparsable auth status output' });
  });

  it("reads 2.1.318's loginExpiresAt as epoch ms: null stays null, a value that is no instant is left out (TF 1.6)", () => {
    const parse = (v: string) => parseAuthStatusOutput(`{"loggedIn":true,"loginExpiresAt":${v}}`, 0);
    expect(parse('"2026-12-09T15:45:00.000Z"')).toEqual({ loggedIn: true, exitCode: 0, loginExpiresAt: Date.UTC(2026, 11, 9, 15, 45) });
    expect(parse('null')).toEqual({ loggedIn: true, exitCode: 0, loginExpiresAt: null });
    for (const v of ['"soon"', '1800000000000', '{}']) expect(parse(v)).toEqual({ loggedIn: true, exitCode: 0 });
    expect(parseAuthStatusOutput('{"loggedIn":true}', 0)).toEqual({ loggedIn: true, exitCode: 0 });   // a CLI before 2.1.318
  });
});

describe('parseLoginStdout', () => {
  const url = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x&state=abc';
  it('strips OSC-8 wrappers and needs the complete line', () => {
    const wrapped = `Opening browser to sign in…\nIf the browser didn't open, visit: \x1b]8;;${url}\x07${url}\x1b]8;;\x07\nPaste code here if prompted > `;
    expect(parseLoginStdout(wrapped)).toEqual({ manualUrl: url, success: false });
    expect(parseLoginStdout(`If the browser didn't open, visit: ${url.slice(0, 20)}`)).toEqual({ success: false });
    expect(parseLoginStdout(`If the browser didn't open, visit: javascript:alert(1)\n`)).toEqual({ success: false });
    expect(parseLoginStdout('Paste code here if prompted > Login successful.\n')).toEqual({ success: true });
    expect(parseLoginStdout('visit: https://x.example/Login successful.\n').success).toBe(false);
    expect(parseLoginStdout('x\nLogin successful.\n').success).toBe(true);
    expect(stripTerminalEscapes('\x1b[1mbold\x1b[0m')).toBe('bold');
  });
});

describe('LoginRunner', () => {
  const runners: LoginRunner[] = [];
  afterEach(async () => {
    await Promise.all(runners.splice(0).map((r) => r.dispose()));
  });

  function makeRunner(env: Record<string, string>, o: { timeoutMs?: number; binary?: string } = {}) {
    const loginDir = h.path(`login-${runners.length}-${Date.now()}`);
    const runner = new LoginRunner({ binary: () => o.binary ?? FAKE_CLAUDE_BIN, baseEnv: () => env, loginDir, cwd, timeoutMs: o.timeoutMs });
    runners.push(runner);
    const events: LoginAttemptInfo[] = [];
    runner.on('changed', (e: LoginAttemptInfo) => events.push(e));
    const waitFor = (attemptId: string, pred: (i: LoginAttemptInfo) => boolean, ms = 8000) => new Promise<LoginAttemptInfo>((resolve, reject) => {
      const current = runner.get(attemptId);
      if (current && pred(current)) return resolve(current);
      const timer = setTimeout(() => { runner.off('changed', on); reject(new Error(`timeout waiting; state ${runner.get(attemptId)?.state}`)); }, ms);
      const on = (e: LoginAttemptInfo) => {
        if (e.attemptId === attemptId && pred(e)) { clearTimeout(timer); runner.off('changed', on); resolve(e); }
      };
      runner.on('changed', on);
    });
    return { runner, events, loginDir, waitFor };
  }

  it('auto-complete: starting -> awaiting_browser -> success, automatic URL captured, argv/env, files cleaned up', async () => {
    const dir = h.path('.claude-auto');
    mkdirSync(dir, { mode: 0o700 });
    // Completion is delayed well past the BROWSER helper's url-file write, so a loaded machine still captures the automatic URL first.
    const { runner, events, loginDir, waitFor } = makeRunner(baseEnv({ FAKE_LOGIN_AUTO_COMPLETE_MS: '2000', FAKE_LOGIN_EMAIL: 'auto@example.com' }));
    const info = runner.start({ configDir: dir, emailHint: 'auto@example.com', sso: true });
    expect(info).toEqual({ attemptId: info.attemptId, configDir: dir, state: 'starting' });
    const helper = path.join(loginDir, `${info.attemptId}.sh`);
    expect(statSync(helper).mode & 0o777).toBe(0o700);
    expect(statSync(loginDir).mode & 0o777).toBe(0o700);
    const waiting = await waitFor(info.attemptId, (i) => i.state === 'awaiting_browser' && !!i.url);
    expect(waiting.url).toMatch(/^https:\/\/claude\.com\/cai\/oauth\/authorize\?/);
    expect(waiting.url).toContain('redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback');
    await waitFor(info.attemptId, () => !!runner.urlToOpen(info.attemptId)?.includes('localhost'), 1900).catch(() => undefined);
    expect(runner.urlToOpen(info.attemptId)).toMatch(/redirect_uri=http%3A%2F%2Flocalhost%3A\d+%2Fcallback/);
    const done = await waitFor(info.attemptId, (i) => i.state === 'success');
    expect(done.error).toBeUndefined();
    await runner.waitForExit(info.attemptId);
    expect(existsSync(helper)).toBe(false);
    expect(existsSync(path.join(loginDir, `${info.attemptId}.url`))).toBe(false);
    expect(events.map((e) => e.state).filter((s, i, a) => s !== a[i - 1])).toEqual(['starting', 'awaiting_browser', 'success']);
    const gc = JSON.parse(readFileSync(path.join(dir, '.claude.json'), 'utf8'));
    expect(gc.oauthAccount.emailAddress).toBe('auto@example.com');
    const line = readInvocationLog(logFile).filter((l) => l.argv[1] === 'login').pop()!;
    expect(line.argv).toEqual(['auth', 'login', '--claudeai', '--email', 'auto@example.com', '--sso']);
    expect(line.CLAUDE_CONFIG_DIR).toBe(dir);
    expect(line.leakedKeys).toEqual([]);
    expect(line.cwd).toBe(cwd);
  });

  it('paste code: a bare code gets #state appended, verifying -> success', async () => {
    const dir = h.path('.claude-paste');
    mkdirSync(dir);
    const { runner, waitFor } = makeRunner(baseEnv());
    const info = runner.start({ configDir: dir });
    await waitFor(info.attemptId, (i) => i.state === 'awaiting_browser');
    runner.submitCode(info.attemptId, '  good-code  \n');
    expect(runner.get(info.attemptId)?.state).toBe('verifying');
    const done = await waitFor(info.attemptId, (i) => i.state === 'success');
    expect(done.configDir).toBe(dir);
    expect(() => runner.submitCode(info.attemptId, 'again')).toThrow(/no longer running/);
  });

  it('bad code: error from stderr "Login failed: …"', async () => {
    const dir = h.path('.claude-bad');
    mkdirSync(dir);
    const { runner, waitFor } = makeRunner(baseEnv());
    const info = runner.start({ configDir: dir });
    await waitFor(info.attemptId, (i) => i.state === 'awaiting_browser');
    expect(() => runner.submitCode(info.attemptId, '   ')).toThrow();
    runner.submitCode(info.attemptId, 'badcode#whatever');
    const failed = await waitFor(info.attemptId, (i) => i.state === 'error');
    expect(failed.error).toBe('Login failed: Request failed with status code 400');
    expect(existsSync(path.join(dir, '.claude.json'))).toBe(false);
  });

  it('cancel: SIGTERM, cancelled, process gone, files removed; cancel twice is a no-op', async () => {
    const dir = h.path('.claude-cancel');
    mkdirSync(dir);
    const { runner, loginDir, waitFor } = makeRunner(baseEnv());
    const info = runner.start({ configDir: dir });
    await waitFor(info.attemptId, (i) => i.state === 'awaiting_browser');
    const pid = readInvocationLog(logFile).filter((l) => l.argv[1] === 'login').pop()!.pid;
    expect(alive(pid)).toBe(true);
    runner.cancel(info.attemptId);
    expect(runner.get(info.attemptId)?.state).toBe('cancelled');
    await runner.waitForExit(info.attemptId);
    expect(alive(pid)).toBe(false);
    runner.cancel(info.attemptId);
    expect(runner.get(info.attemptId)?.state).toBe('cancelled');
    expect(readdirSync(loginDir)).toEqual([]);
  });

  it('short timeout: error and the process is terminated', async () => {
    const dir = h.path('.claude-timeout');
    mkdirSync(dir);
    const { runner, waitFor } = makeRunner(baseEnv(), { timeoutMs: 500 });
    const info = runner.start({ configDir: dir });
    const failed = await waitFor(info.attemptId, (i) => i.state === 'error');
    expect(failed.error).toMatch(/timed out/);
    const pid = readInvocationLog(logFile).filter((l) => l.argv[1] === 'login').pop()!.pid;
    await runner.waitForExit(info.attemptId);
    expect(alive(pid)).toBe(false);
  });

  it('OSC-8 env: a TERM that still triggers hyperlinks gives a clean URL; iTerm TERM_PROGRAM is dropped', async () => {
    const dir = h.path('.claude-osc');
    mkdirSync(dir);
    const { runner, waitFor } = makeRunner(baseEnv({ TERM: 'xterm-kitty' }));
    const info = runner.start({ configDir: dir });
    const waiting = await waitFor(info.attemptId, (i) => i.state === 'awaiting_browser' && !!i.url);
    expect(waiting.url).not.toMatch(/[\x00-\x1f]/);
    expect(new URL(waiting.url!).searchParams.get('state')).toBeTruthy();
    runner.cancel(info.attemptId);
  });

  it('pasted line rejected by the CLI -> awaiting_code; spawn failures and invalid dirs -> error', async () => {
    const script = h.path('invalid-code-claude.mjs');
    writeFileSync(script, [
      '#!/usr/bin/env node',
      "process.stdout.write(\"Opening browser to sign in…\\nIf the browser didn't open, visit: https://claude.com/cai/oauth/authorize?state=s1\\nPaste code here if prompted > \");",
      "process.stdin.on('data', () => process.stderr.write('Invalid code. Please make sure the full code was copied.\\n'));",
      'setTimeout(() => {}, 30000);',
    ].join('\n'), { mode: 0o755 });
    const dir = h.path('.claude-invalid');
    mkdirSync(dir);
    const { runner, waitFor } = makeRunner(baseEnv(), { binary: script });
    const info = runner.start({ configDir: dir });
    await waitFor(info.attemptId, (i) => i.state === 'awaiting_browser');
    runner.submitCode(info.attemptId, 'x#y');
    const again = await waitFor(info.attemptId, (i) => i.state === 'awaiting_code');
    expect(again.error).toMatch(/^Invalid code\./);
    runner.cancel(info.attemptId);

    const bad = makeRunner(baseEnv(), { binary: h.path('does-not-exist') });
    const missing = bad.runner.start({ configDir: dir });
    const failed = await bad.waitFor(missing.attemptId, (i) => i.state === 'error');
    expect(failed.error).toBeTruthy();
    const invalid = bad.runner.start({ configDir: '~/.claude-work' });
    expect(invalid.state).toBe('error');
    expect(() => bad.runner.submitCode('nope', 'x#y')).toThrow(/Unknown/);
    expect(bad.runner.get('nope')).toBeUndefined();
  });

  it('settles 2 s after exit when a grandchild keeps the pipes open', async () => {
    const pidFile = h.path('grandchild.pid');
    const script = h.path('grandchild-claude.sh');
    writeFileSync(script, [
      '#!/bin/sh',
      "printf \"If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?state=s2\\nPaste code here if prompted > Login successful.\\n\"",
      `sleep 30 & echo $! > '${pidFile}'`,
      'exit 0',
    ].join('\n'), { mode: 0o755 });
    const dir = h.path('.claude-grandchild');
    mkdirSync(dir);
    const { runner, waitFor } = makeRunner(baseEnv(), { binary: script });
    const started = Date.now();
    const info = runner.start({ configDir: dir });
    try {
      await waitFor(info.attemptId, (i) => i.state === 'success', 6000);
      expect(Date.now() - started).toBeLessThan(5000);
      await runner.waitForExit(info.attemptId);
    } finally {
      try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch { /* gone */ }
    }
  });

  it('startWith(null) re-logs the default profile with CLAUDE_CONFIG_DIR unset', async () => {
    const tmpHome = makeTempDir('muxcode-login-default-');
    try {
      const env = { ...baseEnv({ FAKE_LOGIN_AUTO_COMPLETE_MS: '200', FAKE_LOGIN_EMAIL: 'alex@example.com' }), HOME: tmpHome };
      const saved = process.env.MUXCODE_HOME;
      process.env.MUXCODE_HOME = tmpHome;
      const { runner, waitFor } = makeRunner(env);
      const info = runner.startWith({ configDir: null });
      process.env.MUXCODE_HOME = saved;
      expect(info.configDir).toBe(path.join(tmpHome, '.claude'));
      await waitFor(info.attemptId, (i) => i.state === 'success');
      expect(readInvocationLog(logFile).filter((l) => l.argv[1] === 'login').pop()!.CLAUDE_CONFIG_DIR).toBeNull();
      expect(JSON.parse(readFileSync(path.join(tmpHome, '.claude.json'), 'utf8')).oauthAccount.emailAddress).toBe('alex@example.com');
    } finally {
      const { rmSync } = await import('node:fs');
      rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
